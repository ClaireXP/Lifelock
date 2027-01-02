import { element } from "./ui.js";

const WEEKDAY = new Intl.DateTimeFormat(undefined, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

export function offerWhen(task) {
  if (task.kind === "daily") return "every day";
  if (task.kind === "weekly") return "once a week";
  if (task.kind === "x_per_week") return `${task.target}× a week`;
  return task.due_date ? `due ${WEEKDAY.format(new Date(`${task.due_date}T00:00:00Z`))}` : "one time";
}

// Offers that are still open: the task exists and hasn't been deleted.
const live = (offer) => offer.task && !offer.task.deleted_at;

export function offerLists(data, userId) {
  if (!data.offersReady) return { incoming: [], waiting: [], declined: [] };
  return {
    incoming: data.offers.filter((offer) => offer.user_id === userId && offer.status === "pending" && live(offer)),
    waiting: data.offers.filter((offer) => offer.offered_by === userId && offer.user_id !== userId && offer.status === "pending" && live(offer)),
    declined: data.offers.filter((offer) => offer.offered_by === userId && offer.status === "declined"),
  };
}

// Home card: accept or decline tasks your partner gave you, and see the ones you sent.
export function offersCard(store) {
  const node = element("section", { className: "group offers" });

  function render(data) {
    const me = store.user.id;
    const { incoming, waiting, declined } = offerLists(data, me);
    node.hidden = !incoming.length && !waiting.length && !declined.length;
    if (node.hidden) { node.replaceChildren(); return; }
    const others = (offer) => data.assignments.filter((row) => row.task_id === offer.task_id && row.user_id !== me)
      .map((row) => store.nameFor(row.user_id));
    const respond = (offer, accept) => async (event) => {
      event.currentTarget.closest(".row").querySelectorAll("button").forEach((item) => { item.disabled = true; });
      const title = offer.task.title;
      const done = await store.mutate("respond_task_offer", { p_task_id: offer.task_id, p_accept: accept },
        accept ? `✅ “${title}” is on your list.` : `Declined “${title}”. ${store.nameFor(offer.offered_by)} will see it.`);
      if (done === null) render(store.data);
    };
    node.replaceChildren(...[
      element("h3", { className: "group-title" }, "📨 Task requests"),
      incoming.length ? element("div", { className: "list-card" }, ...incoming.map((offer) => {
        const along = others(offer);
        return element("div", { className: "row offer-row" },
          element("span", { className: "row-emoji", "aria-hidden": "true" }, "📨"),
          element("span", { className: "grow" },
            element("strong", {}, offer.task.title),
            element("span", { className: "muted small" },
              ` · from ${store.nameFor(offer.offered_by)}, ${offerWhen(offer.task)}${along.length ? ` · with ${along.join(" & ")}` : ""}`)),
          element("span", { className: "offer-actions" },
            element("button", { type: "button", className: "button small-button", "aria-label": `Accept ${offer.task.title}`,
              onClick: respond(offer, true) }, "✓ Accept"),
            element("button", { type: "button", className: "button secondary small-button", "aria-label": `Decline ${offer.task.title}`,
              onClick: respond(offer, false) }, "Decline")));
      })) : null,
      waiting.length || declined.length ? element("div", { className: "list-card" },
        ...waiting.map((offer) => element("div", { className: "row" },
          element("span", { className: "row-emoji", "aria-hidden": "true" }, "⏳"),
          element("span", { className: "grow" }, element("strong", {}, offer.task.title),
            element("span", { className: "muted small" }, ` · waiting for ${store.nameFor(offer.user_id)} to accept`)))),
        ...declined.map((offer) => element("div", { className: "row" },
          element("span", { className: "row-emoji", "aria-hidden": "true" }, "🙅"),
          element("span", { className: "grow" },
            element("strong", {}, `${store.nameFor(offer.user_id)} declined “${offer.task?.title ?? "a task"}”`),
            offer.task?.deleted_at ? element("span", { className: "muted small" }, " · nobody else was on it, so it was removed") : null),
          element("button", { type: "button", className: "button secondary small-button",
            "aria-label": `Dismiss: ${store.nameFor(offer.user_id)} declined ${offer.task?.title ?? "a task"}`,
            onClick: (event) => {
              event.currentTarget.disabled = true;
              store.mutate("dismiss_task_offer", { p_task_id: offer.task_id, p_user: offer.user_id });
            } }, "OK")))) : null,
    ].filter(Boolean));
  }

  const unsubscribe = store.subscribe(render);
  return { node, dispose: unsubscribe };
}
