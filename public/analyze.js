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

export function loadModel() {
  if (!landmarkerPromise) {
    landmarkerPromise = (async () => {
      const fileset = await FilesetResolver.forVisionTasks(WASM);
      const make = (delegate) => PoseLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: modelUrl(), delegate },
        runningMode: 'VIDEO',
        numPoses: 1,
        minPoseDetectionConfidence: 0.4,
        minPosePresenceConfidence: 0.4,
        minTrackingConfidence: 0.4,
      });
      // GPU is faster, but on some machines it hangs instead of failing: give it 10 s, then use CPU.
      try {
        return await Promise.race([make('GPU'), new Promise((_, rej) => setTimeout(() => rej(new Error('gpu timeout')), 10000))]);
      } catch { return await make('CPU'); }
    })().catch((e) => { landmarkerPromise = null; throw e; });
  }
  return landmarkerPromise;
}

const seek = (video, t) => new Promise((resolve) => {
  const done = () => { video.removeEventListener('seeked', done); resolve(); };
  video.addEventListener('seeked', done);
  video.currentTime = t;
});

export function loadVideo(src) {
  return new Promise((resolve, reject) => {
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
    v.onloadeddata = () => resolve(v);
    v.onerror = () => reject(new Error('This video format cannot be opened in your browser. Try an MP4 (H.264).'));
    v.src = src;
  });
}

// opts: { fps, maxSeconds, onProgress(info), signal }
export async function analyzeVideo(video, opts = {}) {
  const fps = opts.fps || 15;
  const maxSeconds = opts.maxSeconds || 180;
  const lm = await loadModel();
  const dur = Math.min(video.duration, maxSeconds);
  if (!isFinite(dur) || dur < 1) throw new Error('Video is too short or unreadable.');
  const total = Math.floor(dur * fps);
  const frames = [];
  for (let k = 0; k < total; k++) {
    if (opts.signal?.aborted) throw new Error('cancelled');
    const t = k / fps;
    await seek(video, t);
    // MediaPipe needs strictly increasing timestamps for the lifetime of the shared model,
    // so keep counting up across videos instead of restarting at 0.
    lastTs = Math.max(lastTs + 1, lastTs + Math.round(1000 / fps));
    const r = lm.detectForVideo(video, lastTs);
    const has = r.landmarks && r.landmarks.length > 0;
    frames.push({
      t,
      i: has ? r.landmarks[0] : null,
      w: has && r.worldLandmarks?.length ? r.worldLandmarks[0] : null,
    });
    if (opts.onProgress && (k % 2 === 0 || k === total - 1)) {
      const live = k > 20 && k % 6 === 0 ? countPushups(frames).count : undefined;
      opts.onProgress({ k, total, frame: frames[k], live });
    }
  }
  return { frames, result: countPushups(frames), duration: dur };
}

export { DrawingUtils, PoseLandmarker };
