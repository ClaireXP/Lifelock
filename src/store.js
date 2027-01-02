import { addDays } from "./health.js";
import { errorMessage } from "./ui.js";

const HISTORY_DAYS = 90;

async function readAll(supabase, table, orderColumns, filter = (query) => query, columns = "*") {
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    let query = filter(supabase.from(table).select(columns));
    for (const column of orderColumns) query = query.order(column);
    const { data, error } = await query.range(offset, offset + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}

function missingTable(error) {
  return ["PGRST202", "PGRST205", "42P01", "42883"].includes(error?.code);
}

const STAGE_WORDS = ["", "hatched", "grew up", "became Legendary"];

// Shared app data: settles finished days, then loads everything the tabs render.
export function createStore(supabase, user, notify) {
  const data = {
    state: null, tasks: [], profiles: [], assignments: [], completions: [], voids: [],
    ledger: [], dayResults: [], rewards: [], purchases: [], rewardsReady: true, kudos: [], kudosReady: true,
    offers: [], offersReady: false, challengeClaims: [], challengesReady: false,
    water: { settings: [], logs: [], ready: true },
    steps: { settings: [], ready: false },
    goals: { targets: [], logs: [], bonuses: [], ready: true },
    pets: { species: [], owned: [], switches: [], members: [], ready: true },
  };
  const listeners = new Set();
  let disposed = false;
  let loading = false;
  let refreshRequested = false;

  function nameFor(id) {
    if (id === user.id) return "You";
    const profile = data.profiles.find((entry) => entry.id === id);
    if (profile?.display_name) return profile.display_name;
    const others = data.profiles.filter((entry) => entry.id !== user.id);
    const index = others.findIndex((entry) => entry.id === id);
    return others.length <= 1 ? "Partner" : `Partner ${index + 1}`;
  }

  // Own name as others would see it (nameFor returns "You" for the signed-in user).
  function myName() {
    return data.profiles.find((entry) => entry.id === user.id)?.display_name || null;
  }

  async function loadRewards() {
    try {
      const [rewards, purchases] = await Promise.all([
        readAll(supabase, "rewards", ["created_at", "id"], (query) => query.is("archived_at", null)),
        readAll(supabase, "reward_purchases", ["purchased_at", "id"]),
      ]);
      return { rewards, purchases, rewardsReady: true };
    } catch (error) {
      if (missingTable(error)) return { rewards: [], purchases: [], rewardsReady: false };
      throw error;
    }
  }

  async function loadKudos(since) {
    try {
      const kudos = await readAll(supabase, "kudos", ["id"], (query) => query.gte("local_date", since));
      return { kudos, kudosReady: true };
    } catch (error) {
      if (missingTable(error)) return { kudos: [], kudosReady: false };
      throw error;
    }
  }

  // Task offers (accept/decline) arrive with migration 000024; until then assigning works as before.
  async function loadOffers() {
    try {
      const offers = await readAll(supabase, "task_offers", ["created_at", "task_id", "user_id"], undefined,
        "*, task:tasks(id, title, kind, target, due_date, created_by, deleted_at)");
      return { offers, offersReady: true };
    } catch (error) {
      if (missingTable(error)) return { offers: [], offersReady: false };
      throw error;
    }
  }

  // Team challenge claims arrive with migration 25.
  async function loadChallengeClaims(since) {
    try {
      const claims = await readAll(supabase, "team_challenge_claims", ["week_start", "user_id"], (query) => query.gte("week_start", since));
      return { challengeClaims: claims, challengesReady: true };
    } catch (error) {
      if (missingTable(error)) return { challengeClaims: [], challengesReady: false };
      throw error;
    }
  }

  // Live steps arrive with the live-steps migration; before that, steps are check-in only.
  async function loadSteps() {
    try {
      return { settings: await readAll(supabase, "step_settings", ["user_id"]), ready: true };
    } catch (error) {
      if (missingTable(error)) return { settings: [], ready: false };
      throw error;
    }
  }

  async function loadWater(since) {
    try {
      const [settings, logs] = await Promise.all([
        readAll(supabase, "water_settings", ["user_id"], undefined, "user_id,units,goal_override,goal_cups,task_id,updated_at"),
        readAll(supabase, "water_logs", ["user_id", "local_date"], (query) => query.gte("local_date", since)),
      ]);
      return { settings, logs, ready: true };
    } catch (error) {
      if (missingTable(error)) return { settings: [], logs: [], ready: false };
      throw error;
    }
  }

  // Goals arrive with the goals migration; before that only your own check-ins are readable.
  async function loadGoals(since) {
    const logs = await readAll(supabase, "health_logs", ["user_id", "local_date"], (query) => query.gte("local_date", since));
    try {
      const [targets, bonuses] = await Promise.all([
        readAll(supabase, "health_goals", ["user_id", "metric"]),
        readAll(supabase, "goal_bonuses", ["user_id", "period_start", "metric", "period"], (query) => query.gte("period_start", since)),
      ]);
      return { targets, logs, bonuses, ready: true };
    } catch (error) {
      if (missingTable(error)) return { targets: [], logs, bonuses: [], ready: false };
      throw error;
    }
  }

  // Pets arrive with the pets migration. pet_overview also advances quests that are now met.
  async function loadPets() {
    try {
      const overview = await supabase.rpc("pet_overview");
      if (overview.error) throw overview.error;
      const [species, owned, switches] = await Promise.all([
        readAll(supabase, "pet_species", ["sort", "id"], (query) => query.eq("active", true)),
        readAll(supabase, "pets", ["user_id", "species_id"]),
        // Next-day switches arrive with migration 000014.
        readAll(supabase, "pet_switches", ["user_id"]).catch((error) => {
          if (missingTable(error)) return [];
          throw error;
        }),
      ]);
      return { species, owned, switches, members: overview.data.members, ready: true };
    } catch (error) {
      if (missingTable(error)) return { species: [], owned: [], switches: [], members: [], ready: false };
      throw error;
    }
  }

  // Celebrates stages reached since this device last looked (either of you may have synced them).
  function announce(owned, species) {
    const key = `lifelock:pet-stages:${user.id}`;
    let seen = null;
    try { seen = JSON.parse(localStorage.getItem(key)); } catch { seen = null; }
    const next = Object.fromEntries(owned.map((row) => [`${row.user_id}:${row.species_id}`, row.stage]));
    if (seen) {
      for (const row of owned) {
        const before = seen[`${row.user_id}:${row.species_id}`] ?? 0;
        const kind = species.find((item) => item.id === row.species_id);
        if (row.stage <= before || !kind) continue;
        const who = row.user_id === user.id ? "Your" : `${nameFor(row.user_id)}'s`;
        notify(`${row.stage === 1 ? "🐣" : row.stage === 3 ? "🌟" : "✨"} ${who} ${row.nickname ? `${row.nickname} the ${kind.name}` : kind.name} ${STAGE_WORDS[row.stage]}! ${kind.emoji}`);
      }
    }
    localStorage.setItem(key, JSON.stringify(next));
  }

  async function refresh() {
    if (disposed) return;
    if (loading) { refreshRequested = true; return; }
    loading = true;
    try {
      let settlement;
      let attempts = 0;
      do {
        const { data: result, error } = await supabase.rpc("settle_my_days");
        if (error) throw error;
        settlement = result;
        attempts += 1;
        if (attempts > 100 && !settlement.caught_up) throw new Error("Too much history to settle automatically.");
      } while (!settlement.caught_up);
      const stateResult = await supabase.rpc("my_state");
      if (stateResult.error) throw stateResult.error;
      const since = addDays(stateResult.data.local_date, -HISTORY_DAYS);
      const recent = (query) => query.gte("local_date", since);
      const [tasks, profiles, assignments, completions, voids, ledger, dayResults, rewardData, water, goals, pets, kudosData, steps, offerData, claimData] = await Promise.all([
        readAll(supabase, "tasks", ["id"], (query) => query.is("deleted_at", null)),
        readAll(supabase, "profiles", ["id"]),
        readAll(supabase, "task_assignments", ["task_id", "user_id"]),
        readAll(supabase, "completions", ["task_id", "user_id", "local_date"]),
        readAll(supabase, "task_voids", ["task_id", "user_id", "local_date"]),
        readAll(supabase, "ledger", ["id"], recent),
        readAll(supabase, "day_results", ["user_id", "local_date"], recent),
        loadRewards(),
        loadWater(since),
        loadGoals(addDays(since, -31)),
        loadPets(),
        loadKudos(since),
        loadSteps(),
        loadOffers(),
        loadChallengeClaims(since),
      ]);
      if (disposed) return;
      Object.assign(data, { state: stateResult.data, tasks, profiles, assignments, completions, voids,
        ledger, dayResults, water, goals, pets, steps }, rewardData, kudosData, offerData, claimData);
      if (pets.ready) announce(pets.owned, pets.species);
      for (const listener of listeners) listener(data);
      window.dispatchEvent(new CustomEvent("lifelock:state", { detail: data.state }));
    } finally {
      loading = false;
      if (refreshRequested && !disposed) {
        refreshRequested = false;
        refresh().catch((error) => notify(`Could not refresh: ${errorMessage(error)}`, true));
      }
    }
  }

  async function mutate(name, args, success, request) {
    try {
      const { data: result, error } = await supabase.rpc(name, args);
      if (error) throw error;
      request?.clear();
      if (success?.undo) notify(success.text, false, { label: "Undo", run: success.undo });
      else if (success) notify(success);
      try { await refresh(); } catch (error) { notify(`Saved, but refresh failed: ${errorMessage(error)}`, true); }
      return result ?? true;
    } catch (error) {
      notify(errorMessage(error), true);
      return null;
    }
  }

  function subscribe(listener) {
    listeners.add(listener);
    if (data.state) listener(data);
    return () => listeners.delete(listener);
  }

  async function start() {
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!timezone) throw new Error("Could not determine your time zone. Configure it in Settings.");
    const { error } = await supabase.rpc("bootstrap_profile", { p_timezone: timezone });
    if (error) throw error;
    await refresh();
  }

  const timer = setInterval(() => {
    if (!document.hidden && !document.querySelector("dialog[open]")) {
      refresh().catch((error) => notify(`Could not refresh: ${errorMessage(error)}`, true));
    }
  }, 30000);
  const onRefresh = () => refresh().catch((error) => notify(errorMessage(error), true));
  window.addEventListener("lifelock:refresh", onRefresh);

  return {
    data, user, supabase, notify, nameFor, myName, refresh, mutate, subscribe, start,
    dispose() {
      disposed = true;
      clearInterval(timer);
      window.removeEventListener("lifelock:refresh", onRefresh);
      listeners.clear();
    },
  };
}
