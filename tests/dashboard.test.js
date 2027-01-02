import assert from "node:assert/strict";
import test from "node:test";
import { creatureMood, levelForXp, levelProgress, MOODS, petPhrase, petPhrases } from "../src/creature.js";
import {
  completionDetail, completionSeries, cumulative, dateRange, earnHint, liveDayTasks, logDateFor, longestStreak,
  percentOfGoal, perfectDaysToEarn, resolveLayout, streakSeries, sumByDate, weeklyDetail,
} from "../src/stats.js";
import { todayAgenda } from "../src/task-model.js";
import { countHits, dayCriteria, keepsStreak, liveStreak, tierReward, todayCriteria } from "../src/streak-tiers.js";
import { HOME_SECTIONS, normalizeOrder } from "../src/home-order.js";

test("levels match the database formula and report progress to the next level", () => {
  assert.equal(levelForXp(0), 1);
  assert.equal(levelForXp(99), 1);
  assert.equal(levelForXp(100), 2);
  assert.equal(levelForXp(250), 3);
  assert.deepEqual(levelProgress(150), { level: 2, current: 50, needed: 150, toNext: 100, fraction: 50 / 150 });
});

test("creature mood follows the streak tier, the pending check-in and today's progress", () => {
  const day = (outcome, hits) => ({ outcome, snapshot: { hits } });
  const mood = (overrides) => creatureMood({ last: day("rewarded", 4), pending: null,
    today: { met: 1 }, hour: 10, ...overrides }).key;
  assert.equal(mood({ last: day("rewarded", 5) }), "ecstatic");
  assert.equal(mood({}), "happy");
  assert.equal(mood({ last: day("rewarded", 3) }), "content");
  assert.equal(mood({ last: day("missed", 2) }), "sad");
  assert.equal(mood({ last: day("frozen", 1) }), "relieved");
  assert.equal(mood({ last: null }), "curious");
  assert.doesNotMatch(creatureMood({ last: null, pending: null, today: { met: 0 }, hour: 10 }).message, /streak|so far/,
    "the streak banner shows today's count, so the pet doesn't repeat it");
  assert.equal(mood({ pending: { hits: 2, checkedIn: false } }), "sleepy");
  assert.equal(mood({ pending: { hits: 2, checkedIn: true } }), "happy");
  assert.equal(mood({ today: { met: 0 }, hour: 21 }), "worried");
  assert.equal(mood({ today: { met: 2 }, hour: 16 }), "watching");
  assert.equal(mood({ today: { met: 2 }, hour: 9 }), "happy");
  const sad = creatureMood({ last: day("missed", 2), pending: null, today: { met: 1 }, hour: 10 });
  assert.equal(sad.face, "🥺");
  assert.match(sad.why, /only got 2\/5 goals last time/, "the note explains why the pet feels that way");
  assert.equal(new Set(MOODS.map((item) => item.face)).size, MOODS.length, "each face means one mood");
});

test("tier rewards pay a third per goal past two, including milestone bonuses", () => {
  assert.deepEqual([2, 3, 4, 5].map(tierReward), [0, 5, 10, 15]);
  const all = { water: true, steps: true, sleep: true, screen: true, tasks: true };
  assert.equal(keepsStreak({ ...all, steps: false, sleep: false }), true);
  assert.equal(keepsStreak({ ...all, tasks: false }), false, "tasks must be one of the goals");
  assert.equal(keepsStreak({ ...all, water: false, steps: false, sleep: false }), false);
});

test("today's criteria: water/steps/tasks count now, sleep and screen come from this morning's check-in", () => {
  const data = {
    tasks: [], assignments: [], completions: [], voids: [],
    goals: { targets: [{ user_id: "a", metric: "steps", daily_target: 5000 }, { user_id: "a", metric: "water", daily_target: 8 }],
      logs: [{ user_id: "a", local_date: "2025-03-03", steps: 6000 }] },
    water: { logs: [{ user_id: "a", local_date: "2025-03-03", cups: 3, goal_cups: 8 }] },
  };
  const result = todayCriteria(data, "a", "2025-03-03");
  assert.deepEqual(result.status, { water: "open", steps: "met", screen: "later", sleep: "later", tasks: "met" });
  assert.equal(result.met, 2);
  assert.equal(countHits(dayCriteria(data, "a", "2025-03-03", false)), 1);
  data.goals.targets.push({ user_id: "a", metric: "sleep", daily_target: 420 }, { user_id: "a", metric: "screen", daily_target: 120 });
  data.goals.logs.push({ user_id: "a", local_date: "2025-03-02", sleep_minutes: 450, screen_minutes: 200 });
  const checkedIn = todayCriteria(data, "a", "2025-03-03");
  assert.equal(checkedIn.status.sleep, "met", "last night's sleep (logged this morning) counts for today");
  assert.equal(checkedIn.status.screen, "missed");
  assert.equal(checkedIn.met, 3);
  assert.equal(checkedIn.safe, true);
  data.state = { local_date: "2025-03-03" };
  assert.equal(liveStreak(data, "a", 0), 1, "a safe today counts before it settles");
  data.goals.logs[0].steps = 100;
  assert.equal(liveStreak(data, "a", 4), 4, "not safe yet: only settled days");
});

