import { earnHint } from "./stats.js";
import { STREAK_MILESTONES } from "./milestones.js";
import { getPendingRequest } from "./task-model.js";
import { confirmSheet, createSheet } from "./sheet.js";
import { button, element, errorMessage } from "./ui.js";

// Mirrors buy_freeze / void_task in 20260101000009_lifelock_shop_prices.sql.
export const FREEZE_PRICE = 100;
export const VOID_PRICE = 50;

export const REWARD_IDEAS = [
  { group: "Little everyday wins", items: [
    { emoji: "🎵", title: "Control the car music", price: 50 },
    { emoji: "📺", title: "Pick the next show", price: 60 },
    { emoji: "🍦", title: "Ice cream run", price: 75 },
    { emoji: "🍿", title: "Pick the movie", price: 75 },
    { emoji: "🧋", title: "Boba or coffee treat", price: 100 },
  ] },
  { group: "Weekly treats", items: [
    { emoji: "🧹", title: "Skip one chore", price: 100 },
    { emoji: "🍰", title: "Dessert of my choice", price: 100 },
    { emoji: "🍕", title: "Pick dinner", price: 120 },
    { emoji: "🧺", title: "You do my laundry", price: 150 },
    { emoji: "💆", title: "20-minute massage", price: 150 },
    { emoji: "😴", title: "Sleep-in morning", price: 150 },
    { emoji: "🛁", title: "Spa night set up for me", price: 200 },
    { emoji: "🥞", title: "Breakfast in bed", price: 200 },
  ] },
  { group: "Bigger wins", items: [
    { emoji: "🎳", title: "Pick the weekend activity", price: 250 },
    { emoji: "🍝", title: "Cook my favorite meal", price: 300 },
    { emoji: "🥡", title: "Takeout of my choice, your treat", price: 300 },
    { emoji: "🛋️", title: "Lazy no-plans day", price: 350 },
    { emoji: "🌹", title: "You plan a date night", price: 400 },
  ] },
  { group: "Saving up", items: [
    { emoji: "🎁", title: "Small gift under $30", price: 700 },
    { emoji: "🚗", title: "Day trip of my choice", price: 1000 },
    { emoji: "🏕️", title: "Weekend plan of my choice", price: 1250 },
  ] },
];

function openRewardForm(store, reward = null) {
  const sheet = createSheet(reward ? "Edit reward" : "New reward");
  const emoji = element("input", { type: "text", maxlength: 16, value: reward?.emoji || "🎁", "aria-label": "Emoji",
    className: "emoji-input" });
  const title = element("input", { type: "text", required: "", maxlength: 80, placeholder: "e.g. Pick dinner",
    value: reward?.title || "" });
  const price = element("input", { type: "number", required: "", min: 10, max: 100000, step: 10, inputmode: "numeric",
    value: reward?.price || 120 });
  const submit = element("button", { type: "submit", className: "button" }, reward ? "Save reward" : "Add reward");
  const streak = store.data.state?.streak ?? 0;
  const hint = element("p", { className: "muted tiny" });
  const updateHint = () => { hint.textContent = earnHint(Number(price.value), streak); };
  price.addEventListener("input", updateHint);
  updateHint();
  const form = element("form", { className: "stack" },
    element("div", { className: "row" }, emoji, element("label", { className: "grow" }, "Reward", title)),
    element("label", {}, "Price in coins", price),
    hint,
    element("p", { className: "muted tiny" }, "Tip: price everyday treats at a few days, favors at about a week, and big plans at a month or more."),
    submit);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    submit.disabled = true;
    const result = await store.mutate("save_reward", { p_reward_id: reward?.id ?? null, p_title: title.value,
      p_emoji: emoji.value, p_price: Number(price.value) }, reward ? "Reward updated." : "Reward added to the shop.");
    submit.disabled = false;
    if (result) sheet.close();
  });
  const children = [form];
  if (reward) {
    children.push(button("Remove from shop", async () => {
      if (!await confirmSheet("Remove reward?", `“${reward.title}” will no longer be for sale. Past purchases are kept.`, "Remove", { danger: true })) return;
      if (await store.mutate("archive_reward", { p_reward_id: reward.id }, "Reward removed.")) sheet.close();
    }, "button secondary danger-text"));
  } else {
    const existing = new Set(store.data.rewards.map((item) => item.title.toLowerCase()));
    children.push(element("div", { className: "ideas" },
      element("h3", {}, "Need ideas? Tap to fill in"),
      ...REWARD_IDEAS.map(({ group, items }) => element("div", { className: "idea-group" },
        element("p", { className: "muted tiny" }, group),
        element("div", { className: "chips" }, ...items.filter((item) => !existing.has(item.title.toLowerCase()))
          .map((item) => button(`${item.emoji} ${item.title} · ${item.price}`, () => {
            emoji.value = item.emoji;
            title.value = item.title;
            price.value = String(item.price);
            updateHint();
            title.focus();
          }, "chip")))))));
  }
  sheet.body.append(...children);
  sheet.open();
}

