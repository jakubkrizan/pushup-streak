// Runs the MediaPipe Pose neural network over a video, frame by frame, in the browser.
// Nothing is sent anywhere: the video never leaves the device until the user posts it.
import { FilesetResolver, PoseLandmarker, DrawingUtils } from 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs';
import { countPushups } from './counter.js';

const WASM = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm';
// Set window.POSE_MODEL_URL before analysing to host the model yourself (offline use, testing).
const DEFAULT_MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task';
const modelUrl = () => globalThis.POSE_MODEL_URL || DEFAULT_MODEL;

let landmarkerPromise = null;
let lastTs = 0;

// iPhones and iPads (every browser there, Chrome and Google included, runs on Safari's engine). The GPU path of the
// pose network can hang there for good, so they use the CPU path, which is fast enough at 15 frames a second.
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const timeout = (p, ms, msg) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(msg)), ms))]);

// Download the model once, showing how far it got (about 9 MB; slow on mobile data the first time, then cached).
async function fetchModel(onStage) {
  const r = await fetch(modelUrl());
  if (!r.ok || !r.body) throw new Error('Could not download the pose network. Check your connection and try again.');
  const total = Number(r.headers.get('content-length')) || 0;
  const reader = r.body.getReader(); const chunks = []; let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value); got += value.length;
    onStage?.(`Downloading the pose network... ${(got / 1048576).toFixed(1)}${total ? ' of ' + (total / 1048576).toFixed(1) : ''} MB`);
  }
  const out = new Uint8Array(got); let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

// onStage(text) is told what is happening, so the screen never just says "loading" forever.
export function loadModel(onStage) {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      onStage?.('Downloading the pose network...');
      const [fileset, model] = await timeout(Promise.all([FilesetResolver.forVisionTasks(WASM), fetchModel(onStage)]), 180000,
        'Downloading the pose network took too long. Check your connection and try again.');
      onStage?.('Starting the pose network (the first time it downloads about 10 MB more)...');
      const make = (delegate) => PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer: model, delegate },
        runningMode: 'VIDEO',
        numPoses: 1,
        minPoseDetectionConfidence: 0.4,
        minPosePresenceConfidence: 0.4,
        minTrackingConfidence: 0.4,
      });
      // GPU is faster, but on some machines it hangs instead of failing: give it 10 s, then use CPU.
      if (!isIOS()) {
        try { return await timeout(make('GPU'), 10000, 'gpu timeout'); } catch { /* use the CPU */ }
      }
      return await timeout(make('CPU'), 120000, 'The pose network did not start. Close other apps and tabs, reload the page and try again.');
    })().catch((e) => { landmarkerPromise = null; throw e; });
  }
  return landmarkerPromise;
}

// Safari sometimes never fires 'seeked' (same position, or a heavy HEVC video), so never wait for it for good.
const seek = (video, t) => new Promise((resolve) => {
  let to;
  const done = () => { clearTimeout(to); video.removeEventListener('seeked', done); resolve(); };
  video.addEventListener('seeked', done);
  to = setTimeout(done, 4000);
  video.currentTime = t;
});

// Keep the screen on while the phone works (iPhones stop the work when the screen locks). Returns a function that lets go.
export async function keepAwake() {
  try {
    // an iPhone can leave this request pending for ever: never wait more than 1.5 s for it
    const lock = await Promise.race([navigator.wakeLock?.request('screen'), new Promise((ok) => setTimeout(ok, 1500))]);
    return () => { try { lock?.release(); } catch { /* already released */ } };
  } catch { return () => {}; }
}

