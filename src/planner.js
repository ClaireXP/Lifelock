import { addDays } from "./health.js";
import { timeMinutes, weekStart } from "./task-model.js";

export const DAY_MINUTES = 1440;

export function localDay(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

// The local day of a stored UTC timestamp ("" when missing or invalid).
export function localDayOf(timestamp) {
  const date = timestamp ? new Date(timestamp) : null;
  return date && !Number.isNaN(date.getTime()) ? localDay(date) : "";
}

export function dateAt(day, minutes = 0) {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date, 0, minutes);
}

export function weekDays(day) {
  const start = weekStart(day);
  return Array.from({ length: 7 }, (_, index) => addDays(start, index));
}

// Monday-first weeks covering the whole month (4–6 rows).
export function monthMatrix(day) {
  const month = day.slice(0, 7);
  const weeks = [];
  let start = weekStart(`${month}-01`);
  do {
    weeks.push(weekDays(start));
    start = addDays(start, 7);
  } while (start.slice(0, 7) === month);
  return weeks;
}

export function shiftMonth(day, delta) {
  const [year, month, date] = day.split("-").map(Number);
  const target = new Date(Date.UTC(year, month - 1 + delta, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(date, last));
  return target.toISOString().slice(0, 10);
}

export function isAllDay(event) {
  return Boolean(event.start_date);
}

// All-day end dates are exclusive in Google Calendar; timed events are clipped to each local day.
export function eventsOn(events, day) {
  const start = dateAt(day).getTime();
  const end = dateAt(addDays(day, 1)).getTime();
  return events.filter((event) => {
    if (isAllDay(event)) return event.start_date <= day && (event.end_date || addDays(event.start_date, 1)) > day;
    const from = new Date(event.start_at).getTime();
    const to = Math.max(from + 1, new Date(event.end_at).getTime());
    return from < end && to > start;
  }).sort(compareEvents);
}

export function compareEvents(a, b) {
  if (isAllDay(a) !== isAllDay(b)) return isAllDay(a) ? -1 : 1;
  return (a.start_date || a.start_at).localeCompare(b.start_date || b.start_at) || a.title.localeCompare(b.title);
}

export function segmentOn(event, day) {
  const dayStart = dateAt(day).getTime();
  const from = Math.max(0, (new Date(event.start_at).getTime() - dayStart) / 60000);
  const to = Math.min(DAY_MINUTES, (new Date(event.end_at).getTime() - dayStart) / 60000);
  return { start: from, end: Math.max(to, from + 15) };
}

// Side-by-side columns for overlapping timed events: each item gets { column, columns }.
export function layoutTimed(items) {
  const sorted = [...items].sort((a, b) => a.start - b.start || b.end - a.end);
  const placed = [];
  let cluster = [];
  let clusterEnd = -Infinity;
  const finish = () => {
    const columns = Math.max(1, ...cluster.map((item) => item.column + 1));
    for (const item of cluster) item.columns = columns;
    cluster = [];
  };
  for (const item of sorted) {
    if (item.start >= clusterEnd && cluster.length) finish();
    const taken = new Set(cluster.filter((other) => other.end > item.start).map((other) => other.column));
    let column = 0;
    while (taken.has(column)) column += 1;
    const entry = { ...item, column };
    cluster.push(entry);
    placed.push(entry);
    clusterEnd = Math.max(clusterEnd, item.end);
  }
  if (cluster.length) finish();
  return placed;
}

// My tasks for one day. Past settled days use the saved snapshot so the calendar reflects what counted.
// Weekly tasks are listed on Sundays (when the week is checked); with { everyDay: true } they are listed
// on every day from today on, with this week's progress (checkable today).
export function tasksOn({ tasks, assignments, completions, voids, dayResults }, userId, day, today, { everyDay = false } = {}) {
  const result = dayResults.find((row) => row.user_id === userId && row.local_date === day);
  if (day < today && result?.snapshot?.tasks) {
    return result.snapshot.tasks
      .filter((item) => item.kind !== "weekly" && item.kind !== "x_per_week" || isSunday(day))
      .map((item) => withTime({ id: item.task_id, title: item.title, kind: item.kind, done: Boolean(item.completed),
        voided: Boolean(item.voided), target: item.target, count: item.week_count, live: false },
      tasks.find((task) => task.id === item.task_id))).sort(byDoneTime);
  }
  const mine = new Set(assignments.filter((entry) => entry.user_id === userId).map((entry) => entry.task_id));
  const doneOn = (task, date) => completions.some((entry) => entry.task_id === task.id && entry.user_id === userId
    && entry.local_date === date && entry.completed);
  return tasks.filter((task) => mine.has(task.id) && !task.deleted_at).flatMap((task) => {
    const voided = voids.some((entry) => entry.task_id === task.id && entry.user_id === userId && entry.local_date === day);
    if (task.kind === "once") {
      if (task.due_date !== day) return [];
      const latest = completions.filter((entry) => entry.task_id === task.id && entry.user_id === userId
        && entry.local_date <= (day < today ? day : today)).sort((a, b) => b.local_date.localeCompare(a.local_date))[0];
      return [withTime({ id: task.id, title: task.title, kind: task.kind, done: Boolean(latest?.completed), voided, live: day === today, task }, task)];
    }
    if (day < today) return [];
    if (task.kind === "daily") {
      return [withTime({ id: task.id, title: task.title, kind: task.kind, done: day === today && doneOn(task, day), voided,
        live: day === today, task }, task)];
    }
    if (!isSunday(day) && !everyDay) return [];
    const count = completions.filter((entry) => entry.task_id === task.id && entry.user_id === userId && entry.completed
      && entry.local_date >= weekStart(day) && entry.local_date <= day).reduce((sum, entry) => sum + (entry.times ?? 1), 0);
    return [{ id: task.id, title: task.title, kind: task.kind, done: count >= task.target, voided, target: task.target,
      count, live: day === today, task }];
  }).sort(byDoneTime);
}

// Only one-time and daily tasks can have a time; `time` is minutes after midnight.
function withTime(item, task) {
  const time = task && (task.kind === "once" || task.kind === "daily") ? timeMinutes(task.due_time) : null;
  return time == null ? item : { ...item, time };
}

function byDoneTime(a, b) {
  return Number(a.done) - Number(b.done) || (a.time ?? Infinity) - (b.time ?? Infinity) || a.title.localeCompare(b.title);
}

export function progressOf(items) {
  const counted = items.filter((item) => !item.voided);
  return { done: counted.filter((item) => item.done).length, total: counted.length };
}

export function dayOutcome(dayResults, userId, day) {
  return dayResults.find((row) => row.user_id === userId && row.local_date === day)?.outcome ?? null;
}

export function isSunday(day) {
  return new Date(`${day}T00:00:00Z`).getUTCDay() === 0;
}

export function isBirthday(event) {
  return /birthday|\bb[-']?day\b/i.test(event.title || "") || /^addressbook#contacts@/.test(event.calendar_id || "");
}

export function formatClock(minutes) {
  const date = new Date(2000, 0, 1, 0, minutes);
  return date.toLocaleTimeString(undefined, { hour: "numeric", minute: minutes % 60 ? "2-digit" : undefined });
}

export function relativeDays(day, today) {
  const diff = Math.round((dateAt(day) - dateAt(today)) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff === -1) return "Yesterday";
  return diff > 0 ? `In ${diff} days` : `${-diff} days ago`;
}
