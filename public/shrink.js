// Shrinks a big video in the browser before upload, so it fits the free storage limit.
// It replays the video onto a canvas and re-records it at a lower resolution and bitrate.
// This runs in real time (a 30 s clip takes about 30 s) and drops the audio, which a push-up
// video does not need. Keep the tab in the foreground while it runs.
const PICK = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];

export const canShrink = () => typeof MediaRecorder !== 'undefined' && typeof HTMLCanvasElement.prototype.captureStream === 'function';

export async function shrinkVideo(file, { maxBytes, onProgress }) {
  const mimeType = PICK.find((m) => MediaRecorder.isTypeSupported(m));
  if (!mimeType) throw new Error('This browser cannot shrink videos. Use a shorter clip.');

  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
  await new Promise((res, rej) => { v.onloadeddata = res; v.onerror = () => rej(new Error('Could not read this video.')); });

  // at most 540 px on the short side, even dimensions
  const scale = Math.min(1, 540 / Math.min(v.videoWidth, v.videoHeight));
  const w = Math.max(2, Math.round((v.videoWidth * scale) / 2) * 2), h = Math.max(2, Math.round((v.videoHeight * scale) / 2) * 2);
  const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d');

  // aim for ~75% of the limit, but never above 2.5 Mbit/s
  const bps = Math.max(300_000, Math.min(2_500_000, Math.floor((maxBytes * 0.75 * 8) / v.duration)));
  const rec = new MediaRecorder(canvas.captureStream(30), { mimeType, videoBitsPerSecond: bps });
  const chunks = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  const done = new Promise((res) => (rec.onstop = res));

  let raf;
  const draw = () => {
    ctx.drawImage(v, 0, 0, w, h);
    onProgress?.(Math.min(1, v.currentTime / v.duration));
    raf = requestAnimationFrame(draw);
  };
  rec.start(1000);
  await v.play();
  draw();
  await new Promise((res) => (v.onended = res));
  cancelAnimationFrame(raf);
  rec.stop();
  await done;
  URL.revokeObjectURL(url);
  return new Blob(chunks, { type: mimeType.split(';')[0] });
}
