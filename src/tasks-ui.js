import { clockLabel, currentCompletion, doneByLabel, getPendingRequest, localDateIn, taskSections, taskStatus } from "./task-model.js";
import { relativeDays } from "./planner.js";
import { button, element, errorMessage } from "./ui.js";
import { reminderControl } from "./reminder-ui.js";
import { confirmSheet, createSheet } from "./sheet.js";
import { isWaterTask, openWaterSheet, waterLabel, waterToggle } from "./water-ui.js";
import { isStepsTask, openStepsSheet, stepsLabel, stepsToggle } from "./steps-ui.js";
import { kudosOpportunities, openKudosSheet } from "./kudos-ui.js";
import { VOID_PRICE } from "./shop-ui.js";
import { addDays } from "./health.js";
import { checkedIn } from "./streak-tiers.js";

const KIND_LABELS = { daily: "Daily", weekly: "Weekly", x_per_week: "Several times a week", once: "One-time" };
const SECTIONS_KEY = "lifelock:task-sections";

// Toast text with an Undo button that runs the reverse change.
const withUndo = (text, undo) => ({ text, undo });
const setCompletion = (store, task, completed, localDate) => store.mutate("set_completion",
  { p_task_id: task.id, p_completed: completed, p_local_date: localDate }, completed ? "Checked again." : "Undone.");

export function canEdit(task, userId) {
  return task.visibility === "shared" || task.created_by === userId;
}

export function completionToggle(store, task, status) {
  const { data, user } = store;
  const mine = data.assignments.some((entry) => entry.task_id === task.id && entry.user_id === user.id);
  if (mine && !status.voided && isWaterTask(store, task)) return waterToggle(store, task);
  if (mine && !status.voided && isStepsTask(store, task)) return stepsToggle(store, task);
  if (task.kind === "x_per_week") {
    const owners = data.assignments.filter((entry) => entry.task_id === task.id).map((entry) => entry.user_id);
    const owner = mine ? user.id : owners.length === 1 ? owners[0] : null;
    return countStepper(store, task, owner, owner && !mine ? partnerStatus(store, task, owner) : status);
  }
  if (!mine) return partnerToggle(store, task);
  const check = element("input", { type: "checkbox", className: "check", "aria-label": `Complete ${task.title}` });
  check.checked = status.completed;
  check.disabled = status.voided || (!status.canComplete && !status.completed);
  check.addEventListener("change", async () => {
    check.disabled = true;
    const checked = check.checked;
    const day = data.state.local_date;
    const result = await store.mutate("set_completion", {
      p_task_id: task.id, p_completed: checked, p_local_date: day,
    }, null);
    if (!result) { check.checked = !checked; check.disabled = false; return; }
    const text = checked ? `Nice! “${task.title}” done.${result.xp ? ` +${result.xp} XP` : ""}` : "Task unchecked.";
    store.notify(text, false, { label: "Undo", run: () => setCompletion(store, task, !checked, day) });
  });
  return check;
}

export async function adjustCount(store, task, owner, delta, undoable = true) {
  const name = owner === store.user.id ? "" : ` for ${store.nameFor(owner)}`;
  const day = memberDate(store, owner);
  const result = await store.mutate("adjust_task_count", { p_task_id: task.id, p_user_id: owner, p_delta: delta,
    p_local_date: day }, null);
  if (!result) return false;
  const progress = `${result.week_count}/${result.target} this week`;
  const text = delta > 0
    ? `${result.week_count >= result.target ? "Goal met! " : ""}“${task.title}” ${progress}${name}. +${result.xp ?? 5} XP`
    : `Took one back: “${task.title}” ${progress}${name}.`;
  store.notify(text, false, undoable ? { label: "Undo", run: () => adjustCount(store, task, owner, -delta, false) } : null);
  return true;
}

