// Push-up Streak on Cloudflare: Worker + D1 (database) + KV (videos) + static assets (public/).
// Everything here is on Cloudflare's free plan: no payment method is ever needed.
// Same API as server.js (the self-hosted Node version). Deployed from GitHub, nothing runs on your PC.
import { computeStreak } from '../streak.js';
import { planRetention, canStore } from '../retention.js';
import { rollPrize, PRIZES, CHEST_COST, PASS_GEMS, MAX_PASSES } from '../rewards.js';

const MAX_BYTES = 24 * 1024 * 1024; // KV values are capped at 25 MiB; the browser shrinks bigger videos before upload
const SESSION_DAYS = 90;
const INVITE_DAYS = 7;
// Storage guard (see retention.js): oldest videos get a warning, then are deleted 2 days later.
const limitBytes = (env) => Number(env.STORAGE_LIMIT_MB || 800) * 1048576; // KV free tier is 1 GB, keep headroom
const graceMs = (env) => Number(env.RETENTION_GRACE_SECONDS || 172800) * 1000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayToNum = (d) => Math.round(Date.parse(d + 'T00:00:00Z') / 864e5);

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, salt TEXT NOT NULL, hash TEXT NOT NULL, created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS videos (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, method TEXT, confidence TEXT, duration REAL, file TEXT NOT NULL, mime TEXT NOT NULL, created INTEGER NOT NULL, size INTEGER NOT NULL DEFAULT 0, delete_at INTEGER, deleted INTEGER NOT NULL DEFAULT 0)`,
  `CREATE INDEX IF NOT EXISTS videos_user_day ON videos(user_id, day)`,
  `CREATE TABLE IF NOT EXISTS invites (token TEXT PRIMARY KEY, inviter_id INTEGER NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, used_by INTEGER)`,
  `CREATE TABLE IF NOT EXISTS friends (a INTEGER NOT NULL, b INTEGER NOT NULL, PRIMARY KEY (a, b), CHECK (a < b))`,
  `CREATE TABLE IF NOT EXISTS attempts (ip TEXT NOT NULL, ts INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS wallet (user_id INTEGER PRIMARY KEY, keys INTEGER NOT NULL DEFAULT 0, gems INTEGER NOT NULL DEFAULT 0, passes INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS earned (user_id INTEGER NOT NULL, day TEXT NOT NULL, PRIMARY KEY (user_id, day))`,
  `CREATE TABLE IF NOT EXISTS rests (user_id INTEGER NOT NULL, day TEXT NOT NULL, PRIMARY KEY (user_id, day))`,
];
let schemaReady = null;
const ensureSchema = (db) => (schemaReady ??= db.batch(SCHEMA.map((s) => db.prepare(s))).catch((e) => { schemaReady = null; throw e; }));

// ---------- small helpers ----------
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const fail = (status, msg) => json({ error: msg }, status);
const iters = (env) => Math.min(100000, Math.max(1000, Number(env.PBKDF2_ITERATIONS) || 10000));
const hex = (bytes) => [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (s) => Uint8Array.from(s.match(/../g) || [], (h) => parseInt(h, 16));
const randomHex = (n) => hex(crypto.getRandomValues(new Uint8Array(n)));

async function hashPin(pin, saltHex, iterations = 100000) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(String(pin)), 'PBKDF2', false, ['deriveBits']);
  // The free plan allows ~10 ms CPU per request, so the default is a light 10000 rounds (PINs are short anyway; the rate limit is the real protection). Raise PBKDF2_ITERATIONS (max 100000) on a paid plan.
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: unhex(saltHex), iterations }, key, 256);
  return hex(new Uint8Array(bits));
}
function sameHex(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
const cookies = (req) => Object.fromEntries((req.headers.get('cookie') || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
const bodyJson = async (req) => { try { return await req.json(); } catch { return {}; } };

const first = (db, sql, ...args) => db.prepare(sql).bind(...args).first();
const all = async (db, sql, ...args) => (await db.prepare(sql).bind(...args).all()).results;
const run = (db, sql, ...args) => db.prepare(sql).bind(...args).run();

async function authUser(req, db) {
  const tok = cookies(req).sid;
  if (!tok) return null;
  const row = await first(db, 'SELECT u.id, u.name, s.expires FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?', tok);
  return row && row.expires > Date.now() ? { id: row.id, name: row.name } : null;
}
async function startSession(db, userId) {
  const token = randomHex(24);
  await run(db, 'INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)', token, userId, Date.now() + SESSION_DAYS * 864e5);
  return { 'Set-Cookie': `sid=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}` };
}
async function tooMany(req, db) {
  const ip = req.headers.get('CF-Connecting-IP') || 'local';
  const now = Date.now();
  await run(db, 'DELETE FROM attempts WHERE ts < ?', now - 10 * 60_000);
  await run(db, 'INSERT INTO attempts(ip,ts) VALUES(?,?)', ip, now);
  return (await first(db, 'SELECT COUNT(*) c FROM attempts WHERE ip=?', ip)).c > 20;
}

const usedBytes = async (db) => (await first(db, 'SELECT COALESCE(SUM(size),0) s FROM videos WHERE deleted=0')).s;
async function enforceStorage(env) {
  const db = env.DB;
  const vids = await all(db, 'SELECT id, size, created, delete_at, deleted, file FROM videos WHERE deleted=0');
  const plan = planRetention(vids, limitBytes(env), Date.now(), { graceMs: graceMs(env) });
  for (const id of plan.deleteNow) {
    await env.VIDEOS.delete(vids.find((v) => v.id === id).file);
    await run(db, "UPDATE videos SET deleted=1, file='' WHERE id=?", id); // the push-up count stays
  }
  for (const id of plan.mark) await run(db, 'UPDATE videos SET delete_at=? WHERE id=?', plan.deleteAt, id);
}

const userCount = async (db) => (await first(db, 'SELECT COUNT(*) c FROM users')).c;
async function makeFriends(db, x, y) {
  if (x !== y) await run(db, 'INSERT OR IGNORE INTO friends(a,b) VALUES(?,?)', Math.min(x, y), Math.max(x, y));
}
const friendIds = async (db, id) => (await all(db, 'SELECT CASE WHEN a=?1 THEN b ELSE a END AS f FROM friends WHERE a=?1 OR b=?1', id)).map((r) => r.f);
async function validInvite(db, token) {
  const inv = await first(db, 'SELECT i.*, u.name AS inviter FROM invites i JOIN users u ON u.id=i.inviter_id WHERE token=?', String(token || ''));
  return inv && inv.used_by == null && inv.expires > Date.now() ? inv : null;
}

async function streakFor(db, userId, today) {
  const rows = await all(db, 'SELECT day, SUM(count) AS c FROM videos WHERE user_id=? GROUP BY day', userId);
  const rests = await all(db, 'SELECT day FROM rests WHERE user_id=?', userId);
  return computeStreak(new Map(rows.map((r) => [dayToNum(r.day), r.c])), dayToNum(today), new Set(rests.map((r) => dayToNum(r.day))));
}

// ---------- rewards: keys, gems, chests, rest passes ----------
const chestCost = (env) => Number(env.CHEST_COST) || CHEST_COST;
async function walletOf(db, userId, env = {}) {
  await run(db, 'INSERT OR IGNORE INTO wallet(user_id) VALUES(?)', userId);
  const w = await first(db, 'SELECT keys, gems, passes FROM wallet WHERE user_id=?', userId);
  return { ...w, prizes: PRIZES, chestCost: chestCost(env), passGems: PASS_GEMS, maxPasses: MAX_PASSES };
}
// a completed day pays 1 key, once per day, even if the video is deleted later
async function payKey(db, userId, day) {
  const r = await run(db, 'INSERT OR IGNORE INTO earned(user_id, day) VALUES(?,?)', userId, day);
  if (!r.meta.changes) return false;
  await walletOf(db, userId);
  await run(db, 'UPDATE wallet SET keys=keys+1 WHERE user_id=?', userId);
  return true;
}
const randomUnit = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
async function crewStatus(db, viewerId, today) {
  const ids = [viewerId, ...(await friendIds(db, viewerId))];
  const users = await all(db, `SELECT id, name FROM users WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY name`, ...ids);
  const out = await Promise.all(users.map(async (u) => {
    const s = await streakFor(db, u.id, today);
    const t = (await first(db, 'SELECT COALESCE(SUM(count),0) c FROM videos WHERE user_id=?', u.id)).c;
    const gems = (await first(db, 'SELECT gems FROM wallet WHERE user_id=?', u.id))?.gems || 0;
    return { name: u.name, ...s, todayPushups: s.todayCount, totalPushups: t, gems };
  }));
  return out.sort((a, b) => b.streak - a.streak || b.totalPushups - a.totalPushups);
}

// ---------- the Worker ----------
export default {
  async fetch(req, env) {
    try {
      const db = env.DB;
      await ensureSchema(db);
      const url = new URL(req.url);
      const p = url.pathname;
      const m = req.method;

      if (m === 'GET' && p === '/api/status') {
        const firstRun = (await userCount(db)) === 0;
        return json({ firstRun, needsSetupCode: firstRun && !!env.SETUP_CODE });
      }

      if (m === 'POST' && p === '/api/signup') {
        if (await tooMany(req, db)) return fail(429, 'Too many attempts, try again in a few minutes.');
        const { name, pin, invite, setup } = await bodyJson(req);
        const inv = invite ? await validInvite(db, invite) : null;
        if (invite && !inv) return fail(400, 'This invite link is expired or was already used.');
        if (!inv) {
          const firstRun = (await userCount(db)) === 0;
          if (!firstRun && env.OPEN_SIGNUP !== '1') return fail(403, 'Sign-up is by invite only. Ask a friend for an invite link.');
          if (firstRun && env.SETUP_CODE && String(setup || '') !== env.SETUP_CODE) return fail(403, 'Wrong setup code.');
        }
        if (!/^[\w .-]{2,20}$/.test(name || '')) return fail(400, 'Name: 2-20 letters, numbers or spaces.');
        if (!/^\d{4,12}$/.test(String(pin || ''))) return fail(400, 'PIN: 4-12 digits.');
        if (await first(db, 'SELECT 1 FROM users WHERE name=?', name.trim())) return fail(409, 'That name is taken.');
        const salt = randomHex(16);
        const r = await run(db, 'INSERT INTO users(name,salt,hash,created) VALUES(?,?,?,?)', name.trim(), salt, await hashPin(pin, salt, iters(env)), Date.now());
        const uid = r.meta.last_row_id;
        if (inv) { await makeFriends(db, uid, inv.inviter_id); await run(db, 'UPDATE invites SET used_by=? WHERE token=?', uid, inv.token); }
        return json({ ok: true, name: name.trim() }, 200, await startSession(db, uid));
      }

      if (m === 'POST' && p === '/api/login') {
        if (await tooMany(req, db)) return fail(429, 'Too many attempts, try again in a few minutes.');
        const { name, pin } = await bodyJson(req);
        const u = await first(db, 'SELECT * FROM users WHERE name=?', String(name || '').trim());
        if (!u || !sameHex(await hashPin(pin, u.salt, iters(env)), u.hash)) return fail(401, 'Wrong name or PIN.');
        return json({ ok: true, name: u.name }, 200, await startSession(db, u.id));
      }

      if (m === 'POST' && p === '/api/logout') {
        const tok = cookies(req).sid;
        if (tok) await run(db, 'DELETE FROM sessions WHERE token=?', tok);
        return json({ ok: true }, 200, { 'Set-Cookie': 'sid=; Path=/; Max-Age=0' });
      }

      const prev = /^\/api\/invite\/([\w-]+)$/.exec(p);
      if (m === 'GET' && prev) {
        const inv = await validInvite(db, prev[1]);
        return inv ? json({ inviter: inv.inviter }) : fail(404, 'This invite link is expired or was already used.');
      }

      // everything below needs a login (videos too, so only friends can watch them)
      if (!(p.startsWith('/api/') || p.startsWith('/media/'))) return env.ASSETS.fetch(req);
      const user = await authUser(req, db);
      if (!user) return fail(401, 'Please log in.');

      if (m === 'POST' && p === '/api/invites') {
        const token = randomHex(16);
        await run(db, 'INSERT INTO invites(token,inviter_id,created,expires) VALUES(?,?,?,?)', token, user.id, Date.now(), Date.now() + INVITE_DAYS * 864e5);
        return json({ token, days: INVITE_DAYS });
      }

      if (m === 'POST' && p === '/api/invite/accept') {
        const { token } = await bodyJson(req);
        const inv = await validInvite(db, token);
        if (!inv) return fail(400, 'This invite link is expired or was already used.');
        if (inv.inviter_id === user.id) return fail(400, 'That is your own invite link. Send it to a friend.');
        await makeFriends(db, user.id, inv.inviter_id);
        await run(db, 'UPDATE invites SET used_by=? WHERE token=?', user.id, inv.token);
        return json({ ok: true, friend: inv.inviter });
      }

      if (m === 'GET' && p === '/api/me') return json({ name: user.name });

      if (m === 'GET' && p === '/api/state') {
        const today = url.searchParams.get('today');
        if (!DAY_RE.test(today || '')) return fail(400, 'bad day');
        const ids = [user.id, ...(await friendIds(db, user.id))];
        const feed = await all(db, `SELECT v.id, u.name, v.day, v.count, v.method, v.confidence, v.duration, v.created, v.delete_at, v.deleted
          FROM videos v JOIN users u ON u.id=v.user_id WHERE v.user_id IN (${ids.map(() => '?').join(',')}) ORDER BY v.created DESC LIMIT 60`, ...ids);
        return json({ me: user.name, wallet: await walletOf(db, user.id, env), crew: await crewStatus(db, user.id, today), feed, maxMB: Math.floor(MAX_BYTES / 1048576), storage: { usedPct: Math.round(((await usedBytes(db)) / limitBytes(env)) * 100) } });
      }

      if (m === 'POST' && p === '/api/videos') {
        const day = url.searchParams.get('day');
        const count = Number(url.searchParams.get('count'));
        const duration = Number(url.searchParams.get('duration')) || null;
        const method = (url.searchParams.get('method') || '').slice(0, 20);
        const confidence = (url.searchParams.get('confidence') || '').slice(0, 10);
        const mime = String(req.headers.get('content-type') || '').split(';')[0];
        const len = Number(req.headers.get('content-length') || 0);
        if (!DAY_RE.test(day || '') || Math.abs(dayToNum(day) - dayToNum(new Date().toISOString().slice(0, 10))) > 1) return fail(400, 'Bad date.');
        if (!Number.isInteger(count) || count < 0 || count > 500) return fail(400, 'Bad count.');
        if (!/^video\/[\w.+-]+$/.test(mime)) return fail(400, 'Send a video file.');
        if (!len || len > MAX_BYTES || !req.body) return fail(413, `Video must be under ${MAX_BYTES / 1048576} MB.`);
        await enforceStorage(env);
        if (!canStore(await usedBytes(db), len, limitBytes(env))) return fail(507, 'Storage is full right now. Older videos are scheduled for deletion; try again after they are removed, or ask the owner to raise the limit.');
        const ext = { 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov' }[mime] || '.bin';
        const key = randomHex(12) + ext;
        const bytes = await req.arrayBuffer();
        if (bytes.byteLength !== len) return fail(400, 'Upload incomplete.');
        await env.VIDEOS.put(key, bytes);
        const r = await run(db, 'INSERT INTO videos(user_id,day,count,method,confidence,duration,file,mime,created,size) VALUES(?,?,?,?,?,?,?,?,?,?)',
          user.id, day, count, method, confidence, duration, key, mime, Date.now(), bytes.byteLength);
        await enforceStorage(env);
        const streak = await streakFor(db, user.id, day);
        const keyEarned = streak.doneToday ? await payKey(db, user.id, day) : false;
        return json({ ok: true, id: r.meta.last_row_id, streak, keyEarned });
      }

      // open a chest: costs CHEST_COST keys, the server rolls the roulette (the browser only animates it)
      if (m === 'POST' && p === '/api/spin') {
        await walletOf(db, user.id, env);
        const paid = await run(db, 'UPDATE wallet SET keys=keys-? WHERE user_id=? AND keys>=?', chestCost(env), user.id, chestCost(env));
        if (!paid.meta.changes) return fail(400, `You need ${chestCost(env)} keys to open a chest. One key comes with every finished day.`);
        let prize = rollPrize(randomUnit());
        if (prize.kind === 'pass' && (await walletOf(db, user.id, env)).passes >= MAX_PASSES) prize = { id: 'gems-m', kind: 'gems', n: 5, label: '5 gems', converted: true }; // full of passes: pay gems instead
        if (prize.kind === 'gems') await run(db, 'UPDATE wallet SET gems=gems+? WHERE user_id=?', prize.n, user.id);
        else if (prize.kind === 'keys') await run(db, 'UPDATE wallet SET keys=keys+? WHERE user_id=?', prize.n, user.id);
        else await run(db, 'UPDATE wallet SET passes=passes+1 WHERE user_id=?', user.id);
        return json({ prize, wallet: await walletOf(db, user.id, env) });
      }

      // sick day: use a rest pass so today cannot break the streak
      if (m === 'POST' && p === '/api/rest') {
        const day = (await req.json().catch(() => ({}))).day;
        if (!DAY_RE.test(day || '') || Math.abs(dayToNum(day) - dayToNum(new Date().toISOString().slice(0, 10))) > 1) return fail(400, 'Bad date.');
        const st = await streakFor(db, user.id, day);
        if (st.restedToday) return fail(400, 'Today is already a rest day.');
        if (st.doneToday) return fail(400, 'You already finished today, no pass needed.');
        if (st.streak < 1) return fail(400, 'There is no streak to protect yet.');
        await walletOf(db, user.id, env);
        const used = await run(db, 'UPDATE wallet SET passes=passes-1 WHERE user_id=? AND passes>0', user.id);
        if (!used.meta.changes) return fail(400, 'You have no rest pass. Win one from a chest or craft one from gems.');
        await run(db, 'INSERT INTO rests(user_id, day) VALUES(?,?)', user.id, day);
        return json({ ok: true, wallet: await walletOf(db, user.id, env), streak: await streakFor(db, user.id, day) });
      }

      // craft a rest pass from gems, so it is never only luck
      if (m === 'POST' && p === '/api/craft') {
        await walletOf(db, user.id, env);
        const r = await run(db, 'UPDATE wallet SET gems=gems-?, passes=passes+1 WHERE user_id=? AND gems>=? AND passes<?', PASS_GEMS, user.id, PASS_GEMS, MAX_PASSES);
        if (!r.meta.changes) return fail(400, `You need ${PASS_GEMS} gems, and can hold at most ${MAX_PASSES} passes.`);
        return json({ wallet: await walletOf(db, user.id, env) });
      }

      const del = /^\/api\/videos\/(\d+)$/.exec(p);
      if (m === 'DELETE' && del) {
        const v = await first(db, 'SELECT file, user_id FROM videos WHERE id=?', Number(del[1]));
        if (!v || v.user_id !== user.id) return fail(404, 'not found');
        await run(db, 'DELETE FROM videos WHERE id=?', Number(del[1]));
        if (v.file) await env.VIDEOS.delete(v.file);
        return json({ ok: true });
      }

      const media = /^\/media\/(\d+)$/.exec(p);
      if (m === 'GET' && media) {
        const v = await first(db, 'SELECT file, mime, user_id, deleted FROM videos WHERE id=?', Number(media[1]));
        if (!v) return fail(404, 'not found');
        if (v.user_id !== user.id && !(await friendIds(db, user.id)).includes(v.user_id)) return fail(404, 'not found');
        if (v.deleted) return fail(410, 'This video was deleted to free up space.');
        const buf = await env.VIDEOS.get(v.file, 'arrayBuffer');
        if (!buf) return fail(404, 'file missing');
        const size = buf.byteLength;
        const h = new Headers({ 'Content-Type': v.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600' });
        const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
        if (range) {
          const start = range[1] === '' ? size - Number(range[2]) : Number(range[1]);
          const end = range[1] !== '' && range[2] !== '' ? Math.min(Number(range[2]), size - 1) : size - 1;
          if (!(start >= 0 && start <= end && end < size)) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
          h.set('Content-Range', `bytes ${start}-${end}/${size}`);
          h.set('Content-Length', String(end - start + 1));
          return new Response(buf.slice(start, end + 1), { status: 206, headers: h });
        }
        h.set('Content-Length', String(size));
        return new Response(buf, { headers: h });
      }

      return fail(404, 'not found');
    } catch (e) {
      console.error(e);
      return fail(500, 'Server error.');
    }
  },

  // Daily cleanup (cron in wrangler.jsonc): delete videos whose 2-day warning is over, warn the next oldest if still too full.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(ensureSchema(env.DB).then(() => enforceStorage(env)));
  },
};
