// Group owner tools, profiles. Run against a fresh local Worker:  --var DELETE_AFTER_REVIEW:0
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
const today = new Date().toISOString().slice(0, 10);
const state = async (u) => (await call(u, 'GET', `/api/state?today=${today}`)).b;
const up = (u, count) => call(u, 'POST', `/api/videos?day=${today}&count=${count}&duration=3&method=elbow&confidence=high`, null, true);
const join = async (u, token) => call(u, 'POST', '/api/signup', { name: u.name, pin: '1234', invite: token });

const A = who('Ann'), B = who('Bo'), C = who('Cy'), D = who('Di');
await call(A, 'POST', '/api/signup', { name: 'Ann', pin: '1234', setup: process.env.SETUP_CODE });
await join(B, (await call(A, 'POST', '/api/invites')).b.token);
await join(C, (await call(A, 'POST', '/api/invites')).b.token); // Ann's friend, not in any group yet
await join(D, (await call(B, 'POST', '/api/invites')).b.token); // Bo's friend only

const g = (await call(A, 'POST', '/api/crews', { name: 'Gym Squad' })).b.id;
let st = await state(A);
ok(st.crews[0].owner === 'Ann' && st.crews[0].mine === true, 'the creator owns the group');

// add a friend to the group
ok((await call(B, 'POST', `/api/crews/${g}/add`, { name: 'Cy' })).s === 404, 'a non-member cannot add anyone');
ok((await call(A, 'POST', `/api/crews/${g}/add`, { name: 'Zed' })).s === 404, 'unknown name');
ok((await call(A, 'POST', `/api/crews/${g}/add`, { name: 'Di' })).s === 400, 'you can only add your own friends');
ok((await call(A, 'POST', `/api/crews/${g}/add`, { name: 'Bo' })).s === 200, 'owner adds a friend');
ok((await call(A, 'POST', `/api/crews/${g}/add`, { name: 'Cy' })).s === 200, 'owner adds a second friend');
st = await state(B);
ok(st.crews[0].members.join() === 'Ann,Bo,Cy' && st.crews[0].mine === false, 'members see the group, not as owner');
ok((await state(C)).crew.some((c) => c.name === 'Bo'), 'joining through the owner makes members friends');
ok((await call(B, 'POST', `/api/crews/${g}/add`, { name: 'Di' })).s === 403, 'only the owner can add');

// hand the group over
ok((await call(B, 'POST', `/api/crews/${g}/transfer`, { name: 'Cy' })).s === 403, 'only the owner can hand it over');
ok((await call(A, 'POST', `/api/crews/${g}/transfer`, { name: 'Di' })).s === 400, 'the new owner has to be a member');
ok((await call(A, 'POST', `/api/crews/${g}/transfer`, { name: 'Bo' })).s === 200, 'owner hands the group to Bo');
ok((await state(B)).crews[0].mine === true && (await state(A)).crews[0].mine === false, 'Bo owns it now, Ann does not');
ok((await call(B, 'POST', `/api/crews/${g}/add`, { name: 'Di' })).s === 200, 'the new owner can add their friends');
// an owner who leaves passes the group on
await call(B, 'POST', `/api/crews/${g}/leave`);
st = await state(A);
ok(st.crews[0].members.includes('Di') && !st.crews[0].members.includes('Bo') && st.crews[0].owner !== 'Bo', 'when the owner leaves, someone else becomes owner');

// push-ups for the leaderboard and the profile
await up(A, 1); await up(C, 1); await up(C, 1);
st = await state(A);
const row = (n) => st.crew.find((c) => c.name === n);
ok(row('Ann').totalPushups === 1 && row('Cy').totalPushups === 2 && row('Cy').todayPushups === 2, 'the numbers the leaderboard needs are in the state');

// profile
let p = await call(A, 'GET', `/api/profile/Cy?today=${today}`);
ok(p.s === 200 && p.b.name === 'Cy' && p.b.totalPushups === 2 && p.b.feed.length === 2 && p.b.achievements.length >= 1, 'a friend profile has numbers, achievements and videos');
ok(p.b.feed.every((v) => v.name === 'Cy' && 'review_reason' in v), 'profile videos carry what a card needs');
ok((await call(A, 'GET', `/api/profile/Ann?today=${today}`)).s === 200, 'your own profile works');
ok((await call(B, 'GET', `/api/profile/Di?today=${today}`)).s === 200, 'a friend of mine is visible');
const E = who('Ed'); await join(E, (await call(D, 'POST', '/api/invites')).b.token);
ok((await call(C, 'GET', `/api/profile/Ed?today=${today}`)).s === 404, 'a stranger profile is not visible');
ok((await call(who('x'), 'GET', `/api/profile/Cy?today=${today}`)).s === 401, 'logged out: refused');
console.log(`profile+groups api test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
