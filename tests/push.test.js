import test from "node:test";
import assert from "node:assert/strict";
import { decodeVapidKey, registerPushDevice, unregisterPushDevice } from "../src/push.js";

test("notification setup rejects malformed application keys", () => {
  assert.throws(() => decodeVapidKey("bad key"), /invalid/);
  assert.throws(() => decodeVapidKey("AA"), /invalid/);
});

test("device registration stores subscription for the signed-in user and unregister removes it", async () => {
  const keyBytes = new Uint8Array(65);
  keyBytes[0] = 4;
  const key = Buffer.from(keyBytes).toString("base64url");
  let unsubscribed = false;
  const subscription = {
    endpoint: "https://web.push.apple.com/example",
    options: { applicationServerKey: keyBytes.buffer },
    toJSON: () => ({ endpoint: "https://web.push.apple.com/example", keys: { p256dh: "public", auth: "auth" } }),
    async unsubscribe() { unsubscribed = true; return true; },
  };
  const registration = { pushManager: { async getSubscription() { return subscription; } } };
  globalThis.window = { PushManager: class {}, Notification: {} };
  globalThis.Notification = { async requestPermission() { return "granted"; } };
  globalThis.navigator = { serviceWorker: { ready: Promise.resolve(registration), async getRegistration() { return registration; } } };
  const inserted = [];
  const deleted = [];
  const supabase = { from(table) {
    assert.equal(table, "push_devices");
    return {
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }),
      insert: async (row) => { inserted.push(row); return { error: null }; },
      delete: () => ({ eq: async (_field, endpoint) => { deleted.push(endpoint); return { error: null }; } }),
    };
  } };
  try {
    await registerPushDevice(supabase, "user-1", key);
    assert.deepEqual(inserted[0], { user_id: "user-1", endpoint: subscription.endpoint, p256dh: "public", auth_key: "auth" });
    await unregisterPushDevice(supabase);
    assert.deepEqual(deleted, [subscription.endpoint]);
    assert.equal(unsubscribed, true);
  } finally {
    delete globalThis.window;
    delete globalThis.Notification;
    delete globalThis.navigator;
  }
});
