import { buildEventBody, canWriteCalendar, createEvent } from "./calendar.js";
import { calendarColor, syncResultMessage, timeAgo } from "./calendar-settings-ui.js";
import { hiddenCountdowns, markedNotBirthday } from "./countdown-hide.js";
import { addDays } from "./health.js";
import {
  dateAt, dayOutcome, eventsOn, formatClock, isAllDay, isBirthday, layoutTimed, localDay, monthMatrix, progressOf,
  relativeDays, segmentOn, shiftMonth, tasksOn, weekDays,
} from "./planner.js";
import { reminderControl } from "./reminder-ui.js";
import { createSheet } from "./sheet.js";
import { taskStatus } from "./task-model.js";
import { completionToggle, openTaskActions, openTaskForm, taskLabel } from "./tasks-ui.js";
import { button, element, errorMessage } from "./ui.js";
import { ring } from "./water-ui.js";

const VIEW_KEY = "lifelock:calendar-view";
const FILTER_KEY = "lifelock:calendar-filter";
const EVENT_CALENDAR_KEY = "lifelock:event-calendar";
const VIEWS = [["day", "Day"], ["week", "Week"], ["month", "Month"], ["list", "List"]];
const FILTERS = [["all", "All"], ["events", "Events"], ["tasks", "Tasks"]];
const HOUR_PX = 48;
const BIRTHDAY_COLOR = "#ff6b9a";
const OUTCOME_COLORS = { rewarded: "var(--good)", missed: "var(--bad)", frozen: "#7cc7ff", preserved: "var(--muted)", pending: "var(--gold)" };
const OUTCOME_LABELS = { rewarded: "Streak day ✓", missed: "Missed day", frozen: "Saved by a freeze ❄️", preserved: "Rest day", pending: "Waiting for check-in 📝" };

const fmt = (day, options) => dateAt(day).toLocaleDateString(undefined, options);
const clock = (date) => date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const hhmm = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;

function eventTimeText(event) {
  if (isAllDay(event)) {
    const last = addDays(event.end_date || addDays(event.start_date, 1), -1);
    return last === event.start_date ? "All day"
      : `All day · ${fmt(event.start_date, { month: "short", day: "numeric" })} – ${fmt(last, { month: "short", day: "numeric" })}`;
  }
  const start = new Date(event.start_at);
  const end = new Date(event.end_at);
  if (localDay(start) === localDay(end)) return `${clock(start)} – ${clock(end)}`;
  const part = (value) => `${value.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${clock(value)}`;
  return `${part(start)} – ${part(end)}`;
}

function readChoice(key, options, fallback) {
  const saved = localStorage.getItem(key);
  return options.some(([id]) => id === saved) ? saved : fallback;
}

