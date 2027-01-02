// The order of the Home sections, chosen per person in Settings → Home layout (saved on this device).
export const HOME_SECTIONS = [
  { id: "pet", label: "🐾 You & your pet" },
  { id: "streak", label: "🔥 Streak" },
  { id: "stats", label: "🪙 Coins, XP today & freezes" },
  { id: "checkin", label: "📝 Check-in" },
  { id: "offers", label: "📨 Task requests" },
  { id: "recap", label: "🏆 Weekly & monthly recaps" },
  { id: "kudos", label: "🎉 Kudos" },
  { id: "challenge", label: "🤝 Team challenge" },
  { id: "goals", label: "🎯 Goals" },
  { id: "today", label: "✅ Today's tasks" },
  { id: "countdowns", label: "🎂 Birthdays & anniversaries" },
  { id: "rewards", label: "🎁 Rewards to enjoy" },
  { id: "partner", label: "💞 Partner" },
  { id: "rivalry", label: "⚔️ Rivalry" },
  { id: "activity", label: "📜 Activity & past recaps" },
];
export const HOME_ORDER_EVENT = "lifelock:home-order";
const key = (userId) => `lifelock:home-order:${userId}`;

// Saved ids first (unknown ones dropped), then any sections added since, in their default spot.
export function normalizeOrder(saved) {
  const ids = HOME_SECTIONS.map((section) => section.id);
  const order = Array.isArray(saved) ? [...new Set(saved.filter((id) => ids.includes(id)))] : [];
  ids.forEach((id, index) => {
    if (order.includes(id)) return;
    if (index === ids.length - 1) { order.push(id); return; }
    const before = ids.slice(0, index).reverse().find((previous) => order.includes(previous));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, id);
  });
  return order;
}

export function homeOrder(userId) {
  try { return normalizeOrder(JSON.parse(localStorage.getItem(key(userId)))); } catch { return normalizeOrder(null); }
}

export function saveHomeOrder(userId, order) {
  if (order) localStorage.setItem(key(userId), JSON.stringify(normalizeOrder(order)));
  else localStorage.removeItem(key(userId));
  window.dispatchEvent(new Event(HOME_ORDER_EVENT));
}
