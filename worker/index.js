// One More on Cloudflare: Worker + D1 (database) + KV (videos) + static assets (public/).
// Everything here is on Cloudflare's free plan: no payment method is ever needed.
// Same API as server.js (the self-hosted Node version). Deployed from GitHub, nothing runs on your PC.
import { computeStreak } from '../streak.js';
import { planRetention, canStore } from '../retention.js';
import { dayOffPrice, EXTRA_DARES, MAX_EXTRA_PER_DAY, CHALLENGES, dareReward, questsFor, QUEST_CAP_PER_DAY } from '../rewards.js';
import { rollPrize, PRIZES, TITLES, TITLE_INFO, TITLE_DUPLICATE_GEMS, PASS_EXCESS_GEMS, CHEST_COST, MAX_PASSES } from '../rewards.js';
import { ACHIEVEMENTS, ACH_UNIT } from '../achievements.js';
import { judgeReport } from '../judge.js';
import { notifyUsers, okEndpoint } from './push.js';

const MAX_BYTES = 24 * 1024 * 1024; // KV values are capped at 25 MiB; one request carries at most this much
// Bigger videos (an iPhone clip is often 30-100 MB) are sent in parts of PART_BYTES and kept as several KV values.
// The file name says how many: "abc~3.mov" is stored as "abc~3.mov#0", "#1", "#2".
const PART_BYTES = 16 * 1024 * 1024;
const MAX_PARTS = 12;
const MAX_UPLOAD = PART_BYTES * MAX_PARTS; // 192 MiB
const partsOf = (file) => { const m = /~(\d+)\.\w+$/.exec(file || ''); return m ? Number(m[1]) : 0; };
async function deleteVideoFile(env, file) {
  if (!file) return;
  const n = partsOf(file);
  if (!n) return env.VIDEOS.delete(file);
  for (let i = 0; i < n; i++) await env.VIDEOS.delete(`${file}#${i}`);
}
// Bytes start..end (inclusive) of a stored video, reading only the parts that hold them.
async function readVideoRange(env, file, start, end) {
  const n = partsOf(file);
  if (!n) { const buf = await env.VIDEOS.get(file, 'arrayBuffer'); return buf && new Uint8Array(buf, start, end - start + 1); }
  const out = new Uint8Array(end - start + 1);
  for (let i = Math.floor(start / PART_BYTES); i <= Math.floor(end / PART_BYTES); i++) {
    const buf = await env.VIDEOS.get(`${file}#${i}`, 'arrayBuffer');
    if (!buf) return null;
    const base = i * PART_BYTES, from = Math.max(start, base) - base, to = Math.min(end, base + buf.byteLength - 1) - base;
    out.set(new Uint8Array(buf, from, to - from + 1), base + from - start);
  }
  return out;
}
const SESSION_DAYS = 90;
const INVITE_DAYS = 7;
const MAX_CREWS = 8, MAX_CREW_SIZE = 20; // groups per person, people per group
// Storage guard (see retention.js): oldest videos get a warning, then are deleted 2 days later.
const limitBytes = (env) => Number(env.STORAGE_LIMIT_MB || 800) * 1048576; // KV free tier is 1 GB, keep headroom
const graceMs = (env) => Number(env.RETENTION_GRACE_SECONDS || 172800) * 1000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const dayToNum = (d) => Math.round(Date.parse(d + 'T00:00:00Z') / 864e5);
const numToDay = (n) => new Date(n * 864e5).toISOString().slice(0, 10);
// weeks run Monday to Sunday; 1970-01-01 was a Thursday
const weekStart = (dayNum) => dayNum - ((dayNum + 3) % 7);
const CROWN_REWARD = { keys: 1, gems: 30 }; // paid once to the winner of each group each week
const CROWN_EXTRAS = [5, 10, 25]; // the winner's dare is free; extra push-ups up to this, or any video dare

