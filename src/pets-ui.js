import { formatCups } from "./water.js";
import { levelForXp } from "./creature.js";
import { confirmSheet, createSheet } from "./sheet.js";
import { button, element } from "./ui.js";

export const STAGES = ["Egg", "Baby", "Grown", "Legendary"];
export const MAX_PINS = 3;
const STAGE_ICONS = ["🥚", "🐣", "✨", "🌟"];
export const RARITIES = [
  { id: "common", label: "Common", color: "#9aa5b5" },
  { id: "uncommon", label: "Uncommon", color: "#54d179" },
  { id: "rare", label: "Rare", color: "#38b6ff" },
  { id: "epic", label: "Epic", color: "#b084ff" },
  { id: "legendary", label: "Legendary", color: "#f5b942" },
  { id: "mythic", label: "Mythic", color: "#ff6b9a" },
];
const rarityOf = (id) => RARITIES.find((rarity) => rarity.id === id) || RARITIES[0];
const GOAL_NAMES = { water: "water", screen: "screen-time", sleep: "sleep", steps: "steps" };
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? "" : "s"}`;

// Timed requirements use the egg's own weeks/months and reset when you switch eggs.
const TIMED_TYPES = new Set(["all_goal_weeks", "all_goal_months", "perfect_month", "best_streak"]);
export const isTimed = (criterion) => TIMED_TYPES.has(criterion.type);
export const PET_TAGS = [
  { id: "timed", icon: "⏱", label: "Timed" },
  { id: "water", icon: "💧", label: "Water" },
  { id: "steps", icon: "👟", label: "Steps" },
  { id: "sleep", icon: "😴", label: "Sleep" },
  { id: "screen", icon: "📱", label: "Screen time" },
  { id: "tasks", icon: "✅", label: "Tasks" },
  { id: "checkins", icon: "📝", label: "Check-ins" },
  { id: "streak", icon: "🔥", label: "Streak" },
  { id: "all_goals", icon: "🎯", label: "All goals" },
];
const CRITERION_TAG = { cups: "water", steps: "steps", tasks: "tasks", checkins: "checkins", best_streak: "streak",
  all_goal_days: "all_goals", all_goal_weeks: "all_goals", all_goal_months: "all_goals", perfect_month: "all_goals" };

// Tags for a species, based on its raising quest (not its unlock).
export function speciesTags(species) {
  const ids = new Set();
  for (const criterion of species.tiers.flat()) {
    if (isTimed(criterion)) ids.add("timed");
    ids.add(criterion.type === "goal_days" ? criterion.metric : CRITERION_TAG[criterion.type]);
  }
  return PET_TAGS.filter((tag) => ids.has(tag.id));
}

// Timed requirements still ahead of a pet at the given stage.
export const timedAhead = (species, stage) => species.tiers.slice(stage).flat().filter(isTimed);

export function describeCriterion(criterion, speciesList = [], { quest = false } = {}) {
  const { type, n } = criterion;
  const week = quest ? "quest week" : "week";
  const month = quest ? "quest month" : "month";
  switch (type) {
    case "level": return `Reach level ${n}`;
    case "pet_level": return `Have a pet at level ${n}`;
    case "species_level": {
      const species = speciesList.find((item) => item.id === criterion.id);
      return `Get your ${species?.name || criterion.id} to level ${n}`;
    }
    case "pets": return `Hatch ${plural(n, "pet")}`;
    case "species": {
      const species = speciesList.find((item) => item.id === criterion.id);
      return `Raise the ${species?.name || criterion.id} to ${STAGES[n]}`;
    }
    case "cups": return `Drink ${formatCups(n)} cups of water`;
    case "steps": return `Walk ${n.toLocaleString()} steps`;
    case "goal_days": return criterion.metric === "screen"
      ? `Stay under your screen-time limit on ${plural(n, "day")}`
      : `Hit your ${GOAL_NAMES[criterion.metric]} goal on ${plural(n, "day")}`;
    case "all_goal_days": return `Hit all 4 daily goals on ${plural(n, "day")}`;
    case "all_goal_weeks": return `Hit all 4 weekly goals in ${plural(n, week)}`;
    case "all_goal_months": return `Hit all 4 monthly goals in ${plural(n, month)}`;
    case "perfect_month": return `${n === 1 ? `A ${month}` : `${n} ${month}s`} with all 4 monthly goals and ${criterion.days}+ all-goal days in it`;
    case "best_streak": return quest ? `Keep a ${n}-day streak during the quest` : `Reach a ${n}-day streak`;
    case "tasks": return `Complete ${plural(n, "task")}`;
    case "checkins": return `Log ${plural(n, "full check-in")}`;
    default: return `${type} ${n}`;
  }
}

function criterionValue(criterion) {
  const value = Number(criterion.value ?? 0);
  if (criterion.type === "species") return STAGES[value] ?? "—";
  const shown = Math.min(value, criterion.n);
  const format = (number) => criterion.type === "cups" ? formatCups(Math.floor(number * 2) / 2) : Math.floor(number).toLocaleString();
  return `${format(shown)} / ${format(criterion.n)}`;
}

export const tierFraction = (tier) => tier.criteria.length
  ? tier.criteria.reduce((sum, criterion) => sum + Math.min(1, Number(criterion.value ?? 0) / criterion.n), 0) / tier.criteria.length
  : 1;

function bar(fraction, label, className = "") {
  return element("div", { className: `progress ${className}`, role: "progressbar", "aria-label": label,
    "aria-valuemin": 0, "aria-valuemax": 100, "aria-valuenow": Math.round(fraction * 100) },
  element("span", { style: `width:${Math.max(0, Math.min(1, fraction)) * 100}%` }));
}

export function petAvatar(species, stage, { size = "md", locked = false, peek = true } = {}) {
  const egg = stage === 0;
  return element("span", { className: `pet-avatar size-${size} stage-${stage}${locked ? " locked" : ""}`,
    role: "img", "aria-label": `${species.name}${egg ? " egg" : `, ${STAGES[stage]}`}` },
  element("span", { className: "pet-emoji", "aria-hidden": "true" }, egg ? "🥚" : species.emoji),
  egg && peek ? element("span", { className: "pet-peek", "aria-hidden": "true" }, species.emoji) : null,
  stage === 3 ? element("span", { className: "pet-crown", "aria-hidden": "true" }, "👑") : null);
}

// The pet's name: its nickname, or the species when it has none. The species goes in petSubtitle.
export function petLabel(species, row) {
  return row?.nickname || species.name;
}

// "Cat · Baby · Lv 2" (species only when the pet has its own name).
export function petSubtitle(species, row, { stage = row?.stage ?? 0, xp = null } = {}) {
  return [row?.nickname ? species.name : "", STAGES[stage], xp != null ? `Lv ${levelForXp(xp)}` : ""].filter(Boolean).join(" · ");
}

// Profile picture: the hatched pet picked in Settings, or an egg (the default). Grown pets get a
// star badge and legendary ones a crown.
export const STAGE_BADGES = { 2: "⭐", 3: "👑" };
export function profilePet(pets, speciesId) {
  const row = speciesId ? pets?.pet(speciesId) : null;
  const species = row?.stage >= 1 ? pets.speciesById(speciesId) : null;
  if (!species) return { emoji: "🥚", label: "an egg", badge: null };
  const name = row.nickname ? `${row.nickname} the ${species.name}` : `the ${species.name}`;
  return { emoji: species.emoji, label: `${name} (${STAGES[row.stage]})`, badge: STAGE_BADGES[row.stage] ?? null };
}

// How far (in em) to nudge an emoji down so its drawn shape, not its font box, sits at the center of a
// line-height:1 box. Emoji fonts draw glyphs at different heights (on Windows an egg sits high and a
// turtle low), so one fixed offset can't center them all. Measured once per emoji with a canvas.
const inkShifts = new Map();
export function emojiInkShift(emoji) {
  if (inkShifts.has(emoji)) return inkShifts.get(emoji);
  let shift = 0;
  try {
    const context = document.createElement("canvas").getContext("2d");
    context.font = `100px ${getComputedStyle(document.body).fontFamily}`;
    const metrics = context.measureText(emoji);
    const { fontBoundingBoxAscent: ascent, fontBoundingBoxDescent: descent,
      actualBoundingBoxAscent: inkAscent, actualBoundingBoxDescent: inkDescent } = metrics;
    if ([ascent, descent, inkAscent, inkDescent].every(Number.isFinite) && inkAscent + inkDescent > 0) {
      shift = Math.max(-0.2, Math.min(0.2, ((descent - ascent) + (inkAscent - inkDescent)) / 200));
    }
  } catch { /* no canvas: leave it where the font puts it */ }
  inkShifts.set(emoji, shift);
  return shift;
}

// An avatar's emoji, nudged so it looks centered in its circle.
export function pfpFace(emoji) {
  const shift = emojiInkShift(emoji);
  return element("span", { className: "pfp-face", style: shift ? `transform:translateY(${shift.toFixed(3)}em)` : "" }, emoji);
}

// The picture's emoji plus its stage badge, for a round avatar.
export function pfpContent(pfp) {
  return [pfpFace(pfp.emoji),
    pfp.badge ? element("span", { className: "pfp-badge", "aria-hidden": "true" }, pfp.badge) : null].filter(Boolean);
}

// Helpers over store.data.pets.
export function petState(store, userId = store.user.id) {
  const { species, owned, members, switches = [] } = store.data.pets;
  const mine = owned.filter((row) => row.user_id === userId);
  const member = members.find((item) => item.user_id === userId) || { unlocks: {}, quest: null };
  const speciesById = (id) => species.find((item) => item.id === id);
  const pet = (id) => mine.find((row) => row.species_id === id);
  const favoriteRow = mine.find((row) => row.favorite);
  const switchRow = switches.find((row) => row.user_id === userId);
  // Pet XP arrives with migration 000019; before that it's null and levels are hidden.
  const petXp = (id) => (member.pet_xp ? Number(member.pet_xp[id] || 0) : null);
  return {
    species, mine, member, speciesById, pet, petXp,
    quest: member.quest ? { ...member.quest, species: speciesById(member.quest.species_id) } : null,
    // A switch chosen today that starts on effective_on (tomorrow).
    pendingSwitch: switchRow && speciesById(switchRow.species_id)
      ? { ...switchRow, species: speciesById(switchRow.species_id) } : null,
    favorite: favoriteRow ? { row: favoriteRow, species: speciesById(favoriteRow.species_id) } : null,
    hatched: mine.filter((row) => row.stage >= 1),
    legendary: mine.filter((row) => row.stage === 3),
    unlocked: (id) => Boolean(member.unlocks[id]?.met),
  };
}

// The next checkpoint of the current quest, for Home and the compendium.
export function nextTier(quest) {
  if (!quest) return null;
  const index = Math.min(quest.stage, 2);
  return { index, stage: index + 1, tier: quest.tiers[index] };
}

function timedChip(small = false) {
  return element("span", { className: `timed-chip${small ? " small" : ""}`, title: "Timed: uses this egg's own weeks/months and resets if you switch eggs" },
    small ? "⏱" : "⏱ Timed");
}

function tagChips(species) {
  return element("div", { className: "tag-chips" }, ...speciesTags(species).map((tag) =>
    element("span", { className: `pet-tag${tag.id === "timed" ? " timed" : ""}` }, `${tag.icon} ${tag.label}`)));
}

function criteriaList(criteria, species, { showValues, quest = false }) {
  return element("ul", { className: "criteria" }, ...criteria.map((criterion) => {
    const done = showValues && Number(criterion.value ?? 0) >= criterion.n;
    return element("li", { className: done ? "done" : "" },
      element("span", { className: "criteria-check", "aria-hidden": "true" }, showValues ? (done ? "✓" : "○") : "•"),
      element("span", { className: "grow" }, describeCriterion(criterion, species, { quest }),
        quest && isTimed(criterion) ? timedChip(true) : null),
      showValues ? element("span", { className: "muted tiny" }, criterionValue(criterion)) : null,
      showValues && criterion.type !== "species" && criterion.type !== "level" && criterion.type !== "pets" && !done
        ? bar(Math.min(1, Number(criterion.value ?? 0) / criterion.n), describeCriterion(criterion, species, { quest }), "thin") : null);
  }));
}

function tierBlock(kind, index, tier, { reached, current, showValues, species }) {
  return element("div", { className: `tier${reached ? " reached" : ""}${current ? " current" : ""}` },
    element("div", { className: "tier-head" },
      element("span", { "aria-hidden": "true" }, reached ? "✅" : STAGE_ICONS[index + 1]),
      element("strong", {}, `${STAGES[index + 1]}`),
      element("span", { className: "muted tiny grow" }, index === 0 ? "hatches the egg" : index === 2 ? "completes this pet" : "evolves"),
      reached ? element("span", { className: "muted tiny" }, "reached") : current && showValues
        ? element("span", { className: "muted tiny" }, `${Math.round(tierFraction(tier) * 100)}%`) : null),
    criteriaList(tier.criteria || tier, species, { showValues: showValues && current, quest: true }));
}

// `note` optionally returns a node shown first (the Home pet's note about its mood).
export function openSpecies(store, speciesId, { userId = store.user.id, note } = {}) {
  const sheet = createSheet("Pet");
  let busy = false;
  let draftName = null;
  function render() {
    const state = petState(store, userId);
    const species = state.speciesById(speciesId);
    if (!species) { sheet.close(); return; }
    const mineView = userId === store.user.id;
    const row = state.pet(speciesId);
    const stage = row?.stage ?? 0;
    const questing = state.quest?.species_id === speciesId;
    const unlock = state.member.unlocks[speciesId];
    const saved = !questing ? state.member.saved?.[speciesId] : null;
    const progress = questing ? state.quest.tiers : saved;
    const rarity = rarityOf(species.rarity);
    sheet.heading.textContent = petLabel(species, row);
    const tiers = species.tiers.map((list, index) => tierBlock(species, index,
      progress ? progress[index] : { criteria: list },
      { reached: stage > index, current: Boolean(progress) && stage === index, showValues: Boolean(progress), species: state.species }));
    const actions = [];
    const pendingHere = state.pendingSwitch?.species_id === speciesId;
    if (mineView && stage < 3 && !questing && !pendingHere) {
      const choose = button(stage > 0 ? `Keep raising the ${species.name}` : `Choose the ${species.name} egg`, () => chooseEgg(store, species, { after: () => sheet.close() }), "button");
      choose.disabled = !unlock?.met || busy;
      actions.push(choose);
    }
    if (mineView && state.pendingSwitch && (pendingHere || questing)) {
      actions.push(button(`Cancel switch, keep the ${state.quest?.species?.name || "current pet"}`,
        () => chooseEgg(store, state.quest.species, { after: () => sheet.close() }), "button secondary"));
    }
    if (mineView && stage >= 1 && !row.favorite) {
      actions.push(button("★ Make favorite & profile picture", async () => {
        busy = true;
        await store.mutate("set_favorite_pet", { p_species: species.id }, `${species.emoji} ${petLabel(species, row)} is your companion now.`);
        busy = false;
      }, "button secondary"));
    }
    if (mineView && stage >= 1) {
      const pinnedCount = state.mine.filter((item) => item.pinned_at).length;
      const pinned = Boolean(row.pinned_at);
      const pin = button(pinned ? "📌 Unpin from showcase" : pinnedCount >= MAX_PINS ? `📌 Showcase full (${MAX_PINS})` : "📌 Pin to showcase", async () => {
        pin.disabled = true;
        await store.mutate("set_pet_pinned", { p_species: species.id, p_pinned: !pinned },
          pinned ? `${species.emoji} Unpinned.` : `📌 ${petLabel(species, row)} is in your showcase.`);
      }, "button secondary");
      pin.disabled = !pinned && pinnedCount >= MAX_PINS;
      actions.push(pin);
    }
    let nameForm = null;
    if (mineView && row) {
      const nameInput = element("input", { type: "text", maxlength: 24, placeholder: `Name your ${species.name}`,
        "aria-label": `Name for your ${species.name}`, value: draftName ?? (row.nickname || "") });
      nameInput.addEventListener("input", () => { draftName = nameInput.value; });
      const save = button(row.nickname ? "Rename" : "Name it", async () => {
        save.disabled = true;
        const clean = nameInput.value.trim();
        const result = await store.mutate("set_pet_name", { p_species: species.id, p_name: clean },
          clean ? `${species.emoji} Say hi to ${clean}!` : `${species.emoji} Name cleared.`);
        if (result === null) save.disabled = false;
        else { draftName = null; render(); }
      }, "button secondary small-button");
      nameInput.addEventListener("keydown", (event) => { if (event.key === "Enter") { event.preventDefault(); save.click(); } });
      nameForm = element("div", { className: "inline-pair pet-name-form" }, nameInput, save);
    }
    sheet.body.replaceChildren(...[
      note?.(),
      element("div", { className: "species-hero" },
        petAvatar(species, stage, { size: "xl", locked: !unlock?.met && stage === 0 }),
        element("div", {},
          element("span", { className: "rarity-chip", style: `--rarity:${rarity.color}` }, rarity.label),
          row?.nickname ? element("p", { className: "small species-sub" }, species.name) : null,
          row && state.petXp(speciesId) != null ? element("p", { className: "small pet-level" },
            `⭐ Pet level ${levelForXp(state.petXp(speciesId))} · ${state.petXp(speciesId).toLocaleString()} XP earned while raising it`) : null,
          tagChips(species),
          element("p", { className: "muted small" }, species.blurb),
          element("p", { className: "small" }, stage > 0 ? `${STAGE_ICONS[stage]} ${mineView ? "You" : store.nameFor(userId)} raised it to ${STAGES[stage]}${row?.favorite ? " · ★ favorite" : ""}${row?.pinned_at ? " · 📌 pinned" : ""}`
            : questing ? "🥚 Incubating now" : ""))),
      nameForm,
      questing ? element("p", { className: "muted small" },
        `Quest started ${state.quest.started_on}.${timedAhead(species, stage).length ? " ⏱ Timed goals count this egg's own weeks and months from that day." : ""}`)
        : saved && stage < 3 ? element("p", { className: "muted small" }, "⏸ Paused. Counted progress is saved; timed goals start over when you pick it again.") : null,
      pendingHere || (questing && state.pendingSwitch) ? element("p", { className: "small" },
        `⏭ ${mineView ? "You're" : `${store.nameFor(userId)} is`} switching to the ${state.pendingSwitch.species.name} tomorrow.`) : null,
      element("h3", { className: "section-label" }, "Raise it"),
      ...tiers,
      element("h3", { className: "section-label" }, unlock?.met ? "Unlock ✓" : "Unlock 🔒"),
      criteriaList(unlock?.criteria || species.unlock, state.species, { showValues: Boolean(unlock) }),
      element("p", { className: "muted tiny" }, "Unlock requirements count your whole history. Counted goals (cups, steps, tasks, goal days…) add up only while you raise this pet and are kept if you switch. ⏱ Timed goals use the egg's own weeks/months starting the day you pick it, so a week or month you already finished can't be reused, and they reset if you switch."),
      actions.length ? element("div", { className: "controls stretch" }, ...actions) : null].filter(Boolean));
  }
  const unsubscribe = store.subscribe(render);
  sheet.dialog.addEventListener("close", unsubscribe);
  sheet.open();
}

export async function chooseEgg(store, species, { after } = {}) {
  const { quest, member } = petState(store);
  const switching = quest && quest.species_id !== species.id;
  if (switching) {
    const timed = timedAhead(quest.species, quest.stage);
    const goals = timed.map((criterion) => describeCriterion(criterion, [], { quest: true }).toLowerCase()).join("; ");
    const ok = await confirmSheet("Switch eggs tomorrow?",
      `Your ${quest.species.name} keeps today's progress, and the ${species.name} takes over tomorrow. `
        + (timed.length ? `The ${quest.species.name}'s timed progress (${goals}) will reset. ` : "")
        + "Counted progress like cups, steps and tasks is kept. You can cancel until midnight.",
      `Switch to ${species.name} tomorrow`, { danger: timed.length > 0 });
    if (!ok) return;
  }
  const resumed = Boolean(member.saved?.[species.id]);
  const result = await store.mutate("choose_egg", { p_species: species.id }, null);
  if (!result) return;
  if (result.scheduled) store.notify(`🥚 Switching to the ${species.name} tomorrow. Your ${quest?.species?.name || "current pet"} keeps today.`);
  else if (result.cancelled) store.notify(`Switch cancelled. You're still raising the ${species.name}.`);
  else store.notify(resumed ? `🥚 Back to raising the ${species.name}. Saved progress kept!` : `🥚 ${species.name} egg chosen. Its quest starts today!`);
  after?.();
}

