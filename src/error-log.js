// A small on-device log of app errors (uncaught errors, failed promises and data that wouldn't load),
// shown in Settings → Admin so problems can be copied and reported. Nothing is sent anywhere.
const KEY = "lifelock:error-log";
const LIMIT = 30;
export const ERROR_LOG_EVENT = "lifelock:error-log";

export function readErrors() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    return Array.isArray(saved) ? saved : [];
  } catch { return []; }
}

export function logError(source, error) {
  const message = String(error?.message || error || "Unknown error").slice(0, 500);
  const stack = typeof error?.stack === "string" ? error.stack.split("\n").slice(0, 4).join("\n").slice(0, 800) : "";
  const entries = readErrors();
  const last = entries[0];
  if (last && last.message === message && last.source === source) {
    last.count = (last.count || 1) + 1;
    last.at = new Date().toISOString();
  } else {
    entries.unshift({ at: new Date().toISOString(), source, message, ...(stack ? { stack } : {}), page: location.hash || "#" });
  }
  try { localStorage.setItem(KEY, JSON.stringify(entries.slice(0, LIMIT))); } catch { /* storage full or private mode */ }
  window.dispatchEvent(new Event(ERROR_LOG_EVENT));
}

export function clearErrors() {
  localStorage.removeItem(KEY);
  window.dispatchEvent(new Event(ERROR_LOG_EVENT));
}

export function installErrorLog() {
  window.addEventListener("error", (event) => logError("crash", event.error || event.message));
  window.addEventListener("unhandledrejection", (event) => logError("promise", event.reason));
}

export function errorReport(entries = readErrors()) {
  return [`Lifelock errors (${navigator.userAgent})`, ...entries.map((entry) =>
    `${entry.at} [${entry.source}${entry.count > 1 ? ` ×${entry.count}` : ""}] ${entry.page} ${entry.message}${entry.stack ? `\n${entry.stack}` : ""}`)].join("\n");
}
