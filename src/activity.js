import { pastSummaries, RECAP_SEEN_EVENT, summaryContent } from "./couple-ui.js";
import { addDays } from "./health.js";
import { KUDOS_SIZES } from "./kudos-ui.js";
import { localDay } from "./planner.js";
import { button, element } from "./ui.js";

// Timestamps are stored in UTC; an evening hatch must land on the local day it happened.
const dayOf = (timestamp) => {
  const date = timestamp ? new Date(timestamp) : null;
  return date && !Number.isNaN(date.getTime()) ? localDay(date) : "";
};

const PAGE = 25;
const GOAL_PARTS = [
  { source: "water", column: "xp", label: "💧 water" },
  { source: "health", column: "steps_xp", label: "👟 steps" },
  { source: "health", column: "sleep_xp", label: "😴 sleep" },
  { source: "health", column: "screen_xp", label: "📱 screen time" },
];
const METRIC_ICONS = { water: "💧", steps: "👟", sleep: "😴", screen: "📱" };

const quoted = (title) => (title ? `“${title}”` : "a task");
const at = (row, date) => row?.created_at || row?.updated_at || `${date}T12:00:00`;

// Everything that changed your XP or coins (plus kudos and hatches), newest first.
// Goal XP is grouped per day because the server pays it in many small increments.
export function activityEntries(data, userId, { nameFor = () => "Your partner" } = {}) {
  const titles = new Map([...(data.tasks || []), ...(data.offers || []).map((offer) => offer.task).filter(Boolean)]
    .map((task) => [task.id, task.title]));
  const title = (id) => quoted(titles.get(id));
  const results = new Map((data.dayResults || []).filter((row) => row.user_id === userId).map((row) => [row.local_date, row]));
  const entries = [];
  const goalDays = new Map();
  for (const row of data.ledger || []) {
    if (row.user_id !== userId) continue;
    const xp = Number(row.xp_delta) || 0;
    const coins = Number(row.coin_delta) || 0;
    const base = { date: row.local_date, at: at(row, row.local_date), xp, coins };
    switch (row.kind) {
      case "health_reward": {
        const day = goalDays.get(row.local_date) || { ...base, xp: 0, coins: 0, kind: "goals" };
        day.xp += xp; day.coins += coins;
        if (day.at < base.at) day.at = base.at;
        goalDays.set(row.local_date, day);
        break;
      }
      case "task_done":
        entries.push({ ...base, kind: "task", icon: xp < 0 ? "↩️" : "✅", text: xp < 0 ? `Unchecked ${title(row.task_id)}` : `Completed ${title(row.task_id)}` });
        break;
      case "day_reward": {
        const hits = results.get(row.local_date)?.snapshot?.hits;
        entries.push({ ...base, kind: "streak", icon: "🔥", text: hits ? `Streak day kept · ${hits}/5 goals` : "Streak day kept" });
        break;
      }
      case "streak_milestone": {
        const streak = results.get(row.local_date)?.snapshot?.milestone?.streak ?? results.get(row.local_date)?.streak;
        entries.push({ ...base, kind: "milestone", icon: "🏁", text: streak ? `${streak}-day streak milestone!` : "Streak milestone!" });
        break;
      }
      case "kudos": break; // shown from the kudos table, which also has the sender and cheers
      case "freeze_purchase": entries.push({ ...base, kind: "shop", icon: "❄️", text: "Bought a streak freeze" }); break;
      case "reward_purchase": entries.push({ ...base, kind: "shop", icon: "🛍️", text: "Bought a reward" }); break;
      case "task_void": entries.push({ ...base, kind: "shop", icon: "🎟️", text: `Used coins to skip ${title(row.task_id)}` }); break;
      case "team_challenge": entries.push({ ...base, kind: "challenge", icon: "🤝", text: "Team challenge reward" }); break;
      default: entries.push({ ...base, kind: "other", icon: "⭐", text: "Reward" });
    }
  }
  const rowFor = (rows, date) => (rows || []).find((row) => row.user_id === userId && row.local_date === date);
  for (const day of goalDays.values()) {
    if (!day.xp && !day.coins) continue;
    const rows = { water: rowFor(data.water?.logs, day.date), health: rowFor(data.goals?.logs, day.date) };
    const parts = GOAL_PARTS.filter((part) => Number(rows[part.source]?.[part.column]) > 0).map((part) => part.label);
    const bonuses = (data.goals?.bonuses || []).filter((row) => row.user_id === userId && row.active && Number(row.xp) > 0
      && dayOf(row.updated_at) === day.date)
      .map((row) => `${METRIC_ICONS[row.metric] || "🎯"} ${row.period}ly ${row.metric === "screen" ? "screen time" : row.metric} bonus`);
    const all = [...parts, ...bonuses];
    entries.push({ ...day, icon: day.xp < 0 ? "✏️" : "🎯",
      text: day.xp < 0 ? "Goal XP corrected" : all.length ? `Goals: ${all.join(", ")}` : "Goal XP" });
  }
  for (const row of data.kudos || []) {
    const size = KUDOS_SIZES.find((item) => item.id === row.size);
    const what = `${size?.emoji || "🎉"} ${size?.id === "cheer" ? "a cheer" : "kudos"}`;
    const note = row.note ? ` · “${row.note}”` : "";
    if (row.to_user === userId) {
      entries.push({ date: row.local_date, at: at(row, row.local_date), xp: Number(row.xp) || 0, coins: 0, kind: "kudos", icon: "🎉",
        text: `${nameFor(row.from_user)} sent ${what} for ${title(row.task_id)}${note}` });
    } else if (row.from_user === userId) {
      entries.push({ date: row.local_date, at: at(row, row.local_date), xp: 0, coins: 0, kind: "kudos", icon: "💌",
        text: `You sent ${nameFor(row.to_user)} ${what} for ${title(row.task_id)}${note}` });
    }
  }
  for (const row of data.pets?.owned || []) {
    if (row.user_id !== userId || !row.hatched_at) continue;
    const species = (data.pets.species || []).find((item) => item.id === row.species_id);
    const date = dayOf(row.hatched_at);
    entries.push({ date, at: row.hatched_at, xp: 0, coins: 0, kind: "pet", icon: species?.emoji || "🐣",
      text: `Hatched ${row.name || (species ? `a ${species.name}` : "a new pet")}!` });
  }
  return entries.sort((a, b) => b.date.localeCompare(a.date) || String(b.at).localeCompare(String(a.at)));
}

