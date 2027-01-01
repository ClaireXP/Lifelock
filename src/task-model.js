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
    && entry.local_date >= weekStart(localDate) && entry.local_date <= localDate).length;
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

export function getPendingRequest(key) {
  const storageKey = `lifelock:request:${key}`;
  let request = sessionStorage.getItem(storageKey);
  if (!request) {
    request = crypto.randomUUID();
    sessionStorage.setItem(storageKey, request);
  }
  return { request, clear: () => sessionStorage.removeItem(storageKey) };
}
