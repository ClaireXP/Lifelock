import { partnerStyle } from "./accent.js";
import { periodBounds, weekStart } from "./goals.js";
import { addDays } from "./health.js";
import { isBirthday, relativeDays } from "./planner.js";
import { COUNTDOWN_HIDE_EVENT, HIDE_REASONS, hiddenCountdowns, setCountdownHidden, titleKey } from "./countdown-hide.js";
import { rivalryPoints, rivalryScores } from "./rivalry-ui.js";
import { todayCriteria } from "./streak-tiers.js";
import { button, element } from "./ui.js";

// Mirrors lifelock_private.team_challenge (migration 26). Until 2027-01-04 the list rotated every Monday
// from 2026-01-05; after that each week is a seeded random pick that never repeats the week before.
export const CHALLENGES = [
  { id: "water5", metric: "water", goal: 5, icon: "💧", text: "hit the water goal on 5 days" },
  { id: "steps4", metric: "steps", goal: 4, icon: "👟", text: "hit the step goal on 4 days" },
  { id: "sleep5", metric: "sleep", goal: 5, icon: "😴", text: "hit the sleep goal on 5 days" },
  { id: "tasks6", metric: "tasks", goal: 6, icon: "✅", text: "finish all required tasks on 6 days" },
  { id: "streak6", metric: "streak", goal: 6, icon: "🔥", text: "keep the streak going 6 days" },
  { id: "screen4", metric: "screen", goal: 4, icon: "📱", text: "stay within the screen-time goal on 4 days" },
  { id: "perfect2", metric: "perfect", goal: 2, icon: "🌟", text: "have 2 perfect 5/5 days" },
];
export const CHALLENGE_REWARD = 25;
const CLAIM_WINDOW_DAYS = 20;