let lastVideo = null;
export function loadVideo(src) {
  return new Promise((resolve, reject) => {
    lastVideo?.remove(); // one hidden video at a time
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.setAttribute('playsinline', ''); v.setAttribute('muted', ''); v.preload = 'auto'; v.crossOrigin = 'anonymous';
    // iPhones do not fetch a video that is not on the page, and they ignore preload: put it on the page, invisible.
    v.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0;pointer-events:none';
    document.body.append(v); lastVideo = v;
    let done = false;
    const ok = () => { if (done) return; done = true; clearTimeout(to); resolve(v); };
    // Safari reads the header (loadedmetadata) but then waits to be told to play before it loads any picture:
    // a short muted play and pause gets it going.
    const kick = () => { try { const p = v.play(); p && p.then(() => v.pause()).catch(() => {}); } catch { /* not allowed: seeking still works */ } };
    v.onloadedmetadata = () => { kick(); };
    v.onloadeddata = ok;
    v.oncanplay = ok;
    // After 45 s: if the header was read, go on anyway (seeking loads the frames), else say what is wrong.
    const to = setTimeout(() => {
      if (done) return;
      if (v.readyState >= 1 && isFinite(v.duration) && v.duration > 0) ok();
      else { done = true; reject(new Error('This phone could not open the video in time. Close other apps, then try again, or pick the video from Photos again.')); }
    }, 45000);
    v.onerror = () => { if (done) return; done = true; clearTimeout(to); reject(new Error('This browser cannot open this video. On an iPhone: Settings > Camera > Formats > Most Compatible, then film it again. Or pick an MP4 (H.264).')); };
    v.src = src;
    v.load();
  });
}

// opts: { fps, maxSeconds, onProgress(info), signal }
export async function analyzeVideo(video, opts = {}) {
  const fps = opts.fps || 10; // 10 a second is as accurate as 15 in the tests and a third faster
  const maxSeconds = opts.maxSeconds || 180;
  const lm = await loadModel();
  const dur = Math.min(video.duration, maxSeconds);
  if (!isFinite(dur) || dur < 1) throw new Error('Video is too short or unreadable.');
  const total = Math.floor(dur * fps);
  const frames = [];
  // Each frame is copied to a small canvas (the network shrinks it anyway), so the video can already be
  // seeking to the next frame while the network works on this one.
  const cap = opts.cap || (isIOS() ? 960 : 1280); // the phone's CPU path is slower, so a smaller picture there
  const sc = Math.min(1, cap / Math.max(video.videoWidth || cap, video.videoHeight || cap));
  const cv = document.createElement('canvas');
  cv.width = Math.max(2, Math.round((video.videoWidth || 640) * sc)); cv.height = Math.max(2, Math.round((video.videoHeight || 640) * sc));
  const cx = cv.getContext('2d', { willReadFrequently: false });
  let pending = seek(video, 0);
  for (let k = 0; k < total; k++) {
    if (opts.signal?.aborted) throw new Error('cancelled');
    const t = k / fps;
    await pending;
    cx.drawImage(video, 0, 0, cv.width, cv.height);
    if (k + 1 < total && opts.direct === false) pending = seek(video, (k + 1) / fps);
    // MediaPipe needs strictly increasing timestamps for the lifetime of the shared model,
    // so keep counting up across videos instead of restarting at 0.
    lastTs = Math.max(lastTs + 1, lastTs + Math.round(1000 / fps));
    const r = lm.detectForVideo(opts.direct === false ? cv : video, lastTs);
    if (opts.direct !== false && k + 1 < total) pending = seek(video, (k + 1) / fps);
    const has = r.landmarks && r.landmarks.length > 0;
    frames.push({
      t,
      i: has ? r.landmarks[0] : null,
      w: has && r.worldLandmarks?.length ? r.worldLandmarks[0] : null,
    });
    if (opts.onProgress && (k % 2 === 0 || k === total - 1)) {
      const live = k > 20 && k % 30 === 0 ? countPushups(frames).count : undefined;
      opts.onProgress({ k, total, frame: frames[k], live, image: cv });
    }
  }
  return { frames, result: countPushups(frames), duration: dur };
}

export { DrawingUtils, PoseLandmarker };