export function mountShop(container, store) {
  const balance = element("section", { className: "balance-card" });
  const powerUps = element("section", { className: "group" });
  const rewards = element("section", { className: "group" });
  const waiting = element("section", { className: "group" });
  const history = element("section", { className: "group" });
  container.replaceChildren(element("div", { className: "section-heading" }, element("h2", {}, "Shop")),
    balance, waiting, powerUps, rewards, history);

  async function buyFreeze() {
    if (!await confirmSheet("Buy a streak freeze?", `Spend ${FREEZE_PRICE} coins. A freeze is used automatically the next time you miss a day, so your streak survives.`, `Spend ${FREEZE_PRICE} coins`)) return;
    const request = getPendingRequest(`freeze:${store.user.id}`);
    await store.mutate("buy_freeze", { p_request_id: request.request }, "❄️ Streak freeze purchased.", request);
  }

  async function buyReward(reward) {
    if (!await confirmSheet(`Buy ${reward.title}?`, `Spend ${reward.price.toLocaleString()} coins. Your partner will see it under “Rewards to enjoy”.`, `Spend ${reward.price.toLocaleString()} coins`)) return;
    const request = getPendingRequest(`reward:${store.user.id}:${reward.id}`);
    await store.mutate("buy_reward", { p_reward_id: reward.id, p_request_id: request.request },
      `${reward.emoji} ${reward.title} is yours!`, request);
  }

  let ideasOpen = null;
  function ideasSection(data) {
    const existing = new Set(data.rewards.map((item) => item.title.toLowerCase()));
    const groups = REWARD_IDEAS.map(({ group, items }) => ({ group,
      items: items.filter((item) => !existing.has(item.title.toLowerCase())) })).filter((group) => group.items.length);
    if (!groups.length) return null;
    const details = element("details", { className: "more reward-ideas" },
      element("summary", {}, "💡 Reward ideas · tap to add to the shop"),
      ...groups.map(({ group, items }) => element("div", { className: "idea-group" },
        element("p", { className: "muted tiny" }, group),
        element("div", { className: "chips" }, ...items.map((item) => {
          const chip = button(`${item.emoji} ${item.title} · ${item.price}`, async () => {
            chip.disabled = true;
            const saved = await store.mutate("save_reward", { p_reward_id: null, p_title: item.title, p_emoji: item.emoji,
              p_price: item.price }, `${item.emoji} ${item.title} added to the shop. Tap ⋯ on it to change the price.`);
            if (!saved) chip.disabled = false;
          }, "chip");
          chip.setAttribute("aria-label", `Add ${item.title} to the shop for ${item.price} coins`);
          return chip;
        })))));
    details.open = ideasOpen ?? false;
    details.addEventListener("toggle", () => { ideasOpen = details.open; });
    return details;
  }

  function render(data) {
    const coins = Number(data.state.coins);
    const month = data.state.local_date.slice(0, 7);
    const earnedThisMonth = data.ledger.filter((row) => row.user_id === store.user.id && row.local_date.startsWith(month)
      && row.coin_delta > 0).reduce((sum, row) => sum + Number(row.coin_delta), 0);
    balance.replaceChildren(
      element("div", {}, element("span", { className: "muted small" }, "Your balance"),
        element("p", { className: "balance" }, `🪙 ${coins.toLocaleString()}`),
        element("span", { className: "muted tiny" }, `+${earnedThisMonth.toLocaleString()} earned this month · ❄️ ${data.state.freezes} freeze${data.state.freezes === 1 ? "" : "s"}`)),
      element("details", { className: "more" }, element("summary", {}, "How do I earn coins?"),
        element("ul", { className: "muted small" },
          element("li", {}, "Hit at least 3 of your 5 daily goals (water, steps, screen time, sleep, tasks) to keep your streak."),
          element("li", {}, "A streak day pays 10 coins + 1 per streak day (max 40): ⅓ for 3/5, ⅔ for 4/5, all of it for 5/5."),
          element("li", {}, "Every 7-day streak adds a bonus: 50, 100, 150… (max 300), scaled the same way."),
          element("li", {}, `Streak milestones add a little extra: ${STREAK_MILESTONES.map((item) => item.streak).join(", ")} days, then every 100.`),
          element("li", {}, "The day after you level up, your reward is doubled."),
          element("li", {}, "Health check-ins earn XP, not coins."))));

    const ownedBy = (purchase) => purchase.buyer === store.user.id ? "You" : store.nameFor(purchase.buyer);
    const open = data.purchases.filter((purchase) => !purchase.fulfilled_at).reverse();
    waiting.hidden = !open.length;
    waiting.replaceChildren(element("h3", { className: "group-title" }, "🎁 Rewards to enjoy"),
      element("div", { className: "list-card" }, ...open.map((purchase) =>
        element("div", { className: "row" },
          element("span", { className: "row-emoji" }, purchase.emoji),
          element("span", { className: "grow" }, element("strong", {}, purchase.title),
            element("span", { className: "muted small" }, ` · ${ownedBy(purchase)} bought this`)),
          button("Done ✓", async () => {
            if (!await confirmSheet("Mark as enjoyed?", `Mark “${purchase.title}” as done?`, "Mark done")) return;
            await store.mutate("fulfill_reward", { p_purchase_id: purchase.id }, "Enjoy! 🎉");
          }, "button small-button")))));

    if (!data.rewardsReady) {
      rewards.replaceChildren(element("h3", { className: "group-title" }, "Rewards"),
        element("div", { className: "card" }, element("p", { className: "muted small" },
          "Custom rewards need a one-time database update. Run supabase/migrations/20260101000002_lifelock_rewards.sql in the Supabase SQL Editor.")));
    } else {
      rewards.replaceChildren(
        element("div", { className: "group-head" }, element("h3", { className: "group-title" }, "Rewards"),
          button("+ Add reward", () => openRewardForm(store), "link-button")),
        data.rewards.length
          ? element("div", { className: "reward-grid" }, ...[...data.rewards].sort((a, b) => a.price - b.price).map((reward) => {
            const short = Math.max(0, reward.price - coins);
            const buy = button(short ? `${short.toLocaleString()} to go` : `Buy · ${reward.price.toLocaleString()}`,
              () => buyReward(reward), "button small-button");
            buy.disabled = short > 0;
            buy.setAttribute("aria-label", `Buy ${reward.title}`);
            return element("article", { className: "reward" },
              element("button", { type: "button", className: "icon-button reward-edit",
                "aria-label": `Edit ${reward.title}`, onClick: () => openRewardForm(store, reward) }, "⋯"),
              element("span", { className: "reward-emoji" }, reward.emoji),
              element("strong", {}, reward.title),
              element("span", { className: "muted tiny" }, `🪙 ${reward.price.toLocaleString()}`),
              element("div", { className: "progress" }, element("span", { style: `width:${Math.min(1, coins / reward.price) * 100}%` })),
              buy);
          }))
          : element("div", { className: "empty-state" },
            element("span", { className: "big-emoji" }, "🎁"),
            element("p", {}, "Create rewards you both can buy with coins, or tap an idea below to add it."),
            button("Add your own reward", () => openRewardForm(store), "button secondary")),
        ideasSection(data));
    }

    const freeze = button(`Buy · ${FREEZE_PRICE}`, buyFreeze, "button small-button");
    freeze.setAttribute("aria-label", "Buy streak freeze");
    freeze.disabled = coins < FREEZE_PRICE;
    powerUps.replaceChildren(element("h3", { className: "group-title" }, "Power-ups"),
      element("div", { className: "list-card" },
        element("div", { className: "row" }, element("span", { className: "row-emoji" }, "❄️"),
          element("span", { className: "grow" }, element("strong", {}, "Streak freeze"),
            element("span", { className: "muted small block" }, `Saves your streak on a missed day · you have ${data.state.freezes}`)),
          freeze),
        element("div", { className: "row" }, element("span", { className: "row-emoji" }, "🛡️"),
          element("span", { className: "grow" }, element("strong", {}, `Task void · ${VOID_PRICE}`),
            element("span", { className: "muted small block" }, "Skip one task for today. Use it from the ⋯ menu on a task.")))));

    const done = data.purchases.filter((purchase) => purchase.fulfilled_at).reverse();
    history.hidden = !done.length;
    history.replaceChildren(element("details", { className: "more" },
      element("summary", {}, `Past rewards (${done.length})`),
      element("div", { className: "list-card" }, ...done.slice(0, 50).map((purchase) =>
        element("div", { className: "row" }, element("span", { className: "row-emoji" }, purchase.emoji),
          element("span", { className: "grow" }, element("strong", {}, purchase.title),
            element("span", { className: "muted small block" }, `${ownedBy(purchase)} · ${purchase.local_date} · ${purchase.price.toLocaleString()} coins`)))))));
  }
  return store.subscribe((data) => {
    try { render(data); } catch (error) { store.notify(errorMessage(error), true); }
  });
}
