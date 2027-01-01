export function daysInMonth(date) {
  const { year, month } = parts(date);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function parts(date) {
  const [year, month, day] = date.split("-").map(Number);
  return { year, month, day };
}

function format(date) {
  return date.toISOString().slice(0, 10);
}

export function addDays(date, days) {
  const { year, month, day } = parts(date);
  return format(new Date(Date.UTC(year, month - 1, day + days)));
}

export function monthStart(date, offset = 0) {
  const { year, month } = parts(date);
  return format(new Date(Date.UTC(year, month - 1 + offset, 1)));
}

export function monthName(month) {
  const { year, month: m } = parts(month);
  return new Date(Date.UTC(year, m - 1, 1)).toLocaleDateString(undefined, {
    month: "long", year: "numeric", timeZone: "UTC",
  });
}

export function dayName(date) {
  const { year, month, day } = parts(date);
  return new Date(Date.UTC(year, month - 1, day)).toLocaleDateString(undefined, {
    weekday: "short", month: "short", day: "numeric", timeZone: "UTC",
  });
}

export function durationMinutes(hours, minutes) {
  const h = String(hours ?? "").trim();
  const m = String(minutes ?? "").trim();
  if (!h && !m) return null;
  const hourValue = h ? Number(h) : 0;
  const minuteValue = m ? Number(m) : 0;
  if (!Number.isInteger(hourValue) || !Number.isInteger(minuteValue) || hourValue < 0 || hourValue > 24
    || minuteValue < 0 || minuteValue > 59) {
    throw new Error("Enter whole hours (0–24) and minutes (0–59).");
  }
  const total = hourValue * 60 + minuteValue;
  if (total > 1440) throw new Error("A day has at most 24 hours.");
  return total;
}

export function formatDuration(minutes) {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`;
}
