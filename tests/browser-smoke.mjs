import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const appUrl = process.env.LIFELOCK_TEST_URL || "http://127.0.0.1:4173/Lifelock/";
const executablePath = process.env.CHROME_PATH || (process.platform === "win32"
  ? "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"
  : "/usr/bin/google-chrome");
const userId = "00000000-0000-0000-0000-000000000001";
const taskId = "20000000-0000-0000-0000-000000000001";
const today = new Date().toISOString().slice(0, 10);
const profile = { id: userId, timezone: "UTC", streak: 1, xp: 11, coins: 600, freezes: 0, accent: null, picture: null };
const daysAgo = (days) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
const ledger = [3, 2, 1].map((days, index) => ({ id: index + 1, user_id: userId, local_date: daysAgo(days),
  kind: "day_reward", xp_delta: 11 + index, coin_delta: 11 + index }));
const dayResults = [3, 2, 1].map((days, index) => ({ user_id: userId, local_date: daysAgo(days), outcome: "rewarded",
  streak: index + 1, snapshot: { tasks: [{ kind: "daily", completed: true, voided: false }] } }));
const rewards = [];
const purchases = [];
const tasks = [];
const assignments = [];
const completions = [];
const partnerCompletions = [];
const kudosRows = [];
const kudosCalls = [];
const offers = [];
const offerCalls = [];
const restoreCalls = [];
const deletedTasks = [];
const reminderSettings = [];
const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
const dayAfter = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
let googleEvents = [{ id: "birthday", summary: "Friend's birthday",
  start: { date: tomorrow }, end: { date: dayAfter } }];
const holidayEvents = [{ id: "holiday", summary: "Holiday party", start: { dateTime: `${today}T18:00:00Z` },
  end: { dateTime: `${today}T20:00:00Z` } }];
let calendarSources = [];
let calendarEvents = [];
const createdGoogleEvents = [];
const waterTaskId = "30000000-0000-0000-0000-000000000001";
let waterSettings = null;
const waterLogs = [3, 2, 1].map((days, index) => ({ user_id: userId, local_date: daysAgo(days), cups: [10, 6, 11][index], goal_cups: 10 }));
const waterCalls = [];
const healthGoals = [];
const goalCalls = [];
const healthSubmissions = [];
const healthCorrections = [];
let healthLog = null;
let todaySteps = null;
const stepSettings = [];
const stepCalls = [];
const yesterday = new Date(`${today}T00:00:00Z`);
yesterday.setUTCDate(yesterday.getUTCDate() - 1);
const yesterdayDate = yesterday.toISOString().slice(0, 10);
let notificationPreferences = null;
const partnerId = "00000000-0000-0000-0000-000000000002";
const partnerProfile = { id: partnerId, timezone: "UTC", streak: 4, xp: 240, coins: 90, freezes: 1, accent: "#38b6ff" };
ledger.push({ id: 99, user_id: partnerId, local_date: today, kind: "day_reward", xp_delta: 50, coin_delta: 20 });
const petSpecies = [
  { id: "chick", name: "Chick", emoji: "🐤", rarity: "common", blurb: "Tiny and loud.", sort: 1, active: true,
    unlock: [{ type: "level", n: 1 }],
    tiers: [[{ type: "cups", n: 25 }], [{ type: "all_goal_days", n: 3 }], [{ type: "cups", n: 80 }]] },
  { id: "cat", name: "Cat", emoji: "🐱", rarity: "common", blurb: "Judges you lovingly.", sort: 2, active: true,
    unlock: [{ type: "level", n: 1 }],
    tiers: [[{ type: "tasks", n: 5 }], [{ type: "best_streak", n: 7 }], [{ type: "checkins", n: 20 }]] },
  { id: "dolphin", name: "Dolphin", emoji: "🐬", rarity: "rare", blurb: "Lives in your water bottle.", sort: 3, active: true,
    unlock: [{ type: "level", n: 6 }, { type: "pets", n: 3 }, { type: "cups", n: 100 }],
    tiers: [[{ type: "cups", n: 50 }, { type: "all_goal_days", n: 3 }], [{ type: "cups", n: 100 }, { type: "all_goal_weeks", n: 1 }],
      [{ type: "cups", n: 200 }, { type: "all_goal_weeks", n: 2 }]] },
];
const petRows = [
  { user_id: partnerId, species_id: "chick", stage: 3, questing: false, quest_started_on: null, favorite: true,
    hatched_at: new Date().toISOString() },
  { user_id: partnerId, species_id: "cat", stage: 0, questing: true, quest_started_on: today, favorite: false, hatched_at: null },
];
const petCalls = [];
const accentCalls = [];
const pictureCalls = [];
const petSwitches = [];
const markCalls = [];
const postponeCalls = [];
const adjustCalls = [];
function petMember(id) {
  const quest = petRows.find((row) => row.user_id === id && row.questing);
  const kind = quest && petSpecies.find((item) => item.id === quest.species_id);
  const tiersOf = (speciesId, value) => petSpecies.find((item) => item.id === speciesId).tiers
    .map((list) => ({ met: false, criteria: list.map((criterion) => ({ ...criterion, value })) }));
  return { user_id: id, today,
    quest: quest ? { species_id: quest.species_id, started_on: quest.quest_started_on, stage: quest.stage,
      tiers: kind.tiers.map((list) => ({ met: false, criteria: list.map((criterion) => ({ ...criterion, value: 2 })) })) } : null,
    saved: Object.fromEntries(petRows.filter((row) => row.user_id === id && !row.questing && row.stage < 3)
      .map((row) => [row.species_id, tiersOf(row.species_id, 1)])),
    unlocks: Object.fromEntries(petSpecies.map((item) => [item.id, { met: item.id !== "dolphin",
      criteria: item.unlock.map((criterion) => ({ ...criterion, value: item.id === "dolphin" ? 1 : criterion.n })) }])),
    pet_xp: Object.fromEntries(petRows.filter((row) => row.user_id === id).map((row) => [row.species_id, 120])) };
}
function logHealth(date, screen, sleep, steps) {
  const goal = (metric) => healthGoals.find((row) => row.metric === metric)?.daily_target ?? null;
  const row = { user_id: userId, local_date: date, screen_minutes: screen, sleep_minutes: sleep, steps,
    screen_goal: goal("screen"), sleep_goal: goal("sleep"), step_goal: goal("steps") };
  row.screen_xp = screen != null && row.screen_goal != null && screen <= row.screen_goal ? 10 : 0;
  row.sleep_xp = sleep != null && row.sleep_goal != null && sleep >= row.sleep_goal ? 10 : 0;
  row.steps_xp = steps != null && row.step_goal != null && steps >= row.step_goal ? 10 : 0;
  return row;
}
const healthXp = (row) => row.screen_xp + row.sleep_xp + row.steps_xp;
const errors = [];
const browser = await chromium.launch({ executablePath, headless: true });

