self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
function dayWord(when, now) {
  const start = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((start(when) - start(now)) / 86400000);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  return when.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

function inWords(minutes) {
  if (minutes < 1) return "now";
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `in ${hours} hr` : null;
}

// The reminder's second line, from its kind and due/start time.
function reminderBody(data, now = new Date()) {
  if (data.body) return data.body;
  if (data.type === "test") return "✅ Notifications work! Real reminders show the task or event and when it's due.";
  const when = data.occursAt ? new Date(data.occursAt) : null;
  if (!when || Number.isNaN(when.getTime())) return data.kind === "calendar" ? "📅 Coming up" : "✅ Task reminder";
  const day = dayWord(when, now);
  const time = when.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const soon = inWords(Math.round((when.getTime() - now.getTime()) / 60000));
  if (data.kind === "calendar") {
    if (/birthday|bday/i.test(data.title || "")) return `🎂 Birthday ${/^(today|tomorrow|yesterday)$/.test(day) ? day : `on ${day}`}!`;
    return `📅 ${day[0].toUpperCase()}${day.slice(1)} at ${time}${soon && day === "today" ? ` (${soon})` : ""}`;
  }
  // Tasks without a time are due at the end of their day (23:59:59).
  const endOfDay = when.getHours() === 23 && when.getMinutes() === 59;
  if (endOfDay) return `✅ Due ${day}. Tap to check it off.`;
  return `✅ Due ${day} at ${time}${soon && day === "today" ? ` (${soon})` : ""}`;
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { body: event.data?.text() };
  }
  event.waitUntil(self.registration.showNotification(data.title || "Lifelock", {
    body: reminderBody(data),
    icon: new URL("icon-192.png", self.registration.scope).href,
    badge: new URL("icon-192.png", self.registration.scope).href,
    tag: data.tag || data.itemKey,
    data: { url: self.registration.scope }
  }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find((client) => client.url.startsWith(self.registration.scope));
    if (existing) return existing.focus();
    return self.clients.openWindow(self.registration.scope);
  })());
});
