import { addDays } from "./health.js";
import { todayAgenda } from "./task-model.js";

// Mirrors lifelock_private.day_criteria / checked_in / score_user in
// supabase/migrations/20260101000018_lifelock_streak_tiers.sql and 000023; the server is authoritative.
export const CRITERIA = [
  { id: "water", icon: "💧", label: "Water" },
  { id: "steps", icon: "👟", label: "Steps" },
  { id: "screen", icon: "📱", label: "Screen time" },
  { id: "sleep", icon: "😴", label: "Sleep" },
  { id: "tasks", icon: "✅", label: "Tasks" },
];
export const STREAK_NEEDS = 3;
// Tasks must be one of the goals hit for the day to keep the streak.
export const keepsStreak = (criteria) => Boolean(criteria.tasks) && countHits(criteria) >= STREAK_NEEDS;
// Mirrors score_user in 20260101000023_lifelock_flat_streak_rewards.sql: 5/10/15 XP and coins for 3/4/5 goals.
export function tierReward(hits) {
  return hits < STREAK_NEEDS ? 0 : (hits - 2) * 5;
}

function goalsFor(data, userId) {
  const targets = data.goals?.targets || [];
  return Object.fromEntries(["water", "steps", "sleep", "screen"].map((metric) => {
    const row = targets.find((goal) => goal.user_id === userId && goal.metric === metric);
    return [metric, row ? Number(row.daily_target) : null];
  }));
}

const rowFor = (rows, userId, day) => (rows || []).find((row) => row.user_id === userId && row.local_date === day) || null;

// Sleep and screen time count toward the day of the morning check-in that logged them,
// which stores them on the previous day's log (migration 000021).
export function dayCriteria(data, userId, day, tasksMet) {
  const goals = goalsFor(data, userId);
  const health = rowFor(data.goals?.logs, userId, day);
  const night = rowFor(data.goals?.logs, userId, addDays(day, -1));
  const water = rowFor(data.water?.logs, userId, day);
  const num = (value) => (value == null ? null : Number(value));
  const waterGoal = num(water?.goal_cups) ?? goals.water;
  const stepGoal = num(health?.step_goal) ?? goals.steps;
  const sleepGoal = num(night?.sleep_goal) ?? goals.sleep;
  const screenGoal = num(night?.screen_goal) ?? goals.screen;
  return {
    water: waterGoal != null && Number(water?.cups || 0) >= waterGoal,
    steps: stepGoal != null && Number(health?.steps || 0) >= stepGoal,
    sleep: sleepGoal != null && night?.sleep_minutes != null && Number(night.sleep_minutes) >= sleepGoal,
    screen: screenGoal != null && night?.screen_minutes != null && Number(night.screen_minutes) <= screenGoal,
    tasks: Boolean(tasksMet),
  };
}

export const countHits = (criteria) => CRITERIA.filter((item) => criteria[item.id]).length;

export function checkedIn(data, userId, day) {
  const goals = goalsFor(data, userId);
  const health = rowFor(data.goals?.logs, userId, day);
  if (goals.sleep != null || goals.screen != null) {
    return Boolean(health) && (goals.sleep == null || health.sleep_minutes != null)
      && (goals.screen == null || health.screen_minutes != null);
  }
  return Boolean(health?.steps != null && health.steps_confirmed) || Boolean(rowFor(data.water?.logs, userId, day)?.confirmed);
}

// The settled streak plus today once today is already safe (the server adds it when the day settles).
export function liveStreak(data, userId, settled) {
  const base = Number(settled) || 0;
  try { return base + (todayCriteria(data, userId, data.state.local_date).safe ? 1 : 0); } catch { return base; }
}

// Today so far. Sleep and screen time come from this morning's check-in: "later" until it's done.
export function todayCriteria(data, userId, today) {
  const agenda = todayAgenda(data.tasks, data.assignments, userId, today, data.completions, data.voids);
  const required = agenda.filter((item) => item.required);
  const met = dayCriteria(data, userId, today, required.every((item) => item.done));
  const night = rowFor(data.goals?.logs, userId, addDays(today, -1));
  const logged = { sleep: night?.sleep_minutes != null, screen: night?.screen_minutes != null };
  const status = Object.fromEntries(CRITERIA.map(({ id }) =>
    [id, met[id] ? "met" : id in logged ? (logged[id] ? "missed" : "later") : "open"]));
  return { status, met: countHits(met), tasksMet: met.tasks, safe: keepsStreak(met), tasksLeft: required.filter((item) => !item.done).length };
}

// The latest day with a final score, plus yesterday if it's still waiting for its check-in.
export function streakDays(data, userId) {
  const mine = (data.dayResults || []).filter((row) => row.user_id === userId)
    .sort((a, b) => (a.local_date < b.local_date ? -1 : 1));
  const last = [...mine].reverse().find((row) => row.outcome !== "pending") || null;
  const yesterday = addDays(data.state.local_date, -1);
  const pendingRow = mine.find((row) => row.outcome === "pending" && row.local_date === yesterday);
  const pending = pendingRow ? {
    day: yesterday,
    hits: countHits(dayCriteria(data, userId, yesterday, pendingRow.snapshot?.tasks_met)),
    tasksMet: Boolean(pendingRow.snapshot?.tasks_met),
    checkedIn: checkedIn(data, userId, yesterday),
  } : null;
  return { last, pending, mini: last?.snapshot?.mini || {} };
}
