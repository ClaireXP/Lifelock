import { createClient } from "npm:@supabase/supabase-js@2.100.0";
import webpush from "npm:web-push@3.6.7";

function required(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

export function runtime() {
  if (Deno.env.get("ECE_KEYLOG") === "1") throw new Error("Push key logging must be disabled");
  const url = required("SUPABASE_URL");
  const serviceKey = required("SUPABASE_SERVICE_ROLE_KEY");
  const publicKey = required("PUSH_VAPID_PUBLIC_KEY");
  const privateKey = required("PUSH_VAPID_PRIVATE_KEY");
  const subject = required("PUSH_VAPID_SUBJECT");
  webpush.setVapidDetails(subject, publicKey, privateKey);
  const db = createClient(url, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return { db, url, serviceKey };
}

export type PushDevice = { endpoint: string; p256dh: string; auth_key: string };
export type Delivery = PushDevice & { title: string; kind: string; item_key: string; occurs_at: string };

export async function rpc<T>(db: ReturnType<typeof runtime>["db"], name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw error;
  return data as T;
}

export async function send(item: PushDevice, payload: object) {
  await webpush.sendNotification(
    { endpoint: item.endpoint, keys: { p256dh: item.p256dh, auth: item.auth_key } },
    JSON.stringify(payload),
    { TTL: 60, timeout: 12000, urgency: "normal" },
  );
}

export function json(data: object, status = 200, cors = false) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
      ...(cors ? {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
        "Access-Control-Allow-Methods": "POST, OPTIONS",
      } : {}),
    },
  });
}
