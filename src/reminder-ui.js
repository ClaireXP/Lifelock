import { button, element, errorMessage } from "./ui.js";

export function reminderControl(supabase, userId, source, notify) {
  const panel = element("div", { className: "reminder-panel", hidden: "" });
  const trigger = button("Reminder", open, "button secondary");
  const wrapper = element("div", { className: "reminder-control" }, trigger, panel);

  async function open() {
    if (!panel.hidden) { panel.hidden = true; return; }
    panel.hidden = false;
    panel.replaceChildren(element("p", { className: "muted small" }, "Loading reminder settings…"));
    try {
      let query = supabase.from("push_sources").select("source_key").eq("kind", source.kind);
      if (source.kind === "task") query = query.eq("task_id", source.taskId);
      else query = query.eq("calendar_id", source.calendarId).eq("event_id", source.eventId);
      const { data: item, error: sourceError } = await query.maybeSingle();
      if (sourceError) throw sourceError;
      if (!item) {
        panel.replaceChildren(element("p", { className: "muted small" },
          "Reminder settings will be available after the next scheduler update. Try again shortly."));
        return;
      }
      const { data: setting, error: settingError } = await supabase.from("push_source_settings")
        .select("enabled,lead_minutes").eq("user_id", userId).eq("source_key", item.source_key).maybeSingle();
      if (settingError) throw settingError;
      const enabled = element("input", { type: "checkbox" });
      enabled.checked = setting?.enabled ?? true;
      const lead = element("input", { type: "number", min: 0, max: 10080, step: 1,
        placeholder: "Use my default", "aria-label": "Minutes before reminder" });
      lead.value = setting?.lead_minutes == null ? "" : String(setting.lead_minutes);
      const save = element("button", { type: "submit", className: "button" }, "Save reminder");
      const form = element("form", { className: "formbox" },
        element("label", { className: "checkbox-label" }, enabled, "Remind me"),
        element("label", {}, "Minutes before (blank uses your default)", lead),
        element("p", { className: "muted small" }, source.kind === "task"
          ? "Task deadlines are at 11:59:59 PM in your saved time zone."
          : "All-day events use 9:00 AM in your saved time zone."),
        element("div", { className: "controls" }, save, button("Close", () => { panel.hidden = true; }, "button secondary")));
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const minutes = lead.value === "" ? null : Number(lead.value);
        if (minutes !== null && (!Number.isInteger(minutes) || minutes < 0 || minutes > 10080)) {
          notify("Reminder time must be between 0 and 10080 minutes.", true);
          return;
        }
        save.disabled = true;
        try {
          const { error } = await supabase.from("push_source_settings").upsert({
            user_id: userId, source_key: item.source_key, enabled: enabled.checked, lead_minutes: minutes,
          }, { onConflict: "user_id,source_key" });
          if (error) throw error;
          notify("Reminder setting saved.");
          panel.hidden = true;
        } catch (error) { notify(errorMessage(error), true); }
        finally { save.disabled = false; }
      });
      panel.replaceChildren(form);
    } catch (error) {
      panel.replaceChildren(element("p", { className: "muted small" }, "Could not load reminder settings."));
      notify(errorMessage(error), true);
    }
  }
  return wrapper;
}
