import { liveStreak } from "./streak-tiers.js";
import { ACCENTS, currentAccent, normalizeColor } from "./accent.js";
import { chart, sparkline } from "./charts.js";
import { levelProgress } from "./creature.js";
import { formatDuration } from "./health.js";
import {
  DAILY_GOAL_XP, METRICS, PERIOD_BONUS, dayHit, formatMetric, goalSentence, metricById, periodLabel, progressFor, progressText,
} from "./goals.js";
import { createSheet } from "./sheet.js";
import {
  completionDetail, cumulative, weeklyDetail, dateRange, liveDayTasks, logDateFor, longestStreak, percentOfGoal, resolveLayout,
  streakSeries, sumByDate, summarize,
} from "./stats.js";
import { button, element } from "./ui.js";
import { formatCups } from "./water.js";

const LAYOUT_KEY = "lifelock:stats-layout";
const RANGE_KEY = "lifelock:stats-range";
const HIDDEN_KEY = "lifelock:stats-hidden";
const VIEW_KEY = "lifelock:stats-view";
const hours = (minutes) => minutes == null ? null : Math.round(minutes / 6) / 10;
const fmtHours = (value) => `${value}h`;
const fmtInt = (value) => Math.round(value).toLocaleString();
const fmtPercent = (value) => `${Math.round(value)}%`;
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

// The row that counts toward `date`: sleep and screen time come from the next morning's check-in.
function rowFor(ctx, metric, userId, date) {
  const rows = metric.id === "water" ? ctx.data.water.logs : ctx.data.goals.logs;
  const logDate = logDateFor(metric.id, date);
  return rows.find((row) => row.user_id === userId && row.local_date === logDate);
}

function goalOf(ctx, metric, userId) {
  const goal = ctx.data.goals.targets.find((row) => row.user_id === userId && row.metric === metric);
  return goal ? Number(goal.daily_target) : null;
}

// Water, screen time, sleep and steps: daily totals or % of goal (switchable) for both of you;
// tap a legend item to hide that person.
function goalCard(id, icon, title, format, note) {
  const metric = metricById(id);
  const timed = id === "screen" || id === "sleep";
  const scale = (value) => (value == null ? null : timed ? hours(value) : Number(value));
  const average = (value) => value == null ? null
    : timed ? formatDuration(Math.round(value * 60))
      : id === "water" ? `${formatCups(Math.round(value * 4) / 4)} cups` : fmtInt(value);
  return { id, icon, title, health: id !== "water", build(ctx) {
    const today = ctx.data.state.local_date;
    const person = (userId) => {
      const current = goalOf(ctx, id, userId);
      const rows = ctx.dates.map((date) => rowFor(ctx, metric, userId, date));
      const raw = rows.map((row) => (row?.[metric.column] == null ? null : Number(row[metric.column])));
      const percents = rows.map((row, index) => percentOfGoal(raw[index], row?.[metric.goalColumn] ?? current));
      const hits = rows.map((row) => dayHit(id, row));
      const viable = hits.filter((hit) => hit !== null).length;
      const latest = [...rows].reverse().find((row) => row?.[metric.goalColumn] != null);
      return { goal: current ?? (latest ? Number(latest[metric.goalColumn]) : null), values: raw.map(scale), percents, hit: hits.filter(Boolean).length, viable };
    };
    const me = person(ctx.userId);
    const word = metric.atMost ? "limit" : "goal";
    const series = [
      { key: "you", label: "You", values: me.values, color: metric.color }];
    const percentSeries = [{ key: "you", label: "You", values: me.percents, color: metric.color }];
    let partnerLine = null;
    if (ctx.partnerId) {
      const them = person(ctx.partnerId);
      series.push({ key: "partner", label: ctx.partnerName, values: them.values, color: ctx.partnerColor });
      percentSeries.push({ key: "partner", label: ctx.partnerName, values: them.percents, color: ctx.partnerColor });
      const avg = summarize(them.values).average;
      const pct = summarize(them.percents).average;
      partnerLine = `${ctx.partnerName}: ${avg == null ? "no data" : `${average(avg)} avg`}${pct == null ? "" : ` · ${fmtPercent(pct)} of ${word}`}`
        + (them.goal == null ? "" : ` · ${word} hit ${them.hit} of ${plural(them.viable, "day")}`);
    }
    const avg = summarize(me.values).average;
    const pct = summarize(me.percents).average;
    const periodLine = (period, label) => {
      const progress = progressFor(ctx.data, ctx.userId, id, period, today);
      const last = periodLabel(id, period, today).includes("last");
      return progress ? `${last ? `Last ${period}` : label}: ${formatMetric(id, progress.total)} of ${formatMetric(id, progress.target)} · ${progressText(progress)}` : null;
    };
    return { headline: avg == null ? "No data yet" : `${average(avg)} avg${pct == null ? "" : ` · ${fmtPercent(pct)} of ${word}`}`,
      sub: me.goal == null ? "No goal yet — Settings → Goals" : `${word} hit ${me.hit} of ${plural(me.viable, "day")} · ${goalSentence(id, me.goal)}`,
      spark: me.values, sparkType: "bar", type: "bar", series, views: {
        total: { label: "Total", series, goal: scale(me.goal), goalLabel: me.goal == null ? "" : `${word} ${format(scale(me.goal))}`, format },
        percent: { label: `% of ${word}`, series: percentSeries, goal: 100, goalLabel: `100% = ${word}`, format: fmtPercent } },
      details: [partnerLine, periodLine("week", "This week"), periodLine("month", "This month"),
        timed ? "Each day shows the sleep and screen time logged at that morning's check-in." : null, note].filter(Boolean) };
  } };
}

