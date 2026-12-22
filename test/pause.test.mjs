// A pause in the middle of a set (standing up, losing the body, holding still) must not change the count.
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



const stand = (arr) => arr.map((p, k) => ({ ...p, x: p.x * 0.05, y: [11, 12, 13, 14, 15, 16].includes(k) ? p.y * 0.4 + 0.5 : [23, 24].includes(k) ? 0 : -p.y * 0.2 - (k >= 25 ? 0.9 : 0), z: p.z }));
const ex2 = (a) => (a ? Array.from({ length: 33 }, (_, k) => { const e = a.find((q) => q[0] === k); return e ? { x: e[1], y: e[2], z: e[3], visibility: e[4] } : { x: 0, y: 0, z: 0, visibility: 0 }; }) : null);
for (const [name,file,total] of [['front','front-view-10.json',10],['feetup','feet-up-20.json',20]]) {
  const fx = JSON.parse(readFileSync(new URL('./fixtures/'+file, import.meta.url), 'utf8'));
  const fr = fx.frames.map((f) => ({ t: f.t, i: ex2(f.i), w: ex2(f.w) }));
  const dt = fr.length>1 ? fr[1].t-fr[0].t : 0.1;
  for (const frac of [0.3,0.5,0.7]) for (const kind of ['stand','null','hold']) {
    const cut = Math.floor(fr.length*frac); const gapN = Math.round(5/dt);
    const g=[]; for(let k=0;k<gapN;k++){ const f=fr[Math.min(5,fr.length-1)]; g.push(kind==='stand'?{i:f.i,w:f.w&&stand(f.w)}:kind==='null'?{i:null,w:null}:{i:fr[cut-1].i,w:fr[cut-1].w}); }
    const all=[...fr.slice(0,cut),...g,...fr.slice(cut)]; let t=0; all.forEach((f)=>{f.t=t;t+=dt;});
    const r=countPushups(all);
    let prev=0,drop=''; for(let k=30;k<=all.length;k+=30){const c=countPushups(all.slice(0,k)).count; if(c<prev){drop=' LIVE-DROP '+prev+'->'+c+' at '+k;break;} prev=c;}
    if (r.count!==total) process.exitCode=1;
    console.log(name,'cut',frac,kind,'count',r.count,'of',total,r.method,r.confidence,drop);
  }
}
