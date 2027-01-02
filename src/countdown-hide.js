// Calendar items the user told us to ignore in "Coming up", keyed by lowercased title so
// yearly repeats stay hidden. "not-birthday" also drops the 🎂 styling in the calendar.
export const COUNTDOWN_HIDE_EVENT = "lifelock:countdown-hide";
export const HIDE_REASONS = [
  { id: "not-birthday", label: "🎉 Not a birthday" },
  { id: "duplicate", label: "👯 Duplicate" },
  { id: "irrelevant", label: "🙈 Not relevant" },
];

const key = (userId) => `lifelock:countdown-hidden:${userId}`;
export const titleKey = (title) => (title || "").trim().toLowerCase();

export function hiddenCountdowns(userId) {
  try {
    const saved = JSON.parse(localStorage.getItem(key(userId)));
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch { return {}; }
}

export function setCountdownHidden(userId, title, reason) {
  const hidden = hiddenCountdowns(userId);
  if (reason) hidden[titleKey(title)] = reason;
  else delete hidden[titleKey(title)];
  localStorage.setItem(key(userId), JSON.stringify(hidden));
  window.dispatchEvent(new Event(COUNTDOWN_HIDE_EVENT));
}

export const markedNotBirthday = (hidden, event) => hidden?.[titleKey(event?.title)] === "not-birthday";
