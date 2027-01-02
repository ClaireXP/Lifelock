// Pet roster. Run `npm run pets:sql` to regenerate supabase/pets/species.sql after editing.
//
// Requirements are space-separated "type:n" tokens (a few types take an argument: "type.arg:n").
//   level:n                you are at least level n            (unlock only)
//   pet_level:n            one of your pets is at least level n (unlock only)
//   species_level.<id>:n   your <id> is at least level n       (unlock only)
//                          A pet's XP is the XP you earned on the days you were raising it.
//   pets:n                 you've hatched n different pets     (unlock only)
//   species.<id>:stage     you've raised <id> to stage 1 baby, 2 grown or 3 legendary (unlock only)
//   cups:n  steps:n        total water cups / steps logged
//   goal_days.<metric>:n   days you hit your water/screen/sleep/steps goal
//   all_goal_days:n        days you hit all four daily goals
//   all_goal_weeks:n       weeks (any, not consecutive) with all four weekly goals
//   all_goal_months:n      months with all four monthly goals
//   perfect_month.<d>:n    months with all four monthly goals AND d+ all-goal days in that same month
//   best_streak:n          a streak of n days
//   tasks:n  checkins:n    tasks completed / full daily check-ins logged
// Unlock requirements count your whole history. Hatch tiers count from the day you pick the
// egg (switching eggs restarts that count): baby hatches the egg, legendary completes the pet.

const RARITY = {
  common: "level:1",
  uncommon: "level:3 pets:1",
  rare: "level:6 pets:3",
  epic: "level:10 pets:6",
  legendary: "level:15 pets:10",
  mythic: "level:20 pets:20",
};

