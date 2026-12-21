// Reward rules. Pure functions, shared by the Worker and the tests.
//  - Every completed day earns 1 key. A chest costs CHEST_COST key (1).
//  - A chest is a roulette. Each prize's share of the wheel is its real chance.
//  - A rest pass (sick day) keeps the streak alive for one missed day. It is a rare slice of the wheel (4%).
//    The sure way to skip a day is to buy a day off in the shop with gems.
export const CHEST_COST = 1;
export const MAX_PASSES = 3;

export const PRIZES = [
  { id: 'gems-s', kind: 'gems', n: 2, weight: 37, label: '2 gems' },
  { id: 'gems-m', kind: 'gems', n: 5, weight: 22, label: '5 gems' },
  { id: 'key', kind: 'keys', n: 1, weight: 14, label: '1 key back' },
  { id: 'pass', kind: 'pass', n: 1, weight: 4, label: 'Rest pass' },
  { id: 'gems-l', kind: 'gems', n: 15, weight: 8, label: '15 gems' },
  { id: 'keys-3', kind: 'keys', n: 3, weight: 5, label: '3 keys' },
  { id: 'title', kind: 'title', n: 1, weight: 10, label: 'A title' },
];
// Collectible titles. A title is shown next to your name, and the one you wear has a power you can use once a day.
//   ease:  today's target is pct% lower (never below 1)          hard:  today's target is pct% higher, quest gems x mult, and +keys when you finish
//   magnet: quests you finish today pay pct% more gems            key / gems: a gift of n keys or gems
//   dare:  a free dare of n extra push-ups for a friend today
// 'ach' titles only come from achievements, the rest are on the wheel. Duplicates pay gems instead.
export const TITLE_INFO = {
  'Iron Elbows': { kind: 'ease', pct: 20, text: "Once a day: today's target is 20% lower." },
  'Straight Back': { kind: 'ease', pct: 30, text: "Once a day: today's target is 30% lower." },
  'Soft Landing': { kind: 'ease', pct: 40, text: "Once a day: today's target is 40% lower." },
  'Floor Scholar': { kind: 'magnet', pct: 50, text: 'Once a day: quests you finish today pay 50% more gems.' },
  'Gem Hoarder': { kind: 'magnet', pct: 100, text: 'Once a day: quests you finish today pay double gems.' },
  'Plank Whisperer': { kind: 'key', n: 1, text: 'Once a day: a free key.' },
  'Lucky Palms': { kind: 'gems', n: 12, text: 'Once a day: 12 free gems.' },
  'Rep Machine': { kind: 'hard', pct: 25, mult: 2, keys: 1, text: "Once a day: today's target is 25% higher, but quests pay double gems and finishing the day pays +1 key." },
  'Beast Mode': { kind: 'hard', pct: 50, mult: 3, keys: 2, text: "Once a day: today's target is 50% higher, but quests pay triple gems and finishing the day pays +2 keys." },
  'Sunrise Pusher': { kind: 'dare', n: 5, text: 'Once a day: dare a friend with 5 extra push-ups for free.' },
  'Night Owl': { kind: 'dare', n: 10, text: 'Once a day: dare a friend with 10 extra push-ups for free.' },
  'Chest Day Regular': { kind: 'dare', n: 15, text: 'Once a day: dare a friend with 15 extra push-ups for free.' },
  'Heavy Hitter': { kind: 'dare', n: 25, text: 'Once a day: dare a friend with 25 extra push-ups for free.' },
  'Centurion': { kind: 'dare', n: 30, ach: true, text: 'Once a day: dare a friend with 30 extra push-ups for free.' },
  'Hundred in a Day': { kind: 'hard', pct: 50, mult: 3, keys: 3, ach: true, text: "Once a day: today's target is 50% higher, but quests pay triple gems and finishing the day pays +3 keys." },
  'Leap Year Legend': { kind: 'key', n: 3, ach: true, text: 'Once a day: 3 free keys.' },
  'Quest Master': { kind: 'magnet', pct: 150, ach: true, text: 'Once a day: quests you finish today pay 2.5 times the gems.' },
  'Ten Thousand': { kind: 'ease', pct: 50, ach: true, text: "Once a day: today's target is 50% lower." },
};
export const TITLES = Object.keys(TITLE_INFO).filter((t) => !TITLE_INFO[t].ach); // the ones the wheel can give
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

