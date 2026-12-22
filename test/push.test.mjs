// Web Push: the encrypted message must be one a real browser can open (RFC 8291) and the signed pass must verify (RFC 8292).
import { encryptPayload, vapidHeader, b64u, unb64u, okEndpoint, notifyUsers } from '../worker/push.js';
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) pass++; else { fail++; console.log('FAIL:', m); } };
const dec = new TextDecoder();
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };
async function hkdf(salt, ikm, info, bytes) { const k = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']); return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, k, bytes * 8)); }

// 1. the example from RFC 8291 section 5 (fixed keys and salt)
{
  const asPub = unb64u('BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  const jwk = { kty: 'EC', crv: 'P-256', x: b64u(asPub.slice(1, 33)), y: b64u(asPub.slice(33)), d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' };
  const asKeys = { privateKey: await crypto.subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']), publicKey: await crypto.subtle.importKey('jwk', { ...jwk, d: undefined }, { name: 'ECDH', namedCurve: 'P-256' }, true, []) };
  const out = await encryptPayload({ p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg' }, 'When I grow up, I want to be a watermelon', { salt: unb64u('DGv6ra1nlYgDCS1FRnbzlw'), asKeys });
  const want = 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN';
  ok(b64u(out) === want, 'matches the RFC 8291 example');
}

// 2. a round trip the way a browser opens it
{
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const uaPub = new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey));
  const auth = crypto.getRandomValues(new Uint8Array(16));
  const msg = JSON.stringify({ title: 'Video to review', body: 'Bo posted 20 push-ups. Take a look.', url: '/' });
  const body = await encryptPayload({ p256dh: b64u(uaPub), auth: b64u(auth) }, msg);
  const salt = body.slice(0, 16), idlen = body[20], asPub = body.slice(21, 21 + idlen), ct = body.slice(21 + idlen);
  const asKey = await crypto.subtle.importKey('raw', asPub, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, ua.privateKey, 256));
  const ikm = await hkdf(auth, secret, cat(new TextEncoder().encode('WebPush: info\0'), uaPub, asPub), 32);
  const cek = await hkdf(salt, ikm, new TextEncoder().encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, new TextEncoder().encode('Content-Encoding: nonce\0'), 12);
  const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']), ct));
  ok(idlen === 65 && body[16] === 0 && body[17] === 0 && body[18] === 0x10, 'header: record size 4096 and 65-byte key id');
  ok(plain[plain.length - 1] === 2 && dec.decode(plain.slice(0, -1)) === msg, 'a browser can open the message');
}

// 3. the signed pass verifies with the public key
{
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const j = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const pub = cat(new Uint8Array([4]), unb64u(j.x), unb64u(j.y));
  const env = { VAPID_PUBLIC: b64u(pub), VAPID_PRIVATE: j.d };
  const h = await vapidHeader('https://fcm.googleapis.com/fcm/send/abc', env);
  const m = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(h);
  ok(!!m, 'authorization header has the vapid form');
  if (m) {
    ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, kp.publicKey, unb64u(m[3]), new TextEncoder().encode(`${m[1]}.${m[2]}`)), 'signature verifies');
    const claims = JSON.parse(dec.decode(unb64u(m[2])));
    ok(claims.aud === 'https://fcm.googleapis.com' && claims.exp > Date.now() / 1000 && /^https:/.test(claims.sub), 'claims: audience, expiry, subject');
    ok(!/@/.test(claims.sub), 'the subject has no e-mail address');
  }
}

// 4. only real push services may be called
ok(okEndpoint('https://fcm.googleapis.com/fcm/send/x') && okEndpoint('https://web.push.apple.com/abc') && okEndpoint('https://updates.push.services.mozilla.com/wpush/v2/x'), 'real push services are allowed');
ok(!okEndpoint('http://fcm.googleapis.com/x') && !okEndpoint('https://evil.example.com/x') && !okEndpoint('https://169.254.169.254/x') && !okEndpoint('https://fcm.googleapis.com.evil.com/x') && !okEndpoint('nonsense'), 'other addresses are refused');

// 5. sending: every friend's device is called with a signed, encrypted message; a device that is gone (410) is forgotten
{
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const j = await crypto.subtle.exportKey('jwk', kp.privateKey);
  const env = { VAPID_PUBLIC: b64u(cat(new Uint8Array([4]), unb64u(j.x), unb64u(j.y))), VAPID_PRIVATE: j.d };
  const ua = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const p256dh = b64u(new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey))), auth = b64u(crypto.getRandomValues(new Uint8Array(16)));
  const subs = [{ id: 1, endpoint: 'https://fcm.googleapis.com/fcm/send/a', p256dh, auth }, { id: 2, endpoint: 'https://web.push.apple.com/b', p256dh, auth }, { id: 3, endpoint: 'https://fcm.googleapis.com/fcm/send/gone', p256dh, auth }];
  const deleted = [], calls = [];
  const db = { prepare: (q) => ({ bind: (...a) => ({ all: async () => ({ results: subs }), run: async () => { if (/DELETE/.test(q)) deleted.push(a[0]); } }) }) };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push({ url, init }); return new Response('', { status: /gone/.test(url) ? 410 : 201 }); };
  const n = await notifyUsers(db, env, [7, 8], { title: 'Video to review', body: 'x' });
  globalThis.fetch = realFetch;
  ok(calls.length === 3, 'every device is called');
  ok(n === 2, 'two were delivered');
  ok(deleted.length === 1 && deleted[0] === 3, 'the device that is gone is forgotten');
  ok(calls.every((c) => /^vapid t=/.test(c.init.headers.Authorization) && c.init.headers['Content-Encoding'] === 'aes128gcm' && c.init.body.length > 100), 'each call is signed and encrypted');
  ok((await notifyUsers(db, {}, [7], {})) === 0, 'without keys nothing is sent and nothing breaks');
}

console.log(`push test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
