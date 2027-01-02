self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
function dayWord(when, now) {
  const start = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((start(when) - start(now)) / 86400000);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days === -1) return "yesterday";
  const date = when.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
  if (days >= 14) return `in ${Math.round(days / 7)} weeks (${date})`;
  if (days >= 7) return `in ${days} days (${date})`;
  return `on ${date}`;
}

function inWords(minutes) {
  if (minutes < 1) return "now";
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `in ${hours} hr` : null;
}

const capital = (text) => text[0].toUpperCase() + text.slice(1);

// The reminder's second line, from its kind ('task', 'calendar', 'all_day_event', 'birthday') and due/start time.
function reminderBody(data, now = new Date()) {
  if (data.body) return data.body;
  if (data.type === "test") return "✅ Notifications work! Real reminders show the task or event and when it's due.";
  if (data.kind === "offer") return "Tap to open Lifelock and answer.";
  if (data.kind === "kudos") return "Tap to see it in Lifelock.";
  if (data.kind === "recap") return "See how your week went and who won. 🏆";
  const when = data.occursAt ? new Date(data.occursAt) : null;
  const birthday = data.kind === "birthday" || (data.kind !== "task" && /birthday|\bb[-']?day\b/i.test(data.title || ""));
  const event = data.kind === "calendar" || data.kind === "all_day_event";
  if (!when || Number.isNaN(when.getTime())) return birthday ? "🎂 Birthday coming up" : event ? "📅 Coming up" : "✅ Task reminder";
  const day = dayWord(when, now);
  const time = when.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const soon = inWords(Math.round((when.getTime() - now.getTime()) / 60000));
  const at = (text) => `${text} at ${time}${soon && day === "today" ? ` (${soon})` : ""}`;
  if (birthday) {
    if (day === "today") return "🎂 It's their birthday today! 🎉";
    return day.startsWith("in ") ? `🎂 Birthday ${day}. 🎁 Time to think about a gift!` : `🎂 Birthday ${day}!`;
  }
  if (data.kind === "water") return "Time for a glass of water. Tap to log it.";
  if (data.kind === "steps") return "Time for a walk or a stretch. Tap to log your steps.";
  if (data.kind === "all_day_event") return `📅 ${capital(day)} · all day`;
  if (event) return `📅 ${at(capital(day))}`;
  // Tasks without a time are due at the end of their day (23:59:59).
  const endOfDay = when.getHours() === 23 && when.getMinutes() === 59;
  if (endOfDay) return `✅ Due ${day}. Tap to check it off.`;
  return `✅ ${at(`Due ${day}`)}`;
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
    // Later reminders for the same item (e.g. day-of after a week-before) replace the old one but still alert.
    renotify: Boolean(data.tag || data.itemKey),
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
