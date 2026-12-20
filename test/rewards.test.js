import { computeStreak } from '../streak.js';
import { rollPrize, PRIZES, TOTAL_WEIGHT } from '../rewards.js';
let pass = 0, fail = 0;
const ok = (c, m) => { c ? pass++ : (fail++, console.log('FAIL', m)); };
const days = (o) => new Map(Object.entries(o).map(([d, n]) => [Number(d), n]));

// rest pass keeps the streak, does not raise the target
let s = computeStreak(days({ 1: 1, 2: 2, 4: 3 }), 4, new Set([3]));
ok(s.streak === 3 && s.doneToday && s.best === 3, 'rest day between: streak continues (day 4 needs 3, not 4)');
s = computeStreak(days({ 1: 1, 2: 2 }), 4, new Set([3]));
ok(s.streak === 2 && !s.doneToday && s.todayTarget === 3, 'rest day then today pending: target stays 3');
s = computeStreak(days({ 1: 1, 2: 2 }), 4, new Set());
ok(s.streak === 0 && s.todayTarget === 1, 'without a pass the missed day resets');
s = computeStreak(days({ 1: 1, 2: 2 }), 3, new Set([3]));
ok(s.restedToday && s.streak === 2 && s.todayTarget === 3 && !s.doneToday, 'resting today: flag set, streak alive');
s = computeStreak(days({ 1: 1, 2: 2 }), 5, new Set([3]));
ok(s.streak === 0, 'one pass covers one day only (day 4 missed)');
s = computeStreak(days({ 1: 1 }), 3, new Set([2, 3]));
ok(s.streak === 1 && s.restedToday, 'two passes in a row cover two days');
s = computeStreak(new Map(), 5, new Set([5]));
ok(s.streak === 0 && s.restedToday, 'pass with no history changes nothing');
s = computeStreak(days({ 1: 1, 2: 1 }), 2, new Set());
ok(s.streak === 1 && !s.doneToday, 'old behaviour unchanged: short day is not done');

// dares: extra push-ups raise one day's target only
s = computeStreak(days({ 1: 1, 2: 2 }), 3, new Set(), new Map([[3, 5]]));
ok(s.todayTarget === 8 && s.streak === 2, 'a +5 dare makes today need 3+5');
s = computeStreak(days({ 1: 1, 2: 2, 3: 8 }), 4, new Set(), new Map([[3, 5]]));
ok(s.streak === 3 && s.todayTarget === 4, 'after a dared day the target goes on as normal (not compounding)');
s = computeStreak(days({ 1: 1, 2: 2, 3: 7 }), 4, new Set(), new Map([[3, 5]]));
ok(s.streak === 0, 'finishing short of the dared target breaks the streak');

// roulette: shares of the wheel equal the real odds
ok(TOTAL_WEIGHT === 100, 'weights add up to 100');
ok(PRIZES.find((p) => p.id === 'pass').weight === 10, 'rest pass is 10%');
ok(rollPrize(0).id === 'gems-s' && rollPrize(0.999999).id === 'title', 'edges of the wheel');
const N = 200000, tally = {};
let seed = 12345; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
for (let i = 0; i < N; i++) { const id = rollPrize(rnd()).id; tally[id] = (tally[id] || 0) + 1; }
for (const p of PRIZES) ok(Math.abs(tally[p.id] / N - p.weight / 100) < 0.01, `${p.id} frequency ~${p.weight}%`);
console.log(`rewards test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
