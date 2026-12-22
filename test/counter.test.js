// Accuracy test for the rep counter on synthetic push-ups seen from many camera angles.
// A 3D skeleton does N push-ups; we "film" it from different yaw/pitch angles and feed the
// counter noisy landmarks shaped like MediaPipe output (noisy depth, hidden far-side arm,
// dropped frames). Real videos still need testing: use /bench.html in the app.
import { readFileSync } from 'node:fs';
import { countPushups } from '../public/counter.js';

// ---------- tiny seeded RNG ----------
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
function gauss(r) {
  return Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r());
}

// ---------- body model (metres, y up, x = head->feet is -x) ----------
const A = 0.3, B = 0.28; // upper arm, forearm
const TORSO = 0.5, BODY = 1.45; // shoulder-hip, shoulder-ankle
const SH_W = 0.2, HIP_W = 0.12;

function elbowPos(S, W, side) {
  // 2-link IK in the vertical plane of the arm; elbow points toward the feet (-x) and flares out
  const dx = W.x - S.x, dy = W.y - S.y;
  const d = Math.hypot(dx, dy);
  const alpha = Math.acos(Math.max(-1, Math.min(1, (A * A + d * d - B * B) / (2 * A * d))));
  const base = Math.atan2(dy, dx);
  const cands = [base + alpha, base - alpha].map((ang) => ({ x: S.x + A * Math.cos(ang), y: S.y + A * Math.sin(ang) }));
  const E = cands[0].x < cands[1].x ? cands[0] : cands[1];
  return { x: E.x, y: E.y, z: S.z + side * 0.06 };
}

// elbow angle (deg) over time: top plateau, smooth descent, bottom, ascent
function elbowAngleAt(t, o) {
  const tt = t - o.lead;
  if (tt < 0 || tt > o.reps * o.period) return o.top;
  const ph = (tt % o.period) / o.period; // 0..1
  const k = 0.5 - 0.5 * Math.cos(2 * Math.PI * ph); // 0 top -> 1 bottom -> 0 top
  return o.top - (o.top - o.bottom) * Math.min(1, k * 1.15);
}

function pose3D(theta, kneel) {
  // returns named joints in body frame
  const th = (theta * Math.PI) / 180;
  const d = Math.sqrt(A * A + B * B - 2 * A * B * Math.cos(th)); // shoulder-wrist
  const phi = 0.12 + (170 - theta) * 0.0016; // shoulders drift forward slightly when lower
  const out = {};
  const Wx = 0;
  const Sx = d * Math.sin(phi), Sy = d * Math.cos(phi);
  const L = kneel ? 1.0 : BODY, ax = Sx - Math.sqrt(Math.max(0, L * L - Sy * Sy)); // ankle (or, kneeling, the knee) on the floor
  const dirx = (ax - Sx) / L, diry = (0 - Sy) / L;
  for (const side of [-1, 1]) {
    const S = { x: Sx, y: Sy, z: side * SH_W };
    const W = { x: Wx, y: 0, z: side * (SH_W + 0.03) };
    const E = elbowPos(S, W, side);
    const H = { x: Sx + dirx * TORSO, y: Sy + diry * TORSO, z: side * HIP_W };
    const Ank = kneel ? { x: ax - 0.3, y: 0.3, z: side * 0.1 } : { x: ax, y: 0, z: side * 0.1 }; // knee push-up: shins up in the air
    const Kn = kneel ? { x: ax, y: 0, z: side * 0.1 } : { x: (H.x + Ank.x) / 2, y: (H.y + Ank.y) / 2, z: side * 0.1 };
    const key = side < 0 ? 'L' : 'R';
    out['S' + key] = S; out['E' + key] = E; out['W' + key] = W; out['H' + key] = H; out['A' + key] = Ank; out['K' + key] = Kn;
  }
  return out;
}

const IDX = { SL: 11, SR: 12, EL: 13, ER: 14, WL: 15, WR: 16, HL: 23, HR: 24, KL: 25, KR: 26, AL: 27, AR: 28 };

