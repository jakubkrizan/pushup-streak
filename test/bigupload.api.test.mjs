// Big videos (iPhone clips are often 30-100 MB) go up in 16 MB parts. Run against a fresh local Worker started with:
//   --var OPEN_SIGNUP:1 --var SETUP_CODE:localtest --var DELETE_AFTER_REVIEW:0
const BASE = process.env.BASE || 'http://localhost:8787';
const PART = 16 * 1024 * 1024;
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
const who = (name) => ({ name, cookie: '' });
const call = async (u, method, path, body, opts = {}) => {
  const r = await fetch(BASE + path, { method, headers: { cookie: u.cookie, ...(opts.type ? { 'content-type': opts.type } : body ? { 'content-type': 'application/json' } : {}), ...(opts.headers || {}) }, body: opts.raw ?? (body ? JSON.stringify(body) : undefined) });
  const sc = r.headers.get('set-cookie'); if (sc) u.cookie = sc.split(';')[0];
  return { s: r.status, r, b: opts.bytes ? new Uint8Array(await r.arrayBuffer()) : await r.json().catch(() => ({})) };
};
const day = new Date().toISOString().slice(0, 10);
const alice = who('Alice'), bob = who('Bob');
await call(alice, 'POST', '/api/signup', { name: 'Alice', pin: '1234', setup: process.env.SETUP_CODE || 'localtest' });
const inv = await call(alice, 'POST', '/api/invites');
await call(bob, 'POST', '/api/signup', { name: 'Bob', pin: '1234', invite: inv.b.token });

const st = (await call(alice, 'GET', `/api/state?today=${day}`)).b;
ok(st.partMB === 16 && st.maxUploadMB === 192, 'the server says it takes parts');

// a 40 MB "video" with a pattern, so any byte can be checked
const size = 40 * 1024 * 1024 + 12345;
const data = new Uint8Array(size); for (let i = 0; i < size; i++) data[i] = (i * 7 + (i >> 16)) & 255;
const upload = 'a1b2c3d4e5f60718293a4b5c';
const parts = Math.ceil(size / PART);
for (let i = 0; i < parts; i++) {
  const r = await call(alice, 'POST', `/api/videos/part?upload=${upload}&n=${i}`, null, { type: 'application/octet-stream', raw: data.slice(i * PART, (i + 1) * PART) });
  ok(r.s === 200, 'part ' + i + ' accepted ' + JSON.stringify(r.b));
}
ok((await call(alice, 'POST', `/api/videos/part?upload=xyz&n=0`, null, { type: 'application/octet-stream', raw: data.slice(0, 10) })).s === 400, 'bad upload id refused');
ok((await call(alice, 'POST', `/api/videos?day=${day}&count=3&duration=20&method=elbow&confidence=high&upload=${upload}&parts=${parts}&size=${size + 1}&type=video/quicktime`)).s === 400, 'wrong total size refused');
ok((await call(alice, 'POST', `/api/videos?day=${day}&count=3&duration=20&method=elbow&confidence=high&upload=ffffffffffffffffffff&parts=${parts}&size=${size}&type=video/quicktime`)).s === 400, 'missing parts refused');
const fin = await call(alice, 'POST', `/api/videos?day=${day}&count=3&duration=20&method=elbow&confidence=high&upload=${upload}&parts=${parts}&size=${size}&type=video/quicktime`);
ok(fin.s === 200 && fin.b.id, 'big video posted ' + JSON.stringify(fin.b));
const id = fin.b.id;
ok((await call(alice, 'POST', `/api/videos?day=${day}&count=3&duration=20&method=elbow&confidence=high&upload=${upload}&parts=${parts}&size=${size}&type=video/quicktime`)).s === 400, 'the same parts cannot be posted twice');

// a friend plays it: ranges across part borders, and the whole file
const get = (range) => call(bob, 'GET', '/media/' + id, null, { bytes: true, headers: range ? { range } : {} });
const same = (got, from) => got.length > 0 && got.every((b, k) => b === data[from + k]);
let g = await get('bytes=0-1');
ok(g.s === 206 && g.r.headers.get('content-range') === `bytes 0-1/${size}` && same(g.b, 0), 'first bytes (what Safari asks first)');
g = await get(`bytes=${PART - 100}-${PART + 100}`);
ok(g.s === 206 && g.b.length === 201 && same(g.b, PART - 100), 'a range across two parts');
g = await get(`bytes=${PART * 2}-`);
ok(g.s === 206 && g.b.length === size - PART * 2 && same(g.b, PART * 2), 'open range from the last part');
g = await get('bytes=1000-');
ok(g.s === 206 && g.b.length === PART && same(g.b, 1000), 'an open range is cut to one part');
g = await get('bytes=-500');
ok(g.s === 206 && g.b.length === 500 && same(g.b, size - 500), 'suffix range');
g = await get();
ok(g.s === 200 && g.b.length === size && same(g.b, 0), 'the whole file streams part by part');
ok(g.r.headers.get('content-type') === 'video/quicktime', 'type kept');

// a small video still goes in one request
const small = await call(alice, 'POST', `/api/videos?day=${day}&count=1&duration=2&method=elbow&confidence=high`, null, { type: 'video/mp4', raw: data.slice(0, 5000) });
ok(small.s === 200, 'small video in one request');
g = await call(bob, 'GET', '/media/' + small.b.id, null, { bytes: true, headers: { range: 'bytes=10-19' } });
ok(g.s === 206 && same(g.b, 10), 'small video ranges still work');

// deleting removes every part
ok((await call(alice, 'DELETE', '/api/videos/' + id)).s === 200, 'delete the big video');
ok((await call(bob, 'GET', '/media/' + id)).s === 404, 'gone');

console.log(`big upload: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
