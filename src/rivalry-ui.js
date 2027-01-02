import { partnerStyle } from "./accent.js";
import { dayHit, formatMetric, METRICS, periodBounds } from "./goals.js";
import { addDays } from "./health.js";
import { petState } from "./pets-ui.js";
import { button, element } from "./ui.js";

const PERIOD_KEY = "lifelock:rivalry-period";
const inRange = (date, { start, end }) => date >= start && date < end;
const sum = (rows, pick) => rows.reduce((total, row) => total + Number(pick(row) || 0), 0);

// Current daily target for a member; water falls back to the water settings like the water sheet does.
export function currentGoal(data, userId, metric) {
  const target = data.goals?.targets?.find((row) => row.user_id === userId && row.metric === metric)?.daily_target;
  if (target != null) return Number(target);
  const cups = metric === "water" ? data.water.settings?.find((row) => row.user_id === userId)?.goal_cups : null;
  return cups != null ? Number(cups) : null;
}

// Average share of each day's own water goal (capped at 100% a day) over the period so far,
// so someone with a bigger goal doesn't win just by drinking more cups.
export function waterGoalPercent(data, userId, rows, range, today) {
  const fallback = currentGoal(data, userId, "water") ?? 8;
  const last = today < range.end ? today : addDays(range.end, -1);
  let days = 0;
  let share = 0;
  for (let day = range.start; day <= last; day = addDays(day, 1)) days += 1;
  for (const row of rows) {
    if (row.local_date > last) continue;
    const goal = Number(row.goal_cups ?? fallback);
    share += goal > 0 ? Math.min(1, Number(row.cups || 0) / goal) : 0;
  }
  return days ? Math.round((share / days) * 100) : 0;
}

// Head-to-head numbers for one member over the period containing `today`.
export function rivalryScores(data, userId, period, today) {
  const range = periodBounds(today, period);
  const mine = (rows) => rows.filter((row) => row.user_id === userId && inRange(row.local_date, range));
  const water = mine(data.water.logs);
  const health = mine(data.goals.logs);
  const goalsHit = METRICS.reduce((total, metric) =>
    total + (metric.id === "water" ? water : health).filter((row) => dayHit(metric.id, row)).length, 0);
  const hatched = (data.pets.owned || []).filter((row) => row.user_id === userId && row.hatched_at
    && inRange(row.hatched_at.slice(0, 10), range)).length;
  return {
    xp: sum(mine(data.ledger), (row) => row.xp_delta),
    goals: goalsHit,
    tasks: mine(data.completions).filter((row) => row.completed !== false).length,
    water: waterGoalPercent(data, userId, water, range, today),
    steps: sum(health, (row) => row.steps),
    sleep: health.filter((row) => dayHit("sleep", row)).length,
    screen: health.filter((row) => dayHit("screen", row)).length,
    pets: hatched,
  };
}

const days = (n) => `${n} day${n === 1 ? "" : "s"}`;

const CATEGORIES = [
  { id: "xp", icon: "⭐", label: "XP earned", format: (n) => n.toLocaleString() },
  { id: "goals", icon: "🎯", label: "Goals hit", format: (n) => n.toLocaleString() },
  { id: "tasks", icon: "✅", label: "Tasks done", format: (n) => n.toLocaleString() },
  { id: "water", icon: "💧", label: "Water goal", format: (n) => `${n}%` },
  { id: "steps", icon: "👟", label: "Steps", format: (n) => n.toLocaleString() },
  { id: "sleep", icon: "😴", label: "Sleep goal hit", format: days },
  { id: "screen", icon: "📱", label: "Screen goal hit", format: days },
  { id: "pets", icon: "🐣", label: "Pets hatched", format: (n) => n.toLocaleString(), scored: false },
];

// One point per scored category won. Pets are shown but not scored: some are far harder to hatch.
export function rivalryPoints(you, them) {
  return CATEGORIES.filter((category) => category.scored !== false).reduce(([a, b], { id }) =>
    [a + (you[id] > them[id] ? 1 : 0), b + (them[id] > you[id] ? 1 : 0)], [0, 0]);
}

