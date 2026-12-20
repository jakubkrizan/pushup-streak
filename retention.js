// Storage guard: when the video store gets close to full, the OLDEST videos are scheduled for
// deletion with a grace period (default 2 days) so everyone gets a warning and can download them.
// Only the video file is removed. The push-up count stays, so streaks never change.
//
// videos: [{ id, size, created, delete_at, deleted }]   (sizes in bytes, times in ms)
export const DEFAULTS = {
  warnRatio: 0.85,   // start scheduling deletions above this share of the limit
  targetRatio: 0.7,  // schedule enough to get back under this share
  graceMs: 2 * 864e5, // warning period before a scheduled video is really deleted
};

const sum = (list) => list.reduce((n, v) => n + (v.size || 0), 0);

export function planRetention(videos, limitBytes, now, options = {}) {
  const o = { ...DEFAULTS, ...options };
  const live = videos.filter((v) => !v.deleted);

  // 1. scheduled videos whose warning period is over are deleted now
  const deleteNow = live.filter((v) => v.delete_at && v.delete_at <= now);
  const gone = new Set(deleteNow.map((v) => v.id));
  const kept = live.filter((v) => !gone.has(v.id));

  // 2. if still too full, schedule the oldest unscheduled ones (never the newest video)
  const used = sum(kept);
  let projected = used - sum(kept.filter((v) => v.delete_at)); // what is left once scheduled ones are gone
  const mark = [];
  if (used > o.warnRatio * limitBytes) {
    const newest = kept.reduce((a, v) => (!a || v.created > a.created ? v : a), null);
    const candidates = kept.filter((v) => !v.delete_at && v !== newest).sort((a, b) => a.created - b.created);
    for (const v of candidates) {
      if (projected <= o.targetRatio * limitBytes) break;
      mark.push(v.id);
      projected -= v.size || 0;
    }
  }
  return { deleteNow: deleteNow.map((v) => v.id), mark, deleteAt: now + o.graceMs, used, projected };
}

// A new upload is refused when it would not fit (older videos may already be scheduled to go).
export const canStore = (usedBytes, incomingBytes, limitBytes) => usedBytes + incomingBytes <= limitBytes;