export function dayHeading(date, today) {
  if (date === today) return "Today";
  if (date === addDays(today, -1)) return "Yesterday";
  const [year, month, day] = date.split("-").map(Number);
  const value = new Date(Date.UTC(year, month - 1, day));
  return value.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC",
    ...(date.slice(0, 4) === today.slice(0, 4) ? {} : { year: "numeric" }) });
}

// Entries and finished week/month summaries merged, newest first; a summary sits on its last day.
export function activityFeed(data, userId, summaries, options) {
  const items = [...activityEntries(data, userId, options),
    ...summaries.map((period) => ({ date: period.end, at: `${period.end}T23:59:59`, kind: "summary", period }))];
  return items.sort((a, b) => b.date.localeCompare(a.date) || String(b.at).localeCompare(String(a.at)));
}

function amounts(entry) {
  const parts = [];
  if (entry.xp) parts.push(element("span", { className: `activity-amount${entry.xp < 0 ? " minus" : ""}` }, `${entry.xp > 0 ? "+" : "−"}${Math.abs(entry.xp)} XP`));
  if (entry.coins) parts.push(element("span", { className: `activity-amount coins${entry.coins < 0 ? " minus" : ""}` }, `${entry.coins > 0 ? "+" : "−"}🪙${Math.abs(entry.coins)}`));
  return parts.length ? element("span", { className: "activity-amounts" }, ...parts) : null;
}

export function activityCard(store) {
  const node = element("section", { className: "group activity", id: "activity" });
  let shown = PAGE;
  const open = new Set();
  function render(data) {
    if (!data.state) return;
    const today = data.state.local_date;
    const summaries = pastSummaries(store, data);
    const feed = activityFeed(data, store.user.id, summaries, { nameFor: (id) => store.nameFor(id) });
    const rows = [];
    let lastDate = null;
    for (const item of feed.slice(0, shown)) {
      if (item.date !== lastDate) {
        rows.push(element("div", { className: "activity-day muted tiny" }, dayHeading(item.date, today)));
        lastDate = item.date;
      }
      if (item.kind === "summary") {
        const id = `${item.period.kind}:${item.period.start}`;
        const expanded = open.has(id);
        rows.push(element("div", { className: "activity-summary" },
          element("button", { type: "button", className: "row activity-row summary-toggle", "aria-expanded": String(expanded),
            onClick: () => { if (expanded) open.delete(id); else open.add(id); render(store.data); } },
          element("span", { className: "row-emoji", "aria-hidden": "true" }, item.period.kind === "month" ? "🗓️" : "🏆"),
          element("span", { className: "grow" }, element("strong", {}, `${item.period.title} in review`)),
          element("span", { className: "chevron", "aria-hidden": "true" }, expanded ? "▾" : "›")),
          expanded ? summaryContent(store, data, item.period) : null));
        continue;
      }
      rows.push(element("div", { className: `row activity-row kind-${item.kind}` },
        element("span", { className: "row-emoji", "aria-hidden": "true" }, item.icon),
        element("span", { className: "grow activity-text" }, item.text),
        amounts(item)));
    }
    node.replaceChildren(...[
      element("h3", { className: "group-title" }, "📜 Activity"),
      feed.length
        ? element("div", { className: "list-card activity-list" }, ...rows)
        : element("p", { className: "muted small" }, "XP, coins, kudos and hatches will show up here."),
      feed.length > shown ? button(`Show more (${feed.length - shown} older)`, () => { shown += PAGE; render(store.data); }, "link-button activity-more") : null,
    ].filter(Boolean));
  }
  const unsubscribe = store.subscribe(render);
  const again = () => render(store.data);
  window.addEventListener(RECAP_SEEN_EVENT, again);
  return { node, dispose: () => { unsubscribe(); window.removeEventListener(RECAP_SEEN_EVENT, again); } };
}
