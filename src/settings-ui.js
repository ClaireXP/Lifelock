import { ACCENTS, currentAccent, pushAccent, saveAccent } from "./accent.js";
import { button, element, errorMessage } from "./ui.js";
import { registerPushDevice, sendTestNotification, unregisterPushDevice } from "./push.js";
import { calendarSettingsCard } from "./calendar-settings-ui.js";
import { goalSettingsCard } from "./goals-ui.js";
import { waterSettingsCard } from "./water-ui.js";
import { namesCard } from "./names-ui.js";
import { petLabel, petState, pfpContent, profilePet } from "./pets-ui.js";
import { HOME_SECTIONS, homeOrder, saveHomeOrder } from "./home-order.js";
import { clockValueToLead, leadToClockValue } from "./task-model.js";
import { isBirthday } from "./planner.js";
import { adminCard } from "./admin.js";

// Presets (minutes before) for each reminder type; stored values that aren't presets are shown too.
const TIMED_OPTIONS = [0, 5, 10, 15, 30, 60, 120, 1440];
const EVENT_OPTIONS = [0, 5, 15, 30, 60, 120, 1440, 2880, 10080];
const BIRTHDAY_OPTIONS = [0, 1440, 2880, 4320, 10080, 20160, 40320];
const DEFAULT_BIRTHDAY_LEADS = [10080, 0];

export function leadLabel(minutes, { birthday = false } = {}) {
  if (minutes === 0) return birthday ? "Day of (9 AM)" : "At the time";
  const unit = (value, word) => `${value} ${word}${value === 1 ? "" : "s"}`;
  if (minutes % 10080 === 0) return `${unit(minutes / 10080, "week")} before`;
  if (minutes % 1440 === 0) return `${unit(minutes / 1440, "day")} before`;
  if (minutes % 60 === 0) return `${minutes / 60} hr before`;
  return `${minutes} min before`;
}

function leadPicker(name, options, labelOptions) {
  const box = element("div", { className: "chips lead-picker", role: "group", "aria-label": name });
  return {
    element: box,
    set(values) {
      const all = [...new Set([...options, ...values])].sort((x, y) => x - y);
      box.replaceChildren(...all.map((minutes) => {
        const input = element("input", { type: "checkbox", value: String(minutes), "aria-label": `${name}: ${leadLabel(minutes, labelOptions)}` });
        input.checked = values.includes(minutes);
        return element("label", { className: "chip-toggle" }, input, element("span", {}, leadLabel(minutes, labelOptions)));
      }));
    },
    values: () => [...box.querySelectorAll("input:checked")].map((input) => Number(input.value)),
    set disabled(value) { box.querySelectorAll("input").forEach((input) => { input.disabled = value; }); },
  };
}

// Untimed tasks are due at 11:59 PM, so each reminder is a time of day on the due date.
function timeList() {
  const rows = element("div", { className: "time-list" });
  const add = element("button", { type: "button", className: "button secondary small" }, "+ Add a time");
  const relabel = () => [...rows.children].forEach((row, index) => {
    const input = row.querySelector("input");
    if (input) input.setAttribute("aria-label", index ? `Reminder time ${index + 1} for tasks without a time` : "Reminder time for tasks without a time");
    add.hidden = rows.children.length >= 8;
  });
  function addRow(lead) {
    const clock = leadToClockValue(lead);
    const remove = element("button", { type: "button", className: "icon-button", "aria-label": "Remove this reminder time" }, "✕");
    // Leads that aren't a time on the due day (e.g. 2 days before) are kept as-is.
    const row = clock
      ? element("div", { className: "time-row" }, element("input", { type: "time", step: 300, value: clock }), remove)
      : element("div", { className: "time-row", "data-lead": String(lead) },
        element("span", { className: "muted small" }, `${leadLabel(lead)} the end of the day`), remove);
    remove.addEventListener("click", () => { row.remove(); relabel(); });
    rows.append(row);
    relabel();
  }
  add.addEventListener("click", () => { addRow(240); rows.lastElementChild.querySelector("input")?.focus(); });
  return {
    element: element("div", { className: "stack" }, rows, add),
    set(leads) { rows.replaceChildren(); leads.forEach(addRow); relabel(); },
    values: () => [...rows.children].map((row) => row.dataset.lead != null ? Number(row.dataset.lead)
      : clockValueToLead(row.querySelector("input").value)).filter((lead) => lead != null),
    set disabled(value) { rows.querySelectorAll("input, button").forEach((input) => { input.disabled = value; }); add.disabled = value; },
  };
}

