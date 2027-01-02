import assert from "node:assert/strict";
import test from "node:test";
import { SPECIES } from "../scripts/pets-catalog.mjs";
import { describeCriterion, speciesTags, tierFraction, timedAhead } from "../src/pets-ui.js";
import { rivalryPoints, rivalryScores } from "../src/rivalry-ui.js";

test("every catalog criterion has a readable label", () => {
  const species = SPECIES.map((item) => ({ id: item.id, name: item.name }));
  for (const item of SPECIES) {
    for (const criterion of [...item.unlock, ...item.tiers.flat()]) {
      const label = describeCriterion(criterion, species);
      assert.doesNotMatch(label, /undefined|_/, `${item.id}: ${label}`);
    }
  }
  assert.equal(describeCriterion({ type: "perfect_month", n: 1, days: 15 }),
    "A month with all 4 monthly goals and 15+ all-goal days in it");
  assert.equal(describeCriterion({ type: "species", id: "lizard", n: 3 }, species), "Raise the Lizard to Legendary");
});

test("tier progress caps each criterion at 100%", () => {
  assert.equal(tierFraction({ criteria: [{ type: "cups", n: 50, value: 80 }, { type: "all_goal_days", n: 4, value: 1 }] }), 0.625);
});

test("rivalry scores only count the current period for each member", () => {
  const A = "a";
  const B = "b";
  const data = {
    ledger: [{ user_id: A, local_date: "2024-03-13", xp_delta: 30 }, { user_id: A, local_date: "2024-03-10", xp_delta: 99 },
      { user_id: B, local_date: "2024-03-12", xp_delta: 40 }],
    completions: [{ user_id: A, local_date: "2024-03-11", completed: true }, { user_id: A, local_date: "2024-03-12", completed: false }],
    water: { logs: [{ user_id: A, local_date: "2024-03-12", cups: 8.5, goal_cups: 8 }] },
    goals: { logs: [{ user_id: A, local_date: "2024-03-12", steps: 9000, step_goal: 8000, sleep_minutes: 400, sleep_goal: 480 },
      { user_id: A, local_date: "2024-03-11", sleep_minutes: 500, sleep_goal: 480, screen_minutes: 90, screen_goal: 120 }] },
    pets: { owned: [{ user_id: A, species_id: "chick", hatched_at: "2024-03-12T10:00:00Z" }] },
  };
  const week = rivalryScores(data, A, "week", "2024-03-13");
  assert.equal(week.xp, 30);
  assert.equal(week.tasks, 1);
  assert.equal(week.water, 33, "0% on unlogged Monday, 100% (capped) on Tuesday, 0% so far today");
  assert.equal(week.steps, 9000);
  assert.equal(week.pets, 1);
  assert.equal(week.goals, 4);
  assert.deepEqual([week.sleep, week.screen], [450, 90], "sleep and screen are average minutes per logged day");
  assert.deepEqual(rivalryPoints({ screen: 90, sleep: null }, { screen: 120, sleep: 420 }), [1, 1], "less screen time wins; no sleep logged can't win");
  assert.equal(rivalryScores(data, A, "month", "2024-03-13").xp, 129);
  assert.equal(rivalryScores(data, B, "week", "2024-03-13").xp, 40);
});

test("rivalry counts last night's sleep and screen time on the first day of a month", () => {
  const data = {
    ledger: [], completions: [], water: { logs: [] }, pets: { owned: [] },
    goals: { logs: [
      { user_id: "a", local_date: "2024-03-31", steps: 9000, step_goal: 8000, sleep_minutes: 500, sleep_goal: 480, screen_minutes: 90, screen_goal: 120 },
      { user_id: "a", local_date: "2024-04-30", sleep_minutes: 300, sleep_goal: 480 },
    ] },
  };
  const april = rivalryScores(data, "a", "month", "2024-04-01");
  assert.deepEqual([april.sleep, april.screen, april.goals, april.steps], [500, 90, 2, 0],
    "March 31's sleep and screen count for April 1; its steps stay in March");
});

test("pets are tagged by their quest and timed quests are flagged", () => {
  const byId = (id) => SPECIES.find((item) => item.id === id);
  const tags = (id) => speciesTags(byId(id)).map((tag) => tag.id);
  assert.deepEqual(tags("chick"), ["water"]);
  assert.deepEqual(tags("dolphin"), ["timed", "water", "all_goals"]);
  assert.deepEqual(tags("turtle"), ["timed", "streak"]);
  assert.ok(SPECIES.every((item) => speciesTags(item).length > 0), "every pet has a tag to filter by");
  assert.deepEqual(timedAhead(byId("dolphin"), 0).map((c) => c.type), ["all_goal_weeks", "all_goal_weeks"]);
  assert.deepEqual(timedAhead(byId("cat"), 0).map((c) => c.type), ["best_streak"]);
  assert.deepEqual(timedAhead(byId("chick"), 0), []);
});

test("rivalry water is the average % of each person's own goal, including today so far", () => {
  const data = {
    ledger: [], completions: [], goals: { logs: [] }, pets: { owned: [] },
    water: { settings: [{ user_id: "small", goal_cups: 6 }], logs: [
      { user_id: "big", local_date: "2024-03-11", cups: 10, goal_cups: 12 },
      { user_id: "big", local_date: "2024-03-12", cups: 9, goal_cups: 12 },
      { user_id: "small", local_date: "2024-03-11", cups: 6 },
      { user_id: "small", local_date: "2024-03-12", cups: 5.5 },
    ] },
  };
  const big = rivalryScores(data, "big", "week", "2024-03-12");
  const small = rivalryScores(data, "small", "week", "2024-03-12");
  assert.deepEqual([big.water, small.water], [79, 96], "10/12 and 9/12 average 79%; 6/6 and 5.5/6 average 96%");
  data.water.logs.find((row) => row.user_id === "big" && row.local_date === "2024-03-12").cups = 12;
  assert.equal(rivalryScores(data, "big", "week", "2024-03-12").water, 92, "hitting today's goal makes today 100%");
  assert.deepEqual(rivalryPoints(small, big), [1, 0]);
});

test("pets hatched are shown in rivalry but never score a point", () => {
  const base = { xp: 10, goals: 1, tasks: 1, water: 1, steps: 1 };
  assert.deepEqual(rivalryPoints({ ...base, pets: 5 }, { ...base, pets: 0 }), [0, 0]);
  assert.deepEqual(rivalryPoints({ ...base, xp: 20, pets: 0 }, { ...base, pets: 3 }), [1, 0]);
});