const CARDS = [
  { id: "streak", icon: "🔥", title: "Streak history", build(ctx) {
    const people = [{ name: "You", current: liveStreak(ctx.data, ctx.userId, ctx.data.state.streak), id: ctx.userId }];
    if (ctx.partnerId) people.push({ name: ctx.partnerName, current: liveStreak(ctx.data, ctx.partnerId, ctx.partner.streak), id: ctx.partnerId });
    for (const entry of people) entry.longest = longestStreak(ctx.data.dayResults, entry.id, entry.current);
    const [me, them] = people;
    const cell = (value, label) => element("div", { className: "streak-cell" },
      element("strong", {}, String(value)), element("span", { className: "muted tiny" }, label));
    return { headline: `${plural(me.current, "day")}`,
      sub: `🏆 Longest ${me.longest}${them ? ` · ${ctx.partnerName}: 🔥 ${them.current} · 🏆 ${them.longest}` : ""}`,
      spark: streakSeries(ctx.data.dayResults, ctx.userId, ctx.dates), series: [{ label: "Streak", values: [], color: "#ff9f43" }],
      body: element("div", { className: "streak-compare" }, ...people.map((entry) => element("div", { className: "streak-person" },
        element("span", { className: "small" }, entry.name),
        element("div", { className: "streak-pair" }, cell(`🔥 ${entry.current}`, "current streak"), cell(`🏆 ${entry.longest}`, "longest streak"))))),
      details: [`Freezes saved: ${ctx.data.state.freezes}`] };
  } },
  { id: "xp", icon: "⭐", title: "XP over time", build(ctx) {
    const mine = cumulative(sumByDate(ctx.data.ledger, ctx.userId, ctx.dates, (row) => row.xp_delta));
    const series = [{ key: "you", label: "You", values: mine, color: ctx.accent }];
    if (ctx.partnerId) {
      series.push({ key: "partner", label: ctx.partnerName, color: ctx.partnerColor,
        values: cumulative(sumByDate(ctx.data.ledger, ctx.partnerId, ctx.dates, (row) => row.xp_delta)) });
    }
    const theirs = series[1]?.values.at(-1);
    return { headline: `+${fmtInt(mine.at(-1))} XP`,
      sub: theirs == null ? "earned in this range" : `${ctx.partnerName}: +${fmtInt(theirs)} XP`,
      spark: mine, series, format: fmtInt,
      details: [`Total XP: ${Number(ctx.data.state.xp).toLocaleString()}`, `Level ${levelProgress(Number(ctx.data.state.xp)).level}`] };
  } },
  { id: "completion", icon: "✅", title: "Task completion", build(ctx) {
    const today = ctx.data.state.local_date;
    const detail = (userId) => completionDetail(ctx.data.dayResults, userId, ctx.dates, today, liveDayTasks(ctx.data, userId, today));
    const summary = (result) => {
      const average = summarize(result.percent).average;
      return { average, done: summarize(result.done).total, total: summarize(result.total).total,
        perfect: result.percent.filter((value) => value === 100).length };
    };
    const ratio = (met, total) => (total ? `${met}/${total} · ${fmtPercent((100 * met) / total)}` : "—");
    const tallies = [];
    const tally = (name, userId, result) => {
      const weekly = weeklyDetail(ctx.data.dayResults, ctx.data, userId, ctx.dates, today);
      tallies.push([name, ratio(result.done, result.total), ratio(weekly.met, weekly.total)]);
    };
    const mine = detail(ctx.userId);
    const me = summary(mine);
    tally("You", ctx.userId, me);
    const series = [{ key: "you", label: "You", values: mine.done, color: ctx.accent }];
    const percentSeries = [{ key: "you", label: "You", values: mine.percent, color: ctx.accent }];
    let partnerLine = null;
    if (ctx.partnerId) {
      const theirs = detail(ctx.partnerId);
      const them = summary(theirs);
      tally(ctx.partnerName, ctx.partnerId, them);
      series.push({ key: "partner", label: ctx.partnerName, values: theirs.done, color: ctx.partnerColor });
      percentSeries.push({ key: "partner", label: ctx.partnerName, values: theirs.percent, color: ctx.partnerColor });
      partnerLine = `${ctx.partnerName}: ${them.average == null ? "no data" : `${fmtPercent(them.average)} avg`} · ${plural(them.done, "task")} done · ${plural(them.perfect, "perfect day")}`;
    }
    return { headline: me.average == null ? "No data yet" : `${fmtPercent(me.average)} avg · ${plural(me.done, "task")}`,
      sub: partnerLine || plural(me.perfect, "perfect day"), spark: mine.percent, sparkType: "bar", type: "bar", series, views: {
        total: { label: "Tasks done", series, format: fmtInt },
        percent: { label: "% done", series: percentSeries, goal: 100, goalLabel: "all done", format: fmtPercent } },
      extra: element("table", { className: "completion-table" },
        element("thead", {}, element("tr", {}, element("th", {}, ""), element("th", {}, "Daily tasks"), element("th", {}, "Weekly tasks"))),
        element("tbody", {}, ...tallies.map(([name, daily, weekly]) => element("tr", {},
          element("th", { scope: "row" }, name), element("td", {}, daily), element("td", {}, weekly))))),
      details: [`You: ${plural(me.perfect, "perfect day")}`,
        "Daily counts daily tasks and one-time tasks due that day, including today so far. Weekly counts each weekly task once per week (Mon–Sun), including this week so far. Voided tasks are skipped."] };
  } },
  { id: "goals", icon: "🎯", title: "Goals hit per day", build(ctx) {
    const count = (userId) => ctx.dates.map((date) => {
      const results = METRICS.map((metric) => dayHit(metric.id, rowFor(ctx, metric, userId, date)));
      return results.some((hit) => hit !== null) ? results.filter(Boolean).length : null;
    });
    const mine = count(ctx.userId);
    const series = [{ key: "you", label: "You", values: mine, color: ctx.accent }];
    if (ctx.partnerId) series.push({ key: "partner", label: ctx.partnerName, values: count(ctx.partnerId), color: ctx.partnerColor });
    const stats = summarize(mine);
    const bonuses = ctx.data.goals.bonuses.filter((row) => row.user_id === ctx.userId && row.active);
    return { headline: stats.total ? `${fmtInt(stats.total)} goals hit` : "No data yet",
      sub: `${bonuses.length} weekly/monthly bonus${bonuses.length === 1 ? "" : "es"} earned`, spark: mine, sparkType: "bar",
      type: "bar", series, goal: METRICS.length, goalLabel: "all 4", format: fmtInt,
      details: ["Sleep and screen time count toward the day of the morning check-in that logged them.",
        `Each daily hit is +${DAILY_GOAL_XP} XP. A full week is +${PERIOD_BONUS.week.xp} XP & ${PERIOD_BONUS.week.coins} coins; a full month +${PERIOD_BONUS.month.xp} XP & ${PERIOD_BONUS.month.coins} coins — per goal.`] };
  } },
  goalCard("water", "💧", "Water", (value) => formatCups(value),
    "Log cups from the 💧 Drink water task. Reaching your goal checks it off automatically."),
  goalCard("steps", "👟", "Steps", (value) => value >= 1000 ? `${Math.round(value / 100) / 10}k` : String(value)),
  goalCard("screen", "📱", "Screen time", fmtHours, "Lower is better. Weekly & monthly limits need every day logged."),
  goalCard("sleep", "😴", "Sleep", fmtHours),
  { id: "coins", icon: "🪙", title: "Coins", build(ctx) {
    const earned = sumByDate(ctx.data.ledger, ctx.userId, ctx.dates, (row) => Math.max(0, row.coin_delta));
    const spent = sumByDate(ctx.data.ledger, ctx.userId, ctx.dates, (row) => Math.min(0, row.coin_delta));
    const totalEarned = summarize(earned).total;
    const totalSpent = Math.abs(summarize(spent).total);
    return { headline: `${Number(ctx.data.state.coins).toLocaleString()} coins`,
      sub: `+${fmtInt(totalEarned)} earned · −${fmtInt(totalSpent)} spent`, spark: earned, sparkType: "bar",
      type: "bar", format: fmtInt, series: [
        { key: "earned", label: "Earned", values: earned, color: ctx.accent },
        { key: "spent", label: "Spent", values: spent, color: "#ff7a85" }],
      details: ["Coins come from finishing your day: 5 for 3/5 goals, 10 for 4/5, 15 for 5/5, plus streak milestones."] };
  } },
];

