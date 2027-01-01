import { classifyPushError, validEndpoint } from "../_shared/push-logic.mjs";
import { json, rpc, runtime, send } from "../_shared/push-runtime.ts";
import type { PushDevice } from "../_shared/push-runtime.ts";

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") return json({}, 200, true);
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405, true);
  const match = /^Bearer\s+(\S+)$/i.exec(request.headers.get("authorization") ?? "");
  if (!match) return json({ error: "unauthorized" }, 401, true);
  try {
    const { db } = runtime();
    const { data: { user }, error } = await db.auth.getUser(match[1]);
    if (error || !user) return json({ error: "unauthorized" }, 401, true);
    let devices;
    try {
      devices = await rpc<PushDevice[]>(db, "push_test_devices", { p_user_id: user.id });
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === "42501") return json({ error: "forbidden" }, 403, true);
      if (code === "P0001") return json({ error: "rate_limited" }, 429, true);
      throw e;
    }
    const results = await Promise.all(devices.map(async (device) => {
      if (!validEndpoint(device.endpoint)) return "failed";
      try {
        await send(device, { type: "test", title: "Lifelock test notification" });
        return "sent";
      } catch (e) {
        const result = classifyPushError(e);
        if (result === "expired") {
          const { error: deleteError } = await db.from("push_devices").delete()
            .eq("user_id", user.id).eq("endpoint", device.endpoint)
            .eq("p256dh", device.p256dh).eq("auth_key", device.auth_key);
          if (deleteError) return "failed";
        }
        return result;
      }
    }));
    return json({
      devices: results.length,
      sent: results.filter((r: string) => r === "sent").length,
      expired: results.filter((r: string) => r === "expired").length,
      failed: results.filter((r: string) => r === "failed" || r === "retry").length,
    }, 200, true);
  } catch (error) {
    console.error("Push test unavailable:", error instanceof Error ? error.name : "database error");
    return json({ error: "test_unavailable" }, 500, true);
  }
});
