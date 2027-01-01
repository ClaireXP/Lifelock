import test from "node:test";
import assert from "node:assert/strict";
import { byTime, clockValueToLead, currentCompletion, doneByLabel, leadToClockValue, splitAgenda, taskSections, taskStatus, weekStart } from "../src/task-model.js";

test("weekly goals stop accepting more at their target; the counter can still take one back", () => {
  const task = { id: "goal", kind: "x_per_week", target: 2 };
  const completions = [
    { task_id: "goal", user_id: "u", local_date: "2027-01-04", completed: true },
    { task_id: "goal", user_id: "u", local_date: "2027-01-06", completed: true },
  ];
  assert.equal(weekStart("2027-01-10"), "2027-01-04");
  assert.equal(taskStatus(task, "u", "2027-01-07", completions, []).canComplete, false);
  assert.equal(taskStatus(task, "u", "2027-01-05", completions, []).canComplete, true);
  assert.equal(taskStatus(task, "u", "2027-01-06", completions, []).count, 2);
});

test("several-times-a-week tasks count every time done, even twice in a day", () => {
  const task = { id: "gym", kind: "x_per_week", target: 3 };
  const completions = [
    { task_id: "gym", user_id: "u", local_date: "2027-01-04", completed: true, times: 2 },
    { task_id: "gym", user_id: "u", local_date: "2027-01-05", completed: false, times: 1 },
  ];
  const status = taskStatus(task, "u", "2027-01-05", completions, []);
  assert.deepEqual([status.count, status.completed, status.canComplete], [2, false, true]);
  completions[1].completed = true;
  assert.deepEqual([taskStatus(task, "u", "2027-01-05", completions, []).count, taskStatus(task, "u", "2027-01-05", completions, []).completed], [3, true]);
});

test("latest one-time completion can clear an overdue task without altering its due date", () => {
  const task = { id: "one", kind: "once", due_date: "2027-01-02" };
  const status = taskStatus(task, "u", "2027-01-04",
    [{ task_id: "one", user_id: "u", local_date: "2027-01-04", completed: true }], []);
  assert.equal(status.completed, true);
  assert.equal(task.due_date, "2027-01-02");
});

test("task times: labels, ordering, and end-of-day reminder conversion", () => {
  const label = (task) => taskStatus({ id: "t", ...task }, "me", "2026-05-04", [], []).label;
  assert.match(label({ kind: "once", due_date: "2026-05-04", due_time: "09:30:00" }), /^Due today at 9:30/);
  assert.match(label({ kind: "daily", due_time: "07:00:00" }), /^Daily at 7/);
  const order = [{ t: "c" }, { t: "b", due_time: "12:00:00" }, { t: "a", due_time: "08:15:00" }].sort(byTime).map((x) => x.t);
  assert.deepEqual(order, ["a", "b", "c"]);
  assert.equal(leadToClockValue(240), "20:00");
  assert.equal(clockValueToLead("20:00"), 240);
  assert.equal(leadToClockValue(1440), "00:00");
  assert.equal(leadToClockValue(0), "");
  assert.equal(leadToClockValue(2880), "");
});
test("splitAgenda separates weekly tasks into their own group", () => {
  const agenda = [{ task: { kind: "daily" } }, { task: { kind: "weekly" } }, { task: { kind: "x_per_week" } }, { task: { kind: "once" } }];
  const { day, week } = splitAgenda(agenda);
  assert.deepEqual(day.map((item) => item.task.kind), ["daily", "once"]);
  assert.deepEqual(week.map((item) => item.task.kind), ["weekly", "x_per_week"]);
});

test("currentCompletion keeps one-time tasks done on later days", () => {
  const rows = [{ task_id: "t", user_id: "a", local_date: "2026-05-01", completed: true }];
  assert.equal(currentCompletion({ id: "t", kind: "once" }, "a", "2026-05-03", rows), rows[0]);
  assert.equal(currentCompletion({ id: "t", kind: "daily" }, "a", "2026-05-03", rows), null);
  assert.equal(currentCompletion({ id: "t", kind: "once" }, "b", "2026-05-03", rows), null);
});

test("doneByLabel names whoever did someone else's task", () => {
  const nameFor = (id) => ({ me: "You", dylan: "Dylan" })[id];
  assert.equal(doneByLabel({ completed: true, done_by: ["me"] }, "me", nameFor), "");
  assert.equal(doneByLabel({ completed: true, done_by: ["dylan"] }, "me", nameFor), "done by Dylan");
  assert.equal(doneByLabel({ completed: true, done_by: ["me"] }, "dylan", nameFor), "done by you");
  assert.equal(doneByLabel({ completed: true, done_by: ["dylan", "me"] }, "me", nameFor), "done together");
  assert.equal(doneByLabel({ completed: false, done_by: ["dylan"] }, "me", nameFor), "");
});
test("taskSections splits one-time tasks into overdue, upcoming days and a 7-day archive", () => {
  const once = (id, due_date, due_time = null) => ({ id, kind: "once", due_date, due_time });
  const tasks = [once("late", "2026-05-08"), once("today2", "2026-05-10", "18:00"), once("today1", "2026-05-10", "09:00"),
    once("later", "2026-05-12"), once("doneRecent", "2026-05-20"), once("doneOld", "2026-04-01"),
    { id: "d", kind: "daily" }, { id: "w", kind: "x_per_week" }, once("half", "2026-05-09")];
  const completions = [
    { task_id: "doneRecent", user_id: "a", local_date: "2026-05-09", completed: true },
    { task_id: "doneOld", user_id: "a", local_date: "2026-05-02", completed: true },
    { task_id: "half", user_id: "a", local_date: "2026-05-09", completed: true },
    { task_id: "d", user_id: "a", local_date: "2026-05-10", completed: true },
    { task_id: "d", user_id: "a", local_date: "2026-05-09", completed: false },
    { task_id: "d", user_id: "a", local_date: "2026-05-03", completed: true },
    { task_id: "d", user_id: "b", local_date: "2026-05-09", completed: true },
    { task_id: "w", user_id: "a", local_date: "2026-05-09", completed: true, times: 2 },
  ];
  const sections = taskSections(tasks, { today: "2026-05-10", completions, dateFor: () => "2026-05-10",
    ownersFor: (task) => (task.id === "half" ? ["a", "b"] : ["a"]) });
  assert.deepEqual(sections.overdue.map((task) => task.id), ["late", "half"]);
  assert.deepEqual(sections.upcoming.map(({ day, tasks: list }) => [day, list.map((task) => task.id)]),
    [["2026-05-10", ["today1", "today2"]], ["2026-05-12", ["later"]]]);
  // Daily and weekly check-offs from the last 7 days are archived too (not unchecked ones, older ones, or other owners').
  assert.deepEqual(sections.archived.map(({ day, items }) => [day, items.map((item) => `${item.task.id}${item.times > 1 ? `x${item.times}` : ""}`)]),
    [["2026-05-10", ["d"]], ["2026-05-09", ["doneRecent", "wx2"]]]);
  assert.deepEqual([sections.daily.map((task) => task.id), sections.weekly.map((task) => task.id)], [["d"], ["w"]]);
});