// Your partner's own accent, unless it matches yours; then the first preset that doesn't.
function partnerColorFor(theirs, mine) {
  const color = normalizeColor(theirs) || ACCENTS[0].color;
  return color !== mine ? color : ACCENTS.find((item) => item.color !== mine).color;
}

function loadHidden() {
  try { return new Set(JSON.parse(localStorage.getItem(HIDDEN_KEY)) || []); }
  catch { return new Set(); }
}
function loadLayout() {
  try { return resolveLayout(JSON.parse(localStorage.getItem(LAYOUT_KEY)), CARDS.map((card) => card.id)); }
  catch { return resolveLayout(null, CARDS.map((card) => card.id)); }
}

export function mountStats(container, store, isVisible) {
  let layout = loadLayout();
  let range = Number(localStorage.getItem(RANGE_KEY)) || 30;
  const expanded = new Set();
  const hidden = loadHidden();
  let views = {};
  try { views = JSON.parse(localStorage.getItem(VIEW_KEY)) || {}; } catch { views = {}; }
  const ranges = element("div", { className: "segmented" });
  const cards = element("div", { className: "stat-cards" });
  container.replaceChildren(
    element("div", { className: "section-heading" },
      element("p", { className: "muted small" }, "You vs your partner over the last days, including today"),
      button("Customize", openCustomize, "button secondary small-button")),
    ranges, cards);

  function context() {
    const { data, user } = store;
    const partner = data.profiles.find((profile) => profile.id !== user.id);
    const accent = currentAccent();
    return { data, userId: user.id, accent, partner,
      partnerId: partner?.id, partnerName: partner ? store.nameFor(partner.id) : "",
      partnerColor: partnerColorFor(partner?.accent, accent),
      dates: dateRange(data.state.local_date, range) };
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
    const viewIds = info.views ? Object.keys(info.views) : [];
    const viewId = viewIds.includes(views[definition.id]) ? views[definition.id] : viewIds[0];
    const view = info.views ? { ...info, ...info.views[viewId] } : info;
    const switcher = viewIds.length ? element("div", { className: "segmented view-switch", role: "group", "aria-label": `${definition.title} view` },
      ...viewIds.map((id) => {
        const choice = button(info.views[id].label, () => {
          views[definition.id] = id;
          localStorage.setItem(VIEW_KEY, JSON.stringify(views));
          render();
        }, "segment");
        choice.setAttribute("aria-pressed", String(id === viewId));
        return choice;
      })) : null;
    const shown = view.series.filter((item) => !hidden.has(`${definition.id}:${item.key}`));
    const legend = view.series.length > 1 ? element("div", { className: "legend" }, ...view.series.map((item) => {
      const id = `${definition.id}:${item.key}`;
      const visible = !hidden.has(id);
      return element("button", { type: "button", className: `legend-item${visible ? "" : " off"}`, "aria-pressed": String(visible),
        title: visible ? `Hide ${item.label}` : `Show ${item.label}`, onClick: () => {
          if (hidden.has(id)) hidden.delete(id); else hidden.add(id);
          localStorage.setItem(HIDDEN_KEY, JSON.stringify([...hidden]));
          render();
        } }, element("i", { style: `--swatch:${item.color}` }), item.label);
    })) : null;
    const detail = open ? element("div", { className: "stat-detail" },
      switcher,
      info.body || (shown.length
        ? chart({ dates: ctx.dates, series: shown, type: view.type, goal: view.goal, goalLabel: view.goalLabel, format: view.format })
        : element("p", { className: "empty" }, "Everyone is hidden. Tap a name below to show them.")),
      info.body ? null : legend,
      info.extra || null,
      ...(info.details || []).map((line) => element("p", { className: "muted small" }, line)),
      definition.health ? element("p", { className: "muted tiny" }, "You and your partner can see each other's check-ins.") : null) : null;
    return element("article", { className: `stat-card${open ? " open" : ""}`, "data-card": definition.id }, summary, detail);
  }

  function render() {
    if (!store.data.state) return;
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
