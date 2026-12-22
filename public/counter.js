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

export const LM = { LS: 11, RS: 12, LE: 13, RE: 14, LW: 15, RW: 16, LH: 23, RH: 24, LK: 25, RK: 26, LA: 27, RA: 28 };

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
  maxUprightRatio: 0.7,  // torso steeper than this (1 = standing straight, 0 = flat) is not a push-up position
  minBodyLine: 135,     // degrees at the hip (shoulder-hip-ankle): a straight plank, not piked or sagging
  minKneeAngle: 145,    // degrees at the knee: legs straight. Knees on the floor (knee push-ups) give about 90
  minPlankShare: 0.25,  // share of the frames that must show the plank position, or nothing is counted
  plankWindowSec: 0.5,  // plank flags are decided by the majority of the frames around
  minTopAngle: 125,     // a rep has to start with the arms nearly straight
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

// Is this frame the push-up position: on hands and feet, body in one straight line, legs straight, knees up?
// true / false, or null when the legs cannot be seen (then we cannot tell, and it does not count as a push-up).
function plankPose(frame, o) {
  const w = frame.w;
  if (!w) return null;
  const up = uprightRatio(frame, o.minVisibility);
  if (up == null) return null;
  if (up > o.maxUprightRatio) return false; // standing, sitting, kneeling upright
  let seen = 0, ok = 0;
  for (const [sh, hp, kn, an, wr] of [[LM.LS, LM.LH, LM.LK, LM.LA, LM.LW], [LM.RS, LM.RH, LM.RK, LM.RA, LM.RW]]) {
    const v = Math.min(...[sh, hp, kn, an].map((k) => vis(frame.i?.[k] ?? w[k])));
    if (v < o.minVisibility) continue;
    seen++;
    const body = angleAt(w[sh], w[hp], w[an]);
    const knee = angleAt(w[hp], w[kn], w[an]);
    if (body == null || knee == null) continue;
    // hands on the floor: the wrists are not up above the shoulders (image y grows downward)
    const handsDown = !frame.i || vis(frame.i[wr]) < o.minVisibility || frame.i[wr].y >= frame.i[sh].y - 0.06;
    if (body >= o.minBodyLine && knee >= o.minKneeAngle && handsDown) ok++;
  }
  return seen ? ok > 0 : null;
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
function shoulderHeights(frames, minVis, plank) {
  const raw = frames.map((f) => {
    const p = f.i;
    if (!p) return null;
    if (f.w && plank(f) === false) return null;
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
export function toGrid(frames, values, fps, maxGapSec) {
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

export function smooth(s, win) {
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
export function detectReps(s, fps, { minRange, maxBottom, minGapSec, minAmpFrac, minTop = null }) {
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
        raw.push({ i: minI, valley: minV, amp: peak - minV, top: peak });
        state = 'up'; peak = v;
      }
    }
  }

  // Clean-up: too shallow, too close together.
  let reps = raw.filter((r) => (maxBottom == null || r.valley <= maxBottom) && (minTop == null || r.top >= minTop));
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

// A single noisy frame (hidden arm, wobbling landmark) must not break a set: the plank flag of a frame is the
// majority of the frames within +-sec around it.
function windowPlank(frames, flags, sec) {
  return flags.map((f, k) => {
    if (f == null) return null;
    let yes = 0, no = 0;
    for (let j = k; j >= 0 && frames[k].t - frames[j].t <= sec; j--) { if (flags[j] === true) yes++; else if (flags[j] === false) no++; }
    for (let j = k + 1; j < frames.length && frames[j].t - frames[k].t <= sec; j++) { if (flags[j] === true) yes++; else if (flags[j] === false) no++; }
    return yes >= no;
  });
}

// Like detectReps, but the up/down thresholds come from the signal around each moment (a few seconds), not from the whole clip.
// Getting into position, or drifting, then does not hide the reps. A rep still needs a real up-down swing locally.
export function detectRepsLocal(s, fps, { minRange, minGapSec, minAmpFrac, halfSec = 2.5 }) {
  const half = Math.round(halfSec * fps);
  const lo = [], hi = [];
  for (let i = 0; i < s.length; i++) {
    const a = [];
    for (let k = Math.max(0, i - half); k <= Math.min(s.length - 1, i + half); k++) if (s[k] != null) a.push(s[k]);
    if (a.length < fps) { lo.push(null); hi.push(null); continue; }
    a.sort((x, y) => x - y);
    lo.push(pct(a, 0.05)); hi.push(pct(a, 0.95));
  }
  let state = null, minV = 0, minI = 0, peak = -Infinity;
  const raw = [];
  for (let i = 0; i < s.length; i++) {
    const v = s[i];
    if (v == null) continue;
    if (lo[i] == null || hi[i] - lo[i] < minRange) { state = null; continue; }
    const r = hi[i] - lo[i], upT = lo[i] + 0.65 * r, dnT = lo[i] + 0.35 * r;
    if (state === null) { if (v >= upT) { state = 'up'; peak = v; } else if (v <= dnT) { state = 'down'; minV = v; minI = i; peak = hi[i]; } }
    else if (state === 'up') { peak = Math.max(peak, v); if (v <= dnT) { state = 'down'; minV = v; minI = i; } }
    else { if (v < minV) { minV = v; minI = i; } if (v >= upT) { raw.push({ i: minI, valley: minV, amp: peak - minV, top: peak }); state = 'up'; peak = v; } }
  }
  const medAmp = median(raw.map((r) => r.amp));
  const merged = [];
  for (const r of raw.filter((r) => r.amp >= minAmpFrac * medAmp)) {
    const prev = merged[merged.length - 1];
    if (prev && (r.i - prev.i) / fps < minGapSec) { if (r.valley < prev.valley) merged[merged.length - 1] = r; }
    else merged.push(r);
  }
  const spans = hi.map((h, i) => (h == null ? null : h - lo[i])).filter((x) => x != null);
  return { reps: merged, range: median(spans), lo: Math.min(...merged.map((r) => r.valley), Infinity), hi: Math.max(...merged.map((r) => r.top), -Infinity) };
}

// Camera on the floor in front of the person: the legs are out of frame, so the plank test cannot run.
// Then the body goes up and down toward the camera and we count how often the head and shoulders do that.
// Needs a big, regular movement (a fifth of the frame or more); never rated "high".
function countFrontView(frames, o) {
  const raw = frames.map((f) => {
    const i = f.i;
    if (!i || Math.min(vis(i[LM.LS]), vis(i[LM.RS])) < 0.5) return null;
    return -(((i[LM.LS].y + i[LM.RS].y) / 2 + i[0].y) / 2); // head and shoulders, image height
  });
  const grid = smooth(toGrid(frames, raw, o.gridFps, o.maxGapSec), 5);
  let res = detectReps(grid, o.gridFps, { minRange: 0.2, maxBottom: null, minGapSec: 0.5, minAmpFrac: o.minAmpFrac });
  // Standing up at the start or the end (getting into position, getting up after the set) stretches the thresholds of the
  // whole video so that the push-ups in between look too small. Thresholds from the seconds around each rep do not have that problem.
  const loc = detectRepsLocal(grid, o.gridFps, { minRange: 0.15, minGapSec: 0.5, minAmpFrac: o.minAmpFrac });
  // The whole-video thresholds stay the default (they are steady on a clean set); the local ones take over when those found
  // (almost) nothing or far fewer reps.
  if (loc.reps.length >= 2 && (res.reps.length < 2 || loc.reps.length >= 1.5 * res.reps.length)) res = { ...loc, range: loc.range };
  return { res, grid };
}

export function countPushups(frames, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const empty = { count: 0, reps: [], method: 'none', confidence: 'none', detectedFrames: 0, totalFrames: frames.length, series: [], fps: o.gridFps };
  if (frames.length < 10) return empty;

  const detected = frames.filter((f) => f.w || f.i).length;
  const win = Math.max(3, Math.round(o.smoothSec * o.gridFps) | 1);

  // Only the push-up position counts: hands and feet down, one straight line from shoulders to ankles, legs straight
  // (knees up), whole body in view. Standing, kneeling, knee push-ups, sitting and getting into position are skipped.
  const plankOf = windowPlank(frames, frames.map((f) => (f.w ? plankPose(f, o) : null)), o.plankWindowSec);
  const plankIdx = new Map(frames.map((f, k) => [f, plankOf[k]]));
  const isPlank = (f) => plankIdx.get(f);
  const plankFrames = plankOf.filter((p) => p === true).length;
  if (detected >= frames.length * 0.3 && plankFrames < o.minPlankShare * detected && frames.some((f) => f.w)) {
    // legs not in frame (camera in front of the person, or close-up): count the head and shoulders going down and up
    const legsSeen = frames.filter((f) => f.i && Math.max(vis(f.i[LM.LK]), vis(f.i[LM.RK]), vis(f.i[LM.LA]), vis(f.i[LM.RA])) >= 0.5).length;
    if (legsSeen < 0.5 * detected) {
      const { res: fr, grid } = countFrontView(frames, o);
      if (fr.reps.length >= 2) return { count: fr.reps.length, reps: fr.reps.map((r) => ({ t: frames[0].t + r.i / o.gridFps, depth: 0 })), method: 'front-view', confidence: 'medium', altCount: fr.reps.length, detectedFrames: detected, totalFrames: frames.length, series: grid, fps: o.gridFps, t0: frames[0].t, thresholds: { lo: fr.lo, hi: fr.hi } };
    }
    return { ...empty, detectedFrames: detected, method: 'none', confidence: 'no-plank' };
  }
  const elbowRaw = frames.map((f) => ((f.w || f.i) && (!f.w || isPlank(f) !== false) ? elbowAngle(f, o.minVisibility) : null));
  const elbow = smooth(toGrid(frames, elbowRaw, o.gridFps, o.maxGapSec), win);
  const eRes = detectReps(elbow, o.gridFps, {
    minRange: o.minElbowRange, maxBottom: o.maxBottomAngle, minGapSec: o.minRepGapSec, minAmpFrac: o.minAmpFrac, minTop: o.minTopAngle,
  });

  const heightRaw = shoulderHeights(frames, o.minVisibility, isPlank);
  const height = smooth(toGrid(frames, heightRaw, o.gridFps, o.maxGapSec), win);
  const hRes = detectReps(height, o.gridFps, {
    minRange: o.minHeightRange, maxBottom: null, minGapSec: o.minRepGapSec, minAmpFrac: o.minAmpFrac,
  });

  // The same shoulder signal, but with thresholds from the seconds around each rep. Getting into position or a slow drift
  // does not hide the reps (this is what counts a set filmed at an angle where one arm is hidden and the elbow angle is poor).
  const hLoc = detectRepsLocal(height, o.gridFps, { minRange: 0.12, minGapSec: o.minRepGapSec, minAmpFrac: o.minAmpFrac });
  const E = eRes.reps.length, hG = hRes.reps.length, H = hLoc.reps.length;
  const near = (a, b) => Math.abs(a - b) <= Math.max(1, Math.round(0.15 * Math.max(a, b)));
  // a steady rhythm is what a set of push-ups looks like: the gaps between reps do not vary wildly
  // A pause in the middle (standing up, resting, fixing the camera) is not part of the rhythm: leave the long gaps out.
  const allGaps = hLoc.reps.slice(1).map((r, k) => r.i - hLoc.reps[k].i);
  const medGap = median(allGaps);
  const gaps = allGaps.filter((g) => g <= Math.max(3 * medGap, 4 * o.gridFps));
  const gm = gaps.reduce((a, b) => a + b, 0) / (gaps.length || 1);
  const cv = gaps.length ? Math.sqrt(gaps.reduce((a, g) => a + (g - gm) ** 2, 0) / gaps.length) / gm : 9;

  let method, res, series, other, confidence;
  if (H >= 4 && cv <= 0.55 && H > E && !near(E, H)) { method = 'shoulder-height'; res = hLoc; series = height; other = E; confidence = cv <= 0.45 ? 'high' : 'medium'; }
  else if (E > 0 && (near(E, hG) || near(E, H))) { method = 'elbow-angle'; res = eRes; series = elbow; other = near(E, hG) ? hG : H; confidence = 'high'; }
  else if (E > 0) { method = 'elbow-angle'; res = eRes; series = elbow; other = hG; confidence = hG === 0 ? 'medium' : 'low'; }
  else if (hG > 0) { method = 'shoulder-height'; res = hRes; series = height; other = 0; confidence = 'medium'; }
  else return { ...empty, detectedFrames: detected, series: elbow, method: 'none', confidence: detected < frames.length * 0.3 ? 'no-person' : 'no-pushups' };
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
