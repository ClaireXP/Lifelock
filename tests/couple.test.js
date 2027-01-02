import test from "node:test";
import assert from "node:assert/strict";
import { CHALLENGES, challengeDays, challengeFor, challengeWeeks, markRecapSeen, pastSummaries, pendingRecaps, recapFor, recapMonth, recapWeek, upcomingCountdowns, weekPeriod } from "../src/couple-ui.js";
import { EXPECTED_SCHEMA, schemaProblems } from "../src/admin.js";

const pick = ({ start, end, label }) => ({ start, end, label });

test("team challenges rotated until 2027, then are picked at random each week without repeats", () => {
  assert.equal(challengeFor("2026-01-05").id, "water5");
  assert.equal(challengeFor("2026-01-12").id, "steps4");
  assert.equal(challengeFor("2026-02-23").id, "water5", "seven weeks later it starts over");
  assert.equal(challengeFor("2025-12-29").id, "perfect2", "weeks before the start wrap around");
  assert.equal(challengeFor("2026-12-28").id, "sleep5", "the week before the switch keeps its challenge");
  const weeks = Array.from({ length: 200 }, (_, i) => new Date(Date.parse("2026-12-28T00:00:00Z") + i * 7 * 86400000).toISOString().slice(0, 10));
  const picks = weeks.map((week) => challengeFor(week).id);
  assert.ok(picks.every((id, i) => i === 0 || id !== picks[i - 1]), "never the same two weeks in a row");
  assert.equal(new Set(picks).size, 7, "every challenge comes up");
  assert.notDeepEqual(picks.slice(1, 15), picks.slice(8, 22), "not a fixed 7-week cycle");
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
  assert.deepEqual(upcomingCountdowns(events, "2026-03-01", 28, { "alex's birthday": "duplicate" }).map((item) => item.title), ["Our anniversary"]);
  assert.deepEqual(upcomingCountdowns([{ title: "Kim's birthday", start_date: "2026-03-29" }, { title: "Lee's birthday", start_date: "2026-03-30" }], "2026-03-01")
    .map((item) => item.title), ["Kim's birthday"], "only the next 28 days");
});

test("recaps cover this week on Sunday, otherwise last week, plus last month", () => {
  assert.deepEqual(pick(recapWeek("2026-01-11")), { start: "2026-01-05", end: "2026-01-11", label: "This week" });
  assert.deepEqual(pick(recapWeek("2026-01-13")), { start: "2026-01-05", end: "2026-01-11", label: "Last week" });
  assert.deepEqual(pick(recapWeek("2026-01-17")), { start: "2026-01-05", end: "2026-01-11", label: "Last week" });
  assert.deepEqual(pick(recapMonth("2026-03-02")), { start: "2026-02-01", end: "2026-02-28", label: recapMonth("2026-03-02").title });
  assert.equal(recapMonth("2026-01-15").start, "2025-12-01");
});

test("recaps wait on Home until seen, then move to the activity log", () => {
  const store = new Map();
  globalThis.localStorage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) };
  const data = { state: { local_date: "2026-03-04" }, ledger: [
    { user_id: "a", local_date: "2026-02-10", xp_delta: 5 }, { user_id: "a", local_date: "2026-02-24", xp_delta: 5 }], dayResults: [] };
  const app = { user: { id: "a" } };
  const waiting = pendingRecaps("a", data);
  assert.deepEqual(waiting.map((period) => `${period.kind}:${period.start}`), ["month:2026-02-01", "week:2026-02-23"]);
  assert.equal(pastSummaries(app, data).some((period) => period.start === "2026-02-23"), false);
  assert.deepEqual(pastSummaries(app, data).map((period) => period.start), ["2026-02-09"], "older weeks with activity are in the log");
  waiting.forEach((period) => markRecapSeen("a", period));
  assert.deepEqual(pendingRecaps("a", data), []);
  assert.deepEqual(pastSummaries(app, data).map((period) => `${period.kind}:${period.start}`), ["week:2026-02-23", "week:2026-02-09", "month:2026-02-01"]);
  delete globalThis.localStorage;
});

test("recaps name each person's best day and count pets hatched that week", () => {
  const day = (user_id, local_date, hits, xp_awarded) => ({ user_id, local_date, outcome: "rewarded", xp_awarded, snapshot: { hits } });
  const data = { state: { local_date: "2026-03-04" }, profiles: [], ledger: [], kudos: [], tasks: [], completions: [],
    water: { logs: [] }, goals: { logs: [], settings: [] },
    dayResults: [day("a", "2026-02-23", 4, 10), day("a", "2026-02-25", 5, 15), day("a", "2026-02-26", 5, 15), day("a", "2026-03-02", 5, 15)],
    pets: { owned: [{ user_id: "a", hatched_at: "2026-02-24T12:00:00Z" }, { user_id: "a", hatched_at: "2026-03-03T12:00:00Z" }] } };
  const { you } = recapFor(data, "a", null, weekPeriod("2026-02-23"));
  assert.deepEqual(you.bestDay, { date: "2026-02-25", hits: 5 }, "ties go to the earlier day");
  assert.equal(you.hatched, 1);
});

test("the app flags a database that is behind it", () => {
  assert.equal(schemaProblems(null).length, 1);
  assert.deepEqual(schemaProblems({ schema_version: EXPECTED_SCHEMA, push_installed: false }), []);
  assert.match(schemaProblems({ schema_version: EXPECTED_SCHEMA, push_installed: true, push_schema_version: null })[0], /push\/schema\.sql/);
});
