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
    goals: { logs: [{ user_id: A, local_date: "2024-03-12", steps: 9000, step_goal: 8000, sleep_minutes: 400, sleep_goal: 480 }] },
    pets: { owned: [{ user_id: A, species_id: "chick", hatched_at: "2024-03-12T10:00:00Z" }] },
  };
  const week = rivalryScores(data, A, "week", "2024-03-13");
  assert.equal(week.xp, 30);
  assert.equal(week.tasks, 1);
  assert.equal(week.water, 8.5);
  assert.equal(week.steps, 9000);
  assert.equal(week.pets, 1);
  assert.equal(week.goals, 2);
  assert.equal(rivalryScores(data, A, "month", "2024-03-13").xp, 129);
  assert.equal(rivalryScores(data, B, "week", "2024-03-13").xp, 40);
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

test("pets hatched are shown in rivalry but never score a point", () => {
  const base = { xp: 10, goals: 1, tasks: 1, water: 1, steps: 1 };
  assert.deepEqual(rivalryPoints({ ...base, pets: 5 }, { ...base, pets: 0 }), [0, 0]);
  assert.deepEqual(rivalryPoints({ ...base, xp: 20, pets: 0 }, { ...base, pets: 3 }), [1, 0]);
});