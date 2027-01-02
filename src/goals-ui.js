import {
  DAILY_GOAL_XP, METRICS, PERIOD_BONUS, PERIODS, formatMetric, goalSentence, periodLabel, progressFor, progressText,
} from "./goals.js";
import { durationMinutes } from "./health.js";
import { button, element, errorMessage } from "./ui.js";
import { ring } from "./water-ui.js";

const PERIOD_KEY = "lifelock:goal-period";

function myGoal(store, metric) {
  return store.data.goals.targets.find((row) => row.user_id === store.user.id && row.metric === metric) || null;
}

function goalInput(metric) {
  if (metric.id === "screen" || metric.id === "sleep") {
    const hours = element("input", { type: "number", min: 0, max: 24, step: 1, inputmode: "numeric", placeholder: "h",
      "aria-label": `${metric.label} goal hours` });
    const minutes = element("input", { type: "number", min: 0, max: 59, step: 1, inputmode: "numeric", placeholder: "min",
      "aria-label": `${metric.label} goal minutes` });
    return { node: element("div", { className: "duration" }, hours, "h", minutes, "m"),
      read: () => durationMinutes(hours.value, minutes.value),
      fill(value) { hours.value = String(Math.floor(value / 60)); minutes.value = String(Math.round(value % 60)); } };
  }
  const water = metric.id === "water";
  const input = element("input", { type: "number", inputmode: water ? "decimal" : "numeric", min: metric.min, max: metric.max,
    step: water ? 0.5 : 500, placeholder: water ? "cups, e.g. 8" : "e.g. 8000", "aria-label": `${metric.label} goal` });
  return { node: input, read: () => (input.value.trim() === "" ? null : Number(input.value)),
    fill(value) { input.value = String(Number(value)); } };
}

function validate(metric, value) {
  if (value == null || !Number.isFinite(value)) throw new Error(`Enter your ${metric.label.toLowerCase()} goal.`);
  if (value < metric.min || value > metric.max) {
    throw new Error(`${metric.label} goal must be between ${formatMetric(metric.id, metric.min)} and ${formatMetric(metric.id, metric.max)}.`);
  }
}

export function goalSettingsCard(store, { waterPanel = null } = {}) {
  const list = element("div", { className: "list-card goal-settings" });
  const status = element("p", { className: "muted small" },
    "Pick a daily target for each. You choose it once — after that, changing it needs the admin password.");
  const card = element("div", { className: "card", id: "goal-settings" }, element("h3", {}, "🎯 Goals"), status,
    element("p", { className: "muted tiny" },
      `Each goal: +${DAILY_GOAL_XP} XP a day · +${PERIOD_BONUS.week.xp} XP & ${PERIOD_BONUS.week.coins} coins for the week · +${PERIOD_BONUS.month.xp} XP & ${PERIOD_BONUS.month.coins} coins for the month.`),
    list);
  let drawnKey = null;

  function row(metric) {
    const current = myGoal(store, metric.id);
    const locked = Boolean(current);
    const input = goalInput(metric);
    const password = element("input", { type: "password", autocomplete: "current-password", placeholder: "Admin password",
      "aria-label": `Admin password to change ${metric.label} goal` });
    const submit = element("button", { type: "submit", className: "button small-button" }, locked ? "Save" : "Lock in");
    const form = element("form", { className: "goal-edit", hidden: locked ? "" : null },
      input.node, locked ? password : null, submit);
    if (locked) input.fill(Number(current.daily_target));
    const toggle = locked ? button("Change", () => { form.hidden = !form.hidden; toggle.textContent = form.hidden ? "Change" : "Cancel"; },
      "button secondary small-button") : null;
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      let value;
      try { value = input.read(); validate(metric, value); } catch (error) { store.notify(errorMessage(error), true); return; }
      if (!locked && !window.confirm(`Lock in ${metric.label.toLowerCase()}: ${goalSentence(metric.id, value)}? After this, only the admin password can change it.`)) return;
      if (locked && !password.value) { store.notify("Enter the admin password to change a goal.", true); return; }
      submit.disabled = true;
      const result = locked
        ? await store.mutate("admin_set_health_goal", { p_metric: metric.id, p_target: value, p_password: password.value })
        : await store.mutate("set_health_goal", { p_metric: metric.id, p_target: value });
      submit.disabled = false;
      if (!result) return;
      if (locked && !result.updated) {
        store.notify(result.reason === "rate_limited"
          ? `Too many attempts. Try again in ${result.retry_after_seconds} seconds.`
          : "Incorrect admin password or admin password is not configured.", true);
        return;
      }
      password.value = "";
      store.notify(`${metric.icon} ${metric.label} goal ${locked ? "changed" : "set"}: ${goalSentence(metric.id, value)}.`);
    });
    // Water is set up through its panel (recommendation from weight & height), which locks the goal;
    // once locked it's changed like the others.
    const waterSetup = metric.id === "water" && waterPanel && !locked;
    if (waterSetup) form.hidden = true;
    return element("div", { className: "goal-setting", "data-metric": metric.id },
      element("div", { className: "row" },
        element("span", { className: "row-emoji", "aria-hidden": "true" }, metric.icon),
        element("span", { className: "grow" }, element("strong", {}, metric.label),
          element("span", { className: "muted small" }, locked
            ? ` · ${goalSentence(metric.id, Number(current.daily_target))} 🔒`
            : " · not set")),
        toggle),
      form, metric.id === "water" ? waterPanel : null);
  }

  function render() {
    if (!store.data.state) return;
    if (!store.data.goals.ready) {
      drawnKey = "missing";
      list.replaceChildren(element("p", { className: "muted small" }, "Goals need the goals database update (see the README)."));
      return;
    }
    const key = JSON.stringify(METRICS.map((metric) => myGoal(store, metric.id)?.daily_target ?? null));
    if (key === drawnKey) return;
    drawnKey = key;
    list.replaceChildren(...METRICS.map(row));
  }

  const unsubscribe = store.subscribe(render);
  return { card, dispose: unsubscribe };
}

