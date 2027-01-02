import { accentStyle } from "./accent.js";
import { creatureMood, levelProgress } from "./creature.js";
import { goalsHomeCard } from "./goals-ui.js";
import { kudosCard } from "./kudos-ui.js";
import { addDays } from "./health.js";
import { nextMilestone, STREAK_MILESTONES, unseenMilestones } from "./milestones.js";
import { openCompendium, openSpecies, petAvatar, petLabel, petState, petSubtitle, questCard, questInfo, STAGES, timedChip } from "./pets-ui.js";
import { rivalryCard } from "./rivalry-ui.js";
import { CRITERIA, STREAK_NEEDS, streakDays, todayCriteria } from "./streak-tiers.js";
import { splitAgenda, todayAgenda } from "./task-model.js";
import { button, element } from "./ui.js";
import { completionToggle, openTaskActions, openTaskForm, taskLabel } from "./tasks-ui.js";
import { openWaterSheet } from "./water-ui.js";
import { openStepsSheet } from "./steps-ui.js";

function progressBar(fraction, label) {
  const bar = element("div", { className: "progress", role: "progressbar", "aria-label": label,
    "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": Math.round(fraction * 100) },
  element("span", { style: `width:${Math.max(0, Math.min(1, fraction)) * 100}%` }));
  return bar;
}

function stat(icon, value, label, onClick) {
  return element("button", { type: "button", className: "stat-pill", onClick, "aria-label": `${value} ${label}` },
    element("span", { className: "stat-icon", "aria-hidden": "true" }, icon),
    element("strong", {}, value),
    element("span", { className: "muted tiny" }, label));
}

// The pet being hatched; between eggs, the favorite pet; null before any egg is picked.
export function featuredPet(pets) {
  if (!pets) return null;
  if (pets.quest?.species) {
    const { species, stage } = pets.quest;
    return { species, stage, label: petLabel(species, pets.pet(species.id)), hatching: true };
  }
  if (pets.favorite) {
    const { species, row } = pets.favorite;
    return { species, stage: row.stage, label: petLabel(species, row), hatching: false };
  }
  return null;
}

export function xpToday(data, userId) {
  const today = data.state?.local_date;
  return data.ledger.reduce((total, row) =>
    row.user_id === userId && row.local_date === today ? total + Number(row.xp_delta || 0) : total, 0);
}

