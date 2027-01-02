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

// Mood follows the streak tier: the latest scored day (3/5 keeps the streak, 5/5 is perfect),
// with a nudge to check in while yesterday is waiting and a worry late in an empty day.
export function creatureMood({ last, pending, today, hour }) {
  const hits = last?.snapshot?.hits;
  const todayLine = today ? ` Today: ${today.met}/5 so far.` : "";
  if (pending && !pending.checkedIn) {
    return { key: "sleepy", face: "🥱", message: `Morning! Check in to lock in yesterday (${pending.hits}/5 so far).` };
  }
  if (today && hour >= 20 && today.met === 0) {
    return { key: "worried", face: "😰", message: "Nothing done today yet. 3 of 5 keeps the streak!" };
  }
  if (!last) return { key: "curious", face: "👀", message: `Hit 3 of your 5 goals to start a streak.${todayLine}` };
  if (today && hour >= 15 && today.met === 2) {
    return { key: "watching", face: "👀", message: "One more goal today keeps the streak. I'm watching! 👀" };
  }
  if (last.outcome === "frozen") return { key: "relieved", face: "😮‍💨", message: `Phew, a freeze saved the streak.${todayLine}` };
  if (last.outcome === "missed") {
    return { key: "sad", face: "🥺", message: `${hits != null ? `Only ${hits}/5 last time. ` : ""}Let's bounce back!${todayLine}` };
  }
  if (hits == null) return { key: "happy", face: "😄", message: `Streak's alive!${todayLine}` };
  if (hits >= 5) return { key: "ecstatic", face: "🤩", message: `Perfect 5/5! Full streak reward.${todayLine}` };
  if (hits === 4) return { key: "happy", face: "😄", message: `4/5, a great day!${todayLine}` };
  return { key: "content", face: "🙂", message: `3/5 kept the streak alive.${todayLine}` };
}