test("stat series bucket rows by day for one member", () => {
  const dates = dateRange("2025-03-03", 3);
  assert.deepEqual(dates, ["2025-03-01", "2025-03-02", "2025-03-03"]);
  const ledger = [
    { user_id: "a", local_date: "2025-03-01", xp_delta: 10 },
    { user_id: "a", local_date: "2025-03-01", xp_delta: 5 },
    { user_id: "b", local_date: "2025-03-02", xp_delta: 99 },
    { user_id: "a", local_date: "2025-02-28", xp_delta: 99 },
    { user_id: "a", local_date: "2025-03-03", xp_delta: -4 },
  ];
  const xp = sumByDate(ledger, "a", dates, (row) => row.xp_delta);
  assert.deepEqual(xp, [15, 0, -4]);
  assert.deepEqual(cumulative(xp), [15, 15, 11]);
  const results = [
    { user_id: "a", local_date: "2025-03-01", streak: 4, snapshot: { tasks: [
      { kind: "daily", completed: true, voided: false }, { kind: "daily", completed: false, voided: false },
      { kind: "daily", completed: false, voided: true }, { kind: "weekly", completed: false, voided: false },
      { kind: "once", due_date: "2025-03-01", completed: true, voided: false },
      { kind: "once", due_date: "2025-03-09", completed: false, voided: false }] } },
    { user_id: "a", local_date: "2025-03-02", streak: 0, snapshot: { tasks: [{ kind: "weekly", completed: true }] } },
  ];
  assert.deepEqual(completionSeries(results, "a", dates), [67, null, null]);
  assert.deepEqual(streakSeries(results, "a", dates), [4, 0, null]);
});

test("stats include today: live task completion, longest streak, and sleep/screen shifted to the check-in day", () => {
  const today = "2025-03-03";
  const data = {
    tasks: [{ id: "t1", kind: "daily" }, { id: "t2", kind: "daily" }, { id: "t3", kind: "once", due_date: today },
      { id: "t4", kind: "weekly" }, { id: "t5", kind: "daily" }],
    assignments: ["t1", "t2", "t3", "t4"].map((task_id) => ({ task_id, user_id: "a" })).concat({ task_id: "t5", user_id: "b" }),
    completions: [{ task_id: "t1", user_id: "a", local_date: today, completed: true },
      { task_id: "t2", user_id: "a", local_date: "2025-03-02", completed: true }],
    voids: [{ task_id: "t3", user_id: "a", local_date: today }],
  };
  const live = liveDayTasks(data, "a", today);
  assert.equal(live.length, 2, "weekly, voided and other people's tasks are skipped");
  const results = [{ user_id: "a", local_date: "2025-03-02", streak: 6,
    snapshot: { tasks: [{ kind: "daily", completed: true }, { kind: "daily", completed: true }, { kind: "daily", completed: false }] } }];
  assert.deepEqual(completionDetail(results, "a", ["2025-03-01", "2025-03-02", today], today, live),
    { percent: [null, 67, 50], done: [null, 2, 1], total: [null, 3, 2] });
  assert.equal(longestStreak([...results, { user_id: "b", local_date: today, streak: 40 }], "a", 2), 6);
  assert.equal(longestStreak([], "a", 3), 3);
  assert.equal(logDateFor("sleep", today), "2025-03-02");
  assert.equal(logDateFor("screen", today), "2025-03-02");
  assert.equal(logDateFor("water", today), today);
  assert.equal(percentOfGoal(6, 8), 75);
  assert.equal(percentOfGoal(null, 8), null);
  assert.equal(percentOfGoal(6, null), null);
});

test("weekly tasks are tallied once per week from Sunday's snapshot, plus this week so far", () => {
  const today = "2025-03-05";
  const dates = dateRange(today, 10);
  const results = [{ user_id: "a", local_date: "2025-03-02", snapshot: { tasks: [
    { kind: "weekly", target: null, week_count: 1, voided: false },
    { kind: "x_per_week", target: 3, week_count: 2, voided: false },
    { kind: "x_per_week", target: 3, week_count: 0, voided: true },
    { kind: "daily", completed: true }] } },
  { user_id: "a", local_date: "2025-03-01", snapshot: { tasks: [{ kind: "weekly", week_count: 0 }] } }];
  const data = {
    tasks: [{ id: "w1", kind: "x_per_week", target: 2 }, { id: "w2", kind: "weekly" }, { id: "d1", kind: "daily" }],
    assignments: ["w1", "w2", "d1"].map((task_id) => ({ task_id, user_id: "a" })),
    completions: [{ task_id: "w1", user_id: "a", local_date: "2025-03-03", completed: true },
      { task_id: "w1", user_id: "a", local_date: "2025-03-05", completed: true },
      { task_id: "w2", user_id: "a", local_date: "2025-03-02", completed: true }],
    voids: [],
  };
  assert.deepEqual(weeklyDetail(results, data, "a", dates, today), { met: 2, total: 4 },
    "last week 1 of 2 (voided skipped); this week w1 is met and w2's completion was last week");
});

