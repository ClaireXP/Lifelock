export function weekStart(date) {
  const [year, month, day] = date.split("-").map(Number);
  const value = new Date(Date.UTC(year, month - 1, day));
  const weekday = (value.getUTCDay() + 6) % 7;
  value.setUTCDate(value.getUTCDate() - weekday);
  return value.toISOString().slice(0, 10);
}

// "HH:MM[:SS]" → minutes after midnight, or null for tasks without a time.
export function timeMinutes(value) {
  if (!value) return null;
  const [hours, minutes] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

export function clockLabel(value) {
  const minutes = typeof value === "number" ? value : timeMinutes(value);
  if (minutes == null) return "";
  return new Date(2000, 0, 1, 0, minutes)
    .toLocaleTimeString(undefined, { hour: "numeric", minute: minutes % 60 ? "2-digit" : undefined });
}

// Untimed tasks are due at the end of their day, so "remind me at 8 PM" is stored as 240 minutes before midnight.
export function leadToClockValue(lead) {
  if (!Number.isInteger(lead) || lead < 1 || lead > 1440) return "";
  const minutes = 1440 - lead;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

export function clockValueToLead(value) {
  const minutes = timeMinutes(value);
  return minutes == null || Number.isNaN(minutes) ? null : 1440 - minutes;
}

// Tasks with a time first (earliest first); stable otherwise.
export function byTime(a, b) {
  const x = timeMinutes(a.due_time);
  const y = timeMinutes(b.due_time);
  return (x ?? Infinity) - (y ?? Infinity) || 0;
}

function dueText(task, localDate) {
  const at = task.due_time ? ` at ${clockLabel(task.due_time)}` : "";
  const diff = Math.round((Date.parse(`${task.due_date}T00:00:00Z`) - Date.parse(`${localDate}T00:00:00Z`)) / 86400000);
  const day = diff === 0 ? "today" : diff === 1 ? "tomorrow" : task.due_date;
  return `Due ${day}${at}`;
}

export function taskStatus(task, userId, localDate, completions, voids) {
  const relevant = completions.filter((entry) => entry.task_id === task.id && entry.user_id === userId);
  const today = relevant.find((entry) => entry.local_date === localDate);
  const voided = voids.some((entry) => entry.task_id === task.id
    && entry.user_id === userId && entry.local_date === localDate);
  if (task.kind === "once") {
    const latest = relevant.filter((entry) => entry.local_date <= localDate)
      .sort((a, b) => b.local_date.localeCompare(a.local_date))[0];
    return {
      completed: Boolean(latest?.completed), voided,
      label: latest?.completed ? "Completed" : task.due_date < localDate ? `Overdue since ${task.due_date}` : dueText(task, localDate),
      canComplete: true,
    };
  }
  if (task.kind === "daily") {
    return { completed: Boolean(today?.completed), voided,
      label: task.due_time ? `Daily at ${clockLabel(task.due_time)}` : "Daily", canComplete: true };
  }
  const count = relevant.filter((entry) => entry.completed
    && entry.local_date >= weekStart(localDate) && entry.local_date <= localDate)
    .reduce((sum, entry) => sum + (entry.times ?? 1), 0);
  if (task.kind === "x_per_week") {
    // Several times a week: a +/− counter; it's "done" once the week's target is reached.
    return { completed: count >= task.target, voided, count, target: task.target,
      label: `${count}/${task.target} this week · due Sunday`, canComplete: count < task.target };
  }
  return {
    completed: Boolean(today?.completed), voided,
    label: `${count}/${task.target} this week · due Sunday`,
    canComplete: count < task.target || Boolean(today?.completed),
  };
}

export function todayAgenda(tasks, assignments, userId, localDate, completions, voids) {
  const sunday = new Date(`${localDate}T00:00:00Z`).getUTCDay() === 0;
  return tasks.filter((task) => assignments.some((entry) => entry.task_id === task.id && entry.user_id === userId))
    .map((task) => {
      const status = taskStatus(task, userId, localDate, completions, voids);
      const weekly = task.kind === "weekly" || task.kind === "x_per_week";
      const done = status.completed || status.voided || (weekly && !status.canComplete);
      const completedToday = completions.some((entry) => entry.task_id === task.id && entry.user_id === userId
        && entry.local_date === localDate && entry.completed);
      let show;
      let required;
      if (task.kind === "daily") show = required = true;
      else if (task.kind === "once") {
        required = task.due_date <= localDate && !status.completed;
        show = required || task.due_date === localDate || completedToday;
      } else {
        show = true;
        required = sunday;
      }
      return { task, status, done, show, required };
    }).filter((item) => item.show).sort((a, b) => byTime(a.task, b.task));
}

export const isWeeklyKind = (task) => task.kind === "weekly" || task.kind === "x_per_week";

// Home's Today list: day-by-day tasks first, weekly ones in their own "This week" group.
export function splitAgenda(agenda) {
  return { day: agenda.filter((item) => !isWeeklyKind(item.task)), week: agenda.filter((item) => isWeeklyKind(item.task)) };
}

// "YYYY-MM-DD" in a member's time zone (each member's "today" follows their own zone).
export function localDateIn(timezone, now = new Date()) {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  } catch {
    return new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  }
}

// The completion row in effect for a member's copy of a task today (one-time tasks stay done).
export function currentCompletion(task, userId, localDate, completions) {
  const rows = completions.filter((entry) => entry.task_id === task.id && entry.user_id === userId);
  if (task.kind === "once") {
    return rows.filter((entry) => entry.local_date <= localDate).sort((a, b) => b.local_date.localeCompare(a.local_date))[0] || null;
  }
  return rows.find((entry) => entry.local_date === localDate) || null;
}

// Groups tasks for the Tasks tab. One-time tasks split into overdue and upcoming (by due day).
// archived lists everything finished in the last 7 days (today included), by the day it was done:
// a one-time task once every owner in view has completed it (it leaves the upcoming/overdue lists),
// and each day a daily or weekly task was checked off (those also stay in their own sections).
// Each archived item is { task, userId, times, recurring }; userId is null for one-time tasks.
export function taskSections(tasks, { today, ownersFor, dateFor, completions }) {
  const sorted = (list) => list.sort(byTime);
  const byDay = (entries, descending, wrap) => [...entries.reduce((map, [day, item]) => {
    if (!map.has(day)) map.set(day, []);
    map.get(day).push(item);
    return map;
  }, new Map())].sort(([a], [b]) => (descending ? b.localeCompare(a) : a.localeCompare(b)))
    .map(([day, list]) => wrap(day, list));
  const archiveFrom = addDaysIso(today, -6);
  const overdue = [];
  const upcoming = [];
  const archived = [];
  for (const task of tasks) {
    const owners = ownersFor(task);
    if (task.kind !== "once") {
      for (const row of completions) {
        if (row.task_id !== task.id || !row.completed || !owners.includes(row.user_id)) continue;
        if (row.local_date < archiveFrom || row.local_date > dateFor(row.user_id)) continue;
        archived.push([row.local_date, { task, userId: row.user_id, times: row.times || 1, recurring: true }]);
      }
      continue;
    }
    const rows = owners.map((id) => currentCompletion(task, id, dateFor(id), completions));
    if (owners.length && rows.every((row) => row?.completed)) {
      const doneOn = rows.map((row) => row.local_date).sort().at(-1);
      if (doneOn >= archiveFrom) archived.push([doneOn, { task, userId: null, times: 1, recurring: false }]);
    } else if (task.due_date < today) overdue.push(task);
    else upcoming.push([task.due_date, task]);
  }
  return {
    overdue: overdue.sort((a, b) => a.due_date.localeCompare(b.due_date) || byTime(a, b)),
    daily: sorted(tasks.filter((task) => task.kind === "daily")),
    weekly: sorted(tasks.filter(isWeeklyKind)),
    upcoming: byDay(upcoming, false, (day, list) => ({ day, tasks: sorted(list) })),
    archived: byDay(archived, true, (day, list) => ({ day,
      items: list.sort((a, b) => Number(a.recurring) - Number(b.recurring) || byTime(a.task, b.task)
        || String(a.task.title).localeCompare(String(b.task.title))) })),
  };
}

function addDaysIso(day, count) {
  const value = new Date(`${day}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + count);
  return value.toISOString().slice(0, 10);
}

// "done by Dylan" / "done together" when someone other than the assignee (also) did it.
export function doneByLabel(row, ownerId, nameFor) {
  const doers = row?.completed ? row.done_by || [] : [];
  if (!doers.length || (doers.length === 1 && doers[0] === ownerId)) return "";
  if (doers.length > 1) return "done together";
  const who = nameFor(doers[0]);
  return `done by ${who === "You" ? "you" : who}`;
}

export function getPendingRequest(key) {
  const storageKey = `lifelock:request:${key}`;
  let request = sessionStorage.getItem(storageKey);
  if (!request) {
    request = crypto.randomUUID();
    sessionStorage.setItem(storageKey, request);
  }
  return { request, clear: () => sessionStorage.removeItem(storageKey) };
}
