import { SPECIES_PHRASES } from "./pet-phrases.js";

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

// Every face the pet can make, in the order they're explained in the pet's note.
export const MOODS = [
  { key: "ecstatic", face: "🤩", label: "Ecstatic", meaning: "the last day was a perfect 5/5" },
  { key: "happy", face: "😄", label: "Happy", meaning: "the last day was 4/5, or the streak is alive" },
  { key: "content", face: "🙂", label: "Content", meaning: "the last day was 3/5, just enough for the streak" },
  { key: "curious", face: "👀", label: "Curious", meaning: "no days finished together yet" },
  { key: "watching", face: "🧐", label: "Watching", meaning: "after 3pm, the streak is close but not safe yet" },
  { key: "sleepy", face: "🥱", label: "Sleepy", meaning: "yesterday is waiting for the morning check-in" },
  { key: "relieved", face: "😮‍💨", label: "Relieved", meaning: "a freeze saved the streak" },
  { key: "worried", face: "😰", label: "Worried", meaning: "nothing done yet and it's after 8pm" },
  { key: "sad", face: "🥺", label: "Sad", meaning: "the streak was lost last time" },
];

function mood(key, message, why) {
  const { face, label } = MOODS.find((item) => item.key === key);
  return { key, face, label, message, why };
}

// Mood follows the streak tier: the latest scored day (3/5 incl. tasks keeps the streak, 5/5 is perfect),
// with a nudge to check in while yesterday is waiting and a worry late in an empty day.
// `message` is how the pet feels and `why` is the reason, both in the pet's own voice.
export function creatureMood({ last, pending, today, hour }) {
  const hits = last?.snapshot?.hits;
  if (pending && !pending.checkedIn) {
    return mood("sleepy", "I'm still half asleep…",
      `Yesterday isn't locked in yet (${pending.hits}/5 so far). Do the morning check-in with your sleep and screen time and I'll wake right up!`);
  }
  if (today && hour >= 20 && today.met === 0) {
    return mood("worried", "I'm a little worried about today.",
      "It's getting late and none of today's goals are done yet. 3 of the 5, including your tasks, keeps our streak going.");
  }
  if (!last) return mood("curious", "Hi! I'm so curious about you.", "We haven't finished a day together yet. I can't wait to see what we get done today!");
  if (today && hour >= 15 && today.met >= 2 && !today.safe) {
    return mood("watching", "I'm watching you… supportively.", today.met >= 3
      ? `${today.met} of today's goals are done, but our streak needs your tasks too. Let's check them off!`
      : `2 of today's goals are done. One more${today.tasksMet ? "" : ", plus your tasks,"} and our streak is safe!`);
  }
  if (last.outcome === "frozen") {
    return mood("relieved", "Phew, that was close!", `We came up short last time${hits != null ? ` (${hits}/5)` : ""}, but a ❄️ freeze saved our streak.`);
  }
  if (last.outcome === "missed") {
    return mood("sad", "I'm feeling a little down.",
      `${last.snapshot?.criteria?.tasks === false && hits >= 3 ? `We got ${hits}/5 goals last time, but not our tasks, so our streak reset.`
        : hits != null ? `We only got ${hits}/5 goals last time, so our streak reset.` : "Our streak reset last time."} Let's bounce back today!`);
  }
  if (hits == null) return mood("happy", "I'm so happy!", "Our streak is alive and well.");
  if (hits >= 5) return mood("ecstatic", "I'm over the moon!", "We hit all 5 goals last time. A perfect day!");
  if (hits === 4) return mood("happy", "I'm so happy!", "We hit 4 of 5 goals last time. What a great day!");
  return mood("content", "I'm feeling pretty good.", "We hit 3 of 5 goals last time, just enough to keep our streak. One or two more would make me even happier!");
}

const STAPLE_PHRASES = [
  "You're my favorite human. Don't tell the other one.",
  "I believe in you. Like, a lot.",
  "Small steps still count. I'm counting them!",
  "Have you had some water lately? Asking for me.",
  "Thanks for looking after me. I'm growing because of you!",
  "Whatever today brings, we've got this together.",
  "Fun fact: I do a little happy dance every time you check something off.",
  "Remember to stretch! I just did. It was great.",
  "I'd give you a high five, but I'm very small.",
  "You don't have to be perfect. Just keep showing up.",
  "Psst… your partner's pet is cute, but I'm cuter.",
  "Proud of you. That's the whole message.",
];

const TIME_PHRASES = {
  morning: ["Good morning! Did you sleep well? I dreamed about snacks.", "Rise and shine! A glass of water is a great first move.",
    "New day, new chances to make me proud."],
  afternoon: ["Afternoon slump? A short walk might help. I'll come!", "Halfway through the day. How are the tasks looking?",
    "Snack break? Water break? Both? Both."],
  evening: ["Evening already! Let's wrap up any tasks before bed.", "Time to wind down. Maybe a little less screen time tonight?",
    "Look at you, finishing the day strong."],
  night: ["It's late! Sleep is a goal too, you know.", "Shh… it's sleepy time. Put the phone down and I will too.",
    "Still up? Tomorrow-you will thank you for going to bed."],
};

const TAG_PHRASES = {
  water: "I'm a water lover. Every cup you drink makes me grow!",
  steps: "I love it when you get your steps in. Let's go for a walk!",
  sleep: "A good night's sleep is my favorite thing. Let's both get one.",
  screen: "Less scrolling, more cuddles. Just saying.",
  tasks: "Checking off tasks is basically my cardio.",
  streak: "Streaks keep me going. Let's not break ours!",
};

export function timeOfDay(hour) {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "afternoon";
  if (hour >= 17 && hour < 22) return "evening";
  return "night";
}

// Every phrase this pet could say right now: staples for all pets, some for the time of day,
// and some for its species (its blurb and what its quest trains).
export function petPhrases({ species, tags = [], hour }) {
  const own = species ? [`Fun fact about me: ${species.blurb.charAt(0).toLowerCase()}${species.blurb.slice(1)}`,
    `Being a ${species.name.toLowerCase()} is the best. I'd know.`] : [];
  return [...STAPLE_PHRASES, ...TIME_PHRASES[timeOfDay(hour)], ...own, ...(SPECIES_PHRASES[species?.id] || []),
    ...tags.map((tag) => TAG_PHRASES[tag]).filter(Boolean)];
}

export function petPhrase(options, random = Math.random) {
  const list = petPhrases(options);
  return list[Math.floor(random() * list.length) % list.length];
}