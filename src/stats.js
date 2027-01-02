import { addDays } from "./health.js";

export function dateRange(endDate, days) {
  return Array.from({ length: days }, (_, index) => addDays(endDate, index - days + 1));
}

export function sumByDate(rows, userId, dates, pick) {
  const totals = new Map(dates.map((date) => [date, 0]));
  for (const row of rows) {
    if (row.user_id !== userId || !totals.has(row.local_date)) continue;
    totals.set(row.local_date, totals.get(row.local_date) + Number(pick(row) || 0));
  }
  return dates.map((date) => totals.get(date));
}

const countsTowardDay = (kind, dueDate, date) => kind === "daily" || (kind === "once" && dueDate === date);

// Today isn't settled yet, so its tasks come from the live completions instead of a day-result snapshot.
export function liveDayTasks(data, userId, date) {
  return (data.tasks || [])
    .filter((task) => countsTowardDay(task.kind, task.due_date, date)
      && (data.assignments || []).some((entry) => entry.task_id === task.id && entry.user_id === userId))
    .filter((task) => !(data.voids || []).some((entry) => entry.task_id === task.id && entry.user_id === userId && entry.local_date === date))
    .map((task) => ({ completed: (data.completions || []).some((entry) => entry.task_id === task.id
      && entry.user_id === userId && entry.local_date === date && entry.completed) }));
}

// Per day: { percent, done } of daily tasks plus one-time tasks due that day (voided ones skipped).
export function completionDetail(dayResults, userId, dates, today = null, liveTasks = null) {
  const byDate = new Map(dayResults.filter((row) => row.user_id === userId).map((row) => [row.local_date, row]));
  const percent = [];
  const done = [];
  const total = [];
  for (const date of dates) {
    const tasks = date === today && liveTasks ? liveTasks
      : (byDate.get(date)?.snapshot?.tasks || []).filter((task) => !task.voided && countsTowardDay(task.kind, task.due_date, date));
    const finished = tasks.filter((task) => task.completed).length;
    percent.push(tasks.length ? Math.round(100 * finished / tasks.length) : null);
    done.push(tasks.length ? finished : null);
    total.push(tasks.length ? tasks.length : null);
  }
  return { percent, done, total };
}

const isWeekly = (kind) => kind === "weekly" || kind === "x_per_week";
const isSunday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() === 0;

// Weekly tasks met vs due for weeks ending (Sunday) in `dates`, judged from that Sunday's snapshot.
// The week in progress counts too: tasks not met yet count as not met so far.
export function weeklyDetail(dayResults, data, userId, dates, today) {
  const byDate = new Map(dayResults.filter((row) => row.user_id === userId).map((row) => [row.local_date, row]));
  let met = 0;
  let total = 0;
  for (const date of dates) {
    if (date >= today || !isSunday(date)) continue;
    for (const task of byDate.get(date)?.snapshot?.tasks || []) {
      if (!isWeekly(task.kind) || task.voided) continue;
      total += 1;
      if (Number(task.week_count || 0) >= Number(task.target || 1)) met += 1;
    }
  }
  if (dates.includes(today)) {
    const monday = addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
    const thisWeek = (entry) => entry.user_id === userId && entry.local_date >= monday && entry.local_date <= today;
    for (const task of data.tasks || []) {
      if (!isWeekly(task.kind) || !(data.assignments || []).some((entry) => entry.task_id === task.id && entry.user_id === userId)) continue;
      if ((data.voids || []).some((entry) => entry.task_id === task.id && thisWeek(entry))) continue;
      const count = (data.completions || []).filter((entry) => entry.task_id === task.id && thisWeek(entry) && entry.completed)
        .reduce((sum, entry) => sum + Number(entry.times ?? 1), 0);
      total += 1;
      if (count >= Number(task.target || 1)) met += 1;
    }
  }
  return { met, total };
}

export function completionSeries(dayResults, userId, dates) {
  return completionDetail(dayResults, userId, dates).percent;
}

export function longestStreak(dayResults, userId, current = 0) {
  return Math.max(Number(current) || 0, ...dayResults.filter((row) => row.user_id === userId).map((row) => Number(row.streak) || 0));
}

// Sleep and screen time logged at the morning check-in are stored on the previous day's row
// but count toward the check-in day (migration 000021).
export const logDateFor = (metricId, date) => (metricId === "sleep" || metricId === "screen" ? addDays(date, -1) : date);

// Percent of the day's goal; null when either side is missing.
export function percentOfGoal(value, goal) {
  if (value == null || goal == null || Number(goal) <= 0) return null;
  return Math.round((100 * Number(value)) / Number(goal));
}

export function streakSeries(dayResults, userId, dates) {
  const byDate = new Map(dayResults.filter((row) => row.user_id === userId).map((row) => [row.local_date, row.streak]));
  return dates.map((date) => byDate.has(date) ? Number(byDate.get(date)) : null);
}

export function healthSeries(logs, dates, pick) {
  const byDate = new Map(logs.map((log) => [log.local_date, log]));
  return dates.map((date) => {
    const value = byDate.has(date) ? pick(byDate.get(date)) : null;
    return value == null ? null : Number(value);
  });
}

export function summarize(values) {
  const present = values.filter((value) => value != null);
  if (!present.length) return { count: 0, total: 0, average: null, min: null, max: null };
  const total = present.reduce((sum, value) => sum + value, 0);
  return { count: present.length, total, average: total / present.length, min: Math.min(...present), max: Math.max(...present) };
}

export function cumulative(values) {
  let total = 0;
  return values.map((value) => (total += value || 0));
}

// Keeps the saved order and visibility for known cards and appends any new cards.
export function resolveLayout(saved, ids) {
  const known = Array.isArray(saved) ? saved.filter((item) => ids.includes(item?.id)) : [];
  const unique = known.filter((item, index) => known.findIndex((other) => other.id === item.id) === index)
    .map((item) => ({ id: item.id, visible: item.visible !== false }));
  return [...unique, ...ids.filter((id) => !unique.some((item) => item.id === id)).map((id) => ({ id, visible: true }))];
}

// Prices are tuned against the daily reward: 10 coins + 1 per streak day (max 40), plus a
// weekly streak bonus of 50 per week (max 300): ~1,250 coins in a first perfect month and
// ~2,400 a month once the streak passes six weeks, so prices cost fewer days as streaks grow.
export function perfectDaysToEarn(price, streak = 0) {
  let total = 0;
  let days = 0;
  let current = Number(streak) || 0;
  while (total < price && days < 3650) {
    current += 1;
    days += 1;
    total += Math.min(10 + current, 40);
    if (current % 7 === 0) total += Math.min(50 * (current / 7), 300);
  }
  return days;
}

export function earnHint(price, streak = 0) {
  if (!Number.isFinite(price) || price <= 0) return "";
  const days = perfectDaysToEarn(price, streak);
  const span = days < 14 ? `${days} perfect day${days === 1 ? "" : "s"}`
    : days < 60 ? `${Math.round(days / 7)} weeks of perfect days` : `${Math.round(days / 30)} months of perfect days`;
  return `≈ ${span} from your current streak.`;
}
