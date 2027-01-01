import { describeBonuses, formatMetric, progressFor } from "./goals.js";
import { createSheet } from "./sheet.js";
import { button, element } from "./ui.js";
import { ring } from "./water-ui.js";

const QUICK_ADD = [500, 1000, 2500, 5000];
const STEP_COLOR = "#35c98f";

export function isStepsTask(store, task) {
  return Boolean(task) && store.data.steps.settings.some((row) => row.user_id === store.user.id && row.task_id === task.id);
}

// Today's running total (live steps) against the step goal, or null without a goal.
export function stepsStatus(store) {
  const goal = store.data.goals.targets.find((row) => row.user_id === store.user.id && row.metric === "steps");
  if (!goal) return null;
  const log = store.data.goals.logs.find((row) => row.user_id === store.user.id && row.local_date === store.data.state.local_date);
  return { steps: Number(log?.steps ?? 0), goal: Number(log?.step_goal ?? goal.daily_target) };
}

const stepsText = (value) => Math.round(value).toLocaleString();

async function logSteps(store, steps, mode) {
  const before = stepsStatus(store);
  const result = await store.mutate("log_steps", { p_local_date: store.data.state.local_date, p_steps: steps, p_mode: mode });
  if (!result) return null;
  const bonuses = describeBonuses(result.bonuses);
  const daily = (result.bonuses || []).find((bonus) => bonus.period === "day");
  if (result.completed && !(before && before.steps >= before.goal)) {
    store.notify(`👟 Step goal reached: ${stepsText(result.steps)}!${daily?.xp > 0 ? ` +${daily.xp} XP.` : ""}${result.task_active ? " Steps task checked off." : ""}${bonuses ? ` ${bonuses}` : ""}`);
  } else {
    store.notify(`👟 ${stepsText(result.steps)} of ${stepsText(result.goal)} steps today.${bonuses ? ` ${bonuses}` : ""}`);
  }
  return result;
}

// Compact progress button that replaces the checkbox on the steps task.
export function stepsToggle(store, task) {
  const status = stepsStatus(store) || { steps: 0, goal: 1 };
  const done = status.steps >= status.goal;
  return element("button", { type: "button", className: `water-toggle${done ? " done" : ""}`,
    "aria-label": `Log steps for ${task.title}: ${stepsText(status.steps)} of ${stepsText(status.goal)} steps`,
    onClick: () => openStepsSheet(store) },
  ring(status.steps / status.goal, { size: 30, stroke: 4, color: done ? "var(--good)" : STEP_COLOR }),
  element("span", { "aria-hidden": "true" }, done ? "✓" : "👟"));
}

export function stepsLabel(store) {
  const status = stepsStatus(store);
  return status ? `${stepsText(status.steps)} of ${stepsText(status.goal)} steps` : "Set a step goal in Settings";
}

export function openStepsSheet(store) {
  const sheet = createSheet("👟 Steps", { onClose: () => unsubscribe() });
  const body = element("div", { className: "water-sheet" });
  const custom = element("input", { type: "number", inputmode: "numeric", min: 0, max: 200000, step: 1,
    placeholder: "e.g. 3200", "aria-label": "Steps amount" });
  let busy = false;

  async function act(steps, mode) {
    if (busy) return;
    busy = true;
    body.classList.add("busy");
    try { await logSteps(store, steps, mode); }
    finally { busy = false; body.classList.remove("busy"); }
  }

  function customAmount() {
    const steps = Number(custom.value);
    if (custom.value.trim() === "" || !Number.isInteger(steps) || steps < 0 || steps > 200000) {
      store.notify("Enter steps as a whole number up to 200,000.", true);
      return null;
    }
    return steps;
  }

  function render() {
    const status = stepsStatus(store);
    if (!status) {
      body.replaceChildren(element("div", { className: "empty-state" },
        element("span", { className: "big-emoji" }, "👟"),
        element("p", {}, "Set a step goal in Settings to track steps through the day."),
        button("Open Settings", () => { sheet.close(); store.openSettings?.("goal-settings"); }, "button")));
      return;
    }
    const { steps, goal } = status;
    const done = steps >= goal;
    body.replaceChildren(...[
      element("div", { className: `water-hero${done ? " done" : ""}` },
        element("div", { className: "water-ring" }, ring(steps / goal, { size: 150, stroke: 12, color: done ? "var(--good)" : STEP_COLOR }),
          element("div", { className: "water-ring-label" },
            element("strong", {}, stepsText(steps)),
            element("span", { className: "muted small" }, `of ${stepsText(goal)}`))),
        element("p", { className: "muted small" }, done
          ? "🎉 Goal reached! Your steps task is checked off."
          : `${stepsText(goal - steps)} to go today`)),
      element("div", { className: "quick-add" }, ...QUICK_ADD.map((amount) =>
        button(`+${stepsText(amount)}`, () => act(amount, "add"), "water-add"))),
      element("div", { className: "water-custom" }, custom,
        button("Add", () => { const amount = customAmount(); if (amount !== null) { custom.value = ""; act(amount, "add"); } }, "button"),
        button("Set total", () => { const amount = customAmount(); if (amount !== null) { custom.value = ""; act(amount, "set"); } }, "button secondary")),
      element("div", { className: "controls stretch" },
        button("Reset today", () => act(0, "set"), "button secondary small-button")),
      periodSummary(),
      element("p", { className: "muted tiny" },
        "Tip: “Set total” with the number from Health → Steps. Tomorrow's check-in asks you to confirm the final count."),
    ].filter(Boolean));
  }

  function periodSummary() {
    const rows = ["week", "month"].map((period) => progressFor(store.data, store.user.id, "steps", period, store.data.state.local_date))
      .filter(Boolean);
    if (!rows.length) return null;
    return element("div", { className: "period-summary" }, ...rows.map((progress) =>
      element("div", { className: `period-chip${progress.met ? " met" : ""}` },
        element("span", { className: "muted tiny" }, progress.period === "week" ? "This week" : "This month"),
        element("strong", {}, `${stepsText(progress.total)} / ${formatMetric("steps", progress.target)}`),
        element("span", { className: "tiny muted" }, progress.bonus ? "🏆 bonus earned"
          : progress.met ? `✓ hit · bonus starts next ${progress.period}` : `${stepsText(progress.remaining)} to go`))));
  }

  const unsubscribe = store.subscribe(render);
  sheet.body.append(body);
  sheet.open();
}
