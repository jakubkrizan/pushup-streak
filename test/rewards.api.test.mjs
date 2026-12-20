// Run against a fresh local Worker started with: --var CHEST_COST:2   (two finished days are enough to open a chest)
import { readFileSync } from 'node:fs';
const BASE = process.env.BASE || 'http://localhost:8787';
const video = readFileSync(new URL('./sample.mp4', import.meta.url));
let pass = 0, fail = 0, cookie = '';
const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
const call = async (method, path, body, raw) => {
  const r = await fetch(BASE + path, { method, headers: { cookie, ...(raw ? { 'content-type': 'video/mp4' } : body ? { 'content-type': 'application/json' } : {}) }, body: raw ? video : body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const utc = (off) => new Date(Date.now() + off * 864e5).toISOString().slice(0, 10);
const up = (day, count) => call('POST', `/api/videos?day=${day}&count=${count}&duration=3&method=elbow&confidence=high`, null, true);

await call('POST', '/api/signup', { name: 'Hero', pin: '1234', setup: process.env.SETUP_CODE });
let st = (await call('GET', `/api/state?today=${utc(0)}`)).body;
ok(st.wallet.keys === 0 && st.wallet.gems === 0 && st.wallet.passes === 0, 'new wallet is empty');
ok((await call('POST', '/api/spin')).status === 400, 'chest without keys is refused');
ok((await call('POST', '/api/rest', { day: utc(0) })).status === 400, 'rest pass without a streak/pass is refused');

let r = await up(utc(-1), 1);
ok(r.body.keyEarned === true, 'finished day 1 pays a key');
r = await up(utc(-1), 1);
ok(r.body.keyEarned === false, 'a second video the same day pays nothing more');
r = await up(utc(0), 1);
ok(r.body.keyEarned === false && !r.body.streak.doneToday, 'day 2 with 1 push-up is not done: no key');
r = await up(utc(0), 1);
ok(r.body.keyEarned === true, 'day 2 reaches 2 push-ups: second key');
st = (await call('GET', `/api/state?today=${utc(0)}`)).body;
ok(st.wallet.keys === 2 && st.wallet.chestCost === 2, 'wallet shows 2 keys');

// delete a video, key stays
const feed = st.feed; await call('DELETE', '/api/videos/' + feed[0].id);
ok((await call('GET', `/api/state?today=${utc(0)}`)).body.wallet.keys === 2, 'deleting a video does not take keys back');

// open the chest
const s = await call('POST', '/api/spin');
ok(s.status === 200 && s.body.prize?.id && s.body.wallet.keys === (s.body.prize.id === 'key' ? 1 : 0), 'chest opens and costs 2 keys');
const w = s.body.wallet;
const expect = { 'gems-s': [2, 0, 0], 'gems-m': [5, 0, 0], 'gems-l': [15, 0, 0], key: [0, 1, 0], pass: [0, 0, 1] }[s.body.prize.id];
ok(w.gems === expect[0] && w.keys === expect[1] && w.passes === expect[2], 'prize landed in the wallet: ' + s.body.prize.id);
ok((await call('POST', '/api/spin')).status === 400 || w.keys === 1, 'cannot open a chest you cannot pay for');

// many chests in a row never break the wallet (give keys by direct d1 is not possible, so just check totals are sane)
st = (await call('GET', `/api/state?today=${utc(0)}`)).body;
ok(st.wallet.keys >= 0 && st.wallet.gems >= 0 && st.wallet.passes >= 0, 'wallet never negative');
console.log(`rewards api test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