// [id, emoji, name, rarity, extra unlock, baby, grown, legendary, blurb]
const ROSTER = [
  ["cat", "🐱", "Cat", "common", "", "tasks:5", "tasks:15", "tasks:30 best_streak:7", "Curls up next to a finished to-do list."],
  ["dog", "🐶", "Dog", "common", "", "steps:30000", "steps:100000", "steps:250000 goal_days.steps:10", "Always ready for a walk."],
  ["hamster", "🐹", "Hamster", "common", "", "checkins:3", "checkins:10", "checkins:20", "Keeps careful records in its cheeks."],
  ["rabbit", "🐰", "Rabbit", "common", "", "goal_days.sleep:3", "goal_days.sleep:7", "goal_days.sleep:14", "Naps like a champion."],
  ["chick", "🐤", "Chick", "common", "", "cups:20", "cups:60", "cups:120", "Sips water all day long."],
  ["frog", "🐸", "Frog", "common", "", "cups:30", "cups:80 goal_days.water:5", "cups:150 goal_days.water:12", "Only happy when hydrated."],
  ["turtle", "🐢", "Turtle", "common", "", "best_streak:3", "best_streak:7", "best_streak:14", "Slow and steady keeps the streak."],
  ["mouse", "🐭", "Mouse", "common", "", "goal_days.screen:3", "goal_days.screen:7", "goal_days.screen:14", "Prefers real cheese to screens."],
  ["pig", "🐷", "Pig", "common", "", "tasks:10", "tasks:25 checkins:5", "tasks:50 all_goal_days:3", "Happily rolls through chores."],
  ["duck", "🦆", "Duck", "common", "", "cups:25 steps:20000", "cups:75 steps:60000", "cups:150 steps:120000", "Waddles to the water and back."],

  ["fox", "🦊", "Fox", "uncommon", "", "all_goal_days:2", "all_goal_days:5", "all_goal_days:10", "Clever enough to hit every goal."],
  ["raccoon", "🦝", "Raccoon", "uncommon", "", "goal_days.screen:5", "goal_days.screen:12", "goal_days.screen:20 all_goal_days:5", "A reformed night owl."],
  ["koala", "🐨", "Koala", "uncommon", "", "goal_days.sleep:5", "goal_days.sleep:12", "goal_days.sleep:21", "Sleeps 20 hours and regrets nothing."],
  ["panda", "🐼", "Panda", "uncommon", "", "goal_days.sleep:5 tasks:10", "goal_days.sleep:10 tasks:25", "goal_days.sleep:20 all_goal_weeks:1", "Balanced: bamboo, naps, chores."],
  ["penguin", "🐧", "Penguin", "uncommon", "", "cups:50", "cups:120 goal_days.water:7", "cups:200 all_goal_weeks:1", "Lives for cold water."],
  ["hedgehog", "🦔", "Hedgehog", "uncommon", "", "best_streak:5", "best_streak:10", "best_streak:21", "Small, prickly and consistent."],
  ["otter", "🦦", "Otter", "uncommon", "", "cups:60", "cups:140 steps:50000", "cups:220 all_goal_days:7", "Holds hands so you don't drift."],
  ["sheep", "🐑", "Sheep", "uncommon", "", "goal_days.sleep:7", "goal_days.sleep:14", "goal_days.sleep:28", "Everyone counts on it for sleep."],
  ["bee", "🐝", "Bee", "uncommon", "", "tasks:20", "tasks:50", "tasks:100", "Busy, busy, busy."],
  ["parrot", "🦜", "Parrot", "uncommon", "", "checkins:7", "checkins:14", "checkins:30", "Repeats your numbers back to you."],

  ["lizard", "🦎", "Lizard", "rare", "", "best_streak:7", "all_goal_days:7", "all_goal_days:14 best_streak:14", "Rumored to grow into something bigger."],
  ["horse", "🐴", "Horse", "rare", "", "steps:100000", "steps:250000", "steps:400000 goal_days.steps:25", "Born to run. Dreams of a horn."],
  ["dolphin", "🐬", "Dolphin", "rare", "cups:100", "cups:50 all_goal_days:3", "cups:100 all_goal_weeks:1", "cups:200 all_goal_weeks:2", "Needs plenty of water and a perfect week or two."],
  ["owl", "🦉", "Owl", "rare", "", "goal_days.sleep:10", "goal_days.sleep:20 goal_days.screen:10", "goal_days.sleep:30 goal_days.screen:20 all_goal_weeks:1", "Wise enough to go to bed."],
  ["wolf", "🐺", "Wolf", "rare", "", "steps:100000", "steps:250000 best_streak:10", "steps:500000 all_goal_weeks:2", "Runs with the pack."],
  ["deer", "🦌", "Deer", "rare", "", "steps:80000 goal_days.steps:7", "steps:200000 goal_days.steps:15", "steps:400000 goal_days.steps:30", "Light on its feet."],
  ["seal", "🦭", "Seal", "rare", "", "cups:80", "cups:160 goal_days.sleep:10", "cups:250 all_goal_weeks:2", "Sunbathes after a big drink."],
  ["flamingo", "🦩", "Flamingo", "rare", "", "goal_days.steps:10", "goal_days.steps:20", "goal_days.steps:30 all_goal_days:12", "Balances on one leg, and everything else."],
  ["sloth", "🦥", "Sloth", "rare", "", "goal_days.sleep:14", "goal_days.sleep:25", "goal_days.sleep:40 goal_days.screen:20", "Rest is a skill."],
  ["peacock", "🦚", "Peacock", "rare", "", "all_goal_days:5", "all_goal_days:12", "all_goal_days:20", "Shows off every perfect day."],
  ["beaver", "🦫", "Beaver", "rare", "", "tasks:40", "tasks:90", "tasks:150 best_streak:14", "Builds habits one log at a time."],
  ["octopus", "🐙", "Octopus", "rare", "", "all_goal_days:4 tasks:20", "all_goal_days:10 tasks:50", "all_goal_weeks:2 tasks:100", "Eight arms, zero missed tasks."],

  ["lion", "🦁", "Lion", "epic", "best_streak:14", "best_streak:14", "best_streak:21", "best_streak:30 all_goal_weeks:2", "King of the streak."],
  ["tiger", "🐯", "Tiger", "epic", "species.cat:3 species_level.cat:5", "steps:200000", "steps:400000 all_goal_weeks:1", "steps:700000 all_goal_weeks:3", "A cat that got serious about cardio."],
  ["eagle", "🦅", "Eagle", "epic", "species.owl:1", "goal_days.screen:20", "goal_days.screen:40", "goal_days.screen:60 all_goal_weeks:2", "Sees far, scrolls little."],
  ["shark", "🦈", "Shark", "epic", "species.dolphin:1", "cups:200", "cups:400 all_goal_weeks:2", "cups:600 all_goal_months:1", "Never stops swimming."],
  ["whale", "🐋", "Whale", "epic", "species.dolphin:2", "cups:300", "cups:600", "cups:1000 all_goal_weeks:3", "The biggest drinker in the sea."],
  ["elephant", "🐘", "Elephant", "epic", "checkins:14", "checkins:30", "checkins:60", "checkins:90", "Never forgets a check-in."],
  ["gorilla", "🦍", "Gorilla", "epic", "all_goal_weeks:1 pet_level:5", "all_goal_days:10", "all_goal_days:20", "all_goal_days:35", "Strong habits, gentle heart."],
  ["polar_bear", "🐻‍❄️", "Polar bear", "epic", "species.penguin:2", "goal_days.sleep:25 goal_days.water:25", "goal_days.sleep:45 goal_days.water:45", "all_goal_weeks:4", "Hibernates responsibly."],
  ["swan", "🦢", "Swan", "epic", "species.duck:3", "all_goal_weeks:1", "all_goal_weeks:3", "all_goal_weeks:5", "The duck's glow-up."],
  ["mammoth", "🦣", "Mammoth", "epic", "species.elephant:1", "steps:300000", "steps:700000", "steps:1200000", "Walked across an ice age."],
  ["bat", "🦇", "Bat", "epic", "species.owl:1", "goal_days.screen:15 goal_days.sleep:15", "goal_days.screen:30 goal_days.sleep:30", "goal_days.sleep:50 all_goal_weeks:3", "Night creature, surprisingly well rested."],

  ["dragon", "🐉", "Dragon", "legendary", "species.lizard:3", "all_goal_days:7", "all_goal_weeks:2", "perfect_month.15:1", "One perfect month with 15 perfect days. Fire included."],
  ["unicorn", "🦄", "Unicorn", "legendary", "species.horse:3", "all_goal_weeks:2", "all_goal_months:1", "perfect_month.20:1", "The horse believed."],
  ["phoenix", "🐦‍🔥", "Phoenix", "legendary", "species.chick:3 pet_level:8", "best_streak:21", "best_streak:45", "best_streak:75", "Rises from every missed day."],
  ["t_rex", "🦖", "T-Rex", "legendary", "species.lizard:2", "steps:500000", "steps:1000000", "steps:2000000 all_goal_months:1", "Tiny arms, huge step count."],
  ["sauropod", "🦕", "Sauropod", "legendary", "species.whale:1", "cups:500", "cups:1000", "cups:1500 all_goal_months:1", "Long neck, long drinks."],
  ["squid", "🦑", "Giant squid", "legendary", "species.octopus:3", "all_goal_days:20", "all_goal_months:1", "all_goal_months:2", "Lurks in the deepest streaks."],

  ["elder_dragon", "🐲", "Elder dragon", "mythic", "species.dragon:3 species_level.dragon:10", "perfect_month.20:1", "all_goal_months:2", "perfect_month.25:2", "Only two perfect months can wake it."],
  ["dodo", "🦤", "Dodo", "mythic", "best_streak:30", "best_streak:30", "best_streak:60", "best_streak:100", "Brought back from extinction by pure consistency."],
];

export const STAGES = ["Egg", "Baby", "Grown", "Legendary"];

export function parseRequirements(text) {
  return text.trim().split(/\s+/).filter(Boolean).map((token) => {
    const match = /^([a-z_]+)(?:\.([a-z0-9_]+))?:(\d+)$/.exec(token);
    if (!match) throw new Error(`Bad requirement: ${token}`);
    const [, type, arg, n] = match;
    const criterion = { type, n: Number(n) };
    if (type === "goal_days") criterion.metric = arg;
    else if (type === "species" || type === "species_level") criterion.id = arg;
    else if (type === "perfect_month") criterion.days = Number(arg);
    else if (arg) throw new Error(`Unexpected argument in ${token}`);
    return criterion;
  });
}

export const SPECIES = ROSTER.map(([id, emoji, name, rarity, extra, baby, grown, legendary, blurb], index) => ({
  id, emoji, name, rarity, blurb, sort: (index + 1) * 10,
  unlock: parseRequirements(`${RARITY[rarity]} ${extra}`),
  tiers: [baby, grown, legendary].map(parseRequirements),
}));
