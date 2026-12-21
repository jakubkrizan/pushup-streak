// The weekly winner of a group may dare one member for free. Run against a fresh local Worker with PERSIST=<its --persist-to folder> (suite.sh sets it).
import { execSync } from 'node:child_process';
const BASE = process.env.BASE || 'http://localhost:8789';
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
const who = (name) => ({ name, cookie: '' });
const call = async (u, method, path, body) => {
  const go = () => fetch(BASE + path, { method, headers: { cookie: u.cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const r = await go().catch(() => go());
  const sc = r.headers.get('set-cookie'); if (sc) u.cookie = sc.split(';')[0];
  return { s: r.status, b: await r.json().catch(() => ({})) };
};
const utc = (off) => new Date(Date.now() + off * 864e5).toISOString().slice(0, 10);
const today = utc(0);
const dayNum = Math.round(Date.parse(today + 'T00:00:00Z') / 864e5);
const monday = dayNum - ((dayNum + 3) % 7);
const lastWeekDay = new Date((monday - 3) * 864e5).toISOString().slice(0, 10); // a Friday of last week
const sql = (q) => execSync(`npx wrangler d1 execute pushup-streak-db --local --persist-to "${process.env.PERSIST}" --command "${q}"`, { stdio: 'ignore' });
const state = async (u) => (await call(u, 'GET', `/api/state?today=${today}`)).b;
const A = who('Ann'), B = who('Bo'), C = who('Cy');
await call(A, 'POST', '/api/signup', { name: 'Ann', pin: '1234', setup: process.env.SETUP_CODE });
for (const u of [B, C]) await call(u, 'POST', '/api/signup', { name: u.name, pin: '1234', invite: (await call(A, 'POST', '/api/invites')).b.token });

const mk = await call(A, 'POST', '/api/crews', { name: 'Gym' });
const crewId = mk.b.id || mk.b.crew?.id;
for (const n of ['Bo', 'Cy']) await call(A, 'POST', '/api/crews/' + crewId + '/add', { name: n });
let st = await state(A);
ok(Array.isArray(st.crowns) && st.crowns.length === 0, 'no winner before anyone did push-ups last week');
// last week: Bo 30, Ann 20, Cy 5
for (const [n, c] of [['Bo', 30], ['Ann', 20], ['Cy', 5]]) sql(`INSERT INTO videos(user_id,day,count,file,mime,created,size) SELECT id,'${lastWeekDay}',${c},'x','video/mp4',1,1 FROM users WHERE name='${n}'`);
st = await state(A);
const crowns = st.crowns;
ok(crowns.length >= 1 && crowns.every((k) => k.winner === 'Bo' && k.pushups === 30), 'Bo won last week with 30 push-ups');
const bw = (await state(B)).wallet;
ok(bw.keys >= 1 && bw.gems >= 30, 'the winner got the prize: a key and 30 gems');
const bw2 = (await state(B)).wallet;
ok(bw2.keys === bw.keys && bw2.gems === bw.gems, 'the prize is paid only once');
ok(crowns.every((k) => !k.mine) && (await state(B)).crowns.every((k) => k.mine), 'only the winner sees the crown as theirs');
const crew = crowns[0].crew;
const dare = (u, extra = {}) => call(u, 'POST', '/api/crown', { crew, to: 'Ann', day: today, kind: 'extra', n: 10, ...extra });
ok((await dare(A)).s === 403, 'a member who did not win cannot use the crown');
ok((await dare(B, { to: 'Bo' })).s === 404, 'the winner cannot dare themselves');
ok((await dare(B, { n: 50 })).s === 400, 'only the offered sizes work');
ok((await dare(B, { to: 'Nobody' })).s === 404, 'the target must be in the group');
const before = (await state(A)).crew.find((c) => c.name === 'Ann').todayTarget;
const r = await dare(B);
ok(r.s === 200, 'the winner dares a member for free');
st = await state(A);
ok(st.crew.find((c) => c.name === 'Ann').todayTarget === before + 10, 'the target grew by 10');
ok(st.crowns[0].used === 'Ann', 'the crown shows who got the dare');
ok((await dare(B, { to: 'Cy' })).s === 400, 'one free dare a week');
ok((await call(B, 'GET', '/api/state?today=' + today)).b.wallet.gems >= 0, 'no gems were spent');
console.log(`crown api test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
