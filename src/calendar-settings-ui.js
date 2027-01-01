import { canWriteCalendar } from "./calendar.js";
import { confirmSheet, createSheet } from "./sheet.js";
import { button, element, errorMessage } from "./ui.js";

const FALLBACK_COLORS = ["#728aff", "#35c98f", "#ff9f43", "#b084ff", "#38b6ff", "#f5b942", "#ff7a85"];

export function calendarColor(sources, calendarId) {
  const index = sources.findIndex((source) => source.calendar_id === calendarId);
  return sources[index]?.color || FALLBACK_COLORS[Math.max(0, index) % FALLBACK_COLORS.length];
}

export function timeAgo(value, now = Date.now()) {
  if (!value) return "never";
  const minutes = Math.round((now - new Date(value).getTime()) / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

export function syncResultMessage(result) {
  if (!result) return "Calendars updated.";
  const base = result.synced ? `Updated ${result.synced} calendar${result.synced === 1 ? "" : "s"}.` : "Nothing to update from this Google account.";
  return result.skipped
    ? `${base} ${result.skipped} calendar${result.skipped === 1 ? " is" : "s are"} only visible to your partner's Google account; they update when your partner taps Update.`
    : base;
}

async function openChooser(store, calendarSync) {
  const { notify } = store;
  const sheet = createSheet("Choose calendars");
  const list = element("div", { className: "list-card" }, element("p", { className: "row muted" }, "Loading your Google calendars…"));
  const save = button("Save & sync", apply);
  save.disabled = true;
  sheet.body.append(
    element("p", { className: "muted small" }, "Checked calendars are shared with both of you in Lifelock. Birthdays, holidays, and shared calendars all work."),
    list, save);
  sheet.open();
  let calendars = [];
  try {
    calendars = await calendarSync.googleCalendars({ force: true });
  } catch (error) {
    list.replaceChildren(element("p", { className: "row danger-text" }, errorMessage(error)));
    return;
  }
  const synced = new Set(calendarSync.state.sources.map((source) => source.calendar_id));
  const sorted = [...calendars].sort((a, b) => Number(Boolean(b.primary)) - Number(Boolean(a.primary))
    || (a.summaryOverride || a.summary || "").localeCompare(b.summaryOverride || b.summary || ""));
  list.replaceChildren(...sorted.map((calendar) => {
    const input = element("input", { type: "checkbox", value: calendar.id });
    input.checked = synced.has(calendar.id);
    const dot = element("span", { className: "cal-dot" });
    dot.style.background = calendar.backgroundColor || "#728aff";
    return element("label", { className: "row checkbox-label cal-choice" }, input, dot,
      element("span", { className: "grow" }, element("strong", {}, calendar.summaryOverride || calendar.summary || calendar.id),
        element("span", { className: "muted tiny block" }, [calendar.primary ? "Your main calendar" : null,
          canWriteCalendar(calendar) ? "can add events" : "view only"].filter(Boolean).join(" · "))));
  }));
  save.disabled = false;

  async function apply() {
    const chosen = [...list.querySelectorAll("input:checked")].map((input) => input.value);
    const keptElsewhere = calendarSync.state.sources.filter((source) => !calendars.some((calendar) => calendar.id === source.calendar_id)).length;
    if (chosen.length + keptElsewhere > 20) { notify("You can sync up to 20 calendars.", true); return; }
    save.disabled = true;
    save.textContent = "Syncing…";
    try {
      await calendarSync.saveSelection(chosen);
      notify(chosen.length ? `Synced ${chosen.length} calendar${chosen.length === 1 ? "" : "s"}.` : "Calendars removed.");
      sheet.close();
    } catch (error) {
      notify(errorMessage(error), true);
      save.disabled = false;
      save.textContent = "Save & sync";
    }
  }
}

export function calendarSettingsCard(store, calendarSync) {
  const { notify } = store;
  const status = element("p", { className: "muted small", role: "status" }, "Loading calendars…");
  const list = element("div", { className: "list-card cal-sources" });
  const choose = button("Choose calendars", () => openChooser(store, calendarSync).catch((error) => notify(errorMessage(error), true)));
  const syncNow = button("⟳ Sync now", async () => {
    try { notify(syncResultMessage(await calendarSync.update())); }
    catch (error) { notify(errorMessage(error), true); }
  }, "button secondary");
  const card = element("div", { className: "card", id: "calendar-settings" },
    element("h3", {}, "📅 Calendars"), status, list,
    element("div", { className: "controls" }, choose, syncNow),
    element("p", { className: "muted tiny" },
      "Connecting asks Google for permission each session; your Google password never reaches Lifelock. Events are cached for both of you, and either of you can update the calendars your own Google account can see."));

  function render(state) {
    syncNow.disabled = state.syncing || !state.sources.length;
    choose.disabled = state.syncing;
    if (!state.loaded) { list.hidden = true; return; }
    status.textContent = state.syncing ? "Syncing…" : state.sources.length
      ? `${state.sources.length} calendar${state.sources.length === 1 ? "" : "s"} synced · ${state.events.length} event${state.events.length === 1 ? "" : "s"}`
      : "No calendars yet. Choose which Google calendars to show in Lifelock.";
    list.hidden = !state.sources.length;
    list.replaceChildren(...state.sources.map((source) => {
      const dot = element("span", { className: "cal-dot" });
      dot.style.background = calendarColor(state.sources, source.calendar_id);
      const count = state.events.filter((event) => event.calendar_id === source.calendar_id).length;
      const remove = button("Remove", async () => {
        if (!await confirmSheet("Remove calendar?", `Stop showing “${source.calendar_name}” in Lifelock for both of you? Nothing is deleted from Google.`, "Remove", { danger: true })) return;
        try { await calendarSync.remove(source.calendar_id); notify("Calendar removed."); }
        catch (error) { notify(errorMessage(error), true); }
      }, "link-button danger-text");
      return element("div", { className: "row" }, dot,
        element("span", { className: "grow" }, element("strong", {}, source.calendar_name),
          element("span", { className: "muted tiny block" },
            `${count} event${count === 1 ? "" : "s"} · synced ${timeAgo(source.synced_at)} by ${store.nameFor(source.synced_by).toLowerCase()}`)),
        remove);
    }));
  }
  const unsubscribe = calendarSync.subscribe(render);
  calendarSync.load().catch((error) => {
    status.textContent = /calendar_sources|PGRST205/.test(errorMessage(error) + (error.code || ""))
      ? "Calendars need the calendar database update (see the README)."
      : `Could not load calendars: ${errorMessage(error)}`;
  });
  return { card, dispose: unsubscribe };
}
