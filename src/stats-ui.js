import { currentAccent } from "./accent.js";
import { chart, sparkline } from "./charts.js";
import { levelProgress } from "./creature.js";
import { addDays, formatDuration } from "./health.js";
import {
  DAILY_GOAL_XP, METRICS, PERIOD_BONUS, dayHit, formatMetric, goalSentence, metricById, periodLabel, progressFor, progressText,
} from "./goals.js";
import { createSheet } from "./sheet.js";
import {
  completionSeries, cumulative, dateRange, resolveLayout, streakSeries, sumByDate, summarize,
} from "./stats.js";
import { button, element } from "./ui.js";
import { formatCups } from "./water.js";

const LAYOUT_KEY = "lifelock:stats-layout";
const RANGE_KEY = "lifelock:stats-range";
const hours = (minutes) => minutes == null ? null : Math.round(minutes / 6) / 10;
const fmtHours = (value) => `${value}h`;
const fmtInt = (value) => Math.round(value).toLocaleString();

function rowFor(ctx, metric, userId, date) {
  const rows = metric.id === "water" ? ctx.data.water.logs : ctx.data.goals.logs;
  return rows.find((row) => row.user_id === userId && row.local_date === date);
}

function goalOf(ctx, metric, userId) {
  const goal = ctx.data.goals.targets.find((row) => row.user_id === userId && row.metric === metric);
  return goal ? Number(goal.daily_target) : null;
}

// Water, screen time, sleep and steps all share one card: daily bars for both of you, your goal line,
// and week/month progress in the details.
function goalCard(id, icon, title, format, note) {
  const metric = metricById(id);
  const scale = (value) => (value == null ? null : id === "screen" || id === "sleep" ? hours(value) : Number(value));
  return { id, icon, title, health: id !== "water", build(ctx) {
    const valuesFor = (userId) => ctx.dates.map((date) => scale(rowFor(ctx, metric, userId, date)?.[metric.column]));
    const mine = valuesFor(ctx.userId);
    const series = [{ label: "You", values: mine, color: metric.color }];
    if (ctx.partnerId) series.push({ label: ctx.partnerName, values: valuesFor(ctx.partnerId), color: ctx.partnerColor });
    const goal = goalOf(ctx, id, ctx.userId);
    const hit = ctx.dates.filter((date) => dayHit(id, rowFor(ctx, metric, ctx.userId, date))).length;
    const stats = summarize(mine);
    const average = stats.average == null ? null
      : id === "screen" || id === "sleep" ? formatDuration(Math.round(stats.average * 60))
        : id === "water" ? `${formatCups(Math.round(stats.average * 4) / 4)} cups` : fmtInt(stats.average);
    const today = ctx.data.state.local_date;
    const periodLine = (period, label) => {
      const progress = progressFor(ctx.data, ctx.userId, id, period, today);
      const last = periodLabel(id, period, today).includes("last");
      return progress ? `${last ? `Last ${period}` : label}: ${formatMetric(id, progress.total)} of ${formatMetric(id, progress.target)} · ${progressText(progress)}` : null;
    };
    const partnerGoal = ctx.partnerId ? goalOf(ctx, id, ctx.partnerId) : null;
    return { headline: average == null ? "No data yet" : `${average} avg`,
      sub: goal == null ? "No goal yet — Settings → Goals" : `goal hit ${hit} day${hit === 1 ? "" : "s"} · ${goalSentence(id, goal)}`,
      spark: mine, sparkType: "bar", type: "bar", series, goal: scale(goal),
      goalLabel: goal == null ? "" : `${metric.atMost ? "limit" : "goal"} ${format(scale(goal))}`, format,
      details: [periodLine("week", "This week"), periodLine("month", "This month"),
        partnerGoal == null ? null : `${ctx.partnerName}'s goal: ${goalSentence(id, partnerGoal)}`, note].filter(Boolean) };
  } };
}

