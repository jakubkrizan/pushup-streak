// Push-up rep counter. Pure functions, no DOM: runs in the browser and in Node tests.
//
// Input: frames = [{ t, w, i }]  (t in seconds)
//   w = 33 MediaPipe *world* landmarks {x,y,z,visibility} (metres, 3D) or null
//   i = 33 MediaPipe *image* landmarks {x,y,z,visibility} (0..1)      or null
// Frame is null/missing pose -> pass { t, w:null, i:null }.
//
// Why this is camera-angle independent: the main signal is the 3D elbow angle
// (shoulder-elbow-wrist) from the world landmarks. An angle between two limbs does not
// change when the camera moves around the person. When the arms are hidden the
// fallback is the vertical drop of the shoulders, normalised by torso length.

export const LM = { LS: 11, RS: 12, LE: 13, RE: 14, LW: 15, RW: 16, LH: 23, RH: 24 };

const SIDES = [
  [LM.LS, LM.LE, LM.LW],
  [LM.RS, LM.RE, LM.RW],
];

const DEFAULTS = {
  gridFps: 15,          // resample signals to this rate
  maxGapSec: 0.6,       // interpolate pose dropouts up to this long
  smoothSec: 0.2,       // moving-average window
  minElbowRange: 35,    // degrees of elbow motion needed to call it a push-up
  maxBottomAngle: 120,  // a rep must bend the elbow at least this far
  minHeightRange: 0.18, // torso lengths of shoulder travel (fallback signal)
  minRepGapSec: 0.4,    // two reps can't be closer than this
  minAmpFrac: 0.5,      // drop "reps" smaller than this fraction of the median rep
  minVisibility: 0.4,
  maxUprightRatio: 0.8, // torso steeper than this (1 = standing straight) is not a push-up position
};

const vis = (p) => (p && p.visibility != null ? p.visibility : 1);

function angleAt(a, b, c) {
  const ux = a.x - b.x, uy = a.y - b.y, uz = (a.z || 0) - (b.z || 0);
  const vx = c.x - b.x, vy = c.y - b.y, vz = (c.z || 0) - (b.z || 0);
  const n = Math.hypot(ux, uy, uz) * Math.hypot(vx, vy, vz);
  if (n < 1e-9) return null;
  const d = (ux * vx + uy * vy + uz * vz) / n;
  return (Math.acos(Math.max(-1, Math.min(1, d))) * 180) / Math.PI;
}

// How vertical the torso is, 0 (lying flat) .. 1 (standing). Uses 3D world landmarks, whose
// y axis follows the image, so this assumes the camera is roughly level. null = unknown.
function uprightRatio(frame, minVis) {
  const w = frame.w;
  if (!w) return null;
  let vx = 0, vy = 0, vz = 0, n = 0;
  // use each side whose shoulder and hip are both visible (the far side is often hidden)
  for (const [sh, hp] of [[LM.LS, LM.LH], [LM.RS, LM.RH]]) {
    const v = Math.min(vis(frame.i?.[sh] ?? w[sh]), vis(frame.i?.[hp] ?? w[hp]));
    if (v < minVis) continue;
    vx += w[sh].x - w[hp].x; vy += w[sh].y - w[hp].y; vz += (w[sh].z || 0) - (w[hp].z || 0); n++;
  }
  if (!n) return null;
  const len = Math.hypot(vx, vy, vz);
  return len < 1e-6 ? null : Math.abs(vy) / len;
}

// Elbow angle for one frame: both arms averaged, weighted by landmark visibility.
function elbowAngle(frame, minVis) {
  let sum = 0, wsum = 0;
  for (const [s, e, w] of SIDES) {
    const src = frame.w || frame.i; // image landmarks are only a poor-man's fallback
    if (!src) continue;
    const vv = Math.min(vis(frame.i?.[s] ?? src[s]), vis(frame.i?.[e] ?? src[e]), vis(frame.i?.[w] ?? src[w]));
    if (vv < minVis) continue;
    const a = angleAt(src[s], src[e], src[w]);
    if (a == null) continue;
    sum += a * vv;
    wsum += vv;
  }
  return wsum > 0 ? sum / wsum : null;
}