export function rivalryCard(store) {
  const node = element("section", { className: "group rivalry", id: "rivalry" });
  let period = localStorage.getItem(PERIOD_KEY) === "month" ? "month" : "week";

  function render(data) {
    const partner = data.profiles.find((profile) => profile.id !== store.user.id);
    node.hidden = !partner;
    if (!partner) return;
    const name = store.nameFor(partner.id);
    const today = data.state.local_date;
    const you = rivalryScores(data, store.user.id, period, today);
    const them = rivalryScores(data, partner.id, period, today);
    const [yourPoints, theirPoints] = rivalryPoints(you, them);
    const rows = CATEGORIES.map((category) => {
      const a = you[category.id];
      const b = them[category.id];
      const scored = category.scored !== false;
      const max = Math.max(a, b, 1);
      return element("div", { className: `versus-row${scored ? "" : " unscored"}`, "aria-label": `${category.label}${scored ? "" : " (not scored)"}: you ${category.format(a)}, ${name} ${category.format(b)}` },
        element("span", { className: `versus-value${scored && a > b ? " win" : ""}` }, category.format(a)),
        element("div", { className: "versus-bars", "aria-hidden": "true" },
          element("span", { className: "versus-bar you", style: `width:${(a / max) * 100}%` }),
          element("span", { className: "versus-label" }, `${category.icon} ${category.label}${scored ? "" : " · just for fun"}`),
          element("span", { className: "versus-bar them", style: `width:${(b / max) * 100}%` })),
        element("span", { className: `versus-value right${scored && b > a ? " win" : ""}` }, category.format(b)));
    });
    const lead = yourPoints > theirPoints ? "You're ahead! 🏆" : theirPoints > yourPoints ? `${name} is ahead — catch up! 💪` : "Dead even 🤝";
    const segmented = element("div", { className: "segmented compact" }, ...["week", "month"].map((id) => {
      const segment = button(id === "week" ? "Week" : "Month", () => {
        period = id;
        localStorage.setItem(PERIOD_KEY, id);
        render(store.data);
      }, "segment");
      segment.setAttribute("aria-pressed", String(period === id));
      return segment;
    }));
    const petsReady = data.pets.ready;
    const theirPets = petsReady ? petState(store, partner.id) : null;
    const yourPets = petsReady ? petState(store) : null;
    node.replaceChildren(...[
      element("div", { className: "group-head" },
        element("h3", { className: "group-title" }, "⚔️ Rivalry"),
        segmented),
      element("div", { className: "card rivalry-card", style: partnerStyle(partner.accent) },
        element("div", { className: "scoreboard", "aria-label": `This ${period}: you ${yourPoints}, ${name} ${theirPoints}` },
          element("span", { className: `score${yourPoints > theirPoints ? " win" : ""}` }, element("small", {}, "You"), String(yourPoints)),
          element("span", { className: "score-dash", "aria-hidden": "true" }, "–"),
          element("span", { className: `score${theirPoints > yourPoints ? " win" : ""}` }, element("small", {}, name), String(theirPoints))),
        element("p", { className: "muted small center" }, `${lead} · this ${period}, one point per category (pets aren't scored)`),
        ...rows,
        petsReady ? element("div", { className: "versus-row pets-total" },
          element("span", { className: "versus-value" }, `${yourPets.hatched.length} · 🌟${yourPets.legendary.length}`),
          element("span", { className: "versus-label center muted small" }, "🐾 Collection (all time)"),
          element("span", { className: "versus-value right" }, `${theirPets.hatched.length} · 🌟${theirPets.legendary.length}`)) : null,
        element("div", { className: "goal-compare" },
          element("p", { className: "muted small center" }, "🎯 Daily goals"),
          ...METRICS.map((metric) => {
            const show = (id) => {
              const goal = currentGoal(data, id, metric.id);
              if (goal == null) return "not set";
              const value = formatMetric(metric.id, goal);
              return metric.id === "screen" ? `≤ ${value}` : metric.id === "sleep" ? `${value}+` : value;
            };
            const mine = show(store.user.id);
            const theirs = show(partner.id);
            return element("div", { className: "versus-row goal-row", "aria-label": `${metric.label} goal: you ${mine}, ${name} ${theirs}` },
              element("span", { className: "versus-value" }, mine),
              element("span", { className: "versus-label center muted small" }, `${metric.icon} ${metric.label}`),
              element("span", { className: "versus-value right" }, theirs));
          })))]
      .filter(Boolean));
  }

  const unsubscribe = store.subscribe(render);
  return { node, dispose: unsubscribe };
}