function speciesTile(store, species, state, userId) {
  const row = state.pet(species.id);
  const stage = row?.stage ?? 0;
  const questing = state.quest?.species_id === species.id;
  const unlocked = state.unlocked(species.id);
  const status = stage === 3 ? "🌟 Legendary" : questing ? `🥚 ${stage ? STAGES[stage] : "Incubating"}`
    : state.pendingSwitch?.species_id === species.id ? "⏭ Starts tomorrow"
    : stage > 0 ? `${STAGE_ICONS[stage]} ${STAGES[stage]}` : row ? "⏸ Paused egg" : unlocked ? "Available" : "🔒 Locked";
  const timed = speciesTags(species).some((tag) => tag.id === "timed");
  return element("button", { type: "button", className: `species-tile${unlocked || stage ? "" : " locked"}${questing ? " questing" : ""}${timed ? " timed" : ""}`,
    "data-species": species.id, "aria-label": `${petLabel(species, row)}${row?.nickname ? ` (${species.name})` : ""}: ${status}`,
    style: `--rarity:${rarityOf(species.rarity).color}`, onClick: () => openSpecies(store, species.id, { userId }) },
  timed ? element("span", { className: "timed-badge", "aria-hidden": "true" }, "⏱ Timed") : null,
  row?.pinned_at ? element("span", { className: "pin-badge", "aria-hidden": "true" }, "📌") : null,
  petAvatar(species, questing && stage === 0 ? 0 : Math.max(stage, 1), { size: "md", locked: !unlocked && !stage }),
  element("strong", { className: "small" }, row?.nickname || species.name),
  row?.nickname ? element("span", { className: "muted tiny" }, species.name) : null,
  element("span", { className: "muted tiny" }, status),
  row && state.petXp(species.id) != null ? element("span", { className: "muted tiny" }, `Lv ${levelForXp(state.petXp(species.id))}`) : null,
  element("span", { className: "tag-icons", "aria-hidden": "true",
    title: speciesTags(species).filter((tag) => tag.id !== "timed").map((tag) => tag.label).join(", ") },
  speciesTags(species).filter((tag) => tag.id !== "timed").map((tag) => tag.icon).join(" ")));
}

