import { constantTimeEqual, processDelivery } from "../_shared/push-logic.mjs";
import { json, rpc, runtime, send } from "../_shared/push-runtime.ts";
import type { Delivery, PushDevice } from "../_shared/push-runtime.ts";

Deno.serve(async (request: Request) => {
  if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405);
  const secret = Deno.env.get("PUSH_CRON_SECRET") ?? "";
  const supplied = request.headers.get("x-push-cron-secret") ?? "";
  if (secret.length < 32 || !supplied || !(await constantTimeEqual(secret, supplied))) {
    return json({ error: "unauthorized" }, 401);
  }
  try {
    const { db } = runtime();
    const jobs = await rpc<{ delivery_id: number; lease_id: string }[]>(db, "push_claim", { p_limit: 25 });
    const outcomes = await Promise.allSettled(jobs.map((job) =>
      processDelivery(job, {
        getDelivery: (id: number, lease: string) => rpc<Delivery[]>(db, "push_delivery", { p_id: id, p_lease: lease }),
        finish: (id: number, lease: string, result: string, item?: PushDevice) =>
          rpc<void>(db, "push_finish", {
            p_id: id, p_lease: lease, p_result: result,
            p_endpoint: item?.endpoint ?? null, p_p256dh: item?.p256dh ?? null, p_auth_key: item?.auth_key ?? null,
          }),
        send,
      })
    ));
    const errors = outcomes.filter((entry) => entry.status === "rejected").length;
    if (errors) console.error(`Push dispatch encountered ${errors} delivery error(s).`);
    const count = (value: string) => outcomes.filter((entry) =>
      entry.status === "fulfilled" && entry.value === value
    ).length;
    return json({
      claimed: jobs.length, sent: count("sent"), retry: count("retry"),
      expired: count("expired"), failed: count("failed"), cancelled: count("cancel"), errors,
    }, errors ? 500 : 200);
  } catch (error) {
    console.error("Push dispatch unavailable:", error instanceof Error ? error.name : "database error");
    return json({ error: "dispatch_unavailable" }, 500);
  }
});