// Several-times-a-week tasks: − count/target + so each time can be added or taken back, even twice in a day.
function countStepper(store, task, owner, status) {
  const label = owner === store.user.id ? task.title : `${task.title} for ${owner ? store.nameFor(owner) : "them"}`;
  const disabled = !owner || status.voided;
  const minus = element("button", { type: "button", className: "step-button", "aria-label": `Take one back from ${label}` }, "−");
  const plus = element("button", { type: "button", className: "step-button", "aria-label": `Add one to ${label}` }, "+");
  minus.disabled = disabled || !status.count;
  plus.disabled = disabled || !status.canComplete;
  const run = async (delta) => {
    minus.disabled = plus.disabled = true;
    if (!await adjustCount(store, task, owner, delta)) {
      minus.disabled = disabled || !status.count;
      plus.disabled = disabled || !status.canComplete;
    }
  };
  minus.addEventListener("click", () => run(-1));
  plus.addEventListener("click", () => run(1));
  return element("div", { className: `counter${status.completed ? " done" : ""}`, role: "group", "aria-label": `${label}: ${status.count ?? 0} of ${task.target}` },
    minus, element("span", {}, `${status.count ?? 0}/${task.target}`), plus);
}

function isLoggedTask(store, task) {
  const { water, steps } = store.data;
  return water.settings.some((row) => row.task_id === task.id) || steps.settings.some((row) => row.task_id === task.id);
}

export function memberDate(store, userId) {
  if (userId === store.user.id) return store.data.state.local_date;
  const profile = store.data.profiles.find((entry) => entry.id === userId);
  return localDateIn(profile?.timezone);
}

export function partnerStatus(store, task, userId) {
  const { data } = store;
  return taskStatus(task, userId, memberDate(store, userId), data.completions, data.voids);
}

const possessive = (name) => (name === "You" ? "your" : `${name}'s`);

// A task only your partner is assigned to: the box shows their progress and checks it off for them.
function partnerToggle(store, task) {
  const owners = store.data.assignments.filter((entry) => entry.task_id === task.id).map((entry) => entry.user_id);
  const owner = owners[0];
  const status = owner ? partnerStatus(store, task, owner) : { completed: false, canComplete: false, voided: false };
  const name = owner ? store.nameFor(owner) : "";
  const check = element("input", { type: "checkbox", className: "check",
    "aria-label": `${status.completed ? "Uncheck" : "Complete"} ${task.title} for ${name}` });
  check.checked = status.completed;
  check.disabled = !owner || owners.length > 1 || status.voided || isLoggedTask(store, task)
    || (!status.canComplete && !status.completed);
  check.addEventListener("change", async () => {
    check.checked = status.completed;
    if (status.completed) await uncheckFor(store, task, owner);
    else openWhoDidIt(store, task, owner);
  });
  return check;
}

async function uncheckFor(store, task, owner) {
  const name = store.nameFor(owner);
  if (!await confirmSheet(`Uncheck ${possessive(name)} task?`,
    `“${task.title}” won't count as done for ${name} today, and whoever did it loses the 5 XP.`, "Uncheck it", { danger: true })) return false;
  const day = memberDate(store, owner);
  const doers = currentCompletion(task, owner, day, store.data.completions)?.done_by || [owner];
  return Boolean(await store.mutate("mark_task", { p_task_id: task.id, p_user_id: owner, p_completed: false,
    p_local_date: day, p_doers: null }, withUndo(`“${task.title}” unchecked for ${name}.`, () => store.mutate("mark_task",
    { p_task_id: task.id, p_user_id: owner, p_completed: true, p_local_date: day, p_doers: doers }, "Checked again."))));
}