let page;
try {
  // The mocks use UTC dates, so the browser must agree on what "today" is at any local hour.
  page = await browser.newPage({ viewport: { width: 390, height: 844 }, timezoneId: "UTC" });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (msg) => { if (msg.type() === "error") console.error("console:", msg.text()); });
  page.on("requestfailed", (req) => console.error("failed:", req.url(), req.failure()?.errorText));
  await page.addInitScript(({ userId }) => {
    localStorage.setItem("sb-example-auth-token", JSON.stringify({
      access_token: "mock-access-token",
      refresh_token: "mock-refresh-token",
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      expires_in: 3600,
      token_type: "bearer",
      user: { id: userId, email: "person@example.test", user_metadata: { full_name: "Test User" } },
    }));
  }, { userId });
  await page.route("https://accounts.google.com/gsi/client", (route) => route.fulfill({
    status: 200, contentType: "application/javascript",
    body: `window.google = { accounts: { oauth2: { initTokenClient(options) {
      return { requestAccessToken() { options.callback(window.__denyCalendar
        ? { error: "access_denied" } : { access_token: "mock-calendar-token" }); } };
    } } } };`,
  }));
  await page.route("https://www.googleapis.com/calendar/v3/**", async (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: {
        "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, content-type",
        "access-control-allow-methods": "GET, POST, OPTIONS",
      } });
      return;
    }
    assert.equal(request.headers().authorization, "Bearer mock-calendar-token");
    const path = new URL(request.url()).pathname;
    if (request.method() === "POST") {
      const body = request.postDataJSON();
      createdGoogleEvents.push(body);
      const created = { id: `created-${createdGoogleEvents.length}`, ...body };
      googleEvents = [...googleEvents, created];
      await route.fulfill({ status: 200, contentType: "application/json",
        headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(created) });
      return;
    }
    const data = path.endsWith("/calendarList")
      ? { items: [{ id: "friends@example.test", summary: "Friends", accessRole: "writer", backgroundColor: "#35c98f" },
        { id: "holidays@example.test", summary: "Holidays", accessRole: "reader", backgroundColor: "#ff9f43" }] }
      : { items: path.includes("holidays") ? holidayEvents : googleEvents };
    await route.fulfill({ status: 200, contentType: "application/json",
      headers: { "access-control-allow-origin": "*" }, body: JSON.stringify(data) });
  });
  await page.route("https://example.supabase.co/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = { "access-control-allow-origin": "*", "access-control-allow-headers": "*" };
    if (request.method() === "OPTIONS") {
      await route.fulfill({ status: 204, headers: { ...headers, "access-control-allow-methods": "*" } });
      return;
    }
    let data;
    const name = url.pathname.split("/").pop();
    if (name === "is_member") data = true;
    else if (name === "bootstrap_profile") {
      data = request.headers().accept?.includes("vnd.pgrst.object") ? profile : [profile];
    } else if (name === "settle_my_days") data = { caught_up: true };
    else if (name === "my_state") data = { ...profile, level: 1, local_date: today, caught_up: true };
    else if (name === "set_display_name") {
      const body = request.postDataJSON();
      const target = body.p_user_id === userId ? profile : partnerProfile;
      target.display_name = body.p_name || null;
      data = null;
    }
    else if (name === "save_task") {
      const body = request.postDataJSON();
      const saved = { id: body.p_task_id ?? taskId, title: body.p_title, details: body.p_details, kind: body.p_kind, target: body.p_target,
        due_date: body.p_due_date, due_time: body.p_due_time, visibility: body.p_visibility, created_by: userId };
      if (body.p_task_id) tasks.splice(tasks.findIndex((task) => task.id === body.p_task_id), 1, saved);
      else {
        tasks.push(saved);
        assignments.push(...body.p_assignees.map((id) => ({ task_id: taskId, user_id: id })));
      }
      data = [tasks[0]];
    } else if (name === "postpone_task") {
      const body = request.postDataJSON();
      postponeCalls.push(body);
      const ok = body.p_password === "test password";
      if (ok) tasks.find((task) => task.id === body.p_task_id).due_date = body.p_due_date;
      data = ok ? { updated: true, due_date: body.p_due_date } : { updated: false, reason: "invalid_password" };
    } else if (name === "set_completion") {
      const body = request.postDataJSON();
      completions.splice(0, completions.length, { task_id: body.p_task_id, user_id: userId,
        local_date: body.p_local_date, completed: body.p_completed, done_by: body.p_completed ? [userId] : [] });
      data = { completed: body.p_completed, xp: body.p_completed ? 5 : 0 };
    } else if (name === "mark_task") {
      const body = request.postDataJSON();
      markCalls.push(body);
      const doers = body.p_completed ? body.p_doers || [userId] : [];
      const list = body.p_user_id === userId ? completions : partnerCompletions;
      const index = list.findIndex((row) => row.task_id === body.p_task_id && row.user_id === body.p_user_id && row.local_date === body.p_local_date);
      if (index >= 0) list.splice(index, 1);
      list.push({ task_id: body.p_task_id, user_id: body.p_user_id, local_date: body.p_local_date,
        completed: body.p_completed, done_by: doers, marked_by: body.p_user_id === userId ? null : userId });
      data = { completed: body.p_completed, done_by: doers, xp: 5 * doers.length };
    } else if (name === "adjust_task_count") {
      const body = request.postDataJSON();
      adjustCalls.push(body);
      const list = body.p_user_id === userId ? completions : partnerCompletions;
      let row = list.find((item) => item.task_id === body.p_task_id && item.user_id === body.p_user_id && item.local_date === body.p_local_date);
      if (!row) list.push(row = { task_id: body.p_task_id, user_id: body.p_user_id, local_date: body.p_local_date,
        completed: false, times: 0, done_by: [] });
      const count = (row.completed ? row.times : 0) + body.p_delta;
      Object.assign(row, { completed: count > 0, times: Math.max(count, 1), done_by: count > 0 ? [userId] : [] });
      data = { task_id: body.p_task_id, user_id: body.p_user_id, local_date: body.p_local_date,
        week_count: count, target: tasks.find((task) => task.id === body.p_task_id).target, xp: body.p_delta > 0 ? 5 : -5 };
    } else if (name === "sync_calendar") {
      const body = request.postDataJSON();
      calendarSources = [...calendarSources.filter((source) => source.calendar_id !== body.p_calendar_id),
        { calendar_id: body.p_calendar_id, calendar_name: body.p_calendar_name, color: body.p_color,
          synced_at: new Date().toISOString(), synced_by: userId }]
        .sort((a, b) => a.calendar_id.localeCompare(b.calendar_id));
      calendarEvents = [...calendarEvents.filter((event) => event.calendar_id !== body.p_calendar_id),
        ...body.p_events.map((event) => ({ ...event, calendar_id: body.p_calendar_id }))];
      data = null;
    } else if (name === "remove_calendar") {
      const body = request.postDataJSON();
      calendarSources = calendarSources.filter((source) => source.calendar_id !== body.p_calendar_id);
      calendarEvents = calendarEvents.filter((event) => event.calendar_id !== body.p_calendar_id);
      data = null;
    } else if (name === "my_water_settings") data = waterSettings;
    else if (name === "save_water_settings") {
      const body = request.postDataJSON();
      waterCalls.push(body);
      const goal = body.p_goal_override ?? 10;
      waterSettings = { weight_kg: body.p_weight_kg, height_cm: body.p_height_cm, units: body.p_units,
        goal_override: body.p_goal_override, goal_cups: goal, recommended_cups: 10, task_id: waterTaskId };
      if (!healthGoals.some((row) => row.metric === "water")) {
        healthGoals.push({ user_id: userId, metric: "water", daily_target: goal, started_on: today });
      }
      if (!tasks.some((task) => task.id === waterTaskId)) {
        tasks.push({ id: waterTaskId, title: "💧 Drink water", details: null, kind: "daily", target: null,
          due_date: null, visibility: "owner", created_by: userId });
        assignments.push({ task_id: waterTaskId, user_id: userId });
      }
      data = waterSettings;
    } else if (name === "log_water") {
      const body = request.postDataJSON();
      waterCalls.push(body);
      let log = waterLogs.find((row) => row.local_date === body.p_local_date);
      if (!log) waterLogs.push(log = { user_id: userId, local_date: body.p_local_date, cups: 0, goal_cups: waterSettings.goal_cups });
      log.cups = Math.max(0, body.p_mode === "set" ? body.p_cups : log.cups + body.p_cups);
      const wasComplete = completions.some((row) => row.task_id === waterTaskId && row.completed);
      const completed = log.cups >= waterSettings.goal_cups;
      const others = completions.filter((row) => row.task_id !== waterTaskId);
      completions.splice(0, completions.length, ...others,
        { task_id: waterTaskId, user_id: userId, local_date: body.p_local_date, completed });
      const bonuses = completed && !wasComplete
        ? [{ metric: "water", period: "day", period_start: body.p_local_date, change: "earned", xp: 10, coins: 0 }] : [];
      data = { local_date: body.p_local_date, cups: log.cups, goal_cups: waterSettings.goal_cups, completed,
        task_active: true, bonuses };
    } else if (name === "water_settings") {
      data = waterSettings ? [{ user_id: userId, units: waterSettings.units, goal_override: waterSettings.goal_override,
        goal_cups: waterSettings.goal_cups, task_id: waterTaskId, updated_at: new Date().toISOString() }] : [];
    } else if (name === "water_logs") {
      data = waterLogs;
    } else if (name === "delete_task") {
      const body = request.postDataJSON();
      data = body.p_password === "mock-admin-password"
        ? { deleted: true } : { deleted: false, reason: "invalid_password" };
      if (data.deleted) deletedTasks.push(...tasks.splice(tasks.findIndex((task) => task.id === body.p_task_id), 1));
    } else if (name === "push_ensure_source") {
      const body = request.postDataJSON();
      const calendar = Boolean(body.p_calendar_id);
      data = [{ source_key: calendar ? "calendar:mock" : `task:${body.p_task_id}`, scheduler_active: calendar }];
    } else if (name === "push_sources") data = [{
      source_key: url.searchParams.get("kind") === "eq.calendar" ? "calendar:mock" : `task:${taskId}`,
    }];
    else if (name === "push_source_settings" && request.method() === "POST") {
      reminderSettings.push(request.postDataJSON());
      data = null;
    } else if (name === "push_source_settings") {
      const sourceKey = url.searchParams.get("source_key")?.replace(/^eq\./, "");
      data = reminderSettings.filter((setting) => setting.source_key === sourceKey);
    } else if (name === "push_preferences" && request.method() === "POST") {
      notificationPreferences = request.postDataJSON();
      data = null;
    }
    else if (name === "set_health_goal") {
      const body = request.postDataJSON();
      goalCalls.push(body);
      healthGoals.push({ user_id: userId, metric: body.p_metric, daily_target: body.p_target, started_on: today });
      data = { ...healthGoals.at(-1), bonuses: [] };
    } else if (name === "admin_set_health_goal") {
      const body = request.postDataJSON();
      goalCalls.push(body);
      if (body.p_password !== "mock-admin-password") data = { updated: false, reason: "invalid_password" };
      else {
        const goal = healthGoals.find((row) => row.metric === body.p_metric);
        goal.daily_target = body.p_target;
        data = { updated: true, goal, bonuses: [] };
      }
    } else if (name === "submit_health_log" || name === "submit_check_in") {
      const body = request.postDataJSON();
      healthSubmissions.push(body);
      healthLog = logHealth(body.p_local_date, body.p_screen_minutes, body.p_sleep_minutes, body.p_steps);
      const water = waterLogs.find((row) => row.local_date === body.p_local_date);
      if (body.p_water_cups != null && water) Object.assign(water, { cups: body.p_water_cups, confirmed: true });
      data = { ...healthLog, xp_earned: healthXp(healthLog), bonuses: [] };
    } else if (name === "log_steps") {
      const body = request.postDataJSON();
      stepCalls.push(body);
      const goal = healthGoals.find((row) => row.metric === "steps").daily_target;
      const before = todaySteps?.steps ?? 0;
      const steps = Math.max(0, body.p_mode === "set" ? body.p_steps : before + body.p_steps);
      todaySteps = { user_id: userId, local_date: body.p_local_date, steps, step_goal: goal, steps_confirmed: false,
        screen_minutes: null, sleep_minutes: null, screen_xp: 0, sleep_xp: 0, steps_xp: steps >= goal ? 10 : 0 };
      const bonuses = steps >= goal && before < goal
        ? [{ metric: "steps", period: "day", period_start: body.p_local_date, change: "earned", xp: 10, coins: 0 }] : [];
      data = { local_date: body.p_local_date, steps, goal, completed: steps >= goal, task_active: stepSettings.length > 0, bonuses };
    } else if (name === "correct_health_log") {
      const body = request.postDataJSON();
      healthCorrections.push(body);
      if (body.p_password !== "mock-admin-password") data = { updated: false, reason: "invalid_password" };
      else {
        const before = healthXp(healthLog);
        const corrected = logHealth(healthLog.local_date, body.p_screen_minutes ?? healthLog.screen_minutes,
          body.p_sleep_minutes ?? healthLog.sleep_minutes, body.p_steps ?? healthLog.steps);
        healthLog = { ...corrected, screen_goal: healthLog.screen_goal, sleep_goal: healthLog.sleep_goal, step_goal: healthLog.step_goal };
        healthLog.steps_xp = healthLog.steps >= healthLog.step_goal ? 10 : 0;
        data = { ...healthLog, updated: true, xp_change: healthXp(healthLog) - before, bonuses: [] };
      }
    }
    else if (name === "health_logs") data = [healthLog, todaySteps].filter(Boolean);
    else if (name === "step_settings") data = stepSettings;
    else if (name === "health_goals") data = healthGoals;
    else if (name === "goal_bonuses") data = [];
    else if (name === "pet_overview") data = { members: [petMember(userId), petMember(partnerId)], events: [] };
    else if (name === "pet_species") data = petSpecies;
    else if (name === "pets") data = petRows;
    else if (name === "pet_switches") data = petSwitches;
    else if (name === "choose_egg") {
      const body = request.postDataJSON();
      petCalls.push(["choose_egg", body.p_species]);
      const current = petRows.find((row) => row.user_id === userId && row.questing);
      if (current && current.species_id === body.p_species) {
        petSwitches.splice(0);
        data = { cancelled: true, species_id: body.p_species, events: [] };
      } else if (current) {
        petSwitches.splice(0, 1, { user_id: userId, species_id: body.p_species, effective_on: "tomorrow" });
        data = { scheduled: true, species_id: body.p_species, effective_on: "tomorrow", previous: current.species_id, events: [] };
      } else {
        let row = petRows.find((item) => item.user_id === userId && item.species_id === body.p_species);
        if (!row) petRows.push(row = { user_id: userId, species_id: body.p_species, stage: 0, favorite: false, hatched_at: null });
        Object.assign(row, { questing: true, quest_started_on: today });
        data = { pet: row, previous: null, events: [] };
      }
    } else if (name === "set_favorite_pet") {
      const body = request.postDataJSON();
      petCalls.push(["set_favorite_pet", body.p_species]);
      for (const row of petRows) if (row.user_id === userId) row.favorite = row.species_id === body.p_species;
      data = null;
    } else if (name === "set_pet_name") {
      const body = request.postDataJSON();
      petCalls.push(["set_pet_name", body.p_species, body.p_name]);
      const row = petRows.find((item) => item.user_id === userId && item.species_id === body.p_species);
      row.nickname = body.p_name.trim() || null;
      data = row.nickname;
    } else if (name === "set_pet_pinned") {
      const body = request.postDataJSON();
      petCalls.push(["set_pet_pinned", body.p_species, body.p_pinned]);
      const row = petRows.find((item) => item.user_id === userId && item.species_id === body.p_species);
      row.pinned_at = body.p_pinned ? new Date().toISOString() : null;
      data = null;
    }
    else if (name === "profiles") data = [profile, partnerProfile];
    else if (name === "ledger") data = ledger;
    else if (name === "day_results") data = dayResults;
    else if (name === "rewards") data = rewards;
    else if (name === "reward_purchases") data = purchases;
    else if (name === "save_reward") {
      const body = request.postDataJSON();
      rewards.push({ id: `reward-${rewards.length + 1}`, title: body.p_title, emoji: body.p_emoji,
        price: body.p_price, created_by: userId, archived_at: null });
      data = rewards.at(-1);
    } else if (name === "buy_reward") {
      const body = request.postDataJSON();
      const reward = rewards.find((item) => item.id === body.p_reward_id);
      profile.coins -= reward.price;
      purchases.push({ id: `purchase-${purchases.length + 1}`, reward_id: reward.id, buyer: userId, title: reward.title,
        emoji: reward.emoji, price: reward.price, local_date: today, fulfilled_at: null });
      data = { coins: profile.coins };
    } else if (name === "fulfill_reward") {
      const body = request.postDataJSON();
      purchases.find((item) => item.id === body.p_purchase_id).fulfilled_at = new Date().toISOString();
      data = null;
    }
    else if (name === "tasks") data = tasks;
    else if (name === "task_assignments") data = assignments;
    else if (name === "completions") data = [...completions, ...partnerCompletions];
    else if (name === "kudos") data = kudosRows;
    else if (name === "task_offers") data = offers;
    else if (name === "respond_task_offer" || name === "dismiss_task_offer") {
      const body = request.postDataJSON();
      offerCalls.push({ name, ...body });
      const index = offers.findIndex((offer) => offer.task_id === body.p_task_id);
      if (name === "respond_task_offer" && body.p_accept) assignments.push({ task_id: body.p_task_id, user_id: userId });
      offers.splice(index, 1);
      data = name === "dismiss_task_offer" ? null : { task_id: body.p_task_id, accepted: body.p_accept, task_removed: false };
    }
    else if (name === "give_kudos") {
      const body = request.postDataJSON();
      kudosCalls.push(body);
      kudosRows.push({ id: 1, from_user: userId, to_user: body.p_to_user, task_id: body.p_task_id, local_date: body.p_local_date,
        size: body.p_size, xp: { cheer: 0, meaningful: 3, medium: 10, big: 25 }[body.p_size], note: body.p_note, created_at: new Date().toISOString() });
      data = { xp: kudosRows.at(-1).xp };
    }
    else if (name === "task_voids") data = [];
    else if (name === "calendar_events") data = calendarEvents;
    else if (name === "calendar_sources") data = calendarSources;
    else if (name === "push_preferences") data = notificationPreferences ? [notificationPreferences] : [];
    else if (name === "admin_status") data = { schema_version: 26, push_installed: true, push_schema_version: 2, push_scheduler: true,
      settle_scheduled: true, keepalive_at: new Date(Date.now() - 3600000).toISOString(), keepalive_pings: 4 };
    else if (name === "team_challenge_claims") data = [];
    else if (name === "claim_team_challenge") data = { xp: 25, coins: 25 };
    else if (name === "restore_task") {
      const body = request.postDataJSON();
      restoreCalls.push(body.p_task_id);
      const task = deletedTasks.find((item) => item.id === body.p_task_id);
      if (task) tasks.push(task);
      data = { restored: true, task_id: body.p_task_id };
    }
    else if (name === "set_accent") { const body = request.postDataJSON(); accentCalls.push(body.p_color); data = { ...profile, accent: body.p_color }; }
    else if (name === "set_picture") { const body = request.postDataJSON(); pictureCalls.push(body.p_species); profile.picture = body.p_species; data = { ...profile }; }
    else { console.error(`Unexpected mocked request: ${request.method()} ${url.pathname}${url.search}`); throw new Error(`Unexpected mocked request: ${request.method()} ${url.pathname}`); }
    await route.fulfill({ status: 200, headers, contentType: "application/json", body: JSON.stringify(data) });
  });
  await page.goto(appUrl, { waitUntil: "domcontentloaded" });
  const sheet = page.locator("dialog[open]").last();
  const shot = async (name) => {
    if (!process.env.LIFELOCK_SCREENSHOT_DIR) return;
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${process.env.LIFELOCK_SCREENSHOT_DIR}/${name}.png` });
  };
  const closeSheet = async () => {
    const open = await page.locator("dialog[open]").count();
    await sheet.getByRole("button", { name: "Close" }).click();
    await page.waitForFunction((count) => document.querySelectorAll("dialog[open]").length < count, open);
  };
  await page.locator(".me-level .level-line", { hasText: /^Level 1 · / }).waitFor();
  await page.getByText("Nothing on your list today.").waitFor();
  assert.deepEqual(await page.locator(".bottom-nav [data-tab]").evaluateAll((items) => items.map((item) => item.dataset.tab)),
    ["home", "tasks", "calendar", "shop"]);
  await page.getByRole("button", { name: /Log yesterday's check-in/ }).click();
  await sheet.getByRole("heading", { name: "Yesterday's check-in" }).waitFor();
  assert.equal(await sheet.getByRole("button", { name: "Set goal" }).count(), 3);
  await sheet.getByRole("button", { name: "Set goal" }).first().click();
  const goalSettings = page.locator("#goal-settings");
  await goalSettings.waitFor();
  const lockIn = async (metric, fill) => {
    const row = goalSettings.locator(`.goal-setting[data-metric="${metric}"]`);
    await fill(row);
    page.once("dialog", (dialog) => dialog.accept());
    await row.getByRole("button", { name: "Lock in" }).click();
    await row.getByText("🔒", { exact: false }).waitFor();
  };
  await lockIn("screen", (row) => row.getByLabel("Screen time goal hours").fill("3"));
  await lockIn("sleep", (row) => row.getByLabel("Sleep goal hours").fill("7"));
  await lockIn("steps", (row) => row.getByLabel("Steps goal", { exact: true }).fill("8000"));
  assert.deepEqual(goalCalls, [{ p_metric: "screen", p_target: 180 }, { p_metric: "sleep", p_target: 420 },
    { p_metric: "steps", p_target: 8000 }]);
  await shot("settings-goals");
  const stepsRow = goalSettings.locator('.goal-setting[data-metric="steps"]');
  await stepsRow.getByRole("button", { name: "Change" }).click();
  await stepsRow.getByLabel("Steps goal", { exact: true }).fill("9000");
  await stepsRow.getByLabel("Admin password to change Steps goal").fill("incorrect");
  await stepsRow.getByRole("button", { name: "Save" }).click();
  await page.getByText("Incorrect admin password or admin password is not configured.").waitFor();
  assert.equal(healthGoals.find((row) => row.metric === "steps").daily_target, 8000);
  await stepsRow.getByLabel("Admin password to change Steps goal").fill("mock-admin-password");
  await stepsRow.getByRole("button", { name: "Save" }).click();
  await page.getByText(/Steps goal changed/).waitFor();
  assert.equal(healthGoals.find((row) => row.metric === "steps").daily_target, 9000);
  const names = page.locator("#name-settings");
  await names.getByLabel("Your partner's name").fill("Dylan");
  await names.getByRole("button", { name: "Save names" }).click();
  await page.getByText("Names saved.").waitFor();
  assert.equal(partnerProfile.display_name, "Dylan");
  await page.waitForFunction(() => {
    const input = document.querySelector("#name-settings input");
    return input && getComputedStyle(input).fontSize === "16px";
  });
  await names.getByLabel("Your partner's name").fill("");
  await names.getByRole("button", { name: "Save names" }).click();
  await page.waitForFunction(() => !document.querySelector("#name-settings button")?.disabled);
  assert.equal(partnerProfile.display_name, null);
  await page.locator('dialog[aria-label="Settings"]').getByRole("button", { name: "Close" }).click();
  const checkIn = page.locator('dialog[aria-label="Daily check-in"]');
  await checkIn.getByLabel("Screen time hours").fill("1");
  await checkIn.getByText("✓ Goal hit · worth 10 XP").waitFor();
  await checkIn.getByLabel("Sleep hours").fill("8");
  await checkIn.getByLabel("Steps", { exact: true }).fill("9000");
  await shot("checkin");
  await checkIn.getByRole("button", { name: "Submit check-in" }).click();
  await checkIn.getByRole("heading", { name: "✅ Yesterday's check-in is done" }).waitFor();
  await page.getByText("Check-in saved · +30 XP!").waitFor();
  assert.deepEqual(healthSubmissions, [{ p_local_date: yesterdayDate, p_screen_minutes: 60,
    p_sleep_minutes: 480, p_steps: 9000, p_water_cups: null }]);
  await checkIn.getByRole("button", { name: "Fix a mistake" }).click();
  assert.equal(await checkIn.getByLabel("Corrected steps").inputValue(), "9000");
  await checkIn.getByLabel("Corrected steps").fill("7000");
  await checkIn.getByLabel("Admin password for correction").fill("incorrect");
  await checkIn.getByRole("button", { name: "Save correction" }).click();
  await page.getByText("Incorrect admin password or admin password is not configured.").waitFor();
  assert.equal(healthLog.steps, 9000);
  await checkIn.getByLabel("Admin password for correction").fill("mock-admin-password");
  await checkIn.getByRole("button", { name: "Save correction" }).click();
  await page.getByText("Check-in corrected · -10 XP.").waitFor();
  assert.deepEqual(healthCorrections.at(-1), { p_local_date: yesterdayDate, p_screen_minutes: null,
    p_sleep_minutes: null, p_steps: 7000, p_password: "mock-admin-password" });
  await checkIn.getByText("Screen time 1h · Sleep 8h · Steps 7,000").waitFor();
  await closeSheet();
  await page.getByRole("button", { name: /Yesterday logged/ }).waitFor();
  await page.getByRole("button", { name: "Steps: 0 / 9,000, 9,000 to go" }).waitFor();
  await page.locator(".goals-home").getByRole("button", { name: "Week", exact: true }).click();
  await page.locator(".goals-home").getByRole("button", { name: "Week", pressed: true }).waitFor();
  await page.getByRole("button", { name: /^Steps: .* to go/ }).waitFor();
  await page.locator(".goals-home").getByRole("button", { name: "Day", exact: true }).click();
  await page.getByRole("button", { name: "Steps: 0 / 9,000, 9,000 to go" }).click();
  await sheet.getByRole("button", { name: "+5,000", exact: true }).click();
  await page.getByText("👟 5,000 of 9,000 steps today.").waitFor();
  await page.waitForFunction(() => document.querySelector(".water-sheet:not(.busy)"));
  await sheet.getByLabel("Steps amount").fill("9500");
  await sheet.getByRole("button", { name: "Set total", exact: true }).click();
  await page.getByText("👟 Step goal reached: 9,500! +10 XP.").waitFor();
  assert.deepEqual(stepCalls.map(({ p_steps, p_mode }) => [p_steps, p_mode]), [[5000, "add"], [9500, "set"]]);
  await closeSheet();
  await page.getByRole("button", { name: "Steps: 9,500 / 9,000, ✓ goal hit" }).waitFor();

  // Pets: filter by tag, pick an egg, switch (timed quests confirm), resume, hatch, favorite, partner's collection.
  await page.getByRole("button", { name: /Pick your first egg/ }).click();
  await sheet.getByRole("button", { name: "Dolphin: 🔒 Locked" }).waitFor();
  await shot("compendium");
  await sheet.getByRole("button", { name: "⏱ Timed", exact: true }).click();
  await sheet.getByText("2 of 3 pets match").waitFor();
  assert.equal(await sheet.getByRole("button", { name: "Chick: Available" }).count(), 0, "the chick has no timed goals");
  await sheet.getByRole("button", { name: "💧 Water", exact: true }).click();
  await sheet.getByText("1 of 3 pets match").waitFor();
  await sheet.getByRole("button", { name: "Dolphin: 🔒 Locked" }).waitFor();
  await shot("compendium-filter");
  await sheet.getByRole("button", { name: "Clear", exact: true }).click();
  await sheet.getByRole("button", { name: "Dolphin: 🔒 Locked" }).click();
  await sheet.getByText("Lives in your water bottle.").waitFor();
  await sheet.getByText("Reach level 6").waitFor();
  await sheet.getByText("⏱ Timed", { exact: true }).first().waitFor();
  assert.equal(await sheet.getByRole("button", { name: "Choose the Dolphin egg" }).isDisabled(), true);
  await closeSheet();
  await sheet.getByRole("button", { name: "Cat: Available" }).click();
  await sheet.getByText("Keep a 7-day streak during the quest").waitFor();
  await sheet.getByRole("button", { name: "Choose the Cat egg" }).click();
  await page.getByText("🥚 Cat egg chosen. Its quest starts today!").waitFor();
  await page.locator('dialog[aria-label="Pet"]').waitFor({ state: "detached" });
  assert.deepEqual(petCalls, [["choose_egg", "cat"]]);
  await sheet.getByRole("button", { name: "Cat: 🥚 Incubating" }).waitFor();
  await sheet.getByRole("button", { name: "Chick: Available" }).click();
  await sheet.getByRole("button", { name: "Choose the Chick egg" }).click();
  await sheet.getByText("Your Cat keeps today's progress, and the Chick takes over tomorrow. The Cat's timed progress (keep a 7-day streak during the quest) will reset.", { exact: false }).waitFor();
  await shot("switch-egg");
  await sheet.getByRole("button", { name: "Cancel" }).click();
  assert.equal(petCalls.length, 1);
  await sheet.getByRole("button", { name: "Choose the Chick egg" }).click();
  await sheet.getByRole("button", { name: "Switch to Chick tomorrow" }).click();
  await page.getByText("🥚 Switching to the Chick tomorrow. Your Cat keeps today.").waitFor();
  assert.deepEqual(petCalls.at(-1), ["choose_egg", "chick"]);
  await page.locator('dialog[aria-label="Pet"]').waitFor({ state: "detached" });
  await sheet.getByRole("button", { name: "Chick: ⏭ Starts tomorrow" }).waitFor();
  await sheet.getByRole("button", { name: "Cat: 🥚 Incubating" }).click();
  await sheet.getByText("⏭ You're switching to the Chick tomorrow.").waitFor();
  await sheet.getByRole("button", { name: "Cancel switch, keep the Cat" }).click();
  await page.getByText("Switch cancelled. You're still raising the Cat.").waitFor();
  assert.deepEqual(petCalls.at(-1), ["choose_egg", "cat"]);
  assert.equal(petSwitches.length, 0);
  await page.locator('dialog[aria-label="Pet"]').waitFor({ state: "detached" });
  await closeSheet();
  const heroQuest = page.locator('#home-panel .hero [data-quest="cat"]');
  await heroQuest.getByText("Egg", { exact: true }).waitFor();
  assert.equal(await heroQuest.getByText(/→/).count(), 0, "the next stage is only in the To reach list below");
  assert.equal(await page.locator("#home-panel .hero .timed-chip").count(), 0, "the cat's timed goal is a later stage, so no Timed tag yet");
  assert.match(await heroQuest.locator("strong").first().textContent(), /^Cat/, "the card is titled with the pet's name");
  await page.locator("#home-panel .hero").getByRole("button", { name: /^Cat \(Egg\), feeling/ }).waitFor();
  assert.doesNotMatch(await page.locator("#home-panel .level-line").textContent(), /Cat/, "the pet's name isn't repeated in the level line");
  assert.equal(await heroQuest.locator(".pet-avatar").count(), 0, "the egg isn't pictured twice");
  assert.equal(await page.locator("#home-panel .hero .pet-peek").count(), 0, "no species icon under the mood face");
  assert.equal(await page.locator(".app-header .avatar").textContent(), "🥚", "no hatched pet yet, so the profile picture is an egg");
  assert.equal(await page.locator("#home-panel .hero .speech").count(), 0, "no status message on the pet card");
  Object.assign(petRows.find((row) => row.user_id === userId && row.species_id === "cat"),
    { stage: 1, favorite: true, hatched_at: new Date().toISOString() });
  await page.evaluate(() => window.dispatchEvent(new Event("lifelock:refresh")));
  await page.getByText("🐣 Your Cat hatched! 🐱").waitFor();
  await page.locator("#home-panel .hero").getByRole("button", { name: /^Cat \(Baby\), feeling/ }).waitFor();
  await heroQuest.getByText("Baby", { exact: true }).waitFor();
  await page.locator("#home-panel .hero").getByText("To reach Grown").waitFor();
  assert.equal(await page.locator(".app-header .avatar").textContent(), "🥚", "hatching doesn't change the picture until you pick a pet");
  await page.locator("#home-panel .hero .hero-goals").click();
  const petSheet = page.locator('dialog[aria-label="Pet"]');
  await petSheet.getByRole("heading", { name: "Cat" }).waitFor();
  const note = petSheet.getByRole("region", { name: "A note from Cat" });
  await note.waitFor();
  const moodFace = (await page.locator("#home-panel .hero .mood-face").textContent()).trim();
  assert.equal((await note.locator(".pet-note-face").textContent()).trim(), moodFace, "the note shows the same face as the Home pet");
  assert.doesNotMatch(await note.textContent(), /on my picture means|[“”]/, "no face explanation or quote marks; the legend covers faces");
  assert.ok((await note.locator(".pet-note-why").textContent()).length > 20, "the pet's statement includes a phrase");
  await note.getByText("What do my faces mean?").click();
  assert.equal(await note.locator(".mood-legend li").count(), 9);
  assert.equal(await note.locator(".mood-legend li.current").count(), 1, "today's mood is highlighted in the legend");
  await petSheet.getByRole("button", { name: "Close" }).click();
  await petSheet.waitFor({ state: "detached" });
  await page.locator("#home-panel .hero .mood-face").click();
  await note.waitFor();
  await petSheet.getByRole("button", { name: "Close" }).click();
  await petSheet.waitFor({ state: "detached" });
  await shot("home-pets");

  const rivalry = page.locator("#rivalry");
  await rivalry.getByText("⚔️ Rivalry").waitFor();
  await rivalry.getByLabel(/^XP earned: you .*, Partner 50$/).waitFor();
  await rivalry.getByLabel(/^Pets hatched \(not scored\): you 1, Partner 1$/).waitFor();
  await rivalry.getByLabel(/^Avg sleep: you (—|\d+h( \d+m)?|\d+m), Partner (—|\d+h( \d+m)?|\d+m)$/).waitFor();
  await rivalry.getByLabel(/^Screen time goal: you (≤ \S.*|not set), Partner (≤ \S.*|not set)$/).waitFor();
  await rivalry.getByLabel(/^Steps goal: you ([\d,]+|not set), Partner ([\d,]+|not set)$/).waitFor();
  await rivalry.getByRole("button", { name: "Month", exact: true }).click();
  await rivalry.getByLabel(/^This month: you \d+, Partner \d+$/).waitFor();
  assert.equal(await rivalry.locator(".rivalry-card").evaluate((node) => getComputedStyle(node).getPropertyValue("--partner").trim()),
    "#38b6ff", "the partner's side of the rivalry uses their accent");
  const together = page.locator("#home-panel .partner-card.together");
  await together.getByText(/^Level \d+ · 🔥 \d+ · ⭐ 240 total XP$/).waitFor();
  await together.getByRole("heading", { name: "Partner", exact: true }).waitFor();
  await page.locator("#home-panel").getByRole("heading", { name: "💞 Partner", exact: true }).waitFor();
  await page.locator("#home-panel").getByRole("heading", { name: "✅ Today", exact: true }).waitFor();
  await together.getByRole("img", { name: "Partner's pet: Cat (Egg)" }).waitFor();
  assert.equal(await together.locator(".partner-avatar").textContent(), "🥚", "the card shows the egg they're hatching, not their favorite");
  await together.locator(".partner-pet").getByText("🥚 Raising").waitFor();
  await together.locator('.partner-pet [data-quest="cat"]').getByText("Egg → Baby", { exact: true }).waitFor();
  assert.equal(await together.evaluate((node) => getComputedStyle(node).getPropertyValue("--accent").trim()),
    "#38b6ff", "the partner's card uses their accent color");
  await page.locator("#home-panel").getByRole("button", { name: /^\d+ XP today$/ }).waitFor();
  await rivalry.scrollIntoViewIfNeeded();
  await shot("rivalry");
  const challenge = page.locator("#home-panel .team-challenge");
  await challenge.getByText(/This week: both of you/).waitFor();
  assert.equal(await challenge.locator(".challenge-row").count(), 2, "the team challenge shows both of you");
  await challenge.scrollIntoViewIfNeeded();
  await shot("team-challenge");
  const activity = page.locator("#home-panel #activity");
  await activity.getByText("Streak day kept").first().waitFor();
  assert.match(await activity.textContent(), /\+13 XP/, "the activity log shows what each reward paid");
  assert.doesNotMatch(await activity.textContent(), /null/);
  await activity.scrollIntoViewIfNeeded();
  await shot("activity");
  await together.scrollIntoViewIfNeeded();
  await shot("together");
  const scrolledTo = await page.evaluate(() => window.scrollY);
  assert.ok(scrolledTo > 0, "the page is scrolled down to the partner card");
  await together.getByRole("button", { name: "Partner's pets ›" }).click();
  await sheet.getByRole("button", { name: "Chick: 🌟 Legendary" }).waitFor();
  assert.equal(await page.evaluate(() => [getComputedStyle(document.documentElement).overflow, getComputedStyle(document.body).position].join()),
    "hidden,static", "the page behind a sheet is locked without moving the body");
  await page.mouse.wheel(0, 600);
  assert.equal(await page.evaluate(() => window.scrollY), scrolledTo, "the page behind a sheet doesn't shift or scroll");
  await sheet.getByText("1 of 3 hatched · 1 legendary").waitFor();
  await sheet.getByRole("button", { name: "My pets", exact: true }).click();
  await sheet.getByRole("button", { name: "Cat: 🥚 Baby" }).click();
  await sheet.getByLabel("Name for your Cat").fill("Mochi");
  await sheet.getByRole("button", { name: "Name it" }).click();
  await page.getByText("🐱 Say hi to Mochi!").waitFor();
  assert.deepEqual(petCalls.at(-1), ["set_pet_name", "cat", "Mochi"]);
  await sheet.getByRole("heading", { name: "Mochi" }).waitFor();
  await sheet.locator(".species-sub").getByText("Cat", { exact: true }).waitFor();
  await sheet.getByText("⭐ Pet level 2 · 120 XP earned while raising it").waitFor();
  await shot("pet-name");
  await sheet.getByRole("button", { name: "📌 Pin to showcase" }).click();
  await page.getByText("📌 Mochi is in your showcase.").waitFor();
  assert.deepEqual(petCalls.at(-1), ["set_pet_pinned", "cat", true]);
  await sheet.getByRole("button", { name: "📌 Unpin from showcase" }).waitFor();
  await closeSheet();
  const pinned = sheet.getByRole("region", { name: "Pinned pets" }).locator('[data-pinned="cat"]');
  await pinned.getByText("Mochi", { exact: true }).waitFor();
  await pinned.getByText("Cat · Baby · Lv 2").waitFor();
  await shot("pet-showcase");
  await sheet.getByRole("button", { name: "Mochi (Cat): 🥚 Baby" }).waitFor();
  await closeSheet();
  assert.equal(await page.evaluate(() => [getComputedStyle(document.documentElement).overflow, window.scrollY].join()), `visible,${scrolledTo}`,
    "closing the last sheet unlocks the page where it was");

  const tasksPanel = page.locator("#tasks-panel");
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await tasksPanel.getByRole("button", { name: "+ New" }).click();
  await sheet.getByLabel("Title", { exact: true }).fill("Read together");
  await sheet.getByRole("button", { name: "Add task" }).click();
  await tasksPanel.getByText("Read together", { exact: true }).waitFor();
  const completionResponse = page.waitForResponse((response) =>
    response.url().endsWith("/rpc/set_completion") && response.status() === 200);
  await tasksPanel.getByLabel("Complete Read together").check();
  await completionResponse;
  await page.waitForFunction(() => document.querySelector('#tasks-panel [aria-label="Complete Read together"]')?.checked);
  assert.equal(completions[0].completed, true);
  await tasksPanel.getByRole("button", { name: "Partner", exact: true }).click();
  await tasksPanel.locator(".task-groups .task, .task-groups .empty-state").first().waitFor();
  await tasksPanel.getByRole("button", { name: "Everyone", exact: true }).click();
  await tasksPanel.getByText("Read together").first().waitFor();
  await tasksPanel.getByRole("button", { name: "Mine", exact: true }).click();
  await shot("tasks");
  await tasksPanel.getByRole("button", { name: "More actions for Read together", exact: true }).click();
  await shot("task-actions");
  await sheet.getByRole("button", { name: "Reminder", exact: true }).click();
  await sheet.getByText("The reminder scheduler isn't running yet", { exact: false }).waitFor();
  await sheet.getByLabel("Reminder time").fill("20:00");
  const reminderResponse = page.waitForResponse((response) =>
    response.url().includes("/push_source_settings") && response.request().method() === "POST");
  await sheet.getByRole("button", { name: "Save reminder" }).click();
  await reminderResponse;
  assert.equal(reminderSettings[0].lead_minutes, 240);
  await closeSheet();
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await page.locator("#home-panel").getByText("Read together", { exact: true }).waitFor();
  await shot("home");
  // 1 settled day + today, which is already safe.
  await page.getByText("🏁 Next streak milestone: 3 days (1 to go) · +15 XP, +10 coins").waitFor();
  assert.equal(await page.locator("#home-panel .streak-count strong").textContent(), "2", "a safe today counts right away");
  await page.locator("#home-panel .streak-banner").getByLabel("Tasks: met today").waitFor();
  assert.match(await page.locator("#home-panel .streak-banner").textContent(), /\+5 XP & coins each at 3\/5, 4\/5 and 5\/5 · paid after the next morning's check-in/, "each tier adds 5 and says when it's paid");
  await page.locator("#home-panel .streak-banner").getByLabel(/^Sleep: (met today|not met this morning)/).waitFor(); // this morning's check-in logged last night's sleep
  dayResults.push({ user_id: userId, local_date: today, outcome: "rewarded", streak: 3,
    snapshot: { tasks: [], milestone: { streak: 3, xp: 15, coins: 10 } } });
  await page.evaluate(() => window.dispatchEvent(new Event("lifelock:refresh")));
  await page.getByText("🏁 3-day streak milestone! +15 XP, +10 coins").waitFor();
  dayResults.pop();
  assert.equal(tasks[0].due_time, null);
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await tasksPanel.getByRole("button", { name: "More actions for Read together", exact: true }).click();
  await sheet.getByRole("button", { name: /Edit task/ }).click();
  await sheet.getByLabel("Time (optional)").fill("19:30");
  const editResponse = page.waitForResponse((response) => response.url().endsWith("/rpc/save_task"));
  await sheet.getByRole("button", { name: "Save changes" }).click();
  await editResponse;
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].due_time, "19:30");

  // Mark complete from the ⋯ sheet.
  await tasksPanel.getByRole("button", { name: "More actions for Read together", exact: true }).click();
  await sheet.getByRole("button", { name: /not done/ }).click();
  await page.waitForFunction(() => document.querySelector('#tasks-panel [aria-label="Complete Read together"]')?.checked === false);
  assert.equal(completions[0].completed, false);
  await tasksPanel.getByRole("button", { name: "More actions for Read together", exact: true }).click();
  await sheet.getByRole("button", { name: /Mark complete/ }).click();
  await sheet.getByText("“Read together” counts as done for you.", { exact: false }).waitFor();
  await sheet.getByRole("button", { name: /Partner did it/ }).click();
  await page.waitForFunction(() => document.querySelector('#tasks-panel [aria-label="Complete Read together"]')?.checked);
  assert.deepEqual(markCalls.at(-1).p_doers, [partnerId]);
  await tasksPanel.getByText(/done by Partner/).first().waitFor();

  // Mark a partner's task done for them, then uncheck it.
  const chore = { id: "40000000-0000-0000-0000-000000000009", title: "Take out trash", details: "", kind: "daily",
    target: 1, due_date: null, due_time: null, visibility: "shared", created_by: partnerId };
  const weekly = { id: "40000000-0000-0000-0000-000000000010", title: "Laundry", details: "", kind: "weekly",
    target: 1, due_date: null, due_time: null, visibility: "shared", created_by: userId };
  const gym = { id: "40000000-0000-0000-0000-000000000011", title: "Gym", details: "", kind: "x_per_week",
    target: 2, due_date: null, due_time: null, visibility: "shared", created_by: userId };
  tasks.push(chore, weekly, gym);
  assignments.push({ task_id: chore.id, user_id: partnerId }, { task_id: weekly.id, user_id: userId }, { task_id: gym.id, user_id: userId });
  await page.evaluate(() => window.dispatchEvent(new Event("lifelock:refresh")));
  await tasksPanel.getByRole("button", { name: "Partner", exact: true }).click();
  await tasksPanel.getByLabel("Complete Take out trash for Partner").click();
  await sheet.getByRole("button", { name: /I did it/ }).click();
  await tasksPanel.getByText(/done by you/).first().waitFor();
  assert.equal(markCalls.at(-1).p_user_id, partnerId);
  assert.deepEqual(markCalls.at(-1).p_doers, [userId]);
  await shot("partner-task-done");
  await tasksPanel.getByLabel("Uncheck Take out trash for Partner").click();
  await sheet.getByRole("button", { name: "Uncheck it" }).click();
  await page.waitForFunction(() => document.querySelector('#tasks-panel [aria-label="Complete Take out trash for Partner"]')?.checked === false);
  assert.equal(markCalls.at(-1).p_completed, false);
  await tasksPanel.getByRole("button", { name: "Mine", exact: true }).click();
  const plants = { id: "40000000-0000-0000-0000-000000000012", title: "Water plants", details: "", kind: "daily",
    target: 1, due_date: null, due_time: null, visibility: "shared", created_by: userId };
  tasks.push(plants);
  assignments.push({ task_id: plants.id, user_id: userId }, { task_id: plants.id, user_id: partnerId });
  await page.evaluate(() => window.dispatchEvent(new Event("lifelock:refresh")));
  await tasksPanel.getByRole("button", { name: "More actions for Water plants", exact: true }).click();
  await sheet.getByRole("button", { name: /Mark your part complete/ }).click();
  const markedBefore = markCalls.length;
  await sheet.getByRole("button", { name: "🙋 I did it for both of us" }).click();
  await page.getByText("“Water plants” done for both of you. +10 XP for you").waitFor();
  assert.deepEqual(markCalls.slice(markedBefore).map((call) => [call.p_user_id, call.p_doers]),
    [[userId, [userId]], [partnerId, [userId]]], "one person can check off a together task for both");
  await page.getByRole("button", { name: "Home", exact: true }).click();
  const homePanel = page.locator("#home-panel");
  await homePanel.getByRole("heading", { name: "This week" }).waitFor();
  await homePanel.getByText("0 of 2 finished").waitFor();
  await homePanel.getByText("Laundry", { exact: true }).waitFor();
  assert.equal(await homePanel.locator(".hero .hero-egg-title").count(), 0, "no separate egg heading in the top card");
  assert.equal(await homePanel.locator(".hero [data-quest]").count(), 1, "the pet's info sits inside the top card");
  assert.equal(await homePanel.locator(".hero .hero-goals .hero-goal").count() > 0, true, "upgrade goals are listed under the pet");
  assert.equal(await homePanel.locator('.hero [data-open="compendium"]').count(), 1, "the compendium opens from the top card");
  assert.equal(await homePanel.locator('.hero .hero-section-head [data-open="compendium"]').count(), 1, "the compendium link sits in the pet divider");
  assert.equal(await homePanel.locator(".me-level").count(), 1, "one merged card, no separate personal card");
  const [meBox, headBox, goalsBox] = await Promise.all([".hero > .me-level", ".hero > .hero-section-head", ".hero .hero-goals"].map((selector) => homePanel.locator(selector).boundingBox()));
  assert.ok(meBox.y < headBox.y && headBox.y < goalsBox.y, "profile on top, then the pet section, like the partner card");
  const meLevel = homePanel.locator(".hero > .me-level");
  assert.equal(await meLevel.locator(".partner-avatar").count(), 0, "no picture on your card; it is in the top right");
  assert.match(await meLevel.textContent(), /^You.*Level \d+ · 🏆 Longest streak \d+ · ⭐ [\d,]+ total XP/, "your name, level, longest streak and total XP sit above the coins");
  assert.match(await homePanel.locator(".hero").evaluate((node) => node.nextElementSibling.className), /^streak-banner/, "the streak follows the merged card");
  if (process.env.LIFELOCK_SCREENSHOT_DIR) {
    await homePanel.locator(".hero").screenshot({ path: `${process.env.LIFELOCK_SCREENSHOT_DIR}/home-merged-card.png` });
    await homePanel.locator(".partner-card").first().screenshot({ path: `${process.env.LIFELOCK_SCREENSHOT_DIR}/home-partner-card.png` });
  }
  assert.equal(await homePanel.locator("section.hero ~ section.group h3", { hasText: "🥚" }).count(), 0, "no separate egg card");
  await page.locator('[data-tab="calendar"]').click();
  const calPanel = page.locator("#calendar-panel");
  await calPanel.getByRole("button", { name: "Day", exact: true }).click();
  const calWeek = calPanel.locator('[data-group="week"]');
  await calWeek.getByText("Laundry").waitFor();
  const calOrder = await calPanel.locator("h3.group-title").evaluateAll((nodes) => nodes.map((node) => node.textContent));
  assert.deepEqual(calOrder.filter((text) => ["Tasks", "This week", "Schedule"].includes(text)), ["Tasks", "Schedule", "This week"]);
  assert.equal(await calWeek.evaluate((node) => node.nextElementSibling?.dataset.group), "calendar", "the hourly calendar comes right after This week");
  await calPanel.getByRole("button", { name: "Month", exact: true }).click();
  await page.getByRole("button", { name: "Home", exact: true }).click();
  // Several-times-a-week: +/− counter, including twice in one day.
  await homePanel.getByRole("button", { name: "Add one to Gym" }).click();
  await homePanel.getByRole("group", { name: "Gym: 1 of 2" }).waitFor();
  await homePanel.getByRole("button", { name: "Add one to Gym" }).click();
  await homePanel.getByRole("group", { name: "Gym: 2 of 2" }).waitFor();
  await homePanel.getByText("1 of 2 finished").waitFor();
  assert.equal(await homePanel.getByRole("button", { name: "Add one to Gym" }).isDisabled(), true);
  await shot("home-this-week");
  await homePanel.getByRole("button", { name: "Take one back from Gym" }).click();
  await homePanel.getByRole("group", { name: "Gym: 1 of 2" }).waitFor();
  assert.deepEqual(adjustCalls.map((call) => call.p_delta), [1, 1, -1]);
  assert.equal(adjustCalls[0].p_user_id, userId);
  tasks.splice(tasks.indexOf(chore), 3);
  assignments.splice(-3);
  completions.splice(0, completions.length, ...completions.filter((row) => row.task_id !== gym.id));
  partnerCompletions.splice(0);
  await page.evaluate(() => window.dispatchEvent(new Event("lifelock:refresh")));
  await homePanel.getByRole("heading", { name: "This week" }).waitFor({ state: "detached" });

  // Tasks tab: overdue first, one-time tasks day by day, a 7-day archive, all collapsible.
  const oneTime = (id, title, due_date) => ({ id: `50000000-0000-0000-0000-00000000000${id}`, title, details: "", kind: "once",
    target: 1, due_date, due_time: null, visibility: "shared", created_by: userId });
  const extra = [oneTime(1, "Renew passport", daysAgo(3)), oneTime(2, "Book dentist", daysAgo(-1)),
    oneTime(3, "Mail package", daysAgo(-1)), oneTime(4, "Return library books", daysAgo(2)),
    { ...oneTime(5, "Stretch", null), kind: "daily" }];
  tasks.push(...extra);
  assignments.push(...extra.map((task) => ({ task_id: task.id, user_id: userId })));
  completions.push({ task_id: extra[3].id, user_id: userId, local_date: daysAgo(1), completed: true, done_by: [userId] },
    { task_id: extra[4].id, user_id: userId, local_date: daysAgo(2), completed: true, done_by: [partnerId] },
    { task_id: extra[4].id, user_id: userId, local_date: daysAgo(9), completed: true, done_by: [userId] });
  await page.getByRole("button", { name: "Tasks", exact: true }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("lifelock:refresh")));
  const overdueSection = tasksPanel.locator('[data-section="overdue"]');
  await overdueSection.getByText("Renew passport").waitFor();
  const order = await tasksPanel.locator(".task-groups > details").evaluateAll((nodes) => nodes.map((node) => node.dataset.section));
  assert.deepEqual([order[0], order[1], order.at(-1)], ["goals", "overdue", "archived"]);
  const tomorrowGroup = tasksPanel.locator(`[data-section="once:${daysAgo(-1)}"]`);
  await tomorrowGroup.getByText(/^Tomorrow · /).waitFor();
  assert.equal(await tomorrowGroup.locator(".task").count(), 2);
  const archive = tasksPanel.locator('[data-section="archived"]');
  await archive.getByText(/^\d+ done in the last 7 days$/).waitFor();
  assert.equal(await archive.evaluate((node) => node.open), false);
  await archive.locator("summary").first().click();
  await archive.getByText("Return library books").waitFor();
  const stretchDay = archive.locator(`[data-section="archived:${daysAgo(2)}"]`);
  await stretchDay.getByText("Stretch", { exact: true }).waitFor();
  await stretchDay.getByText("Daily · done by Partner").waitFor();
  assert.equal(await archive.locator('[data-archived="daily"]', { hasText: "Stretch" }).count(), 1, "only the last 7 days are archived");
  await shot("tasks-sections");
  await overdueSection.locator("summary").click();
  await overdueSection.getByText("Renew passport").waitFor({ state: "hidden" });
  await page.evaluate(() => window.dispatchEvent(new Event("lifelock:refresh")));
  await page.waitForTimeout(300);
  assert.equal(await tasksPanel.locator('[data-section="overdue"]').evaluate((node) => node.open), false, "collapsed state survives a refresh");
  await tasksPanel.locator('[data-section="overdue"] summary').click();
  // Moving a one-time task later needs the admin password; the time alone doesn't.
  await tasksPanel.getByRole("button", { name: "More actions for Renew passport", exact: true }).click();
  await sheet.getByRole("button", { name: /Edit task/ }).click();
  const postponeBox = sheet.getByLabel("Admin password to move the due date later");
  assert.equal(await postponeBox.isVisible(), false);
  await sheet.getByLabel("Due date", { exact: true }).fill(daysAgo(-3));
  await postponeBox.waitFor();
  await postponeBox.fill("wrong");
  await sheet.getByRole("button", { name: "Save changes" }).click();
  await page.getByText("Incorrect admin password", { exact: false }).first().waitFor();
  assert.equal(extra[0].due_date, daysAgo(3));
  await postponeBox.fill("test password");
  const postponeSave = page.waitForResponse((response) => response.url().endsWith("/rpc/save_task"));
  await sheet.getByRole("button", { name: "Save changes" }).click();
  await postponeSave;
  assert.deepEqual(postponeCalls.map((call) => call.p_password), ["wrong", "test password"]);
  assert.equal(tasks.find((task) => task.id === extra[0].id).due_date, daysAgo(-3));
  await page.evaluate(() => window.dispatchEvent(new Event("lifelock:refresh")));
  await tasksPanel.locator('[data-section="overdue"]').waitFor({ state: "detached" });
  tasks.splice(tasks.indexOf(extra[0]), extra.length);
  assignments.splice(-extra.length);
  completions.splice(0, completions.length, ...completions.filter((row) => !extra.some((task) => task.id === row.task_id)));
  await page.evaluate(() => window.dispatchEvent(new Event("lifelock:refresh")));
  await tasksPanel.locator('[data-section="overdue"]').waitFor({ state: "detached" });
  // Kudos: cheer a partner's task finished today, then receive kudos back.
  const partnerTask = { id: "40000000-0000-0000-0000-000000000001", title: "Deep clean kitchen", details: "", kind: "once",
    target: 1, due_date: today, due_time: null, visibility: "shared", created_by: partnerId };
  tasks.push(partnerTask);
  assignments.push({ task_id: partnerTask.id, user_id: partnerId });
  partnerCompletions.push({ task_id: partnerTask.id, user_id: partnerId, local_date: today, completed: true },
    { task_id: partnerTask.id, user_id: partnerId, local_date: daysAgo(2), completed: true });
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await page.evaluate(() => window.dispatchEvent(new Event("lifelock:refresh")));
  const kudosSection = page.locator("#home-panel .kudos");
  await kudosSection.getByText("Deep clean kitchen", { exact: true }).waitFor();
  assert.equal(await kudosSection.getByRole("button", { name: /Give kudos/ }).count(), 1, "only today and yesterday");
  await kudosSection.getByRole("button", { name: "Give kudos for Deep clean kitchen" }).click();
  await sheet.getByRole("radio", { name: /Just a cheer.*No XP, just love/ }).waitFor();
  await sheet.getByRole("radio", { name: /Meaningful.*\+3 XP/ }).waitFor();
  await sheet.getByRole("radio", { name: /Above and beyond/ }).click();
  await sheet.getByLabel("Note (optional)").fill("Sparkling! Thank you 💛");
  await shot("kudos");
  await sheet.getByRole("button", { name: "Send kudos" }).click();
  await page.getByText("🏆 Kudos sent! Partner gets +25 XP.").waitFor();
  assert.deepEqual(kudosCalls, [{ p_task_id: partnerTask.id, p_to_user: partnerId, p_local_date: today,
    p_size: "big", p_note: "Sparkling! Thank you 💛" }]);
  await kudosSection.waitFor({ state: "hidden" });
  kudosRows.push({ id: 2, from_user: partnerId, to_user: userId, task_id: taskId, local_date: today, size: "medium",
    xp: 15, note: "Proud of you", created_at: new Date().toISOString() });
  await page.evaluate(() => window.dispatchEvent(new Event("lifelock:refresh")));
  await page.getByText("💌 Partner sent kudos for “Read together”! +15 XP · “Proud of you”").waitFor();
  await kudosSection.getByText("Proud of you").waitFor();
  tasks.splice(tasks.indexOf(partnerTask), 1);
  assignments.splice(assignments.findIndex((row) => row.task_id === partnerTask.id), 1);
  partnerCompletions.length = 0;
  kudosRows.length = 0;

  // Task requests: accept a task your partner gave you; see the ones they declined.
  const offeredTask = { id: "40000000-0000-0000-0000-000000000002", title: "Fix the bike", details: "", kind: "daily",
    target: 1, due_date: null, due_time: null, visibility: "shared", created_by: partnerId };
  tasks.push(offeredTask);
  assignments.push({ task_id: offeredTask.id, user_id: partnerId });
  offers.push({ task_id: offeredTask.id, user_id: userId, offered_by: partnerId, status: "pending", created_at: new Date().toISOString(),
    task: { ...offeredTask, deleted_at: null } },
  { task_id: "40000000-0000-0000-0000-000000000003", user_id: partnerId, offered_by: userId, status: "declined",
    created_at: new Date().toISOString(), task: { id: "40000000-0000-0000-0000-000000000003", title: "Clean the garage", kind: "once",
      target: 1, due_date: today, created_by: userId, deleted_at: new Date().toISOString() } });
  await page.evaluate(() => window.dispatchEvent(new Event("lifelock:refresh")));
  const offersSection = page.locator("#home-panel .offers");
  await offersSection.getByText("📨 Task requests").waitFor();
  await offersSection.getByText("from Partner, every day · with Partner", { exact: false }).waitFor();

  await offersSection.getByText("Partner declined “Clean the garage”").waitFor();
  await shot("task-requests");
  await offersSection.getByRole("button", { name: "Accept Fix the bike" }).click();
  await page.getByText("✅ “Fix the bike” is on your list.").waitFor();
  await offersSection.getByRole("button", { name: "Dismiss: Partner declined Clean the garage" }).click();
  await offersSection.waitFor({ state: "hidden" });
  assert.deepEqual(offerCalls, [{ name: "respond_task_offer", p_task_id: offeredTask.id, p_accept: true },
    { name: "dismiss_task_offer", p_task_id: "40000000-0000-0000-0000-000000000003", p_user: partnerId }]);
  tasks.splice(tasks.indexOf(offeredTask), 1);
  for (let index = assignments.length - 1; index >= 0; index -= 1) {
    if (assignments[index].task_id === offeredTask.id) assignments.splice(index, 1);
  }
  await page.evaluate(() => window.dispatchEvent(new Event("lifelock:refresh")));
  await page.getByRole("button", { name: "Tasks", exact: true }).click();

  const shopPanel = page.locator("#shop-panel");
  await page.getByRole("button", { name: "Shop", exact: true }).click();
  await shopPanel.getByText("Create rewards you both can buy with coins, or tap an idea below to add it.").waitFor();
  await shopPanel.getByRole("button", { name: "+ Add reward" }).click();
  await shot("reward-form");
  await sheet.getByRole("button", { name: "🍿 Pick the movie · 75" }).waitFor();
  await closeSheet();
  const shopOrder = await shopPanel.locator("section .group-title").allTextContents();
  assert.ok(shopOrder.indexOf("Power-ups") < shopOrder.findIndex((text) => text.startsWith("Rewards")), `power-ups come before rewards: ${shopOrder}`);
  assert.equal(await shopPanel.locator(".reward-ideas").evaluate((node) => node.open), false, "reward ideas start collapsed");
  await shopPanel.getByText("💡 Reward ideas", { exact: false }).click();
  await shopPanel.getByRole("button", { name: "Add Pick dinner to the shop for 120 coins" }).click();
  await shopPanel.getByText("Pick dinner", { exact: true }).waitFor();
  assert.equal(await shopPanel.getByRole("button", { name: "Add Pick dinner to the shop for 120 coins" }).count(), 0);
  assert.deepEqual(rewards.map(({ title, emoji, price }) => ({ title, emoji, price })),
    [{ title: "Pick dinner", emoji: "🍕", price: 120 }]);
  await shopPanel.getByRole("button", { name: "Buy Pick dinner" }).click();
  await sheet.getByRole("button", { name: "Spend 120 coins" }).click();
  await shopPanel.getByText("Rewards to enjoy").waitFor();
  assert.equal(profile.coins, 480);
  await shopPanel.getByRole("button", { name: "Buy streak freeze" }).getByText("Buy · 100").waitFor();
  await shopPanel.getByRole("button", { name: "Buy Pick dinner" }).waitFor();
  await shot("shop");
  await shopPanel.getByRole("button", { name: "Done ✓" }).click();
  await sheet.getByRole("button", { name: "Mark done" }).click();
  await shopPanel.getByText("Past rewards (1)").waitFor();
  assert.ok(purchases[0].fulfilled_at);

  const statsPanel = page.locator('dialog[aria-label="Stats"]');
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await page.locator('[data-open="stats"]').click();
  await statsPanel.getByText("+36 XP", { exact: true }).waitFor();
  await statsPanel.getByRole("button", { name: /XP over time/ }).click();
  await statsPanel.locator('[data-card="xp"] svg.chart').waitFor();
  await statsPanel.getByText("100% avg").waitFor();
  await statsPanel.locator('[data-card="steps"]').getByText("Steps", { exact: true }).waitFor();
  assert.equal(await statsPanel.getByText("total XP", { exact: true }).count(), 0, "the totals row is gone from stats");
  await statsPanel.getByRole("button", { name: /Streak history/ }).click();
  await statsPanel.locator('[data-card="streak"] .streak-compare').getByText("longest streak").first().waitFor();
  assert.equal(await statsPanel.locator('[data-card="streak"] svg.chart').count(), 0);
  await statsPanel.getByRole("button", { name: /Task completion/ }).click();
  const completionCard = statsPanel.locator('[data-card="completion"]');
  assert.equal(await completionCard.locator(".legend-item").count(), 2, "one line per person");
  assert.deepEqual(await completionCard.locator(".completion-table thead th").allTextContents(), ["", "Daily tasks", "Weekly tasks"]);
  assert.equal(await completionCard.locator(".completion-table tbody tr").count(), 2, "a row for each person");
  const youLine = completionCard.getByRole("button", { name: "You", exact: true });
  await youLine.click();
  assert.equal(await youLine.getAttribute("aria-pressed"), "false");
  await youLine.click();
  assert.equal(await youLine.getAttribute("aria-pressed"), "true");
  const percentView = completionCard.getByRole("button", { name: "% done", exact: true });
  await percentView.click();
  assert.equal(await percentView.getAttribute("aria-pressed"), "true");
  await completionCard.locator("svg.chart").getByText("100%", { exact: true }).first().waitFor();
  await statsPanel.getByRole("button", { name: /^Water/ }).click();
  const waterCard = statsPanel.locator('[data-card="water"]');
  assert.equal(await waterCard.getByRole("button", { name: "Total", exact: true }).getAttribute("aria-pressed"), "true");
  await waterCard.getByRole("button", { name: "% of goal", exact: true }).click();
  await waterCard.locator("svg.chart").getByText("100% = goal").waitFor();
  await shot("stats");
  await statsPanel.getByRole("button", { name: "Customize" }).click();
  await sheet.getByLabel("😴 Sleep").uncheck();
  await sheet.getByRole("button", { name: "Move Steps up" }).click();
  await sheet.getByRole("button", { name: "Move Steps up" }).click();
  await closeSheet();
  assert.equal(await statsPanel.locator('[data-card="sleep"]').count(), 0);
  assert.deepEqual(await statsPanel.locator("[data-card]").evaluateAll((cards) => cards.map((card) => card.dataset.card)),
    ["streak", "xp", "completion", "steps", "goals", "water", "screen", "coins"]);
  await statsPanel.getByRole("button", { name: "Close" }).click();
  await statsPanel.waitFor({ state: "hidden" });

  const calendarPanel = page.locator("#calendar-panel");
  await page.getByRole("button", { name: "Calendar", exact: true }).click();
  await calendarPanel.getByText("Show birthdays and events from Google Calendar.").waitFor();
  await page.waitForFunction(() => window.google?.accounts?.oauth2);
  await calendarPanel.getByRole("button", { name: "Set up calendars ›" }).click();
  await sheet.getByText("No calendars yet. Choose which Google calendars to show in Lifelock.").waitFor();
  await page.evaluate(() => { window.__denyCalendar = true; });
  await sheet.getByRole("button", { name: "Choose calendars" }).click();
  await sheet.getByText("Calendar authorization failed: access_denied").waitFor();
  await closeSheet();
  await page.evaluate(() => { window.__denyCalendar = false; });
  await sheet.getByRole("button", { name: "Choose calendars" }).click();
  await sheet.getByRole("heading", { name: "Choose calendars" }).waitFor();
  await sheet.getByLabel(/Friends/).check();
  await sheet.getByLabel(/Holidays/).check();
  await shot("calendar-chooser");
  await sheet.getByRole("button", { name: "Save & sync" }).click();
  await page.getByText("Synced 2 calendars.").waitFor();
  assert.deepEqual(calendarSources.map((source) => [source.calendar_id, source.color]),
    [["friends@example.test", "#35c98f"], ["holidays@example.test", "#ff9f43"]]);
  assert.ok(calendarEvents.some((event) => event.calendar_id === "friends@example.test" && event.start_date === tomorrow));
  await sheet.getByText("2 calendars synced · 2 events").waitFor();
  await shot("settings-calendars");
  await closeSheet();

  await calendarPanel.getByText("2 calendars · updated just now").waitFor();
  await calendarPanel.locator(".ev-pill", { hasText: "Friend's birthday" }).first().waitFor();
  await shot("calendar-month");
  await calendarPanel.getByRole("button", { name: "Tasks", exact: true }).click();
  assert.equal(await calendarPanel.locator(".ev-pill:not(.task-pill)").count(), 0);
  await calendarPanel.getByRole("button", { name: "All", exact: true }).click();
  await calendarPanel.getByRole("button", { name: "Week", exact: true }).click();
  await calendarPanel.locator(".tg-event", { hasText: "Holiday party" }).waitFor();
  await shot("calendar-week");
  await calendarPanel.getByRole("button", { name: "Day", exact: true }).click();
  await calendarPanel.getByText("Schedule", { exact: true }).waitFor();
  await calendarPanel.locator(".tg-event", { hasText: "Holiday party" }).waitFor();
  await calendarPanel.locator(".tg-task", { hasText: "Read together" }).waitFor();
  await shot("calendar-day");
  await calendarPanel.getByRole("button", { name: "List", exact: true }).click();
  const birthdayRow = calendarPanel.locator(".event-row", { hasText: "Friend's birthday" });
  await birthdayRow.waitFor();
  await shot("calendar-list");
  await birthdayRow.click();
  await sheet.getByText("Friends · tomorrow", { exact: false }).waitFor();
  await sheet.getByRole("button", { name: "Reminder", exact: true }).click();
  await sheet.getByLabel("Minutes before reminder").fill("60");
  const eventReminderResponse = page.waitForResponse((response) =>
    response.url().includes("/push_source_settings") && response.request().method() === "POST");
  await sheet.getByRole("button", { name: "Save reminder" }).click();
  await eventReminderResponse;
  assert.equal(reminderSettings.at(-1).source_key, "calendar:mock");
  assert.equal(reminderSettings.at(-1).lead_minutes, 60);
  assert.equal(await sheet.getByText("The reminder scheduler isn't running yet", { exact: false }).count(), 0);
  await closeSheet();

  await calendarPanel.getByRole("button", { name: "Add to calendar" }).click();
  await sheet.getByRole("button", { name: /Event in Google Calendar/ }).click();
  await sheet.getByText("Saved to Google Calendar and shown here for both of you.").waitFor();
  assert.deepEqual(await sheet.locator("select option").allTextContents(), ["Friends"]);
  await sheet.getByLabel("Title", { exact: true }).fill("Sam's birthday");
  await sheet.getByLabel("Date", { exact: true }).fill(tomorrow);
  assert.equal(await sheet.getByLabel("Repeats every year (birthdays, anniversaries)").isChecked(), true);
  await shot("calendar-new-event");
  await sheet.getByRole("button", { name: "Add to Google Calendar" }).click();
  await calendarPanel.locator(".event-row", { hasText: "Sam's birthday" }).waitFor();
  assert.equal(createdGoogleEvents.length, 1);
  assert.equal(createdGoogleEvents[0].summary, "Sam's birthday");
  assert.deepEqual(createdGoogleEvents[0].start, { date: tomorrow });
  assert.deepEqual(createdGoogleEvents[0].recurrence, ["RRULE:FREQ=YEARLY"]);
  assert.ok(calendarEvents.some((saved) => saved.title === "Sam's birthday"));

  await page.getByRole("button", { name: "Home", exact: true }).click();
  const comingUp = page.locator(".countdowns");
  await comingUp.locator(".countdown-row", { hasText: "Friend's birthday" }).click();
  await comingUp.getByRole("button", { name: "🎉 Not a birthday" }).click();
  await comingUp.locator(".countdown-row", { hasText: "Friend's birthday" }).waitFor({ state: "detached" });
  await comingUp.locator(".countdown-row", { hasText: "Sam's birthday" }).waitFor();
  await comingUp.getByRole("button", { name: "Hidden (1)" }).click();
  await comingUp.getByRole("button", { name: "Show again" }).click();
  await comingUp.locator(".countdown-row", { hasText: "Friend's birthday" }).waitFor();
  await page.getByRole("button", { name: "Calendar", exact: true }).click();

  googleEvents = [];
  await calendarPanel.getByRole("button", { name: "⟳ Update" }).click();
  await page.getByText("Updated 2 calendars.").waitFor();
  await calendarPanel.locator(".event-row", { hasText: "Friend's birthday" }).waitFor({ state: "detached" });
  await calendarPanel.getByRole("button", { name: "Month", exact: true }).click();
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await sheet.getByText("Your deadlines use UTC.").waitFor();
  await sheet.getByText("Change time zone").click();
  assert.equal(await sheet.getByLabel("Time zone", { exact: true }).evaluate((node) => [node.tagName, node.value].join(" ")), "SELECT UTC");
  assert.ok(await sheet.getByLabel("Time zone", { exact: true }).locator('option[value="America/Los_Angeles"]').count(), "time zones are picked from a list");
  assert.equal(await sheet.locator('#goal-settings [data-metric="water"] #water-settings').count(), 1, "the water recommendation lives in the Goals water row");
  await sheet.getByText("Reorder sections").click();
  await sheet.getByRole("button", { name: "Move 🐾 You & your pet down" }).click();
  assert.match(await page.locator("#home-panel > :first-child").getAttribute("class"), /^streak-banner/, "Home follows the chosen order");
  assert.deepEqual(JSON.parse(await page.evaluate((id) => localStorage.getItem(`lifelock:home-order:${id}`), userId)).slice(0, 2), ["streak", "pet"]);
  await sheet.getByRole("button", { name: "Reset to default" }).click();
  assert.match(await page.locator("#home-panel > :first-child").getAttribute("class"), /^hero/);
  assert.equal(await sheet.getByRole("button", { name: "Use Egg as your profile picture" }).getAttribute("aria-pressed"), "true");
  await sheet.getByRole("button", { name: "Use Mochi as your profile picture" }).click();
  await page.waitForFunction(() => document.querySelector(".app-header .avatar .pfp-face")?.textContent === "🐱");
  assert.deepEqual(pictureCalls, ["cat"]);
  assert.equal(await sheet.getByRole("button", { name: "Use Mochi as your profile picture" }).getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator(".app-header .avatar .pfp-badge").count(), 0, "a baby pet has no badge");
  const shootAvatar = async (name) => {
    if (!process.env.LIFELOCK_SCREENSHOT_DIR) return;
    const hide = await page.addStyleTag({ content: "dialog[open], dialog::backdrop { visibility: hidden !important; background: none !important; }" });
    await page.locator(".app-header").screenshot({ path: `${process.env.LIFELOCK_SCREENSHOT_DIR}/${name}.png` });
    await hide.evaluate((node) => node.remove());
  };
  await shootAvatar("pfp-baby");
  petRows.find((row) => row.user_id === userId && row.species_id === "cat").stage = 2;
  await page.evaluate(() => window.dispatchEvent(new Event("lifelock:refresh")));
  await page.waitForFunction(() => document.querySelector(".app-header .avatar .pfp-badge")?.textContent === "⭐");
  await shootAvatar("pfp-grown");
  petRows.find((row) => row.user_id === userId && row.species_id === "cat").stage = 3;
  await page.evaluate(() => window.dispatchEvent(new Event("lifelock:refresh")));
  await page.waitForFunction(() => document.querySelector(".app-header .avatar .pfp-badge")?.textContent === "👑");
  await shootAvatar("pfp-legendary");
  // The drawn emoji (not just its font box) lands on the circle's center, whatever the emoji font.
  const inkOffset = async (selector) => {
    const hide = await page.addStyleTag({ content: `dialog[open], dialog::backdrop { visibility: hidden !important; }
      ${selector} { background: #000 !important; box-shadow: none !important; } ${selector} .pfp-badge { visibility: hidden !important; }` });
    const png = (await page.locator(selector).screenshot()).toString("base64");
    await hide.evaluate((node) => node.remove());
    return page.evaluate(async (src) => {
      const image = new Image();
      image.src = `data:image/png;base64,${src}`;
      await image.decode();
      const canvas = Object.assign(document.createElement("canvas"), { width: image.width, height: image.height });
      const context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      const { data } = context.getImageData(0, 0, image.width, image.height);
      let top = image.height; let bottom = -1; let left = image.width; let right = -1;
      for (let y = 0; y < image.height; y += 1) {
        for (let x = 0; x < image.width; x += 1) {
          const i = (y * image.width + x) * 4;
          if (data[i] + data[i + 1] + data[i + 2] > 60) {
            top = Math.min(top, y); bottom = Math.max(bottom, y); left = Math.min(left, x); right = Math.max(right, x);
          }
        }
      }
      return { x: (left + right) / 2 - (image.width - 1) / 2, y: (top + bottom) / 2 - (image.height - 1) / 2, size: image.height };
    }, png);
  };
  for (const [label, picture, emoji] of [["cat", null, "🐱"], ["egg", "Egg", "🥚"], ["cat", "Mochi", "🐱"]]) {
    if (picture) {
      await sheet.getByRole("button", { name: `Use ${picture} as your profile picture` }).click();
      await page.waitForFunction((face) => document.querySelector(".app-header .avatar .pfp-face")?.textContent === face, emoji);
    }
    const offset = await inkOffset(".app-header .avatar");
    assert.ok(Math.abs(offset.x) <= 1.5 && Math.abs(offset.y) <= 1.5, `the ${label} is centered in its circle (${JSON.stringify(offset)})`);
  }
  petRows.find((row) => row.user_id === userId && row.species_id === "cat").stage = 1;
  await page.evaluate(() => window.dispatchEvent(new Event("lifelock:refresh")));
  await page.locator(".app-header .avatar .pfp-badge").waitFor({ state: "detached" });
  const accentSaved = page.waitForResponse((response) => response.url().endsWith("/rpc/set_accent"));
  await sheet.getByRole("button", { name: "Rose accent" }).click();
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--accent").trim()), "#ff6b9a");
  assert.equal(await page.evaluate(() => localStorage.getItem("lifelock:accent")), "#ff6b9a");
  await accentSaved;
  assert.deepEqual(accentCalls, ["#728aff", "#ff6b9a"], "the default is shared on first load, then each pick is saved so the partner sees it");
  await sheet.getByText("Notification types & times").click();
  await sheet.getByLabel("Enable reminders for my account").check();
  await sheet.getByLabel("Reminder time for tasks without a time").fill("22:00");
  await sheet.getByRole("button", { name: "+ Add a time", exact: true }).click();
  await sheet.getByLabel("Reminder time 2 for tasks without a time").fill("08:00");
  await sheet.getByLabel("Tasks with a time: 1 hr before").check();
  await sheet.getByLabel("Tasks with a time: 5 min before").check();
  await sheet.getByLabel("Birthdays: 2 weeks before").check();
  await sheet.getByRole("switch", { name: "Calendar events reminders" }).uncheck();
  assert.equal(await sheet.getByLabel("Calendar events: 15 min before").isDisabled(), true);
  assert.equal(await sheet.getByLabel("Water time 1").isDisabled(), true, "water nudges start switched off");
  await sheet.getByRole("switch", { name: "Drink water reminders" }).check();
  await sheet.getByLabel("Remove this water time").first().click();
  await sheet.getByLabel("Water time 3").fill("18:30");
  await sheet.getByRole("switch", { name: "Kudos & cheers notifications" }).uncheck();
  await sheet.getByText(/(Found \d+ birthdays?|No birthdays found) in your synced calendars/).waitFor();
  await shot("settings-notifications");
  const preferenceResponse = page.waitForResponse((response) =>
    response.url().includes("/push_preferences") && response.request().method() === "POST");
  await sheet.getByRole("button", { name: "Save reminder settings" }).click();
  await preferenceResponse;
  assert.equal(notificationPreferences.enabled, true);
  assert.deepEqual(notificationPreferences.task_leads, [960, 120]);
  assert.equal(notificationPreferences.task_lead_minutes, 120);
  assert.deepEqual(notificationPreferences.timed_task_leads, [60, 30, 5]);
  assert.equal(notificationPreferences.timed_task_lead_minutes, 5);
  assert.deepEqual(notificationPreferences.birthday_leads, [20160, 10080, 0]);
  assert.deepEqual([notificationPreferences.task_enabled, notificationPreferences.timed_task_enabled,
    notificationPreferences.calendar_enabled, notificationPreferences.birthday_enabled], [true, true, false, true]);
  assert.deepEqual([notificationPreferences.water_enabled, notificationPreferences.steps_enabled], [true, false]);
  assert.deepEqual(notificationPreferences.water_times, ["13:00", "16:00", "18:30"]);
  assert.deepEqual([notificationPreferences.offer_enabled, notificationPreferences.kudos_enabled, notificationPreferences.recap_enabled],
    [true, false, true], "instant notification types have their own switches");
  await sheet.locator("#admin-settings").getByText("Version 26 (app expects 26)").waitFor();
  const errorLog = sheet.locator("#admin-settings details", { hasText: "Error log" });
  await errorLog.locator("summary").click();
  await page.evaluate(() => setTimeout(() => { throw new Error("smoke test crash"); }));
  await errorLog.getByText("smoke test crash").waitFor();
  errors.splice(errors.indexOf("smoke test crash"), 1);
  await errorLog.getByRole("button", { name: "Clear" }).click();
  await errorLog.getByText("No errors on this device. 🎉").waitFor();
  await sheet.locator("#admin-settings").getByText(/1 hr ago · 4 total/).waitFor();
  assert.equal(await page.locator(".schema-banner").isHidden(), true, "no update banner when the database is current");
  await sheet.getByLabel("Weight (lb)").fill("150");
  await sheet.getByLabel("Feet").fill("5");
  await sheet.getByLabel("Inches").fill("6");
  await sheet.getByText(/Recommended: .* a day/).waitFor();
  await shot("settings-water");
  await sheet.getByRole("button", { name: "Save water goal" }).click();
  await page.getByText("💧 Water goal saved.", { exact: false }).waitFor();
  assert.equal(waterCalls[0].p_units, "imperial");
  assert.ok(Math.abs(waterCalls[0].p_weight_kg - 68) < 0.1);
  assert.ok(Math.abs(waterCalls[0].p_height_cm - 167.6) < 0.1);
  assert.equal(await sheet.locator("#water-settings > [role=status]").isHidden(), true, "the goal row already says the daily goal");
  await closeSheet();

  await page.locator('[data-tab="tasks"]').click();
  await tasksPanel.getByRole("button", { name: /Log water for Water: 0 of 10 cups/ }).click();
  await sheet.getByRole("button", { name: "+1¼", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".water-sheet:not(.busy)"));
  await sheet.getByRole("button", { name: "+½", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".water-sheet:not(.busy)"));
  await sheet.getByLabel("Custom amount in cups").fill("4");
  await sheet.getByRole("button", { name: "Add", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".water-sheet:not(.busy)"));
  assert.equal(waterLogs.find((row) => row.local_date === today).cups, 5.75);
  assert.equal(await sheet.getByText("null", { exact: true }).count(), 0);
  await shot("water-sheet");
  await sheet.getByLabel("Custom amount in cups").fill("10");
  await sheet.getByRole("button", { name: "Set total", exact: true }).click();
  await page.getByText("💧 Goal reached: 10 cups! +10 XP.").waitFor();
  assert.deepEqual(waterCalls.slice(1).map(({ p_cups, p_mode }) => [p_cups, p_mode]),
    [[1.25, "add"], [0.5, "add"], [4, "add"], [10, "set"]]);
  await closeSheet();
  await tasksPanel.getByRole("button", { name: /Log water for Water: 10 of 10 cups/ }).waitFor();

  // Live steps goal, then confirming yesterday's tracked water in the check-in.
  waterLogs.find((row) => row.local_date === yesterdayDate).confirmed = false;
  await page.evaluate(() => window.dispatchEvent(new Event("lifelock:refresh")));
  await tasksPanel.getByRole("button", { name: "Log steps for Steps: 9,500 of 9,000 steps" }).click();
  await sheet.getByText("🎉 Goal reached! It counts toward today's streak.").waitFor();
  await closeSheet();
  await page.locator('[data-tab="home"]').click();
  await page.getByRole("button", { name: /Finish yesterday's check-in/ }).click();
  assert.equal(await checkIn.getByLabel("Water cups").inputValue(), "11");
  await checkIn.getByLabel("Water cups").fill("10");
  await checkIn.getByRole("button", { name: "Submit check-in" }).click();
  await checkIn.getByRole("heading", { name: "✅ Yesterday's check-in is done" }).waitFor();
  assert.deepEqual(healthSubmissions.at(-1), { p_local_date: yesterdayDate, p_screen_minutes: 60,
    p_sleep_minutes: 480, p_steps: 7000, p_water_cups: 10 });
  await checkIn.getByText("💧 Water: 10 cups").waitFor();
  await closeSheet();
  await page.locator('[data-tab="tasks"]').click();

  await tasksPanel.getByRole("button", { name: "More actions for Read together", exact: true }).click();
  await sheet.getByRole("button", { name: "Delete task" }).click();
  await sheet.getByLabel("Admin password", { exact: true }).fill("incorrect");
  await sheet.getByRole("button", { name: "Confirm delete" }).click();
  await page.getByText("Incorrect admin password or admin password is not configured.").waitFor();
  await sheet.getByLabel("Admin password", { exact: true }).fill("mock-admin-password");
  await sheet.getByRole("button", { name: "Confirm delete" }).click();
  await tasksPanel.getByText("Read together", { exact: true }).first().waitFor({ state: "detached" });
  await page.locator(".toast").getByRole("button", { name: "Undo" }).click();
  await tasksPanel.getByText("Read together", { exact: true }).first().waitFor();
  assert.equal(restoreCalls.length, 1, "Undo restores the deleted task");
  assert.deepEqual(errors, []);
  console.log("Browser smoke test passed with mocked backend.");
} catch (error) {
  if (errors.length) console.error("Page errors:", errors);
  if (page) console.error("Page text:", (await page.locator("body").innerText().catch(() => "")).slice(0, 1500));
  throw error;
} finally {
  await browser.close();
}
