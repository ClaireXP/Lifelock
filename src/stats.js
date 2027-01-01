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

export function completionSeries(dayResults, userId, dates) {
  const byDate = new Map(dayResults.filter((row) => row.user_id === userId).map((row) => [row.local_date, row]));
  return dates.map((date) => {
    const tasks = (byDate.get(date)?.snapshot?.tasks || [])
      .filter((task) => !task.voided && (task.kind === "daily" || (task.kind === "once" && task.due_date === date)));
    if (!tasks.length) return null;
    return Math.round(100 * tasks.filter((task) => task.completed).length / tasks.length);
  });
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
