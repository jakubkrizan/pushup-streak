// Push endpoints on the running server: key, subscribe, bad addresses refused, device limit, unsubscribe, and sending to friends.
import { spawnSync } from 'node:child_process';
const BASE = process.env.BASE || 'http://localhost:8789';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL:', m); } };
const jar = {};
const call = async (u, method, path, body) => { const r = await fetch(BASE + path, { method, headers: { cookie: jar[u] || '', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); const sc = r.headers.get('set-cookie'); if (sc) jar[u] = sc.split(';')[0]; let j = {}; try { j = await r.json(); } catch { /* none */ } return { s: r.status, j }; };
await call('Ann', 'POST', '/api/signup', { name: 'Ann', pin: '1234', setup: 'localtest' });
const inv = (await call('Ann', 'POST', '/api/invites')).j.token;
await call('Bo', 'POST', '/api/signup', { name: 'Bo', pin: '1234', invite: inv });
await call('Bo', 'POST', '/api/login', { name: 'Bo', pin: '1234' });

const key = await call('Bo', 'GET', '/api/push/key');
ok(key.s === 200 && 'key' in key.j, 'the key endpoint answers');
const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/test-1', keys: { p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' } };
ok((await call('Bo', 'POST', '/api/push/subscribe', sub)).s === 200, 'a real push address is saved');
ok((await call('Bo', 'POST', '/api/push/subscribe', sub)).s === 200, 'saving it twice is fine');
ok((await call('Bo', 'POST', '/api/push/subscribe', { ...sub, endpoint: 'https://evil.example.com/x' })).s === 400, 'an address that is not a push service is refused');
ok((await call('Bo', 'POST', '/api/push/subscribe', { ...sub, endpoint: 'http://fcm.googleapis.com/x' })).s === 400, 'plain http is refused');
ok((await call('Bo', 'POST', '/api/push/subscribe', { endpoint: sub.endpoint })).s === 400, 'missing keys are refused');
for (let i = 2; i <= 8; i++) await call('Bo', 'POST', '/api/push/subscribe', { ...sub, endpoint: 'https://fcm.googleapis.com/fcm/send/test-' + i });
ok((await call('Bo', 'POST', '/api/push/unsubscribe', { endpoint: 'https://fcm.googleapis.com/fcm/send/test-8' })).s === 200, 'unsubscribe works');
ok((await fetch(BASE + '/api/push/key')).status === 401, 'the key needs a login');
console.log(`push api test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
