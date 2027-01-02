import test from "node:test";
import assert from "node:assert/strict";
import {
  dateAt, eventsOn, isBirthday, layoutTimed, monthMatrix, segmentOn, shiftMonth, tasksOn, progressOf,
} from "../src/planner.js";
import { cmToFtIn, formatCups, ftInToCm, parseCups, recommendedCups } from "../src/water.js";

test("birthdays are spotted by name or by Google's Birthdays calendar, without false matches", () => {
  for (const title of ["Alex's Birthday", "mom bday", "B-Day party", "Sam's b'day"]) assert.equal(isBirthday({ title }), true, title);
  for (const title of ["Sunday brunch", "Holiday", "Workday", "Today"]) assert.equal(isBirthday({ title }), false, title);
  assert.equal(isBirthday({ title: "Alex", calendar_id: "addressbook#contacts@group.v.calendar.google.com" }), true);
});

const at = (day, hour, minute = 0) => dateAt(day, hour * 60 + minute).toISOString();

test("month grids start on Monday and cover every day of the month", () => {
  const weeks = monthMatrix("2026-02-14");
  assert.equal(weeks[0][0], "2026-01-26");
  assert.equal(weeks.length, 5);
  assert.ok(weeks.flat().includes("2026-02-28"));
  assert.equal(monthMatrix("2026-03-01").length, 6);
  assert.equal(shiftMonth("2026-01-31", 1), "2026-02-28");
});

test("events land on the right days: all-day ends are exclusive and timed events span midnight", () => {
  const events = [
    { event_id: "trip", title: "Trip", start_date: "2026-05-01", end_date: "2026-05-03" },
    { event_id: "late", title: "Late show", start_at: at("2026-05-02", 23), end_at: at("2026-05-03", 1) },
  ];
  assert.deepEqual(eventsOn(events, "2026-05-02").map((event) => event.event_id), ["trip", "late"]);
  assert.deepEqual(eventsOn(events, "2026-05-03").map((event) => event.event_id), ["late"]);
  assert.deepEqual(segmentOn(events[1], "2026-05-03"), { start: 0, end: 60 });
  assert.deepEqual(segmentOn(events[1], "2026-05-02"), { start: 1380, end: 1440 });
});

test("overlapping events share columns and separate clusters reset", () => {
  const placed = layoutTimed([
    { id: "a", start: 540, end: 600 }, { id: "b", start: 560, end: 620 }, { id: "c", start: 600, end: 660 },
    { id: "d", start: 700, end: 720 },
  ]);
  const byId = Object.fromEntries(placed.map((item) => [item.id, item]));
  assert.deepEqual([byId.a.column, byId.b.column, byId.c.column], [0, 1, 0]);
  assert.equal(byId.a.columns, 2);
  assert.deepEqual([byId.d.column, byId.d.columns], [0, 1]);
});

test("calendar tasks use live data for today and the settled snapshot for past days", () => {
  const data = {
    tasks: [
      { id: "d", title: "Stretch", kind: "daily" },
      { id: "o", title: "Pay rent", kind: "once", due_date: "2026-05-05" },
      { id: "w", title: "Gym", kind: "x_per_week", target: 2 },
    ],
    assignments: ["d", "o", "w"].map((task_id) => ({ task_id, user_id: "me" })),
    completions: [{ task_id: "d", user_id: "me", local_date: "2026-05-04", completed: true },
      { task_id: "w", user_id: "me", local_date: "2026-05-04", completed: true }],
    voids: [],
    dayResults: [{ user_id: "me", local_date: "2026-05-03", outcome: "missed",
      snapshot: { tasks: [{ task_id: "d", title: "Stretch (old name)", kind: "daily", completed: false, voided: false }] } }],
  };
  const today = tasksOn(data, "me", "2026-05-04", "2026-05-04");
  assert.deepEqual(today.map((item) => [item.id, item.done, item.live]), [["d", true, true]]);
  assert.deepEqual(tasksOn(data, "me", "2026-05-03", "2026-05-04").map((item) => item.title), ["Stretch (old name)"]);
  assert.deepEqual(tasksOn(data, "me", "2026-05-05", "2026-05-04").map((item) => item.id), ["o", "d"]);
  const sunday = tasksOn(data, "me", "2026-05-10", "2026-05-04");
  assert.deepEqual(sunday.find((item) => item.id === "w"), { id: "w", title: "Gym", kind: "x_per_week", done: false,
    voided: false, target: 2, count: 1, live: false, task: data.tasks[2] });
  assert.deepEqual(progressOf(today), { done: 1, total: 1 });
  // The Day view lists weekly tasks every day from today on; today's copy is checkable.
  const everyDay = tasksOn(data, "me", "2026-05-04", "2026-05-04", { everyDay: true }).find((item) => item.id === "w");
  assert.deepEqual([everyDay.count, everyDay.target, everyDay.live], [1, 2, true]);
  assert.equal(tasksOn(data, "me", "2026-05-03", "2026-05-04", { everyDay: true }).some((item) => item.id === "w"), false);
});

test("timed calendar tasks carry their time and sort before untimed ones", () => {
  const data = {
    tasks: [
      { id: "a", title: "Alpha", kind: "daily" },
      { id: "late", title: "Zed", kind: "daily", due_time: "18:00:00" },
      { id: "early", title: "Yoga", kind: "once", due_date: "2026-05-05", due_time: "07:30:00" },
    ],
    assignments: ["a", "late", "early"].map((task_id) => ({ task_id, user_id: "me" })),
    completions: [], voids: [], dayResults: [],
  };
  const items = tasksOn(data, "me", "2026-05-05", "2026-05-04");
  assert.deepEqual(items.map((item) => [item.id, item.time]), [["early", 450], ["late", 1080], ["a", undefined]]);
  assert.equal("time" in items[2], false);
});

test("water goal, unit conversion, and friendly cup amounts", () => {
  assert.equal(recommendedCups(68, 167.6), 10.5);
  assert.equal(recommendedCups(300, 240), 20);
  assert.equal(ftInToCm(5, 6), 167.6);
  assert.deepEqual(cmToFtIn(167.6), { feet: 5, inches: 6 });
  assert.deepEqual(["0.5", "1.25", "3", "2.4"].map(formatCups), ["½", "1¼", "3", "2.4"]);
  assert.deepEqual(["1/2", ".5", "1 1/2", "1½", "¾", "2", "abc", "1/0", ""].map(parseCups),
    [0.5, 0.5, 1.5, 1.5, 0.75, 2, null, null, null]);
});
