const API = "https://www.googleapis.com/calendar/v3";
export const EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events";
export const CALENDAR_SCOPES = [
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  EVENTS_SCOPE,
].join(" ");

export function canWriteCalendar(calendar) {
  return calendar?.accessRole === "owner" || calendar?.accessRole === "writer";
}

function nextDate(date) {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + 1)).toISOString().slice(0, 10);
}

export function buildEventBody({ title, date, allDay, startTime, endTime, yearly, notes, timeZone }) {
  const summary = String(title || "").trim();
  if (!summary) throw new Error("Enter an event title.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || "")) throw new Error("Choose a date.");
  const body = { summary: summary.slice(0, 300) };
  const description = String(notes || "").trim();
  if (description) body.description = description.slice(0, 2000);
  if (allDay) {
    body.start = { date };
    body.end = { date: nextDate(date) };
  } else {
    if (!/^\d{2}:\d{2}$/.test(startTime || "") || !/^\d{2}:\d{2}$/.test(endTime || "")) {
      throw new Error("Choose a start and end time.");
    }
    if (endTime <= startTime) throw new Error("The end time must be after the start time.");
    body.start = { dateTime: `${date}T${startTime}:00`, timeZone };
    body.end = { dateTime: `${date}T${endTime}:00`, timeZone };
  }
  if (yearly) body.recurrence = ["RRULE:FREQ=YEARLY"];
  return body;
}

export async function createEvent(calendarId, body, accessToken, fetcher = fetch) {
  const response = await fetcher(`${API}/calendars/${encodeURIComponent(calendarId)}/events`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(response.status === 401
      ? "Calendar permission expired. Connect Google Calendar again."
      : response.status === 403
        ? "Your Google account cannot add events to this calendar."
        : `Could not add the event (${response.status}).`);
  }
  return response.json();
}

async function getPages(path, params, accessToken, fetcher = fetch) {
  const items = [];
  let pageToken;
  do {
    const url = new URL(`${API}${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    if (pageToken) url.searchParams.set("pageToken", pageToken);
    const response = await fetcher(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!response.ok) {
      throw new Error(response.status === 401
        ? "Calendar permission expired. Connect Google Calendar again."
        : `Google Calendar request failed (${response.status}).`);
    }
    const page = await response.json();
    items.push(...(page.items || []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return items;
}

export async function listCalendars(accessToken, fetcher) {
  return getPages("/users/me/calendarList", { maxResults: "250" }, accessToken, fetcher);
}

export async function listEvents(calendarId, accessToken, now = new Date(), fetcher) {
  const start = new Date(now.getTime() - 30 * 86400000);
  const end = new Date(now.getTime() + 366 * 86400000);
  const items = await getPages(`/calendars/${encodeURIComponent(calendarId)}/events`, {
    maxResults: "250",
    singleEvents: "true",
    orderBy: "startTime",
    timeMin: start.toISOString(),
    timeMax: end.toISOString(),
  }, accessToken, fetcher);
  return items.filter((event) => event.status !== "cancelled" && event.start && event.end)
    .map((event) => ({
      event_id: event.id,
      title: (event.summary || "(Untitled event)").slice(0, 300),
      start_at: event.start.dateTime || null,
      end_at: event.end.dateTime || null,
      start_date: event.start.date || null,
      end_date: event.end.date || null,
    }));
}

async function readPages(supabase, table, orderColumns) {
  const rows = [];
  for (let offset = 0; ; offset += 1000) {
    let query = supabase.from(table).select("*");
    for (const column of orderColumns) query = query.order(column);
    const page = await query.range(offset, offset + 999);
    if (page.error) throw page.error;
    rows.push(...page.data);
    if (page.data.length < 1000) return rows;
  }
}

const sourceVersion = (sources) => sources.map((source) => `${source.calendar_id}@${source.synced_at}`).join("|");

// Reads all synced calendars, retrying if a sync lands between reading the sources and their events.
export async function readSavedCalendar(supabase) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const before = await readPages(supabase, "calendar_sources", ["calendar_id"]);
    const events = await readPages(supabase, "calendar_events", ["calendar_id", "event_id"]);
    const after = await readPages(supabase, "calendar_sources", ["calendar_id"]);
    if (sourceVersion(before) === sourceVersion(after)) return { sources: after, events };
  }
  throw new Error("The shared calendar changed while loading. Please try again.");
}

export function formatEventTime(event, locale = undefined) {
  if (event.start_date) {
    const [year, month, day] = event.start_date.split("-").map(Number);
    return `${new Date(year, month - 1, day).toLocaleDateString(locale, {
      weekday: "short", month: "short", day: "numeric",
    })} · All day`;
  }
  return new Date(event.start_at).toLocaleString(locale, {
    weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
}
