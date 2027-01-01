import { createECDH, randomBytes } from "node:crypto";
import webpush from "npm:web-push@3.6.7";

Deno.test("web-push constructs an encrypted VAPID request in Deno", () => {
  const vapid = webpush.generateVAPIDKeys();
  const receiver = createECDH("prime256v1");
  receiver.generateKeys();
  const request = webpush.generateRequestDetails({
    endpoint: "https://fcm.googleapis.com/fcm/send/test",
    keys: {
      p256dh: receiver.getPublicKey().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    },
  }, '{"type":"test","title":"test"}', {
    vapidDetails: { subject: "mailto:test@example.org", ...vapid },
    TTL: 60,
  });
  if (!request.headers.Authorization || !request.body || request.headers["Content-Encoding"] !== "aes128gcm") {
    throw new Error("Missing VAPID authorization or encrypted body");
  }
});