export function mountCalendar(container, store, calendarSync, { openSettings }) {
  let view = readChoice(VIEW_KEY, VIEWS, "month");
  let filter = readChoice(FILTER_KEY, FILTERS, "all");
  let cursor = null;
  let selected = null;
  let lastScrollKey = null;

  const title = element("h2", { className: "cal-title" });
  const updated = element("span", { className: "muted tiny", role: "status" });
  const updateButton = button("⟳ Update", runUpdate, "button secondary small-button");
  const viewSwitch = element("div", { className: "segmented", "aria-label": "Calendar view" });
  const filterSwitch = element("div", { className: "chips cal-filters", "aria-label": "Show" });
  const body = element("div", { className: "cal-body" });
  const prev = button("‹", () => move(-1), "icon-button cal-nav");
  prev.setAttribute("aria-label", "Previous");
  const next = button("›", () => move(1), "icon-button cal-nav");
  next.setAttribute("aria-label", "Next");
  const todayButton = button("Today", () => { cursor = selected = today(); render(); }, "button secondary small-button");
  const fab = element("button", { type: "button", className: "fab", "aria-label": "Add to calendar",
    onClick: () => openAddSheet() }, "+");

  container.replaceChildren(
    element("div", { className: "cal-toolbar" },
      element("div", { className: "cal-head" }, title, element("div", { className: "cal-head-actions" }, todayButton, prev, next)),
      element("div", { className: "cal-subhead" }, updated, updateButton),
      viewSwitch, filterSwitch),
    body, fab);

  const today = () => store.data.state?.local_date || localDay();
  const showEvents = () => filter !== "tasks";
  const showTasks = () => filter !== "events";
  const events = () => showEvents() ? calendarSync.state.events : [];
  const tasksFor = (day) => showTasks() && store.data.state ? tasksOn(store.data, store.user.id, day, today()) : [];
  const birthday = (event) => isBirthday(event) && !markedNotBirthday(hiddenCountdowns(store.user.id), event);
  const colorFor = (event) => birthday(event) ? BIRTHDAY_COLOR : calendarColor(calendarSync.state.sources, event.calendar_id);
  const calendarName = (event) => calendarSync.state.sources.find((source) => source.calendar_id === event.calendar_id)?.calendar_name || "Calendar";
  const displayTitle = (event) => birthday(event) ? `🎂 ${event.title}` : event.title;

  function setView(next, day = cursor) {
    view = next;
    localStorage.setItem(VIEW_KEY, next);
    cursor = selected = day;
    render();
  }

  function move(delta) {
    if (view === "month") {
      cursor = shiftMonth(cursor, delta);
      selected = cursor.slice(0, 7) === today().slice(0, 7) ? today() : `${cursor.slice(0, 7)}-01`;
    } else {
      cursor = selected = addDays(cursor, delta * (view === "day" ? 1 : view === "week" ? 7 : 30));
    }
    render();
  }

  function render() {
    if (!cursor) cursor = selected = today();
    viewSwitch.replaceChildren(...VIEWS.map(([id, label]) => {
      const choice = button(label, () => setView(id, selected || cursor), "segment");
      choice.setAttribute("aria-pressed", String(view === id));
      return choice;
    }));
    filterSwitch.replaceChildren(...FILTERS.map(([id, label]) => {
      const choice = button(label, () => { filter = id; localStorage.setItem(FILTER_KEY, id); render(); }, "chip filter-chip");
      choice.setAttribute("aria-pressed", String(filter === id));
      return choice;
    }));
    const state = calendarSync.state;
    updateButton.disabled = state.syncing;
    updateButton.textContent = state.syncing ? "Updating…" : "⟳ Update";
    const newest = state.sources.map((source) => source.synced_at).sort().at(-1);
    if (state.loaded) {
      updated.textContent = state.sources.length
        ? `${state.sources.length} calendar${state.sources.length === 1 ? "" : "s"} · updated ${timeAgo(newest)}`
        : "No calendars synced";
    }
    title.textContent = view === "month" ? fmt(cursor, { month: "long", year: "numeric" })
      : view === "week" ? weekTitle(weekDays(cursor))
        : view === "day" ? fmt(cursor, { weekday: "long", month: "long", day: "numeric" })
          : `From ${fmt(cursor, { month: "short", day: "numeric" })}`;
    todayButton.disabled = cursor === today() && selected === today();
    const previousScroll = body.querySelector(".tg-scroll")?.scrollTop;
    const content = view === "month" ? monthView() : view === "week" ? weekView() : view === "day" ? dayView() : listView();
    const notice = state.loaded && !state.sources.length && showEvents()
      ? element("div", { className: "cal-notice" },
        element("span", {}, "📅 Show birthdays and events from Google Calendar."),
        button("Set up calendars ›", () => openSettings("calendar-settings"), "link-button"))
      : null;
    body.replaceChildren(...[notice, content].filter(Boolean));
    const scroller = body.querySelector(".tg-scroll");
    if (scroller) {
      const key = `${view}:${cursor}`;
      if (key === lastScrollKey && previousScroll != null) scroller.scrollTop = previousScroll;
      else {
        const now = new Date();
        const visible = view === "week" ? weekDays(cursor) : [cursor];
        const anchor = visible.includes(localDay(now)) ? Math.max(0, now.getHours() * 60 + now.getMinutes() - 90) : 7 * 60;
        requestAnimationFrame(() => { scroller.scrollTop = (anchor / 60) * HOUR_PX; });
      }
      lastScrollKey = key;
    }
  }

  function weekTitle(days) {
    const [first, last] = [days[0], days[6]];
    return first.slice(0, 7) === last.slice(0, 7)
      ? `${fmt(first, { month: "long", day: "numeric" })} – ${fmt(last, { day: "numeric" })}`
      : `${fmt(first, { month: "short", day: "numeric" })} – ${fmt(last, { month: "short", day: "numeric" })}`;
  }

  // Daily-task progress ring; past days are colored by how the day settled.
  function dayRing(day, size) {
    const { done, total } = progressOf(tasksFor(day));
    if (!total || day > today()) return null;
    const outcome = day < today() ? dayOutcome(store.data.dayResults, store.user.id, day) : null;
    const color = outcome ? OUTCOME_COLORS[outcome] : done === total ? "var(--good)" : "var(--accent)";
    return ring(done / total, { size, stroke: 3, color, track: "transparent" });
  }

  function taskPill(item) {
    return element("span", { className: `ev-pill task-pill${item.done ? " done" : ""}` },
      item.done ? "✓ " : "○ ", item.time != null ? `${formatClock(item.time)} ` : "", item.title);
  }

  function eventPill(event, interactive = false) {
    const pill = element(interactive ? "button" : "span", {
      className: "ev-pill", type: interactive ? "button" : null,
      onClick: interactive ? (clickEvent) => { clickEvent.stopPropagation(); openEvent(event); } : null,
    }, displayTitle(event));
    pill.style.setProperty("--ev", colorFor(event));
    return pill;
  }

  function monthView() {
    const month = cursor.slice(0, 7);
    const weeks = monthMatrix(cursor);
    const all = events();
    const grid = element("div", { className: "month-grid" },
      ...weeks[0].map((day) => element("div", { className: "month-dow" }, fmt(day, { weekday: "narrow" }))),
      ...weeks.flat().map((day) => {
        const dayEvents = eventsOn(all, day);
        const dayTasks = tasksFor(day).filter((item) => item.kind !== "daily");
        const pills = [...dayEvents.map(eventPill), ...dayTasks.map(taskPill)];
        const classes = ["month-cell", day.slice(0, 7) !== month && "outside", day === today() && "today",
          day === selected && "selected", day < today() && "past"].filter(Boolean).join(" ");
        return element("button", { type: "button", className: classes,
          "aria-label": `${fmt(day, { weekday: "long", month: "long", day: "numeric" })}: ${dayEvents.length} events, ${dayTasks.length} tasks`,
          "aria-pressed": String(day === selected),
          onClick: () => { selected = day; if (day.slice(0, 7) !== month) cursor = day; render(); },
          onDblclick: () => setView("day", day) },
        element("span", { className: "month-num" }, dayRing(day, 26), element("span", {}, String(Number(day.slice(8))))),
        ...pills.slice(0, 2),
        pills.length > 2 ? element("span", { className: "more-pill" }, `+${pills.length - 2}`) : null);
      }));
    return element("div", { className: "stack" }, swipeable(grid), agenda(selected || cursor));
  }

  function agenda(day) {
    const dayEvents = eventsOn(events(), day);
    const items = tasksFor(day);
    const { done, total } = progressOf(items);
    const outcome = day < today() ? dayOutcome(store.data.dayResults, store.user.id, day) : null;
    const rows = [...items.map(taskItemRow), ...dayEvents.map((event) => eventRow(event, day))];
    return element("section", { className: "group agenda" },
      element("div", { className: "group-head" },
        element("h3", { className: "group-title" }, `${relativeDays(day, today())} · ${fmt(day, { weekday: "short", month: "short", day: "numeric" })}`),
        element("span", { className: "muted small" },
          [outcome && OUTCOME_LABELS[outcome], total ? `${done}/${total} tasks` : null].filter(Boolean).join(" · "))),
      rows.length ? element("div", { className: "list-card" }, ...rows)
        : element("div", { className: "empty-state compact" },
          element("p", {}, day < today() ? "Nothing recorded for this day." : "Nothing planned. Enjoy it! 🌿"),
          day >= today() ? button("+ Add something", () => openAddSheet(day), "link-button") : null),
      element("button", { type: "button", className: "link-button", onClick: () => setView("day", day) }, "Open day view ›"));
  }

  function taskItemRow(item) {
    if (item.live && item.task) {
      const status = taskStatus(item.task, store.user.id, today(), store.data.completions, store.data.voids);
      return element("article", { className: `task${status.completed ? " done" : ""}` },
        completionToggle(store, item.task, status),
        element("button", { type: "button", className: "task-body link-body", onClick: () => openTaskActions(store, item.task) },
          element("strong", {}, item.title),
          element("span", { className: "muted small" }, taskLabel(store, item.task, status))));
    }
    const icon = item.voided ? "🛡️" : item.done ? "✅" : item.task ? "○" : "✖️";
    const at = item.time != null ? ` · ${formatClock(item.time)}` : "";
    const meta = item.voided ? "Voided" : item.kind === "daily" ? `Daily${at}` : item.kind === "once" ? `One-time${at}`
      : `${item.count ?? 0}/${item.target} this week · due Sunday`;
    return element(item.task ? "button" : "div", {
      className: `task static-task${item.done ? " done" : ""}`, type: item.task ? "button" : null,
      onClick: item.task ? () => openTaskActions(store, item.task) : null,
    },
    element("span", { className: "static-check", "aria-hidden": "true" }, icon),
    element("span", { className: "task-body" }, element("strong", {}, item.title), element("span", { className: "muted small" }, meta)));
  }

  function eventRow(event, day) {
    const startsToday = isAllDay(event) || localDay(new Date(event.start_at)) === day;
    const row = element("button", { type: "button", className: "event-row", onClick: () => openEvent(event) },
      element("span", { className: "event-bar" }),
      element("span", { className: "event-when" }, isAllDay(event) ? "All day" : startsToday ? clock(new Date(event.start_at)) : "cont."),
      element("span", { className: "grow" },
        element("strong", {}, displayTitle(event)),
        element("span", { className: "muted tiny block" }, `${eventTimeText(event)} · ${calendarName(event)}`)));
    row.style.setProperty("--ev", colorFor(event));
    return row;
  }

  function timeGrid(days) {
    const all = events();
    const now = new Date();
    const columns = days.map((day) => {
      const timed = [
        ...eventsOn(all, day).filter((event) => !isAllDay(event)).map((event) => ({ ...segmentOn(event, day), event })),
        ...tasksFor(day).filter((item) => item.time != null).map((item) => ({ start: item.time, end: Math.min(1440, item.time + 30), item })),
      ];
      const column = element("div", { className: `tg-col${day === today() ? " today" : ""}` });
      column.addEventListener("click", (clickEvent) => {
        if (clickEvent.target !== column || day < today()) return;
        openEventForm(day, Math.min(23 * 60, Math.floor((clickEvent.offsetY / HOUR_PX) * 2) * 30));
      });
      for (const slot of layoutTimed(timed)) {
        const height = Math.max(20, ((slot.end - slot.start) / 60) * HOUR_PX - 2);
        const block = slot.item
          ? element("button", { type: "button", className: `tg-event tg-task${slot.item.done ? " done" : ""}${height < 36 ? " short" : ""}`,
            "aria-label": `Task: ${slot.item.title} at ${formatClock(slot.item.time)}${slot.item.done ? ", done" : ""}`,
            onClick: () => { if (slot.item.task) openTaskActions(store, slot.item.task); } },
          element("strong", {}, `${slot.item.done ? "✓" : "○"} ${slot.item.title}`),
          height >= 36 ? element("span", {}, formatClock(slot.item.time)) : null)
          : element("button", { type: "button", className: `tg-event${height < 36 ? " short" : ""}`,
            onClick: () => openEvent(slot.event) },
          element("strong", {}, displayTitle(slot.event)),
          height >= 36 ? element("span", {}, eventTimeText(slot.event)) : null);
        block.style.cssText = `top:${(slot.start / 60) * HOUR_PX}px;height:${height}px;`
          + `left:calc(${(slot.column / slot.columns) * 100}% + 1px);width:calc(${100 / slot.columns}% - 2px)`;
        if (slot.event) block.style.setProperty("--ev", colorFor(slot.event));
        column.append(block);
      }
      if (day === localDay(now)) {
        const line = element("div", { className: "now-line" });
        line.style.top = `${((now.getHours() * 60 + now.getMinutes()) / 60) * HOUR_PX}px`;
        column.append(line);
      }
      return column;
    });
    const gutter = element("div", { className: "tg-gutter" }, ...Array.from({ length: 23 }, (_, index) => {
      const label = element("span", {}, formatClock((index + 1) * 60));
      label.style.top = `${(index + 1) * HOUR_PX}px`;
      return label;
    }));
    const cols = element("div", { className: "tg-cols" }, ...columns);
    cols.style.gridTemplateColumns = `repeat(${days.length}, minmax(0, 1fr))`;
    const inner = element("div", { className: "tg-inner" }, gutter, cols);
    inner.style.height = `${24 * HOUR_PX}px`;
    inner.style.setProperty("--hour", `${HOUR_PX}px`);
    return element("div", { className: "tg-scroll" }, inner);
  }

  function allDayLane(days) {
    const all = events();
    const cells = days.map((day) => element("div", { className: "allday-cell" },
      ...eventsOn(all, day).filter(isAllDay).map((event) => eventPill(event, true)),
      ...tasksFor(day).filter((item) => item.kind !== "daily" && item.time == null).map(taskPill)));
    if (!cells.some((cell) => cell.childElementCount)) return null;
    const lane = element("div", { className: "allday-cells" }, ...cells);
    lane.style.gridTemplateColumns = `repeat(${days.length}, minmax(0, 1fr))`;
    return element("div", { className: "allday-lane" }, element("span", { className: "gutter-label" }, "all day"), lane);
  }

  function weekView() {
    const days = weekDays(cursor);
    const header = element("div", { className: "week-days" }, ...days.map((day) => element("button", {
      type: "button", className: `week-day${day === today() ? " today" : ""}`, onClick: () => setView("day", day),
      "aria-label": `Open ${fmt(day, { weekday: "long", month: "long", day: "numeric" })}`,
    },
    element("span", { className: "tiny muted" }, fmt(day, { weekday: "short" })),
    element("span", { className: "day-num" }, dayRing(day, 30), element("strong", {}, String(Number(day.slice(8))))))));
    header.style.gridTemplateColumns = "repeat(7, minmax(0, 1fr))";
    return swipeable(element("div", { className: "week-view" },
      element("div", { className: "week-head" }, element("span", { className: "gutter-label" }), header),
      allDayLane(days), timeGrid(days)));
  }

  function dayView() {
    const strip = element("div", { className: "week-strip" }, ...weekDays(cursor).map((day) => element("button", {
      type: "button", className: `strip-day${day === cursor ? " selected" : ""}${day === today() ? " today" : ""}`,
      onClick: () => { cursor = selected = day; render(); },
    },
    element("span", { className: "tiny" }, fmt(day, { weekday: "narrow" })),
    element("span", { className: "day-num" }, dayRing(day, 32), element("strong", {}, String(Number(day.slice(8))))))));
    const allItems = showTasks() && store.data.state
      ? tasksOn(store.data, store.user.id, cursor, today(), { everyDay: true }) : [];
    const weekly = allItems.filter((item) => item.kind === "weekly" || item.kind === "x_per_week");
    const items = allItems.filter((item) => !weekly.includes(item));
    const { done, total } = progressOf(items);
    const weekProgress = progressOf(weekly);
    const allDay = eventsOn(events(), cursor).filter(isAllDay);
    return element("div", { className: "stack" }, swipeable(strip),
      showTasks() ? element("section", { className: "group" },
        element("div", { className: "group-head" }, element("h3", { className: "group-title" }, "Tasks"),
          element("span", { className: "muted small" }, total ? `${done} of ${total} done` : "")),
        items.length ? element("div", { className: "list-card" }, ...items.map(taskItemRow))
          : element("p", { className: "muted small" }, cursor < today() ? "No tasks recorded." : "No tasks for this day.")) : null,
      showEvents() ? element("section", { className: "group", "data-group": "schedule" },
        element("h3", { className: "group-title" }, "Schedule"),
        allDay.length ? element("div", { className: "list-card" }, ...allDay.map((event) => eventRow(event, cursor))) : null) : null,
      // Weekly tasks sit between the schedule's all-day items and the hour-by-hour calendar.
      showTasks() && weekly.length ? element("section", { className: "group", "data-group": "week" },
        element("div", { className: "group-head" }, element("h3", { className: "group-title" }, "This week"),
          element("span", { className: "muted small" }, `${weekProgress.done} of ${weekProgress.total} finished`)),
        element("div", { className: "list-card" }, ...weekly.map(taskItemRow))) : null,
      showEvents() ? element("div", { className: "day-grid", "data-group": "calendar" }, timeGrid([cursor])) : null);
  }

  function listView() {
    const all = events();
    const sections = [];
    for (let offset = 0; offset < 60; offset++) {
      const day = addDays(cursor, offset);
      const dayEvents = eventsOn(all, day).filter((event) => offset === 0
        || (isAllDay(event) ? event.start_date === day : localDay(new Date(event.start_at)) === day));
      const items = tasksFor(day).filter((item) => item.kind !== "daily" || day === today());
      if (!dayEvents.length && !items.length) continue;
      sections.push(element("section", { className: `group${day === today() ? " is-today" : ""}` },
        element("div", { className: "group-head" },
          element("h3", { className: "group-title" }, fmt(day, { weekday: "long", month: "short", day: "numeric" })),
          element("span", { className: "muted small" }, relativeDays(day, today()))),
        element("div", { className: "list-card" }, ...items.map(taskItemRow), ...dayEvents.map((event) => eventRow(event, day)))));
    }
    if (!sections.length) {
      sections.push(element("div", { className: "empty-state" }, element("span", { className: "big-emoji" }, "🗓️"),
        element("p", {}, "Nothing in the next 60 days.")));
    }
    return element("div", { className: "stack" }, ...sections,
      button("Show the next 60 days ›", () => { cursor = selected = addDays(cursor, 60); render(); window.scrollTo({ top: 0 }); }, "link-button"));
  }

  function swipeable(node) {
    let start = null;
    node.addEventListener("touchstart", (event) => { start = { x: event.touches[0].clientX, y: event.touches[0].clientY }; }, { passive: true });
    node.addEventListener("touchend", (event) => {
      if (!start) return;
      const dx = event.changedTouches[0].clientX - start.x;
      const dy = event.changedTouches[0].clientY - start.y;
      start = null;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) move(dx < 0 ? 1 : -1);
    });
    return node;
  }

  function openEvent(event) {
    const sheet = createSheet(displayTitle(event));
    const startDay = isAllDay(event) ? event.start_date : localDay(new Date(event.start_at));
    const dot = element("span", { className: "cal-dot" });
    dot.style.background = colorFor(event);
    sheet.body.append(
      element("div", { className: "event-detail" },
        element("p", { className: "event-detail-date" }, fmt(startDay, { weekday: "long", month: "long", day: "numeric", year: "numeric" })),
        element("p", {}, eventTimeText(event)),
        element("p", { className: "muted small" }, dot, ` ${calendarName(event)} · ${relativeDays(startDay, today())}`)),
      reminderControl(store.supabase, store.user.id, { kind: "calendar", calendarId: event.calendar_id, eventId: event.event_id }, store.notify),
      element("p", { className: "muted tiny" }, "To change or delete this event, edit it in Google Calendar, then tap ⟳ Update."));
    sheet.open();
  }

  function openAddSheet(day = null) {
    const date = day || (selected && selected >= today() ? selected : today());
    const sheet = createSheet(`Add to ${fmt(date, { weekday: "short", month: "short", day: "numeric" })}`);
    sheet.body.append(element("div", { className: "action-list" },
      button("📅  Event in Google Calendar", () => { sheet.close(); openEventForm(date); }, "action-row"),
      button("✅  One-time task", () => { sheet.close(); openTaskForm(store, null, { kind: "once", dueDate: date }); }, "action-row"),
      button("🔁  Repeating task", () => { sheet.close(); openTaskForm(store, null, { kind: "daily" }); }, "action-row")));
    sheet.open();
  }

  function openEventForm(date, minutes = null) {
    const sheet = createSheet("New event");
    const calendarSelect = element("select", {});
    const eventTitle = element("input", { type: "text", required: "", maxlength: 300, placeholder: "e.g. Mom's birthday" });
    const eventDate = element("input", { type: "date", required: "", value: date });
    const allDay = element("input", { type: "checkbox" });
    allDay.checked = minutes === null;
    const start = minutes ?? 18 * 60;
    const startTime = element("input", { type: "time", value: hhmm(start) });
    const endTime = element("input", { type: "time", value: hhmm(Math.min(23 * 60 + 59, start + 60)) });
    const yearly = element("input", { type: "checkbox" });
    const notes = element("textarea", { maxlength: 2000, rows: 2, placeholder: "Optional" });
    const times = element("div", { className: "controls stretch" },
      element("label", {}, "Starts", startTime), element("label", {}, "Ends", endTime));
    times.hidden = allDay.checked;
    allDay.addEventListener("change", () => { times.hidden = allDay.checked; });
    yearly.addEventListener("change", () => { yearly.dataset.touched = "1"; });
    eventTitle.addEventListener("input", () => {
      if (isBirthday({ title: eventTitle.value }) && !yearly.dataset.touched) {
        yearly.checked = true;
        allDay.checked = true;
        times.hidden = true;
      }
    });
    const submit = element("button", { type: "submit", className: "button" }, "Add to Google Calendar");
    const fields = element("fieldset", { className: "stack" },
      element("label", {}, "Title", eventTitle),
      element("label", {}, "Calendar", calendarSelect),
      element("label", {}, "Date", eventDate),
      element("label", { className: "checkbox-label" }, allDay, "All day"), times,
      element("label", { className: "checkbox-label" }, yearly, "Repeats every year (birthdays, anniversaries)"),
      element("label", {}, "Notes", notes),
      submit);
    fields.disabled = true;
    const form = element("form", { className: "stack" }, fields);
    const hint = element("p", { className: "muted small" }, "Loading your calendars…");

    async function loadCalendars() {
      const google = await calendarSync.googleCalendars();
      const synced = new Set(calendarSync.state.sources.map((source) => source.calendar_id));
      const writable = google.filter((calendar) => canWriteCalendar(calendar) && synced.has(calendar.id));
      if (!writable.length) {
        hint.textContent = "None of your synced calendars can be edited by this Google account. Add one in Settings → Calendars.";
        return;
      }
      calendarSelect.replaceChildren(...writable.map((calendar) =>
        element("option", { value: calendar.id }, calendar.summaryOverride || calendar.summary || calendar.id)));
      const remembered = localStorage.getItem(EVENT_CALENDAR_KEY);
      calendarSelect.value = writable.some((calendar) => calendar.id === remembered) ? remembered
        : (writable.find((calendar) => calendar.primary) || writable[0]).id;
      hint.textContent = "Saved to Google Calendar and shown here for both of you.";
      fields.disabled = false;
      eventTitle.focus();
    }

    form.addEventListener("submit", async (submitEvent) => {
      submitEvent.preventDefault();
      submit.disabled = true;
      try {
        const body = buildEventBody({ title: eventTitle.value, date: eventDate.value, allDay: allDay.checked,
          startTime: startTime.value, endTime: endTime.value, yearly: yearly.checked, notes: notes.value,
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
        await createEvent(calendarSelect.value, body, calendarSync.token || await calendarSync.ensureToken());
        localStorage.setItem(EVENT_CALENDAR_KEY, calendarSelect.value);
        store.notify("Event added to Google Calendar.");
        sheet.close();
        calendarSync.update({ silent: true }).catch((error) => store.notify(`Added, but updating failed: ${errorMessage(error)}`, true));
      } catch (error) {
        store.notify(errorMessage(error), true);
      } finally {
        submit.disabled = false;
      }
    });

    const fail = (error) => { hint.textContent = errorMessage(error); };
    if (calendarSync.token) {
      sheet.body.append(hint, form);
      loadCalendars().catch(fail);
    } else {
      hint.textContent = "Connect Google Calendar to add events.";
      const connect = button("Connect Google Calendar", () => {
        calendarSync.ensureToken().then(() => { connect.remove(); hint.textContent = "Loading your calendars…"; return loadCalendars(); })
          .catch(fail);
      });
      sheet.body.append(hint, connect, form);
    }
    sheet.open();
  }

  async function runUpdate() {
    if (!calendarSync.state.sources.length) { openSettings("calendar-settings"); return; }
    try { store.notify(syncResultMessage(await calendarSync.update())); }
    catch (error) { store.notify(errorMessage(error), true); }
  }

  updated.textContent = "Loading calendars…";
  const unsubscribeSync = calendarSync.subscribe(() => render());
  const unsubscribeStore = store.subscribe(() => render());
  calendarSync.load().catch((error) => {
    updated.textContent = /calendar_sources|PGRST205/.test(errorMessage(error) + (error.code || ""))
      ? "Calendars need their database update (see README)." : "Could not load calendars.";
  });
  const minuteTimer = setInterval(() => {
    if (!document.hidden && !container.hidden && (view === "day" || view === "week")) render();
  }, 60000);
  return () => {
    unsubscribeSync();
    unsubscribeStore();
    clearInterval(minuteTimer);
  };
}