const leadsOf = (preferences, key, single, fallback) =>
  preferences[key]?.length ? [...preferences[key]] : preferences[single] != null ? [preferences[single]] : fallback;

// A list of times of day ("HH:MM") for water and steps nudges.
function clockTimes(name) {
  const rows = element("div", { className: "time-list" });
  const add = element("button", { type: "button", className: "button secondary small", "aria-label": `Add a ${name.toLowerCase()} time` }, "+ Add a time");
  const relabel = () => {
    [...rows.children].forEach((row, index) => row.querySelector("input").setAttribute("aria-label", `${name} time ${index + 1}`));
    add.hidden = rows.children.length >= 12;
  };
  function addRow(value) {
    const remove = element("button", { type: "button", className: "icon-button", "aria-label": `Remove this ${name.toLowerCase()} time` }, "✕");
    const row = element("div", { className: "time-row" }, element("input", { type: "time", step: 300, value }), remove);
    remove.addEventListener("click", () => { row.remove(); relabel(); });
    rows.append(row);
    relabel();
  }
  add.addEventListener("click", () => { addRow("12:00"); rows.lastElementChild.querySelector("input").focus(); });
  return {
    element: element("div", { className: "stack" }, rows, add),
    set(times) { rows.replaceChildren(); times.forEach((time) => addRow(String(time).slice(0, 5))); relabel(); },
    values: () => [...rows.querySelectorAll("input")].map((input) => input.value).filter(Boolean),
    set disabled(value) { rows.querySelectorAll("input, button").forEach((input) => { input.disabled = value; }); add.disabled = value; },
  };
}