const CARDS = [
  { id: "xp", icon: "⭐", title: "XP over time", build(ctx) {
    const mine = cumulative(sumByDate(ctx.data.ledger, ctx.userId, ctx.dates, (row) => row.xp_delta));
    const series = [{ label: "You", values: mine, color: ctx.accent }];
    if (ctx.partnerId) {
      series.push({ label: ctx.partnerName, color: ctx.partnerColor,
        values: cumulative(sumByDate(ctx.data.ledger, ctx.partnerId, ctx.dates, (row) => row.xp_delta)) });
    }
    const theirs = series[1]?.values.at(-1);
    return { headline: `+${fmtInt(mine.at(-1))} XP`,
      sub: theirs == null ? "earned in this range" : `${ctx.partnerName}: +${fmtInt(theirs)} XP`,
      spark: mine, series, format: fmtInt,
      details: [`Total XP: ${Number(ctx.data.state.xp).toLocaleString()}`, `Level ${levelProgress(Number(ctx.data.state.xp)).level}`] };
  } },
  { id: "coins", icon: "🪙", title: "Coins", build(ctx) {
    const earned = sumByDate(ctx.data.ledger, ctx.userId, ctx.dates, (row) => Math.max(0, row.coin_delta));
    const spent = sumByDate(ctx.data.ledger, ctx.userId, ctx.dates, (row) => Math.min(0, row.coin_delta));
    const totalEarned = summarize(earned).total;
    const totalSpent = Math.abs(summarize(spent).total);
    return { headline: `${Number(ctx.data.state.coins).toLocaleString()} coins`,
      sub: `+${fmtInt(totalEarned)} earned · −${fmtInt(totalSpent)} spent`, spark: earned, sparkType: "bar",
      type: "bar", format: fmtInt, series: [
        { label: "Earned", values: earned, color: ctx.accent },
        { label: "Spent", values: spent, color: "#ff7a85" }],
      details: ["Coins come from finishing your day: 10 + your streak (max 40), plus a bonus every 7 days."] };
  } },
  { id: "completion", icon: "✅", title: "Task completion", build(ctx) {
    const values = completionSeries(ctx.data.dayResults, ctx.userId, ctx.dates);
    const stats = summarize(values);
    const perfect = values.filter((value) => value === 100).length;
    return { headline: stats.average == null ? "No data yet" : `${Math.round(stats.average)}% avg`,
      sub: `${perfect} perfect day${perfect === 1 ? "" : "s"}`, spark: values, type: "bar", sparkType: "bar",
      series: [{ label: "Daily tasks done", values, color: ctx.accent }], format: (value) => `${value}%`,
      details: ["Counts daily tasks and one-time tasks due that day. Voided tasks are skipped."] };
  } },
  { id: "streak", icon: "🔥", title: "Streak history", build(ctx) {
    const values = streakSeries(ctx.data.dayResults, ctx.userId, ctx.dates);
    const stats = summarize(values);
    return { headline: `${ctx.data.state.streak} day${ctx.data.state.streak === 1 ? "" : "s"}`,
      sub: stats.max == null ? "current streak" : `best in range: ${stats.max}`, spark: values,
      series: [{ label: "Streak", values, color: "#ff9f43" }], format: fmtInt,
      details: [`Freezes saved: ${ctx.data.state.freezes}`] };
  } },
  goalCard("water", "💧", "Water", (value) => formatCups(value),
    "Log cups from the 💧 Drink water task. Reaching your goal checks it off automatically."),
  goalCard("screen", "📱", "Screen time", fmtHours, "Lower is better. Weekly & monthly limits need every day logged."),
  goalCard("sleep", "😴", "Sleep", fmtHours),
  goalCard("steps", "👟", "Steps", (value) => value >= 1000 ? `${Math.round(value / 100) / 10}k` : String(value)),
  { id: "goals", icon: "🎯", title: "Goals hit per day", build(ctx) {
    const count = (userId) => ctx.dates.map((date) => {
      const results = METRICS.map((metric) => dayHit(metric.id, rowFor(ctx, metric, userId, date)));
      return results.some((hit) => hit !== null) ? results.filter(Boolean).length : null;
    });
    const mine = count(ctx.userId);
    const series = [{ label: "You", values: mine, color: ctx.accent }];
    if (ctx.partnerId) series.push({ label: ctx.partnerName, values: count(ctx.partnerId), color: ctx.partnerColor });
    const stats = summarize(mine);
    const bonuses = ctx.data.goals.bonuses.filter((row) => row.user_id === ctx.userId && row.active);
    return { headline: stats.total ? `${fmtInt(stats.total)} goals hit` : "No data yet",
      sub: `${bonuses.length} weekly/monthly bonus${bonuses.length === 1 ? "" : "es"} earned`, spark: mine, sparkType: "bar",
      type: "bar", series, goal: METRICS.length, goalLabel: "all 4", format: fmtInt,
      details: [`Each daily hit is +${DAILY_GOAL_XP} XP. A full week is +${PERIOD_BONUS.week.xp} XP & ${PERIOD_BONUS.week.coins} coins; a full month +${PERIOD_BONUS.month.xp} XP & ${PERIOD_BONUS.month.coins} coins — per goal.`] };
  } },];

function loadLayout() {
  try { return resolveLayout(JSON.parse(localStorage.getItem(LAYOUT_KEY)), CARDS.map((card) => card.id)); }
  catch { return resolveLayout(null, CARDS.map((card) => card.id)); }
}

