// Shop day off. Needs a fresh local Worker:  npx wrangler dev --local --port 8792 --var SETUP_CODE:localtest --persist-to <dir>
// run: node test/dayoff.flow.mjs <dir>
import fs from 'node:fs'; import { execSync } from 'node:child_process';
const B = 'http://localhost:8792', P = process.argv[2];
const video = fs.readFileSync(new URL('./sample.mp4', import.meta.url)); let cookie = '';
const call = async (m, p, body, raw) => { const r = await fetch(B + p, { method: m, headers: { cookie, ...(raw ? { 'content-type': 'video/mp4' } : body ? { 'content-type': 'application/json' } : {}) }, body: raw ? video : body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0]; return { s: r.status, b: await r.json().catch(() => ({})) }; };
const utc = (o) => new Date(Date.now() + o * 864e5).toISOString().slice(0, 10);
const state = async () => (await call('GET', `/api/state?today=${utc(0)}`)).b;
let pass = 0, fail = 0; const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
await call('POST', '/api/signup', { name: 'Sick', pin: '1234', setup: 'localtest' });
ok((await call('POST', '/api/dayoff', { day: utc(0) })).s === 400, 'no streak: nothing to protect');
await call('POST', `/api/videos?day=${utc(-1)}&count=1&duration=3&method=e&confidence=high`, null, true);
let st = await state();
ok(st.shop.dayOff.price === 100, 'a day off costs 100 gems at first');
execSync(`npx wrangler d1 execute pushup-streak-db --local --persist-to "${P}" --command "UPDATE wallet SET gems=10"`, { stdio: 'ignore' });
ok((await call('POST', '/api/dayoff', { day: utc(0) })).s === 400, 'too few gems: refused');
execSync(`npx wrangler d1 execute pushup-streak-db --local --persist-to "${P}" --command "UPDATE wallet SET gems=500"`, { stdio: 'ignore' });
let r = await call('POST', '/api/dayoff', { day: utc(0) });
ok(r.s === 200 && r.b.price === 100 && r.b.wallet.gems === 400 && r.b.streak.restedToday, 'bought: 100 gems paid, today is a rest day');
st = await state(); const me = st.crew[0];
ok(me.restedToday && me.streak === 1 && me.todayTarget === 2, 'streak kept and the target did not jump');
ok(st.shop.dayOff.price === 150, 'the next day off now costs 150');
ok((await call('POST', '/api/dayoff', { day: utc(0) })).s === 400, 'cannot buy a second day off for the same day');
console.log(`day off flow: ${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