// "Who did it?" for one member's copy of a task. The completion counts for that member;
// each person who did it earns 5 XP. On a together task, "both" checks off both copies, and
// "did it for both of us" checks off both copies crediting one person (5 XP per copy).
export function openWhoDidIt(store, task, owner) {
  const { data, user } = store;
  const partner = data.profiles.find((profile) => profile.id !== user.id);
  const assigned = data.assignments.filter((entry) => entry.task_id === task.id).map((entry) => entry.user_id);
  const ownerName = store.nameFor(owner);
  const sheet = createSheet("Who did it?");
  const mark = async (forUser, doers, message) => store.mutate("mark_task", { p_task_id: task.id, p_user_id: forUser,
    p_completed: true, p_local_date: memberDate(store, forUser), p_doers: doers }, message);
  // Unchecks every copy this choice checked off.
  const undoMarks = (copies) => async () => {
    for (const [forUser, day] of copies) {
      if (!await store.mutate("mark_task", { p_task_id: task.id, p_user_id: forUser, p_completed: false,
        p_local_date: day, p_doers: null }, null)) return;
    }
    store.notify("Undone.");
  };
  const choose = async (doers) => {
    for (const node of sheet.body.querySelectorAll("button")) node.disabled = true;
    const both = doers.length > 1;
    let ok;
    if (both && partner && assigned.includes(user.id) && assigned.includes(partner.id)) {
      const copies = [[user.id, memberDate(store, user.id)]];
      ok = await mark(user.id, [user.id], null);
      const theirs = partnerStatus(store, task, partner.id);
      if (ok && !theirs.completed && theirs.canComplete) {
        copies.push([partner.id, memberDate(store, partner.id)]);
        ok = await mark(partner.id, [partner.id], null);
      }
      if (ok) store.notify(`Teamwork! “${task.title}” done for both of you. +5 XP each`, false, { label: "Undo", run: undoMarks(copies) });
    } else {
      const who = both ? "you both" : doers[0] === user.id ? "you" : store.nameFor(doers[0]);
      const forWhom = owner === user.id ? "" : ` for ${ownerName}`;
      ok = await mark(owner, doers, withUndo(`“${task.title}” done${forWhom}. +5 XP for ${who}`,
        undoMarks([[owner, memberDate(store, owner)]])));
    }
    if (ok) sheet.close();
    else for (const node of sheet.body.querySelectorAll("button")) node.disabled = false;
  };
  const shared = Boolean(partner) && assigned.includes(user.id) && assigned.includes(partner.id);
  const open = shared ? [user.id, partner.id].filter((id) => {
    const copy = id === user.id ? taskStatus(task, id, data.state.local_date, data.completions, data.voids) : partnerStatus(store, task, id);
    return !copy.completed && !copy.voided && copy.canComplete;
  }) : [];
  const forBoth = async (doer) => {
    for (const node of sheet.body.querySelectorAll("button")) node.disabled = true;
    let ok = true;
    for (const id of open) if (ok) ok = Boolean(await mark(id, [doer], null));
    if (ok) {
      store.notify(`“${task.title}” done for both of you. +${5 * open.length} XP for ${doer === user.id ? "you" : store.nameFor(doer)}`);
      sheet.close();
    } else for (const node of sheet.body.querySelectorAll("button")) node.disabled = false;
  };
  sheet.body.append(
    element("p", { className: "muted small" }, owner === user.id
      ? `“${task.title}” counts as done for you. Whoever did it earns 5 XP.`
      : `“${task.title}” counts as done for ${ownerName}. Whoever did it earns 5 XP.`),
    element("div", { className: "action-list" },
      button("🙋  I did it", () => choose([user.id]), "action-row"),
      partner ? button(`🙌  ${store.nameFor(partner.id)} did it`, () => choose([partner.id]), "action-row") : null,
      partner ? button("🤝  We both did it", () => choose([user.id, partner.id]), "action-row") : null,
      open.length > 1 ? button("🙋  I did it for both of us", () => forBoth(user.id), "action-row") : null,
      open.length > 1 ? button(`🙌  ${store.nameFor(partner.id)} did it for both of us`, () => forBoth(partner.id), "action-row") : null));
  sheet.open();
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
  const asked = task && data.offersReady
    ? data.offers.filter((offer) => offer.task_id === task.id && offer.status === "pending").map((offer) => offer.user_id) : [];
  const selected = task
    ? [...data.assignments.filter((entry) => entry.task_id === task.id).map((entry) => entry.user_id), ...asked]
    : [user.id];
  const assignees = element("div", { className: "chips" }, ...data.profiles.map((profile) => {
    const input = element("input", { type: "checkbox", value: profile.id });
    input.checked = selected.includes(profile.id);
    return element("label", { className: "chip-toggle" }, input,
      element("span", {}, `${store.nameFor(profile.id)}${asked.includes(profile.id) ? " (asked)" : ""}`));
  }));
  if (data.profiles.length < 2) {
    assignees.append(element("p", { className: "muted small" }, "Your partner can be assigned after their first sign-in."));
  } else if (data.offersReady) {
    assignees.append(element("p", { className: "muted tiny offer-hint" }, "Anyone else you add gets asked to accept or decline it first."));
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
  const postponePassword = element("input", { type: "password", autocomplete: "current-password",
    placeholder: "Admin password", "aria-label": "Admin password to move the due date later" });
  const postponeField = element("div", { className: "field", hidden: "" },
    element("label", {}, "Admin password", postponePassword),
    element("span", { className: "muted tiny" }, "Moving a task to a later date needs the admin password. Changing the time doesn't."));
  const isPostpone = () => Boolean(task?.kind === "once" && kind.value === "once" && dueDate.value && dueDate.value > task.due_date);
  const syncPostpone = () => {
    postponeField.hidden = !isPostpone();
    postponePassword.required = isPostpone();
  };
  dueDate.addEventListener("input", syncPostpone);
  dueDate.addEventListener("change", syncPostpone);
  kind.addEventListener("change", syncPostpone);
  const form = element("form", { className: "stack" },
    element("label", {}, "Title", title),
    element("label", {}, "Repeats", kind), targetLabel, dateLabel, postponeField, timeLabel,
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
      if (isPostpone()) {
        const { data: moved, error: moveError } = await supabase.rpc("postpone_task", {
          p_task_id: task.id, p_due_date: dueDate.value, p_password: postponePassword.value });
        if (moveError) throw moveError;
        if (!moved?.updated) {
          notify(moved?.reason === "rate_limited"
            ? `Too many attempts. Try again in ${moved.retry_after_seconds} seconds.`
            : "Incorrect admin password or admin password is not configured.", true);
          return;
        }
        postponePassword.value = "";
        task = { ...task, due_date: dueDate.value };
      }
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
      notify("Task deleted.", false, { label: "Undo", run: async () => {
        const { error: undoError } = await supabase.rpc("restore_task", { p_task_id: task.id });
        if (undoError) throw undoError;
        notify(`“${task.title}” is back.`);
        await store.refresh();
      } });
      sheet.close();
      try { await store.refresh(); } catch (error) { notify(`Deleted, but refresh failed: ${errorMessage(error)}`, true); }
    } catch (error) { notify(errorMessage(error), true); }
    finally { submit.disabled = false; }
  });
  return form;
}

