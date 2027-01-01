export function decodeVapidKey(value) {
  if (!value || !/^[A-Za-z0-9_-]+$/.test(value)) {
    throw new Error("The public notification key is missing or invalid.");
  }
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  let bytes;
  try {
    bytes = Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
  } catch {
    throw new Error("The public notification key is missing or invalid.");
  }
  if (bytes.length !== 65 || bytes[0] !== 4) throw new Error("The public notification key is invalid.");
  return bytes;
}

export async function createPushSubscription(publicKey) {
  const key = decodeVapidKey(publicKey);
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    throw new Error("Push notifications are not supported here. On iPhone, install this app to your Home Screen first.");
  }
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Notification permission was not granted.");
  let timer;
  const registration = await Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("The notification service worker is not ready. Reload and try again.")), 10000);
    }),
  ]).finally(() => clearTimeout(timer));
  const existing = await registration.pushManager.getSubscription();
  if (existing) {
    const oldKey = existing.options.applicationServerKey;
    if (oldKey) {
      const oldBytes = new Uint8Array(oldKey);
      if (oldBytes.length !== key.length || oldBytes.some((byte, index) => byte !== key[index])) {
        throw new Error("Notification keys changed. Turn notifications off on this device before enabling them again.");
      }
    }
    return existing;
  }
  return registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
}

export async function registerPushDevice(supabase, userId, publicKey) {
  const subscription = await createPushSubscription(publicKey);
  const data = subscription.toJSON();
  if (!data.endpoint || !data.keys?.p256dh || !data.keys?.auth) {
    throw new Error("The browser returned an incomplete notification subscription.");
  }
  const lookup = await supabase.from("push_devices").select("id").eq("endpoint", data.endpoint).maybeSingle();
  if (lookup.error) throw lookup.error;
  const row = { user_id: userId, endpoint: data.endpoint, p256dh: data.keys.p256dh, auth_key: data.keys.auth };
  const result = lookup.data
    ? await supabase.from("push_devices").update(row).eq("id", lookup.data.id)
    : await supabase.from("push_devices").insert(row);
  if (result.error) throw result.error;
}

const TEST_ERRORS = {
  401: "Your login expired. Sign out and back in, then try again.",
  403: "This account isn't allowed to use Lifelock anymore.",
  429: "Please wait a minute between test notifications.",
  500: "Notifications aren't configured on the server yet (the push secrets are missing or invalid).",
};

// Sends a test push to every device on this account and returns a user-facing summary.
export async function sendTestNotification(supabase) {
  const { data, error } = await supabase.functions.invoke("push-test", { method: "POST" });
  if (error) {
    const status = error.context?.status;
    throw new Error(TEST_ERRORS[status] || `The test notification failed${status ? ` (HTTP ${status})` : ""}. Try again shortly.`);
  }
  if (!data.devices) return "No devices are registered for this account. Tap “Enable on this device” first.";
  if (data.failed) throw new Error(`Test accepted by ${data.sent} device(s), but failed for ${data.failed}.`);
  if (!data.sent && data.expired) return "This device's registration expired. Tap “Enable on this device” again.";
  return `Test accepted by ${data.sent} device(s). It should arrive in a few seconds.`;
}

export async function unregisterPushDevice(supabase) {
  if (!("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;
  const { error } = await supabase.from("push_devices").delete().eq("endpoint", subscription.endpoint);
  if (error) throw error;
  if (!await subscription.unsubscribe()) throw new Error("Could not disable notifications on this device. Try again.");
}
