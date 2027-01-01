export function validEndpoint(value) {
  try {
    const url = new URL(value);
    const host = url.hostname;
    return url.protocol === "https:" && !url.username && !url.password && !url.port &&
      !url.hash && (
        host === "fcm.googleapis.com" ||
        host === "updates.push.services.mozilla.com" ||
        host === "push.apple.com" || host.endsWith(".push.apple.com") ||
        host === "notify.windows.com" || host.endsWith(".notify.windows.com")
      );
  } catch {
    return false;
  }
}

export function classifyPushError(error) {
  const status = Number(error?.statusCode);
  if (status === 404 || status === 410) return "expired";
  if (status >= 400 && status < 500 && status !== 408 && status !== 429) return "failed";
  return "retry";
}

export async function processDelivery(job, { getDelivery, send, finish }) {
  const rows = await getDelivery(job.delivery_id, job.lease_id);
  if (!rows.length) {
    await finish(job.delivery_id, job.lease_id, "cancel");
    return "cancel";
  }
  const item = rows[0];
  if (!validEndpoint(item.endpoint)) {
    await finish(job.delivery_id, job.lease_id, "failed");
    return "failed";
  }
  let result;
  try {
    await send(item, {
      type: "reminder",
      title: item.title,
      kind: item.kind,
      itemKey: item.item_key,
      occursAt: item.occurs_at,
    });
    result = "sent";
  } catch (error) {
    result = classifyPushError(error);
  }
  await finish(job.delivery_id, job.lease_id, result, item);
  return result;
}

export async function constantTimeEqual(a, b) {
  const encoder = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  const l = new Uint8Array(left), r = new Uint8Array(right);
  let diff = 0;
  for (let i = 0; i < l.length; i++) diff |= l[i] ^ r[i];
  return diff === 0;
}
