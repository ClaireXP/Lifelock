import { test } from "node:test";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { classifyPushError, constantTimeEqual, processDelivery, validEndpoint } from "../functions/_shared/push-logic.mjs";

globalThis.crypto ??= webcrypto;

test("only approved HTTPS push-service endpoints are accepted", () => {
  for (const endpoint of [
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/a",
    "https://web.push.apple.com/Q/abc",
    "https://x.notify.windows.com/?token=x",
  ]) assert.equal(validEndpoint(endpoint), true, endpoint);
  for (const endpoint of [
    "http://fcm.googleapis.com/a", "https://fcm.googleapis.com.evil.example/a",
    "https://evilpush.apple.com/a", "https://user@web.push.apple.com/a",
    "https://web.push.apple.com:444/a", "https://localhost/a",
  ]) assert.equal(validEndpoint(endpoint), false, endpoint);
});

test("push response classification preserves retry and expiry distinctions", () => {
  assert.equal(classifyPushError({ statusCode: 410 }), "expired");
  assert.equal(classifyPushError({ statusCode: 404 }), "expired");
  assert.equal(classifyPushError({ statusCode: 400 }), "failed");
  assert.equal(classifyPushError({ statusCode: 429 }), "retry");
  assert.equal(classifyPushError({ statusCode: 503 }), "retry");
  assert.equal(classifyPushError(new Error("network")), "retry");
});

test("delivery checks entitlement before sending and finishes with lease", async () => {
  const calls = [];
  const item = { endpoint: "https://fcm.googleapis.com/x", title: "Meeting", kind: "calendar", item_key: "calendar:42", occurs_at: "2030-01-01T10:00:00Z" };
  const deps = {
    getDelivery: async (...args) => { calls.push(["get", ...args]); return [item]; },
    send: async (...args) => { calls.push(["send", ...args]); },
    finish: async (...args) => { calls.push(["finish", ...args]); },
  };
  assert.equal(await processDelivery({ delivery_id: 3, lease_id: "lease" }, deps), "sent");
  assert.deepEqual(calls[0], ["get", 3, "lease"]);
  assert.equal(calls[1][2].itemKey, "calendar:42");
  assert.deepEqual(calls[2], ["finish", 3, "lease", "sent", item]);
});

test("cancelled eligibility never sends; expired subscription gets cleanup result", async () => {
  const outcomes = [];
  const deps = {
    getDelivery: async () => [],
    send: async () => { throw new Error("unexpected send"); },
    finish: async (_id, _lease, result) => outcomes.push(result),
  };
  await processDelivery({ delivery_id: 1, lease_id: "a" }, deps);
  deps.getDelivery = async () => [{ endpoint: "https://web.push.apple.com/a" }];
  deps.send = async () => { throw { statusCode: 410 }; };
  await processDelivery({ delivery_id: 2, lease_id: "b" }, deps);
  assert.deepEqual(outcomes, ["cancel", "expired"]);
});

test("scheduler secret comparison requires exact contents", async () => {
  assert.equal(await constantTimeEqual("secret-a", "secret-a"), true);
  assert.equal(await constantTimeEqual("secret-a", "secret-b"), false);
  assert.equal(await constantTimeEqual("secret-a", "secret-a-extra"), false);
});
