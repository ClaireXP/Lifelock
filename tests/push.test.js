import test from "node:test";
import assert from "node:assert/strict";
import { decodeVapidKey, registerPushDevice, sendTestNotification, unregisterPushDevice } from "../src/push.js";

test("notification setup rejects malformed application keys", () => {
  assert.throws(() => decodeVapidKey("bad key"), /invalid/);
  assert.throws(() => decodeVapidKey("AA"), /invalid/);
});

test("test notifications explain server errors and missing devices in plain language", async () => {
  const invoke = (result) => ({ functions: { invoke: async () => result } });
  await assert.rejects(sendTestNotification(invoke({ data: null, error: { context: { status: 500 } } })), /push secrets/);
  await assert.rejects(sendTestNotification(invoke({ data: null, error: { context: { status: 429 } } })), /wait a minute/);
  assert.match(await sendTestNotification(invoke({ data: { devices: 0, sent: 0, expired: 0, failed: 0 }, error: null })),
    /Enable on this device/);
  assert.match(await sendTestNotification(invoke({ data: { devices: 1, sent: 1, expired: 0, failed: 0 }, error: null })),
    /accepted by 1 device/);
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
