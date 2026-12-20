// Progressive streak rule: day 1 of a streak needs 1 push-up, day 2 needs 2, day 3 needs 3...
// A day is "done" when the push-ups posted that day add up to at least that day's target.
// Miss a day, or fall short on a day that has ended, and the streak starts over at day 1.
//
// dayCounts: Map<dayNumber, totalPushups>   (dayNumber = days since epoch, see dayToNum)
// today:     dayNumber of the viewer's "today"
// rests:     Set<dayNumber> of days covered by a rest pass (sick day). A rest day keeps the streak alive
//            but adds nothing: the target does not go up and no key is earned.
export function computeStreak(dayCounts, today, rests = new Set()) {
  const days = [...dayCounts.keys(), ...rests];
  const restedToday = rests.has(today);
  if (!days.length) return { streak: 0, best: 0, doneToday: false, restedToday, todayCount: 0, todayTarget: 1, totalDays: 0 };
  let run = 0, best = 0, totalDays = 0;
  let todayTarget = 1, doneToday = false;
  for (let d = Math.min(...days); d <= today; d++) {
    const sum = dayCounts.get(d) || 0;
    const target = run + 1;
    if (d === today) {
      todayTarget = target;
      doneToday = sum >= target;
      if (doneToday) { run++; totalDays++; }
      // not done yet: the streak stays alive until the day ends
    } else if (sum >= target) { run++; totalDays++; }
    else if (!rests.has(d)) run = 0;
    best = Math.max(best, run);
  }
  return { streak: run, best, doneToday, restedToday, todayCount: dayCounts.get(today) || 0, todayTarget, totalDays };
}