const weeksSince = (start, week) => Math.round((Date.parse(`${week}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / (7 * 86400000));
const mod7 = (value) => ((value % 7) + 7) % 7;
const shuffleStep = (k) => Math.floor(((k * 2654435761 + 40503) % 4294967296) / 65536) % 6;

export function challengeFor(week) {
  const n = weeksSince("2026-01-05", week);
  const r = weeksSince("2027-01-04", week);
  if (r < 0) return CHALLENGES[mod7(n)];
  let index = mod7(n - r - 1);
  for (let k = 0; k <= r; k += 1) index = (index + 1 + shuffleStep(k)) % 7;
  return CHALLENGES[index];
}

// Finished (settled) days that week that count, like lifelock_private.team_challenge_days.
export function challengeDays(dayResults, userId, week, metric) {
  const end = addDays(week, 6);
  return (dayResults || []).filter((row) => row.user_id === userId && row.local_date >= week && row.local_date <= end
    && row.outcome !== "pending").filter((row) => {
    if (metric === "streak") return row.outcome === "rewarded";
    if (metric === "perfect") return Number(row.snapshot?.hits ?? 0) === 5;
    return row.snapshot?.criteria?.[metric] === true;
  }).length;
}

// Whether today is on track for the challenge so far (not counted until the day is settled).
export function todayOnTrack(data, userId, metric) {
  const today = todayCriteria(data, userId, data.state.local_date);
  if (metric === "streak") return today.safe;
  if (metric === "perfect") return today.met === 5;
  return today.status[metric] === "met";
}

export function challengeWeeks(data, userId) {
  const today = data.state.local_date;
  const members = data.profiles.map((profile) => profile.id);
  const weeks = [];
  for (let week = weekStart(today); week >= addDays(today, -CLAIM_WINDOW_DAYS); week = addDays(week, -7)) {
    const challenge = challengeFor(week);
    const people = members.map((id) => ({ id, days: Math.min(challengeDays(data.dayResults, id, week, challenge.metric), challenge.goal) }));
    const claimed = (data.challengeClaims || []).some((row) => row.week_start === week && row.user_id === userId);
    weeks.push({ week, challenge, people, done: people.length > 0 && people.every((person) => person.days >= challenge.goal), claimed });
  }
  return weeks;
}

function dateOf(event) {
  if (event.start_date) return event.start_date;
  if (!event.start_at) return null;
  const date = new Date(event.start_at);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

// Birthdays and anniversaries in the next `days` days, soonest first, one per name and date,
// skipping titles the user hid ({ [lowercased title]: reason }).
export const COUNTDOWN_DAYS = 28;
export function upcomingCountdowns(events, today, days = COUNTDOWN_DAYS, hidden = {}) {
  const last = addDays(today, days);
  const seen = new Set();
  return (events || []).map((event) => {
    if (hidden[titleKey(event.title)]) return null;
    const birthday = isBirthday(event);
    if (!birthday && !/anniversar/i.test(event.title || "")) return null;
    const date = dateOf(event);
    if (!date || date < today || date > last) return null;
    const title = (event.title || "").trim();
    const key = `${title.toLowerCase()}|${date}`;
    if (seen.has(key)) return null;
    seen.add(key);
    return { title, date, icon: birthday ? "🎂" : "💍" };
  }).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
}

export const RECAP_SEEN_EVENT = "lifelock:recap-seen";
const RECAP_WEEKS = 12;
const RECAP_MONTHS = 2;
const weekTitle = (start) => `Week of ${new Date(`${start}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" })}`;
const monthTitle = (start) => new Date(`${start}T00:00:00Z`).toLocaleDateString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });

export function weekPeriod(start, label = null) {
  return { kind: "week", start, end: addDays(start, 6), label: label || weekTitle(start), title: weekTitle(start) };
}

export function monthPeriod(start) {
  const { end } = periodBounds(start, "month");
  return { kind: "month", start, end: addDays(end, -1), label: monthTitle(start), title: monthTitle(start) };
}

// The week the recap card offers: this week on Sunday (the push arrives Sunday evening), otherwise last week.
export function recapWeek(today) {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  if (weekday === 0) return weekPeriod(weekStart(today), "This week");
  return weekPeriod(weekStart(addDays(weekStart(today), -1)), "Last week");
}

export function recapMonth(today) {
  return monthPeriod(periodBounds(addDays(periodBounds(today, "month").start, -1), "month").start);
}

const inPeriod = (row, period) => row.local_date >= period.start && row.local_date <= period.end;
export function hasActivity(data, userId, period) {
  return [...(data.dayResults || []), ...(data.ledger || [])].some((row) => row.user_id === userId && inPeriod(row, period));
}

const dismissKey = (userId, kind) => `lifelock:${kind === "month" ? "recap-month" : "recap"}-dismissed:${userId}`;
export const recapSeen = (userId, period) => localStorage.getItem(dismissKey(userId, period.kind)) === period.start;
export const markRecapSeen = (userId, period) => localStorage.setItem(dismissKey(userId, period.kind), period.start);

// Recaps to show on Home: last month's and last week's (or this week's on Sunday) until you've seen them.
export function pendingRecaps(userId, data) {
  const today = data.state.local_date;
  return [recapMonth(today), recapWeek(today)].filter((period) => !recapSeen(userId, period) && hasActivity(data, userId, period));
}

// Finished weeks and months for the activity log, minus the ones still waiting on Home.
export function pastSummaries(store, data) {
  const userId = store.user.id;
  const today = data.state.local_date;
  const waiting = new Set(pendingRecaps(userId, data).map((period) => `${period.kind}:${period.start}`));
  const periods = [];
  for (let start = addDays(weekStart(today), -7), n = 0; n < RECAP_WEEKS; start = addDays(start, -7), n += 1) periods.push(weekPeriod(start));
  for (let month = recapMonth(today), n = 0; n < RECAP_MONTHS; month = recapMonth(month.start), n += 1) periods.push(month);
  return periods.filter((period) => period.end < today && !waiting.has(`${period.kind}:${period.start}`) && hasActivity(data, userId, period));
}

export function recapFor(data, userId, partnerId, period) {
  const person = (id) => {
    const scores = rivalryScores(data, id, period.kind, period.end);
    const streakDays = (data.dayResults || []).filter((row) => row.user_id === id && row.outcome === "rewarded" && inPeriod(row, period)).length;
    const coins = (data.ledger || []).filter((row) => row.user_id === id && inPeriod(row, period))
      .reduce((total, row) => total + Math.max(0, Number(row.coin_delta) || 0), 0);
    // Best day: most goals hit, then most XP, then the earliest.
    const best = (data.dayResults || []).filter((row) => row.user_id === id && inPeriod(row, period) && Number(row.snapshot?.hits) > 0)
      .sort((a, b) => Number(b.snapshot.hits) - Number(a.snapshot.hits) || Number(b.xp_awarded || 0) - Number(a.xp_awarded || 0)
        || a.local_date.localeCompare(b.local_date))[0];
    const bestDay = best ? { date: best.local_date, hits: Number(best.snapshot.hits) } : null;
    return { ...scores, streakDays, coins, bestDay, hatched: scores.pets };
  };
  const you = person(userId);
  const them = partnerId ? person(partnerId) : null;
  const [yourPoints, theirPoints] = them ? rivalryPoints(you, them) : [0, 0];
  return { you, them, yourPoints, theirPoints };
}

export function summaryContent(store, data, period) {
  const partner = data.profiles.find((profile) => profile.id !== store.user.id);
  const { you, them, yourPoints, theirPoints } = recapFor(data, store.user.id, partner?.id, period);
  const name = partner ? store.nameFor(partner.id) : null;
  const span = period.kind === "month" ? "month" : "week";
  const line = (icon, label, mine, theirs) => element("div", { className: "row recap-row" },
    element("span", { className: "grow" }, `${icon} ${label}`),
    element("strong", {}, String(mine)),
    them ? element("span", { className: "muted small recap-them" }, `${name}: ${theirs}`) : null);
  const headline = !them ? `Here's how your ${span} went.`
    : yourPoints > theirPoints ? `You won the rivalry ${yourPoints}–${theirPoints}! 🏆`
      : theirPoints > yourPoints ? `${name} won the rivalry ${theirPoints}–${yourPoints}. Next ${span}'s yours! 💪`
        : `Rivalry tied ${yourPoints}–${theirPoints} 🤝`;
  return element("div", { className: "card recap-card" },
    element("p", {}, element("strong", {}, headline)),
    element("div", { className: "list-card" },
      line("🔥", "Streak days", you.streakDays, them?.streakDays),
      line("✅", "Tasks done", you.tasks, them?.tasks),
      line("🎯", "Goals hit", you.goals, them?.goals),
      line("⭐", "XP earned", you.xp.toLocaleString(), them?.xp.toLocaleString()),
      line("🪙", "Coins earned", you.coins.toLocaleString(), them?.coins.toLocaleString()),
      line("🌟", "Best day", bestLabel(you.bestDay, period), bestLabel(them?.bestDay, period)),
      line("🐣", "Pets hatched", you.hatched, them?.hatched)));
}
const bestLabel = (best, period) => !best ? "—"
  : `${new Date(`${best.date}T00:00:00Z`).toLocaleDateString(undefined, period.kind === "month"
    ? { month: "short", day: "numeric", timeZone: "UTC" } : { weekday: "short", timeZone: "UTC" })} · ${best.hits}/5`;
export function challengeCard(store) {
  const node = element("section", { className: "group team-challenge" });
  function render(data) {
    node.hidden = !data.challengesReady || data.profiles.length < 2;
    if (node.hidden) { node.replaceChildren(); return; }
    const [current, ...past] = challengeWeeks(data, store.user.id);
    const claimable = [current, ...past].filter((week) => week.done && !week.claimed);
    const claimButton = (week) => {
      const claim = button(`Claim +${CHALLENGE_REWARD} XP & 🪙${CHALLENGE_REWARD}${week === current ? "" : ` (week of ${week.week.slice(5)})`}`, async () => {
        claim.disabled = true;
        const done = await store.mutate("claim_team_challenge", { p_week_start: week.week },
          `🤝 Team challenge complete! +${CHALLENGE_REWARD} XP and ${CHALLENGE_REWARD} coins.`);
        if (!done) claim.disabled = false;
      }, "button small-button");
      return claim;
    };
    const { challenge } = current;
    const rows = current.people.map((person) => {
      const profile = data.profiles.find((item) => item.id === person.id);
      const name = person.id === store.user.id ? "You" : store.nameFor(person.id);
      const onTrack = person.days < challenge.goal && todayOnTrack(data, person.id, challenge.metric);
      return element("div", { className: `row challenge-row${person.id === store.user.id ? "" : " them"}`, style: person.id === store.user.id ? null : partnerStyle(profile?.accent) },
        element("span", { className: "grow" }, element("strong", {}, name),
          element("span", { className: "muted small" }, onTrack ? " · today's on track" : "")),
        element("span", { className: "challenge-dots", "aria-label": `${person.days} of ${challenge.goal} days` },
          ...Array.from({ length: challenge.goal }, (_, index) =>
            element("span", { className: `challenge-dot${index < person.days ? " done" : ""}`, "aria-hidden": "true" }))),
        element("span", { className: "small" }, `${person.days}/${challenge.goal}`));
    });
    node.replaceChildren(
      element("h3", { className: "group-title" }, "🤝 Team challenge"),
      element("div", { className: "card challenge-card" },
        element("p", {}, element("strong", {}, `${challenge.icon} This week: both of you ${challenge.text}.`)),
        element("div", { className: "list-card" }, ...rows),
        element("p", { className: "muted tiny" },
          `Days count once they're finished. When you've both made it, each of you claims +${CHALLENGE_REWARD} XP and ${CHALLENGE_REWARD} coins.`),
        current.claimed ? element("p", { className: "small" }, "✅ You claimed this week's reward.") : null,
        claimable.length ? element("div", { className: "controls" }, ...claimable.map(claimButton)) : null));
  }
  const unsubscribe = store.subscribe(render);
  return { node, dispose: unsubscribe };
}

export function countdownsCard(store, calendarSync) {
  const node = element("section", { className: "group countdowns", hidden: "" });
  function render() {
    if (!store.data.state || !calendarSync) { node.hidden = true; return; }
    const today = store.data.state.local_date;
    const hidden = hiddenCountdowns(store.user.id);
    const items = upcomingCountdowns(calendarSync.state.events, today, COUNTDOWN_DAYS, hidden).slice(0, 5);
    const hiddenCount = Object.keys(hidden).length;
    node.hidden = !items.length && !hiddenCount;
    if (node.hidden) { node.replaceChildren(); return; }
    if (!items.some((item) => titleKey(item.title) === open)) open = null;
    const rows = items.flatMap((item) => {
      const days = Math.round((Date.parse(`${item.date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
      const isOpen = open === titleKey(item.title);
      const row = element("button", { type: "button", className: "row countdown-row", "aria-expanded": String(isOpen), title: "Hide this from Coming up" },
        element("span", { className: "row-emoji", "aria-hidden": "true" }, item.icon),
        element("span", { className: "grow" }, element("strong", {}, item.title),
          item.icon === "🎂" && days > 0 && days <= 14 ? element("span", { className: "muted small" }, " · 🎁 time to think about a gift") : null),
        element("span", { className: `small countdown-days${days <= 7 ? " soon" : ""}` }, relativeDays(item.date, today)));
      row.addEventListener("click", () => { open = isOpen ? null : titleKey(item.title); render(); });
      if (!isOpen) return [row];
      return [row, element("div", { className: "countdown-actions" },
        ...HIDE_REASONS.map((reason) => button(reason.label, () => setCountdownHidden(store.user.id, item.title, reason.id), "chip")),
        button("Cancel", () => { open = null; render(); }, "link-button"))];
    });
    node.replaceChildren(...[
      element("div", { className: "group-head" },
        element("h3", { className: "group-title" }, "🎂 Coming up"),
        hiddenCount ? button(showHidden ? "Done" : `Hidden (${hiddenCount})`, () => { showHidden = !showHidden; render(); }, "link-button") : null),
      items.length ? element("div", { className: "list-card" }, ...rows)
        : element("p", { className: "muted small" }, `Nothing in the next ${COUNTDOWN_DAYS} days.`),
      showHidden && hiddenCount ? element("div", { className: "list-card countdown-hidden" }, ...Object.entries(hidden).map(([title, reason]) =>
        element("div", { className: "row" },
          element("span", { className: "grow" }, title, element("span", { className: "muted small" }, ` · ${HIDE_REASONS.find((r) => r.id === reason)?.label || "hidden"}`)),
          button("Show again", () => setCountdownHidden(store.user.id, title, null), "link-button")))) : null,
    ].filter(Boolean));
  }
  let open = null;
  let showHidden = false;
  window.addEventListener(COUNTDOWN_HIDE_EVENT, render);
  const stops = [store.subscribe(render), calendarSync?.subscribe(render), () => window.removeEventListener(COUNTDOWN_HIDE_EVENT, render)];
  return { node, dispose: () => stops.forEach((stop) => stop?.()) };
}

export function recapCard(store) {
  const node = element("section", { className: "group weekly-recap", hidden: "" });
  function render(data) {
    const periods = pendingRecaps(store.user.id, data);
    node.hidden = !periods.length;
    node.replaceChildren(...periods.map((period) => element("div", { className: "recap-block", "data-recap": period.kind },
      element("div", { className: "group-head" },
        element("h3", { className: "group-title" }, `${period.kind === "month" ? "🗓️" : "🏆"} ${period.label} in review`),
        button("Got it", () => { markRecapSeen(store.user.id, period); window.dispatchEvent(new Event(RECAP_SEEN_EVENT)); }, "link-button")),
      summaryContent(store, data, period),
      element("p", { className: "muted tiny" }, "After you tap Got it, this stays in your 📜 Activity at the bottom of Home."))));
  }
  const unsubscribe = store.subscribe(render);
  const again = () => render(store.data);
  window.addEventListener(RECAP_SEEN_EVENT, again);
  return { node, dispose: () => { unsubscribe(); window.removeEventListener(RECAP_SEEN_EVENT, again); } };
}