function film(o, seed) {
  const r = rng(seed);
  const frames = [];
  const dur = o.lead + o.reps * o.period + 1.2;
  const yaw = (o.yaw * Math.PI) / 180, pit = (o.pitch * Math.PI) / 180;
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pit), sp = Math.sin(pit);
  const rot = (p) => {
    // yaw about vertical, then pitch about camera x
    let x = p.x * cy + p.z * sy, z = -p.x * sy + p.z * cy, y = p.y;
    const y2 = y * cp - z * sp, z2 = y * sp + z * cp;
    return { x, y: y2, z: z2 };
  };
  for (let t = 0; t < dur; t += 1 / o.fps) {
    if (r() < o.dropRate) { frames.push({ t, w: null, i: null }); continue; }
    const theta = elbowAngleAt(t, o);
    const joints = pose3D(theta, o.kneel);
    const cam = {};
    for (const k in joints) cam[k] = rot(joints[k]);
    const hip = { x: (cam.HL.x + cam.HR.x) / 2, y: (cam.HL.y + cam.HR.y) / 2, z: (cam.HL.z + cam.HR.z) / 2 };
    const w = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }));
    const im = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }));
    const D = 3, f = 1.1;
    for (const k in IDX) {
      const c = cam[k];
      const nearSide = c.z < 0; // camera looks along +z; smaller z = closer
      const far = Math.abs(sy) > 0.6 && !nearSide && 'SEW'.includes(k[0]);
      const v = far ? 0.3 + 0.2 * r() : 0.9;
      // MediaPipe-like noise: decent x/y, much worse depth
      const wn = { x: c.x - hip.x + gauss(r) * 0.012, y: -(c.y - hip.y) + gauss(r) * 0.012, z: c.z - hip.z + gauss(r) * 0.05 };
      w[IDX[k]] = { ...wn, visibility: v };
      const depth = D + c.z;
      im[IDX[k]] = { x: 0.5 + (f * c.x) / depth + gauss(r) * 0.004, y: 0.5 - (f * c.y) / depth + gauss(r) * 0.004, z: 0, visibility: v };
    }
    frames.push({ t, w, i: im });
  }
  return frames;
}

// ---------- run ----------
const yaws = [0, 25, 50, 75, 90, 115, 140, 165, 180];
const pitches = [0, 20];
const repsList = [3, 8, 15, 25];
let total = 0, exact = 0, within1 = 0;
const fails = [];
const byYaw = Object.fromEntries(yaws.map((y) => [y, { n: 0, ok: 0 }]));

let seed = 1;
for (const yaw of yaws) for (const pitch of pitches) for (const reps of repsList) for (const fps of [15, 30]) {
  const period = 1.6 + (seed % 5) * 0.4; // 1.6..3.2 s per rep
  const o = { yaw, pitch, reps, fps, period, lead: 1.0, top: 168 + (seed % 3) * 3, bottom: 75 + (seed % 4) * 6, dropRate: 0.04 };
  const res = countPushups(film(o, seed++));
  total++;
  byYaw[yaw].n++;
  if (res.count === reps) { exact++; byYaw[yaw].ok++; }
  else fails.push(`yaw ${yaw} pitch ${pitch} reps ${reps} fps ${fps} period ${period.toFixed(1)}: got ${res.count} (${res.method}, ${res.confidence})`);
  if (Math.abs(res.count - reps) <= 1) within1++;
}

// negative controls: person holds a plank still / nobody pushing
let negOk = 0, negN = 0;
for (const yaw of [0, 60, 90, 150]) {
  const o = { yaw, pitch: 10, reps: 0, fps: 15, period: 2, lead: 1, top: 170, bottom: 80, dropRate: 0.03 };
  const res = countPushups(film(o, seed++));
  negN++; if (res.count === 0) negOk++; else fails.push(`plank-hold yaw ${yaw}: counted ${res.count}`);
}

// knee push-ups must not count (hands and knees, not hands and feet)
let kneeOk = 0, kneeN = 0;
for (const yaw of [0, 40, 90, 140, 180]) {
  const o = { yaw, pitch: 5, reps: 10, fps: 15, period: 2.2, lead: 1, top: 168, bottom: 80, dropRate: 0.03, kneel: true };
  const res = countPushups(film(o, seed++));
  kneeN++; if (res.count === 0) kneeOk++; else fails.push(`knee push-ups yaw ${yaw}: counted ${res.count}`);
}

// standing and waving the arms must not count
let standOk = 0, standN = 0;
for (const yaw of [0, 90]) {
  const frames = film({ yaw, pitch: 0, reps: 10, fps: 15, period: 2, lead: 1, top: 168, bottom: 80, dropRate: 0 }, seed++).map((f) => {
    if (!f.w) return f;
    const stand = (arr) => arr.map((p, k) => ({ ...p, x: p.x * 0.05, y: [11, 12, 13, 14, 15, 16].includes(k) ? p.y * 0.4 + 0.5 : [23, 24].includes(k) ? 0 : -p.y * 0.2 - (k >= 25 ? 0.9 : 0), z: p.z }));
    return { ...f, w: stand(f.w) };
  });
  const res = countPushups(frames);
  standN++; if (res.count === 0) standOk++; else fails.push(`standing yaw ${yaw}: counted ${res.count}`);
}

