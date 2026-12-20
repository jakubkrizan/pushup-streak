import { computeStreak } from '../streak.js';

let pass = 0, bad = 0;
const eq = (got, want, msg) => { JSON.stringify(got) === JSON.stringify(want) ? pass++ : (bad++, console.log('FAIL', msg, 'got', got, 'want', want)); };
const S = (obj, today) => computeStreak(new Map(Object.entries(obj).map(([d, c]) => [Number(d), c])), today);
const pick = (r) => [r.streak, r.todayTarget, r.doneToday];

// perfect progression 1,2,3,4 -> today (day 4) done, tomorrow needs 5
eq(pick(S({ 1: 1, 2: 2, 3: 3, 4: 4 }, 4)), [4, 4, true], 'day 1..4 all met');
// doing more than needed is fine
eq(pick(S({ 1: 10, 2: 10, 3: 10 }, 3)), [3, 3, true], 'overshoot ok');
// today not yet done: streak stays alive, today needs run+1
eq(pick(S({ 1: 1, 2: 2, 3: 3 }, 4)), [3, 4, false], 'today pending keeps streak alive');
// today partially done does not count yet
eq(pick(S({ 1: 1, 2: 2, 3: 3, 4: 3 }, 4)), [3, 4, false], '3 of 4 is not enough');
// several videos on one day add up
eq(pick(S({ 1: 1, 2: 2, 3: 1 + 2 }, 3)), [3, 3, true], 'two videos add up (1+2=3)');
// fell short on a finished day -> reset to start over
eq(pick(S({ 1: 1, 2: 2, 3: 2, 4: 1 }, 4)), [1, 1, true], 'short on day 3 resets; day 4 starts again at 1');
// missed a whole day -> reset
eq(pick(S({ 1: 1, 2: 2, 4: 1 }, 4)), [1, 1, true], 'missed day 3 resets');
eq(pick(S({ 1: 1, 2: 2 }, 5)), [0, 1, false], 'long gap: streak gone, next target 1');
// first day ever
eq(pick(S({}, 5)), [0, 1, false], 'no videos');
eq(pick(S({ 5: 1 }, 5)), [1, 1, true], 'day 1 = 1 push-up');
eq(pick(S({ 5: 0 }, 5)), [0, 1, false], 'zero push-ups does not count');
// best streak survives a reset
const r = S({ 1: 1, 2: 2, 3: 3, 4: 3, 5: 1 }, 5);
eq([r.streak, r.best], [1, 3], 'best remembers the 3-day run');

console.log(`streak test: ${pass} passed, ${bad} failed`);
process.exit(bad ? 1 : 0);
