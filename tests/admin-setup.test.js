import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { validateConnectionString, validatePassword } from "../scripts/set-admin-password.mjs";

test("admin setup requires verified database TLS", () => {
  assert.doesNotThrow(() => validateConnectionString("postgresql://user:password@example.test/db?sslmode=verify-full"));
  assert.throws(() => validateConnectionString("postgresql://user:password@example.test/db?sslmode=disable"), /verify-full/);
  assert.throws(() => validateConnectionString("postgresql://user:password@example.test/db?ssl=no-verify"), /verify-full/);
  assert.throws(() => validateConnectionString("postgresql://user:password@example.test/db?sslmode=verify-full&sslmode=disable"), /verify-full/);
  assert.throws(() => validateConnectionString("https://example.test"), /PostgreSQL/);
});

test("admin setup requires matching bcrypt-compatible password length", () => {
  assert.throws(() => validatePassword("short", "short"), /12–72/);
  assert.throws(() => validatePassword("long enough password", "different"), /match/);
  assert.throws(() => validatePassword("é".repeat(37), "é".repeat(37)), /12–72/);
  assert.doesNotThrow(() => validatePassword("correct horse battery", "correct horse battery"));
});

test("admin setup refuses piped input without exposing its connection URL", () => {
  const url = "postgresql://owner:example-secret@example.test/db";
  const result = spawnSync(process.execPath, [fileURLToPath(new URL("../scripts/set-admin-password.mjs", import.meta.url))], {
    env: { ...process.env, LIFELOCK_DB_URL: url }, input: "not-a-real-password\n", encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /interactive terminal/);
  assert.doesNotMatch(result.stdout + result.stderr, /example-secret|not-a-real-password/);
});
