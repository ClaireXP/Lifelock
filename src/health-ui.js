import { DAILY_GOAL_XP, describeBonuses, goalSentence } from "./goals.js";
import { addDays, dayName, durationMinutes, formatDuration } from "./health.js";
import { cupsLabel, formatCups, parseCups } from "./water.js";
import { button, element, errorMessage } from "./ui.js";

const CHECK_IN = [
  { id: "screen", icon: "📱", label: "Screen time", column: "screen_minutes", xp: "screen_xp", goalColumn: "screen_goal",
    hint: "Settings → Screen Time → See All Activity → Day", duration: true },
  { id: "sleep", icon: "😴", label: "Sleep", column: "sleep_minutes", xp: "sleep_xp", goalColumn: "sleep_goal",
    hint: "Health → Sleep", duration: true },
  { id: "steps", icon: "👟", label: "Steps", column: "steps", xp: "steps_xp", goalColumn: "step_goal",
    hint: "Health → Steps", duration: false },
];

const hits = (metric, value, goal) => (metric.id === "screen" ? value <= goal : value >= goal);
const show = (metric, value) => (metric.duration ? formatDuration(value) : Number(value).toLocaleString());

function durationInputs(name) {
  const hours = element("input", { type: "number", min: 0, max: 24, step: 1, inputmode: "numeric",
    placeholder: "h", "aria-label": `${name} hours` });
  const minutes = element("input", { type: "number", min: 0, max: 59, step: 1, inputmode: "numeric",
    placeholder: "min", "aria-label": `${name} minutes` });
  return { hours, minutes, row: element("div", { className: "duration" }, hours, "h", minutes, "m") };
}

function metricInput(metric, name = metric.label) {
  if (metric.duration) {
    const inputs = durationInputs(name);
    return { node: inputs.row, inputs: [inputs.hours, inputs.minutes],
      read: () => durationMinutes(inputs.hours.value, inputs.minutes.value),
      fill(value) {
        inputs.hours.value = value == null ? "" : String(Math.floor(value / 60));
        inputs.minutes.value = value == null ? "" : String(value % 60);
      } };
  }
  const input = element("input", { type: "number", min: 0, max: 200000, step: 1, inputmode: "numeric",
    placeholder: "steps", "aria-label": name });
  return { node: input, inputs: [input],
    read() {
      if (input.value.trim() === "") return null;
      const value = Number(input.value);
      if (!Number.isInteger(value) || value < 0) throw new Error("Enter steps as a whole number.");
      return value;
    },
    fill(value) { input.value = value == null ? "" : String(value); } };
}

