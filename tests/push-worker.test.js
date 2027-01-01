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