// What the current quest needs next, shared by the quest card and the Home hero.
export function questInfo(store, userId = store.user.id) {
  const state = petState(store, userId);
  if (!state.quest) return { state, quest: null };
  const { species, stage } = state.quest;
  const row = state.pet(species.id);
  const next = nextTier(state.quest);
  const pending = next.tier.criteria.filter((criterion) => Number(criterion.value ?? 0) < criterion.n);
  return {
    state, quest: state.quest, species, stage, row,
    label: petLabel(species, row),
    subtitle: petSubtitle(species, row, { stage, xp: state.petXp(species.id) }),
    // "Egg → Baby": evolution only; the pet's level is its own badge (levelChip).
    stageLine: [row?.nickname ? species.name : "", `${STAGES[stage]} → ${STAGES[next.stage]}`].filter(Boolean).join(" · "),
    level: state.petXp(species.id) != null ? levelForXp(state.petXp(species.id)) : null,
    nextStage: STAGES[next.stage],
    fraction: tierFraction(next.tier),
    // Only when an unfinished goal for the very next evolution is timed.
    timed: pending.some(isTimed),
    goals: pending.map((criterion) => `${describeCriterion(criterion, state.species, { quest: true })} (${criterionValue(criterion)})`),
  };
}

export function levelChip(level) {
  return level != null ? element("span", { className: "level-chip", title: "Pet level (from XP earned while raising it)" }, `Lv ${level}`) : null;
}