// Shoulder height (higher = body up), in torso lengths. Needs image landmarks.
function shoulderHeights(frames, minVis, maxUpright) {
  const raw = frames.map((f) => {
    const p = f.i;
    if (!p) return null;
    if (f.w) { const up = uprightRatio(f, minVis); if (up == null || up > maxUpright) return null; }
    const ls = p[LM.LS], rs = p[LM.RS], lh = p[LM.LH], rh = p[LM.RH];
    if (Math.min(vis(ls), vis(rs)) < minVis) return null;
    const sy = (ls.y + rs.y) / 2, sx = (ls.x + rs.x) / 2;
    let torso = null;
    if (Math.min(vis(lh), vis(rh)) >= minVis) {
      torso = Math.hypot(sx - (lh.x + rh.x) / 2, sy - (lh.y + rh.y) / 2);
    }
    return { sy, torso };
  });
  const torsos = raw.filter((r) => r && r.torso).map((r) => r.torso).sort((a, b) => a - b);
  if (torsos.length < 5) return frames.map(() => null);
  const L = torsos[Math.floor(torsos.length * 0.9)];
  if (L < 0.02) return frames.map(() => null);
  return raw.map((r) => (r ? -r.sy / L : null));
}

// Resample to a uniform grid, interpolating short gaps, leaving long gaps as null.
function toGrid(frames, values, fps, maxGapSec) {
  if (!frames.length) return [];
  const t0 = frames[0].t, t1 = frames[frames.length - 1].t;
  const n = Math.max(1, Math.floor((t1 - t0) * fps) + 1);
  const out = new Array(n).fill(null);
  const pts = [];
  frames.forEach((f, k) => values[k] != null && pts.push([f.t, values[k]]));
  let j = 0;
  for (let k = 0; k < n; k++) {
    const t = t0 + k / fps;
    while (j + 1 < pts.length && pts[j + 1][0] < t) j++;
    if (!pts.length) break;
    const a = pts[j], b = pts[j + 1];
    if (t < a[0] - 1 / fps) continue;
    if (!b || t <= a[0]) { if (Math.abs(t - a[0]) <= 1 / fps) out[k] = a[1]; continue; }
    if (b[0] - a[0] > maxGapSec && t - a[0] > 1 / fps && b[0] - t > 1 / fps) continue;
    out[k] = a[1] + ((b[1] - a[1]) * (t - a[0])) / (b[0] - a[0]);
  }
  return out;
}

function smooth(s, win) {
  const h = Math.max(1, Math.floor(win / 2));
  return s.map((_, i) => {
    let sum = 0, c = 0;
    for (let k = Math.max(0, i - h); k <= Math.min(s.length - 1, i + h); k++) {
      if (s[k] != null) { sum += s[k]; c++; }
    }
    return s[i] == null || !c ? null : sum / c;
  });
}

const pct = (sorted, p) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))];
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };

// Hysteresis rep detector. A rep = going down to a valley and coming back up.
function detectReps(s, fps, { minRange, maxBottom, minGapSec, minAmpFrac }) {
  const vals = s.filter((v) => v != null).sort((a, b) => a - b);
  if (vals.length < fps) return { reps: [], range: 0, lo: 0, hi: 0 };
  const lo = pct(vals, 0.02), hi = pct(vals, 0.98), range = hi - lo;
  if (range < minRange) return { reps: [], range, lo, hi };
  const upT = lo + 0.65 * range, dnT = lo + 0.35 * range;

  let state = null, minV = 0, minI = 0, peak = -Infinity;
  const raw = [];
  for (let i = 0; i < s.length; i++) {
    const v = s[i];
    if (v == null) continue;
    if (state === null) {
      if (v >= upT) { state = 'up'; peak = v; }
      else if (v <= dnT) { state = 'down'; minV = v; minI = i; peak = hi; }
    } else if (state === 'up') {
      peak = Math.max(peak, v);
      if (v <= dnT) { state = 'down'; minV = v; minI = i; }
    } else {
      if (v < minV) { minV = v; minI = i; }
      if (v >= upT) {
        raw.push({ i: minI, valley: minV, amp: peak - minV });
        state = 'up'; peak = v;
      }
    }
  }

  // Clean-up: too shallow, too close together.
  let reps = raw.filter((r) => maxBottom == null || r.valley <= maxBottom);
  const medAmp = median(reps.map((r) => r.amp));
  reps = reps.filter((r) => r.amp >= minAmpFrac * medAmp);
  const merged = [];
  for (const r of reps) {
    const prev = merged[merged.length - 1];
    if (prev && (r.i - prev.i) / fps < minGapSec) { if (r.valley < prev.valley) merged[merged.length - 1] = r; }
    else merged.push(r);
  }
  return { reps: merged, range, lo, hi, rejected: raw.length - merged.length };
}

export function countPushups(frames, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const empty = { count: 0, reps: [], method: 'none', confidence: 'none', detectedFrames: 0, totalFrames: frames.length, series: [], fps: o.gridFps };
  if (frames.length < 10) return empty;

  const detected = frames.filter((f) => f.w || f.i).length;
  const win = Math.max(3, Math.round(o.smoothSec * o.gridFps) | 1);

  // A push-up needs the whole body in view. If we have 3D landmarks but cannot see the hips to
  // check the torso (talking heads, close-ups), skip the frame instead of guessing.
  const isUpright = (f) => { if (!f.w) return false; const u = uprightRatio(f, o.minVisibility); return u == null || u > o.maxUprightRatio; };
  const elbowRaw = frames.map((f) => ((f.w || f.i) && !isUpright(f) ? elbowAngle(f, o.minVisibility) : null));
  const elbow = smooth(toGrid(frames, elbowRaw, o.gridFps, o.maxGapSec), win);
  const eRes = detectReps(elbow, o.gridFps, {
    minRange: o.minElbowRange, maxBottom: o.maxBottomAngle, minGapSec: o.minRepGapSec, minAmpFrac: o.minAmpFrac,
  });

  const heightRaw = shoulderHeights(frames, o.minVisibility, o.maxUprightRatio);
  const height = smooth(toGrid(frames, heightRaw, o.gridFps, o.maxGapSec), win);
  const hRes = detectReps(height, o.gridFps, {
    minRange: o.minHeightRange, maxBottom: null, minGapSec: o.minRepGapSec, minAmpFrac: o.minAmpFrac,
  });

  let method, res, series;
  if (eRes.reps.length > 0) { method = 'elbow-angle'; res = eRes; series = elbow; }
  else if (hRes.reps.length > 0) { method = 'shoulder-height'; res = hRes; series = height; }
  else return { ...empty, detectedFrames: detected, series: elbow, method: 'none', confidence: detected < frames.length * 0.3 ? 'no-person' : 'no-pushups' };

  // Confidence: both signals agree -> high. Otherwise one signal only -> medium.
  const other = method === 'elbow-angle' ? hRes.reps.length : eRes.reps.length;
  const agree = Math.abs(other - res.reps.length) <= Math.max(1, Math.round(0.15 * res.reps.length));
  let confidence = agree ? 'high' : other === 0 ? 'medium' : 'low';
  if (detected < frames.length * 0.5) confidence = 'low';

  return {
    count: res.reps.length,
    reps: res.reps.map((r) => ({ t: frames[0].t + r.i / o.gridFps, depth: Math.round(r.valley) })),
    method,
    confidence,
    altCount: other,
    detectedFrames: detected,
    totalFrames: frames.length,
    series,
    fps: o.gridFps,
    t0: frames[0].t,
    thresholds: { lo: res.lo, hi: res.hi },
  };
}
