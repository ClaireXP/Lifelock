import { addDays } from "./health.js";
import { createSheet } from "./sheet.js";
import { button, element } from "./ui.js";

export const KUDOS_SIZES = [
  { id: "cheer", emoji: "🙌", label: "Just a cheer", xp: 0 },
  { id: "meaningful", emoji: "💛", label: "Meaningful", xp: 3 },
  { id: "medium", emoji: "👏", label: "Put in the extra effort", xp: 10 },
  { id: "big", emoji: "🏆", label: "Above and beyond", xp: 25 },
];
const NOTE_LIMIT = 280;

function dayWord(date, today) {
  return date === today ? "today" : "yesterday";
}

// Partner completions from today or yesterday that you haven't cheered yet.
export function kudosOpportunities(data, userId) {
  if (!data.kudosReady) return [];
  const today = data.state.local_date;
  const yesterday = addDays(today, -1);
  const tasks = new Map(data.tasks.map((task) => [task.id, task]));
  return data.completions
    .filter((row) => row.user_id !== userId && row.completed !== false && tasks.has(row.task_id)
      && (row.local_date === today || row.local_date === yesterday)
      && !(row.done_by || []).includes(userId)
      && !data.kudos.some((kudo) => kudo.from_user === userId && kudo.to_user === row.user_id
        && kudo.task_id === row.task_id && kudo.local_date === row.local_date))
    .map((row) => ({ task: tasks.get(row.task_id), userId: row.user_id, localDate: row.local_date }))
    .sort((a, b) => b.localDate.localeCompare(a.localDate) || a.task.title.localeCompare(b.task.title));
}

export function openKudosSheet(store, { task, userId, localDate }) {
  const name = store.nameFor(userId);
  const sheet = createSheet(`Kudos for ${name}`);
  let size = "medium";
  const sizes = element("div", { className: "kudos-sizes", role: "radiogroup", "aria-label": "How big was the effort?" });
  function drawSizes() {
    // The 0-XP cheer arrives with migration 000024 (the same one as task offers).
    const choices = KUDOS_SIZES.filter((choice) => choice.xp > 0 || store.data.offersReady);
    sizes.replaceChildren(...choices.map((choice) => {
      const option = element("button", { type: "button", className: "kudos-size", role: "radio",
        "aria-checked": String(size === choice.id), onClick: () => { size = choice.id; drawSizes(); } },
      element("span", { className: "big-emoji", "aria-hidden": "true" }, choice.emoji),
      element("strong", {}, choice.label),
      element("span", { className: "muted tiny" }, choice.xp ? `+${choice.xp} XP for ${name}` : "No XP, just love"));
      return option;
    }));
  }
  drawSizes();
  const note = element("textarea", { rows: 3, maxlength: NOTE_LIMIT, placeholder: "So proud of you! (optional)", "aria-label": "Note (optional)" });
  const count = element("span", { className: "muted tiny" }, `0/${NOTE_LIMIT}`);
  note.addEventListener("input", () => { count.textContent = `${note.value.length}/${NOTE_LIMIT}`; });
  const send = button("Send kudos", async () => {
    send.disabled = true;
    const choice = KUDOS_SIZES.find((item) => item.id === size);
    const result = await store.mutate("give_kudos", {
      p_task_id: task.id, p_to_user: userId, p_local_date: localDate, p_size: size, p_note: note.value.trim(),
    }, choice.xp ? `${choice.emoji} Kudos sent! ${name} gets +${choice.xp} XP.` : `${choice.emoji} Cheer sent to ${name}!`);
    if (result) sheet.close();
    else send.disabled = false;
  });
  sheet.body.append(
    element("p", { className: "muted small" }, `${name} finished “${task.title}” ${dayWord(localDate, store.data.state.local_date)}. How big was it?`),
    sizes,
    element("label", { className: "field" }, element("span", { className: "muted small" }, "Add a note"), note,
      element("span", { className: "field-foot" }, element("span"), count)),
    send);
  sheet.open();
}

// Home card: cheer on your partner, and see kudos you've received.
export function kudosCard(store) {
  const node = element("section", { className: "group kudos" });
  const SEEN_KEY = `lifelock:kudos-seen:${store.user.id}`;

  function announce(received) {
    const newest = received.reduce((max, kudo) => Math.max(max, Number(kudo.id)), 0);
    const seen = Number(localStorage.getItem(SEEN_KEY));
    if (localStorage.getItem(SEEN_KEY) !== null) {
      for (const kudo of received.filter((item) => Number(item.id) > seen)) {
        const task = store.data.tasks.find((item) => item.id === kudo.task_id);
        store.notify(`💌 ${store.nameFor(kudo.from_user)} sent ${kudo.xp > 0 ? "kudos" : "a cheer"}${task ? ` for “${task.title}”` : ""}!${kudo.xp > 0 ? ` +${kudo.xp} XP` : ""}${kudo.note ? ` · “${kudo.note}”` : ""}`);
      }
    }
    if (newest > seen || localStorage.getItem(SEEN_KEY) === null) localStorage.setItem(SEEN_KEY, String(newest));
  }

  function render(data) {
    if (!data.kudosReady || !data.profiles.some((profile) => profile.id !== store.user.id)) {
      node.hidden = true;
      return;
    }
    const today = data.state.local_date;
    const received = data.kudos.filter((kudo) => kudo.to_user === store.user.id);
    announce(received);
    const open = kudosOpportunities(data, store.user.id);
    const recent = received.filter((kudo) => kudo.created_at.slice(0, 10) >= addDays(today, -2))
      .sort((a, b) => Number(b.id) - Number(a.id)).slice(0, 5);
    node.hidden = !open.length && !recent.length;
    const taskTitle = (id) => data.tasks.find((task) => task.id === id)?.title ?? "a task";
    node.replaceChildren(...[
      element("h3", { className: "group-title" }, "🎉 Kudos"),
      open.length ? element("div", { className: "list-card" }, ...open.map((item) =>
        element("div", { className: "row" },
          element("span", { className: "row-emoji", "aria-hidden": "true" }, "✅"),
          element("span", { className: "grow" }, element("strong", {}, item.task.title),
            element("span", { className: "muted small" }, ` · ${store.nameFor(item.userId)}, ${dayWord(item.localDate, today)}`)),
          element("button", { type: "button", className: "button small-button",
            "aria-label": `Give kudos for ${item.task.title}`, onClick: () => openKudosSheet(store, item) }, "👏 Kudos")))) : null,
      recent.length ? element("div", { className: "list-card" }, ...recent.map((kudo) =>
        element("div", { className: "row kudos-received" },
          element("span", { className: "row-emoji", "aria-hidden": "true" }, KUDOS_SIZES.find((choice) => choice.id === kudo.size)?.emoji ?? "👏"),
          element("span", { className: "grow" },
            element("strong", {}, `${store.nameFor(kudo.from_user)} cheered “${taskTitle(kudo.task_id)}”`),
            kudo.xp > 0 ? element("span", { className: "muted small" }, ` · +${kudo.xp} XP`) : null,
            kudo.note ? element("span", { className: "kudos-note" }, kudo.note) : null)))) : null,
    ].filter(Boolean));
  }

  const unsubscribe = store.subscribe(render);
  return { node, dispose: unsubscribe };
}
