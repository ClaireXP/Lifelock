import { byTime, clockLabel, getPendingRequest, taskStatus } from "./task-model.js";
import { button, element, errorMessage } from "./ui.js";
import { reminderControl } from "./reminder-ui.js";
import { confirmSheet, createSheet } from "./sheet.js";
import { isWaterTask, openWaterSheet, waterLabel, waterToggle } from "./water-ui.js";
import { isStepsTask, openStepsSheet, stepsLabel, stepsToggle } from "./steps-ui.js";
import { kudosOpportunities, openKudosSheet } from "./kudos-ui.js";
import { VOID_PRICE } from "./shop-ui.js";

const KIND_LABELS = { daily: "Daily", weekly: "Weekly", x_per_week: "Several times a week", once: "One-time" };

export function canEdit(task, userId) {
  return task.visibility === "shared" || task.created_by === userId;
}

export function completionToggle(store, task, status) {
  const { data, user } = store;
  const mine = data.assignments.some((entry) => entry.task_id === task.id && entry.user_id === user.id);
  if (mine && !status.voided && isWaterTask(store, task)) return waterToggle(store, task);
  if (mine && !status.voided && isStepsTask(store, task)) return stepsToggle(store, task);
  const check = element("input", { type: "checkbox", className: "check", "aria-label": `Complete ${task.title}` });
  check.checked = status.completed;
  check.disabled = !mine || status.voided || (!status.canComplete && !status.completed);
  check.addEventListener("change", async () => {
    check.disabled = true;
    const result = await store.mutate("set_completion", {
      p_task_id: task.id, p_completed: check.checked, p_local_date: data.state.local_date,
    }, check.checked ? `Nice! “${task.title}” done.` : "Task unchecked.");
    if (!result) { check.checked = !check.checked; check.disabled = false; }
  });
  return check;
}

export function openTaskForm(store, task = null, defaults = {}) {
  const { data, user, supabase, notify } = store;
  const sheet = createSheet(task ? "Edit task" : "New task");
  const title = element("input", { type: "text", required: "", maxlength: 200, placeholder: "e.g. Take a walk" });
  const details = element("textarea", { maxlength: 4000, rows: 2, placeholder: "Optional" });
  const kind = element("select", {}, ...Object.entries(KIND_LABELS).map(([value, label]) =>
    element("option", { value }, label)));
  const target = element("input", { type: "number", min: 2, max: 7, step: 1, value: 3 });
  const dueDate = element("input", { type: "date", value: data.state?.local_date || "" });
  const dueTime = element("input", { type: "time", step: 300, "aria-label": "Time (optional)" });
  const clearTime = element("button", { type: "button", className: "link-button", onClick: () => { dueTime.value = ""; syncClear(); } }, "Clear");
  const syncClear = () => { clearTime.hidden = !dueTime.value; };
  dueTime.addEventListener("input", syncClear);
  const ownerOnly = element("input", { type: "checkbox" });
  const targetLabel = element("label", {}, "Times per week", target);
  const dateLabel = element("label", {}, "Due date", dueDate);
  const timeLabel = element("div", { className: "field" },
    element("label", {}, "Time (optional)", dueTime),
    element("div", { className: "field-foot" },
      element("span", { className: "muted tiny" }, "Reminds you before this time and shows it on your calendar."), clearTime));
  const selected = task
    ? data.assignments.filter((entry) => entry.task_id === task.id).map((entry) => entry.user_id)
    : [user.id];
  const assignees = element("div", { className: "chips" }, ...data.profiles.map((profile) => {
    const input = element("input", { type: "checkbox", value: profile.id });
    input.checked = selected.includes(profile.id);
    return element("label", { className: "chip-toggle" }, input, element("span", {}, store.nameFor(profile.id)));
  }));
  if (data.profiles.length < 2) {
    assignees.append(element("p", { className: "muted small" }, "Your partner can be assigned after their first sign-in."));
  }
  if (task) {
    title.value = task.title;
    details.value = task.details;
    kind.value = task.kind;
    target.value = String(task.kind === "x_per_week" ? task.target : 3);
    dueDate.value = task.due_date || "";
    dueTime.value = task.due_time ? task.due_time.slice(0, 5) : "";
    ownerOnly.checked = task.visibility === "owner";
  } else {
    if (defaults.kind) kind.value = defaults.kind;
    if (defaults.dueDate) dueDate.value = defaults.dueDate;
    if (defaults.dueTime) dueTime.value = defaults.dueTime;
  }
  const update = () => {
    targetLabel.hidden = kind.value !== "x_per_week";
    dateLabel.hidden = kind.value !== "once";
    timeLabel.hidden = kind.value !== "once" && kind.value !== "daily";
    target.required = kind.value === "x_per_week";
    dueDate.required = kind.value === "once";
    // Hidden fields must not block submit (daily tasks are stored with target 1, below the weekly minimum).
    target.disabled = kind.value !== "x_per_week";
    dueDate.disabled = kind.value !== "once";
    dueTime.disabled = timeLabel.hidden;
    syncClear();
  };
  kind.addEventListener("change", update);
  update();
  const submit = element("button", { className: "button", type: "submit" }, task ? "Save changes" : "Add task");
  const form = element("form", { className: "stack" },
    element("label", {}, "Title", title),
    element("label", {}, "Repeats", kind), targetLabel, dateLabel, timeLabel,
    element("fieldset", {}, element("legend", {}, "Who's doing it?"), assignees),
    element("details", { className: "more" }, element("summary", {}, "More options"),
      element("div", { className: "stack" },
        element("label", {}, "Notes", details),
        element("label", { className: "checkbox-label" }, ownerOnly, "Only the creator can edit this task"))),
    submit);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const chosen = [...assignees.querySelectorAll("input:checked")].map((input) => input.value);
    if (!chosen.length) { notify("Choose at least one person.", true); return; }
    submit.disabled = true;
    try {
      const { error } = await supabase.rpc("save_task", {
        p_task_id: task?.id ?? null,
        p_title: title.value,
        p_details: details.value,
        p_kind: kind.value,
        p_target: kind.value === "x_per_week" ? Number(target.value) : 1,
        p_due_date: kind.value === "once" ? dueDate.value : null,
        p_visibility: ownerOnly.checked ? "owner" : "shared",
        p_assignees: chosen,
        p_due_time: (kind.value === "once" || kind.value === "daily") && dueTime.value ? dueTime.value : null,
      });
      if (error) throw error;
      notify(task ? "Task updated." : "Task added.");
      sheet.close();
      try { await store.refresh(); } catch (error) { notify(`Saved, but refresh failed: ${errorMessage(error)}`, true); }
    } catch (error) { notify(errorMessage(error), true); }
    finally { submit.disabled = false; }
  });
  sheet.body.append(form);
  sheet.open();
  title.focus();
}

