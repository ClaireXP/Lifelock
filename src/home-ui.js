import { accentStyle } from "./accent.js";
import { creatureMood, levelForXp, levelProgress, MOODS, petPhrase } from "./creature.js";
import { goalsHomeCard } from "./goals-ui.js";
import { kudosCard } from "./kudos-ui.js";
import { offersCard } from "./offers-ui.js";
import { activityCard } from "./activity.js";
import { challengeCard, countdownsCard, recapCard } from "./couple-ui.js";
import { addDays } from "./health.js";
import { HOME_ORDER_EVENT, homeOrder } from "./home-order.js";
import { nextMilestone, STREAK_MILESTONES, unseenMilestones } from "./milestones.js";
import { openCompendium, openSpecies, petAvatar, petLabel, petState, petSubtitle, pfpFace, levelChip, questCard, questInfo, speciesTags, STAGES, timedChip } from "./pets-ui.js";
import { rivalryCard } from "./rivalry-ui.js";
import { CRITERIA, STREAK_NEEDS, streakDays, tierReward, todayCriteria } from "./streak-tiers.js";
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
// The card avatar: the pet you're raising right now (🥚 until it hatches), else your favorite.
function cardPet(pets) {
  const pet = featuredPet(pets);
  if (!pet) return { emoji: "🥚", label: "no pet yet" };
  return { emoji: pet.stage === 0 ? "🥚" : pet.species.emoji, label: `${pet.label} (${STAGES[pet.stage]})` };
}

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

function petNote(mood, petName, phrase) {
  return element("section", { className: "pet-note", "aria-label": `A note from ${petName}` },
    element("div", { className: "pet-note-head" },
      element("span", { className: "pet-note-face", "aria-hidden": "true" }, mood.face),
      element("span", {},
        element("span", { className: "muted tiny" }, `💌 A note from ${petName}`),
        element("strong", { className: "pet-note-feeling" }, mood.message))),
    element("p", { className: "small pet-note-why" }, `${mood.why} ${phrase}`),
    element("details", { className: "more" }, element("summary", { className: "small" }, "What do my faces mean?"),
      element("ul", { className: "mood-legend small" }, ...MOODS.map((item) =>
        element("li", { className: item.key === mood.key ? "current" : "" },
          element("span", { "aria-hidden": "true" }, item.face), " ",
          element("strong", {}, item.label), element("span", { className: "muted" }, ` · ${item.meaning}`))))));
}

