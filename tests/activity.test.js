import test from "node:test";
import assert from "node:assert/strict";
import { activityEntries, activityFeed, dayHeading } from "../src/activity.js";

const data = {
  tasks: [{ id: "t1", title: "Dishes" }],
  ledger: [
    { user_id: "a", local_date: "2026-03-03", kind: "task_done", xp_delta: 5, coin_delta: 0, task_id: "t1", created_at: "2026-03-03T09:00:00Z" },
    { user_id: "a", local_date: "2026-03-03", kind: "health_reward", xp_delta: 4, coin_delta: 0, created_at: "2026-03-03T10:00:00Z" },
    { user_id: "a", local_date: "2026-03-03", kind: "health_reward", xp_delta: 6, coin_delta: 0, created_at: "2026-03-03T11:00:00Z" },
    { user_id: "a", local_date: "2026-03-02", kind: "day_reward", xp_delta: 10, coin_delta: 10, created_at: "2026-03-03T00:05:00Z" },
    { user_id: "a", local_date: "2026-03-02", kind: "streak_milestone", xp_delta: 15, coin_delta: 10, created_at: "2026-03-03T00:05:01Z" },
    { user_id: "a", local_date: "2026-03-03", kind: "kudos", xp_delta: 10, coin_delta: 0, task_id: "t1", created_at: "2026-03-03T12:00:00Z" },
    { user_id: "a", local_date: "2026-03-03", kind: "freeze_purchase", xp_delta: 0, coin_delta: -100, created_at: "2026-03-03T13:00:00Z" },
    { user_id: "b", local_date: "2026-03-03", kind: "task_done", xp_delta: 5, coin_delta: 0, task_id: "t1" },
  ],
  dayResults: [{ user_id: "a", local_date: "2026-03-02", streak: 3, snapshot: { hits: 4, milestone: { streak: 3 } } }],
  water: { logs: [{ user_id: "a", local_date: "2026-03-03", xp: 10 }] },
  goals: { logs: [], bonuses: [] },
  kudos: [
    { from_user: "b", to_user: "a", task_id: "t1", local_date: "2026-03-03", size: "medium", xp: 10, note: "Nice", created_at: "2026-03-03T12:00:00Z" },
    { from_user: "a", to_user: "b", task_id: "t1", local_date: "2026-03-03", size: "cheer", xp: 0, note: "", created_at: "2026-03-03T14:00:00Z" },
  ],
  pets: { species: [{ id: "cat", name: "Cat", emoji: "🐱" }], owned: [{ user_id: "a", species_id: "cat", hatched_at: "2026-03-03T15:00:00Z" }] },
};

test("the activity log explains each XP and coin change, newest first", () => {
  const entries = activityEntries(data, "a", { nameFor: () => "Doug" });
  assert.deepEqual(entries.map((entry) => [entry.icon, entry.text, entry.xp, entry.coins]), [
    ["🐱", "Hatched a Cat!", 0, 0],
    ["💌", "You sent Doug 🙌 a cheer for “Dishes”", 0, 0],
    ["❄️", "Bought a streak freeze", 0, -100],
    ["🎉", "Doug sent 👏 kudos for “Dishes” · “Nice”", 10, 0],
    ["🎯", "Goals: 💧 water", 10, 0],
    ["✅", "Completed “Dishes”", 5, 0],
    ["🏁", "3-day streak milestone!", 15, 10],
    ["🔥", "Streak day kept · 4/5 goals", 10, 10],
  ]);
});

test("an evening hatch is logged on the local day, not the UTC day", () => {
  const saved = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  try {
    const owned = [{ user_id: "a", species_id: "cat", hatched_at: "2027-01-02T03:00:00Z" }];
    const [entry] = activityEntries({ ...data, ledger: [], kudos: [], pets: { ...data.pets, owned } }, "a", { nameFor: () => "Doug" });
    assert.equal(entry.date, "2027-01-01");
  } finally {
    if (saved === undefined) delete process.env.TZ; else process.env.TZ = saved;
  }
});

test("finished recaps sit on their last day in the feed", () => {
  const feed = activityFeed(data, "a", [{ kind: "week", start: "2026-02-23", end: "2026-03-01", title: "Week of Feb 23" }]);
  assert.equal(feed.at(-1).kind, "summary");
  assert.equal(dayHeading("2026-03-03", "2026-03-03"), "Today");
  assert.equal(dayHeading("2026-03-02", "2026-03-03"), "Yesterday");
});
