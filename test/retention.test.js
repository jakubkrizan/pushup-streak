import { planRetention, canStore } from '../retention.js';

let pass = 0, bad = 0;
const eq = (got, want, msg) => { JSON.stringify(got) === JSON.stringify(want) ? pass++ : (bad++, console.log('FAIL', msg, 'got', JSON.stringify(got), 'want', JSON.stringify(want))); };
const MB = 1048576, DAY = 864e5, NOW = 1_000_000_000_000;
const vid = (id, mb, ageDays, extra = {}) => ({ id, size: mb * MB, created: NOW - ageDays * DAY, delete_at: null, deleted: 0, ...extra });
const LIMIT = 100 * MB;

// plenty of space: nothing happens
eq(planRetention([vid(1, 10, 5), vid(2, 10, 1)], LIMIT, NOW), { deleteNow: [], mark: [], deleteAt: NOW + 2 * DAY, used: 20 * MB, projected: 20 * MB }, 'empty-ish store untouched');

// 90% full: schedule the oldest until under 70%; the newest video is never touched
const full = [vid(1, 30, 10), vid(2, 30, 6), vid(3, 20, 3), vid(4, 10, 0)];
let p = planRetention(full, LIMIT, NOW);
eq(p.mark, [1], 'oldest scheduled: 90 -> 60 MB projected, under the 70 MB target');
eq(planRetention([vid(1, 25, 10), vid(2, 25, 6), vid(3, 25, 3), vid(4, 25, 0)], LIMIT, NOW).mark, [1, 2], '100 MB: 75 is still over 70, so two oldest go');
eq(p.deleteNow, [], 'nothing deleted yet, warning period first');
eq(p.deleteAt, NOW + 2 * DAY, 'two days ahead');

// already scheduled videos count as "going away", so we do not schedule more
const scheduled = [vid(1, 30, 10, { delete_at: NOW + DAY }), vid(2, 30, 6, { delete_at: NOW + DAY }), vid(3, 20, 3), vid(4, 10, 0)];
eq(planRetention(scheduled, LIMIT, NOW).mark, [], 'no double scheduling');

// warning period over -> deleted now
const due = [vid(1, 30, 10, { delete_at: NOW - 1 }), vid(2, 30, 6, { delete_at: NOW + DAY }), vid(3, 20, 3), vid(4, 10, 0)];
eq(planRetention(due, LIMIT, NOW).deleteNow, [1], 'expired schedule is deleted');

// already-deleted rows are ignored
eq(planRetention([vid(1, 90, 9, { deleted: 1 }), vid(2, 5, 1)], LIMIT, NOW).mark, [], 'deleted rows do not count');

// a single huge video is never scheduled (it is the newest)
eq(planRetention([vid(1, 95, 0)], LIMIT, NOW).mark, [], 'newest video is protected');

// upload gate
eq(canStore(80 * MB, 15 * MB, LIMIT), true, 'fits');
eq(canStore(90 * MB, 15 * MB, LIMIT), false, 'does not fit');

console.log(`retention test: ${pass} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
