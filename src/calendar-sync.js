import { CALENDAR_SCOPES, listCalendars, listEvents, readSavedCalendar } from "./calendar.js";
import { errorMessage } from "./ui.js";

const AUTO_SYNC_MS = 10 * 60 * 1000;
const hexColor = (value) => /^#[0-9a-f]{6}$/i.test(value || "") ? value : null;

// Shared Google Calendar connection: Settings chooses calendars, the Calendar tab views and updates them.
export function createCalendarSync(supabase, clientId, notify) {
  const state = {
    sources: [], events: [], google: null, loaded: false, syncing: false, error: null,
    connected: false, lastUpdated: null,
  };
  const listeners = new Set();
  let token = null;
  let tokenExpires = 0;
  let tokenClient = null;
  let pendingToken = null;
  let lastAutoSync = 0;
  let disposed = false;

  const emit = () => { for (const listener of listeners) listener(state); };
  const hasToken = () => Boolean(token) && Date.now() < tokenExpires - 60000;

  function forgetToken() {
    token = null;
    state.connected = false;
  }

  function requestToken(prompt) {
    if (!clientId) return Promise.reject(new Error("Google Calendar is not configured. See the setup instructions."));
    if (!window.google?.accounts?.oauth2) {
      return Promise.reject(new Error("Google sign-in did not load. Check your connection and try again."));
    }
    if (!tokenClient) {
      tokenClient = window.google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: CALENDAR_SCOPES,
        callback: (response) => {
          const pending = pendingToken;
          pendingToken = null;
          if (response.error) { pending?.reject(new Error(`Calendar authorization failed: ${response.error}`)); return; }
          const oauth2 = window.google.accounts.oauth2;
          if (oauth2.hasGrantedAllScopes && !oauth2.hasGrantedAllScopes(response, ...CALENDAR_SCOPES.split(" "))) {
            pending?.reject(new Error("Allow both Google Calendar permissions to sync and add events."));
            return;
          }
          token = response.access_token;
          tokenExpires = Date.now() + (Number(response.expires_in) || 3600) * 1000;
          state.connected = true;
          pending?.resolve(token);
          emit();
        },
        error_callback: (error) => {
          const pending = pendingToken;
          pendingToken = null;
          pending?.reject(new Error(error.type === "popup_closed"
            ? "Google sign-in was closed before finishing."
            : `Calendar authorization failed: ${error.message || error.type}`));
        },
      });
    }
    pendingToken?.reject(new Error("Replaced by a newer sign-in request."));
    return new Promise((resolve, reject) => {
      pendingToken = { resolve, reject };
      tokenClient.requestAccessToken({ prompt });
    });
  }

  // Must be called from a tap so Safari allows Google's sign-in popup.
  async function ensureToken({ consent = false } = {}) {
    if (hasToken() && !consent) return token;
    return requestToken(consent ? "consent" : "");
  }

  async function googleCalendars({ force = false } = {}) {
    await ensureToken();
    if (!state.google || force) {
      try {
        state.google = await listCalendars(token);
      } catch (error) {
        if (/expired/.test(errorMessage(error))) forgetToken();
        throw error;
      }
      emit();
    }
    return state.google;
  }

  async function load() {
    const { sources, events } = await readSavedCalendar(supabase);
    if (disposed) return state;
    Object.assign(state, { sources, events, loaded: true, error: null });
    emit();
    return state;
  }

  async function syncCalendar(calendar) {
    const events = await listEvents(calendar.id, token);
    const { error } = await supabase.rpc("sync_calendar", {
      p_calendar_id: calendar.id,
      p_calendar_name: (calendar.summaryOverride || calendar.summary || calendar.id).slice(0, 300),
      p_color: hexColor(calendar.backgroundColor),
      p_events: events,
    });
    if (error) throw error;
  }

  async function run(work) {
    if (state.syncing) throw new Error("A calendar update is already running.");
    state.syncing = true;
    emit();
    try {
      const result = await work();
      state.lastUpdated = new Date();
      return result;
    } catch (error) {
      if (/expired/.test(errorMessage(error))) forgetToken();
      throw error;
    } finally {
      state.syncing = false;
      await load().catch((error) => { state.error = errorMessage(error); });
      emit();
    }
  }

  // Re-fetches every synced calendar this Google account can see. Returns how many were skipped.
  async function update({ silent = false } = {}) {
    if (!silent) await ensureToken();
    else if (!hasToken()) return load();
    return run(async () => {
      const available = await googleCalendars({ force: true });
      const byId = new Map(available.map((calendar) => [calendar.id, calendar]));
      const targets = state.sources.filter((source) => byId.has(source.calendar_id));
      for (const source of targets) await syncCalendar(byId.get(source.calendar_id));
      lastAutoSync = Date.now();
      return { synced: targets.length, skipped: state.sources.length - targets.length };
    });
  }

  // Applies the Settings checklist: sync checked calendars, remove unchecked ones this account can see.
  async function saveSelection(selectedIds) {
    return run(async () => {
      const available = await googleCalendars();
      const selected = new Set(selectedIds);
      for (const calendar of available.filter((item) => selected.has(item.id))) await syncCalendar(calendar);
      for (const source of state.sources) {
        if (!selected.has(source.calendar_id) && available.some((calendar) => calendar.id === source.calendar_id)) {
          const { error } = await supabase.rpc("remove_calendar", { p_calendar_id: source.calendar_id });
          if (error) throw error;
        }
      }
      lastAutoSync = Date.now();
    });
  }

  async function remove(calendarId) {
    return run(async () => {
      const { error } = await supabase.rpc("remove_calendar", { p_calendar_id: calendarId });
      if (error) throw error;
    });
  }

  function subscribe(listener) {
    listeners.add(listener);
    listener(state);
    return () => listeners.delete(listener);
  }

  function tick() {
    if (disposed || document.hidden || state.syncing) return;
    if (hasToken() && state.sources.length && Date.now() - lastAutoSync >= AUTO_SYNC_MS) {
      update({ silent: true }).catch((error) => notify(`Calendar auto-update failed: ${errorMessage(error)}`, true));
    } else {
      load().catch(() => {});
    }
  }
  const timer = setInterval(tick, 60000);
  document.addEventListener("visibilitychange", tick);

  return {
    state, subscribe, load, update, saveSelection, remove, googleCalendars, ensureToken,
    get token() { return hasToken() ? token : null; },
    dispose() {
      disposed = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", tick);
      listeners.clear();
    },
  };
}