export function doneBySuffix(store, task, ownerId) {
  const row = currentCompletion(task, ownerId, memberDate(store, ownerId), store.data.completions);
  const label = doneByLabel(row, ownerId, store.nameFor);
  return label ? ` · ${label}` : "";
}

export function taskLabel(store, task, status) {
  if (status.voided) return "🛡️ Voided today";
  if (isWaterTask(store, task)) return `💧 ${waterLabel(store)}`;
  if (isStepsTask(store, task)) return `👟 ${stepsLabel(store)}`;
  return `${status.label}${doneBySuffix(store, task, store.user.id)}`;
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
  const counted = task.kind === "x_per_week";
  const canToggle = !counted && mine && !status.voided && !isWaterTask(store, task) && !isStepsTask(store, task)
    && (status.canComplete || status.completed);
  const hasPartner = data.profiles.some((profile) => profile.id !== user.id);
  if (counted) {
    for (const who of assigned.filter((id) => id === user.id || !mine)) {
      const theirs = who === user.id ? status : partnerStatus(store, task, who);
      if (theirs.voided) continue;
      const whose = who === user.id ? "" : ` for ${store.nameFor(who)}`;
      if (theirs.canComplete) actions.append(button(`➕  Add one${whose} (${theirs.count}/${task.target})`, async () => {
        if (await adjustCount(store, task, who, 1)) sheet.close();
      }, "action-row"));
      if (theirs.count) actions.append(button(`➖  Take one back${whose}`, async () => {
        if (await adjustCount(store, task, who, -1)) sheet.close();
      }, "action-row"));
    }
  }
  if (canToggle) {
    actions.append(status.completed
      ? button(hasPartner ? "↩️  Mark your part not done" : "↩️  Mark not done", async () => {
        const result = await store.mutate("set_completion", {
          p_task_id: task.id, p_completed: false, p_local_date: data.state.local_date,
        }, withUndo("Task unchecked.", () => setCompletion(store, task, true, data.state.local_date)));
        if (result) sheet.close();
      }, "action-row")
      : button(hasPartner && assigned.length > 1 ? "✅  Mark your part complete…" : hasPartner ? "✅  Mark complete…" : "✅  Mark complete", async () => {
        if (hasPartner) { sheet.close(); openWhoDidIt(store, task, user.id); return; }
        const result = await store.mutate("set_completion", {
          p_task_id: task.id, p_completed: true, p_local_date: data.state.local_date,
        }, withUndo(`Nice! “${task.title}” done.`, () => setCompletion(store, task, false, data.state.local_date)));
        if (result) sheet.close();
      }, "action-row"));
  }
  for (const other of assigned.filter((id) => id !== user.id)) {
    const theirs = partnerStatus(store, task, other);
    const name = store.nameFor(other);
    if (counted || theirs.voided || isLoggedTask(store, task)) continue;
    if (theirs.completed) {
      actions.append(button(`↩️  Uncheck ${possessive(name)} ${mine ? "part" : "task"}`, async () => {
        sheet.close();
        await uncheckFor(store, task, other);
      }, "action-row"));
    } else if (theirs.canComplete) {
      actions.append(button(`✅  Mark ${possessive(name)} ${mine ? "part" : "task"} complete…`, () => {
        sheet.close();
        openWhoDidIt(store, task, other);
      }, "action-row"));
    }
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
  const owner = mine ? user.id : assigned[0];
  const theirStatus = !mine && owner ? partnerStatus(store, task, owner) : null;
  const meta = mine ? taskLabel(store, task, status)
    : `${assigned.map(store.nameFor).join(" & ")}'s task${theirStatus ? ` · ${theirStatus.label}` : ""}${owner ? doneBySuffix(store, task, owner) : ""}`;
  const more = element("button", { type: "button", className: "icon-button",
    "aria-label": `More actions for ${task.title}`, onClick: () => openTaskActions(store, task) }, "⋯");
  return element("article", { className: `task${(theirStatus || status).completed ? " done" : ""}` },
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
  let sectionOpen = {};
  try { sectionOpen = JSON.parse(localStorage.getItem(SECTIONS_KEY)) || {}; } catch { /* ignore */ }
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
    const goalsSection = filter === "mine" ? dailyGoals(data) : null;
    if (!visible.length) {
      const emptyText = !data.tasks.length ? "No tasks yet."
        : filter === "mine" ? "Nothing assigned to you."
          : `Nothing assigned to ${store.nameFor(filter)}.`;
      list.replaceChildren(...[goalsSection, element("div", { className: "empty-state" },
        element("span", { className: "big-emoji" }, "📝"),
        element("p", {}, emptyText),
        button(data.tasks.length ? "Add a task" : "Add your first task", () => openTaskForm(store), "button secondary"))].filter(Boolean));
      return;
    }
    const assigneesOf = (task) => data.assignments.filter((entry) => entry.task_id === task.id).map((entry) => entry.user_id);
    const sections = taskSections(visible, {
      today: data.state.local_date,
      ownersFor: (task) => (filter === "all" ? assigneesOf(task) : [owner]),
      dateFor: (id) => memberDate(store, id),
      completions: data.completions,
    });
    const rows = (items) => element("div", { className: "list-card" }, ...items.map((task) => taskRow(store, task)));
    const dayTitle = (day) => `${relativeDays(day, data.state.local_date)} · ${new Date(`${day}T12:00:00`)
      .toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}`;
    const count = (groups) => groups.reduce((sum, group) => sum + (group.tasks || group.items).length, 0);
    // One-time tasks keep their normal row (uncheck to bring one back); daily/weekly entries are a read-only log.
    const archiveRows = (day, items) => element("div", { className: "list-card" }, ...items.map((item) => {
      if (!item.recurring) return taskRow(store, item.task);
      const doneRow = data.completions.find((entry) => entry.task_id === item.task.id && entry.user_id === item.userId
        && entry.completed && entry.local_date === day);
      const who = filter === "all" || item.userId !== owner ? store.nameFor(item.userId) : "";
      const meta = [KIND_LABELS[item.task.kind], who ? `${who}'s task` : "",
        item.times > 1 ? `×${item.times}` : ""].filter(Boolean).join(" · ")
        + (doneRow ? doneBySuffixFor(doneRow, item.userId) : "");
      return element("article", { className: "task done", "data-archived": item.task.kind },
        element("span", { className: "done-mark", "aria-hidden": "true" }, "✓"),
        element("div", { className: "task-body" },
          element("strong", {}, item.task.title),
          element("span", { className: "muted small" }, meta)),
        element("button", { type: "button", className: "icon-button",
          "aria-label": `More actions for ${item.task.title}, done ${dayTitle(day)}`, onClick: () => openTaskActions(store, item.task) }, "⋯"));
    }));
    const doneBySuffixFor = (row, ownerId) => {
      const label = doneByLabel(row, ownerId, store.nameFor);
      return label ? ` · ${label}` : "";
    };
    list.replaceChildren(...[
      goalsSection,
      sections.overdue.length ? collapsible("overdue", "⚠️ Overdue", `${sections.overdue.length}`, [rows(sections.overdue)], " overdue") : null,
      sections.daily.length ? collapsible("daily", "Daily", `${sections.daily.length}`, [rows(sections.daily)]) : null,
      sections.weekly.length ? collapsible("weekly", "Weekly", `${sections.weekly.length}`, [rows(sections.weekly)]) : null,
      sections.upcoming.length ? collapsible("once", "One-time", `${count(sections.upcoming)}`,
        sections.upcoming.map(({ day, tasks }) => collapsible(`once:${day}`, dayTitle(day), `${tasks.length}`, [rows(tasks)], " subgroup"))) : null,
      sections.archived.length ? collapsible("archived", "✅ Archived", `${count(sections.archived)} done in the last 7 days`,
        sections.archived.map(({ day, items }) => collapsible(`archived:${day}`, `Finished ${dayTitle(day)}`, `${items.length}`, [archiveRows(day, items)], " subgroup")),
        " archived", false) : null,
    ].filter(Boolean));
  }

  // Water, steps and the check-in aren't tasks, but they count toward the streak, so they live here too.
  function dailyGoals(data) {
    const yesterday = addDays(data.state.local_date, -1);
    const checked = checkedIn(data, store.user.id, yesterday);
    const goalRow = (key, toggle, title, meta, onOpen) => element("article", { className: `task${toggle.classList.contains("done") ? " done" : ""}`, "data-goal": key },
      toggle,
      element("button", { type: "button", className: "task-body link-body", onClick: onOpen },
        element("strong", {}, title),
        element("span", { className: "muted small" }, meta)));
    const checkInToggle = element("button", { type: "button", className: `water-toggle${checked ? " done" : ""}`,
      "aria-label": `Daily check-in: ${checked ? "done" : "not done yet"}`, onClick: () => store.openCheckIn?.() },
    element("span", { "aria-hidden": "true" }, checked ? "✓" : "📝"));
    const rows = [
      goalRow("water", waterToggle(store, { title: "Water" }), "💧 Water", waterLabel(store), () => openWaterSheet(store)),
      goalRow("steps", stepsToggle(store, { title: "Steps" }), "👟 Steps", stepsLabel(store), () => openStepsSheet(store)),
      goalRow("checkin", checkInToggle, "📝 Daily check-in", checked ? "Yesterday is logged" : "Log yesterday's sleep & screen time",
        () => store.openCheckIn?.()),
    ];
    const done = rows.filter((row) => row.classList.contains("done")).length;
    return collapsible("goals", "🎯 Daily goals", `${done} of ${rows.length} done`, [element("div", { className: "list-card" }, ...rows)]);
  }

  // Collapsible section; open/closed is remembered on this device.
  function collapsible(key, title, summaryText, children, extraClass = "", defaultOpen = true) {
    const details = element("details", { className: `group collapsible${extraClass}`, "data-section": key },
      element("summary", { className: "group-head" },
        element("h3", { className: "group-title" }, title),
        element("span", { className: "muted small" }, summaryText)),
      ...children);
    details.open = sectionOpen[key] ?? defaultOpen;
    details.addEventListener("toggle", () => {
      sectionOpen[key] = details.open;
      try { localStorage.setItem(SECTIONS_KEY, JSON.stringify(sectionOpen)); } catch { /* private mode */ }
    });
    return details;
  }
  return store.subscribe(render);
}
