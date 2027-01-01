import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { pathToFileURL } from "node:url";
import pg from "pg";

export function validateConnectionString(connectionString) {
  if (!connectionString) throw new Error("Set LIFELOCK_DB_URL in this terminal first.");
  let url;
  try { url = new URL(connectionString); } catch { throw new Error("Invalid database connection URL."); }
  if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname) {
    throw new Error("Expected a PostgreSQL connection URL with a host.");
  }
  const sslModes = url.searchParams.getAll("sslmode");
  if (sslModes.length > 1 || sslModes.some((mode) => mode !== "verify-full")
    || ["ssl", "sslcert", "sslkey", "sslrootcert", "uselibpqcompat"].some((key) => url.searchParams.has(key))) {
    throw new Error("Use sslmode=verify-full, or omit sslmode to use verified TLS.");
  }
}

export function validatePassword(password, confirmation) {
  const bytes = Buffer.byteLength(password, "utf8");
  if (password !== confirmation) throw new Error("Passwords do not match.");
  if (bytes < 12 || bytes > 72) throw new Error("Use a password of 12–72 UTF-8 bytes.");
}

async function readSecret(label) {
  const sink = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  const terminal = createInterface({ input: process.stdin, output: sink, terminal: true });
  const abort = new AbortController();
  terminal.once("SIGINT", () => abort.abort());
  process.stdout.write(label);
  try {
    return await terminal.question("", { signal: abort.signal });
  } finally {
    terminal.close();
    process.stdout.write("\n");
  }
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Run this command in an interactive terminal; password input must not be piped.");
  }
  const connectionString = process.env.LIFELOCK_DB_URL;
  validateConnectionString(connectionString);

  const password = await readSecret("New admin password (input hidden): ");
  const confirmation = await readSecret("Confirm password (input hidden): ");
  validatePassword(password, confirmation);

  const client = new pg.Client({ connectionString, ssl: { rejectUnauthorized: true } });
  try {
    await client.connect();
    await client.query(`
      insert into lifelock_private.admin_secret(singleton, password_hash)
      values (true, extensions.crypt($1, extensions.gen_salt('bf', 12)))
      on conflict (singleton) do update set password_hash = excluded.password_hash
    `, [password]);
    console.log("Admin password configured.");
  } catch (error) {
    const code = typeof error?.code === "string" && /^[A-Z0-9]{5}$/.test(error.code)
      ? ` (${error.code})` : "";
    throw new Error(`Could not configure the password${code}. Check the owner connection and migrations.`);
  } finally {
    try { await client.end(); }
    catch { throw new Error("Could not close the database connection."); }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : "Admin password setup failed.");
    process.exitCode = 1;
  });
}