function deleteForm(store, task, sheet) {
  const { supabase, notify } = store;
  const password = element("input", { type: "password", required: "", autocomplete: "current-password",
    placeholder: "Admin password", "aria-label": "Admin password" });
  const submit = element("button", { type: "submit", className: "button danger" }, "Confirm delete");
  const form = element("form", { className: "stack danger-zone" },
    element("p", { className: "muted small" }, "Deleting needs the admin password. History and rewards already earned are kept."),
    password, submit);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const { data, error } = await supabase.rpc("delete_task", { p_task_id: task.id, p_password: password.value });
      password.value = "";
      if (error) throw error;
      if (!data?.deleted) {
        throw new Error(data?.reason === "rate_limited"
          ? `Too many attempts. Try again in ${data.retry_after_seconds} seconds.`
          : "Incorrect admin password or admin password is not configured.");
      }
      notify("Task deleted.");
      sheet.close();
      try { await store.refresh(); } catch (error) { notify(`Deleted, but refresh failed: ${errorMessage(error)}`, true); }
    } catch (error) { notify(errorMessage(error), true); }
    finally { submit.disabled = false; }
  });
  return form;
}

export function taskLabel(store, task, status) {
  if (status.voided) return "🛡️ Voided today";
  if (isWaterTask(store, task)) return `💧 ${waterLabel(store)}`;
  return isStepsTask(store, task) ? `👟 ${stepsLabel(store)}` : status.label;
}

export function openTaskActions(store, task) {
  const { data, user, supabase, notify } = store;
  const sheet = createSheet(task.title);
  const assigned = data.assignments.filter((entry) => entry.task_id === task.id).map((entry) => entry.user_id);
  const mine = assigned.includes(user.id);
  const status = taskStatus(task, user.id, data.state.local_date, data.completions, data.voids);
  const sunday = new Date(`${data.state.local_date}T00:00:00Z`).getUTCDay() === 0;
  const voidRelevant = task.kind === "daily" || (task.kind === "once" && task.due_date === data.state.local_date)
    || ((task.kind === "weekly" || task.kind === "x_per_week") && sunday && status.canComplete);
  const actions = element("div", { className: "action-list" });
  const canToggle = mine && !status.voided && !isWaterTask(store, task) && !isStepsTask(store, task)
    && (status.canComplete || status.completed);
  if (canToggle) {
    actions.append(button(status.completed ? "↩️  Mark not done" : "✅  Mark complete", async () => {
      const result = await store.mutate("set_completion", {
        p_task_id: task.id, p_completed: !status.completed, p_local_date: data.state.local_date,
      }, status.completed ? "Task unchecked." : `Nice! “${task.title}” done.`);
      if (result) sheet.close();
    }, "action-row"));
  }
  for (const item of kudosOpportunities(data, user.id).filter((entry) => entry.task.id === task.id)) {
    actions.append(button(`👏  Give ${store.nameFor(item.userId)} kudos`, () => { sheet.close(); openKudosSheet(store, item); }, "action-row"));
  }
  if (mine && isWaterTask(store, task)) {
    actions.append(button("💧  Log water", () => { sheet.close(); openWaterSheet(store); }, "action-row"));
  }
  if (mine && isStepsTask(store, task)) {
    actions.append(button("👟  Log steps", () => { sheet.close(); openStepsSheet(store); }, "action-row"));
  }
  if (canEdit(task, user.id)) {
    actions.append(button("✏️  Edit task", () => { sheet.close(); openTaskForm(store, task); }, "action-row"));
  }
  if (mine && !status.voided && !status.completed && voidRelevant) {
    actions.append(button(`🛡️  Void for today · ${VOID_PRICE} coins`, async () => {
      if (!await confirmSheet("Void this task?", `Spend ${VOID_PRICE} coins so “${task.title}” doesn't count today. Your streak stays safe.`, `Spend ${VOID_PRICE} coins`)) return;
      const request = getPendingRequest(`void:${user.id}:${task.id}:${data.state.local_date}`);
      const result = await store.mutate("void_task", { p_task_id: task.id, p_request_id: request.request,
        p_local_date: data.state.local_date }, "Task voided for today.", request);
      if (result) sheet.close();
    }, "action-row"));
  }
  const deleteButton = button("🗑️  Delete task", () => {
    deleteButton.replaceWith(deleteForm(store, task, sheet));
    sheet.body.querySelector('input[type="password"]')?.focus();
  }, "action-row danger-text");
  actions.append(deleteButton);
  sheet.body.append(...[
    element("p", { className: "muted small" },
      `${KIND_LABELS[task.kind]}${task.kind === "x_per_week" ? ` (${task.target}×)` : ""}${task.due_time ? ` · ${clockLabel(task.due_time)}` : ""} · ${assigned.map(store.nameFor).join(" & ")}${task.visibility === "owner" ? " · only the creator can edit" : ""}`),
    task.details ? element("p", { className: "task-notes" }, task.details) : null,
    actions,
    mine ? reminderControl(supabase, user.id, { kind: "task", taskId: task.id, dueTime: task.due_time }, notify) : null,
  ].filter(Boolean));
  sheet.open();
}