export { timedChip };

// The egg being raised and its next stage. `bare` leaves out the picture (the Home hero already shows it).
export function questCard(store, { userId = store.user.id, compact = false, bare = false } = {}) {
  const info = questInfo(store, userId);
  const { state } = info;
  const mineView = userId === store.user.id;
  if (!info.quest) {
    return element("button", { type: "button", className: "quest-card empty", onClick: () => openCompendium(store) },
      bare ? null : element("span", { className: "big-emoji", "aria-hidden": "true" }, "🥚"),
      element("span", { className: "grow" },
        element("strong", {}, mineView ? (state.hatched.length ? "Pick your next egg" : "Pick your first egg") : "No egg right now"),
        element("span", { className: "muted small" }, `${state.hatched.length} of ${state.species.length} pets hatched`)),
      element("span", { className: "chevron", "aria-hidden": "true" }, "›"));
  }
  const { species, stage, label, fraction } = info;
  return element("button", { type: "button", className: `quest-card${bare ? " bare" : ""}`, "data-quest": species.id,
    onClick: () => openSpecies(store, species.id, { userId }) },
  bare ? null : petAvatar(species, stage, { size: compact ? "sm" : "md" }),
  element("span", { className: "grow quest-text" },
    element("strong", { className: "quest-name" }, label, levelChip(info.level), info.timed ? timedChip() : null),
    element("span", { className: "muted small quest-sub" }, info.stageLine),
    bar(fraction, `${label} progress to ${info.nextStage}`),
    compact ? null : element("span", { className: "muted tiny" }, info.goals.length
      ? info.goals.slice(0, 2).join(" · ") : "Ready! Refreshing…"),
    state.pendingSwitch ? element("span", { className: "muted tiny" }, `⏭ Switching to the ${state.pendingSwitch.species.name} tomorrow`) : null),
  element("span", { className: "muted small" }, `${Math.round(fraction * 100)}%`));
}

