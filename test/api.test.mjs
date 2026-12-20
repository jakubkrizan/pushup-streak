// End-to-end API test. Start the server on a fresh data dir first:  PORT=3055 node server.js
import fs from 'node:fs';
const B = process.env.BASE || 'http://localhost:3055';
const vid = fs.readFileSync(new URL('./sample.mp4', import.meta.url));
const day = (off) => new Date(Date.now() + off * 864e5).toISOString().slice(0, 10);
let pass = 0, bad = 0; const ok = (c, m) => { c ? pass++ : (bad++, console.log('FAIL', m)); };
async function call(p, o = {}, cookie) {
  const r = await fetch(B + p, { ...o, headers: { ...(o.headers || {}), ...(cookie ? { cookie } : {}) } });
  const sc = r.headers.get('set-cookie'); const ct = r.headers.get('content-type') || '';
  return { s: r.status, b: ct.includes('json') ? await r.json() : await r.arrayBuffer(), c: sc ? sc.split(';')[0] : null };
}
const J = (o) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(o) });
const up = (who, d, count) => call(`/api/videos?day=${d}&count=${count}&duration=2&method=elbow-angle&confidence=high`, { method: 'POST', headers: { 'content-type': 'video/mp4' }, body: vid }, who);

// owner = first sign-up, no invite needed
let r = await call('/api/signup', J({ name: 'Alice', pin: '1234', setup: process.env.SETUP_CODE })); ok(r.s === 200 && r.c, 'first user signs up freely'); const A = r.c;
r = await call('/api/signup', J({ name: 'Mallory', pin: '1234' })); ok(r.s === 403, 'stranger cannot sign up without invite');
r = await call('/api/signup', J({ name: 'Mallory', pin: '1234', invite: 'deadbeef' })); ok(r.s === 400, 'fake invite rejected');
r = await call('/api/invites', { method: 'POST' }); ok(r.s === 401, 'invites need login');

// Alice invites Bob
r = await call('/api/invites', { method: 'POST' }, A); ok(r.s === 200 && r.b.token, 'alice creates invite'); const t1 = r.b.token;
r = await call('/api/invite/' + t1); ok(r.s === 200 && r.b.inviter === 'Alice', 'invite preview shows inviter (public)');
r = await call('/api/invite/accept', J({ token: t1 }), A); ok(r.s === 400, 'cannot accept own invite');
r = await call('/api/signup', J({ name: 'Bob', pin: '4321', invite: t1 })); ok(r.s === 200, 'bob signs up with invite'); const Bc = r.c;
r = await call('/api/invite/' + t1); ok(r.s === 404, 'invite is single-use');
r = await call('/api/signup', J({ name: 'Eve', pin: '1111', invite: t1 })); ok(r.s === 400, 'used invite rejected');
r = await call('/api/signup', J({ name: 'alice', pin: '1234', invite: (await call('/api/invites', { method: 'POST' }, A)).b.token })); ok(r.s === 409, 'duplicate name rejected');

// Carol joins through Bob, so she is NOT a friend of Alice
r = await call('/api/invites', { method: 'POST' }, Bc); const t2 = r.b.token;
r = await call('/api/signup', J({ name: 'Carol', pin: '5555', invite: t2 })); const Cc = r.c; ok(r.s === 200, 'carol joins via bob');

// uploads
r = await up(A, day(-1), 5); ok(r.s === 200 && r.b.streak.streak === 1, 'alice yesterday -> streak 1');
r = await up(A, day(0), 8); ok(r.s === 200 && r.b.streak.streak === 2, 'alice today -> streak 2'); const av = r.b.id;
r = await up(Bc, day(0), 12);

// visibility: friends only
const state = async (who) => (await call('/api/state?today=' + day(0), {}, who)).b;
let sA = await state(A), sB = await state(Bc), sC = await state(Cc);
ok(sA.crew.map((c) => c.name).sort().join() === 'Alice,Bob', 'alice sees alice+bob only');
ok(sB.crew.map((c) => c.name).sort().join() === 'Alice,Bob,Carol', 'bob sees everyone (friends with both)');
ok(sC.crew.map((c) => c.name).sort().join() === 'Bob,Carol', 'carol sees carol+bob, not alice');
ok(sC.feed.every((v) => v.name !== 'Alice') && sC.feed.some((v) => v.name === 'Bob'), "carol's feed hides alice's videos");
ok(sA.feed.some((v) => v.name === 'Bob'), "alice sees bob's videos");
r = await call('/media/' + av, {}, Cc); ok(r.s === 404, "carol cannot fetch alice's video by id");
r = await call('/media/' + av, { headers: { range: 'bytes=0-99' } }, Bc); ok(r.s === 206 && r.b.byteLength === 100, "bob can stream alice's video (range)");
r = await call('/media/' + av); ok(r.s === 401, 'anonymous cannot fetch video');
r = await call('/api/videos/' + av, { method: 'DELETE' }, Bc); ok(r.s === 404, "bob cannot delete alice's video");

// an existing user accepts an invite while logged in: Alice <-> Carol
r = await call('/api/invites', { method: 'POST' }, Cc); const t3 = r.b.token;
r = await call('/api/invite/accept', J({ token: t3 }), A); ok(r.s === 200 && r.b.friend === 'Carol', 'alice accepts carol invite -> friends');
sC = await state(Cc); ok(sC.crew.some((c) => c.name === 'Alice'), 'carol now sees alice');

// progressive rule: day N needs N push-ups. Carol: 1 yesterday (target 1), then 1 today (target 2)
r = await up(Cc, day(-1), 1); ok(r.b.streak.streak === 1 && r.b.streak.doneToday, 'carol day 1 (needs 1) done');
r = await up(Cc, day(0), 1); ok(r.b.streak.streak === 1 && !r.b.streak.doneToday && r.b.streak.todayCount === 1, '1 of 2 today: not done, streak still alive');
r = await up(Cc, day(0), 1); ok(r.b.streak.streak === 2 && r.b.streak.doneToday, 'two videos add up to 2 -> day 2 done');
sC = await state(Cc); ok(sC.crew.find((c) => c.name === 'Carol').todayTarget === 2, 'crew board shows target');
// Dave: first push-up video of 1 today = day 1 done
r = await call('/api/invites', { method: 'POST' }, A);
r = await call('/api/signup', J({ name: 'Dave', pin: '7777', invite: r.b.token })); const Dc = r.c;
r = await up(Dc, day(0), 0); ok(r.b.streak.streak === 0 && r.b.streak.todayTarget === 1, 'zero push-ups: no streak, target 1');
r = await up(Dc, day(0), 1); ok(r.b.streak.streak === 1 && r.b.streak.doneToday, 'day 1 needs just 1');

// streak rules and misc
r = await up(A, day(0), 0); ok(r.s === 200 && r.b.streak.streak === 2, '0-count video does not change streak');
r = await up(A, day(-5), 8); ok(r.s === 400, 'old date rejected');
r = await call('/api/videos/' + av, { method: 'DELETE' }, A); ok(r.s === 200, 'owner deletes own video');
r = await call('/%2e%2e/server.js'); ok(r.s !== 200, 'path traversal blocked');
console.log(`api test: ${pass} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
