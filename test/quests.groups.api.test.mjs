// Run against a fresh local Worker started with: --var DELETE_AFTER_REVIEW:0 --var REVIEW_AUTO_SECONDS:3   (default chest cost: 1 key)
import { readFileSync } from 'node:fs';
const BASE = process.env.BASE || 'http://localhost:8787';
const video = readFileSync(new URL('./sample.mp4', import.meta.url));
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
const who = (name) => ({ name, cookie: '' });
const call = async (u, method, path, body, raw) => {
  const r = await fetch(BASE + path, { method, headers: { cookie: u.cookie, ...(raw ? { 'content-type': 'video/mp4' } : body ? { 'content-type': 'application/json' } : {}) }, body: raw ? video : body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) u.cookie = sc.split(';')[0];
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const utc = (off) => new Date(Date.now() + off * 864e5).toISOString().slice(0, 10);
const today = utc(0);
const state = async (u) => (await call(u, 'GET', `/api/state?today=${today}`)).body;
const up = (u, count, quest) => call(u, 'POST', `/api/videos?day=${today}&count=${count}&duration=3&method=elbow&confidence=high${quest ? '&quest=' + encodeURIComponent(quest) : ''}`, null, true);
const joinWith = async (u, token) => (await call(u, 'POST', '/api/signup', { name: u.name, pin: '1234', invite: token })).status;

const A = who('Ann'), B = who('Bo'), C = who('Cy'), D = who('Di');
await call(A, 'POST', '/api/signup', { name: A.name, pin: '1234', setup: process.env.SETUP_CODE });

// ---------- groups ----------
ok((await call(A, 'POST', '/api/crews', { name: 'x' })).status === 400, 'group name too short is refused');
const g = await call(A, 'POST', '/api/crews', { name: 'Gym Squad' });
ok(g.status === 200 && g.body.id, 'a group is created');
let st = await state(A);
ok(st.crews.length === 1 && st.crews[0].name === 'Gym Squad' && st.crews[0].members.join() === 'Ann', 'it shows up with its members');
ok(st.claimed.includes(5001) && st.wallet.gems >= 5, 'Founding member achievement pays');

const inv1 = (await call(A, 'POST', '/api/invites', { crew_id: g.body.id })).body;
ok(inv1.crew === 'Gym Squad', 'invite is for the group');
const prev = await (await fetch(BASE + '/api/invite/' + inv1.token)).json();
ok(prev.crew === 'Gym Squad' && prev.inviter === 'Ann', 'invite preview names the group');
ok((await joinWith(B, inv1.token)) === 200, 'Bo joins through the group invite');
st = await state(B);
ok(st.crews.length === 1 && st.crews[0].members.join() === 'Ann,Bo', 'Bo is in the group');
ok(st.crew.some((c) => c.name === 'Ann' && c.inCrews.includes(g.body.id)), 'friends carry their group ids');

const inv2 = (await call(A, 'POST', '/api/invites')).body; // plain invite: friend of Ann only
ok((await joinWith(C, inv2.token)) === 200, 'Cy joins by a plain invite');
st = await state(B);
ok(!st.crew.some((c) => c.name === 'Cy'), 'Cy is not Bo\'s friend');

const inv3 = (await call(B, 'POST', '/api/invites', { crew_id: g.body.id })).body; // a member can invite too
ok((await joinWith(D, inv3.token)) === 200, 'Di joins through Bo');
st = await state(A);
ok(['Bo', 'Di', 'Cy'].every((n) => st.crew.some((c) => c.name === n)), 'Ann sees everyone');
st = await state(D);
ok(st.crew.some((c) => c.name === 'Ann') && st.crew.some((c) => c.name === 'Bo') && !st.crew.some((c) => c.name === 'Cy'), 'Di is friends with the whole group, not with Cy');
ok((await call(C, 'POST', '/api/invites', { crew_id: g.body.id })).status === 404, 'a non-member cannot invite to a group');

// a second group, and an existing friend accepting a group invite while logged in
const g2 = await call(A, 'POST', '/api/crews', { name: 'Work' });
const inv4 = (await call(A, 'POST', '/api/invites', { crew_id: g2.body.id })).body;
ok((await call(C, 'POST', '/api/invite/accept', { token: inv4.token })).status === 200, 'Cy accepts a group invite while logged in');
st = await state(A);
ok(st.crews.length === 2, 'Ann is in two groups');
st = await state(C);
ok(st.crews.length === 1 && st.crews[0].name === 'Work', 'Cy is only in Work');

const leave = await call(D, 'POST', `/api/crews/${g.body.id}/leave`);
st = await state(D);
ok(leave.status === 200 && st.crews.length === 0 && st.crew.some((c) => c.name === 'Ann'), 'leaving a group keeps the friendships');
ok((await call(D, 'POST', `/api/crews/${g.body.id}/leave`)).status === 404, 'cannot leave twice');

// ---------- quests ----------
st = await state(A);
const quests = st.quests.today;
ok(quests.length === 5 && quests.map((q) => q.tier).join() === '1,2,3,4,5', 'five quests a day, easy to brutal');
ok(JSON.stringify((await state(B)).quests.today.map((q) => q.id)) === JSON.stringify(quests.map((q) => q.id)), 'everybody gets the same quests');
const q = quests[0];
ok((await up(A, q.reps - 1, q.id)).status === 400, 'a quest video needs enough reps');
ok((await up(A, q.reps, 'bogus:quest')).status === 400, 'a made-up quest is refused');
ok((await call(A, 'POST', `/api/videos?day=${today}&count=${q.reps}&duration=3&method=elbow&confidence=medium&quest=${encodeURIComponent(q.id)}`, null, true)).status === 400, 'an unsure count cannot finish a quest');

const gemsBefore = (await state(A)).wallet.gems;
let r = await up(A, q.reps, q.id);
ok(r.status === 200 && r.body.status === 'approved', 'the quest video counts at once, no friend needs to approve');
ok((await state(A)).wallet.gems === gemsBefore, 'gems wait until the report window closes');
let seen = (await state(B)).feed.find((v) => v.id === r.body.id);
ok(seen.quest && seen.quest.reps === q.reps, 'friends see the quest on the video');
await sleep(4500);
st = await state(A);
ok(st.wallet.gems >= gemsBefore + q.gems, `the quest pays at least ${q.gems} gems once the window closed (plus the First quest achievement)`);
ok(st.quests.today[0].done === 1 && st.claimed.includes(3001), 'quest counted, First quest achievement');

// a reported quest video that the app agrees with pays nothing
r = await up(A, q.reps, q.id);
const g1 = (await state(A)).wallet.gems;
const bad = await call(B, 'POST', `/api/videos/${r.body.id}/report`, { watched: true, reason: 'quest', note: 'This was normal push-ups, not the style the quest asks for' });
ok(bad.status === 200 && bad.body.upheld === true, 'a report that the app agrees with (wrong style) is upheld');
await sleep(4500);
ok((await state(A)).wallet.gems === g1, 'the rejected quest pays nothing');

// grind: as many as you like, up to the daily cap
let paid = 1;
for (let i = 0; i < 14; i++) {
  const u = await up(A, q.reps, q.id);
  if (u.status !== 200) break;
}
await sleep(4500);
st = await state(A);
paid = st.quests.today.reduce((t, x) => t + x.done, 0);
ok(paid === 12 && st.quests.paidToday === 12 && st.quests.cap === 12, 'paid quests stop at the daily cap (12)');
ok(st.claimed.includes(3002), 'Quest runner achievement after 10 quests');
ok(st.claimed.includes(1001) && st.claimed.includes(2001), 'push-up total and big-day achievements pay too');
ok(st.progress.quests === 12 && st.progress.total >= 100, 'progress numbers are reported');

// ---------- the chest costs one key now ----------
const keys = st.wallet.keys;
ok(st.wallet.chestCost === 1 && keys >= 1, 'chest costs 1 key');
const sp = await call(A, 'POST', '/api/spin');
ok(sp.status === 200 && sp.body.prize?.id, 'one key opens a chest');

console.log(`quests+groups: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
