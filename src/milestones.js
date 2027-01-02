// Mirrors lifelock_private.streak_milestone in 20260101000010_lifelock_streak_milestones.sql.
export const STREAK_MILESTONES = [
  { streak: 3, xp: 15, coins: 10 },
  { streak: 5, xp: 20, coins: 15 },
  { streak: 10, xp: 30, coins: 20 },
  { streak: 30, xp: 75, coins: 50 },
  { streak: 50, xp: 100, coins: 75 },
  { streak: 100, xp: 200, coins: 150 },
  { streak: 200, xp: 300, coins: 200 },
  { streak: 365, xp: 500, coins: 365 },
];

export function milestoneAt(streak) {
  return STREAK_MILESTONES.find((milestone) => milestone.streak === streak)
    ?? (streak > 365 && streak % 100 === 0 ? { streak, xp: 300, coins: 200 } : null);
}

export function nextMilestone(streak) {
  const listed = STREAK_MILESTONES.find((milestone) => milestone.streak > streak);
  if (listed) return listed;
  return { streak: (Math.floor(Math.max(streak, 365) / 100) + 1) * 100, xp: 300, coins: 200 };
}

// Milestones reached in settled days the user hasn't been shown yet (newest first).
export function unseenMilestones(dayResults, userId, seen) {
  return dayResults.filter((row) => row.user_id === userId && row.snapshot?.milestone && !seen.has(row.local_date))
    .sort((a, b) => b.local_date.localeCompare(a.local_date));
}
