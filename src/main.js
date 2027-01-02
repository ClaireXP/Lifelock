import { createClient } from "@supabase/supabase-js";
import { applyAccent, syncAccentOnce } from "./accent.js";
import { mountCalendar } from "./calendar-ui.js";
import { createCalendarSync } from "./calendar-sync.js";
import { mountHealth } from "./health-ui.js";
import { mountHome } from "./home-ui.js";
import { petState, pfpContent, profilePet } from "./pets-ui.js";
import { mountTasks } from "./tasks-ui.js";
import { mountSettings } from "./settings-ui.js";
import { createSheet } from "./sheet.js";
import { mountShop } from "./shop-ui.js";
import { mountStats } from "./stats-ui.js";
import { createStore } from "./store.js";
import { EXPECTED_SCHEMA, loadAdminStatus, schemaProblems } from "./admin.js";
import { installErrorLog, logError } from "./error-log.js";
import { button, element, errorMessage } from "./ui.js";
import "./style.css";

installErrorLog();
applyAccent();

const root = document.querySelector("#app");
const baseUrl = new URL(import.meta.env.BASE_URL, location.origin);
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const googleClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;

if (!supabaseUrl || !supabaseKey) {
  root.replaceChildren(element("main", { className: "auth-card" },
    element("h1", {}, "Lifelock"),
    element("p", {}, "This app is not configured yet. Follow the setup instructions before signing in.")));
} else {
  const supabase = createClient(supabaseUrl, supabaseKey);
  let generation = 0;
  let mountedUserId = null;
  let cleanup = () => {};
  const notifyBox = element("div", { className: "toast", role: "status", "aria-live": "polite", hidden: "" });
  let toastTimer;
  // action: { label, run } adds a button (e.g. Undo) and keeps the toast up longer.
  function notify(message, isError = false, action = null) {
    const text = element("span", { className: "grow" }, message);
    if (action && !isError) {
      const actionButton = button(action.label, async () => {
        notifyBox.hidden = true;
        clearTimeout(toastTimer);
        try { await action.run(); } catch (error) { notify(errorMessage(error), true); }
      }, "toast-action");
      notifyBox.replaceChildren(text, actionButton);
    } else {
      notifyBox.replaceChildren(text);
    }
    notifyBox.classList.toggle("error", isError);
    notifyBox.classList.toggle("has-action", Boolean(action && !isError));
    notifyBox.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { notifyBox.hidden = true; }, action && !isError ? 10000 : 6000);
  }

  async function showSession(session) {
    if (session?.user.id === mountedUserId) return;
    const current = ++generation;
    cleanup();
    cleanup = () => {};
    mountedUserId = null;
    if (!session) {
      root.replaceChildren(element("main", { className: "auth-card" },
        element("p", { className: "eyebrow" }, "A little progress, together"),
        element("h1", {}, "Life", element("span", { className: "gold" }, "lock")),
        element("p", { className: "muted" }, "Your shared goals, calendar, and reminders in one place."),
        button("Continue with Google", async () => {
          const { error } = await supabase.auth.signInWithOAuth({
            provider: "google", options: { redirectTo: baseUrl.href },
          });
          if (error) notify(errorMessage(error), true);
        }), notifyBox));
      return;
    }

    root.replaceChildren(element("main", { className: "auth-card" }, "Checking access…"), notifyBox);
    const { data: member, error } = await supabase.rpc("is_member");
    if (current !== generation) return;
    if (error || !member) {
      root.replaceChildren(element("main", { className: "auth-card" },
        element("h1", {}, "Access unavailable"),
        element("p", { className: "muted" }, error
          ? `Could not check access: ${errorMessage(error)}`
          : "This Google account has not been approved for this app."),
        button("Sign out", async () => {
          const result = await supabase.auth.signOut();
          if (result.error) notify(errorMessage(result.error), true);
        }, "button secondary")), notifyBox);
      return;
    }

    const tabs = [
      { id: "home", label: "Home", icon: "🏠" },
      { id: "tasks", label: "Tasks", icon: "✅" },
      { id: "calendar", label: "Calendar", icon: "📅" },
      { id: "shop", label: "Shop", icon: "🛍️" },
    ];
    const panels = Object.fromEntries(tabs.map((tab, index) =>
      [tab.id, element("section", { className: "panel", id: `${tab.id}-panel`, hidden: index ? "" : null })]));
    let currentTab = "home";
    const navButtons = tabs.map((tab) => {
      const navButton = element("button", { type: "button", className: "nav-button", "aria-label": tab.label,
        onClick: () => goTo(tab.id) },
      element("span", { className: "nav-icon", "aria-hidden": "true" }, tab.icon),
      element("span", { className: "nav-label", "aria-hidden": "true" }, tab.label));
      navButton.dataset.tab = tab.id;
      return navButton;
    });
    function goTo(id) {
      if (id === "stats") { statsSheet.open(); stats.show(); return; }
      currentTab = id;
      for (const tab of tabs) panels[tab.id].hidden = tab.id !== id;
      navButtons.forEach((item) => item.setAttribute("aria-current", item.dataset.tab === id ? "page" : "false"));
      window.scrollTo({ top: 0 });
    }
    navButtons[0].setAttribute("aria-current", "page");

    const name = session.user.user_metadata?.full_name || session.user.email || "You";
    const initialsOf = (value) => value.split(/[\s@.]+/).filter(Boolean).slice(0, 2).map((part) => [...part][0].toUpperCase()).join("");
    const initials = initialsOf(name);
    const settingsSheet = createSheet("Settings", { persistent: true });
    const checkInSheet = createSheet("Daily check-in", { persistent: true });
    const statsSheet = createSheet("Stats", { persistent: true, page: true });
    const store = createStore(supabase, session.user, notify);
    const calendarSync = createCalendarSync(supabase, googleClientId, notify);
    function openSettings(sectionId) {
      settingsSheet.open();
      const section = sectionId && settingsSheet.body.querySelector(`#${sectionId}`);
      if (section) {
        section.querySelector("details")?.setAttribute("open", "");
        setTimeout(() => section.scrollIntoView({ behavior: "smooth", block: "start" }), 150);
      }
    }
    store.openSettings = openSettings;
    store.openCheckIn = checkInSheet.open;
    const avatar = element("button", { type: "button", className: "avatar", "aria-label": "Settings",
      onClick: settingsSheet.open }, initials || "⚙");
    // Shown to everyone when the database is behind this version of the app.
    const schemaBanner = element("button", { type: "button", className: "schema-banner", hidden: "",
      onClick: () => openSettings("admin-settings") });
    loadAdminStatus(supabase).then((status) => {
      const problems = schemaProblems(status);
      if (current !== generation || !problems.length) return;
      const pushOnly = status && (status.schema_version ?? 0) >= EXPECTED_SCHEMA;
      schemaBanner.replaceChildren(element("strong", {}, pushOnly ? "⚠️ Notifications need a database update. " : "⚠️ The database needs an update. "),
        element("span", {}, `${problems.join(" ")} Until then ${pushOnly ? "some notification types may not send" : "some features may not work"}. Tap for details.`));
      schemaBanner.hidden = false;
    }).catch(() => {});
    root.replaceChildren(
      element("header", { className: "app-header" },
        element("h1", {}, "Life", element("span", { className: "accent-text" }, "lock")),
        avatar),
      schemaBanner,
      element("main", { className: "app-main" }, ...Object.values(panels)),
      element("nav", { className: "bottom-nav", "aria-label": "Main navigation" }, ...navButtons),
      notifyBox,
    );
    const home = mountHome(panels.home, store, { goTo, openCheckIn: checkInSheet.open, calendarSync });
    const stats = mountStats(statsSheet.body, store, () => statsSheet.dialog.open);
    const cleanups = [
      home.dispose,
      stats.dispose,
      mountTasks(panels.tasks, store),
      mountShop(panels.shop, store),
      mountHealth(checkInSheet.body, store, home.setCheckIn),
      mountCalendar(panels.calendar, store, calendarSync, { openSettings }),
      mountSettings(settingsSheet.body, store, calendarSync),
      store.subscribe((data) => {
        // Profile picture: the pet picked in Settings (an egg by default); initials until pets load.
        const mine = data.profiles.find((profile) => profile.id === store.user.id);
        const pfp = data.pets?.ready ? profilePet(petState(store), mine?.picture) : null;
        avatar.replaceChildren(...(pfp ? pfpContent(pfp) : [initialsOf(store.myName() || name) || "⚙"]));
        avatar.classList.toggle("pet-pfp", Boolean(pfp));
        avatar.title = pfp ? `Your picture: ${pfp.label}` : "";
      }),
      store.subscribe(syncAccentOnce(store)),
      store.dispose,
      calendarSync.dispose,
      () => { settingsSheet.dialog.remove(); checkInSheet.dialog.remove(); statsSheet.dialog.remove(); },
    ];
    cleanup = () => cleanups.forEach((dispose) => dispose?.());
    mountedUserId = session.user.id;
    store.start().catch((error) => { logError("load", error); notify(`Could not load your data: ${errorMessage(error)}`, true); });
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register(new URL("sw.js", baseUrl), { scope: baseUrl.pathname })
        .catch((registrationError) => notify(`Could not enable app notifications: ${errorMessage(registrationError)}`, true));
    }
  }

  supabase.auth.onAuthStateChange((event, session) => {
    // Supabase auth callbacks must return before using the client again.
    if (event === "INITIAL_SESSION" || event === "SIGNED_IN" || event === "SIGNED_OUT") {
      setTimeout(() => {
        showSession(session).catch((error) => notify(`Unable to open app: ${errorMessage(error)}`, true));
      }, 0);
    }
  });
}