// who did the most push-ups in this group in the week that started on weekNum (approved videos only); needs 2+ members and at least one push-up
async function weekWinner(db, crewId, weekNum) {
  if ((await first(db, 'SELECT COUNT(*) c FROM crew_members WHERE crew_id=?', crewId)).c < 2) return null;
  const r = await first(db, "SELECT u.id, u.name, SUM(v.count) s FROM crew_members m JOIN users u ON u.id=m.user_id JOIN videos v ON v.user_id=u.id AND v.review_status='approved' AND v.day>=? AND v.day<=? WHERE m.crew_id=? GROUP BY u.id ORDER BY s DESC, u.name LIMIT 1", numToDay(weekNum), numToDay(weekNum + 6), crewId);
  return r && r.s > 0 ? { id: r.id, name: r.name, pushups: r.s } : null;
}
// for each of my groups: last week's winner, and whether the winner's free dare of this week is still there
async function crownsFor(db, userId, today, env) {
  const wk = weekStart(dayToNum(today)), out = [];
  for (const c of await myCrews(db, userId)) {
    const w = await weekWinner(db, c.id, wk - 7);
    if (!w) continue;
    const used = await first(db, 'SELECT u.name FROM crown_used k JOIN users u ON u.id=k.to_id WHERE k.crew_id=? AND k.week=?', c.id, wk);
    let paid = false;
    if (w.id === userId && (await run(db, 'INSERT OR IGNORE INTO crown_paid(crew_id,week,user_id) VALUES(?,?,?)', c.id, wk, userId)).meta.changes) { await addReward(db, userId, CROWN_REWARD, env); paid = true; }
    out.push({ reward: CROWN_REWARD, paidNow: paid, crew: c.id, crewName: c.name, winner: w.name, pushups: w.pushups, mine: w.id === userId, used: used ? used.name : null, endsIn: wk + 7 - dayToNum(today) });
  }
  return out;
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS reports (video_id INTEGER NOT NULL, user_id INTEGER NOT NULL, reason TEXT, note TEXT, upheld INTEGER NOT NULL, why TEXT, created INTEGER NOT NULL, PRIMARY KEY(video_id, user_id))`,
  `CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE COLLATE NOCASE, salt TEXT NOT NULL, hash TEXT NOT NULL, created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS videos (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL, method TEXT, confidence TEXT, duration REAL, file TEXT NOT NULL, mime TEXT NOT NULL, created INTEGER NOT NULL, size INTEGER NOT NULL DEFAULT 0, delete_at INTEGER, deleted INTEGER NOT NULL DEFAULT 0, review_status TEXT NOT NULL DEFAULT 'approved', reviewer_id INTEGER, review_reason TEXT, review_note TEXT, reviewed_at INTEGER)`,
  `CREATE INDEX IF NOT EXISTS videos_user_day ON videos(user_id, day)`,
  `CREATE TABLE IF NOT EXISTS invites (token TEXT PRIMARY KEY, inviter_id INTEGER NOT NULL, created INTEGER NOT NULL, expires INTEGER NOT NULL, used_by INTEGER)`,
  `CREATE TABLE IF NOT EXISTS friends (a INTEGER NOT NULL, b INTEGER NOT NULL, PRIMARY KEY (a, b), CHECK (a < b))`,
  `CREATE TABLE IF NOT EXISTS signups (ip TEXT NOT NULL, ts INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS pow_used (c TEXT PRIMARY KEY, ts INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS attempts (ip TEXT NOT NULL, ts INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS wallet (user_id INTEGER PRIMARY KEY, keys INTEGER NOT NULL DEFAULT 0, gems INTEGER NOT NULL DEFAULT 0, passes INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS earned (user_id INTEGER NOT NULL, day TEXT NOT NULL, PRIMARY KEY (user_id, day))`,
  `CREATE TABLE IF NOT EXISTS dares (id INTEGER PRIMARY KEY, from_id INTEGER NOT NULL, to_id INTEGER NOT NULL, day TEXT NOT NULL, kind TEXT NOT NULL, extra INTEGER NOT NULL DEFAULT 0, challenge TEXT, cost INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open', video_id INTEGER, created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS claimed (user_id INTEGER NOT NULL, d INTEGER NOT NULL, PRIMARY KEY (user_id, d))`,
  `CREATE TABLE IF NOT EXISTS titles (user_id INTEGER NOT NULL, title TEXT NOT NULL, PRIMARY KEY (user_id, title))`,
  `CREATE TABLE IF NOT EXISTS push_subs (id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS diag (id INTEGER PRIMARY KEY, created INTEGER NOT NULL, user_id INTEGER, sid TEXT, stage TEXT, ok INTEGER NOT NULL DEFAULT 1, info TEXT)`,
  `CREATE TABLE IF NOT EXISTS crown_paid (crew_id INTEGER NOT NULL, week INTEGER NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY (crew_id, week))`,
  `CREATE TABLE IF NOT EXISTS crown_used (crew_id INTEGER NOT NULL, week INTEGER NOT NULL, user_id INTEGER NOT NULL, to_id INTEGER NOT NULL, created INTEGER NOT NULL, PRIMARY KEY (crew_id, week))`,
  `CREATE TABLE IF NOT EXISTS powers (user_id INTEGER NOT NULL, day TEXT NOT NULL, title TEXT NOT NULL, paid INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user_id, day))`,
  `CREATE TABLE IF NOT EXISTS rests (user_id INTEGER NOT NULL, day TEXT NOT NULL, PRIMARY KEY (user_id, day))`,
  // groups ("crews" in the code): a named set of friends. Joining one makes you friends with everyone in it.
  `CREATE TABLE IF NOT EXISTS crews (id INTEGER PRIMARY KEY, name TEXT NOT NULL, owner_id INTEGER NOT NULL, created INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS crew_members (crew_id INTEGER NOT NULL, user_id INTEGER NOT NULL, PRIMARY KEY (crew_id, user_id))`,
  // one row per paid quest video
  `CREATE TABLE IF NOT EXISTS quest_done (video_id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, day TEXT NOT NULL, quest TEXT NOT NULL, gems INTEGER NOT NULL)`,
];
// columns added after the first release: an existing database gets them here (a duplicate-column error just means it is already there)
const MIGRATE = [
  `ALTER TABLE users ADD COLUMN renamed INTEGER NOT NULL DEFAULT 0`,
  `ALTER TABLE users ADD COLUMN title_on TEXT`,
  `ALTER TABLE videos ADD COLUMN review_status TEXT NOT NULL DEFAULT 'approved'`,
  `ALTER TABLE videos ADD COLUMN reviewer_id INTEGER`,
  `ALTER TABLE videos ADD COLUMN review_reason TEXT`,
  `ALTER TABLE videos ADD COLUMN review_note TEXT`,
  `ALTER TABLE videos ADD COLUMN reviewed_at INTEGER`,
  `ALTER TABLE videos ADD COLUMN quest TEXT`,
  `ALTER TABLE videos ADD COLUMN recount_from INTEGER`,
  `ALTER TABLE videos ADD COLUMN recount_by INTEGER`,
  `ALTER TABLE invites ADD COLUMN crew_id INTEGER`,
];
let schemaReady = null;
const ensureSchema = (db) => (schemaReady ??= (async () => {
  await db.batch(SCHEMA.map((q) => db.prepare(q)));
  for (const q of MIGRATE) {
    try { await db.prepare(q).run(); } catch (e) { if (!/duplicate column/i.test(String(e.message || e))) throw e; }
  }
})().catch((e) => { schemaReady = null; throw e; }));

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
    await deleteVideoFile(env, vids.find((v) => v.id === id).file);
    await run(db, "UPDATE videos SET deleted=1, file='' WHERE id=?", id); // the push-up count stays
  }
  for (const id of plan.mark) await run(db, 'UPDATE videos SET delete_at=? WHERE id=?', plan.deleteAt, id);
}

// Privacy: once a video has been looked at (or never needed looking at), the cloud copy is deleted. The count and streak stay; the person keeps the original on their own device.
// Set DELETE_AFTER_REVIEW=0 to keep videos until the storage guard removes them.
const dropAfterReview = (env) => env.DELETE_AFTER_REVIEW !== '0';
async function dropFile(db, env, id) {
  if (!dropAfterReview(env)) return;
  const v = await first(db, 'SELECT file FROM videos WHERE id=? AND deleted=0', id);
  if (!v) return;
  await deleteVideoFile(env, v.file);
  await run(db, "UPDATE videos SET deleted=1, file='' WHERE id=?", id);
}
// ---------- public sign-up: bot check ----------
// No third party needed. The browser has to solve a small puzzle (a hash with a few leading zero bits) that the server signed,
// which costs a real computer about a second but makes mass sign-ups expensive. Plus: a hidden trap field, a minimum wait,
// each puzzle works once, 3 sign-ups per address per day, and a cap on the total number of accounts.
const POW_BITS = 17;
const enc = new TextEncoder();
const hexBuf = (buf) => hex(new Uint8Array(buf));
async function hmac(env, text) {
  const key = await crypto.subtle.importKey('raw', enc.encode('pow:' + (env.SETUP_CODE || 'open')), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hexBuf(await crypto.subtle.sign('HMAC', key, enc.encode(text)));
}
async function newChallenge(env) {
  const body = `${Date.now()}.${randomHex(8)}`;
  return { c: `${body}.${(await hmac(env, body)).slice(0, 32)}`, bits: POW_BITS };
}
const leadingZeroBits = (bytes) => { let n = 0; for (const b of bytes) { if (b === 0) { n += 8; continue; } n += Math.clz32(b) - 24; break; } return n; };
async function checkHuman(env, db, req, b) {
  if (b.website) return 'Something is wrong with this sign-up.'; // hidden trap field: only bots fill it in
  const [ts, nonce, sig] = String(b.c || '').split('.');
  if (!ts || !nonce || !sig || sig !== (await hmac(env, `${ts}.${nonce}`)).slice(0, 32)) return 'Human check failed. Reload the page and try again.';
  const age = Date.now() - Number(ts);
  if (!(age > 1000 && age < 15 * 60_000)) return age <= 1000 ? 'Too fast. Try again.' : 'The check expired. Try again.';
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`${b.c}:${String(b.n || '')}`)));
  if (leadingZeroBits(digest) < POW_BITS) return 'Human check failed. Reload the page and try again.';
  await run(db, 'DELETE FROM pow_used WHERE ts < ?', Date.now() - 20 * 60_000);
  try { await run(db, 'INSERT INTO pow_used(c,ts) VALUES(?,?)', b.c, Date.now()); } catch { return 'Human check was already used. Reload the page.'; }
  return null;
}
async function signupLimited(env, db, req) {
  const ip = hexBuf(await crypto.subtle.digest('SHA-256', enc.encode((req.headers.get('CF-Connecting-IP') || 'local') + ':signup')));
  const now = Date.now();
  await run(db, 'DELETE FROM signups WHERE ts < ?', now - 864e5);
  if ((await first(db, 'SELECT COUNT(*) c FROM signups WHERE ip=?', ip)).c >= (Number(env.SIGNUPS_PER_IP_DAY) || 3)) return 'Too many accounts from this network today. Try again tomorrow, or ask a friend for an invite link.';
  if ((await userCount(db)) >= (Number(env.MAX_USERS) || 500)) return 'This app is full right now. Ask a friend for an invite link.';
  await run(db, 'INSERT INTO signups(ip,ts) VALUES(?,?)', ip, now);
  return null;
}
const userCount = async (db) => (await first(db, 'SELECT COUNT(*) c FROM users')).c;
async function makeFriends(db, x, y) {
  if (x !== y) await run(db, 'INSERT OR IGNORE INTO friends(a,b) VALUES(?,?)', Math.min(x, y), Math.max(x, y));
}
const friendIds = async (db, id) => (await all(db, 'SELECT CASE WHEN a=?1 THEN b ELSE a END AS f FROM friends WHERE a=?1 OR b=?1', id)).map((r) => r.f);
// groups
const crewSize = async (db, id) => (await first(db, 'SELECT COUNT(*) c FROM crew_members WHERE crew_id=?', id)).c;
const myCrews = async (db, userId) => all(db, 'SELECT c.id, c.name, c.owner_id, o.name AS owner FROM crews c JOIN crew_members m ON m.crew_id=c.id JOIN users o ON o.id=c.owner_id WHERE m.user_id=? ORDER BY c.id', userId);
// joining a group makes you friends with every member (the friend list is what decides who sees what). Returns an error text or null.
async function joinCrew(db, crewId, userId) {
  if (!crewId) return null;
  const crew = await first(db, 'SELECT id FROM crews WHERE id=?', crewId);
  if (!crew) return null; // the group was deleted meanwhile: the invite still makes you friends with the inviter
  const members = (await all(db, 'SELECT user_id FROM crew_members WHERE crew_id=?', crewId)).map((r) => r.user_id);
  if (members.includes(userId)) return null;
  if (members.length >= MAX_CREW_SIZE) return 'This group is full.';
  if ((await first(db, 'SELECT COUNT(*) c FROM crew_members WHERE user_id=?', userId)).c >= MAX_CREWS) return `You are already in ${MAX_CREWS} groups.`;
  await run(db, 'INSERT OR IGNORE INTO crew_members(crew_id,user_id) VALUES(?,?)', crewId, userId);
  for (const m of members) await makeFriends(db, userId, m);
  return null;
}
async function validInvite(db, token) {
  const inv = await first(db, 'SELECT i.*, u.name AS inviter, c.name AS crew FROM invites i JOIN users u ON u.id=i.inviter_id LEFT JOIN crews c ON c.id=i.crew_id WHERE token=?', String(token || ''));
  return inv && inv.used_by == null && inv.expires > Date.now() ? inv : null;
}

async function streakFor(db, userId, today) {
  const rows = await all(db, "SELECT day, SUM(count) AS c FROM videos WHERE user_id=? AND review_status='approved' GROUP BY day", userId);
  const rests = await all(db, 'SELECT day FROM rests WHERE user_id=?', userId);
  const ex = await all(db, "SELECT day, SUM(extra) AS e FROM dares WHERE to_id=? AND kind='extra' GROUP BY day", userId);
  return computeStreak(new Map(rows.map((r) => [dayToNum(r.day), r.c])), dayToNum(today), new Set(rests.map((r) => dayToNum(r.day))), new Map(ex.map((r) => [dayToNum(r.day), r.e])));
}

// ---------- rewards: keys, gems, chests, rest passes ----------
const chestCost = (env) => Number(env.CHEST_COST) || CHEST_COST;
async function walletOf(db, userId, env = {}) {
  await run(db, 'INSERT OR IGNORE INTO wallet(user_id) VALUES(?)', userId);
  const w = await first(db, 'SELECT keys, gems, passes FROM wallet WHERE user_id=?', userId);
  return { ...w, prizes: PRIZES, chestCost: chestCost(env), maxPasses: MAX_PASSES };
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

// pay a reward bundle {keys, gems, passes}. Passes you cannot hold anymore pay gems instead.
async function addReward(db, userId, r, env) {
  const w = await walletOf(db, userId, env);
  const room = Math.max(0, MAX_PASSES - w.passes), givePass = Math.min(room, r.passes || 0), extra = (r.passes || 0) - givePass;
  await run(db, 'UPDATE wallet SET keys=keys+?, gems=gems+?, passes=passes+? WHERE user_id=?', r.keys || 0, (r.gems || 0) + extra * PASS_EXCESS_GEMS, givePass, userId);
  if (r.title) await run(db, 'INSERT OR IGNORE INTO titles(user_id, title) VALUES(?,?)', userId, r.title);
}
// the title you wear (the one you picked, else the newest) and the power it gives today
async function activeTitle(db, userId) {
  const u = await first(db, 'SELECT title_on FROM users WHERE id=?', userId);
  if (u?.title_on && (await first(db, 'SELECT 1 x FROM titles WHERE user_id=? AND title=?', userId, u.title_on))) return u.title_on;
  return (await first(db, 'SELECT title FROM titles WHERE user_id=? ORDER BY rowid DESC LIMIT 1', userId))?.title || null;
}
async function powerOn(db, userId, day) {
  const r = await first(db, 'SELECT title FROM powers WHERE user_id=? AND day=?', userId, day);
  return r && TITLE_INFO[r.title] ? { title: r.title, info: TITLE_INFO[r.title] } : null;
}
async function titlesState(db, userId, today) {
  const owned = (await all(db, 'SELECT title FROM titles WHERE user_id=? ORDER BY rowid', userId)).map((r) => r.title);
  return { owned, equipped: await activeTitle(db, userId), usedToday: (await first(db, 'SELECT title FROM powers WHERE user_id=? AND day=?', userId, today))?.title || null, catalog: TITLE_INFO };
}
// what each kind of achievement counts
async function achProgress(db, userId, best) {
  return {
    streak: best,
    total: (await first(db, "SELECT COALESCE(SUM(count),0) c FROM videos WHERE user_id=? AND review_status='approved'", userId)).c,
    day: (await first(db, "SELECT COALESCE(MAX(s),0) c FROM (SELECT SUM(count) s FROM videos WHERE user_id=? AND review_status='approved' GROUP BY day)", userId)).c,
    quests: (await first(db, 'SELECT COUNT(*) c FROM quest_done WHERE user_id=?', userId)).c,
    friends: (await friendIds(db, userId)).length,
    groups: (await first(db, 'SELECT COUNT(*) c FROM crew_members WHERE user_id=?', userId)).c,
  };
}
// each achievement pays once, the first time you reach it
async function grantAchievements(db, env, userId, best) {
  const got = [], prog = await achProgress(db, userId, best);
  for (const a of ACHIEVEMENTS) {
    if (prog[a.kind] < a.at) continue;
    const r = await run(db, 'INSERT OR IGNORE INTO claimed(user_id, d) VALUES(?,?)', userId, a.id);
    if (r.meta.changes) { await addReward(db, userId, a.reward, env); got.push({ id: a.id, name: a.name, icon: a.icon, reward: a.reward }); }
  }
  return got;
}
// ---------- gem shop: dares ----------
async function payDare(db, env, d) {
  const r = await run(db, "UPDATE dares SET status='done' WHERE id=? AND status='open'", d.id);
  if (r.meta.changes) await addReward(db, d.to_id, { gems: dareReward(d.cost) }, env);
}
// extra push-ups are done when the day is done
async function completeExtras(db, env, userId, day) {
  for (const d of await all(db, "SELECT id, to_id, cost FROM dares WHERE to_id=? AND day=? AND kind='extra' AND status='open'", userId, day)) await payDare(db, env, d);
}
// a video dare is done when the video that carries it is approved
async function payQuest(db, env, videoId) {
  const v = await first(db, 'SELECT user_id, day, quest, count FROM videos WHERE id=? AND quest IS NOT NULL', videoId);
  const q = v && questsFor(v.day).find((x) => x.id === v.quest);
  if (!q || v.count < q.reps) return;
  if ((await first(db, 'SELECT COUNT(*) c FROM quest_done WHERE user_id=? AND day=?', v.user_id, v.day)).c >= QUEST_CAP_PER_DAY) return;
  if (q.keys && (await first(db, 'SELECT COUNT(*) c FROM quest_done WHERE user_id=? AND quest=?', v.user_id, q.id)).c) return; // a key quest pays once a day
  let gems = q.gems;
  const pw = await powerOn(db, v.user_id, v.day); // the title power of that day: more gems for quests
  if (gems && pw?.info.kind === 'magnet') gems = Math.round((gems * (100 + pw.info.pct)) / 100);
  if (gems && pw?.info.kind === 'hard') gems *= pw.info.mult;
  const r = await run(db, 'INSERT OR IGNORE INTO quest_done(video_id,user_id,day,quest,gems) VALUES(?,?,?,?,?)', videoId, v.user_id, v.day, q.id, gems);
  if (r.meta.changes) await addReward(db, v.user_id, { gems, keys: q.keys }, env);
}
async function completeVideoDares(db, env, videoId) {
  await payQuest(db, env, videoId);
  for (const d of await all(db, "SELECT id, to_id, cost FROM dares WHERE video_id=? AND kind='challenge' AND status='open'", videoId)) await payDare(db, env, d);
}

// after anything that changes what counts: pay the day's key and any new achievements
async function settle(db, env, userId, day) {
  const streak = await streakFor(db, userId, day);
  const keyEarned = streak.doneToday ? await payKey(db, userId, day) : false;
  // extra-push-up dares pay gems only once no video of that day can be reported any more
  if (streak.doneToday && !(await first(db, "SELECT 1 FROM videos WHERE user_id=? AND day=? AND review_status='approved' AND review_reason='ai'", userId, day))) await completeExtras(db, env, userId, day);
  let bonusKeys = 0; // "hard" title powers pay extra keys once the harder day is finished
  if (streak.doneToday) {
    const pw = await powerOn(db, userId, day);
    if (pw?.info.kind === 'hard' && (await run(db, 'UPDATE powers SET paid=1 WHERE user_id=? AND day=? AND paid=0', userId, day)).meta.changes) { await addReward(db, userId, { keys: pw.info.keys }, env); bonusKeys = pw.info.keys; }
  }
  return { streak, keyEarned, bonusKeys, unlocked: await grantAchievements(db, env, userId, streak.best) };
}

// ---------- friend review ----------
const restsLast7 = async (db, userId, today) => (await first(db, 'SELECT COUNT(*) c FROM rests WHERE user_id=? AND day>?', userId, new Date(Date.parse(today + 'T00:00:00Z') - 7 * 864e5).toISOString().slice(0, 10))).c;
const REVIEW_REASONS = { expired: 'Nobody reviewed it in 7 days', dare: 'Did not do the dare', quest: 'Not the quest push-up style', knees: 'Knees on the floor', depth: 'Not low enough', body: 'Body not straight', count: 'Fewer reps than the app counted', cut: 'Video is cut or sped up', other: 'Something else' };
// a friend has 24 h to look. If the app was confident and nobody did, it counts. A removed video cannot be reviewed, so it counts too.
async function sweepReviews(db, env) {
  const limit = Date.now() - (Number(env.REVIEW_AUTO_SECONDS) || 86400) * 1000;
  const rows = await all(db, "SELECT id, user_id, day FROM videos WHERE review_status='pending' AND (deleted=1 OR (confidence='high' AND created<?))", limit);
  for (const v of rows) {
    await run(db, "UPDATE videos SET review_status='approved', review_reason='auto', reviewed_at=? WHERE id=? AND review_status='pending'", Date.now(), v.id);
    await completeVideoDares(db, env, v.id);
    await dropFile(db, env, v.id);
    await settle(db, env, v.user_id, v.day);
  }
  // the report window is over: gems for quests and dares are paid and the cloud copy goes
  for (const v of await all(db, "SELECT id, user_id, day FROM videos WHERE review_status='approved' AND review_reason='ai' AND created<?", limit)) {
    await run(db, "UPDATE videos SET review_reason='ai-final' WHERE id=? AND review_reason='ai'", v.id);
    await completeVideoDares(db, env, v.id);
    await dropFile(db, env, v.id);
    await settle(db, env, v.user_id, v.day);
  }
  // nobody reviewed it for a week (and the app was not sure): it is dropped and does not count
  const old = await all(db, "SELECT id FROM videos WHERE review_status='pending' AND created<?", Date.now() - (Number(env.REVIEW_EXPIRE_SECONDS) || 7 * 86400) * 1000);
  for (const v of old) {
    await run(db, "UPDATE videos SET review_status='rejected', review_reason='expired', reviewed_at=? WHERE id=? AND review_status='pending'", Date.now(), v.id);
    await run(db, "UPDATE dares SET video_id=NULL WHERE video_id=? AND status='open'", v.id);
    await dropFile(db, env, v.id);
  }
}
async function crewStatus(db, viewerId, today) {
  const ids = [viewerId, ...(await friendIds(db, viewerId))];
  const users = await all(db, `SELECT id, name FROM users WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY name`, ...ids);
  const out = await Promise.all(users.map(async (u) => {
    const s = await streakFor(db, u.id, today);
    const t = (await first(db, "SELECT COALESCE(SUM(count),0) c FROM videos WHERE user_id=? AND review_status='approved'", u.id)).c;
    const pendingToday = (await first(db, "SELECT COALESCE(SUM(count),0) c FROM videos WHERE user_id=? AND day=? AND review_status='pending'", u.id, today)).c;
    const title = await activeTitle(db, u.id);
    const gems = (await first(db, 'SELECT gems FROM wallet WHERE user_id=?', u.id))?.gems || 0;
    const inCrews = (await all(db, 'SELECT crew_id FROM crew_members WHERE user_id=?', u.id)).map((r) => r.crew_id);
    const ach = (await first(db, 'SELECT COUNT(*) c FROM claimed WHERE user_id=?', u.id)).c;
    const questsToday = (await first(db, 'SELECT COUNT(*) c FROM quest_done WHERE user_id=? AND day=?', u.id, today)).c;
    return { name: u.name, ...s, todayPushups: s.todayCount, totalPushups: t, gems, pendingToday, title, inCrews, ach, questsToday };
  }));
  return out.sort((a, b) => b.streak - a.streak || b.totalPushups - a.totalPushups);
}

// the video list with everything a card needs: quest, carried dares, my own report
async function buildFeed(db, viewerId, ids, limit) {
  const feed = await all(db, `SELECT v.id, u.name, v.day, v.count, v.method, v.confidence, v.duration, v.created, v.delete_at, v.deleted, v.quest,
      v.review_status, v.review_reason, v.review_note, v.reviewed_at, r.name AS reviewer, v.recount_from, c.name AS recounter
    FROM videos v JOIN users u ON u.id=v.user_id LEFT JOIN users r ON r.id=v.reviewer_id LEFT JOIN users c ON c.id=v.recount_by
    WHERE v.user_id IN (${ids.map(() => '?').join(',')}) ORDER BY v.created DESC LIMIT ${limit}`, ...ids);
  const fids = feed.map((v) => v.id);
  const carried = fids.length ? await all(db, `SELECT d.video_id, d.challenge, d.status, u.name AS from_name FROM dares d JOIN users u ON u.id=d.from_id WHERE d.kind='challenge' AND d.video_id IN (${fids.map(() => '?').join(',')})`, ...fids) : [];
  const mine = fids.length ? await all(db, `SELECT video_id, upheld, why FROM reports WHERE user_id=? AND video_id IN (${fids.map(() => '?').join(',')})`, viewerId, ...fids) : [];
  for (const v of feed) { const r = mine.find((x) => x.video_id === v.id); v.myReport = r ? { upheld: !!r.upheld, why: r.why } : null; }
  for (const v of feed) { const q = v.quest && questsFor(v.day).find((x) => x.id === v.quest); v.quest = q ? { name: q.name, text: q.text, reps: q.reps, gems: q.gems } : null; }
  for (const v of feed) v.dares = carried.filter((d) => d.video_id === v.id).map((d) => ({ from: d.from_name, text: CHALLENGES.find((c) => c.id === d.challenge)?.text || d.challenge, status: d.status }));
  return feed;
}

// ---------- the Worker ----------
export default {
  async fetch(req, env, ctx) {
    try {
      const db = env.DB;
      await ensureSchema(db);
      const url = new URL(req.url);
      const p = url.pathname;
      const m = req.method;

      if (m === 'GET' && p === '/api/status') {
        const firstRun = (await userCount(db)) === 0;
        return json({ firstRun, needsSetupCode: firstRun && !!env.SETUP_CODE, open: env.OPEN_SIGNUP === '1' });
      }

      if (m === 'GET' && p === '/api/challenge') return json(await newChallenge(env));
      if (m === 'POST' && p === '/api/signup') {
        if (await tooMany(req, db)) return fail(429, 'Too many attempts, try again in a few minutes.');
        const signupBody = await bodyJson(req);
        const { name, pin, invite, setup } = signupBody;
        const bodyJsonOf = async () => signupBody;
        const inv = invite ? await validInvite(db, invite) : null;
        if (invite && !inv) return fail(400, 'This invite link is expired or was already used.');
        if (!inv) {
          const firstRun = (await userCount(db)) === 0;
          if (!firstRun && env.OPEN_SIGNUP !== '1') return fail(403, 'Sign-up is by invite only. Ask a friend for an invite link.');
          if (!firstRun) {
            const bad = (await checkHuman(env, db, req, await bodyJsonOf(req))) || (await signupLimited(env, db, req));
            if (bad) return fail(400, bad);
          }
          if (firstRun && env.SETUP_CODE && String(setup || '') !== env.SETUP_CODE) return fail(403, 'Wrong setup code.');
        }
        if (!/^[\w .-]{2,20}$/.test(name || '')) return fail(400, 'Name: 2-20 letters, numbers or spaces.');
        if (!/^\d{4,12}$/.test(String(pin || ''))) return fail(400, 'PIN: 4-12 digits.');
        if (await first(db, 'SELECT 1 FROM users WHERE name=?', name.trim())) return fail(409, 'That name is taken.');
        const salt = randomHex(16);
        const r = await run(db, 'INSERT INTO users(name,salt,hash,created) VALUES(?,?,?,?)', name.trim(), salt, await hashPin(pin, salt, iters(env)), Date.now());
        const uid = r.meta.last_row_id;
        if (inv) { await makeFriends(db, uid, inv.inviter_id); await joinCrew(db, inv.crew_id, uid); await run(db, 'UPDATE invites SET used_by=? WHERE token=?', uid, inv.token); }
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
        return inv ? json({ inviter: inv.inviter, crew: inv.crew || null }) : fail(404, 'This invite link is expired or was already used.');
      }

      // everything below needs a login (videos too, so only friends can watch them)
      if (!(p.startsWith('/api/') || p.startsWith('/media/'))) {
        const res = await env.ASSETS.fetch(req);
        if (p !== '/' && p !== '/index.html') return res;
        // link previews (WhatsApp, Messenger, iMessage...) need absolute URLs, and an invite link should name who invited you
        const origin = url.origin, token = url.searchParams.get('invite');
        let inviter = null, crewName = null;
        if (token) { try { const r = await first(db, 'SELECT u.name, c.name AS crew FROM invites i JOIN users u ON u.id=i.inviter_id LEFT JOIN crews c ON c.id=i.crew_id WHERE i.token=? AND i.used_by IS NULL AND i.expires > ?', token, Date.now()); inviter = r?.name || null; crewName = r?.crew || null; } catch { inviter = null; } }
        const title = inviter ? (crewName ? `${inviter} invited you to ${crewName} on One More` : `${inviter} invited you to One More`) : 'One More: one more push-up than yesterday';
        const desc = inviter ? `${inviter} is doing one more push-up every day and wants you in. Film your set, the app counts the reps, friends check your videos. Free, nothing to install.` : null;
        let rw = new HTMLRewriter()
          .on('meta[property="og:image"]', { element: (e) => e.setAttribute('content', origin + '/og.png') })
          .on('meta[property="og:title"]', { element: (e) => e.setAttribute('content', title) })
          .on('meta[name="twitter:card"]', { element: (e) => e.after(`<meta property="og:url" content="${origin}/">`, { html: true }) });
        if (desc) rw = rw.on('meta[property="og:description"]', { element: (e) => e.setAttribute('content', desc) }).on('title', { element: (e) => e.setInnerContent(title) });
        return rw.transform(res);
      }
      const user = await authUser(req, db);
      if (!user) return fail(401, 'Please log in.');

      // Phone and desktop notifications ("video to review"): the browser gives us an address to call, we keep it for this person.
      if (m === 'GET' && p === '/api/push/key') return json({ key: env.VAPID_PUBLIC && env.VAPID_PRIVATE ? env.VAPID_PUBLIC : null });
      if (m === 'POST' && p === '/api/push/subscribe') {
        const b = await bodyJson(req);
        const endpoint = String(b.endpoint || ''), p256dh = String(b.keys?.p256dh || ''), authKey = String(b.keys?.auth || '');
        if (!okEndpoint(endpoint) || endpoint.length > 600 || !p256dh || p256dh.length > 120 || !authKey || authKey.length > 40) return fail(400, 'This browser sent a notification address the app cannot use.');
        const mine = await all(db, 'SELECT id FROM push_subs WHERE user_id=? AND endpoint<>? ORDER BY id', user.id, endpoint);
        for (const old of mine.slice(0, Math.max(0, mine.length - 4))) await run(db, 'DELETE FROM push_subs WHERE id=?', old.id); // at most 5 devices a person
        await run(db, 'INSERT INTO push_subs(user_id,endpoint,p256dh,auth,created) VALUES(?,?,?,?,?) ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id, p256dh=excluded.p256dh, auth=excluded.auth', user.id, endpoint, p256dh, authKey, Date.now());
        return json({ ok: true });
      }
      if (m === 'POST' && p === '/api/push/unsubscribe') {
        const b = await bodyJson(req);
        await run(db, 'DELETE FROM push_subs WHERE user_id=? AND endpoint=?', user.id, String(b.endpoint || ''));
        return json({ ok: true });
      }

      // When the app counts 0 on a video, it sends the skeleton points (no pictures) so the counter can be fixed on the real numbers. Kept 3 days.
      if (m === 'POST' && p === '/api/diag/frames') {
        const text = await req.text();
        if (text.length > 4_000_000) return fail(400, 'too big');
        await env.VIDEOS.put('dbg:' + user.id + ':' + Date.now(), text, { expirationTtl: 3 * 86400 });
        return json({ ok: true, bytes: text.length });
      }

      // Steps and failures of an upload, sent by the app itself, so a page that died on someone's phone still leaves a trail.
      if (m === 'POST' && p === '/api/diag') {
        const b = await bodyJson(req);
        await run(db, 'INSERT INTO diag(created,user_id,sid,stage,ok,info) VALUES(?,?,?,?,?,?)', Date.now(), user.id, String(b.sid || '').slice(0, 24), String(b.stage || '').slice(0, 60), b.ok === false ? 0 : 1, String(b.info || '').slice(0, 900));
        await run(db, 'DELETE FROM diag WHERE id <= (SELECT MAX(id) FROM diag) - 600');
        return json({ ok: true });
      }

      if (m === 'POST' && p === '/api/invites') {
        const crewId = Number((await bodyJson(req)).crew_id) || null;
        let crew = null;
        if (crewId) {
          crew = await first(db, 'SELECT c.id, c.name FROM crews c JOIN crew_members m ON m.crew_id=c.id WHERE c.id=? AND m.user_id=?', crewId, user.id);
          if (!crew) return fail(404, 'You are not in that group.');
          if ((await crewSize(db, crewId)) >= MAX_CREW_SIZE) return fail(400, 'This group is full.');
        }
        const token = randomHex(16);
        await run(db, 'INSERT INTO invites(token,inviter_id,created,expires,crew_id) VALUES(?,?,?,?,?)', token, user.id, Date.now(), Date.now() + INVITE_DAYS * 864e5, crew ? crew.id : null);
        return json({ token, days: INVITE_DAYS, crew: crew ? crew.name : null });
      }

      // groups: make one, leave one
      if (m === 'POST' && p === '/api/crews') {
        const name = String((await bodyJson(req)).name || '').trim();
        if (!/^[\w .'-]{2,24}$/.test(name)) return fail(400, 'Group name: 2-24 letters, numbers or spaces.');
        if ((await first(db, 'SELECT COUNT(*) c FROM crew_members WHERE user_id=?', user.id)).c >= MAX_CREWS) return fail(400, `You can be in ${MAX_CREWS} groups at most.`);
        const r = await run(db, 'INSERT INTO crews(name,owner_id,created) VALUES(?,?,?)', name, user.id, Date.now());
        await run(db, 'INSERT INTO crew_members(crew_id,user_id) VALUES(?,?)', r.meta.last_row_id, user.id);
        await grantAchievements(db, env, user.id, (await streakFor(db, user.id, new Date().toISOString().slice(0, 10))).best);
        return json({ ok: true, id: r.meta.last_row_id, name });
      }
      // the owner of a group adds one of their friends, or hands the group to another member
      const own = /^\/api\/crews\/(\d+)\/(add|transfer)$/.exec(p);
      if (m === 'POST' && own) {
        const id = Number(own[1]);
        const crew = await first(db, 'SELECT id, owner_id FROM crews WHERE id=?', id);
        if (!crew || !(await first(db, 'SELECT 1 FROM crew_members WHERE crew_id=? AND user_id=?', id, user.id))) return fail(404, 'You are not in that group.');
        if (crew.owner_id !== user.id) return fail(403, 'Only the owner of the group can do that.');
        const target = await first(db, 'SELECT id, name FROM users WHERE name=?', String((await bodyJson(req)).name || '').trim());
        if (!target || target.id === user.id) return fail(404, 'Pick someone else.');
        if (own[2] === 'add') {
          if (!(await friendIds(db, user.id)).includes(target.id)) return fail(400, 'You can only add your own friends.');
          const err = await joinCrew(db, id, target.id);
          if (err) return fail(400, err);
          return json({ ok: true });
        }
        if (!(await first(db, 'SELECT 1 FROM crew_members WHERE crew_id=? AND user_id=?', id, target.id))) return fail(400, 'They are not in this group yet. Add them first.');
        await run(db, 'UPDATE crews SET owner_id=? WHERE id=?', target.id, id);
        return json({ ok: true, owner: target.name });
      }
      const leave = /^\/api\/crews\/(\d+)\/leave$/.exec(p);
      if (m === 'POST' && leave) {
        const id = Number(leave[1]);
        const gone = await run(db, 'DELETE FROM crew_members WHERE crew_id=? AND user_id=?', id, user.id);
        if (!gone.meta.changes) return fail(404, 'You are not in that group.');
        if (!(await crewSize(db, id))) await run(db, 'DELETE FROM crews WHERE id=?', id); // the last one out closes it; friendships stay
        else await run(db, 'UPDATE crews SET owner_id=(SELECT user_id FROM crew_members WHERE crew_id=? ORDER BY rowid LIMIT 1) WHERE id=? AND owner_id=?', id, id, user.id); // the owner left: the next member takes over
        return json({ ok: true });
      }

      if (m === 'POST' && p === '/api/invite/accept') {
        const { token } = await bodyJson(req);
        const inv = await validInvite(db, token);
        if (!inv) return fail(400, 'This invite link is expired or was already used.');
        if (inv.inviter_id === user.id) return fail(400, 'That is your own invite link. Send it to a friend.');
        const full = await joinCrew(db, inv.crew_id, user.id);
        if (full) return fail(400, full);
        await makeFriends(db, user.id, inv.inviter_id);
        await run(db, 'UPDATE invites SET used_by=? WHERE token=?', user.id, inv.token);
        return json({ ok: true, friend: inv.inviter, crew: inv.crew || null });
      }

      if (m === 'GET' && p === '/api/me') return json({ name: user.name });
      // change your name, once every 24 hours
      if (m === 'POST' && p === '/api/rename') {
        const name = String((await req.json().catch(() => ({}))).name || '').trim();
        if (!/^[\w .-]{2,20}$/.test(name)) return fail(400, 'Name: 2-20 letters, numbers or spaces.');
        const row = await first(db, 'SELECT renamed FROM users WHERE id=?', user.id);
        const left = row.renamed + 864e5 - Date.now();
        if (left > 0) return fail(429, `You can change your name once a day. Try again in ${Math.ceil(left / 36e5)} hours.`);
        if (name.toLowerCase() === user.name.toLowerCase() && name !== user.name) { /* just a change of capitals */ }
        else if (await first(db, 'SELECT 1 FROM users WHERE name=? AND id<>?', name, user.id)) return fail(409, 'That name is taken.');
        if (name === user.name) return fail(400, 'That is already your name.');
        await run(db, 'UPDATE users SET name=?, renamed=? WHERE id=?', name, Date.now(), user.id);
        return json({ ok: true, name });
      }

      // a friend's profile: their numbers, achievements and videos (friends and yourself only)
      const prof = /^\/api\/profile\/([^/]+)$/.exec(p);
      if (m === 'GET' && prof) {
        const today = url.searchParams.get('today');
        if (!DAY_RE.test(today || '')) return fail(400, 'bad day');
        const name = decodeURIComponent(prof[1]);
        const row = (await crewStatus(db, user.id, today)).find((c) => c.name === name);
        if (!row) return fail(404, 'not found');
        const target = await first(db, 'SELECT id, created FROM users WHERE name=?', name);
        const claimedIds = new Set((await all(db, 'SELECT d FROM claimed WHERE user_id=?', target.id)).map((r) => r.d));
        const feed = await buildFeed(db, user.id, [target.id], 12);
        const groups = (await all(db, 'SELECT c.name FROM crews c JOIN crew_members m ON m.crew_id=c.id WHERE m.user_id=? AND c.id IN (SELECT crew_id FROM crew_members WHERE user_id=?)', target.id, user.id)).map((r) => r.name);
        return json({ ...row, joined: target.created, groups, achievements: ACHIEVEMENTS.filter((a) => claimedIds.has(a.id)).map((a) => ({ id: a.id, name: a.name, icon: a.icon })), achTotal: ACHIEVEMENTS.length, feed });
      }

      if (m === 'GET' && p === '/api/state') {
        const today = url.searchParams.get('today');
        if (!DAY_RE.test(today || '')) return fail(400, 'bad day');
        const ids = [user.id, ...(await friendIds(db, user.id))];
        await sweepReviews(db, env);
        await run(db, "UPDATE dares SET status='expired' WHERE status='open' AND day < ?", today);
        const st = await streakFor(db, user.id, today);
        const unlocked = await grantAchievements(db, env, user.id, st.best);
        const claimed = (await all(db, 'SELECT d FROM claimed WHERE user_id=?', user.id)).map((r) => r.d);
        const feed = await buildFeed(db, user.id, ids, 60);
        const dareRow = (d) => ({ id: d.id, kind: d.kind, extra: d.extra, text: d.kind === 'extra' ? `${d.extra} more push-ups` : CHALLENGES.find((c) => c.id === d.challenge)?.text, cost: d.cost, status: d.status, reward: dareReward(d.cost), other: d.other });
        const incoming = (await all(db, 'SELECT d.*, u.name AS other FROM dares d JOIN users u ON u.id=d.from_id WHERE d.to_id=? AND d.day=? AND d.from_id!=d.to_id ORDER BY d.id', user.id, today)).map(dareRow);
        const sent = (await all(db, 'SELECT d.*, u.name AS other FROM dares d JOIN users u ON u.id=d.to_id WHERE d.from_id=? AND d.day=? AND d.from_id!=d.to_id ORDER BY d.id', user.id, today)).map(dareRow);
        const crews = await Promise.all((await myCrews(db, user.id)).map(async (c) => ({ id: c.id, name: c.name, owner: c.owner, mine: c.owner_id === user.id, members: (await all(db, 'SELECT u.name FROM crew_members m JOIN users u ON u.id=m.user_id WHERE m.crew_id=? ORDER BY u.name', c.id)).map((r) => r.name) })));
        const doneToday = (await all(db, 'SELECT quest, COUNT(*) n FROM quest_done WHERE user_id=? AND day=? GROUP BY quest', user.id, today));
        const paidToday = doneToday.reduce((t, r) => t + r.n, 0);
        const quests = { today: questsFor(today).map((q) => ({ ...q, done: doneToday.find((r) => r.quest === q.id)?.n || 0 })), paidToday, cap: QUEST_CAP_PER_DAY, needsFriend: !(await friendIds(db, user.id)).length };
        const progress = await achProgress(db, user.id, st.best);
        return json({ me: user.name, crews, crowns: await crownsFor(db, user.id, today, env), crownDares: { extras: CROWN_EXTRAS }, quests, titles: await titlesState(db, user.id, today), progress, achUnits: ACH_UNIT, dares: { incoming, sent }, shop: { dayOff: { price: dayOffPrice(await restsLast7(db, user.id, today)) }, extras: EXTRA_DARES, challenges: CHALLENGES, maxExtra: MAX_EXTRA_PER_DAY }, wallet: await walletOf(db, user.id, env), crew: await crewStatus(db, user.id, today), feed, achievements: ACHIEVEMENTS, claimed, unlocked, reviewReasons: REVIEW_REASONS, maxMB: Math.floor(MAX_BYTES / 1048576), partMB: PART_BYTES / 1048576, maxUploadMB: MAX_UPLOAD / 1048576, storage: { usedPct: Math.round(((await usedBytes(db)) / limitBytes(env)) * 100) } });
      }

      // one part of a big video; the parts are joined when the video is posted (POST /api/videos?upload=...)
      if (m === 'POST' && p === '/api/videos/part') {
        const upload = url.searchParams.get('upload') || '';
        const n = Number(url.searchParams.get('n'));
        const len = Number(req.headers.get('content-length') || 0);
        if (!/^[0-9a-f]{16,40}$/.test(upload) || !Number.isInteger(n) || n < 0 || n >= MAX_PARTS) return fail(400, 'Bad upload.');
        if (!len || len > PART_BYTES || !req.body) return fail(413, 'Bad part size.');
        const bytes = await req.arrayBuffer();
        if (bytes.byteLength !== len) return fail(400, 'Upload incomplete.');
        await env.VIDEOS.put(`up:${user.id}:${upload}:${n}`, bytes, { expirationTtl: 3 * 3600 });
        return json({ ok: true });
      }

      if (m === 'POST' && p === '/api/videos') {
        const day = url.searchParams.get('day');
        const count = Number(url.searchParams.get('count'));
        const duration = Number(url.searchParams.get('duration')) || null;
        const method = (url.searchParams.get('method') || '').slice(0, 20);
        const confidence = (url.searchParams.get('confidence') || '').slice(0, 10);
        const upload = url.searchParams.get('upload') || '';
        const parts = Number(url.searchParams.get('parts'));
        const multi = !!upload;
        const mime = String((multi && url.searchParams.get('type')) || req.headers.get('content-type') || '').split(';')[0];
        const len = multi ? Number(url.searchParams.get('size')) : Number(req.headers.get('content-length') || 0);
        if (multi && (!/^[0-9a-f]{16,40}$/.test(upload) || !Number.isInteger(parts) || parts < 1 || parts > MAX_PARTS)) return fail(400, 'Bad upload.');
        if (!DAY_RE.test(day || '') || Math.abs(dayToNum(day) - dayToNum(new Date().toISOString().slice(0, 10))) > 1) return fail(400, 'Bad date.');
        if (!Number.isInteger(count) || count < 0 || count > 500) return fail(400, 'Bad count.');
        if (!/^video\/[\w.+-]+$/.test(mime)) return fail(400, 'Send a video file.');
        if (multi ? !(len > 0 && len <= MAX_UPLOAD) : !len || len > MAX_BYTES || !req.body) return fail(413, `Video must be under ${(multi ? MAX_UPLOAD : MAX_BYTES) / 1048576} MB.`);
        const questId = (url.searchParams.get('quest') || '').slice(0, 40);
        let quest = null;
        if (questId) {
          quest = questsFor(day).find((q) => q.id === questId);
          if (!quest) return fail(400, 'That quest is not on today\'s list.');
          if (count < quest.reps) return fail(400, `This quest needs at least ${quest.reps} push-ups in the video.`);
          if (confidence !== 'high') return fail(400, 'The app was not completely sure about this count, so it cannot count for a quest. Film it again from the side, whole body in view.');
          if (env.REQUIRE_REVIEW !== '0' && !(await friendIds(db, user.id)).length) return fail(400, 'A friend has to check a quest video. Invite a friend first.');
        }
        await enforceStorage(env);
        if (!canStore(await usedBytes(db), len, limitBytes(env))) return fail(507, 'Storage is full right now. Older videos are scheduled for deletion; try again after they are removed, or ask the owner to raise the limit.');
        const ext = { 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov', 'video/x-m4v': '.m4v', 'video/3gpp': '.3gp', 'video/3gpp2': '.3g2', 'video/x-matroska': '.mkv', 'video/x-msvideo': '.avi', 'video/mpeg': '.mpg', 'video/mp2t': '.ts' }[mime] || '.bin';
        const key = randomHex(12) + (multi ? `~${parts}` : '') + ext;
        let bytes = null;
        const partKeys = multi ? [...Array(parts).keys()].map((i) => `up:${user.id}:${upload}:${i}`) : [];
        if (multi) {
          // the sizes must add up; each part is checked when it is moved into place
          let total = 0;
          for (let i = 0; i < parts; i++) total += i < parts - 1 ? PART_BYTES : len - PART_BYTES * (parts - 1);
          if (len <= PART_BYTES * (parts - 1) || total !== len) return fail(400, 'Bad upload.');
        } else {
          bytes = await req.arrayBuffer();
          if (bytes.byteLength !== len) return fail(400, 'Upload incomplete.');
        }
        // with friends, a friend has to look at the video before it counts. Alone, nobody can, so it counts at once. (Set the variable REQUIRE_REVIEW to 0 to switch review off.)
        // the app counts it and it counts at once. Friends get a window to watch it and report it (with a reason the AI checks).
        // Alone, nobody can report it, so it is not stored at all (the person keeps it on their own device).
        const status = 'approved';
        const hasFriends = (await friendIds(db, user.id)).length > 0;
        const stored = hasFriends || !dropAfterReview(env);
        if (multi) {
          // move the parts into place (KV has no rename), checking each size on the way
          for (let i = 0; i < parts; i++) {
            const buf = await env.VIDEOS.get(partKeys[i], 'arrayBuffer');
            const want = i < parts - 1 ? PART_BYTES : len - PART_BYTES * (parts - 1);
            if (!buf || buf.byteLength !== want) {
              for (let j = 0; j < i; j++) await env.VIDEOS.delete(`${key}#${j}`);
              return fail(400, 'Part of the upload is missing. Please post it again.');
            }
            if (stored) await env.VIDEOS.put(`${key}#${i}`, buf);
          }
          for (const k of partKeys) await env.VIDEOS.delete(k);
        } else if (stored) await env.VIDEOS.put(key, bytes);
        const r = await run(db, 'INSERT INTO videos(user_id,day,count,method,confidence,duration,file,mime,created,size,review_status,deleted,quest) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
          user.id, day, count, method, confidence, duration, stored ? key : '', mime, Date.now(), stored ? len : 0, status, stored ? 0 : 1, quest ? quest.id : null);
        if (hasFriends && count > 0) await run(db, "UPDATE videos SET review_reason='ai' WHERE id=?", r.meta.last_row_id);
        await enforceStorage(env);
        await run(db, "UPDATE dares SET video_id=? WHERE to_id=? AND day=? AND kind='challenge' AND status='open' AND video_id IS NULL", r.meta.last_row_id, user.id, day);
        // gems for quests and video dares are paid when the report window closes; alone, there is no window
        if (!(hasFriends && count > 0)) await completeVideoDares(db, env, r.meta.last_row_id);
        const { streak, keyEarned, bonusKeys, unlocked } = await settle(db, env, user.id, day);
        // tell every friend (and so everyone in the groups) that there is a video to look at
        if (hasFriends && count > 0 && stored) ctx.waitUntil((async () => notifyUsers(db, env, await friendIds(db, user.id), { title: 'Video to review', body: `${user.name} posted ${count} push-up${count === 1 ? '' : 's'}. Take a look and accept it.`, tag: 'review-' + r.meta.last_row_id, url: '/' }))().catch(() => {}));
        return json({ ok: true, id: r.meta.last_row_id, status, streak, keyEarned, bonusKeys, unlocked });
      }

      // a friend reviews a video: approve, or reject with a reason
      const rev = /^\/api\/videos\/(\d+)\/review$/.exec(p);
      if (m === 'POST' && rev) {
        const v = await first(db, 'SELECT id, user_id, day, confidence, review_status FROM videos WHERE id=?', Number(rev[1]));
        if (!v || !(await friendIds(db, user.id)).includes(v.user_id)) return fail(404, 'not found');
        if (v.review_status !== 'pending') return fail(400, 'This video was already reviewed.');
        const b = await req.json().catch(() => ({}));
        if (b.verdict === 'approve') {
          if (v.confidence !== 'high' && !b.watched) return fail(400, 'The app was not sure about this one. Watch the video first, then decide.');
          await run(db, "UPDATE videos SET review_status='approved', reviewer_id=?, reviewed_at=? WHERE id=? AND review_status='pending'", user.id, Date.now(), v.id);
          await completeVideoDares(db, env, v.id);
          const owner = await settle(db, env, v.user_id, v.day);
          await dropFile(db, env, v.id);
          return json({ ok: true, status: 'approved', owner });
        }
        if (b.verdict === 'reject') {
          if (!b.watched) return fail(400, 'Watch the video before you reject it.');
          if (!REVIEW_REASONS[b.reason] || b.reason === 'expired') return fail(400, 'Pick a reason.');
          const note = String(b.note || '').slice(0, 140);
          await run(db, "UPDATE videos SET review_status='rejected', reviewer_id=?, review_reason=?, review_note=?, reviewed_at=? WHERE id=? AND review_status='pending'", user.id, b.reason, note, Date.now(), v.id);
          await run(db, "UPDATE dares SET video_id=NULL WHERE video_id=? AND status='open'", v.id); // the dare stays open: try again
          await dropFile(db, env, v.id);
          return json({ ok: true, status: 'rejected' });
        }
        return fail(400, 'Choose approve or reject.');
      }

      // a friend reports a video that already counts: they must have watched it and say why. The AI checks the reason.
      const rep = /^\/api\/videos\/(\d+)\/report$/.exec(p);
      if (m === 'POST' && rep) {
        const v = await first(db, 'SELECT id, user_id, day, count, duration, confidence, review_status, review_reason, deleted FROM videos WHERE id=?', Number(rep[1]));
        if (!v || !(await friendIds(db, user.id)).includes(v.user_id)) return fail(404, 'not found');
        if (v.review_status !== 'approved' || v.review_reason !== 'ai' || v.deleted) return fail(400, 'The time to report this video is over.');
        const b = await req.json().catch(() => ({}));
        if (!b.watched) return fail(400, 'Watch the video before you report it.');
        if (!REVIEW_REASONS[b.reason] || b.reason === 'expired') return fail(400, 'Pick a reason.');
        const note = String(b.note || '').trim().slice(0, 280);
        if (!note) return fail(400, 'Tell your friend why. A reason is required.');
        if ((await first(db, 'SELECT COUNT(*) c FROM reports WHERE video_id=? AND user_id=?', v.id, user.id)).c) return fail(400, 'You already reported this video.');
        const refused = (await first(db, 'SELECT COUNT(*) c FROM reports WHERE user_id=? AND upheld=0 AND created>?', user.id, Date.now() - 864e5)).c;
        if (refused >= 3) return fail(429, 'Three of your reports were turned down today. Try again tomorrow.');
        const verdict = judgeReport({ reason: b.reason, note, count: v.count, duration: v.duration, confidence: v.confidence });
        await run(db, 'INSERT INTO reports(video_id,user_id,reason,note,upheld,why,created) VALUES(?,?,?,?,?,?,?)', v.id, user.id, b.reason, note, verdict.valid ? 1 : 0, verdict.why, Date.now());
        if (!verdict.valid) return json({ ok: true, upheld: false, why: verdict.why });
        await run(db, "UPDATE videos SET review_status='rejected', reviewer_id=?, review_reason=?, review_note=?, reviewed_at=? WHERE id=? AND review_status='approved'", user.id, b.reason, note, Date.now(), v.id);
        await run(db, "UPDATE dares SET video_id=NULL WHERE video_id=? AND status='open'", v.id); // the dare stays open: try again
        await dropFile(db, env, v.id);
        await settle(db, env, v.user_id, v.day);
        return json({ ok: true, upheld: true, why: verdict.why });
      }

      // a friend watched the video and counted fewer push-ups than the app did: they set the right number, the video keeps counting with it.
      // Only down, and not by more than half (for more than that, report the video). One say per friend and video.
      const rec = /^\/api\/videos\/(\d+)\/recount$/.exec(p);
      if (m === 'POST' && rec) {
        const v = await first(db, 'SELECT id, user_id, day, count, review_status, review_reason, deleted, recount_from FROM videos WHERE id=?', Number(rec[1]));
        if (!v || !(await friendIds(db, user.id)).includes(v.user_id)) return fail(404, 'not found');
        if (v.review_status !== 'approved' || v.review_reason !== 'ai' || v.deleted) return fail(400, 'The time to change this count is over.');
        const b = await req.json().catch(() => ({}));
        if (!b.watched) return fail(400, 'Watch the video before you change its count.');
        const n = Number(b.count);
        if (!Number.isInteger(n) || n >= v.count) return fail(400, `Pick a number below ${v.count}. You can only lower it.`);
        if (n < Math.max(1, Math.ceil(v.count / 2))) return fail(400, 'That is far below the app count. If the video is not real, report it with a reason instead.');
        if (v.recount_from != null) return fail(400, 'A friend already corrected this count.');
        if ((await first(db, 'SELECT COUNT(*) c FROM reports WHERE video_id=? AND user_id=?', v.id, user.id)).c) return fail(400, 'You already reviewed this video.');
        await run(db, 'INSERT INTO reports(video_id,user_id,reason,note,upheld,why,created) VALUES(?,?,?,?,?,?,?)', v.id, user.id, 'count', String(n), 1, `You set the count to ${n}.`, Date.now());
        await run(db, "UPDATE videos SET recount_from=count, recount_by=?, count=? WHERE id=? AND review_status='approved' AND recount_from IS NULL", user.id, n, v.id);
        return json({ ok: true, count: n, ...(await settle(db, env, v.user_id, v.day)) });
      }

      // gem shop: buy a day off. Same effect as a rest pass for today, but it costs a lot of gems.
      if (m === 'POST' && p === '/api/dayoff') {
        const day = (await req.json().catch(() => ({}))).day;
        if (!DAY_RE.test(day || '') || Math.abs(dayToNum(day) - dayToNum(new Date().toISOString().slice(0, 10))) > 1) return fail(400, 'Bad date.');
        const st = await streakFor(db, user.id, day);
        if (st.restedToday) return fail(400, 'Today is already a rest day.');
        if (st.doneToday) return fail(400, 'You already finished today, no day off needed.');
        if (st.streak < 1) return fail(400, 'There is no streak to protect yet.');
        const price = dayOffPrice(await restsLast7(db, user.id, day));
        await walletOf(db, user.id, env);
        const paid = await run(db, 'UPDATE wallet SET gems=gems-? WHERE user_id=? AND gems>=?', price, user.id, price);
        if (!paid.meta.changes) return fail(400, `A day off costs ${price} gems right now.`);
        await run(db, 'INSERT INTO rests(user_id, day) VALUES(?,?)', user.id, day);
        return json({ ok: true, price, wallet: await walletOf(db, user.id, env), streak: await streakFor(db, user.id, day) });
      }

      // gem shop: dare a friend with extra push-ups, or with something to do on video
      if (m === 'POST' && p === '/api/dares') {
        const b = await req.json().catch(() => ({}));
        if (!DAY_RE.test(b.day || '') || Math.abs(dayToNum(b.day) - dayToNum(new Date().toISOString().slice(0, 10))) > 1) return fail(400, 'Bad date.');
        const to = await first(db, 'SELECT id, name FROM users WHERE name=?', String(b.to || ''));
        if (!to || to.id === user.id || !(await friendIds(db, user.id)).includes(to.id)) return fail(404, 'You can only dare your friends.');
        let kind, extra = 0, challenge = null, cost;
        if (b.kind === 'extra') {
          const o = EXTRA_DARES.find((e) => e.n === Number(b.n));
          if (!o) return fail(400, 'Pick one of the dare sizes.');
          kind = 'extra'; extra = o.n; cost = o.cost;
        } else if (b.kind === 'challenge') {
          const c = CHALLENGES.find((x) => x.id === b.id);
          if (!c) return fail(400, 'Pick a dare.');
          kind = 'challenge'; challenge = c.id; cost = c.cost;
        } else return fail(400, 'Pick a dare.');
        const st = await streakFor(db, to.id, b.day);
        if (st.doneToday) return fail(400, `${to.name} already finished today.`);
        if (st.restedToday) return fail(400, `${to.name} is resting today.`);
        if (kind === 'extra') {
          const sofar = (await first(db, "SELECT COALESCE(SUM(extra),0) e FROM dares WHERE to_id=? AND day=? AND kind='extra'", to.id, b.day)).e;
          if (sofar + extra > MAX_EXTRA_PER_DAY) return fail(400, `${to.name} already carries ${sofar} extra push-ups today. The limit is ${MAX_EXTRA_PER_DAY} a day.`);
        } else if ((await first(db, "SELECT COUNT(*) c FROM dares WHERE to_id=? AND day=? AND kind='challenge' AND challenge=? AND status='open'", to.id, b.day, challenge)).c) return fail(400, `${to.name} already has that dare today.`);
        await walletOf(db, user.id, env);
        const paid = await run(db, 'UPDATE wallet SET gems=gems-? WHERE user_id=? AND gems>=?', cost, user.id, cost);
        if (!paid.meta.changes) return fail(400, `You need ${cost} gems for that dare.`);
        await run(db, 'INSERT INTO dares(from_id,to_id,day,kind,extra,challenge,cost,created) VALUES(?,?,?,?,?,?,?,?)', user.id, to.id, b.day, kind, extra, challenge, cost, Date.now());
        return json({ ok: true, wallet: await walletOf(db, user.id, env), to: to.name });
      }

      // open a chest: costs CHEST_COST keys, the server rolls the roulette (the browser only animates it)
      if (m === 'POST' && p === '/api/spin') {
        await walletOf(db, user.id, env);
        const paid = await run(db, 'UPDATE wallet SET keys=keys-? WHERE user_id=? AND keys>=?', chestCost(env), user.id, chestCost(env));
        if (!paid.meta.changes) return fail(400, `You need ${chestCost(env)} keys to open a chest. One key comes with every finished day.`);
        let prize = rollPrize(randomUnit());
        if (prize.kind === 'pass' && (await walletOf(db, user.id, env)).passes >= MAX_PASSES) prize = { id: 'gems-m', kind: 'gems', n: PASS_EXCESS_GEMS, label: `${PASS_EXCESS_GEMS} gems`, converted: true, note: 'Your rest pass slots were full, so it paid gems.' };
        if (prize.kind === 'title') {
          const owned = new Set((await all(db, 'SELECT title FROM titles WHERE user_id=?', user.id)).map((r) => r.title));
          const free = TITLES.filter((t) => !owned.has(t));
          if (free.length) { const t = free[Math.floor(randomUnit() * free.length)]; await run(db, 'INSERT OR IGNORE INTO titles(user_id, title) VALUES(?,?)', user.id, t); prize = { ...prize, title: t, info: TITLE_INFO[t].text }; }
          else prize = { id: 'gems-m', kind: 'gems', n: TITLE_DUPLICATE_GEMS, label: `${TITLE_DUPLICATE_GEMS} gems`, converted: true, note: 'You own every title, so it paid gems.' };
        }
        if (prize.kind === 'gems') await run(db, 'UPDATE wallet SET gems=gems+? WHERE user_id=?', prize.n, user.id);
        else if (prize.kind === 'keys') await run(db, 'UPDATE wallet SET keys=keys+? WHERE user_id=?', prize.n, user.id);
        else if (prize.kind === 'pass') await run(db, 'UPDATE wallet SET passes=passes+1 WHERE user_id=?', user.id);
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
        if (!used.meta.changes) return fail(400, 'You have no rest pass. Win one from a chest, or buy a day off in the shop.');
        await run(db, 'INSERT INTO rests(user_id, day) VALUES(?,?)', user.id, day);
        return json({ ok: true, wallet: await walletOf(db, user.id, env), streak: await streakFor(db, user.id, day) });
      }

      // wear one of the titles you own
      if (m === 'POST' && p === '/api/title') {
        const t = String((await req.json().catch(() => ({}))).title || '');
        if (!(await first(db, 'SELECT 1 x FROM titles WHERE user_id=? AND title=?', user.id, t))) return fail(400, 'You do not own that title.');
        await run(db, 'UPDATE users SET title_on=? WHERE id=?', t, user.id);
        return json({ ok: true, title: t });
      }

      // the winner of last week in a group dares one member of it, for free, once during this week
      if (m === 'POST' && p === '/api/crown') {
        const b = await req.json().catch(() => ({}));
        const today = new Date().toISOString().slice(0, 10);
        if (!DAY_RE.test(b.day || '') || Math.abs(dayToNum(b.day) - dayToNum(today)) > 1) return fail(400, 'Bad date.');
        const wk = weekStart(dayToNum(today));
        const crew = (await myCrews(db, user.id)).find((c) => c.id === Number(b.crew));
        if (!crew) return fail(404, 'Pick one of your groups.');
        const win = await weekWinner(db, crew.id, wk - 7);
        if (!win || win.id !== user.id) return fail(403, 'Only last week\'s winner of this group can use the crown.');
        if (await first(db, 'SELECT 1 x FROM crown_used WHERE crew_id=? AND week=?', crew.id, wk)) return fail(400, 'You already used the crown this week.');
        const to = await first(db, 'SELECT u.id, u.name FROM users u JOIN crew_members m ON m.user_id=u.id WHERE m.crew_id=? AND u.name=?', crew.id, String(b.to || ''));
        if (!to || to.id === user.id) return fail(404, 'Pick another member of this group.');
        const ts = await streakFor(db, to.id, b.day);
        if (ts.doneToday) return fail(400, `${to.name} already finished that day.`);
        if (ts.restedToday) return fail(400, `${to.name} is resting that day.`);
        let kind, extra = 0, challenge = null, said;
        if (b.kind === 'extra') {
          if (!CROWN_EXTRAS.includes(Number(b.n))) return fail(400, 'Pick a dare size.');
          const sofar = (await first(db, "SELECT COALESCE(SUM(extra),0) e FROM dares WHERE to_id=? AND day=? AND kind='extra' AND extra>0", to.id, b.day)).e;
          if (sofar + Number(b.n) > MAX_EXTRA_PER_DAY) return fail(400, `${to.name} already carries ${sofar} extra push-ups.`);
          kind = 'extra'; extra = Number(b.n); said = `${to.name} has ${extra} more push-ups.`;
        } else if (b.kind === 'challenge') {
          const c = CHALLENGES.find((x) => x.id === b.id);
          if (!c) return fail(400, 'Pick a dare.');
          if ((await first(db, "SELECT COUNT(*) c FROM dares WHERE to_id=? AND day=? AND kind='challenge' AND challenge=? AND status='open'", to.id, b.day, c.id)).c) return fail(400, `${to.name} already has that dare.`);
          kind = 'challenge'; challenge = c.id; said = `${to.name} has to do: ${c.text}.`;
        } else return fail(400, 'Pick a dare.');
        if (!(await run(db, 'INSERT OR IGNORE INTO crown_used(crew_id,week,user_id,to_id,created) VALUES(?,?,?,?,?)', crew.id, wk, user.id, to.id, Date.now())).meta.changes) return fail(400, 'You already used the crown this week.');
        await run(db, 'INSERT INTO dares(from_id,to_id,day,kind,extra,challenge,cost,created) VALUES(?,?,?,?,?,?,0,?)', user.id, to.id, b.day, kind, extra, challenge, Date.now());
        return json({ ok: true, said });
      }

      // use the power of the title you wear: once a day
      if (m === 'POST' && p === '/api/power') {
        const b = await req.json().catch(() => ({}));
        if (!DAY_RE.test(b.day || '') || Math.abs(dayToNum(b.day) - dayToNum(new Date().toISOString().slice(0, 10))) > 1) return fail(400, 'Bad date.');
        const title = await activeTitle(db, user.id), info = title && TITLE_INFO[title];
        if (!info) return fail(400, 'Wear a title first. You win them from chests.');
        if (await first(db, 'SELECT 1 x FROM powers WHERE user_id=? AND day=?', user.id, b.day)) return fail(400, 'You already used a title power today.');
        const st = await streakFor(db, user.id, b.day);
        const open = st.doneToday ? 'You already finished today.' : st.restedToday ? 'Today is a rest day.' : null;
        const addExtra = (to, n) => run(db, "INSERT INTO dares(from_id,to_id,day,kind,extra,challenge,cost,created) VALUES(?,?,?,'extra',?,NULL,0,?)", user.id, to, b.day, n, Date.now());
        let apply, said;
        if (info.kind === 'ease') {
          if (open) return fail(400, open);
          const n = Math.min(Math.max(1, Math.round((st.todayTarget * info.pct) / 100)), st.todayTarget - st.todayCount - 1);
          if (n < 1) return fail(400, 'You are too close to finishing for this to help.');
          apply = () => addExtra(user.id, -n); said = `Today's target is ${st.todayTarget - n} now.`;
        } else if (info.kind === 'hard') {
          if (open) return fail(400, open);
          const n = Math.max(2, Math.ceil((st.todayTarget * info.pct) / 100));
          const sofar = (await first(db, "SELECT COALESCE(SUM(extra),0) e FROM dares WHERE to_id=? AND day=? AND kind='extra' AND extra>0", user.id, b.day)).e;
          if (sofar + n > MAX_EXTRA_PER_DAY) return fail(400, 'Your target is already high enough today.');
          apply = () => addExtra(user.id, n); said = `Today's target is ${st.todayTarget + n} now. Quests pay ${info.mult}x gems today and finishing pays +${info.keys} key${info.keys > 1 ? 's' : ''}.`;
        } else if (info.kind === 'magnet') { apply = async () => {}; said = `Quests you finish today pay ${info.pct}% more gems.`; }
        else if (info.kind === 'key') { apply = () => addReward(db, user.id, { keys: info.n }, env); said = `+${info.n} key${info.n > 1 ? 's' : ''}.`; }
        else if (info.kind === 'gems') { apply = () => addReward(db, user.id, { gems: info.n }, env); said = `+${info.n} gems.`; }
        else if (info.kind === 'dare') {
          const to = await first(db, 'SELECT id, name FROM users WHERE name=?', String(b.to || ''));
          if (!to || to.id === user.id || !(await friendIds(db, user.id)).includes(to.id)) return fail(404, 'Pick a friend to dare.');
          const ts = await streakFor(db, to.id, b.day);
          if (ts.doneToday) return fail(400, `${to.name} already finished today.`);
          if (ts.restedToday) return fail(400, `${to.name} is resting today.`);
          const sofar = (await first(db, "SELECT COALESCE(SUM(extra),0) e FROM dares WHERE to_id=? AND day=? AND kind='extra' AND extra>0", to.id, b.day)).e;
          if (sofar + info.n > MAX_EXTRA_PER_DAY) return fail(400, `${to.name} already carries ${sofar} extra push-ups today.`);
          apply = () => addExtra(to.id, info.n); said = `${to.name} has ${info.n} more push-ups today.`;
        } else return fail(400, 'This title has no power.');
        if (!(await run(db, 'INSERT OR IGNORE INTO powers(user_id,day,title) VALUES(?,?,?)', user.id, b.day, title)).meta.changes) return fail(400, 'You already used a title power today.');
        await apply();
        return json({ ok: true, title, said, wallet: await walletOf(db, user.id, env), streak: await streakFor(db, user.id, b.day), titles: await titlesState(db, user.id, b.day) });
      }

      const del = /^\/api\/videos\/(\d+)$/.exec(p);
      if (m === 'DELETE' && del) {
        const v = await first(db, 'SELECT file, user_id FROM videos WHERE id=?', Number(del[1]));
        if (!v || v.user_id !== user.id) return fail(404, 'not found');
        await run(db, 'DELETE FROM videos WHERE id=?', Number(del[1]));
        await deleteVideoFile(env, v.file);
        return json({ ok: true });
      }

      const media = /^\/media\/(\d+)$/.exec(p);
      if (m === 'GET' && media) {
        const v = await first(db, 'SELECT file, mime, user_id, deleted, size FROM videos WHERE id=?', Number(media[1]));
        if (!v) return fail(404, 'not found');
        if (v.user_id !== user.id && !(await friendIds(db, user.id)).includes(v.user_id)) return fail(404, 'not found');
        if (v.deleted) return fail(410, 'This video was deleted to free up space.');
        const h = new Headers({ 'Content-Type': v.mime, 'Accept-Ranges': 'bytes', 'Cache-Control': 'private, max-age=3600' });
        const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
        if (!partsOf(v.file)) {
          const buf = await env.VIDEOS.get(v.file, 'arrayBuffer');
          if (!buf) return fail(404, 'file missing');
          const size = buf.byteLength;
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
        // a video kept in parts: answer ranges from the parts that hold them, and stream the whole file part by part
        const size = v.size;
        if (range) {
          let start = range[1] === '' ? size - Number(range[2]) : Number(range[1]);
          let end = range[1] !== '' && range[2] !== '' ? Math.min(Number(range[2]), size - 1) : size - 1;
          if (!(start >= 0 && start <= end && end < size)) return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } });
          end = Math.min(end, start + PART_BYTES - 1); // never hold more than one part's worth in memory; players ask for the rest
          const bytes = await readVideoRange(env, v.file, start, end);
          if (!bytes) return fail(404, 'file missing');
          h.set('Content-Range', `bytes ${start}-${end}/${size}`);
          h.set('Content-Length', String(end - start + 1));
          return new Response(bytes, { status: 206, headers: h });
        }
        const n = partsOf(v.file);
        const { readable, writable } = new FixedLengthStream(size);
        ctx.waitUntil((async () => {
          const w = writable.getWriter();
          try { for (let i = 0; i < n; i++) { const buf = await env.VIDEOS.get(`${v.file}#${i}`, 'arrayBuffer'); if (!buf) throw new Error('part missing'); await w.write(new Uint8Array(buf)); } await w.close(); }
          catch (e) { await w.abort(e); }
        })());
        h.set('Content-Length', String(size));
        return new Response(readable, { headers: h });
      }

      return fail(404, 'not found');
    } catch (e) {
      console.error(e);
      return fail(500, 'Server error.');
    }
  },

  // Daily cleanup (cron in wrangler.jsonc): delete videos whose 2-day warning is over, warn the next oldest if still too full.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(ensureSchema(env.DB).then(() => Promise.all([enforceStorage(env), sweepReviews(env.DB, env)])));
  },
};
