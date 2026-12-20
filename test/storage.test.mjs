// Storage guard end-to-end. Start a FRESH server with a tiny limit and a 1 second warning period:
//   STORAGE_LIMIT_MB=0.05 RETENTION_GRACE_SECONDS=1 PORT=3055 node server.js
import fs from 'node:fs';
const B = process.env.BASE || 'http://localhost:3055';
const vid = fs.readFileSync(new URL('./sample.mp4', import.meta.url)); // ~11.5 KB, limit is ~52 KB
const day = new Date().toISOString().slice(0, 10);
let pass = 0, bad = 0; const ok = (c, m) => { c ? pass++ : (bad++, console.log('FAIL', m)); };
async function call(p, o = {}, cookie) {
  const r = await fetch(B + p, { ...o, headers: { ...(o.headers || {}), ...(cookie ? { cookie } : {}) } });
  const sc = r.headers.get('set-cookie'); const ct = r.headers.get('content-type') || '';
  return { s: r.status, b: ct.includes('json') ? await r.json() : await r.arrayBuffer(), c: sc ? sc.split(';')[0] : null };
}
const up = (who, count) => call(`/api/videos?day=${day}&count=${count}&duration=2`, { method: 'POST', headers: { 'content-type': 'video/mp4' }, body: vid }, who);
const state = async (who) => (await call('/api/state?today=' + day, {}, who)).b;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let r = await call('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Owner', pin: '1234', setup: process.env.SETUP_CODE }) });
const A = r.c; const ids = [];
for (let i = 0; i < 3; i++) { r = await up(A, 2); ids.push(r.b.id); await sleep(20); }
let s = await state(A);
ok(s.feed.every((v) => !v.delete_at && !v.deleted), '3 videos (~66% full): nothing scheduled yet');
r = await up(A, 2); ids.push(r.b.id); // 4 videos ~88% full -> oldest gets scheduled
s = await state(A);
const byId = Object.fromEntries(s.feed.map((v) => [v.id, v]));
ok(s.storage.usedPct >= 85, 'storage meter reports >= 85% (' + s.storage.usedPct + '%)');
ok(byId[ids[0]].delete_at > Date.now() - 5000, 'oldest video is scheduled with a delete date');
ok(!byId[ids[1]].delete_at && !byId[ids[3]].delete_at, 'only the oldest is scheduled, the newest is protected');
ok(!byId[ids[0]].deleted, 'still playable during the warning period');
r = await call('/media/' + ids[0], { headers: { range: 'bytes=0-9' } }, A); ok(r.s === 206, 'scheduled video still streams during warning');

await sleep(1500); // warning period (1 s in this test) is over
r = await up(A, 2); ok(r.s === 200, 'upload succeeds once the expired video is cleaned up (got ' + r.s + ')'); ids.push(r.b.id);
s = await state(A);
const after = Object.fromEntries(s.feed.map((v) => [v.id, v]));
ok(after[ids[0]].deleted === 1, 'expired video is marked deleted');
r = await call('/media/' + ids[0], {}, A); ok(r.s === 410, 'deleted video answers 410 Gone');
ok(s.feed.length === 5, 'the post stays in the feed (count kept)');
const me = s.crew.find((c) => c.name === 'Owner');
ok(me.todayPushups === 10 && me.doneToday, "push-up counts and streak are untouched (today's total " + me.todayPushups + ')');

// hard limit: fill up again, an upload that cannot fit is refused with a clear message
let refused = null;
for (let i = 0; i < 6 && !refused; i++) { r = await up(A, 1); if (r.s === 507) refused = r; }
ok(refused && /Storage is full/.test(refused.b.error), 'upload refused with a clear message when truly full');
console.log(`storage test: ${pass} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