export function mountHome(container, store, { goTo, openCheckIn, calendarSync }) {
  let currentMood = null;
  let checkIn = null;
  const hero = element("section", { className: "hero" });
  // Anywhere on the pet card opens the pet's details, except the level/compendium footer.
  let openPet = () => openCompendium(store);
  hero.addEventListener("click", (event) => {
    if (event.target.closest(".compendium-link, .hero-link, .hero-pet, .companion, .me-level")) return;
    openPet();
  });
  const streakBanner = element("button", { type: "button", className: "streak-banner", onClick: () => goTo("stats") });
  const me = element("button", { type: "button", className: "me-level", "data-open": "stats", onClick: () => goTo("stats") });
  const stats = element("div", { className: "stat-row" });
  const milestone = element("p", { className: "muted tiny milestone-line" });
  const checkInRow = element("div");
  const today = element("section", { className: "group" });
  const partner = element("section", { className: "group" });
  const waiting = element("section", { className: "group" });
  const goals = goalsHomeCard(store, { openCheckIn, openWater: () => openWaterSheet(store), openSteps: () => openStepsSheet(store) });
  const rivalry = rivalryCard(store);
  const kudos = kudosCard(store);
  const offers = offersCard(store);
  const challenge = challengeCard(store);
  const countdowns = countdownsCard(store, calendarSync);
  const recap = recapCard(store);
  const activity = activityCard(store);
  const sections = { pet: hero, streak: streakBanner, stats, checkin: checkInRow, offers: offers.node, kudos: kudos.node,
    challenge: challenge.node, countdowns: countdowns.node, recap: recap.node, activity: activity.node,
    goals: goals.node, today, rewards: waiting, partner, rivalry: rivalry.node };
  const arrange = () => container.replaceChildren(...homeOrder(store.user.id).map((id) => sections[id]));
  arrange();
  window.addEventListener(HOME_ORDER_EVENT, arrange);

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
        currentMood = mood;
    openPet = shown ? () => {
      const phrase = petPhrase({ species: shown.species, tags: speciesTags(shown.species).map((tag) => tag.id), hour: new Date().getHours() });
      openSpecies(store, shown.species.id, { note: () => petNote(currentMood, shown.label, phrase) });
    }
      : () => openCompendium(store);
    const petHead = info?.quest
      ? element("button", { type: "button", className: "hero-pet", "data-quest": info.species.id,
        onClick: () => openPet() },
      element("strong", { className: "hero-pet-name" }, info.label, levelChip(info.level), info.timed ? timedChip() : null),
      element("span", { className: "muted small quest-sub" }, petSubtitle(info.species, info.row, { stage: info.stage })),
      element("span", { className: "hero-pet-progress" },
        progressBar(info.fraction, `${info.label} progress to ${info.nextStage}`),
        element("span", { className: "muted tiny" }, `${Math.round(info.fraction * 100)}%`)))
      : element("button", { type: "button", className: "hero-pet", onClick: () => openPet() },
        element("strong", { className: "hero-pet-name" }, shown ? shown.label : "No egg yet",
          shown && pets.petXp(shown.species.id) != null ? levelChip(levelForXp(pets.petXp(shown.species.id))) : null),
        shown ? element("span", { className: "muted small quest-sub" }, petSubtitle(shown.species, favoriteRow, { stage: shown.stage })) : null);
    const legendary = shown && !info?.quest && shown.stage >= 3;
    const goalsList = info?.quest ? element("div", { className: "hero-goals" },
      element("span", { className: "muted tiny hero-goals-title" }, `To reach ${info.nextStage}`),
      ...(info.goals.length ? info.goals.slice(0, 3) : ["Ready! Refreshing…"]).map((goal) =>
        element("span", { className: "small hero-goal" }, goal)),
      info.state.pendingSwitch ? element("span", { className: "muted tiny" }, `⏭ Switching to the ${info.state.pendingSwitch.species.name} tomorrow`) : null)
      : pets ? element("div", { className: "hero-goals" },
        legendary ? element("span", { className: "small" }, `🌟 ${shown.label} is fully evolved!`) : null,
        button(legendary ? "Choose another egg ›" : pets.hatched.length ? "Pick your next egg ›" : "Pick your first egg ›",
          () => openCompendium(store), "link-button hero-link")) : null;
    hero.replaceChildren(
      me,
      element("div", { className: "group-head hero-section-head" },
        element("span", { className: "muted tiny partner-pet-title" }, shown?.hatching ? `${shown.stage ? "🐣" : "🥚"} Raising` : "🐾 Pet"),
        pets ? element("button", { type: "button", className: "link-button compendium-link", "data-open": "compendium",
          "aria-label": `Compendium, ${pets.hatched.length} of ${pets.species.length} hatched`, onClick: () => openCompendium(store) },
        `🐾 Compendium ${pets.hatched.length}/${pets.species.length} ›`) : null),
      element("div", { className: "creature-stage" },
        element("button", { type: "button", className: "creature companion", "aria-label": `${name}, feeling ${mood.label.toLowerCase()}. Open its note`,
          onClick: () => openPet() },
        shown ? petAvatar(shown.species, shown.stage, { size: "hero", peek: false }) : "🥚"),
        element("span", { className: "mood-face", "aria-hidden": "true" }, mood.face)),
      petHead,
      goalsList ? element("div", { className: "hero-foot" }, goalsList) : null);
    const myName = store.myName() || "You";
    const best = Math.max((Number(state.streak) || 0) + (live.safe ? 1 : 0), ...data.dayResults
      .filter((row) => row.user_id === user.id).map((row) => Number(row.streak) || 0));
    me.setAttribute("aria-label", `${myName}: Level ${progress.level}, longest streak ${best} days, ${Number(state.xp).toLocaleString()} total XP. ${progress.toNext.toLocaleString()} XP to level ${progress.level + 1}. Open stats: graphs & history`);
    me.replaceChildren(
      element("span", { className: "grow me-level-text" },
        element("span", { className: "partner-name" }, myName),
        element("span", { className: "muted small partner-stats level-line" },
          `Level ${progress.level} · 🏆 Longest streak ${best} · ⭐ ${Number(state.xp).toLocaleString()} total XP`),
        progressBar(progress.fraction, "Progress to next level"),
        element("span", { className: "muted tiny" }, `${progress.current.toLocaleString()} / ${progress.needed.toLocaleString()} XP to Level ${progress.level + 1}`)),
      element("span", { className: "me-stats-link", "aria-hidden": "true" },
        element("span", { className: "big-emoji" }, "📊"),
        element("strong", { className: "small" }, "Stats ›"),
        element("span", { className: "muted tiny" }, "Graphs & history")));
    stats.replaceChildren(
      stat("🪙", Number(state.coins).toLocaleString(), "coins", () => goTo("shop")),
      stat("⭐", xpToday(data, user.id).toLocaleString(), "XP today", () => goTo("stats")),
      stat("❄️", String(state.freezes), state.freezes === 1 ? "freeze" : "freezes", () => goTo("shop")));
    const settled = Number(state.streak) || 0;
    // Today counts as soon as it's safe; the server adds it when the day settles.
    const streak = settled + (live.safe ? 1 : 0);
    const next = nextMilestone(streak);
    const togo = next.streak - streak;
    const previous = [...STREAK_MILESTONES].reverse().find((item) => item.streak <= streak)?.streak ?? 0;
    milestone.textContent = `🏁 Next streak milestone: ${next.streak} days (${togo} to go) · +${next.xp} XP, +${next.coins} coins`;
    const safe = live.safe;
    const needsCheckIn = tiers.pending && !tiers.pending.checkedIn;
    const todayLine = needsCheckIn ? `📝 Check in to lock in yesterday (${tiers.pending.hits}/5 so far)`
      : safe ? `✓ ${live.met}/5 today. Your streak is safe! +${tierReward(live.met)} XP & coins coming`
        : live.met >= STREAK_NEEDS ? `${live.met}/5 today · finish your ✅ tasks to ${settled ? "keep it going" : "start one"}`
        : `${live.met}/5 today · ${STREAK_NEEDS - live.met}+${live.met ? " more" : ""}${live.tasksMet ? "" : " incl. ✅ tasks"} to ${settled ? "keep it going" : "start one"}${state.freezes ? ` · ❄️ ${state.freezes} freeze${state.freezes === 1 ? "" : "s"} as backup` : ""}`;
    const chips = element("span", { className: "criteria-chips" }, ...CRITERIA.map(({ id, icon, label }) => {
      const status = live.status[id];
      const run = Number(tiers.mini[id] || 0);
      const title = `${label}: ${status === "met" ? "met today" : status === "later" ? "log it in this morning's check-in" : status === "missed" ? "not met this morning" : "not yet"}${run ? ` · ${run}-day run` : ""}`;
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
        element("span", { className: "muted tiny" }, `+${tierReward(3)} XP & coins each at 3/5, 4/5 and 5/5 · paid after the next morning's check-in`),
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
        element("h3", { className: "group-title" }, "✅ Today"),
        element("span", { className: "muted small" }, day.length ? `${day.filter((item) => item.done).length} of ${day.length} done` : "")),
      day.length ? agendaList(day) : null,
      week.length ? element("div", { className: "group-head subgroup-head" },
        element("h3", { className: "group-title" }, "✅ This week"),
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
    partner.replaceChildren(element("div", { className: "group-head" }, element("h3", { className: "group-title" }, partners.length > 1 ? "💞 Partners" : "💞 Partner")),
      ...partners.map((profile) => {
      const name = store.nameFor(profile.id);
      const theirs = todayAgenda(data.tasks, data.assignments, profile.id, state.local_date, data.completions, data.voids);
      const theirState = pets ? petState(store, profile.id) : null;
      const theirPet = featuredPet(theirState);
      const done = theirs.filter((item) => item.done).length;
      const pfp = theirState ? cardPet(theirState) : null;
      return element("div", { className: "card partner-card together", style: accentStyle(profile.accent) },
        element("div", { className: "partner-row" },
          element("span", { className: `partner-avatar${pfp ? " pet-pfp" : ""}`, role: "img", "aria-label": pfp ? `${name}'s pet: ${pfp.label}` : name },
            pfp ? pfpFace(pfp.emoji) : [...name][0].toUpperCase()),
          element("div", { className: "grow" },
            element("h3", { className: "partner-name" }, name),
            element("p", { className: "muted small partner-stats" },
              `Level ${levelProgress(Number(profile.xp)).level} · 🔥 ${profile.streak} · ⭐ ${Number(profile.xp).toLocaleString()} total XP`),
            theirs.length ? progressBar(done / theirs.length, `${name}'s progress today`) : null),
          element("span", { className: "muted small" }, theirs.length ? `${done}/${theirs.length} today` : "free day")),
        theirState ? element("div", { className: "partner-pet" },
          element("div", { className: "group-head" },
            element("span", { className: "muted tiny partner-pet-title" }, theirPet?.hatching ? `${theirPet.stage ? "🐣" : "🥚"} Raising` : "🐾 Pet"),
            button(`${name}'s pets ›`, () => openCompendium(store, { tab: "partner" }), "link-button")),
          questCard(store, { userId: profile.id, compact: true })) : null);
    }));
  }

  const unsubscribe = store.subscribe(render);
  return {
    setCheckIn(status) { checkIn = status; renderCheckIn(); },
    dispose() { unsubscribe(); window.removeEventListener(HOME_ORDER_EVENT, arrange); goals.dispose(); rivalry.dispose(); kudos.dispose(); offers.dispose();
      challenge.dispose(); countdowns.dispose(); recap.dispose(); activity.dispose(); },
  };
}
