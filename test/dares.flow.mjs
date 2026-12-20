// Gem shop dares. Needs a fresh local Worker:  npx wrangler dev --local --port 8791 --var SETUP_CODE:localtest --var REVIEW_AUTO_SECONDS:3 --persist-to <dir>
// run: node test/dares.flow.mjs <dir>
import fs from 'node:fs'; import { execSync } from 'node:child_process';
const B = 'http://localhost:8791', P = process.argv[2];
const video = fs.readFileSync(new URL('./sample.mp4', import.meta.url));
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
const who = () => ({ cookie: '' });
const call = async (u, m, p, body, raw) => { const r = await fetch(B + p, { method: m, headers: { cookie: u.cookie, ...(raw ? { 'content-type': 'video/mp4' } : body ? { 'content-type': 'application/json' } : {}) }, body: raw ? video : body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) u.cookie = sc.split(';')[0]; return { s: r.status, b: await r.json().catch(() => ({})) }; };
const utc = (o) => new Date(Date.now() + o * 864e5).toISOString().slice(0, 10);
const state = async (u) => (await call(u, 'GET', `/api/state?today=${utc(0)}`)).b;
const row = (st, n) => st.crew.find((c) => c.name === n);
const dare = (u, to, kind, x) => call(u, 'POST', '/api/dares', { to, day: utc(0), kind, ...(kind === 'extra' ? { n: x } : { id: x }) });
const up = (u, count) => call(u, 'POST', `/api/videos?day=${utc(0)}&count=${count}&duration=3&method=elbow&confidence=high`, null, true);
const alice = who(), bob = who();
await call(alice, 'POST', '/api/signup', { name: 'Alice', pin: '1234', setup: 'localtest' });
const inv = await call(alice, 'POST', '/api/invites');
await call(bob, 'POST', '/api/signup', { name: 'Bob', pin: '1234', invite: inv.b.token });
await state(alice); await state(bob);
execSync(`npx wrangler d1 execute pushup-streak-db --local --persist-to "${P}" --command "UPDATE wallet SET gems=100"`, { stdio: 'ignore' });

let r = await dare(alice, 'Bob', 'extra', 10);
ok(r.s === 200 && r.b.wallet.gems === 75, 'a +10 dare costs 25 gems');
let st = await state(bob);
ok(row(st, 'Bob').todayTarget === 11, "Bob's target today is 1 + 10");
ok(st.dares.incoming.length === 1 && st.dares.incoming[0].other === 'Alice' && st.dares.incoming[0].reward === 12, 'Bob sees who dared him and what he earns for finishing');
ok((await state(alice)).dares.sent.length === 1, 'Alice sees what she sent');
r = await dare(alice, 'Bob', 'extra', 100);
ok(r.s === 400 && (await state(alice)).wallet.gems === 75, 'over the daily limit: refused, no gems taken');
ok((await dare(bob, 'Alice', 'extra', 100)).s === 400, 'not enough gems: refused');
ok((await dare(alice, 'Alice', 'extra', 5)).s === 404, 'cannot dare yourself');
ok((await call(alice, 'POST', '/api/dares', { to: 'Bob', day: utc(0), kind: 'extra', n: 7 })).s === 400, 'only the listed sizes exist');
r = await dare(alice, 'Bob', 'challenge', 'slow');
ok(r.s === 200 && r.b.wallet.gems === 60, 'a video dare costs 15 gems');
ok((await dare(alice, 'Bob', 'challenge', 'slow')).s === 400, 'the same dare twice is refused');

// Bob does it. Friends see the dare, and can report the video if it was not done (the app checks the reason).
await up(bob, 11);
st = await state(alice);
const v1 = st.feed.find((v) => v.name === 'Bob');
ok(v1.dares.length === 1 && v1.dares[0].from === 'Alice' && /Slow reps/.test(v1.dares[0].text), 'friends see the dare that came with the video');
r = await call(alice, 'POST', `/api/videos/${v1.id}/report`, { watched: true, reason: 'dare', note: 'He did normal speed push-ups, not slow reps like the dare says' });
ok(r.s === 200 && r.b.upheld === true, 'reported and upheld: the dare was not done');
st = await state(bob);
ok(st.dares.incoming.filter((d) => d.status === 'open').length === 2, 'both dares are still open after a rejection');
await up(bob, 11);
await new Promise((res) => setTimeout(res, 4500)); // the report window closes (REVIEW_AUTO_SECONDS:3), then the dares pay
st = await state(bob);
ok(row(st, 'Bob').doneToday && st.wallet.gems === 100 + 12 + 7, 'Bob finished: he earns half of each dare in gems (12 + 7)');
ok(st.dares.incoming.every((d) => d.status === 'done'), 'dares marked done');
ok((await dare(alice, 'Bob', 'extra', 5)).s === 400, 'cannot dare someone who already finished today');
console.log(`dares flow: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
