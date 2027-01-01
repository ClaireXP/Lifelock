import { ACCENTS, currentAccent, saveAccent } from "./accent.js";
import { button, element, errorMessage } from "./ui.js";
import { registerPushDevice, unregisterPushDevice } from "./push.js";
import { calendarSettingsCard } from "./calendar-settings-ui.js";
import { goalSettingsCard } from "./goals-ui.js";
import { waterSettingsCard } from "./water-ui.js";

export function mountSettings(container, store, calendarSync) {
  const { supabase, user, notify } = store;
  let disposed = false;
  let preferences = { user_id: user.id, enabled: false, task_lead_minutes: 60, calendar_lead_minutes: 15 };
  const notificationEnabled = element("input", { type: "checkbox" });
  const taskLead = element("input", { type: "number", min: 0, max: 10080, step: 1, value: 60 });
  const calendarLead = element("input", { type: "number", min: 0, max: 10080, step: 1, value: 15 });
  const notificationStatus = element("p", { className: "muted small", role: "status" }, "Loading notification settings…");

  async function savePreferences(enabled = notificationEnabled.checked) {
    const taskMinutes = Number(taskLead.value);
    const calendarMinutes = Number(calendarLead.value);
    if (!taskLead.value || !calendarLead.value || !Number.isInteger(taskMinutes) || !Number.isInteger(calendarMinutes)
      || taskMinutes < 0 || taskMinutes > 10080 || calendarMinutes < 0 || calendarMinutes > 10080) {
      throw new Error("Reminder times must be whole minutes between 0 and 10080.");
    }
    const next = { user_id: user.id, enabled, task_lead_minutes: taskMinutes, calendar_lead_minutes: calendarMinutes };
    const { error } = await supabase.from("push_preferences").upsert(next);
    if (error) throw error;
    preferences = next;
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
          const { data, error } = await supabase.functions.invoke("push-test", { method: "POST" });
          if (error) throw error;
          if (data.failed) throw new Error(`Test accepted by ${data.sent} device(s), but failed for ${data.failed}.`);
          notify(data.sent ? `Test accepted by ${data.sent} device(s).` : "No registered devices received the test.");
        } catch (error) { notify(errorMessage(error), true); }
      }, "button secondary")),
    element("details", { className: "more" }, element("summary", {}, "Reminder timing"),
      element("div", { className: "stack" },
        element("label", { className: "checkbox-label" }, notificationEnabled, "Enable reminders for my account"),
        element("label", {}, "Default task reminder (minutes before)", taskLead),
        element("label", {}, "Default calendar reminder (minutes before)", calendarLead),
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
  container.replaceChildren(appearance, goals.card, water, calendars.card, reminders, profile, account);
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
    taskLead.value = String(preferences.task_lead_minutes);
    calendarLead.value = String(preferences.calendar_lead_minutes);
    notificationStatus.textContent = preferences.enabled ? "Reminders are enabled for your account." : "Reminders are disabled for your account.";
  });
  return () => { disposed = true; calendars.dispose(); goals.dispose(); water.dispose(); };
}
