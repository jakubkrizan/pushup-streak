// Push-up Streak server. Zero dependencies: node:http + node:sqlite (Node 22+).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { computeStreak } from './streak.js';
import { planRetention, canStore } from './retention.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(ROOT, 'data');
const VIDEOS = path.join(DATA, 'videos');
const PUBLIC = path.join(ROOT, 'public');
fs.mkdirSync(VIDEOS, { recursive: true });

const PORT = Number(process.env.PORT || 3000);
const MAX_BYTES = 300 * 1024 * 1024;
const SESSION_DAYS = 90;
// Storage guard (see retention.js): oldest videos get a warning, then are deleted 2 days later.
const LIMIT_BYTES = Number(process.env.STORAGE_LIMIT_MB || 8000) * 1048576;
const GRACE_MS = Number(process.env.RETENTION_GRACE_SECONDS || 172800) * 1000;

// ---------- database ----------
const db = new DatabaseSync(path.join(DATA, 'app.db'));
db.exec(`
  PRAGMA journal_mode = WAL;
  CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    salt TEXT NOT NULL, hash TEXT NOT NULL, created INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS videos (
    id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id),
    day TEXT NOT NULL, count INTEGER NOT NULL, method TEXT, confidence TEXT,
    duration REAL, file TEXT NOT NULL, mime TEXT NOT NULL, created INTEGER NOT NULL,
    size INTEGER NOT NULL DEFAULT 0, delete_at INTEGER, deleted INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS videos_user_day ON videos(user_id, day);
  CREATE TABLE IF NOT EXISTS invites (
    token TEXT PRIMARY KEY, inviter_id INTEGER NOT NULL REFERENCES users(id),
    created INTEGER NOT NULL, expires INTEGER NOT NULL, used_by INTEGER
  );
  CREATE TABLE IF NOT EXISTS friends (
    a INTEGER NOT NULL REFERENCES users(id), b INTEGER NOT NULL REFERENCES users(id),
    PRIMARY KEY (a, b), CHECK (a < b)
  );
`);

// databases created before the storage guard existed get the new columns
for (const col of ['size INTEGER NOT NULL DEFAULT 0', 'delete_at INTEGER', 'deleted INTEGER NOT NULL DEFAULT 0']) {
  try { db.exec(`ALTER TABLE videos ADD COLUMN ${col}`); } catch { /* already there */ }
}
const INVITE_DAYS = 7;
const userCount = () => db.prepare('SELECT COUNT(*) c FROM users').get().c;

function makeFriends(x, y) {
  if (x === y) return;
  db.prepare('INSERT OR IGNORE INTO friends(a,b) VALUES(?,?)').run(Math.min(x, y), Math.max(x, y));
}
const friendIds = (id) => db.prepare('SELECT CASE WHEN a=? THEN b ELSE a END AS f FROM friends WHERE a=? OR b=?').all(id, id, id).map((r) => r.f);
const canSee = (viewer, owner) => viewer === owner || friendIds(viewer).includes(owner);

// An invite is single-use and expires. Returns the invite row if still valid.
function validInvite(token) {
  const inv = db.prepare('SELECT i.*, u.name AS inviter FROM invites i JOIN users u ON u.id=i.inviter_id WHERE token=?').get(String(token || ''));
  return inv && inv.used_by == null && inv.expires > Date.now() ? inv : null;
}

// ---------- helpers ----------
const json = (res, status, body, headers = {}) => {
  const s = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(s), ...headers });
  res.end(s);
};
const fail = (res, status, msg) => json(res, status, { error: msg });

function readJson(req, limit = 10_000) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too big')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); } catch { reject(new Error('bad json')); } });
    req.on('error', reject);
  });
}

