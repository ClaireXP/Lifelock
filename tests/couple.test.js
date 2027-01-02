import test from "node:test";
import assert from "node:assert/strict";
import { CHALLENGES, challengeDays, challengeFor, challengeWeeks, recapWeek, upcomingCountdowns } from "../src/couple-ui.js";
import { EXPECTED_SCHEMA, schemaProblems } from "../src/admin.js";

test("team challenges rotate weekly like the database does", () => {
  assert.equal(challengeFor("2026-01-05").id, "water5");
  assert.equal(challengeFor("2026-01-12").id, "steps4");
  assert.equal(challengeFor("2026-02-23").id, "water5", "seven weeks later it starts over");
  assert.equal(challengeFor("2025-12-29").id, "perfect2", "weeks before the start wrap around");
  assert.equal(new Set(CHALLENGES.map((item) => item.id)).size, 7);
});

test("only finished days that meet the challenge count", () => {
  const day = (local_date, outcome, hits, criteria = {}) => ({ user_id: "a", local_date, outcome, snapshot: { hits, criteria } });
  const rows = [
    day("2026-01-05", "rewarded", 5, { water: true }),
    day("2026-01-06", "missed", 2, { water: true }),
    day("2026-01-07", "pending", 5, { water: true }),
    day("2026-01-12", "rewarded", 5, { water: true }),
    { ...day("2026-01-08", "rewarded", 4, { water: true }), user_id: "b" },
  ];
  assert.equal(challengeDays(rows, "a", "2026-01-05", "water"), 2);
  assert.equal(challengeDays(rows, "a", "2026-01-05", "streak"), 1);
  assert.equal(challengeDays(rows, "a", "2026-01-05", "perfect"), 1);
});

test("a challenge is claimable once everyone has enough days, until you claim it", () => {
  const met = (user_id, local_date) => ({ user_id, local_date, outcome: "rewarded", snapshot: { hits: 5, criteria: { steps: true } } });
  const days = ["2026-01-12", "2026-01-13", "2026-01-14", "2026-01-15"];
  const data = {
    state: { local_date: "2026-01-20" },
    profiles: [{ id: "a" }, { id: "b" }],
    dayResults: [...days.map((d) => met("a", d)), ...days.slice(0, 3).map((d) => met("b", d))],
    challengeClaims: [],
  };
  const lastWeek = () => challengeWeeks(data, "a").find((week) => week.week === "2026-01-12");
  assert.equal(lastWeek().done, false);
  data.dayResults.push(met("b", "2026-01-16"));
  assert.deepEqual([lastWeek().done, lastWeek().claimed], [true, false]);
  data.challengeClaims.push({ week_start: "2026-01-12", user_id: "a" });
  assert.equal(lastWeek().claimed, true);
});

test("countdowns list upcoming birthdays and anniversaries once each", () => {
  const events = [
    { title: "Alex's birthday", start_date: "2026-03-10" },
    { title: "Alex's birthday", start_date: "2026-03-10", calendar_id: "other" },
    { title: "Our anniversary", start_date: "2026-03-02" },
    { title: "Dentist", start_date: "2026-03-03" },
    { title: "Sam bday", start_date: "2026-02-27" },
    { title: "Far birthday", start_date: "2026-06-01" },
  ];
  assert.deepEqual(upcomingCountdowns(events, "2026-03-01").map((item) => [item.icon, item.title]),
    [["💍", "Our anniversary"], ["🎂", "Alex's birthday"]]);
});

test("the recap covers this week on Sunday and last week on Monday and Tuesday", () => {
  assert.deepEqual(recapWeek("2026-01-11"), { start: "2026-01-05", end: "2026-01-11", label: "This week" });
  assert.deepEqual(recapWeek("2026-01-13"), { start: "2026-01-05", end: "2026-01-11", label: "Last week" });
  assert.equal(recapWeek("2026-01-14"), null);
});

test("the app flags a database that is behind it", () => {
  assert.equal(schemaProblems(null).length, 1);
  assert.deepEqual(schemaProblems({ schema_version: EXPECTED_SCHEMA, push_installed: false }), []);
  assert.match(schemaProblems({ schema_version: EXPECTED_SCHEMA, push_installed: true, push_schema_version: null })[0], /push\/schema\.sql/);
});