export function mountSettings(container, store, calendarSync) {
  const { supabase, user, notify } = store;
  let disposed = false;
  let preferences = { user_id: user.id, enabled: false, task_lead_minutes: 60, timed_task_lead_minutes: 30, calendar_lead_minutes: 15 };
  const notificationEnabled = element("input", { type: "checkbox" });
  const taskTimes = timeList();
  const timedLeads = leadPicker("Tasks with a time", TIMED_OPTIONS);
  const calendarLeads = leadPicker("Calendar events", EVENT_OPTIONS);
  const birthdayLeads = leadPicker("Birthdays", BIRTHDAY_OPTIONS, { birthday: true });
  const birthdayFound = element("p", { className: "muted small" });
  const notificationStatus = element("p", { className: "muted small", role: "status" }, "Loading notification settings…");
  // One switch per reminder type; each type can have several reminders.
  const TYPES = [
    { key: "task_enabled", leadsKey: "task_leads", single: "task_lead_minutes", label: "Tasks without a time",
      field: "Remind me at (they're due at 11:59 PM)", picker: taskTimes, fallback: [60] },
    { key: "timed_task_enabled", leadsKey: "timed_task_leads", single: "timed_task_lead_minutes", label: "Tasks with a time",
      field: "Remind me", picker: timedLeads, fallback: [30] },
    { key: "calendar_enabled", leadsKey: "calendar_leads", single: "calendar_lead_minutes", label: "Calendar events",
      field: "Remind me", picker: calendarLeads, fallback: [15] },
    { key: "birthday_enabled", leadsKey: "birthday_leads", label: "🎂 Birthdays", picker: birthdayLeads, fallback: DEFAULT_BIRTHDAY_LEADS,
      field: "Remind me (events with \"birthday\" or \"bday\" in the name, or from Google's Birthdays calendar)", hint: birthdayFound },
    { key: "water_enabled", leadsKey: "water_times", habit: true, label: "💧 Drink water", picker: clockTimes("Water"),
      fallback: ["10:00", "13:00", "16:00", "19:00"], field: "Nudge me at (skipped once you hit today's water goal)" },
    { key: "steps_enabled", leadsKey: "steps_times", habit: true, label: "👟 Take steps", picker: clockTimes("Steps"),
      fallback: ["12:00", "17:00", "20:00"], field: "Nudge me at (skipped once you hit today's step goal)" },
    { key: "offer_enabled", toggleOnly: true, label: "📨 Task requests & replies",
      field: "Right away when your partner asks you to do a task, or accepts or declines one you asked them to do" },
    { key: "kudos_enabled", toggleOnly: true, label: "🎉 Kudos & cheers", field: "Right away when your partner sends you kudos or a cheer" },
    { key: "recap_enabled", toggleOnly: true, label: "🏆 Weekly recap", field: "Sundays at 7 PM" },
  ];
  const typeToggles = new Map(TYPES.map((type) => {
    const toggle = element("input", { type: "checkbox", className: "switch", role: "switch", "aria-label": `${type.label.replace(/^[^\p{L}]+/u, "")} ${type.toggleOnly ? "notifications" : "reminders"}` });
    toggle.checked = !type.habit;
    toggle.addEventListener("change", () => { if (type.picker) type.picker.disabled = !toggle.checked; });
    return [type.key, toggle];
  }));
  const typeRows = TYPES.map((type) => element("div", { className: "notify-type" },
    element("label", { className: "notify-type-head" }, element("strong", {}, type.label), typeToggles.get(type.key)),
    element("span", { className: "muted small" }, type.field),
    type.picker?.element || null,
    type.hint || null));
  const newColumn = /(task|timed_task|calendar|birthday|water|steps|offer|kudos|recap)_(enabled|leads|times)/;
  function showBirthdaysFound() {
    const names = new Set((calendarSync?.state?.events || []).filter(isBirthday).map((event) => event.title.trim().toLowerCase()));
    birthdayFound.textContent = names.size
      ? `Found ${names.size} birthday${names.size === 1 ? "" : "s"} in your synced calendars.`
      : "No birthdays found in your synced calendars yet.";
  }
  function showPreferences() {
    for (const type of TYPES) {
      typeToggles.get(type.key).checked = preferences[type.key] ?? !type.habit;
      if (!type.picker) continue;
      type.picker.set(type.habit ? preferences[type.leadsKey] ?? type.fallback : leadsOf(preferences, type.leadsKey, type.single, type.fallback));
      type.picker.disabled = !typeToggles.get(type.key).checked;
    }
  }
  async function savePreferences(enabled = notificationEnabled.checked) {
    const next = { user_id: user.id, enabled };
    for (const type of TYPES) {
      const on = typeToggles.get(type.key).checked;
      if (type.toggleOnly) { next[type.key] = on; continue; }
      if (type.habit) {
        const times = [...new Set(type.picker.values())].sort();
        if (on && !times.length) throw new Error(`Add at least one time for ${type.label}, or switch it off.`);
        next[type.key] = on;
        next[type.leadsKey] = times.length ? times : preferences[type.leadsKey] ?? type.fallback;
        continue;
      }
      const leads = [...new Set(type.picker.values())].sort((x, y) => y - x);
      if (leads.some((lead) => !Number.isInteger(lead) || lead < 0)) throw new Error(`Check the reminder times for ${type.label}.`);
      if (on && !leads.length) throw new Error(`Pick at least one reminder for ${type.label}, or switch it off.`);
      next[type.key] = on;
      next[type.leadsKey] = leads.length ? leads : leadsOf(preferences, type.leadsKey, type.single, type.fallback);
      if (type.single) next[type.single] = Math.min(...next[type.leadsKey]);
    }
    let { error } = await supabase.from("push_preferences").upsert(next);
    // Databases without the newer columns (push schema not rerun yet) still save one time per type when every type is on.
    if (error && newColumn.test(error.message || "")) {
      const simple = TYPES.every((type) => type.toggleOnly ? next[type.key] : type.habit ? !next[type.key] : next[type.key] && (type.single ? next[type.leadsKey].length === 1
        : String(next[type.leadsKey]) === String(DEFAULT_BIRTHDAY_LEADS)));
      if (!simple) {
        throw new Error("Several reminders, birthdays, water/step nudges and turning types off need the notification database update: rerun supabase/push/schema.sql in Supabase.");
      }
      for (const type of TYPES) { delete next[type.key]; if (type.leadsKey) delete next[type.leadsKey]; }
      ({ error } = await supabase.from("push_preferences").upsert(next));
    }
    if (error) throw error;
    preferences = { ...preferences, ...next };
    showPreferences();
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
  const timezone = element("select", { required: "", "aria-label": "Time zone" });
  const fillZones = (selected) => {
    const zones = new Set(typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []);
    for (const zone of ["UTC", Intl.DateTimeFormat().resolvedOptions().timeZone, selected]) if (zone) zones.add(zone);
    const offset = (zone) => {
      try {
        return new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "shortOffset" })
          .formatToParts(new Date()).find((part) => part.type === "timeZoneName")?.value ?? "";
      } catch { return ""; }
    };
    timezone.replaceChildren(...[...zones].sort().map((zone) => {
      const name = offset(zone);
      return element("option", { value: zone }, `${zone.replace(/_/g, " ")}${name ? ` (${name})` : ""}`);
    }));
    if (selected) timezone.value = selected;
  };
  fillZones(Intl.DateTimeFormat().resolvedOptions().timeZone);
  const timezoneStatus = element("p", { className: "muted small", role: "status" }, "Loading your time zone…");
  const timezoneSave = element("button", { className: "button", type: "submit" }, "Save time zone");
  const timezoneForm = element("form", { className: "formbox settings-form" },
    element("label", {}, "Time zone", timezone), timezoneSave);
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
    element("details", { className: "more", ontoggle: showBirthdaysFound }, element("summary", {}, "Notification types & times"),
      element("div", { className: "stack" },
        element("label", { className: "checkbox-label" }, notificationEnabled, "Enable reminders for my account"),
        ...typeRows,
        element("p", { className: "muted small" }, "A type that's off sends nothing, even for items with their own Reminder setting. Otherwise, any task or event's Reminder button can change its time or turn it off."),
        button("Save reminder settings", async () => {
          try { await savePreferences(); notify("Reminder settings saved."); }
          catch (error) { notify(errorMessage(error), true); }
        }))));
  const swatches = element("div", { className: "swatches" });
  showPreferences();
  const custom = element("input", { type: "color", value: currentAccent(), "aria-label": "Custom accent color" });
  function drawSwatches() {
    const active = currentAccent();
    swatches.replaceChildren(...ACCENTS.map(({ name, color }) => {
      const swatch = button("", () => { saveAccent(color); pushAccent(store, color); custom.value = color; drawSwatches(); }, "swatch");
      swatch.style.background = color;
      swatch.setAttribute("aria-label", `${name} accent`);
      swatch.setAttribute("aria-pressed", String(active === color));
      return swatch;
    }), element("label", { className: "swatch custom-swatch", title: "Custom color" }, custom, "+"));
  }
  custom.addEventListener("input", () => { saveAccent(custom.value); pushAccent(store, currentAccent()); drawSwatches(); });
  drawSwatches();
  const appearance = element("div", { className: "card" },
    element("h3", {}, "Accent color"),
    element("p", { className: "muted small" }, "Your partner sees it on your cards too."), swatches);
  // Home layout: move sections up or down; saved on this device.
  const orderList = element("div", { className: "list-card home-order" });
  const drawOrder = () => {
    const order = homeOrder(store.user.id);
    orderList.replaceChildren(...order.map((id, index) => {
      const label = HOME_SECTIONS.find((section) => section.id === id).label;
      const move = (delta) => {
        const next = [...order];
        [next[index], next[index + delta]] = [next[index + delta], next[index]];
        saveHomeOrder(store.user.id, next);
        drawOrder();
        orderList.querySelector(`[data-section="${id}"] [data-move="${delta}"]:not([disabled])`)?.focus();
      };
      const up = button("↑", () => move(-1), "button secondary small-button");
      const down = button("↓", () => move(1), "button secondary small-button");
      up.dataset.move = "-1";
      down.dataset.move = "1";
      up.setAttribute("aria-label", `Move ${label} up`);
      down.setAttribute("aria-label", `Move ${label} down`);
      up.disabled = index === 0;
      down.disabled = index === order.length - 1;
      return element("div", { className: "row home-order-row", "data-section": id },
        element("span", { className: "grow" }, label), up, down);
    }));
  };
  drawOrder();
  const layout = element("div", { className: "card", id: "home-layout" },
    element("h3", {}, "Home layout"),
    element("p", { className: "muted small" }, "Choose the order of the sections on Home. Saved on this device."),
    element("details", { className: "more" }, element("summary", {}, "Reorder sections"), orderList,
      button("Reset to default", () => { saveHomeOrder(store.user.id, null); drawOrder(); }, "link-button")));
  // Profile picture: an egg by default; each hatched pet unlocks as a choice.
  const pfpChoices = element("div", { className: "pfp-choices" });
  const pfpNote = element("p", { className: "muted small" });
  const picture = element("div", { className: "card", id: "picture-settings" },
    element("h3", {}, "Profile picture"), pfpNote, pfpChoices);
  function drawPicture(data) {
    if (!data.pets?.ready) { pfpNote.textContent = "Loading your pets…"; pfpChoices.replaceChildren(); return; }
    const pets = petState(store);
    const chosen = data.profiles.find((item) => item.id === store.user.id)?.picture ?? null;
    const current = profilePet(pets, chosen);
    const selected = chosen && current.emoji !== "🥚" ? chosen : null;
    pfpNote.textContent = pets.hatched.length
      ? `You're ${current.label}. Every pet you hatch unlocks here; grown pets get a ⭐ and legendary ones a 👑.`
      : "You're an egg 🥚 for now. Every pet you hatch unlocks here as a picture.";
    const choose = (speciesId, label, emoji) => {
      const pfp = profilePet(pets, speciesId);
      const choice = button("", async () => {
        if (selected === speciesId) return;
        choice.disabled = true;
        await store.mutate("set_picture", { p_species: speciesId }, `${emoji} ${label} is your profile picture now.`);
        choice.disabled = false;
      }, "pfp-choice");
      choice.append(element("span", { className: "pfp-emoji", "aria-hidden": "true" }, ...pfpContent(pfp)), element("span", { className: "tiny" }, label));
      choice.setAttribute("aria-label", `Use ${label} as your profile picture`);
      choice.setAttribute("aria-pressed", String(selected === speciesId));
      return choice;
    };
    pfpChoices.replaceChildren(choose(null, "Egg", "🥚"), ...pets.hatched.map((row) => {
      const species = pets.speciesById(row.species_id);
      return species ? choose(species.id, petLabel(species, row), species.emoji) : null;
    }).filter(Boolean));
  }
  const stopPicture = store.subscribe(drawPicture);
  const calendars = calendarSettingsCard(store, calendarSync);
  const water = waterSettingsCard(store);
  const goals = goalSettingsCard(store, { waterPanel: water });
  const names = namesCard(store);
  const admin = adminCard(store);
  container.replaceChildren(names.card, picture, appearance, layout, goals.card, calendars.card, reminders, profile, admin.card, account);
  const detectedZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (detectedZone) {
    supabase.rpc("bootstrap_profile", { p_timezone: detectedZone }).single().then(({ data, error }) => {
      if (disposed) return;
      if (error) {
        timezoneStatus.textContent = "Could not load your time zone.";
        notify(errorMessage(error), true);
        return;
      }
      fillZones(data.timezone);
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
    showPreferences();
    notificationStatus.textContent = preferences.enabled ? "Reminders are enabled for your account." : "Reminders are disabled for your account.";
  });
  return () => { disposed = true; stopPicture(); calendars.dispose(); goals.dispose(); water.dispose(); names.dispose(); admin.dispose(); };
}
