export const FORMS = [
  { level: 1, emoji: "🥚", name: "Egg" },
  { level: 2, emoji: "🐣", name: "Hatchling" },
  { level: 3, emoji: "🐥", name: "Fledgling" },
  { level: 4, emoji: "🦊", name: "Fox kit" },
  { level: 6, emoji: "🐺", name: "Moon wolf" },
  { level: 8, emoji: "🐉", name: "Dragon" },
  { level: 12, emoji: "🐲", name: "Elder dragon" },
];

// Mirrors lifelock_private.level_for: the largest L with 25*(L-1)*(L+2) <= xp.
export function xpForLevel(level) {
  return 25 * (level - 1) * (level + 2);
}

export function levelForXp(xp) {
  let level = 1;
  while (xpForLevel(level + 1) <= xp) level += 1;
  return level;
}

export function levelProgress(xp) {
  const level = levelForXp(xp);
  const start = xpForLevel(level);
  const next = xpForLevel(level + 1);
  return { level, current: xp - start, needed: next - start, toNext: next - xp, fraction: (xp - start) / (next - start) };
}

export function creatureForm(level) {
  return FORMS.filter((form) => form.level <= level).at(-1);
}

export function creatureMood({ done, total, streak, lastOutcome, hour }) {
  const left = total - done;
  const plural = (n) => `${n} thing${n === 1 ? "" : "s"}`;
  if (total === 0) return { key: "chill", face: "😌", message: "Nothing due today. Enjoy the free day!" };
  if (left === 0) {
    return streak >= 6
      ? { key: "ecstatic", face: "🤩", message: "Everything's done and the streak is on fire!" }
      : { key: "happy", face: "😄", message: "All done for today. So proud of you!" };
  }
  if (lastOutcome === "missed" && done === 0) {
    return { key: "sad", face: "🥺", message: `We missed yesterday. Let's bounce back: ${plural(left)} to do.` };
  }
  if (hour >= 20) return { key: "worried", face: "😰", message: `${plural(left)} left before midnight!` };
  if (done > 0) return { key: "hopeful", face: "🙂", message: `Nice start! ${plural(left)} to go.` };
  if (hour < 11) return { key: "sleepy", face: "🥱", message: `Good morning! ${plural(left)} on today's list.` };
  return { key: "curious", face: "👀", message: `Ready when you are: ${plural(left)} today.` };
}