const hashPin = (pin, salt) => crypto.scryptSync(String(pin), salt, 32).toString('hex');
const parseCookies = (req) => Object.fromEntries((req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((p) => p[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));

function authUser(req) {
  const tok = parseCookies(req).sid;
  if (!tok) return null;
  const row = db.prepare('SELECT u.id, u.name, s.expires FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?').get(tok);
  if (!row || row.expires < Date.now()) return null;
  return { id: row.id, name: row.name };
}

function startSession(res, userId) {
  const token = crypto.randomBytes(24).toString('hex');
  const expires = Date.now() + SESSION_DAYS * 864e5;
  db.prepare('INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)').run(token, userId, expires);
  return { 'Set-Cookie': `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}` };
}

// simple per-IP rate limit for login/signup
const attempts = new Map();
function tooMany(req) {
  const ip = req.socket.remoteAddress; const now = Date.now();
  const list = (attempts.get(ip) || []).filter((t) => now - t < 10 * 60_000);
  list.push(now); attempts.set(ip, list);
  return list.length > 20;
}

// ---------- days & streaks ----------
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayToNum = (d) => Math.round(Date.parse(d + 'T00:00:00Z') / 864e5);

const usedBytes = () => db.prepare('SELECT COALESCE(SUM(size),0) s FROM videos WHERE deleted=0').get().s;
function enforceStorage() {
  const vids = db.prepare('SELECT id, size, created, delete_at, deleted, file FROM videos WHERE deleted=0').all();
  const plan = planRetention(vids, LIMIT_BYTES, Date.now(), { graceMs: GRACE_MS });
  for (const id of plan.deleteNow) {
    fs.rm(path.join(VIDEOS, vids.find((v) => v.id === id).file), () => {});
    db.prepare("UPDATE videos SET deleted=1, file='' WHERE id=?").run(id); // the push-up count stays
  }
  for (const id of plan.mark) db.prepare('UPDATE videos SET delete_at=? WHERE id=?').run(plan.deleteAt, id);
}

// Day N of a streak needs N push-ups (see streak.js). Counts from all videos posted that day add up.
function streakFor(userId, today) {
  const rows = db.prepare('SELECT day, SUM(count) AS c FROM videos WHERE user_id=? GROUP BY day').all(userId);
  return computeStreak(new Map(rows.map((r) => [dayToNum(r.day), r.c])), dayToNum(today));
}

function crewStatus(today, viewerId) {
  const ids = [viewerId, ...friendIds(viewerId)];
  return db.prepare(`SELECT id, name FROM users WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY name`).all(...ids).map((u) => {
    const s = streakFor(u.id, today);
    const t = db.prepare('SELECT COALESCE(SUM(count),0) c FROM videos WHERE user_id=?').get(u.id).c;
    return { name: u.name, ...s, todayPushups: s.todayCount, totalPushups: t };
  }).sort((a, b) => b.streak - a.streak || b.totalPushups - a.totalPushups);
}

// ---------- static & video serving ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon' };

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return fail(res, 404, 'not found');
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
}

function serveVideo(req, res, id) {
  const v = db.prepare('SELECT file, mime FROM videos WHERE id=?').get(id);
  if (!v) return fail(res, 404, 'not found');
  const file = path.join(VIDEOS, v.file);
  if (!fs.existsSync(file)) return fail(res, 404, 'file missing');
  const size = fs.statSync(file).size;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range) {
    let start = range[1] === '' ? size - Number(range[2]) : Number(range[1]);
    let end = range[1] !== '' && range[2] !== '' ? Number(range[2]) : size - 1;
    if (!(start >= 0 && start <= end && end < size)) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { 'Content-Type': v.mime, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { 'Content-Type': v.mime, 'Accept-Ranges': 'bytes', 'Content-Length': size });
  fs.createReadStream(file).pipe(res);
}

// ---------- routes ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;

    if (req.method === 'POST' && p === '/api/signup') {
      if (tooMany(req)) return fail(res, 429, 'Too many attempts, try again in a few minutes.');
      const { name, pin, invite } = await readJson(req);
      const inv = invite ? validInvite(invite) : null;
      if (invite && !inv) return fail(res, 400, 'This invite link is expired or was already used.');
      if (!inv && userCount() > 0 && process.env.OPEN_SIGNUP !== '1') return fail(res, 403, 'Sign-up is by invite only. Ask a friend for an invite link.');
      if (!/^[\w .-]{2,20}$/.test(name || '')) return fail(res, 400, 'Name: 2-20 letters, numbers or spaces.');
      if (!/^\d{4,12}$/.test(String(pin || ''))) return fail(res, 400, 'PIN: 4-12 digits.');
      if (db.prepare('SELECT 1 FROM users WHERE name=?').get(name.trim())) return fail(res, 409, 'That name is taken.');
      const salt = crypto.randomBytes(16).toString('hex');
      const r = db.prepare('INSERT INTO users(name,salt,hash,created) VALUES(?,?,?,?)').run(name.trim(), salt, hashPin(pin, salt), Date.now());
      const uid = Number(r.lastInsertRowid);
      if (inv) { makeFriends(uid, inv.inviter_id); db.prepare('UPDATE invites SET used_by=? WHERE token=?').run(uid, inv.token); }
      return json(res, 200, { ok: true, name: name.trim() }, startSession(res, uid));
    }

    if (req.method === 'POST' && p === '/api/login') {
      if (tooMany(req)) return fail(res, 429, 'Too many attempts, try again in a few minutes.');
      const { name, pin } = await readJson(req);
      const u = db.prepare('SELECT * FROM users WHERE name=?').get(String(name || '').trim());
      const ok = u && crypto.timingSafeEqual(Buffer.from(hashPin(pin, u.salt), 'hex'), Buffer.from(u.hash, 'hex'));
      if (!ok) return fail(res, 401, 'Wrong name or PIN.');
      return json(res, 200, { ok: true, name: u.name }, startSession(res, u.id));
    }

    if (req.method === 'POST' && p === '/api/logout') {
      const tok = parseCookies(req).sid;
      if (tok) db.prepare('DELETE FROM sessions WHERE token=?').run(tok);
      return json(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; Path=/; Max-Age=0' });
    }

    const prev = /^\/api\/invite\/([\w-]+)$/.exec(p);
    if (req.method === 'GET' && prev) {
      const inv = validInvite(prev[1]);
      return inv ? json(res, 200, { inviter: inv.inviter }) : fail(res, 404, 'This invite link is expired or was already used.');
    }

    // everything below needs a login (videos too, so only the crew can watch them)
    const needsAuth = p.startsWith('/api/') || p.startsWith('/media/');
    const user = needsAuth ? authUser(req) : null;
    if (needsAuth && !user) return fail(res, 401, 'Please log in.');

    if (req.method === 'POST' && p === '/api/invites') {
      const token = crypto.randomBytes(16).toString('hex');
      db.prepare('INSERT INTO invites(token,inviter_id,created,expires) VALUES(?,?,?,?)').run(token, user.id, Date.now(), Date.now() + INVITE_DAYS * 864e5);
      return json(res, 200, { token, days: INVITE_DAYS });
    }

    if (req.method === 'POST' && p === '/api/invite/accept') {
      const { token } = await readJson(req);
      const inv = validInvite(token);
      if (!inv) return fail(res, 400, 'This invite link is expired or was already used.');
      if (inv.inviter_id === user.id) return fail(res, 400, 'That is your own invite link. Send it to a friend.');
      makeFriends(user.id, inv.inviter_id);
      db.prepare('UPDATE invites SET used_by=? WHERE token=?').run(user.id, inv.token);
      return json(res, 200, { ok: true, friend: inv.inviter });
    }

    if (req.method === 'GET' && p === '/api/me') return json(res, 200, { name: user.name });

    if (req.method === 'GET' && p === '/api/state') {
      const today = url.searchParams.get('today');
      if (!DAY_RE.test(today || '')) return fail(res, 400, 'bad day');
      const ids = [user.id, ...friendIds(user.id)];
      const feed = db.prepare(`SELECT v.id, u.name, v.day, v.count, v.method, v.confidence, v.duration, v.created, v.delete_at, v.deleted
        FROM videos v JOIN users u ON u.id=v.user_id WHERE v.user_id IN (${ids.map(() => '?').join(',')}) ORDER BY v.created DESC LIMIT 60`).all(...ids);
      return json(res, 200, { me: user.name, crew: crewStatus(today, user.id), feed, maxMB: Math.floor(MAX_BYTES / 1048576), storage: { usedPct: Math.round((usedBytes() / LIMIT_BYTES) * 100) } });
    }

    if (req.method === 'POST' && p === '/api/videos') {
      const day = url.searchParams.get('day');
      const count = Number(url.searchParams.get('count'));
      const duration = Number(url.searchParams.get('duration')) || null;
      const method = (url.searchParams.get('method') || '').slice(0, 20);
      const confidence = (url.searchParams.get('confidence') || '').slice(0, 10);
      const mime = String(req.headers['content-type'] || '').split(';')[0];
      const len = Number(req.headers['content-length'] || 0);
      if (!DAY_RE.test(day || '') || Math.abs(dayToNum(day) - dayToNum(new Date().toISOString().slice(0, 10))) > 1) return fail(res, 400, 'Bad date.');
      if (!Number.isInteger(count) || count < 0 || count > 500) return fail(res, 400, 'Bad count.');
      if (!/^video\/[\w.+-]+$/.test(mime)) return fail(res, 400, 'Send a video file.');
      if (!len || len > MAX_BYTES) return fail(res, 413, `Video must be under ${MAX_BYTES / 1048576} MB.`);
      enforceStorage();
      if (!canStore(usedBytes(), len, LIMIT_BYTES)) { return fail(res, 507, 'Storage is full right now. Older videos are scheduled for deletion; try again after they are removed, or ask the owner to raise the limit.'); }
      const ext = { 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov' }[mime] || '.bin';
      const file = crypto.randomBytes(12).toString('hex') + ext;
      const out = fs.createWriteStream(path.join(VIDEOS, file));
      let got = 0, aborted = false;
      req.on('data', (c) => { got += c.length; if (got > MAX_BYTES && !aborted) { aborted = true; req.destroy(); } });
      req.pipe(out);
      out.on('finish', () => {
        if (aborted || got !== len) { fs.rm(path.join(VIDEOS, file), () => {}); return fail(res, 400, 'Upload incomplete.'); }
        const r = db.prepare('INSERT INTO videos(user_id,day,count,method,confidence,duration,file,mime,created,size) VALUES(?,?,?,?,?,?,?,?,?,?)')
          .run(user.id, day, count, method, confidence, duration, file, mime, Date.now(), got);
        enforceStorage();
        json(res, 200, { ok: true, id: Number(r.lastInsertRowid), streak: streakFor(user.id, day) });
      });
      out.on('error', () => fail(res, 500, 'Could not save video.'));
      return;
    }

    const del = /^\/api\/videos\/(\d+)$/.exec(p);
    if (req.method === 'DELETE' && del) {
      const v = db.prepare('SELECT file, user_id FROM videos WHERE id=?').get(del[1]);
      if (!v || v.user_id !== user.id) return fail(res, 404, 'not found');
      db.prepare('DELETE FROM videos WHERE id=?').run(del[1]);
      if (v.file) fs.rm(path.join(VIDEOS, v.file), () => {});
      return json(res, 200, { ok: true });
    }

    const media = /^\/media\/(\d+)$/.exec(p);
    if (req.method === 'GET' && media) {
      const owner = db.prepare('SELECT user_id, deleted FROM videos WHERE id=?').get(media[1]);
      if (!owner || !canSee(user.id, owner.user_id)) return fail(res, 404, 'not found');
      if (owner.deleted) return fail(res, 410, 'This video was deleted to free up space.');
      return serveVideo(req, res, Number(media[1]));
    }

    if (req.method === 'GET') return serveStatic(req, res, p);
    fail(res, 405, 'method not allowed');
  } catch (e) {
    console.error(e);
    if (!res.headersSent) fail(res, 500, 'Server error.');
  }
});

setInterval(enforceStorage, 10 * 60_000).unref();
enforceStorage();

server.listen(PORT, '0.0.0.0', () => {
  const lan = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
  console.log(`\nPush-up Streak running`);
  console.log(`  this PC:        http://localhost:${PORT}`);
  if (lan) console.log(`  same Wi-Fi:     http://${lan}:${PORT}`);
  console.log(userCount() === 0 ? '  First sign-up creates the owner account. Everyone else joins by invite link.\n' : '');
});
