export function weekStart(date) {
  const [year, month, day] = date.split("-").map(Number);
  const value = new Date(Date.UTC(year, month - 1, day));
  const weekday = (value.getUTCDay() + 6) % 7;
  value.setUTCDate(value.getUTCDate() - weekday);
  return value.toISOString().slice(0, 10);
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
      label: latest?.completed ? "Completed" : task.due_date < localDate ? `Overdue since ${task.due_date}` : `Due ${task.due_date}`,
      canComplete: true,
    };
  }
  if (task.kind === "daily") {
    return { completed: Boolean(today?.completed), voided, label: "Daily", canComplete: true };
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
    }).filter((item) => item.show);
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
