import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

async function worker() {
  const handlers = {};
  const shown = [];
  const opened = [];
  const self = {
    addEventListener(name, handler) { handlers[name] = handler; },
    registration: {
      scope: "https://example.github.io/lifelock/",
      async showNotification(title, options) { shown.push({ title, options }); },
    },
    clients: {
      async matchAll() { return []; },
      async openWindow(url) { opened.push(url); },
    },
  };
  vm.runInNewContext(await readFile(new URL("../public/sw.js", import.meta.url), "utf8"), { self, URL });
  return { handlers, shown, opened };
}

test("push notification preserves the project site scope", async () => {
  const { handlers, shown } = await worker();
  let pending;
  handlers.push({
    data: { json: () => ({ title: "Reminder", body: "A task is due", itemKey: "task:one", url: "https://evil.example" }) },
    waitUntil(promise) { pending = promise; },
  });
  await pending;
  assert.equal(shown[0].title, "Reminder");
  assert.equal(shown[0].options.body, "A task is due");
  assert.equal(shown[0].options.tag, "task:one");
  assert.equal(shown[0].options.data.url, "https://example.github.io/lifelock/");
});

test("reminders describe what is coming and when, and later reminders still alert", async () => {
  const { handlers, shown } = await worker();
  const day = (offset, hour, minute = 0) => {
    const date = new Date();
    return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset, hour, minute).toISOString();
  };
  for (const payload of [
    { type: "reminder", kind: "birthday", title: "Alex", itemKey: "r:cal:1", occursAt: day(7, 9) },
    { type: "reminder", kind: "birthday", title: "Alex", itemKey: "r:cal:1", occursAt: day(1, 9) },
    { type: "reminder", kind: "calendar", title: "Sam's bday", occursAt: day(0, 9) },
    { type: "reminder", kind: "all_day_event", title: "Trip", occursAt: day(1, 9) },
    { type: "reminder", kind: "task", title: "Dishes", occursAt: day(0, 23, 59) },
    { type: "test", title: "Lifelock test notification" },
    { type: "reminder", kind: "water", title: "💧 3 of 8 cups so far", itemKey: "r:habit:water", occursAt: day(0, 10) },
    { type: "reminder", kind: "offer", title: "📨 Doug asked you to do “Trash”", itemKey: "i:offer:1", occursAt: day(0, 10) },
    { type: "reminder", kind: "kudos", title: "📣 Doug cheered you on", itemKey: "i:kudos:1", occursAt: day(0, 10) },
    { type: "reminder", kind: "recap", title: "🏆 Your weekly recap is ready", itemKey: "r:recap:1", occursAt: day(0, 19) },
  ]) {
    let pending;
    handlers.push({ data: { json: () => payload }, waitUntil(promise) { pending = promise; } });
    await pending;
  }
  assert.match(shown[0].options.body, /^🎂 Birthday in 7 days \(.*\)\. 🎁 Time to think about a gift!$/);
  assert.equal(shown[1].options.body, "🎂 Birthday tomorrow!");
  assert.equal(shown[1].options.renotify, true);
  assert.equal(shown[2].options.body, "🎂 It's their birthday today! 🎉");
  assert.equal(shown[3].options.body, "📅 Tomorrow · all day");
  assert.equal(shown[4].options.body, "✅ Due today. Tap to check it off.");
  assert.match(shown[5].options.body, /Notifications work/);
  assert.equal(shown[5].options.renotify, false);
  assert.equal(shown[6].title, "💧 3 of 8 cups so far");
  assert.equal(shown[6].options.body, "Time for a glass of water. Tap to log it.");
  assert.equal(shown[7].options.body, "Tap to open Lifelock and answer.");
  assert.equal(shown[8].options.body, "Tap to see it in Lifelock.");
  assert.match(shown[9].options.body, /how your week went/);
});

test("notification click opens the app rather than a payload URL", async () => {
  const { handlers, opened } = await worker();
  let pending;
  let closed = false;
  handlers.notificationclick({
    notification: { close() { closed = true; }, data: { url: "https://evil.example" } },
    waitUntil(promise) { pending = promise; },
  });
  await pending;
  assert.equal(closed, true);
  assert.deepEqual(opened, ["https://example.github.io/lifelock/"]);
});
