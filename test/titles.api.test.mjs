// Titles with powers, and the five daily quests. Run against a fresh local Worker started with:
//   --var DELETE_AFTER_REVIEW:0 --var REVIEW_AUTO_SECONDS:3     and PERSIST=<its --persist-to folder> (suite.sh sets it)
import { readFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
const BASE = process.env.BASE || 'http://localhost:8789';
const video = readFileSync(new URL('./sample.mp4', import.meta.url));
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
const who = (name) => ({ name, cookie: '' });
const call = async (u, method, path, body, raw) => {
  const go = () => fetch(BASE + path, { method, headers: { cookie: u.cookie, ...(raw ? { 'content-type': 'video/mp4' } : body ? { 'content-type': 'application/json' } : {}) }, body: raw ? video : body ? JSON.stringify(body) : undefined });
  const r = await go().catch(() => go()); // a socket idle during the slow database command may have closed
  const sc = r.headers.get('set-cookie'); if (sc) u.cookie = sc.split(';')[0];
  return { s: r.status, b: await r.json().catch(() => ({})) };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const utc = (off) => new Date(Date.now() + off * 864e5).toISOString().slice(0, 10);
const today = utc(0), yesterday = utc(-1);
const state = async (u) => (await call(u, 'GET', `/api/state?today=${today}`)).b;
const up = (u, count, day = today, quest) => call(u, 'POST', `/api/videos?day=${day}&count=${count}&duration=3&method=elbow&confidence=high${quest ? '&quest=' + encodeURIComponent(quest) : ''}`, null, true);
const join = (u, token) => call(u, 'POST', '/api/signup', { name: u.name, pin: '1234', invite: token });
const give = (name, titles) => { // put titles straight into the local database (the wheel is luck)
  for (const t of titles) execSync(`npx wrangler d1 execute pushup-streak-db --local --persist-to "${process.env.PERSIST}" --command "INSERT OR IGNORE INTO titles(user_id,title) SELECT id,'${t}' FROM users WHERE name='${name}'"`, { stdio: 'ignore' });
};
const me = (s) => s.crew.find((c) => c.name === s.me);

const A = who('Ann'), B = who('Bo'), C = who('Cy');
await call(A, 'POST', '/api/signup', { name: 'Ann', pin: '1234', setup: process.env.SETUP_CODE });
await join(B, (await call(A, 'POST', '/api/invites')).b.token);
await join(C, (await call(A, 'POST', '/api/invites')).b.token);
// a streak of one day each, so today needs 2
for (const u of [A, B, C]) await up(u, 4, yesterday);

// five quests a day
let st = await state(A);
const qs = st.quests.today;
ok(qs.length === 5 && qs.map((q) => q.tier).join() === '1,2,3,4,5', 'five quests a day, easy to brutal');
ok(qs[0].gems === 10 && qs[1].gems === 25 && qs[2].gems === 50 && qs[3].keys === 2 && qs[4].keys === 5 && qs[3].gems === 0, 'rewards: 10, 25, 50 gems, then 2 and 5 keys');

give('Ann', ['Iron Elbows', 'Rep Machine', 'Plank Whisperer', 'Night Owl', 'Gem Hoarder']);
st = await state(A);
ok(st.titles.owned.length === 5 && st.titles.equipped === 'Gem Hoarder' && st.titles.catalog['Iron Elbows'].kind === 'ease', 'titles are listed, the newest is worn, abilities are described');
ok(me(st).title === 'Gem Hoarder', 'the worn title shows next to the name');
ok((await call(A, 'POST', '/api/title', { title: 'Beast Mode' })).s === 400, 'you cannot wear a title you do not own');
ok((await call(A, 'POST', '/api/title', { title: 'Iron Elbows' })).s === 200 && (await state(A)).titles.equipped === 'Iron Elbows', 'wear a title you own');

// ease: target 2 -> 1
r0: {
  const t = me(await state(A)).todayTarget;
  ok(t === 2, 'today needs 2');
  const r = await call(A, 'POST', '/api/power', { day: today });
  ok(r.s === 200 && me(await state(A)).todayTarget === 1, 'Iron Elbows makes today easier');
  ok((await call(A, 'POST', '/api/power', { day: today })).s === 400, 'one power a day');
  await call(A, 'POST', '/api/title', { title: 'Plank Whisperer' });
  ok((await call(A, 'POST', '/api/power', { day: today })).s === 400, 'another title does not give a second power today');
  ok((await state(A)).dares.incoming.length === 0 && (await state(A)).dares.sent.length === 0, 'your own power does not show up as a dare');
}
let rr = await up(A, 1);
ok(rr.b.streak.doneToday && rr.b.keyEarned, 'one push-up now finishes the day');

// hard: target goes up, quests pay more, +1 key when finished
await call(C, 'POST', '/api/title', { title: 'Rep Machine' }); // not owned: refused
give('Cy', ['Rep Machine']);
await call(C, 'POST', '/api/title', { title: 'Rep Machine' });
const keys0 = (await state(C)).wallet.keys;
let r = await call(C, 'POST', '/api/power', { day: today });
ok(r.s === 200 && me(await state(C)).todayTarget === 4, 'Rep Machine raises the target (+25%, at least +2)');
rr = await up(C, 4);
ok(rr.b.streak.doneToday && rr.b.keyEarned && rr.b.bonusKeys === 1, 'finishing the harder day pays a bonus key');
ok((await state(C)).wallet.keys === keys0 + 2, 'day key and bonus key');

// dare power for a friend, free
await call(B, 'POST', '/api/title', { title: 'Night Owl' });
give('Bo', ['Night Owl']);
await call(B, 'POST', '/api/title', { title: 'Night Owl' });
ok((await call(B, 'POST', '/api/power', { day: today, to: 'Nobody' })).s === 404, 'the dare needs a real friend');
r = await call(B, 'POST', '/api/power', { day: today, to: 'Ann' });
ok(r.s === 400, 'cannot dare a friend who already finished today');
await call(B, 'POST', '/api/power', { day: today, to: 'Ann' });
const D = who('Di'); await join(D, (await call(B, 'POST', '/api/invites')).b.token); await up(D, 4, yesterday);
r = await call(B, 'POST', '/api/power', { day: today, to: 'Di' });
ok(r.s === 200, 'Night Owl dares a friend for free');
st = await state(D);
ok(me(st).todayTarget === 12 && st.dares.incoming.some((d) => d.extra === 10 && d.other === 'Bo' && d.cost === 0), 'the friend carries +10 and sees who sent it');

// key quests pay keys, once a day each
const kq = qs[3];
const before = (await state(B)).wallet.keys;
await up(B, 2); // finish the day first so only the quest moves keys
const k1 = (await state(B)).wallet.keys;
rr = await up(B, kq.reps, today, kq.id);
ok(rr.s === 200, 'a key quest video is accepted');
await sleep(4500);
const k2 = (await state(B)).wallet.keys;
ok(k2 === k1 + kq.keys, `the quest pays ${kq.keys} keys after the window`);
await up(B, kq.reps, today, kq.id);
await sleep(4500);
const after = await state(B);
ok(after.quests.today[3].done === 1 && after.quests.paidToday === 1, 'the same key quest pays only once a day (no key quest twice)');
ok(before <= k1, 'keys never went down');

console.log(`titles api test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