export function taskRow(store, task, { showMeta = true } = {}) {
  const { data, user } = store;
  const assigned = data.assignments.filter((entry) => entry.task_id === task.id).map((entry) => entry.user_id);
  const mine = assigned.includes(user.id);
  const status = taskStatus(task, user.id, data.state.local_date, data.completions, data.voids);
  const meta = mine ? taskLabel(store, task, status) : `${assigned.map(store.nameFor).join(" & ")}'s task`;
  const more = element("button", { type: "button", className: "icon-button",
    "aria-label": `More actions for ${task.title}`, onClick: () => openTaskActions(store, task) }, "⋯");
  return element("article", { className: `task${status.completed ? " done" : ""}` },
    completionToggle(store, task, status),
    element("div", { className: "task-body" },
      element("strong", {}, task.title),
      showMeta ? element("span", { className: "muted small" },
        meta,
        mine && assigned.length > 1 ? " · together" : "") : null),
    more);
}

export function mountTasks(container, store) {
  let filter = "mine";
  const list = element("div", { className: "task-groups" });
  const filters = element("div", { className: "segmented", role: "tablist" });
  container.replaceChildren(
    element("div", { className: "section-heading" },
      element("h2", {}, "Tasks"),
      button("+ New", () => openTaskForm(store), "button small-button")),
    filters, list);

  function render(data) {
    const partners = data.profiles.filter((profile) => profile.id !== store.user.id);
    const tabs = [["mine", "Mine"], ...partners.map((profile) => [profile.id, store.nameFor(profile.id)]), ["all", "Everyone"]];
    if (!tabs.some(([value]) => value === filter)) filter = "mine";
    filters.replaceChildren(...tabs.map(([value, label]) => {
      const tab = button(label, () => { filter = value; render(store.data); }, "segment");
      tab.setAttribute("aria-pressed", String(filter === value));
      return tab;
    }));
    const owner = filter === "mine" ? store.user.id : filter;
    const visible = data.tasks.filter((task) => filter === "all"
      || data.assignments.some((entry) => entry.task_id === task.id && entry.user_id === owner));
    if (!visible.length) {
      const emptyText = !data.tasks.length ? "No tasks yet."
        : filter === "mine" ? "Nothing assigned to you."
          : `Nothing assigned to ${store.nameFor(filter)}.`;
      list.replaceChildren(element("div", { className: "empty-state" },
        element("span", { className: "big-emoji" }, "📝"),
        element("p", {}, emptyText),
        button(data.tasks.length ? "Add a task" : "Add your first task", () => openTaskForm(store), "button secondary")));
      return;
    }
    const groups = [
      ["Daily", (task) => task.kind === "daily"],
      ["Weekly", (task) => task.kind === "weekly" || task.kind === "x_per_week"],
      ["One-time", (task) => task.kind === "once"],
    ];
    list.replaceChildren(...groups.map(([label, test]) => {
      const items = visible.filter(test);
      if (!items.length) return null;
      if (label === "One-time") items.sort((a, b) => a.due_date.localeCompare(b.due_date) || byTime(a, b));
      else items.sort(byTime);
      return element("section", { className: "group" },
        element("h3", { className: "group-title" }, label),
        element("div", { className: "list-card" }, ...items.map((task) => taskRow(store, task))));
    }).filter(Boolean));
  }
  return store.subscribe(render);
}
