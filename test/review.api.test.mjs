// The app counts at once, friends can report within the window. Run against a fresh local Worker started with:
//   --var REVIEW_AUTO_SECONDS:3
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const utc = (o) => new Date(Date.now() + o * 864e5).toISOString().slice(0, 10);
const up = (u, day, count, conf, dur = 3) => call(u, 'POST', `/api/videos?day=${utc(day)}&count=${count}&duration=${dur}&method=elbow&confidence=${conf}`, null, true);
const state = async (u) => (await call(u, 'GET', `/api/state?today=${utc(0)}`)).b;
const me = (st) => st.crew.find((c) => c.name === st.me);
const media = async (u, id) => (await fetch(BASE + '/media/' + id, { headers: { cookie: u.cookie } })).status;
const report = (u, id, extra) => call(u, 'POST', `/api/videos/${id}/report`, { watched: true, ...extra });

const alice = who('Alice'), bob = who('Bob');
await call(alice, 'POST', '/api/signup', { name: 'Alice', pin: '1234', setup: process.env.SETUP_CODE });

// alone: nobody can report, so it counts at once and is not stored
let r = await up(alice, -1, 1, 'high');
ok(r.b.status === 'approved' && r.b.keyEarned === true, 'solo video counts immediately');
ok((await media(alice, r.b.id)) === 410, 'solo video is not stored');

const inv = await call(alice, 'POST', '/api/invites');
await call(bob, 'POST', '/api/signup', { name: 'Bob', pin: '1234', invite: inv.b.token });

// with a friend: still counts at once, nobody has to approve
r = await up(alice, 0, 2, 'low');
ok(r.b.status === 'approved' && r.b.streak.doneToday && r.b.keyEarned === true, 'with friends it still counts at once: streak and key');
const id1 = r.b.id;
let st = await state(alice);
ok(me(st).todayCount === 2 && me(st).pendingToday === 0, 'push-ups count, nothing is pending');
ok(st.feed.find((v) => v.id === id1).review_reason === 'ai', 'it is marked as counted by the app');
ok((await media(bob, id1)) === 200, 'kept for the window so a friend can watch it');

// reporting rules
ok((await report(alice, id1, { reason: 'knees', note: 'knees were down the whole time' })).s === 404, 'you cannot report your own video');
ok((await call(bob, 'POST', `/api/videos/${id1}/report`, { reason: 'knees', note: 'knees were down the whole time' })).s === 400, 'watching is required');
ok((await report(bob, id1, { reason: 'nope', note: 'knees were down the whole time' })).s === 400, 'a valid reason category is required');
ok((await report(bob, id1, { reason: 'knees', note: '   ' })).s === 400, 'a written reason is required');

// the AI turns down empty reasons
r = await report(bob, id1, { reason: 'other', note: 'bad bad' });
ok(r.s === 200 && r.b.upheld === false, 'a too-short reason is turned down');
ok((await report(bob, id1, { reason: 'other', note: 'bad bad bad bad bad bad bad bad' })).s === 400, 'one report per friend per video');
st = await state(alice);
ok(me(st).todayCount === 2 && st.feed.find((v) => v.id === id1).review_status === 'approved', 'a turned-down report changes nothing');
st = await state(bob);
ok(st.feed.find((v) => v.id === id1).myReport?.upheld === false, 'the friend sees what happened to their report');

// a real reason against an unsure count: video rejected, streak recomputed
r = await up(alice, 0, 3, 'low');
r = await report(bob, r.b.id, { reason: 'knees', note: 'Her knees touch the floor in the second half of the video' });
ok(r.b.upheld === true, 'a specific reason is accepted by the app');
st = await state(alice);
ok(me(st).todayCount === 2, 'the rejected video no longer counts');
const rej = st.feed.find((v) => v.review_status === 'rejected');
ok(rej && rej.review_reason === 'knees' && rej.reviewer === 'Bob' && rej.deleted, 'the feed shows who reported it and why; the file is gone');

