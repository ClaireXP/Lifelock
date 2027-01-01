import test from "node:test";
import assert from "node:assert/strict";
import {
  buildEventBody, createEvent, formatEventTime, listCalendars, listEvents, readSavedCalendar,
} from "../src/calendar.js";

test("yearly all-day events end on the next day, including across month and year ends", () => {
  assert.deepEqual(buildEventBody({ title: " Mom's birthday ", date: "2027-12-31", allDay: true, yearly: true }), {
    summary: "Mom's birthday", start: { date: "2027-12-31" }, end: { date: "2028-01-01" },
    recurrence: ["RRULE:FREQ=YEARLY"],
  });
  assert.equal(buildEventBody({ title: "Leap", date: "2028-02-28", allDay: true }).end.date, "2028-02-29");
});

test("timed events use the local time zone and reject invalid input", () => {
  assert.deepEqual(buildEventBody({
    title: "Dinner", date: "2027-03-14", allDay: false, startTime: "18:00", endTime: "19:30",
    notes: " Bring cake ", timeZone: "America/Los_Angeles",
  }), {
    summary: "Dinner", description: "Bring cake",
    start: { dateTime: "2027-03-14T18:00:00", timeZone: "America/Los_Angeles" },
    end: { dateTime: "2027-03-14T19:30:00", timeZone: "America/Los_Angeles" },
  });
  assert.throws(() => buildEventBody({ title: " ", date: "2027-03-14", allDay: true }), /title/);
  assert.throws(() => buildEventBody({ title: "A", date: "", allDay: true }), /date/);
  assert.throws(() => buildEventBody({
    title: "A", date: "2027-03-14", allDay: false, startTime: "19:00", endTime: "18:00",
  }), /after the start/);
});

test("creating an event posts to the selected calendar and explains permission errors", async () => {
  let call;
  const created = await createEvent("a/b@example.com", { summary: "X" }, "token", async (url, options) => {
    call = { url, options };
    return { ok: true, json: async () => ({ id: "new" }) };
  });
  assert.equal(created.id, "new");
  assert.equal(call.url, "https://www.googleapis.com/calendar/v3/calendars/a%2Fb%40example.com/events");
  assert.equal(call.options.method, "POST");
  assert.equal(call.options.headers.Authorization, "Bearer token");
  assert.deepEqual(JSON.parse(call.options.body), { summary: "X" });
  await assert.rejects(createEvent("c", {}, "t", async () => ({ ok: false, status: 403 })), /cannot add events/);
});

test("calendar list follows pages and sends the token in the header", async () => {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url: String(url), options });
    return { ok: true, json: async () => calls.length === 1
      ? { items: [{ id: "first" }], nextPageToken: "next" }
      : { items: [{ id: "second" }] } };
  };
  assert.deepEqual((await listCalendars("secret", fetcher)).map((item) => item.id), ["first", "second"]);
  assert.equal(calls[0].options.headers.Authorization, "Bearer secret");
  assert.equal(new URL(calls[1].url).searchParams.get("pageToken"), "next");
  assert.equal(calls[0].url.includes("secret"), false);
});

test("event sync expands recurring instances and preserves all-day dates", async () => {
  let calledUrl;
  const fetcher = async (url) => {
    calledUrl = url;
    return { ok: true, json: async () => ({ items: [
      { id: "birthday", summary: "Birthday", start: { date: "2027-01-02" }, end: { date: "2027-01-03" } },
      { id: "cancelled", status: "cancelled" },
    ] }) };
  };
  const events = await listEvents("calendar@example.com", "token", new Date("2027-01-01T00:00:00Z"), fetcher);
  assert.equal(new URL(calledUrl).searchParams.get("singleEvents"), "true");
  assert.deepEqual(events, [{
    event_id: "birthday", title: "Birthday", start_at: null, end_at: null,
    start_date: "2027-01-02", end_date: "2027-01-03",
  }]);
  assert.match(formatEventTime(events[0], "en-US"), /Jan 2.*All day/);
});

test("expired calendar authorization produces a usable error", async () => {
  await assert.rejects(listCalendars("expired", async () => ({ ok: false, status: 401 })), /expired/);
});

test("saved calendars read every page and reject changing snapshots", async () => {
  let version = 0;
  const offsets = [];
  const client = {
    from(table) {
      return {
        select() { return this; },
        order() { return this; },
        async range(start) {
          if (table === "calendar_sources") {
            return { data: [{ calendar_id: "a", synced_at: String(version++) }], error: null };
          }
          offsets.push(start);
          return { data: start === 0 ? Array.from({ length: 1000 }, (_, i) => ({ event_id: i })) : [], error: null };
        },
      };
    },
  };
  await assert.rejects(readSavedCalendar(client), /changed while loading/);
  assert.equal(version, 4);
  assert.deepEqual(offsets, [0, 1000, 0, 1000]);
});
