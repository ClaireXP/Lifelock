import { partnerStyle } from "./accent.js";
import { weekStart } from "./goals.js";
import { addDays } from "./health.js";
import { isBirthday, relativeDays } from "./planner.js";
import { rivalryPoints, rivalryScores } from "./rivalry-ui.js";
import { todayCriteria } from "./streak-tiers.js";
import { button, element } from "./ui.js";

// Mirrors lifelock_private.team_challenge (migration 25): the list rotates every Monday from 2026-01-05.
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

export function challengeFor(week) {
  const weeks = Math.round((Date.parse(`${week}T00:00:00Z`) - Date.parse("2026-01-05T00:00:00Z")) / (7 * 86400000));
  return CHALLENGES[((weeks % 7) + 7) % 7];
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

// Birthdays and anniversaries in the next `days` days, soonest first, one per name and date.
export function upcomingCountdowns(events, today, days = 60) {
  const last = addDays(today, days);
  const seen = new Set();
  return (events || []).map((event) => {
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

// The week the recap covers: this week on Sunday, last week on Monday and Tuesday, otherwise none.
export function recapWeek(today) {
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  if (weekday === 0) return { start: weekStart(today), end: today, label: "This week" };
  if (weekday === 1 || weekday === 2) {
    const end = addDays(weekStart(today), -1);
    return { start: weekStart(end), end, label: "Last week" };
  }
  return null;
}

export function recapFor(data, userId, partnerId, week) {
  const person = (id) => {
    const scores = rivalryScores(data, id, "week", week.end);
    const streakDays = (data.dayResults || []).filter((row) => row.user_id === id && row.outcome === "rewarded"
      && row.local_date >= week.start && row.local_date <= week.end).length;
    return { ...scores, streakDays };
  };
  const you = person(userId);
  const them = partnerId ? person(partnerId) : null;
  const [yourPoints, theirPoints] = them ? rivalryPoints(you, them) : [0, 0];
  return { you, them, yourPoints, theirPoints };
}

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
    const items = upcomingCountdowns(calendarSync.state.events, today).slice(0, 5);
    node.hidden = !items.length;
    if (!items.length) { node.replaceChildren(); return; }
    node.replaceChildren(
      element("h3", { className: "group-title" }, "🎂 Coming up"),
      element("div", { className: "list-card" }, ...items.map((item) => {
        const days = Math.round((Date.parse(`${item.date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000);
        return element("div", { className: "row" },
          element("span", { className: "row-emoji", "aria-hidden": "true" }, item.icon),
          element("span", { className: "grow" }, element("strong", {}, item.title),
            item.icon === "🎂" && days > 0 && days <= 14 ? element("span", { className: "muted small" }, " · 🎁 time to think about a gift") : null),
          element("span", { className: `small countdown-days${days <= 7 ? " soon" : ""}` }, relativeDays(item.date, today)));
      })));
  }
  const stops = [store.subscribe(render), calendarSync?.subscribe(render)];
  return { node, dispose: () => stops.forEach((stop) => stop?.()) };
}

export function recapCard(store) {
  const node = element("section", { className: "group weekly-recap", hidden: "" });
  const key = () => `lifelock:recap-dismissed:${store.user.id}`;
  function render(data) {
    const week = recapWeek(data.state.local_date);
    const partner = data.profiles.find((profile) => profile.id !== store.user.id);
    node.hidden = !week || localStorage.getItem(key()) === week.start;
    if (node.hidden) { node.replaceChildren(); return; }
    const { you, them, yourPoints, theirPoints } = recapFor(data, store.user.id, partner?.id, week);
    const name = partner ? store.nameFor(partner.id) : null;
    const line = (icon, label, mine, theirs) => element("div", { className: "row recap-row" },
      element("span", { className: "grow" }, `${icon} ${label}`),
      element("strong", {}, String(mine)),
      them ? element("span", { className: "muted small recap-them" }, `${name}: ${theirs}`) : null);
    const headline = !them ? "Here's how your week went."
      : yourPoints > theirPoints ? `You won the rivalry ${yourPoints}–${theirPoints}! 🏆`
        : theirPoints > yourPoints ? `${name} won the rivalry ${theirPoints}–${yourPoints}. Next week's yours! 💪`
          : `Rivalry tied ${yourPoints}–${theirPoints} 🤝`;
    node.replaceChildren(
      element("div", { className: "group-head" },
        element("h3", { className: "group-title" }, `🏆 ${week.label} in review`),
        button("Dismiss", () => { localStorage.setItem(key(), week.start); render(store.data); }, "link-button")),
      element("div", { className: "card recap-card" },
        element("p", {}, element("strong", {}, headline)),
        element("div", { className: "list-card" },
          line("🔥", "Streak days", you.streakDays, them?.streakDays),
          line("✅", "Tasks done", you.tasks, them?.tasks),
          line("🎯", "Goals hit", you.goals, them?.goals),
          line("⭐", "XP earned", you.xp.toLocaleString(), them?.xp.toLocaleString()))));
  }
  const unsubscribe = store.subscribe(render);
  return { node, dispose: unsubscribe };
}
