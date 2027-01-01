import test from "node:test";
import assert from "node:assert/strict";
import { addDays, durationMinutes, monthStart } from "../src/health.js";
import { describeBonuses, periodProgress, weekStart } from "../src/goals.js";

test("date helpers cross month and year boundaries", () => {
  assert.equal(addDays("2027-01-01", -1), "2026-12-31");
  assert.equal(monthStart("2027-12-15", 1), "2028-01-01");
});

test("weeks start on Monday", () => {
  assert.equal(weekStart("2024-01-07"), "2024-01-01");
  assert.equal(weekStart("2024-01-08"), "2024-01-08");
  assert.equal(weekStart("2024-03-01"), "2024-02-26");
});

const steps = (date, value, goal = 8000) => ({ local_date: date, steps: value, step_goal: goal });

test("weekly targets are the daily goal for each day since the goal started", () => {
  const goal = { daily_target: 8000, started_on: "2024-01-03" };
  const rows = [steps("2024-01-03", 9000), steps("2024-01-04", 9000)];
  const week = periodProgress({ metric: "steps", goal, rows, period: "week", anchor: "2024-01-04" });
  assert.deepEqual([week.total, week.target, week.days, week.met], [18000, 40000, 5, false]);
  const rest = [5, 6, 7].map((day) => steps(`2024-01-0${day}`, 8000));
  assert.equal(periodProgress({ metric: "steps", goal, rows: [...rows, ...rest], period: "week", anchor: "2024-01-07" }).met, true);
});

test("logged days keep the goal they were logged with", () => {
  const goal = { daily_target: 10000, started_on: "2024-01-01" };
  const month = periodProgress({ metric: "steps", goal, rows: [steps("2024-02-01", 1000, 5000)], period: "month", anchor: "2024-02-10" });
  assert.equal(month.target, 5000 + 28 * 10000);
});

test("screen time limits need every day logged and stay under the total", () => {
  const goal = { daily_target: 120, started_on: "2024-01-01" };
  const rows = Array.from({ length: 6 }, (_, i) => ({ local_date: `2024-01-0${i + 1}`, screen_minutes: 100, screen_goal: 120 }));
  let week = periodProgress({ metric: "screen", goal, rows, period: "week", anchor: "2024-01-06" });
  assert.deepEqual([week.met, week.over], [false, false]);
  week = periodProgress({ metric: "screen", goal, rows: [...rows, { local_date: "2024-01-07", screen_minutes: 300, screen_goal: 120 }], period: "week", anchor: "2024-01-07" });
  assert.deepEqual([week.total, week.target, week.met, week.over], [900, 840, false, true]);
  week = periodProgress({ metric: "screen", goal, rows: [...rows, { local_date: "2024-01-07", screen_minutes: 0, screen_goal: 120 }], period: "week", anchor: "2024-01-07" });
  assert.equal(week.met, true);
});

test("missing goals have no progress", () => {
  assert.equal(periodProgress({ metric: "sleep", goal: null, rows: [], period: "day", anchor: "2024-01-01" }), null);
});

test("bonus messages skip daily XP", () => {
  assert.equal(describeBonuses([
    { metric: "water", period: "day", change: "earned", xp: 10, coins: 0 },
    { metric: "steps", period: "week", change: "earned", xp: 50, coins: 25 },
  ]), "🏆 weekly steps goal complete! +50 XP, +25 coins");
});

test("durations accept blank, partial, and bounded values", () => {
  assert.equal(durationMinutes("", ""), null);
  assert.equal(durationMinutes("2", ""), 120);
  assert.equal(durationMinutes("", "45"), 45);
  assert.equal(durationMinutes("24", "0"), 1440);
  assert.throws(() => durationMinutes("24", "1"), /24 hours/);
  assert.throws(() => durationMinutes("1.5", ""), /whole hours/);
  assert.throws(() => durationMinutes("1", "60"), /whole hours/);
});