// a confident count needs a more specific reason
const c1 = (await up(alice, 0, 8, 'high', 12)).b.id;
r = await report(bob, c1, { reason: 'depth', note: 'not low enough really' });
ok(r.b.upheld === false, 'confident count + vague reason: turned down');
const c2 = (await up(alice, 0, 8, 'high', 12)).b.id;
r = await report(bob, c2, { reason: 'count', note: 'I counted 12 in the video' });
ok(r.b.upheld === false, 'reps claim higher than counted: turned down');
// that is the third refusal today
const c3 = (await up(alice, 0, 8, 'high', 12)).b.id;
r = await report(bob, c3, { reason: 'count', note: 'I counted only 5 good ones' });
ok(r.s === 429, 'three refused reports in a day lock reporting until tomorrow');

// the app's own measurement can back a report
const bob2 = who('Cy'); const inv2 = await call(alice, 'POST', '/api/invites');
await call(bob2, 'POST', '/api/signup', { name: 'Cy', pin: '1234', invite: inv2.b.token });
const fast = (await up(alice, 0, 10, 'high', 4)).b.id;
r = await report(bob2, fast, { reason: 'cut', note: 'looks sped up to me' });
ok(r.b.upheld === true, 'ten push-ups in four seconds: "sped up" holds up');
const few = (await up(alice, 0, 8, 'high', 12)).b.id;
r = await report(bob2, few, { reason: 'count', note: 'I counted only 5 good ones' });
ok(r.b.upheld === true, '"I counted 5" against 8 holds up');

// a friend counted 10 where the app said 12: they can set the right number
const rc = (await up(alice, 0, 12, 'high', 14)).b.id;
const recount = (u, id, extra) => call(u, 'POST', `/api/videos/${id}/recount`, { watched: true, ...extra });
const todayOf = async (u) => me(await state(u)).todayCount;
const before = await todayOf(alice);
ok((await recount(alice, rc, { count: 10 })).s === 404, 'you cannot change your own count by recount');
ok((await call(bob2, 'POST', `/api/videos/${rc}/recount`, { count: 10 })).s === 400, 'watching is required to change a count');
ok((await recount(bob2, rc, { count: 12 })).s === 400 && (await recount(bob2, rc, { count: 15 })).s === 400, 'a count can only be lowered');
ok((await recount(bob2, rc, { count: 3 })).s === 400, 'far below the app count: report it instead');
r = await recount(bob2, rc, { count: 10 });
ok(r.s === 200 && r.b.count === 10, 'a friend sets the count to 10');
ok(before - (await todayOf(alice)) === 2, 'the day total follows the new count');
const rcv = (await state(alice)).feed.find((v) => v.id === rc);
ok(rcv.count === 10 && rcv.recount_from === 12 && rcv.recounter === 'Cy', 'the card shows who changed it, from what');
ok((await recount(bob2, rc, { count: 9 })).s === 400, 'one say per friend');

// the window closes: the file goes and reports stop
await sleep(4500);
st = await state(alice);
const kept = st.feed.find((v) => v.id === id1);
ok(kept.review_reason === 'ai-final' && kept.deleted, 'after the window the cloud copy is deleted');
r = await report(bob, id1, { reason: 'knees', note: 'Knees were on the floor at the start' });
ok(r.s === 400, 'cannot report after the window');
// renaming: once a day, names stay unique
r = await call(bob, "POST", "/api/rename", { name: "Bobby" });
ok(r.s === 200 && (await state(bob)).me === "Bobby", "you can rename yourself");
ok((await call(bob, "POST", "/api/rename", { name: "Bob2" })).s === 429, "only once a day");
ok((await call(alice, "POST", "/api/rename", { name: "Bobby" })).s === 409, "a taken name is refused");
ok((await state(alice)).feed.some((v) => v.reviewer === "Bobby"), "old reports show the new name");
console.log(`review api test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
