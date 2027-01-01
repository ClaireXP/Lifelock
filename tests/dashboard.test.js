import assert from "node:assert/strict";
import test from "node:test";
import { creatureForm, creatureMood, levelForXp, levelProgress } from "../src/creature.js";
import {
  completionSeries, cumulative, dateRange, earnHint, perfectDaysToEarn, resolveLayout, streakSeries, sumByDate,
} from "../src/stats.js";
import { todayAgenda } from "../src/task-model.js";

test("levels match the database formula and report progress to the next level", () => {
  assert.equal(levelForXp(0), 1);
  assert.equal(levelForXp(99), 1);
  assert.equal(levelForXp(100), 2);
  assert.equal(levelForXp(250), 3);
  assert.deepEqual(levelProgress(150), { level: 2, current: 50, needed: 150, toNext: 100, fraction: 50 / 150 });
  assert.equal(creatureForm(5).name, "Fox kit");
  assert.equal(creatureForm(40).name, "Elder dragon");
});

test("creature mood reflects today's progress, streak, and time of day", () => {
  const mood = (overrides) => creatureMood({ done: 0, total: 3, streak: 2, lastOutcome: "rewarded", hour: 14, ...overrides }).key;
  assert.equal(mood({ total: 0 }), "chill");
  assert.equal(mood({ done: 3 }), "happy");
  assert.equal(mood({ done: 3, streak: 6 }), "ecstatic");
  assert.equal(mood({ lastOutcome: "missed" }), "sad");
  assert.equal(mood({ done: 1, hour: 21 }), "worried");
  assert.equal(mood({ done: 1 }), "hopeful");
  assert.equal(mood({ hour: 8 }), "sleepy");
  assert.equal(mood({}), "curious");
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
  assert.equal(perfectDaysToEarn(100, 0), 7);
  assert.equal(perfectDaysToEarn(300, 0), 14);
  assert.equal(perfectDaysToEarn(300, 42), 7);
  assert.equal(perfectDaysToEarn(2500, 42), 33);
  assert.equal(earnHint(300, 0), "≈ 2 weeks of perfect days from your current streak.");
  assert.equal(earnHint(100, 14), "≈ 4 perfect days from your current streak.");
  assert.equal(earnHint(0, 0), "");
});
