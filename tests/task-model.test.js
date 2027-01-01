import test from "node:test";
import assert from "node:assert/strict";
import { byTime, clockValueToLead, leadToClockValue, taskStatus, weekStart } from "../src/task-model.js";

test("weekly goals stop accepting new days at their target while allowing undo", () => {
  const task = { id: "goal", kind: "x_per_week", target: 2 };
  const completions = [
    { task_id: "goal", user_id: "u", local_date: "2027-01-04", completed: true },
    { task_id: "goal", user_id: "u", local_date: "2027-01-06", completed: true },
  ];
  assert.equal(weekStart("2027-01-10"), "2027-01-04");
  assert.equal(taskStatus(task, "u", "2027-01-07", completions, []).canComplete, false);
  assert.equal(taskStatus(task, "u", "2027-01-06", completions, []).canComplete, true);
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