export function mountHealth(container, store, onStatus = () => {}) {
  const { supabase, notify, user } = store;
  let drawnKey = null;
  container.replaceChildren(element("p", { className: "muted small" }, "Loading check-in…"));

  const goalFor = (id) => {
    const row = store.data.goals.targets.find((goal) => goal.user_id === user.id && goal.metric === id);
    return row ? Number(row.daily_target) : null;
  };

  async function afterSave(message) {
    notify(message);
    try { await store.refresh(); } catch (error) { notify(`Saved, but refresh failed: ${errorMessage(error)}`, true); }
  }

  function correctionSection(recent) {
    if (!recent.length) return null;
    const open = element("button", { type: "button", className: "button secondary" }, "Fix a mistake");
    const day = element("select", { "aria-label": "Day to correct" },
      ...recent.map((entry) => element("option", { value: entry.local_date }, dayName(entry.local_date))));
    const fields = CHECK_IN.map((metric) => {
      const input = metricInput(metric, `Corrected ${metric.label.toLowerCase()}`);
      return { metric, input, node: element("div", { className: "metric" }, element("strong", {}, `${metric.icon} ${metric.label}`), input.node) };
    });
    const password = element("input", { type: "password", required: "", autocomplete: "current-password",
      "aria-label": "Admin password for correction", placeholder: "Admin password" });
    const submit = element("button", { type: "submit", className: "button" }, "Save correction");
    const cancel = element("button", { type: "button", className: "button secondary" }, "Cancel");
    const form = element("form", { className: "formbox health-form", hidden: "" },
      element("label", {}, "Day", day), ...fields.map((field) => field.node),
      element("p", { className: "muted small" }, "Corrections need the admin password. XP and goal bonuses are recalculated, so they can go down."),
      password, element("div", { className: "controls" }, submit, cancel));
    const selected = () => recent.find((entry) => entry.local_date === day.value);
    const fill = () => {
      const entry = selected();
      for (const { metric, input, node } of fields) {
        input.fill(entry[metric.column]);
        node.hidden = entry[metric.column] == null;
      }
    };
    day.addEventListener("change", fill);
    open.addEventListener("click", () => { fill(); form.hidden = false; open.hidden = true; });
    cancel.addEventListener("click", () => { form.hidden = true; open.hidden = false; password.value = ""; });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const entry = selected();
      const payload = { p_local_date: entry.local_date, p_password: password.value };
      try {
        for (const { metric, input, node } of fields) {
          const value = node.hidden ? null : input.read();
          if (!node.hidden && value === null) throw new Error(`Enter ${metric.label.toLowerCase()}.`);
          payload[`p_${metric.column}`] = value === entry[metric.column] ? null : value;
        }
        if (CHECK_IN.every((metric) => payload[`p_${metric.column}`] === null)) throw new Error("Nothing was changed.");
      } catch (error) {
        notify(errorMessage(error), true);
        return;
      }
      submit.disabled = true;
      try {
        const { data, error } = await supabase.rpc("correct_health_log", payload);
        if (error) throw error;
        if (!data?.updated) {
          throw new Error(data?.reason === "rate_limited"
            ? `Too many attempts. Try again in ${data.retry_after_seconds} seconds.`
            : "Incorrect admin password or admin password is not configured.");
        }
        const change = Number(data.xp_change);
        const bonuses = describeBonuses(data.bonuses);
        drawnKey = null;
        await afterSave(`Check-in corrected${change ? ` · ${change > 0 ? "+" : ""}${change} XP` : ""}.${bonuses ? ` ${bonuses}` : ""}`);
      } catch (error) {
        notify(errorMessage(error), true);
        submit.disabled = false;
      }
    });
    return element("div", { className: "health-correction" }, open, form);
  }

  function render() {
    const { state, goals } = store.data;
    if (!state) return;
    const today = state.local_date;
    const yesterday = addDays(today, -1);
    const mine = goals.logs.filter((row) => row.user_id === user.id);
    const log = mine.find((row) => row.local_date === yesterday) || null;
    const targets = Object.fromEntries(CHECK_IN.map((metric) => [metric.id, goalFor(metric.id)]));
    // With live steps, yesterday's tracked steps and water are confirmed here, then locked.
    const live = store.data.steps.ready;
    const stepsPending = live && log?.steps != null && log.steps_confirmed === false;
    const waterGoal = live ? goalFor("water") : null;
    const waterLog = store.data.water.logs.find((row) => row.user_id === user.id && row.local_date === yesterday) || null;
    const waterOpen = waterGoal != null && (!waterLog || waterLog.confirmed === false);
    const earned = (log ? CHECK_IN.reduce((total, metric) => total + Number(log[metric.xp] ?? 0), 0) : 0)
      + (live && waterLog && waterLog.confirmed !== false ? Number(waterLog.xp ?? 0) : 0);
    const done = Boolean(log) && CHECK_IN.every((metric) => log[metric.column] != null) && !stepsPending
      && !(waterOpen && waterLog);
    onStatus({ done, started: Boolean(log), earned, date: yesterday });
    const key = JSON.stringify([today, log, targets, goals.ready, live, waterGoal, waterLog]);
    if (key === drawnKey) return;
    drawnKey = key;
    const recent = mine.filter((row) => row.local_date >= addDays(today, -7) && row.local_date <= yesterday)
      .sort((a, b) => b.local_date.localeCompare(a.local_date));
    const heading = element("div", {},
      element("h3", {}, done ? "✅ Yesterday's check-in is done" : "Yesterday's check-in"),
      element("p", { className: "muted small" },
        `${dayName(yesterday)}${earned ? ` · +${earned} XP earned` : ""}. ${DAILY_GOAL_XP} XP for each goal you hit. Your partner can see these numbers.`));

    const entries = CHECK_IN.map((metric) => {
      const goal = targets[metric.id];
      const value = log?.[metric.column];
      const pending = metric.id === "steps" && stepsPending;
      if (value != null && !pending) {
        const snapshot = log[metric.goalColumn] ?? goal;
        const hit = snapshot != null && hits(metric, value, snapshot);
        return { metric, node: element("p", { className: `small logged-metric${hit ? " hit" : ""}` },
          `${metric.icon} ${metric.label}: ${show(metric, value)}`,
          element("span", { className: "muted" }, snapshot != null
            ? ` · goal ${goalSentence(metric.id, snapshot)} · ${hit ? `✓ +${log[metric.xp]} XP` : "missed"}` : "")) };
      }
      if (goal == null) {
        return { metric, node: element("div", { className: "metric" }, element("strong", {}, `${metric.icon} ${metric.label}`),
          element("span", { className: "muted small" }, `Set your ${metric.label.toLowerCase()} goal to log this.`),
          button("Set goal", () => store.openSettings?.("goal-settings"), "button secondary small-button")) };
      }
      const input = metricInput(metric);
      const preview = element("span", { className: "muted small goal-preview" }, `Goal: ${goalSentence(metric.id, goal)} · +${DAILY_GOAL_XP} XP`);
      const update = () => {
        try {
          const entered = input.read();
          preview.textContent = entered === null ? `Goal: ${goalSentence(metric.id, goal)} · +${DAILY_GOAL_XP} XP`
            : hits(metric, entered, goal) ? `✓ Goal hit · worth ${DAILY_GOAL_XP} XP`
              : metric.id === "screen" ? `Over your ${formatDuration(goal)} limit · no XP` : `Short of ${show(metric, goal)} · no XP`;
        } catch { preview.textContent = "Check the number."; }
      };
      input.inputs.forEach((field) => field.addEventListener("input", update));
      if (pending) { input.fill(value); update(); }
      return { metric, input, node: element("div", { className: "metric", "data-metric": metric.id },
        element("strong", {}, `${metric.icon} ${metric.label}`),
        element("span", { className: "muted small" }, pending
          ? `You tracked ${show(metric, value)} yesterday. Confirm or fix the final count (${metric.hint}).` : metric.hint),
        input.node, preview) };
    });

    let waterEntry = null;
    if (waterOpen && !done) {
      const cups = element("input", { type: "text", inputmode: "decimal", placeholder: "cups, e.g. 8",
        "aria-label": "Water cups", autocomplete: "off" });
      if (waterLog) cups.value = formatCups(waterLog.cups);
      waterEntry = { read() {
        if (cups.value.trim() === "") return null;
        const value = parseCups(cups.value);
        if (value === null || value > 60) throw new Error("Enter water like 1/2, 1.5, or 8 cups.");
        return value;
      }, node: element("div", { className: "metric", "data-metric": "water" },
        element("strong", {}, "💧 Water"),
        element("span", { className: "muted small" }, waterLog
          ? `You tracked ${cupsLabel(waterLog.cups)} yesterday. Confirm or fix the final amount.`
          : "Forgot to log water yesterday? Add the total (optional)."),
        cups,
        element("span", { className: "muted small goal-preview" }, `Goal: ${goalSentence("water", waterLog?.goal_cups ?? waterGoal)} · +${DAILY_GOAL_XP} XP`)) };
    }
    const waterDone = live && waterLog && waterLog.confirmed !== false
      ? element("p", { className: "small logged-metric" }, `💧 Water: ${cupsLabel(waterLog.cups)}`) : null;

    const open = entries.filter((entry) => entry.input);
    const summary = done ? element("p", { className: "small" },
      CHECK_IN.map((metric) => `${metric.label} ${show(metric, log[metric.column])}`).join(" · ")) : null;
    let form = null;
    if (!done) {
      const submit = element("button", { type: "submit", className: "button" }, "Submit check-in");
      submit.disabled = !open.length && !waterEntry;
      form = element("form", { className: "formbox health-form" }, ...entries.map((entry) => entry.node), waterEntry?.node,
        element("p", { className: "muted small" }, "Each number is final once submitted (the admin password can fix mistakes)."), submit);
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const payload = { p_local_date: yesterday };
        try {
          for (const metric of CHECK_IN) {
            const entry = entries.find((item) => item.metric === metric);
            payload[`p_${metric.column}`] = entry.input ? entry.input.read() : log?.[metric.column] ?? null;
          }
          if (live) payload.p_water_cups = waterEntry ? waterEntry.read() : null;
          const fresh = open.filter((entry) => payload[`p_${entry.metric.column}`] !== null);
          if (!fresh.length && payload.p_water_cups == null) throw new Error("Enter at least one number.");
        } catch (error) {
          notify(errorMessage(error), true);
          return;
        }
        submit.disabled = true;
        try {
          const { data, error } = await supabase.rpc(live ? "submit_check_in" : "submit_health_log", payload);
          if (error) throw error;
          const bonuses = describeBonuses(data.bonuses);
          drawnKey = null;
          await afterSave(`${Number(data.xp_earned) > 0 ? `Check-in saved · +${data.xp_earned} XP!` : "Check-in saved."}${bonuses ? ` ${bonuses}` : ""}`);
        } catch (error) {
          notify(errorMessage(error), true);
          submit.disabled = false;
        }
      });
    }
    container.replaceChildren(element("section", { className: "card health-card" }, heading,
      ...(done ? [...entries.map((entry) => entry.node), waterDone] : []), summary, form, correctionSection(recent)));
  }

  return store.subscribe(render);
}
