import { ACCENTS, currentAccent, saveAccent } from "./accent.js";
import { button, element, errorMessage } from "./ui.js";
import { registerPushDevice, sendTestNotification, unregisterPushDevice } from "./push.js";
import { calendarSettingsCard } from "./calendar-settings-ui.js";
import { goalSettingsCard } from "./goals-ui.js";
import { waterSettingsCard } from "./water-ui.js";
import { namesCard } from "./names-ui.js";
import { clockLabel, clockValueToLead, leadToClockValue } from "./task-model.js";

export function mountSettings(container, store, calendarSync) {
  const { supabase, user, notify } = store;
  let disposed = false;
  let preferences = { user_id: user.id, enabled: false, task_lead_minutes: 60, timed_task_lead_minutes: 30, calendar_lead_minutes: 15 };
  const notificationEnabled = element("input", { type: "checkbox" });
  const taskAt = element("input", { type: "time", step: 300, value: "23:00", "aria-label": "Reminder time for tasks without a time" });
  const taskAtHint = element("span", { className: "muted small" });
  const timedLead = element("input", { type: "number", min: 0, max: 10080, step: 1, value: 30 });
  const calendarLead = element("input", { type: "number", min: 0, max: 10080, step: 1, value: 15 });
  const notificationStatus = element("p", { className: "muted small", role: "status" }, "Loading notification settings…");
  // One switch per reminder type; each type keeps its own timing.
  const TYPES = [
    { key: "task_enabled", label: "Tasks without a time", field: "Remind me at", input: taskAt, hint: taskAtHint },
    { key: "timed_task_enabled", label: "Tasks with a time", field: "Minutes before", input: timedLead },
    { key: "calendar_enabled", label: "Calendar events", field: "Minutes before", input: calendarLead },
  ];
  const typeToggles = new Map(TYPES.map((type) => {
    const toggle = element("input", { type: "checkbox", className: "switch", role: "switch", "aria-label": `${type.label} reminders` });
    toggle.checked = true;
    toggle.addEventListener("change", () => { type.input.disabled = !toggle.checked; });
    if (!type.input.hasAttribute("aria-label")) type.input.setAttribute("aria-label", `${type.label}: minutes before`);
    return [type.key, toggle];
  }));
  const typeRows = TYPES.map((type) => element("div", { className: "notify-type" },
    element("label", { className: "notify-type-head" }, element("strong", {}, type.label), typeToggles.get(type.key)),
    element("label", { className: "muted small" }, type.field, type.input),
    type.hint || null));
  const missingTypeColumn = (error) => /(task|timed_task|calendar)_enabled/.test(error?.message || "");

  function showTaskAt() {
    const lead = preferences.task_lead_minutes;
    taskAt.value = leadToClockValue(lead);
    taskAtHint.textContent = taskAt.value ? `Due at 11:59 PM, so you'll be reminded at ${clockLabel(taskAt.value)}.`
      : `Currently ${lead} minutes before the end of the day. Pick a time to change it.`;
  }
  async function savePreferences(enabled = notificationEnabled.checked) {
    // A blank clock keeps a stored lead that can't be shown as a time of day (e.g. 2 days before).
    const taskMinutes = taskAt.value ? clockValueToLead(taskAt.value) : preferences.task_lead_minutes;
    const timedMinutes = Number(timedLead.value);
    const calendarMinutes = Number(calendarLead.value);
    const valid = (minutes) => Number.isInteger(minutes) && minutes >= 0 && minutes <= 10080;
    if (!timedLead.value || !calendarLead.value || !valid(taskMinutes) || !valid(timedMinutes) || !valid(calendarMinutes)) {
      throw new Error("Pick a reminder time, and use whole minutes between 0 and 10080.");
    }
    const next = { user_id: user.id, enabled, task_lead_minutes: taskMinutes, timed_task_lead_minutes: timedMinutes,
      calendar_lead_minutes: calendarMinutes };
    for (const type of TYPES) next[type.key] = typeToggles.get(type.key).checked;
    let { error } = await supabase.from("push_preferences").upsert(next);
    // Databases without the per-type columns (push schema not rerun yet) still save times when every type is on.
    if (error && missingTypeColumn(error)) {
      if (TYPES.some((type) => !next[type.key])) {
        throw new Error("Turning off one type needs the notification database update: rerun supabase/push/schema.sql in Supabase.");
      }
      for (const type of TYPES) delete next[type.key];
      ({ error } = await supabase.from("push_preferences").upsert(next));
    }
    if (error) throw error;
    preferences = next;
    showTaskAt();
    notificationEnabled.checked = enabled;
    notificationStatus.textContent = enabled ? "Reminders are enabled for your account." : "Reminders are disabled for your account.";
  }

  const account = element("div", { className: "card" },
    element("h3", {}, "Account"),
    element("p", { className: "muted small" }, user.email || "Signed in with Google"),
    button("Sign out", async () => {
      try {
        await unregisterPushDevice(supabase);
        const { error } = await supabase.auth.signOut();
        if (error) throw error;
      } catch (error) { notify(errorMessage(error), true); }
    }, "button secondary"));
  const timezone = element("input", { type: "text", required: "", placeholder: "America/Los_Angeles" });
  const timezoneStatus = element("p", { className: "muted small", role: "status" }, "Loading your time zone…");
  const timezoneSave = element("button", { className: "button", type: "submit" }, "Save time zone");
  const timezoneForm = element("form", { className: "formbox settings-form" },
    element("label", {}, "IANA time zone", timezone), timezoneSave);
  timezoneForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    timezoneSave.disabled = true;
    try {
      const { error } = await supabase.rpc("set_timezone", { p_timezone: timezone.value.trim() });
      if (error) throw error;
      timezoneStatus.textContent = `Your deadlines use ${timezone.value.trim()}.`;
      window.dispatchEvent(new Event("lifelock:refresh"));
      notify("Time zone updated.");
    } catch (error) { notify(errorMessage(error), true); }
    finally { timezoneSave.disabled = false; }
  });
  const profile = element("div", { className: "card", id: "profile-settings" },
    element("h3", {}, "Time zone"), timezoneStatus,
    element("details", { className: "more" }, element("summary", {}, "Change time zone"),
      element("p", { className: "muted small" }, "Deadlines and streaks use this zone. It can be changed when the old and new zones are on the same local date."),
      timezoneForm));
  const reminders = element("div", { className: "card", id: "notification-settings" },
    element("h3", {}, "Notifications"),
    element("p", { className: "muted small" },
      "On iPhone, add Lifelock to your Home Screen first, then enable notifications here."),
    notificationStatus,
    element("div", { className: "controls" },
      button("Enable on this device", async () => {
        try {
          await registerPushDevice(supabase, user.id, import.meta.env.VITE_VAPID_PUBLIC_KEY);
          await savePreferences(true);
          notify("This device is registered for reminders.");
        } catch (error) { notify(errorMessage(error), true); }
      }),
      button("Disable on this device", async () => {
        try { await unregisterPushDevice(supabase); notify("Notifications disabled on this device."); }
        catch (error) { notify(errorMessage(error), true); }
      }, "button secondary"),
      button("Send test", async () => {
        try {
          notify(await sendTestNotification(supabase));
        } catch (error) { notify(errorMessage(error), true); }
      }, "button secondary")),
    element("details", { className: "more" }, element("summary", {}, "Notification types & times"),
      element("div", { className: "stack" },
        element("label", { className: "checkbox-label" }, notificationEnabled, "Enable reminders for my account"),
        ...typeRows,
        element("p", { className: "muted small" }, "A type that's off sends nothing, even for items with their own Reminder setting. Otherwise, any task or event's Reminder button can change its time or turn it off."),
        button("Save reminder settings", async () => {
          try { await savePreferences(); notify("Reminder settings saved."); }
          catch (error) { notify(errorMessage(error), true); }
        }))));
  const swatches = element("div", { className: "swatches" });
  const custom = element("input", { type: "color", value: currentAccent(), "aria-label": "Custom accent color" });
  function drawSwatches() {
    const active = currentAccent();
    swatches.replaceChildren(...ACCENTS.map(({ name, color }) => {
      const swatch = button("", () => { saveAccent(color); custom.value = color; drawSwatches(); }, "swatch");
      swatch.style.background = color;
      swatch.setAttribute("aria-label", `${name} accent`);
      swatch.setAttribute("aria-pressed", String(active === color));
      return swatch;
    }), element("label", { className: "swatch custom-swatch", title: "Custom color" }, custom, "+"));
  }
  custom.addEventListener("input", () => { saveAccent(custom.value); drawSwatches(); });
  drawSwatches();
  const appearance = element("div", { className: "card" },
    element("h3", {}, "Accent color"),
    element("p", { className: "muted small" }, "Saved on this device."), swatches);
  const calendars = calendarSettingsCard(store, calendarSync);
  const goals = goalSettingsCard(store);
  const water = waterSettingsCard(store);
  const names = namesCard(store);
  container.replaceChildren(names.card, appearance, goals.card, water, calendars.card, reminders, profile, account);
  const detectedZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (detectedZone) {
    supabase.rpc("bootstrap_profile", { p_timezone: detectedZone }).single().then(({ data, error }) => {
      if (disposed) return;
      if (error) {
        timezoneStatus.textContent = "Could not load your time zone.";
        notify(errorMessage(error), true);
        return;
      }
      timezone.value = data.timezone;
      timezoneStatus.textContent = `Your deadlines use ${data.timezone}.`;
    });
  } else {
    timezoneStatus.textContent = "Could not detect your time zone.";
    notify("Could not detect your time zone.", true);
  }
  supabase.from("push_preferences").select("*").eq("user_id", user.id).maybeSingle().then(({ data, error }) => {
    if (disposed) return;
    if (error) {
      notificationStatus.textContent = "Could not load notification settings.";
      notify(errorMessage(error), true);
      return;
    }
    preferences = data || preferences;
    notificationEnabled.checked = preferences.enabled;
    timedLead.value = String(preferences.timed_task_lead_minutes ?? 30);
    for (const type of TYPES) {
      typeToggles.get(type.key).checked = preferences[type.key] ?? true;
      type.input.disabled = !typeToggles.get(type.key).checked;
    }
    showTaskAt();
    calendarLead.value = String(preferences.calendar_lead_minutes);
    notificationStatus.textContent = preferences.enabled ? "Reminders are enabled for your account." : "Reminders are disabled for your account.";
  });
  return () => { disposed = true; calendars.dispose(); goals.dispose(); water.dispose(); names.dispose(); };
}