export function openCompendium(store, { tab = "eggs" } = {}) {
  const sheet = createSheet("Pet compendium", { page: true });
  let current = tab;
  const filters = new Set();
  let availableOnly = false;
  function filterBar(state) {
    const chip = (label, pressed, onClick, className = "") => {
      const node = button(label, () => { onClick(); render(); }, `filter-chip${className}`);
      node.setAttribute("aria-pressed", String(pressed));
      return node;
    };
    return element("div", { className: "filter-chips", role: "group", "aria-label": "Filter eggs" },
      chip("Available", availableOnly, () => { availableOnly = !availableOnly; }),
      ...PET_TAGS.map((tag) => chip(`${tag.icon} ${tag.label}`, filters.has(tag.id),
        () => { if (filters.has(tag.id)) filters.delete(tag.id); else filters.add(tag.id); }, tag.id === "timed" ? " timed" : "")));
  }
  const matches = (species, state) => {
    const tags = speciesTags(species).map((tag) => tag.id);
    if ([...filters].some((id) => !tags.includes(id))) return false;
    return !availableOnly || (state.unlocked(species.id) && (state.pet(species.id)?.stage ?? 0) < 3);
  };
  function render() {
    const { data } = store;
    if (!data.state) return;
    if (!data.pets.ready) {
      sheet.body.replaceChildren(element("p", { className: "muted" }, "Pets need the pets database update (see the README)."));
      return;
    }
    const partner = data.profiles.find((profile) => profile.id !== store.user.id);
    const tabs = [["eggs", "Eggs"], ["mine", "My pets"], ...(partner ? [["partner", store.nameFor(partner.id)]] : [])];
    const segmented = element("div", { className: "segmented" }, ...tabs.map(([id, label]) => {
      const segment = button(label, () => { current = id; render(); }, "segment");
      segment.setAttribute("aria-pressed", String(current === id));
      return segment;
    }));
    const userId = current === "partner" && partner ? partner.id : store.user.id;
    const state = petState(store, userId);
    const summary = element("p", { className: "muted small" },
      `${state.hatched.length} of ${state.species.length} hatched · ${state.legendary.length} legendary`);
    let content;
    if (current === "eggs") {
      const filtered = state.species.filter((species) => matches(species, state));
      const filtering = filters.size > 0 || availableOnly;
      content = [questCard(store), filterBar(state),
        filtering ? element("div", { className: "filter-summary muted small" },
          `${filtered.length} of ${state.species.length} pets match`,
          button("Clear", () => { filters.clear(); availableOnly = false; render(); }, "link-button")) : null,
        filtering && !filtered.length ? element("p", { className: "empty-state muted" }, "No pets match all of those tags.") : null,
        ...RARITIES.map((rarity) => {
          const list = filtered.filter((species) => species.rarity === rarity.id);
          if (!list.length) return null;
          const level = list[0].unlock.find((criterion) => criterion.type === "level")?.n;
          return element("section", { className: "rarity-group", style: `--rarity:${rarity.color}` },
            element("h3", { className: "group-title rarity-title" }, `${rarity.label}${level > 1 ? ` · level ${level}+` : ""}`),
            element("div", { className: "species-grid" }, ...list.map((species) => speciesTile(store, species, state, userId))));
        })];
    } else {
      const shown = state.mine.filter((row) => row.stage >= 1 || row.questing || state.member.saved?.[row.species_id])
        .sort((a, b) => b.stage - a.stage || String(a.hatched_at).localeCompare(String(b.hatched_at)));
      const pinned = state.mine.filter((row) => row.pinned_at && row.stage >= 1)
        .sort((a, b) => String(a.pinned_at).localeCompare(String(b.pinned_at)));
      const showcase = pinned.length
        ? element("section", { className: "showcase", "aria-label": "Pinned pets" },
          element("h3", { className: "group-title" }, "📌 Showcase"),
          element("div", { className: "showcase-row" }, ...pinned.map((row) => {
            const species = state.speciesById(row.species_id);
            return element("button", { type: "button", className: "showcase-pet", "data-pinned": row.species_id,
              style: `--rarity:${rarityOf(species.rarity).color}`, onClick: () => openSpecies(store, species.id, { userId }) },
            petAvatar(species, row.stage, { size: "lg" }),
            element("strong", { className: "small" }, petLabel(species, row)),
            element("span", { className: "muted tiny" }, petSubtitle(species, row, { xp: state.petXp(species.id) })));
          })))
        : current === "mine" && state.hatched.length
          ? element("p", { className: "muted small" }, `📌 Pin up to ${MAX_PINS} pets from their page to show them off here.`) : null;
      content = [
        current === "partner" ? questCard(store, { userId }) : null,
        showcase,
        shown.length
          ? element("div", { className: "species-grid" }, ...shown.map((row) => speciesTile(store, state.speciesById(row.species_id), state, userId)))
          : element("div", { className: "empty-state" }, element("p", {}, current === "partner" ? "No pets hatched yet." : "Hatch your first egg to start your collection."),
            current === "mine" ? button("Browse eggs", () => { current = "eggs"; render(); }, "button secondary") : null),
      ];
    }
    sheet.body.replaceChildren(segmented, summary, ...content.filter(Boolean));
  }
  const unsubscribe = store.subscribe(render);
  sheet.dialog.addEventListener("close", unsubscribe);
  sheet.open();
  return sheet;
}