export function mountStats(container, store, isVisible) {
  let layout = loadLayout();
  let range = Number(localStorage.getItem(RANGE_KEY)) || 30;
  const expanded = new Set();
  const totals = element("div", { className: "stat-row" });
  const ranges = element("div", { className: "segmented" });
  const cards = element("div", { className: "stat-cards" });
  container.replaceChildren(
    element("div", { className: "section-heading" },
      element("p", { className: "muted small" }, "You vs your partner over time"),
      button("Customize", openCustomize, "button secondary small-button")),
    totals, ranges, cards);

  function context() {
    const { data, user } = store;
    const partner = data.profiles.find((profile) => profile.id !== user.id);
    const accent = currentAccent();
    return { data, userId: user.id, accent,
      partnerId: partner?.id, partnerName: partner ? store.nameFor(partner.id) : "",
      partnerColor: accent === "#f5b942" ? "#ff6b9a" : "#f5b942",
      dates: dateRange(addDays(data.state.local_date, -1), range) };
  }

  function card(definition, ctx) {
    const info = definition.build(ctx);
    const open = expanded.has(definition.id);
    const summary = element("button", { type: "button", className: "stat-summary", "aria-expanded": String(open) },
      element("span", { className: "stat-card-icon", "aria-hidden": "true" }, definition.icon),
      element("span", { className: "grow" },
        element("span", { className: "muted small" }, definition.title),
        element("strong", { className: "stat-headline" }, info.headline),
        element("span", { className: "muted tiny" }, info.sub)),
      sparkline(info.spark, info.series[0].color, info.sparkType));
    summary.addEventListener("click", () => {
      if (expanded.has(definition.id)) expanded.delete(definition.id); else expanded.add(definition.id);
      render();
    });
    const detail = open ? element("div", { className: "stat-detail" },
      chart({ dates: ctx.dates, series: info.series, type: info.type, goal: info.goal, goalLabel: info.goalLabel, format: info.format }),
      info.series.length > 1 ? element("div", { className: "legend" }, ...info.series.map((item) =>
        element("span", {}, element("i", { style: `background:${item.color}` }), item.label))) : null,
      ...(info.details || []).map((line) => element("p", { className: "muted small" }, line)),
      definition.health ? element("p", { className: "muted tiny" }, "You and your partner can see each other's check-ins.") : null) : null;
    return element("article", { className: `stat-card${open ? " open" : ""}`, "data-card": definition.id }, summary, detail);
  }

  function render() {
    if (!store.data.state) return;
    const { state } = store.data;
    const progress = levelProgress(Number(state.xp));
    totals.replaceChildren(
      ...[["🏅", `Lv ${progress.level}`, "level"], ["⭐", Number(state.xp).toLocaleString(), "total XP"],
        ["🪙", Number(state.coins).toLocaleString(), "coins"], ["🔥", String(state.streak), "streak"]]
        .map(([icon, value, label]) => element("div", { className: "stat-pill" },
          element("span", { className: "stat-icon", "aria-hidden": "true" }, icon), element("strong", {}, value),
          element("span", { className: "muted tiny" }, label))));
    ranges.replaceChildren(...[7, 30, 90].map((days) => {
      const choice = button(`${days} days`, () => {
        range = days;
        localStorage.setItem(RANGE_KEY, String(days));
        render();
      }, "segment");
      choice.setAttribute("aria-pressed", String(range === days));
      return choice;
    }));
    const ctx = context();
    const visible = layout.filter((item) => item.visible);
    cards.replaceChildren(...(visible.length
      ? visible.map((item) => card(CARDS.find((definition) => definition.id === item.id), ctx))
      : [element("p", { className: "empty" }, "All graphs are hidden. Tap Customize to show some.")]));
  }

  function refresh() {
    if (store.data.state && isVisible()) render();
  }

  function openCustomize() {
    const sheet = createSheet("Customize stats");
    const list = element("div", { className: "list-card" });
    const save = () => { localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout)); drawList(); render(); };
    function move(index, delta) {
      const next = index + delta;
      if (next < 0 || next >= layout.length) return;
      [layout[index], layout[next]] = [layout[next], layout[index]];
      save();
    }
    function drawList() {
      list.replaceChildren(...layout.map((item, index) => {
        const definition = CARDS.find((cardDefinition) => cardDefinition.id === item.id);
        const toggle = element("input", { type: "checkbox" });
        toggle.checked = item.visible;
        toggle.addEventListener("change", () => { item.visible = toggle.checked; save(); });
        const up = button("↑", () => move(index, -1), "icon-button");
        up.setAttribute("aria-label", `Move ${definition.title} up`);
        up.disabled = index === 0;
        const down = button("↓", () => move(index, 1), "icon-button");
        down.setAttribute("aria-label", `Move ${definition.title} down`);
        down.disabled = index === layout.length - 1;
        return element("div", { className: "row" },
          element("label", { className: "checkbox-label grow" }, toggle, `${definition.icon} ${definition.title}`), up, down);
      }));
    }
    drawList();
    sheet.body.append(element("p", { className: "muted small" }, "Choose which graphs to show and their order."), list,
      button("Reset to default", () => { layout = resolveLayout(null, CARDS.map((definition) => definition.id)); save(); }, "button secondary"));
    sheet.open();
  }

  const unsubscribe = store.subscribe(refresh);
  return { show: refresh, dispose: unsubscribe };
}
