// Web Push for the free Cloudflare plan: no library, only the browser crypto the Workers runtime already has.
// RFC 8030 (delivery), RFC 8291 (encrypted payload, aes128gcm), RFC 8292 (VAPID).
// The private key is a secret (VAPID_PRIVATE); the public one (VAPID_PUBLIC) is not secret.

const enc = new TextEncoder();
export const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const unb64u = (s) => Uint8Array.from(atob(String(s).replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(String(s).length / 4) * 4, '=')), (c) => c.charCodeAt(0));
const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let p = 0; for (const x of a) { o.set(x, p); p += x.length; } return o; };

// Only the real push services of the big browsers: an endpoint is a URL the server will call, so it must not be any address.
export const PUSH_HOST = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[\w-]+\.push\.apple\.com|web\.push\.apple\.com|[\w.-]+\.notify\.windows\.com|push\.services\.mozilla\.com)$/;
export function okEndpoint(url) {
  try { const u = new URL(url); return u.protocol === 'https:' && PUSH_HOST.test(u.hostname); } catch { return false; }
}

async function hkdf(salt, ikm, info, bytes) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

// the encrypted body of one message for one browser (RFC 8291)
export async function encryptPayload(sub, text, { salt = crypto.getRandomValues(new Uint8Array(16)), asKeys = null } = {}) {
  const ua = unb64u(sub.p256dh), auth = unb64u(sub.auth);
  const as = asKeys || (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']));
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', ua, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, as.privateKey, 256));
  const ikm = await hkdf(auth, secret, cat(enc.encode('WebPush: info\0'), ua, asPub), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(enc.encode(text), new Uint8Array([2]))));
  return cat(salt, new Uint8Array([0, 0, 0x10, 0]), new Uint8Array([asPub.length]), asPub, body); // record size 4096
}

// the signed pass that says "this message comes from the app server" (RFC 8292)
export async function vapidHeader(endpoint, env, sub = 'https://onemore-dlu.pages.dev') {
  const pub = unb64u(env.VAPID_PUBLIC);
  const jwk = { kty: 'EC', crv: 'P-256', x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)), d: env.VAPID_PRIVATE };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${claims}`)));
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${env.VAPID_PUBLIC}`;
}

// send one message; returns the HTTP status (404 and 410 mean the browser is gone for good)
export async function sendOne(sub, message, env) {
  if (!env.VAPID_PUBLIC || !env.VAPID_PRIVATE || !okEndpoint(sub.endpoint)) return 0;
  const body = await encryptPayload(sub, JSON.stringify(message));
  const res = await fetch(sub.endpoint, { method: 'POST', headers: { Authorization: await vapidHeader(sub.endpoint, env), 'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'normal' }, body });
  return res.status;
}

// tell these people; forget the browsers that are gone
export async function notifyUsers(db, env, userIds, message) {
  if (!userIds.length || !env.VAPID_PRIVATE) return 0;
  const subs = (await db.prepare(`SELECT id, endpoint, p256dh, auth FROM push_subs WHERE user_id IN (${userIds.map(() => '?').join(',')})`).bind(...userIds).all()).results || [];
  let sent = 0;
  await Promise.allSettled(subs.map(async (s) => {
    try {
      const st = await sendOne(s, message, env);
      if (st >= 200 && st < 300) sent++;
      else if (st === 404 || st === 410) await db.prepare('DELETE FROM push_subs WHERE id=?').bind(s.id).run();
    } catch { /* one broken browser must not stop the rest */ }
  }));
  return sent;
}
