// Achievements unlock from your best streak (in days). Each pays a one-time reward.
// Rewards grow with the milestone. Passes are capped (see rewards.js); extra ones pay gems instead.
export const ACHIEVEMENTS = [
  { d: 1, icon: 'flag', name: 'Day one', text: 'Finish your first day.', reward: { keys: 1 } },
  { d: 2, icon: 'bolt', name: 'Two in a row', text: 'Finish 2 days in a row.', reward: { gems: 2 } },
  { d: 5, icon: 'local_fire_department', name: 'Five-day run', text: 'Keep a 5 day streak.', reward: { keys: 1, gems: 3 } },
  { d: 10, icon: 'trending_up', name: 'Double digits', text: 'Keep a 10 day streak.', reward: { keys: 1, passes: 1 } },
  { d: 20, icon: 'timer', name: 'Twenty days', text: 'Keep a 20 day streak.', reward: { gems: 10 } },
  { d: 30, icon: 'calendar_month', name: 'One month', text: 'Keep a 30 day streak.', reward: { keys: 2, gems: 8 } },
  { d: 50, icon: 'military_tech', name: 'Fifty', text: 'Keep a 50 day streak.', reward: { keys: 3, passes: 1 } },
  { d: 100, icon: 'workspace_premium', name: 'The hundred', text: 'Keep a 100 day streak.', reward: { keys: 5, gems: 25, passes: 1 } },
  { d: 150, icon: 'shield', name: 'Hundred and fifty', text: 'Keep a 150 day streak.', reward: { keys: 5, gems: 30 } },
  { d: 200, icon: 'rocket_launch', name: 'Two hundred', text: 'Keep a 200 day streak.', reward: { keys: 6, gems: 40, passes: 1 } },
  { d: 250, icon: 'diamond', name: 'Two fifty', text: 'Keep a 250 day streak.', reward: { keys: 8, gems: 50 } },
  { d: 300, icon: 'star', name: 'Three hundred', text: 'Keep a 300 day streak.', reward: { keys: 10, gems: 60, passes: 1 } },
  { d: 366, icon: 'emoji_events', name: 'A full year', text: 'Keep a 366 day streak, a leap year.', reward: { keys: 15, gems: 100, passes: 2 } },
];
