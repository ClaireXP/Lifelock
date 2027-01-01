import test from "node:test";
import assert from "node:assert/strict";
import { taskStatus, weekStart } from "../src/task-model.js";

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
