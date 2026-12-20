// Rest-pass flow. Needs a fresh local Worker on :8790 (npx wrangler dev --local --port 8790 --var SETUP_CODE:localtest --persist-to <dir>); run: node test/rest.flow.mjs <dir>
import fs from 'node:fs'; import { execSync } from 'node:child_process';
const B = 'http://localhost:8790', P = process.argv[2];
const video = fs.readFileSync('test/sample.mp4'); let cookie = '';
const call = async (m, p, body, raw) => { const r = await fetch(B + p, { method: m, headers: { cookie, ...(raw ? { 'content-type': 'video/mp4' } : body ? { 'content-type': 'application/json' } : {}) }, body: raw ? video : body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { s: r.status, b: await r.json().catch(() => ({})) }; };
const utc = (o) => new Date(Date.now() + o * 864e5).toISOString().slice(0, 10);
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
await call('POST', '/api/signup', { name: 'Sick', pin: '1234', setup: 'localtest' });
await call('POST', `/api/videos?day=${utc(-1)}&count=1&duration=3&method=e&confidence=high`, null, true);
let st = (await call('GET', `/api/state?today=${utc(0)}`)).b; let me = st.crew[0];
ok(me.streak === 1 && !me.doneToday && me.todayTarget === 2, 'before: streak 1, today needs 2');
ok((await call('POST', '/api/rest', { day: utc(0) })).s === 400, 'no pass in wallet -> refused');
execSync(`npx wrangler d1 execute pushup-streak-db --local --persist-to "${P}" --command "UPDATE wallet SET passes=1"`, { stdio: 'ignore' });
const r = await call('POST', '/api/rest', { day: utc(0) });
ok(r.s === 200 && r.b.wallet.passes === 0 && r.b.streak.restedToday, 'rest pass used, pass consumed');
st = (await call('GET', `/api/state?today=${utc(0)}`)).b; me = st.crew[0];
ok(me.restedToday && me.streak === 1 && me.todayTarget === 2, 'resting: streak safe, target still 2');
ok((await call('POST', '/api/rest', { day: utc(0) })).s === 400, 'cannot rest the same day twice');
// tomorrow's view (simulated): day after, doing 2 push-ups continues the streak at day 2 (not day 3)
const next = (await call('GET', `/api/state?today=${utc(1)}`)).b.crew[0];
ok(next.streak === 1 && next.todayTarget === 2, 'next day: streak survived the rest day, target is 2 not 3');
console.log(`rest flow: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