export function mountHome(container, store, { goTo, openCheckIn }) {
  let checkIn = null;
  const hero = element("section", { className: "hero" });
  const streakBanner = element("button", { type: "button", className: "streak-banner", onClick: () => goTo("stats") });
  const stats = element("div", { className: "stat-row" });
  const milestone = element("p", { className: "muted tiny milestone-line" });
  const checkInRow = element("div");
  const today = element("section", { className: "group" });
  const partner = element("section", { className: "group" });
  const waiting = element("section", { className: "group" });
  const entries = element("div", { className: "entry-row single" },
    element("button", { type: "button", className: "entry-button", "data-open": "stats", onClick: () => goTo("stats") },
      element("span", { className: "big-emoji", "aria-hidden": "true" }, "📊"),
      element("span", { className: "grow" }, element("strong", {}, "Stats"), element("span", { className: "muted tiny" }, "Graphs & history")),
      element("span", { className: "chevron", "aria-hidden": "true" }, "›")));
  const goals = goalsHomeCard(store, { openCheckIn, openWater: () => openWaterSheet(store), openSteps: () => openStepsSheet(store) });
  const rivalry = rivalryCard(store);
  const kudos = kudosCard(store);
  container.replaceChildren(hero, streakBanner, stats, entries, checkInRow, kudos.node, goals.node, today, waiting, partner, rivalry.node);

  function announceMilestones(data) {
    const key = `lifelock:milestones-seen:${store.user.id}`;
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(key)); } catch { saved = null; }
    const recentCutoff = addDays(data.state.local_date, -2);
    const mine = data.dayResults.filter((row) => row.user_id === store.user.id && row.snapshot?.milestone);
    // On a new device only celebrate the last couple of days, not the whole history.
    const seen = new Set(Array.isArray(saved) ? saved : mine.filter((row) => row.local_date < recentCutoff).map((row) => row.local_date));
    const fresh = unseenMilestones(data.dayResults, store.user.id, seen);
    if (fresh.length) {
      const { streak, xp, coins } = fresh[0].snapshot.milestone;
      store.notify(`🏁 ${streak}-day streak milestone! +${xp} XP, +${coins} coins`);
    }
    if (fresh.length || !Array.isArray(saved)) {
      localStorage.setItem(key, JSON.stringify(mine.map((row) => row.local_date).slice(-60)));
    }
  }

  function renderCheckIn() {
    if (!checkIn) { checkInRow.replaceChildren(); return; }
    checkInRow.replaceChildren(element("button", { type: "button",
      className: `checkin-button${checkIn.done ? " done" : ""}`, onClick: openCheckIn },
    element("span", { className: "big-emoji", "aria-hidden": "true" }, checkIn.done ? "✅" : "📝"),
    element("span", { className: "checkin-text" },
      element("strong", {}, checkIn.done ? "Yesterday logged" : checkIn.started ? "Finish yesterday's check-in" : "Log yesterday's check-in"),
      element("span", { className: "muted small" }, checkIn.done
        ? `+${checkIn.earned} XP from your goals`
        : "Confirm steps & water · log sleep & screen time")),
    element("span", { className: "chevron", "aria-hidden": "true" }, "›")));
  }

  function render(data) {
    const { state, user } = { state: data.state, user: store.user };
    const agenda = todayAgenda(data.tasks, data.assignments, user.id, state.local_date, data.completions, data.voids);
    const live = todayCriteria(data, user.id, state.local_date);
    const tiers = streakDays(data, user.id);
    const mood = creatureMood({ last: tiers.last, pending: tiers.pending, today: live, hour: new Date().getHours() });
    const progress = levelProgress(Number(state.xp));
    const pets = data.pets.ready ? petState(store) : null;
    const shown = featuredPet(pets);
    const info = pets ? questInfo(store) : null;
    hero.className = `hero mood-${mood.key}`;
    const name = shown ? `${shown.label} (${STAGES[shown.stage]})` : "No egg yet";
    const favoriteRow = shown && !shown.hatching ? pets.favorite.row : null;
    const petHead = info?.quest
      ? element("button", { type: "button", className: "hero-pet", "data-quest": info.species.id,
        onClick: () => openSpecies(store, info.species.id) },
      element("strong", { className: "hero-pet-name" }, info.label, info.timed ? timedChip() : null),
      element("span", { className: "muted small quest-sub" }, `${info.subtitle} → ${info.nextStage}`),
      element("span", { className: "hero-pet-progress" },
        progressBar(info.fraction, `${info.label} progress to ${info.nextStage}`),
        element("span", { className: "muted tiny" }, `${Math.round(info.fraction * 100)}%`)))
      : element("button", { type: "button", className: "hero-pet", onClick: () => openCompendium(store, shown ? { tab: "mine" } : undefined) },
        element("strong", { className: "hero-pet-name" }, shown ? shown.label : "No egg yet"),
        shown ? element("span", { className: "muted small quest-sub" },
          petSubtitle(shown.species, favoriteRow, { stage: shown.stage, xp: pets.petXp(shown.species.id) })) : null,
        pets ? element("span", { className: "link-text small" }, pets.hatched.length ? "Pick your next egg ›" : "Pick your first egg ›") : null);
    const goalsList = info?.quest ? element("div", { className: "hero-goals" },
      element("span", { className: "muted tiny hero-goals-title" }, `To reach ${info.nextStage}`),
      ...(info.goals.length ? info.goals.slice(0, 3) : ["Ready! Refreshing…"]).map((goal) =>
        element("span", { className: "small hero-goal" }, goal)),
      info.state.pendingSwitch ? element("span", { className: "muted tiny" }, `⏭ Switching to the ${info.state.pendingSwitch.species.name} tomorrow`) : null) : null;
    hero.replaceChildren(
      element("div", { className: "creature-stage" },
        element("button", { type: "button", className: "creature companion", "aria-label": `${name}, feeling ${mood.key}`,
          onClick: () => openCompendium(store, shown && !shown.hatching ? { tab: "mine" } : undefined) },
        shown ? petAvatar(shown.species, shown.stage, { size: "hero", peek: false }) : "🥚"),
        element("span", { className: "mood-face", "aria-hidden": "true" }, mood.face)),
      petHead,
      element("p", { className: "speech" }, mood.message),
      goalsList,
      element("div", { className: "hero-foot" },
        element("div", { className: "hero-level" },
          element("p", { className: "level-line" }, element("strong", {}, `Level ${progress.level}`),
            element("span", { className: "muted tiny" }, ` · ${progress.current.toLocaleString()} / ${progress.needed.toLocaleString()} XP`)),
          progressBar(progress.fraction, "Progress to next level")),
        pets ? element("button", { type: "button", className: "compendium-button", "data-open": "compendium",
          onClick: () => openCompendium(store) },
        element("span", { "aria-hidden": "true" }, "🐾"),
        element("span", { className: "grow" }, element("strong", { className: "small" }, "Compendium"),
          element("span", { className: "muted tiny" }, `${pets.hatched.length}/${pets.species.length} hatched`)),
        element("span", { className: "chevron", "aria-hidden": "true" }, "›")) : null));
    stats.replaceChildren(
      stat("🪙", Number(state.coins).toLocaleString(), "coins", () => goTo("shop")),
      stat("⭐", xpToday(data, user.id).toLocaleString(), "XP today", () => goTo("stats")),
      stat("❄️", String(state.freezes), state.freezes === 1 ? "freeze" : "freezes", () => goTo("shop")));
    const streak = Number(state.streak);
    const next = nextMilestone(streak);
    const togo = next.streak - streak;
    const previous = [...STREAK_MILESTONES].reverse().find((item) => item.streak <= streak)?.streak ?? 0;
    milestone.textContent = `🏁 Next streak milestone: ${next.streak} days (${togo} to go) · +${next.xp} XP, +${next.coins} coins`;
    const safe = live.met >= STREAK_NEEDS;
    const needsCheckIn = tiers.pending && !tiers.pending.checkedIn;
    const todayLine = needsCheckIn ? `📝 Check in to lock in yesterday (${tiers.pending.hits}/5 so far)`
      : safe ? `✓ ${live.met}/5 today. Your streak is safe!`
        : `${live.met}/5 today · ${STREAK_NEEDS - live.met} more to ${streak ? "keep it going" : "start one"}${state.freezes ? ` · ❄️ ${state.freezes} freeze${state.freezes === 1 ? "" : "s"} as backup` : ""}`;
    const chips = element("span", { className: "criteria-chips" }, ...CRITERIA.map(({ id, icon, label }) => {
      const status = live.status[id];
      const run = Number(tiers.mini[id] || 0);
      const title = `${label}: ${status === "met" ? "met today" : status === "later" ? "counts in tomorrow's check-in" : "not yet"}${run ? ` · ${run}-day run` : ""}`;
      return element("span", { className: `criterion-chip ${status}`, title, "aria-label": title },
        element("span", { "aria-hidden": "true" }, icon), run ? element("span", { className: "tiny" }, String(run)) : null);
    }));
    streakBanner.className = `streak-banner${safe ? " safe" : ""}${streak ? "" : " cold"}`;
    streakBanner.setAttribute("aria-label", `${streak} day streak. ${todayLine} ${milestone.textContent}`);
    streakBanner.replaceChildren(
      element("span", { className: "streak-flame", "aria-hidden": "true" }, streak ? "🔥" : "🧊"),
      element("span", { className: "streak-count" }, element("strong", {}, String(streak)),
        element("span", { className: "tiny" }, "day streak")),
      element("span", { className: "streak-info" },
        element("span", { className: `small streak-today${safe ? " good" : ""}` }, todayLine),
        chips,
        element("span", { className: "muted tiny" }, "3 of 5 keeps the streak · 4/5 earns ⅔ · 5/5 the full reward"),
        progressBar((streak - previous) / (next.streak - previous), "Progress to next streak milestone"),
        milestone));
    announceMilestones(data);

    const { day, week } = splitAgenda(agenda);
    const agendaList = (items) => element("div", { className: "list-card" }, ...items.map(({ task, status }) =>
      element("article", { className: `task${status.completed ? " done" : ""}` },
        completionToggle(store, task, status),
        element("button", { type: "button", className: "task-body link-body", onClick: () => openTaskActions(store, task) },
          element("strong", {}, task.title),
          element("span", { className: "muted small" }, taskLabel(store, task, status))))));
    const weekDone = week.filter((item) => item.done).length;
    today.replaceChildren(...[
      element("div", { className: "group-head" },
        element("h3", { className: "group-title" }, "Today"),
        element("span", { className: "muted small" }, day.length ? `${day.filter((item) => item.done).length} of ${day.length} done` : "")),
      day.length ? agendaList(day) : null,
      week.length ? element("div", { className: "group-head subgroup-head" },
        element("h4", { className: "group-title small-title" }, "This week"),
        element("span", { className: "muted small" }, `${weekDone} of ${week.length} finished`)) : null,
      week.length ? agendaList(week) : null,
      agenda.length ? null : element("div", { className: "empty-state" },
        element("p", {}, "Nothing on your list today."),
        button("+ Add a task", () => openTaskForm(store), "button secondary")),
    ].filter(Boolean));

    const open = data.purchases.filter((purchase) => !purchase.fulfilled_at);
    waiting.hidden = !open.length;
    waiting.replaceChildren(
      element("div", { className: "group-head" },
        element("h3", { className: "group-title" }, "🎁 Rewards to enjoy"),
        button("Shop ›", () => goTo("shop"), "link-button")),
      element("div", { className: "list-card" }, ...open.map((purchase) =>
        element("div", { className: "row" },
          element("span", { className: "row-emoji" }, purchase.emoji),
          element("span", { className: "grow" }, element("strong", {}, purchase.title),
            element("span", { className: "muted small" }, ` · ${purchase.buyer === user.id ? "you bought this" : `${store.nameFor(purchase.buyer)} bought this`}`))))));

    const partners = data.profiles.filter((profile) => profile.id !== user.id);
    partner.hidden = !partners.length;
    partner.replaceChildren(...partners.map((profile) => {
      const name = store.nameFor(profile.id);
      const theirs = todayAgenda(data.tasks, data.assignments, profile.id, state.local_date, data.completions, data.voids);
      const theirState = pets ? petState(store, profile.id) : null;
      const theirPet = featuredPet(theirState);
      const done = theirs.filter((item) => item.done).length;
      const initial = [...name][0]?.toUpperCase() || "?";
      return element("div", { className: "card partner-card together", style: accentStyle(profile.accent) },
        element("div", { className: "partner-row" },
          element("span", { className: "partner-avatar", "aria-hidden": "true" }, initial),
          element("div", { className: "grow" },
            element("h3", { className: "partner-name" }, name),
            element("p", { className: "muted small partner-stats" },
              `Level ${levelProgress(Number(profile.xp)).level} · 🔥 ${profile.streak} · ⭐ ${Number(profile.xp).toLocaleString()} XP`),
            theirs.length ? progressBar(done / theirs.length, `${name}'s progress today`) : null),
          element("span", { className: "muted small" }, theirs.length ? `${done}/${theirs.length} today` : "free day")),
        theirState ? element("div", { className: "partner-pet" },
          element("div", { className: "group-head" },
            element("span", { className: "muted tiny partner-pet-title" }, theirPet?.hatching ? "🥚 Raising" : "🐾 Pet"),
            button(`${name}'s pets ›`, () => openCompendium(store, { tab: "partner" }), "link-button")),
          questCard(store, { userId: profile.id, compact: true })) : null);
    }));
  }

  const unsubscribe = store.subscribe(render);
  return {
    setCheckIn(status) { checkIn = status; renderCheckIn(); },
    dispose() { unsubscribe(); goals.dispose(); rivalry.dispose(); kudos.dispose(); },
  };
}
