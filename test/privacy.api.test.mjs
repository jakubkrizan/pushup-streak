// Video privacy + public sign-up bot check. Run against a fresh Worker started with --var OPEN_SIGNUP:1
// (BASE and SETUP_CODE env vars like the other api tests)
import fs from 'node:fs'; import crypto from 'node:crypto';
const BASE = process.env.BASE || 'http://localhost:8789', SETUP = process.env.SETUP_CODE || 'localtest';
const video = fs.readFileSync(new URL('./sample.mp4', import.meta.url));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
const who = () => ({ cookie: '' });
const call = async (u, m, p, body, raw) => { const r = await fetch(BASE + p, { method: m, headers: { cookie: u.cookie, ...(raw ? { 'content-type': 'video/mp4' } : body ? { 'content-type': 'application/json' } : {}) }, body: raw ? video : body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) u.cookie = sc.split(';')[0]; return { s: r.status, b: await r.json().catch(() => ({})) }; };
const utc = (o = 0) => new Date(Date.now() + o * 864e5).toISOString().slice(0, 10);
const up = (u, count = 3) => call(u, 'POST', `/api/videos?day=${utc()}&count=${count}&duration=3&method=e&confidence=high`, null, true);
const media = async (u, id) => (await fetch(BASE + '/media/' + id, { headers: { cookie: u.cookie } })).status;
const state = async (u) => (await call(u, 'GET', `/api/state?today=${utc()}`)).b;
function solve({ c, bits }) { for (let n = 0; ; n++) { const d = crypto.createHash('sha256').update(`${c}:${n}`).digest(); let z = 0; for (const b of d) { if (b === 0) { z += 8; continue; } z += Math.clz32(b) - 24; break; } if (z >= bits) return n; } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const alice = who(), bob = who();
ok((await call(alice, 'GET', '/api/status')).b.open === true, 'status says sign-up is open');
await call(alice, 'POST', '/api/signup', { name: 'Alice', pin: '1234', setup: SETUP });

// alone: nobody needs to watch it, so it is not kept in the cloud at all
let r = await up(alice);
ok(r.s === 200 && r.b.status === 'approved', 'solo video counts at once');
ok((await media(alice, r.b.id)) === 410, 'solo video is not stored in the cloud');
let st = await state(alice);
ok(st.crew[0].todayCount === 3, 'the count stays even though the file is gone');
ok(st.feed[0].deleted === true || st.feed[0].deleted === 1, 'feed shows it as removed');

// with a friend: stored for the review, deleted afterwards
const inv = await call(alice, 'POST', '/api/invites');
await call(bob, 'POST', '/api/signup', { name: 'Bob', pin: '1234', invite: inv.b.token });
r = await up(bob);
ok(r.b.status === 'pending' && (await media(alice, r.b.id)) === 200, 'with friends the video is kept so a friend can watch it');
const id1 = r.b.id;
ok((await call(alice, 'POST', `/api/videos/${id1}/review`, { verdict: 'approve' })).s === 200, 'friend accepts');
ok((await media(alice, id1)) === 410, 'cloud copy deleted after the review (accepted)');
r = await up(bob); const id2 = r.b.id;
ok((await call(alice, 'POST', `/api/videos/${id2}/review`, { verdict: 'reject', watched: true, reason: 'knees' })).s === 200, 'friend sends one back');
ok((await media(bob, id2)) === 410, 'cloud copy deleted after the review (sent back)');
st = await state(bob);
ok(st.crew.find((c) => c.name === 'Bob').todayCount === 3, 'only the accepted video counts');

// at most 5 videos waiting at once
for (let i = 0; i < 5; i++) await up(bob);
r = await up(bob);
ok(r.s === 429, 'a sixth video waiting for review is refused');

// public sign-up needs the human check
const anon = who();
ok((await call(anon, 'POST', '/api/signup', { name: 'Botty', pin: '1234' })).s === 400, 'no puzzle: refused');
let ch = (await call(anon, 'GET', '/api/challenge')).b;
const n0 = solve(ch);
ok((await call(anon, 'POST', '/api/signup', { name: 'Botty', pin: '1234', c: ch.c, n: n0 })).s === 400, 'solved too fast: refused');
await sleep(1700);
ok((await call(anon, 'POST', '/api/signup', { name: 'Botty', pin: '1234', c: ch.c, n: n0 + 1 })).s === 400, 'wrong answer: refused');
ch = (await call(anon, 'GET', '/api/challenge')).b; const n1 = solve(ch); await sleep(1700);
ok((await call(anon, 'POST', '/api/signup', { name: 'Botty', pin: '1234', c: ch.c, n: n1, website: 'http://spam' })).s === 400, 'filled the hidden trap field: refused');
ch = (await call(anon, 'GET', '/api/challenge')).b; const n2 = solve(ch); await sleep(1700);
r = await call(anon, 'POST', '/api/signup', { name: 'Human1', pin: '1234', c: ch.c, n: n2 });
ok(r.s === 200, 'a real puzzle answer creates the account');
r = await call(who(), 'POST', '/api/signup', { name: 'Human1b', pin: '1234', c: ch.c, n: n2 });
ok(r.s === 400, 'the same puzzle cannot be used twice');
ok((await state(anon)).crew.length === 1, 'a public sign-up starts with no friends and sees nobody else');
// per-address limit (3 a day): Human1 used one, make two more, the fourth is refused
for (const name of ['Human2', 'Human3']) { const c = (await call(who(), 'GET', '/api/challenge')).b; const n = solve(c); await sleep(1700); const x = await call(who(), 'POST', '/api/signup', { name, pin: '1234', c: c.c, n }); ok(x.s === 200, name + ' signs up'); }
const c4 = (await call(who(), 'GET', '/api/challenge')).b; const n4 = solve(c4); await sleep(1700);
ok((await call(who(), 'POST', '/api/signup', { name: 'Human4', pin: '1234', c: c4.c, n: n4 })).s === 400, 'fourth sign-up from the same address in a day is refused');
console.log(`privacy api test: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