// ---------- daily quests ----------
// Five quests a day (easy to brutal), the same for everyone, picked at random from the date. Each one is a push-up style
// filmed and posted like a normal video; a friend checks it; the gems are paid when it is accepted. Do them as often as you like
// (up to QUEST_CAP_PER_DAY paid ones a day, so one day's grind has an end).
export const QUEST_CAP_PER_DAY = 12;
// Five quests a day, easy to brutal. The two hardest pay keys, and those pay once a day each (no grinding keys).
export const QUEST_TIERS = [
  { tier: 1, label: 'Easy', gems: 10, reps: [8, 12] },
  { tier: 2, label: 'Medium', gems: 25, reps: [12, 18] },
  { tier: 3, label: 'Hard', gems: 50, reps: [15, 22] },
  { tier: 4, label: 'Extreme', keys: 2, reps: [20, 30] },
  { tier: 5, label: 'Brutal', keys: 5, reps: [40, 55] },
];
export const QUEST_TYPES = [
  { id: 'plain', tier: 1, name: 'Plain set', text: 'Normal push-ups, one set, chest nearly to the floor' },
  { id: 'wide', tier: 1, name: 'Wide grip', text: 'Wide-grip push-ups: hands well outside your shoulders' },
  { id: 'close', tier: 1, name: 'Close grip', text: 'Close-grip push-ups: hands just inside your shoulders' },
  { id: 'stagger', tier: 1, name: 'Staggered hands', text: 'One hand a palm further forward than the other. Swap sides halfway' },
  { id: 'slow', tier: 2, name: 'Slow reps', text: 'Slow reps: 3 seconds down, 1 second up' },
  { id: 'pause', tier: 2, name: 'Bottom pause', text: 'Pause for 2 seconds at the bottom of every rep' },
  { id: 'diamond', tier: 2, name: 'Diamond', text: 'Diamond push-ups: hands together under your chest' },
  { id: 'feet', tier: 3, name: 'Feet up', text: 'Feet up on a chair or a step' },
  { id: 'archer', tier: 3, name: 'Archer', text: 'Archer push-ups: shift your weight to one arm and keep the other arm straight, then switch' },
  { id: 'tempo', tier: 3, name: 'Slow and paused', text: '3 seconds down, 2 seconds pause at the bottom, then up' },
  { id: 'feetdiamond', tier: 4, name: 'Feet-up diamond', text: 'Diamond push-ups with your feet up on a chair or a step' },
  { id: 'feetslow', tier: 4, name: 'Feet-up slow', text: 'Feet up on a chair, 3 seconds down and 1 second up' },
  { id: 'archerslow', tier: 4, name: 'Slow archer', text: 'Archer push-ups, 3 seconds down on every rep' },
  { id: 'marathon', tier: 5, name: 'Marathon', text: 'Normal push-ups, one set, no resting on the floor' },
  { id: 'feetmarathon', tier: 5, name: 'Feet-up marathon', text: 'Feet up on a chair, one set, no resting on the floor' },
  { id: 'widemarathon', tier: 5, name: 'Wide marathon', text: 'Wide-grip push-ups, one set, no resting on the floor' },
];
function seeded(str) { // small deterministic random generator from a string
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) { h = Math.imul(h ^ str.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  return () => { h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
}
export function questsFor(day) {
  const rnd = seeded('quests:' + day);
  return QUEST_TIERS.map((t) => {
    const pool = QUEST_TYPES.filter((q) => q.tier === t.tier);
    const type = pool[Math.floor(rnd() * pool.length)];
    const reps = t.reps[0] + Math.floor(rnd() * (t.reps[1] - t.reps[0] + 1));
    return { id: `${day}:${type.id}`, type: type.id, tier: t.tier, label: t.label, name: type.name, text: type.text, reps, gems: t.gems || 0, keys: t.keys || 0 };
  });
}
