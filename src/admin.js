import { clearErrors, ERROR_LOG_EVENT, errorReport, readErrors } from "./error-log.js";
import { button, element, errorMessage } from "./ui.js";

// What this version of the app expects. Bump with each new migration / push schema change.
export const EXPECTED_SCHEMA = 26;
export const EXPECTED_PUSH_SCHEMA = 2;

export const BACKUP_TABLES = [
  "profiles", "tasks", "task_assignments", "completions", "task_voids", "task_offers", "ledger", "day_results",
  "rewards", "reward_purchases", "kudos", "water_settings", "water_logs", "health_logs", "health_goals", "goal_bonuses",
  "step_settings", "step_goals", "pets", "pet_quests", "pet_switches", "team_challenge_claims",
  "calendar_sources", "calendar_events", "push_preferences",
];

const missing = (error) => ["PGRST202", "PGRST205", "42P01", "42883"].includes(error?.code);

// Which setup steps the database is behind on. An empty list means everything is current.
export function schemaProblems(status) {
  if (!status) return [`Run the database migrations through #${EXPECTED_SCHEMA} in Supabase's SQL editor.`];
  const problems = [];
  if ((status.schema_version ?? 0) < EXPECTED_SCHEMA) {
    problems.push(`Run the database migrations through #${EXPECTED_SCHEMA} in Supabase's SQL editor.`);
  }
  if (status.push_installed && (status.push_schema_version ?? 0) < EXPECTED_PUSH_SCHEMA) {
    problems.push("Rerun supabase/push/schema.sql (the notifications add-on) in Supabase's SQL editor; the main database is up to date.");
  }
  return problems;
}

// null status = the database predates admin_status (migration 25).
export async function loadAdminStatus(supabase) {
  const { data, error } = await supabase.rpc("admin_status");
  if (error) {
    if (missing(error)) return null;
    throw error;
  }
  return data;
}

export async function exportBackup(supabase) {
  const backup = { app: "Lifelock", exported_at: new Date().toISOString(), tables: {}, skipped: [] };
  for (const table of BACKUP_TABLES) {
    const rows = [];
    try {
      for (let offset = 0; ; offset += 1000) {
        const { data, error } = await supabase.from(table).select("*").range(offset, offset + 999);
        if (error) throw error;
        rows.push(...data);
        if (data.length < 1000) break;
      }
      backup.tables[table] = rows;
    } catch (error) {
      backup.skipped.push({ table, reason: error?.message || String(error) });
    }
  }
  return backup;
}

const ago = (iso) => {
  if (!iso) return "never";
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 60) return `${Math.max(minutes, 0)} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} hr ago`;
  return `${Math.round(minutes / 1440)} days ago`;
};

export function statusLines(status) {
  if (!status) return [["❌", "Database", `Older than #${EXPECTED_SCHEMA}: run the newer migrations`]];
  const mark = (ok) => ok === true ? "✅" : ok === false ? "❌" : "❔";
  const keepaliveAge = status.keepalive_at ? (Date.now() - new Date(status.keepalive_at).getTime()) / 86400000 : Infinity;
  return [
    [mark(status.schema_version >= EXPECTED_SCHEMA), "Database", `Version ${status.schema_version} (app expects ${EXPECTED_SCHEMA})`],
    [mark(status.settle_scheduled), "Nightly streak settling", status.settle_scheduled ? "Scheduled" : status.settle_scheduled === false ? "Not scheduled: run the settlement cron migration" : "Couldn't check"],
    status.push_installed
      ? [mark((status.push_schema_version ?? 0) >= EXPECTED_PUSH_SCHEMA), "Notifications database",
        `Version ${status.push_schema_version ?? "1"} (app expects ${EXPECTED_PUSH_SCHEMA})`]
      : ["❔", "Notifications database", "Not installed (supabase/push/schema.sql)"],
    status.push_installed ? [mark(status.push_scheduler), "Notification sender", status.push_scheduler ? "Scheduled" : "Not scheduled"] : null,
    [mark(keepaliveAge < 5), "Keep-awake ping", `${ago(status.keepalive_at)}${status.keepalive_pings ? ` · ${status.keepalive_pings} total` : ""}`],
  ].filter(Boolean);
}

