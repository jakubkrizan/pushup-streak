// Reward rules. Pure functions, shared by the Worker and the tests.
//  - Every completed day earns 1 key. A chest costs CHEST_COST keys.
//  - A chest is a roulette. Each prize's share of the wheel is its real chance.
//  - A rest pass (sick day) keeps the streak alive for one missed day. You can win it (10%)
//    or craft one for PASS_GEMS gems, so it is never pure luck.
export const CHEST_COST = 3;
export const PASS_GEMS = 12;
export const MAX_PASSES = 3;

export const PRIZES = [
  { id: 'gems-s', kind: 'gems', n: 2, weight: 40, label: '2 gems' },
  { id: 'gems-m', kind: 'gems', n: 5, weight: 25, label: '5 gems' },
  { id: 'key', kind: 'keys', n: 1, weight: 15, label: '1 key back' },
  { id: 'pass', kind: 'pass', n: 1, weight: 10, label: 'Rest pass' },
  { id: 'gems-l', kind: 'gems', n: 15, weight: 10, label: '15 gems' },
];
export const TOTAL_WEIGHT = PRIZES.reduce((a, p) => a + p.weight, 0);

// r is a number in [0, 1)
export function rollPrize(r) {
  let x = r * TOTAL_WEIGHT;
  for (const p of PRIZES) { if (x < p.weight) return p; x -= p.weight; }
  return PRIZES[PRIZES.length - 1];
}
