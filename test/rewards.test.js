import { computeStreak } from '../streak.js';
import { rollPrize, PRIZES, TOTAL_WEIGHT, CHEST_COST, questsFor, QUEST_TIERS } from '../rewards.js';
import { ACHIEVEMENTS } from '../achievements.js';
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
ok(PRIZES.find((p) => p.id === 'pass').weight === 4, 'rest pass is a rare 4%');
ok(rollPrize(0).id === 'gems-s' && rollPrize(0.999999).id === 'title', 'edges of the wheel');
const N = 200000, tally = {};
let seed = 12345; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32);
for (let i = 0; i < N; i++) { const id = rollPrize(rnd()).id; tally[id] = (tally[id] || 0) + 1; }
for (const p of PRIZES) ok(Math.abs(tally[p.id] / N - p.weight / 100) < 0.01, `${p.id} frequency ~${p.weight}%`);

// one key opens a chest
ok(CHEST_COST === 1, 'a chest costs 1 key');
// daily quests: same for everyone, new every day, five tiers
const q1 = questsFor('2026-12-20'), q2 = questsFor('2026-12-20'), q3 = questsFor('2026-12-21');
ok(JSON.stringify(q1) === JSON.stringify(q2), 'quests are the same for everybody on a day');
let differ = 0; for (let d = 1; d <= 30; d++) if (questsFor('2026-12-' + String(d).padStart(2, '0')).map((x) => x.type).join() !== q1.map((x) => x.type).join()) differ++;
ok(differ >= 20, 'quests change from day to day');
ok(q1.length === 5 && q1.every((q, i) => q.tier === i + 1 && q.reps >= QUEST_TIERS[i].reps[0] && q.reps <= QUEST_TIERS[i].reps[1] && q.gems === (QUEST_TIERS[i].gems || 0) && q.keys === (QUEST_TIERS[i].keys || 0)), 'one quest per tier, reps and gems in range');
ok(q1.every((q) => q.id.startsWith('2026-12-20:')) && q3[0].id.startsWith('2026-12-21:'), 'quest ids carry the day');
// achievements
ok(new Set(ACHIEVEMENTS.map((a) => a.id)).size === ACHIEVEMENTS.length, 'achievement ids are unique');
ok(ACHIEVEMENTS.filter((a) => a.kind === 'streak').map((a) => a.id).join() === '1,2,5,10,20,30,50,100,150,200,250,300,366', 'the 13 streak achievements keep their old ids');
for (const kind of ['streak', 'total', 'day', 'quests']) {
  const l = ACHIEVEMENTS.filter((a) => a.kind === kind), value = (a) => (a.reward.keys || 0) * 5 + (a.reward.gems || 0) + (a.reward.passes || 0) * 12;
  ok(l.every((a, i) => i === 0 || (a.at > l[i - 1].at && (a.at <= 5 || value(a) >= value(l[i - 1])))), kind + ': harder achievements never pay less');
}

console.log(`rewards test: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