test("saved stats layout keeps order, drops unknown cards, and adds new ones", () => {
  assert.deepEqual(resolveLayout([{ id: "b", visible: false }, { id: "gone" }, { id: "a" }, { id: "b" }], ["a", "b", "c"]),
    [{ id: "b", visible: false }, { id: "a", visible: true }, { id: "c", visible: true }]);
  assert.deepEqual(resolveLayout("corrupt", ["a"]), [{ id: "a", visible: true }]);
});

test("today's agenda lists my tasks that matter today", () => {
  const tasks = [
    { id: "d", kind: "daily", target: 1 },
    { id: "late", kind: "once", due_date: "2025-03-01", target: 1 },
    { id: "future", kind: "once", due_date: "2025-03-09", target: 1 },
    { id: "w", kind: "x_per_week", target: 1 },
    { id: "theirs", kind: "daily", target: 1 },
  ];
  const assignments = ["d", "late", "future", "w"].map((task_id) => ({ task_id, user_id: "me" }))
    .concat({ task_id: "theirs", user_id: "partner" });
  const completions = [{ task_id: "w", user_id: "me", local_date: "2025-03-04", completed: true }];
  const agenda = todayAgenda(tasks, assignments, "me", "2025-03-05", completions, []);
  assert.deepEqual(agenda.map((item) => [item.task.id, item.required, item.done]),
    [["d", true, false], ["late", true, false], ["w", false, true]]);
});

test("reward prices cost fewer perfect days as the streak grows", () => {
  assert.equal(perfectDaysToEarn(100, 0), 5, "15 a day plus the 3- and 5-day milestones");
  assert.equal(perfectDaysToEarn(300, 0), 17);
  assert.equal(perfectDaysToEarn(300, 42), 15, "the 50-day milestone adds 75");
  assert.equal(perfectDaysToEarn(2500, 42), 152);
  assert.equal(earnHint(300, 0), "≈ 2 weeks of perfect days from your current streak.");
  assert.equal(earnHint(100, 14), "≈ 7 perfect days from your current streak.");
  assert.equal(earnHint(0, 0), "");
});

test("a saved Home order keeps its choices and slots in sections it doesn't know yet", () => {
  const all = HOME_SECTIONS.map((section) => section.id);
  assert.deepEqual(normalizeOrder(null), all);
  const saved = normalizeOrder(["rivalry", "pet", "bogus", "pet"]);
  assert.equal(saved.length, all.length, "every section appears once");
  assert.deepEqual(saved.slice(0, 3), ["rivalry", "pet", "streak"], "missing sections follow the one before them by default");
  assert.equal(saved.at(-1), all.at(-1), "a section that belongs at the bottom stays at the bottom");
});

test("the pet's phrase mixes staples, the time of day and its species", () => {
  const species = { name: "Otter", blurb: "Holds hands so you don't drift." };
  const morning = petPhrases({ species, tags: ["water"], hour: 8 });
  const night = petPhrases({ species, tags: ["water"], hour: 23 });
  assert.ok(morning.length >= 10);
  assert.ok(morning.some((line) => /morning/i.test(line)) && !night.some((line) => /morning/i.test(line)));
  assert.ok(morning.includes("Fun fact about me: holds hands so you don't drift."));
  assert.ok(morning.some((line) => /water lover/.test(line)), "lines for what the species' quest trains");
  assert.equal(petPhrase({ species, hour: 8 }, () => 0), petPhrases({ species, hour: 8 })[0]);
  assert.equal(petPhrase({ species, hour: 8 }, () => 0.9999), petPhrases({ species, hour: 8 }).at(-1));
  const cat = petPhrases({ species: { id: "cat", name: "Cat", blurb: "Naps a lot." }, hour: 8 });
  assert.ok(cat.includes("Meow!") && cat.includes("I'm so glad you didn't furrrget about me."), "each species has its own lines");
});

test("every species has its own sound and several lines", async () => {
  const { SPECIES_PHRASES } = await import("../src/pet-phrases.js");
  const fs = await import("node:fs");
  const ids = [...fs.readFileSync(new URL("../supabase/pets/species.sql", import.meta.url), "utf8").matchAll(/^\s*\('([a-z_]+)',\s*'/gm)].map((m) => m[1]);
  assert.ok(ids.length > 40);
  for (const id of ids) assert.ok((SPECIES_PHRASES[id] || []).length >= 5, `${id} has at least 5 lines`);
});