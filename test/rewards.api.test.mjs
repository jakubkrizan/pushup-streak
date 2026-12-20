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
ok(st.wallet.keys === 3 && st.wallet.gems === 2 && st.wallet.chestCost === 2, '2 day keys + Day one achievement key = 3 keys, Two in a row = 2 gems');
ok(st.claimed.includes(1) && st.claimed.includes(2) && st.achievements.length === 13, 'achievements claimed once');
ok((await call('GET', `/api/state?today=${utc(0)}`)).body.wallet.keys === 3, 'rewards are not paid twice');

// delete a video, key stays
const feed = st.feed; await call('DELETE', '/api/videos/' + feed[0].id);
ok((await call('GET', `/api/state?today=${utc(0)}`)).body.wallet.keys === 3, 'deleting a video does not take keys back');

// open the chest
const s = await call('POST', '/api/spin');
const spent = 3 - 2;
ok(s.status === 200 && s.body.prize?.id, 'chest opens');
const w = s.body.wallet, p = s.body.prize;
const dk = p.kind === 'keys' ? p.n : 0, dg = p.kind === 'gems' ? p.n : 0, dp = p.kind === 'pass' ? 1 : 0;
ok(w.keys === 1 + dk && w.gems === 2 + dg && w.passes === dp, 'prize landed in the wallet: ' + p.id + (p.title ? ' (' + p.title + ')' : ''));
if (p.kind === 'title') { const c = (await call('GET', `/api/state?today=${utc(0)}`)).body.crew[0]; ok(c.title === p.title, 'the title shows next to your name'); }
ok((await call('POST', '/api/spin')).status === 400, 'cannot open a chest you cannot pay for (1 key, cost 2)');

// many chests in a row never break the wallet (give keys by direct d1 is not possible, so just check totals are sane)
st = (await call('GET', `/api/state?today=${utc(0)}`)).body;
ok(st.wallet.keys >= 0 && st.wallet.gems >= 0 && st.wallet.passes >= 0, 'wallet never negative');
console.log(`rewards api test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