// Home card: rings for each goal over the chosen period, for you and your partner.
export function goalsHomeCard(store, { openCheckIn, openWater, openSteps }) {
  let period = localStorage.getItem(PERIOD_KEY) || "day";
  const section = element("section", { className: "group goals-home" });

  function tile(metric, userId, size) {
    const { data } = store;
    const progress = progressFor(data, userId, metric.id, period, data.state.local_date);
    const color = !progress ? "var(--surface-2)" : progress.over ? "#ff7a85" : progress.met ? "var(--good)" : metric.color;
    const fraction = progress ? (progress.over ? 1 : progress.fraction) : 0;
    const visual = element("span", { className: "goal-ring" }, ring(fraction, { size, stroke: size > 40 ? 7 : 4, color }),
      element("span", { className: "goal-ring-icon", "aria-hidden": "true" }, metric.icon));
    return { progress, visual };
  }

  function myTile(metric) {
    const { progress, visual } = tile(metric, store.user.id, 64);
    const caption = !progress ? "Set a goal"
      : `${formatMetric(metric.id, progress.total)} / ${formatMetric(metric.id, progress.target)}`;
    const when = periodLabel(metric.id, period, store.data.state.local_date);
    const onClick = !progress ? () => store.openSettings?.("goal-settings")
      : metric.id === "water" ? openWater : metric.id === "steps" ? openSteps : openCheckIn;
    return element("button", { type: "button", className: `goal-tile${progress?.met ? " met" : ""}${progress?.over ? " over" : ""}`,
      "data-metric": metric.id, onClick,
      "aria-label": `${metric.label}${when}: ${progress ? `${caption}, ${progressText(progress)}` : "no goal yet"}` },
    visual,
    element("strong", { className: "goal-caption" }, caption),
    element("span", { className: "muted tiny" }, progress ? `${progressText(progress)}${when}` : metric.label));
  }

  function partnerRow(profile) {
    const tiles = METRICS.map((metric) => {
      const { progress, visual } = tile(metric, profile.id, 34);
      visual.title = `${metric.label}${periodLabel(metric.id, period, store.data.state.local_date)}: ${progress ? `${formatMetric(metric.id, progress.total)} / ${formatMetric(metric.id, progress.target)}` : "no goal"}`;
      return { progress, visual };
    });
    const withGoals = tiles.filter((item) => item.progress);
    const hit = withGoals.filter((item) => item.progress.met).length;
    return element("div", { className: "goal-partner" },
      element("strong", { className: "grow" }, store.nameFor(profile.id)),
      ...tiles.map((item) => item.visual),
      element("span", { className: "muted small" }, withGoals.length ? `${hit}/${withGoals.length}` : "no goals"));
  }

  function render() {
    const { data } = store;
    if (!data.state) return;
    section.hidden = !data.goals.ready;
    if (!data.goals.ready) return;
    const periods = element("div", { className: "segmented compact" }, ...PERIODS.map((choice) => {
      const segment = button(choice.label, () => { period = choice.id; localStorage.setItem(PERIOD_KEY, period); render(); }, "segment");
      segment.setAttribute("aria-pressed", String(period === choice.id));
      return segment;
    }));
    const bonus = PERIOD_BONUS[period];
    const partners = data.profiles.filter((profile) => profile.id !== store.user.id);
    const rollover = period !== "day" && periodLabel("sleep", period, data.state.local_date)
      ? ` Check-ins log yesterday, so screen time & sleep show last ${period} until tomorrow.` : "";
    section.replaceChildren(
      element("div", { className: "group-head" }, element("h3", { className: "group-title" }, "🎯 Goals"), periods),
      element("div", { className: "goal-grid" }, ...METRICS.map(myTile)),
      ...partners.map(partnerRow),
      element("p", { className: "muted tiny goal-reward" }, bonus
        ? `Hit a goal for the whole ${period}: +${bonus.xp} XP & ${bonus.coins} coins each.${rollover}`
        : `+${DAILY_GOAL_XP} XP for each goal you hit today. Sleep & screen time come from this morning's check-in and count toward today's streak.`));
  }

  const unsubscribe = store.subscribe(render);
  return { node: section, dispose: unsubscribe };
}