export function adminCard(store) {
  const { supabase, notify } = store;
  const list = element("div", { className: "list-card admin-status" }, element("p", { className: "muted small" }, "Checking…"));
  async function check() {
    try {
      const status = await loadAdminStatus(supabase);
      list.replaceChildren(...statusLines(status).map(([mark, label, detail]) =>
        element("div", { className: "row" }, element("span", { "aria-hidden": "true" }, mark),
          element("span", { className: "grow" }, element("strong", {}, label), element("span", { className: "muted small block" }, detail)))));
    } catch (error) {
      list.replaceChildren(element("p", { className: "muted small" }, `Couldn't check: ${errorMessage(error)}`));
    }
  }
  const download = button("Download backup (JSON)", async () => {
    download.disabled = true;
    try {
      const backup = await exportBackup(supabase);
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
      const link = element("a", { href: URL.createObjectURL(blob), download: `lifelock-backup-${backup.exported_at.slice(0, 10)}.json` });
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      const count = Object.values(backup.tables).reduce((sum, rows) => sum + rows.length, 0);
      notify(`Backup downloaded: ${count} rows from ${Object.keys(backup.tables).length} tables.`);
    } catch (error) { notify(errorMessage(error), true); }
    finally { download.disabled = false; }
  }, "button secondary");
  check();
  const errors = element("div", { className: "list-card admin-errors" });
  const errorCount = element("span");
  function drawErrors() {
    const entries = readErrors();
    errorCount.textContent = entries.length ? `Error log (${entries.length})` : "Error log";
    errors.replaceChildren(...(entries.length ? entries.map((entry) => element("div", { className: "row" },
      element("span", { className: "grow" },
        element("strong", { className: "small" }, entry.message),
        element("span", { className: "muted tiny block" },
          `${new Date(entry.at).toLocaleString()} · ${entry.source}${entry.count > 1 ? ` ×${entry.count}` : ""} · ${entry.page}`))))
      : [element("p", { className: "muted small" }, "No errors on this device. 🎉")]));
  }
  drawErrors();
  window.addEventListener(ERROR_LOG_EVENT, drawErrors);
  const copyErrors = button("Copy", async () => {
    try { await navigator.clipboard.writeText(errorReport()); notify("Error log copied."); }
    catch { notify("Couldn't copy. Select the text and copy it instead.", true); }
  }, "button secondary small-button");
  const clear = button("Clear", () => { clearErrors(); notify("Error log cleared."); }, "button secondary small-button");
  const card = element("div", { className: "card", id: "admin-settings" },
    element("h3", {}, "🛠️ Admin"),
    element("p", { className: "muted small" }, "Health checks for the shared database. Both of you see the same thing."),
    list,
    element("div", { className: "controls" }, button("Check again", check, "button secondary"), download),
    element("details", { className: "more" }, element("summary", {}, "Backups & keeping the project awake"),
      element("p", { className: "muted small" },
        "The JSON backup has everything you and your partner can see, to keep somewhere safe. " +
        "A GitHub Action also pings the database every few days so Supabase's free plan doesn't pause it."),
      element("p", { className: "muted small" },
        "For full weekly database backups, add the repository secrets SUPABASE_DB_URL (Supabase → Connect → Session pooler URI) " +
        "and BACKUP_PASSPHRASE in GitHub → Settings → Secrets and variables → Actions. Backups are encrypted and kept as Action artifacts for 90 days.")),
    element("details", { className: "more" }, element("summary", {}, errorCount),
      element("p", { className: "muted small" }, "App errors on this device only (the last 30). Nothing is sent anywhere; copy it if you need to report a problem."),
      errors,
      element("div", { className: "controls" }, copyErrors, clear)));
  return { card, check, dispose: () => window.removeEventListener(ERROR_LOG_EVENT, drawErrors) };
}