// fallback: elbows unusable (arms hidden), only shoulder height is available
let fbOk = 0, fbN = 0;
for (const yaw of [0, 40, 140, 180]) {
  const o = { yaw, pitch: 0, reps: 10, fps: 15, period: 2.2, lead: 1, top: 168, bottom: 80, dropRate: 0 };
  const frames = film(o, seed++).map((f) => {
    if (!f.w) return f;
    const kill = (arr) => arr.map((p, k) => (k >= 13 && k <= 16 ? { ...p, visibility: 0.05 } : p));
    return { ...f, w: kill(f.w), i: kill(f.i) };
  });
  const res = countPushups(frames);
  fbN++; if (Math.abs(res.count - 10) <= 1 && res.method === 'shoulder-height') fbOk++; else fails.push(`fallback yaw ${yaw}: got ${res.count} via ${res.method}`);
}

// a real video: camera on the floor in front of the person, 10 push-ups, legs mostly out of frame
const fx = JSON.parse(readFileSync(new URL('./fixtures/front-view-10.json', import.meta.url), 'utf8'));
const ex = (a) => (a ? Array.from({ length: 33 }, (_, k) => { const e = a.find((q) => q[0] === k); return e ? { x: e[1], y: e[2], z: e[3], visibility: e[4] } : { x: 0, y: 0, z: 0, visibility: 0 }; }) : null);
const front = countPushups(fx.frames.map((f) => ({ t: f.t, i: ex(f.i), w: ex(f.w) })));
const frontOk = front.count === 10;
if (!frontOk) fails.push(`real front-view video: got ${front.count} (${front.method}, ${front.confidence}), true count is 10`);

// a real video from a friend's iPhone: camera on the floor in front, fast reps, standing up at the start and the end.
// The standing frames used to stretch the thresholds so that nothing counted (0). About 12 reps (each bottom checked by eye).
const fs12 = JSON.parse(readFileSync(new URL('./fixtures/front-view-stand-12.json', import.meta.url), 'utf8'));
const front12 = countPushups(fs12.frames.map((f) => ({ t: f.t, i: ex(f.i), w: ex(f.w) })));
const front12Ok = front12.count === 12;
if (!front12Ok) fails.push(`real front video with standing up: got ${front12.count} (${front12.method}, ${front12.confidence}), 12 reps are on the video`);

// a real video: 20 feet-up push-ups from a low side angle, one arm hidden. Must count 20 and be sure enough for a quest
const fu = JSON.parse(readFileSync(new URL('./fixtures/feet-up-20.json', import.meta.url), 'utf8'));
const feetUp = countPushups(fu.frames.map((f) => ({ t: f.t, i: ex(f.i), w: ex(f.w) })));
const feetUpOk = feetUp.count === 20 && feetUp.confidence === 'high';
if (!feetUpOk) fails.push(`real feet-up video: got ${feetUp.count} (${feetUp.method}, ${feetUp.confidence}), true count is 20, needs high`);

console.log('\nPush-up counter: synthetic multi-angle test');
console.log('-------------------------------------------');
for (const y of yaws) console.log(`camera yaw ${String(y).padStart(3)}deg   exact ${byYaw[y].ok}/${byYaw[y].n}`);
console.log(`\nexact count:      ${exact}/${total} (${((100 * exact) / total).toFixed(1)}%)`);
console.log(`within +-1:       ${within1}/${total} (${((100 * within1) / total).toFixed(1)}%)`);
console.log(`plank-hold -> 0:  ${negOk}/${negN}`);
console.log(`height fallback:  ${fbOk}/${fbN}`);
console.log(`real front video: ${front.count} of 10 (${front.method}, ${front.confidence})`);
console.log(`real feet-up video: ${feetUp.count} of 20 (${feetUp.method}, ${feetUp.confidence})`);
console.log(`knees -> 0:       ${kneeOk}/${kneeN}`);
console.log(`standing -> 0:    ${standOk}/${standN}`);
if (fails.length) console.log('\nfailures:\n  ' + fails.slice(0, 25).join('\n  '));
process.exit(exact / total >= 0.95 && negOk === negN && fbOk === fbN && kneeOk === kneeN && standOk === standN && frontOk ? 0 : 1);
