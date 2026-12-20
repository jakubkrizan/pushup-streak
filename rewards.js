// Reward rules. Pure functions, shared by the Worker and the tests.
//  - Every completed day earns 1 key. A chest costs CHEST_COST keys.
//  - A chest is a roulette. Each prize's share of the wheel is its real chance.
//  - A rest pass (sick day) keeps the streak alive for one missed day. You can win it (10%)
//    or craft one for PASS_GEMS gems, so it is never pure luck.
export const CHEST_COST = 3;
export const PASS_GEMS = 12;
export const MAX_PASSES = 3;

export const PRIZES = [
  { id: 'gems-s', kind: 'gems', n: 2, weight: 34, label: '2 gems' },
  { id: 'gems-m', kind: 'gems', n: 5, weight: 22, label: '5 gems' },
  { id: 'key', kind: 'keys', n: 1, weight: 14, label: '1 key back' },
  { id: 'pass', kind: 'pass', n: 1, weight: 10, label: 'Rest pass' },
  { id: 'gems-l', kind: 'gems', n: 15, weight: 8, label: '15 gems' },
  { id: 'keys-3', kind: 'keys', n: 3, weight: 5, label: '3 keys' },
  { id: 'title', kind: 'title', n: 1, weight: 7, label: 'A title' },
];
// collectible titles: shown next to your name. Duplicates pay gems instead.
export const TITLES = ['Iron Elbows', 'Floor Scholar', 'Plank Whisperer', 'Rep Machine', 'Sunrise Pusher', 'Night Owl', 'Straight Back', 'Chest Day Regular'];
export const TITLE_DUPLICATE_GEMS = 8;
export const PASS_EXCESS_GEMS = 6; // a pass you cannot hold pays this many gems

export const TOTAL_WEIGHT = PRIZES.reduce((a, p) => a + p.weight, 0);

// r is a number in [0, 1)
export function rollPrize(r) {
  let x = r * TOTAL_WEIGHT;
  for (const p of PRIZES) { if (x < p.weight) return p; x -= p.weight; }
  return PRIZES[PRIZES.length - 1];
}

// ---------- gem shop: dare a friend ----------
// Extra push-ups are added to the friend's target for that one day. The bigger the dare, the more it costs.
export const EXTRA_DARES = [{ n: 5, cost: 10 }, { n: 10, cost: 25 }, { n: 25, cost: 70 }, { n: 50, cost: 150 }, { n: 100, cost: 350 }];
export const MAX_EXTRA_PER_DAY = 100;
// Video dares: the friend has to do it in the video they post that day, and the reviewer checks it.
export const CHALLENGES = [
  { id: 'say', text: 'Say out loud who dared you, before the first rep', cost: 5 },
  { id: 'wide', text: 'Wide-grip push-ups: hands well outside your shoulders', cost: 10 },
  { id: 'slow', text: 'Slow reps: 3 seconds down, 1 second up', cost: 15 },
  { id: 'pause', text: 'Pause for 2 seconds at the bottom of every rep', cost: 20 },
  { id: 'diamond', text: 'Diamond push-ups: hands together under your chest', cost: 25 },
  { id: 'feet', text: 'Feet up on a chair or a step', cost: 30 },
];
// someone who finishes a dare earns half of its price in gems
export const dareReward = (cost) => Math.floor(cost / 2);

// A day off bought straight from the shop: no push-ups today, streak kept. It is deliberately expensive,
// and every day off in the last 7 days (bought or from a pass) makes the next one cost more.
export const DAY_OFF_BASE = 100;
export const DAY_OFF_STEP = 50;
export const dayOffPrice = (restsLast7Days) => DAY_OFF_BASE + DAY_OFF_STEP * restsLast7Days;
