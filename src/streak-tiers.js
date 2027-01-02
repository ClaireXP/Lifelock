import { addDays } from "./health.js";
import { todayAgenda } from "./task-model.js";

// Mirrors lifelock_private.day_criteria / checked_in / score_user in
// supabase/migrations/20260101000018_lifelock_streak_tiers.sql; the server is authoritative.
export const CRITERIA = [
  { id: "water", icon: "💧", label: "Water" },
  { id: "steps", icon: "👟", label: "Steps" },
  { id: "screen", icon: "📱", label: "Screen time" },
  { id: "sleep", icon: "😴", label: "Sleep" },
  { id: "tasks", icon: "✅", label: "Tasks" },
];
export const STREAK_NEEDS = 3;
export const TIER_SHARE = { 3: "⅓", 4: "⅔", 5: "full" };

export function tierReward(streak, hits) {
  if (hits < STREAK_NEEDS) return 0;
  let base = Math.min(10 + streak, 40);
  if (streak % 7 === 0) base += Math.min(50 * (streak / 7), 300);
  return Math.round(base * (hits - 2) / 3);
}

function goalsFor(data, userId) {
  const targets = data.goals?.targets || [];
  return Object.fromEntries(["water", "steps", "sleep", "screen"].map((metric) => {
    const row = targets.find((goal) => goal.user_id === userId && goal.metric === metric);
    return [metric, row ? Number(row.daily_target) : null];
  }));
}

const rowFor = (rows, userId, day) => (rows || []).find((row) => row.user_id === userId && row.local_date === day) || null;

export function dayCriteria(data, userId, day, tasksMet) {
  const goals = goalsFor(data, userId);
  const health = rowFor(data.goals?.logs, userId, day);
  const water = rowFor(data.water?.logs, userId, day);
  const num = (value) => (value == null ? null : Number(value));
  const waterGoal = num(water?.goal_cups) ?? goals.water;
  const stepGoal = num(health?.step_goal) ?? goals.steps;
  const sleepGoal = num(health?.sleep_goal) ?? goals.sleep;
  const screenGoal = num(health?.screen_goal) ?? goals.screen;
  return {
    water: waterGoal != null && Number(water?.cups || 0) >= waterGoal,
    steps: stepGoal != null && Number(health?.steps || 0) >= stepGoal,
    sleep: sleepGoal != null && health?.sleep_minutes != null && Number(health.sleep_minutes) >= sleepGoal,
    screen: screenGoal != null && health?.screen_minutes != null && Number(health.screen_minutes) <= screenGoal,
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

// Today so far. Sleep and screen time are logged in tomorrow's check-in, so they're "later".
export function todayCriteria(data, userId, today) {
  const agenda = todayAgenda(data.tasks, data.assignments, userId, today, data.completions, data.voids);
  const required = agenda.filter((item) => item.required);
  const met = dayCriteria(data, userId, today, required.every((item) => item.done));
  const status = Object.fromEntries(CRITERIA.map(({ id }) =>
    [id, met[id] ? "met" : id === "sleep" || id === "screen" ? "later" : "open"]));
  return { status, met: countHits(met), tasksLeft: required.filter((item) => !item.done).length };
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
    checkedIn: checkedIn(data, userId, yesterday),
  } : null;
  return { last, pending, mini: last?.snapshot?.mini || {} };
}
