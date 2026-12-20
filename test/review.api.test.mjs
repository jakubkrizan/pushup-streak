// Friend review. Run against a fresh local Worker started with:  --var REVIEW_AUTO_SECONDS:2
import { readFileSync } from 'node:fs';
const BASE = process.env.BASE || 'http://localhost:8789';
const video = readFileSync(new URL('./sample.mp4', import.meta.url));
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
const who = (name) => ({ name, cookie: '' });
const call = async (u, method, path, body, raw) => {
  const r = await fetch(BASE + path, { method, headers: { cookie: u.cookie, ...(raw ? { 'content-type': 'video/mp4' } : body ? { 'content-type': 'application/json' } : {}) }, body: raw ? video : body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) u.cookie = sc.split(';')[0];
  return { s: r.status, b: await r.json().catch(() => ({})) };
};
const utc = (o) => new Date(Date.now() + o * 864e5).toISOString().slice(0, 10);
const up = (u, day, count, conf) => call(u, 'POST', `/api/videos?day=${utc(day)}&count=${count}&duration=3&method=elbow&confidence=${conf}`, null, true);
const state = async (u) => (await call(u, 'GET', `/api/state?today=${utc(0)}`)).b;
const me = (st) => st.crew.find((c) => c.name === st.me);

const alice = who('Alice'), bob = who('Bob');
await call(alice, 'POST', '/api/signup', { name: 'Alice', pin: '1234', setup: process.env.SETUP_CODE });

// alone: nobody can review, so the video counts at once
let r = await up(alice, -1, 1, 'high');
ok(r.b.status === 'approved' && r.b.keyEarned === true, 'solo video counts immediately');

// become friends
const inv = await call(alice, 'POST', '/api/invites');
await call(bob, 'POST', '/api/signup', { name: 'Bob', pin: '1234', invite: inv.b.token });

// with a friend, a video waits for review and does not count yet
r = await up(alice, 0, 2, 'low');
ok(r.b.status === 'pending' && !r.b.streak.doneToday && r.b.keyEarned === false, 'with friends the video is pending: no streak, no key yet');
let st = await state(alice);
ok(me(st).todayCount === 0 && me(st).pendingToday === 2, 'pending push-ups are shown, not counted');
const id1 = st.feed[0].id;
ok((await call(alice, 'POST', `/api/videos/${id1}/review`, { verdict: 'approve', watched: true })).s === 404, 'you cannot review your own video');

// the app was unsure (low): the friend has to watch before deciding
ok((await call(bob, 'POST', `/api/videos/${id1}/review`, { verdict: 'approve' })).s === 400, 'unsure video: approve without watching is refused');
ok((await call(bob, 'POST', `/api/videos/${id1}/review`, { verdict: 'reject' })).s === 400, 'reject without watching is refused');
ok((await call(bob, 'POST', `/api/videos/${id1}/review`, { verdict: 'reject', watched: true })).s === 400, 'reject without a reason is refused');
r = await call(bob, 'POST', `/api/videos/${id1}/review`, { verdict: 'reject', watched: true, reason: 'knees', note: 'knees were down' });
ok(r.s === 200 && r.b.status === 'rejected', 'friend rejects: knees on the floor');
ok((await call(bob, 'POST', `/api/videos/${id1}/review`, { verdict: 'approve', watched: true })).s === 400, 'a reviewed video cannot be reviewed again');

st = await state(alice);
const rej = st.feed.find((v) => v.id === id1);
ok(rej.review_status === 'rejected' && rej.review_reason === 'knees' && rej.reviewer === 'Bob' && rej.review_note === 'knees were down', 'owner sees who rejected it and why');
ok(me(st).todayCount === 0 && me(st).streak === 1, 'a rejected video never counts');
ok(st.reviewReasons.knees === 'Knees on the floor', 'reasons are sent to the app');

// a confident video can be accepted with one tap
r = await up(alice, 0, 2, 'high');
const id2 = r.b.status === 'pending' && (await state(alice)).feed[0].id;
r = await call(bob, 'POST', `/api/videos/${id2}/review`, { verdict: 'approve' });
ok(r.s === 200 && r.b.owner.keyEarned === true && r.b.owner.streak.doneToday, 'one tap approve: day done, key paid to the owner');
st = await state(alice);
ok(me(st).streak === 2 && st.wallet.keys === 3 && st.wallet.gems === 5, 'streak 2, keys (2 days + Day one reward) and 5 gems (Two in a row + First friend)');
ok(st.claimed.includes(1) && st.claimed.includes(2), 'achievements paid once');

// nobody looked: a confident video counts after the waiting time
r = await up(alice, 0, 1, 'high');
ok(r.b.status === 'pending', 'third video waits');
await new Promise((x) => setTimeout(x, 3200));
st = await state(alice);
const auto = st.feed.find((v) => v.id === r.b.id);
ok(auto.review_status === 'approved' && auto.review_reason === 'auto', 'confident video auto-approves when nobody reviews in time');

// an unsure video never auto-approves
r = await up(alice, 0, 1, 'low');
await new Promise((x) => setTimeout(x, 3200));
st = await state(alice);
ok(st.feed.find((v) => v.id === r.b.id).review_status === 'pending', 'unsure video keeps waiting for a human');
console.log(`review api test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
