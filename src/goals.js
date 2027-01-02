import { addDays, formatDuration, monthStart } from "./health.js";
import { formatCups } from "./water.js";

// Mirrors supabase/migrations/20260101000004_lifelock_goals.sql; the server is authoritative.
export const DAILY_GOAL_XP = 10;
export const PERIOD_BONUS = { week: { xp: 50, coins: 25 }, month: { xp: 200, coins: 100 } };
export const PERIODS = [
  { id: "day", label: "Day" },
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
];

export const METRICS = [
  { id: "water", icon: "💧", label: "Water", color: "#38b6ff", atMost: false, today: true,
    column: "cups", goalColumn: "goal_cups", min: 1, max: 30 },
  { id: "steps", icon: "👟", label: "Steps", color: "#35c98f", atMost: false, today: true,
    column: "steps", goalColumn: "step_goal", min: 1000, max: 100000 },
  { id: "screen", icon: "📱", label: "Screen time", color: "#ff9f43", atMost: true,
    column: "screen_minutes", goalColumn: "screen_goal", min: 15, max: 1440 },
  { id: "sleep", icon: "😴", label: "Sleep", color: "#b084ff", atMost: false,
    column: "sleep_minutes", goalColumn: "sleep_goal", min: 60, max: 1440 },
];

export const metricById = (id) => METRICS.find((metric) => metric.id === id);

export function formatMetric(id, value) {
  if (value == null) return "—";
  if (id === "water") return `${formatCups(value)} ${Number(value) === 1 ? "cup" : "cups"}`;
  if (id === "steps") return Math.round(value).toLocaleString();
  return formatDuration(Math.round(value));
}

export function goalSentence(id, target) {
  if (id === "screen") return `${formatDuration(Math.round(target))} or less a day`;
  if (id === "sleep") return `${formatDuration(Math.round(target))}+ a night`;
  if (id === "steps") return `${Math.round(target).toLocaleString()} steps a day`;
  return `${formatMetric("water", target)} a day`;
}

export function weekStart(date) {
  const [year, month, day] = date.split("-").map(Number);
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
  return addDays(date, -((weekday + 6) % 7));
}

export function periodBounds(date, period) {
  if (period === "week") { const start = weekStart(date); return { start, end: addDays(start, 7) }; }
  if (period === "month") return { start: monthStart(date), end: monthStart(date, 1) };
  return { start: date, end: addDays(date, 1) };
}

// The most recent day that can be logged: today for water and steps, yesterday for the check-in.
export function latestDay(metric, today) {
  return metricById(metric).today ? today : addDays(today, -1);
}

// Check-ins log yesterday, so on the first day of a week/month they still show the previous one.
export function periodLabel(metric, period, today) {
  const anchor = latestDay(metric, today);
  if (anchor === today) return "";
  if (period === "day") return " (yesterday)";
  return periodBounds(anchor, period).start === periodBounds(today, period).start ? "" : ` (last ${period})`;
}

// Progress for one member, metric and period, computed like lifelock_private.goal_period:
// target = the day's goal (snapshot if logged, current goal otherwise) for every day of the
// period from the goal's start. `rows` are that member's water_logs or health_logs.
export function periodProgress({ metric, goal, rows, period, anchor }) {
  if (!goal) return null;
  const definition = metricById(metric);
  const daily = Number(goal.daily_target);
  const { start, end } = periodBounds(anchor, period);
  const from = period === "day" || !goal.started_on || goal.started_on < start ? start : goal.started_on;
  const byDate = new Map(rows.map((row) => [row.local_date, row]));
  let total = 0;
  let target = 0;
  let days = 0;
  let logged = 0;
  for (let day = from; day < end; day = addDays(day, 1)) {
    const row = byDate.get(day);
    const value = row?.[definition.column];
    const snapshot = row?.[definition.goalColumn];
    days += 1;
    target += snapshot == null ? daily : Number(snapshot);
    if (value != null) { logged += 1; total += Number(value); }
  }
  const met = days > 0 && (definition.atMost ? logged === days && total <= target : total >= target);
  const over = definition.atMost && total > target;
  // Weekly/monthly bonuses need the goal in place from the period's first day.
  const partial = period !== "day" && from > start;
  return { metric, period, start, end, total, target, days, logged, met, over, partial,
    bonus: met && !partial,
    fraction: target > 0 ? total / target : 0, remaining: Math.max(0, target - total) };
}

export function progressFor(data, userId, metric, period, today) {
  const goals = data.goals;
  const goal = goals?.targets.find((row) => row.user_id === userId && row.metric === metric);
  const rows = metric === "water"
    ? data.water.logs.filter((row) => row.user_id === userId)
    : (goals?.logs || []).filter((row) => row.user_id === userId);
  return periodProgress({ metric, goal, rows, period, anchor: latestDay(metric, today) });
}

export function progressText(progress) {
  const { metric, total, target, met, over, period, logged, days, partial } = progress;
  const definition = metricById(metric);
  const noBonus = partial ? " · bonus starts next " + period : "";
  if (definition.atMost) {
    if (over) return `${formatMetric(metric, total - target)} over`;
    if (met) return `✓ within the limit${noBonus}`;
    if (period === "day") return logged ? "✓ within the limit" : "not logged";
    return `${formatMetric(metric, target - total)} left · ${logged}/${days} days${noBonus}`;
  }
  if (met) return `✓ goal hit${noBonus}`;
  return `${formatMetric(metric, progress.remaining)} to go${noBonus}`;
}

export function dayHit(metric, row) {
  const definition = metricById(metric);
  const value = row?.[definition.column];
  const goal = row?.[definition.goalColumn];
  if (value == null || goal == null) return null;
  return definition.atMost ? Number(value) <= Number(goal) : Number(value) >= Number(goal);
}

const PERIOD_NAMES = { day: "daily", week: "weekly", month: "monthly" };

// Turns the server's `bonuses` list into a short toast message.
export function describeBonuses(bonuses = []) {
  return bonuses.filter((bonus) => bonus.period !== "day").map((bonus) => {
    const name = `${PERIOD_NAMES[bonus.period]} ${metricById(bonus.metric).label.toLowerCase()} goal`;
    const coins = Number(bonus.coins);
    return bonus.change === "earned"
      ? `🏆 ${name} complete! +${bonus.xp} XP${coins ? `, +${coins} coins` : ""}`
      : `${name} no longer met (${bonus.xp} XP${coins ? `, ${coins} coins` : ""})`;
  }).join(" · ");
}
