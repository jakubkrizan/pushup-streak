// Achievements pay a one-time reward the first time you reach them. Harder ones pay a lot more.
// kind: streak (best streak, days) | total (all approved push-ups) | day (most push-ups in one day)
//       quests (quests finished) | friends | groups.   id is unique; streak ids equal their day count (kept from the first release).
// Passes are capped (see rewards.js); extra ones pay gems instead. A "title" reward is shown next to your name.
// d = at: pages opened before the 35-achievement update still read the old field
const A = (id, kind, at, icon, name, text, reward) => ({ id, kind, at, d: at, icon, name, text, reward });
export const ACHIEVEMENTS = [
  A(1, 'streak', 1, 'flag', 'Day one', 'Finish your first day.', { keys: 1 }),
  A(2, 'streak', 2, 'bolt', 'Two in a row', 'Finish 2 days in a row.', { gems: 2 }),
  A(5, 'streak', 5, 'local_fire_department', 'Five-day run', 'Keep a 5 day streak.', { keys: 1, gems: 3 }),
  A(10, 'streak', 10, 'trending_up', 'Double digits', 'Keep a 10 day streak.', { keys: 1, passes: 1 }),
  A(20, 'streak', 20, 'timer', 'Twenty days', 'Keep a 20 day streak.', { keys: 1, gems: 12 }),
  A(30, 'streak', 30, 'calendar_month', 'One month', 'Keep a 30 day streak.', { keys: 3, gems: 15 }),
  A(50, 'streak', 50, 'military_tech', 'Fifty', 'Keep a 50 day streak.', { keys: 4, gems: 25, passes: 1 }),
  A(100, 'streak', 100, 'workspace_premium', 'The hundred', 'Keep a 100 day streak.', { keys: 8, gems: 80, passes: 1, title: 'Centurion' }),
  A(150, 'streak', 150, 'shield', 'Hundred and fifty', 'Keep a 150 day streak.', { keys: 10, gems: 100, passes: 1 }),
  A(200, 'streak', 200, 'rocket_launch', 'Two hundred', 'Keep a 200 day streak.', { keys: 12, gems: 140, passes: 2 }),
  A(250, 'streak', 250, 'diamond', 'Two fifty', 'Keep a 250 day streak.', { keys: 15, gems: 200, passes: 2 }),
  A(300, 'streak', 300, 'star', 'Three hundred', 'Keep a 300 day streak.', { keys: 20, gems: 280, passes: 2 }),
  A(366, 'streak', 366, 'emoji_events', 'A full year', 'Keep a 366 day streak, a leap year.', { keys: 30, gems: 500, passes: 3, title: 'Leap Year Legend' }),

  A(1001, 'total', 100, 'fitness_center', 'First hundred', 'Do 100 push-ups in total.', { keys: 1, gems: 5 }),
  A(1002, 'total', 250, 'fitness_center', 'Quarter thousand', 'Do 250 push-ups in total.', { keys: 1, gems: 10 }),
  A(1003, 'total', 500, 'fitness_center', 'Five hundred', 'Do 500 push-ups in total.', { keys: 2, gems: 20 }),
  A(1004, 'total', 1000, 'whatshot', 'One thousand', 'Do 1,000 push-ups in total.', { keys: 4, gems: 45, passes: 1 }),
  A(1005, 'total', 2500, 'whatshot', 'Twenty-five hundred', 'Do 2,500 push-ups in total.', { keys: 6, gems: 90, passes: 1 }),
  A(1006, 'total', 5000, 'stars', 'Five thousand', 'Do 5,000 push-ups in total.', { keys: 10, gems: 180, passes: 2 }),
  A(1007, 'total', 10000, 'stars', 'Ten thousand', 'Do 10,000 push-ups in total.', { keys: 20, gems: 400, passes: 3, title: 'Ten Thousand' }),

  A(2001, 'day', 25, 'speed', 'Big day', 'Do 25 push-ups in one day.', { gems: 6 }),
  A(2002, 'day', 50, 'speed', 'Huge day', 'Do 50 push-ups in one day.', { keys: 2, gems: 20 }),
  A(2003, 'day', 100, 'speed', 'A hundred in a day', 'Do 100 push-ups in one day. That is hard.', { keys: 6, gems: 90, passes: 1, title: 'Hundred in a Day' }),
  A(2004, 'day', 150, 'speed', 'A hundred and fifty in a day', 'Do 150 push-ups in one day.', { keys: 10, gems: 180, passes: 2 }),
  A(2005, 'day', 200, 'speed', 'Two hundred in a day', 'Do 200 push-ups in one day. Very few people will.', { keys: 18, gems: 350, passes: 3 }),

  A(3001, 'quests', 1, 'task_alt', 'First quest', 'Finish a daily quest.', { gems: 4 }),
  A(3002, 'quests', 10, 'task_alt', 'Quest runner', 'Finish 10 quests.', { keys: 1, gems: 12 }),
  A(3003, 'quests', 50, 'target', 'Quest hunter', 'Finish 50 quests.', { keys: 4, gems: 50, passes: 1 }),
  A(3004, 'quests', 100, 'target', 'Quest veteran', 'Finish 100 quests.', { keys: 8, gems: 110, passes: 1, title: 'Quest Master' }),
  A(3005, 'quests', 250, 'target', 'Quest legend', 'Finish 250 quests.', { keys: 16, gems: 300, passes: 2 }),

  A(4001, 'friends', 1, 'handshake', 'First friend', 'Connect with a friend.', { gems: 3 }),
  A(4002, 'friends', 5, 'diversity_3', 'Squad of five', 'Have 5 friends.', { keys: 1, gems: 12 }),
  A(4003, 'friends', 10, 'diversity_3', 'Big circle', 'Have 10 friends.', { keys: 3, gems: 40 }),

  A(5001, 'groups', 1, 'groups', 'Founding member', 'Make or join a group.', { gems: 5 }),
  A(5002, 'groups', 3, 'hub', 'In three circles', 'Be in 3 groups.', { keys: 2, gems: 20 }),
];
export const ACH_UNIT = { streak: 'day', total: 'push-up', day: 'push-up', quests: 'quest', friends: 'friend', groups: 'group' };
