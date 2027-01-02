# Server-side web push

The owner-run database adapter reconciles the core tasks and shared cached calendar into push reminders even while the app is closed. Installation, cron, Edge Functions, browser notification integration, and actual device permission are all required. Do not copy service-role credentials or private keys into the website, source control, logs, or chat.

## Database and reconciliation contract

Apply `supabase/migrations/20260101000000_lifelock_core.sql`, then `supabase/calendar/calendar.sql`, then `schema.sql` as the database owner. `schema.sql` is not a Supabase migration and is not automatically deployed. It creates `public.push_*` tables/functions and a private schema. Existing installations of the immediately previous push schema can reapply this file transactionally to add the adapter without deleting preferences or devices; back up first. `IF NOT EXISTS` does not repair arbitrary schema drift. The core's `public.is_member()` and service-only `public.is_active_member(uuid)` must remain authoritative; revocation must update core membership data.

Run `select push_private.reconcile();` as the owner once, and schedule it as below. The private function is not callable by `anon`, `authenticated`, or `service_role`; it takes source data directly from the core/calendar tables, never client-supplied recipients. It serializes against the core task lock and calendar snapshot lock. Each assigned active member receives individual task occurrences and every active profile receives each cached calendar instance. A revoked member is not eligible. Soft deletion, assignment removal, deadline changes, completion, voids, calendar deletion/replacement and source updates deactivate obsolete projections; the dispatch function also rechecks source eligibility before sending without waiting for cron.

Task deadlines are **23:59:59 on the deadline date in each profile's IANA zone**, or the task's optional `due_time` on that date when set (one-time and daily tasks only; run migration `20260101000006_lifelock_task_times.sql` before this file): daily every local day, once on `due_date`, and weekly/`x_per_week` on Sunday. A daily completion for that date cancels that day; for once the latest completion status on/before the deadline wins; a weekly deadline is cancelled if completed days Monday–Sunday meet its target. A void cancels its own date; as in the core, a weekly void waives the weekly deadline only when it is on Sunday. The upcoming week is projected before its progress is known and rechecked as completions arrive. Tasks project from local today through today + 9 days; past local dates are not recreated because the core has no historical assignment timestamps, so task catch-up after local midnight is not guaranteed. Calendar instants project from 24 hours ago up to 10 days ahead. Both future windows cover the seven-day maximum lead.

Timed events use their `start_at` instant. All-day events use **09:00 on `start_date` in each recipient's profile timezone**, once at the beginning of a multi-day event. Calendar `event_id` must identify an expanded recurring **instance**, as supplied by the calendar snapshot; changing it creates a different source. PostgreSQL `AT TIME ZONE` uses IANA rules, applying the pre-transition offset to a nonexistent local time and the post-transition offset to an ambiguous local time; unusual transitions can therefore normalize a skipped deadline. Titles are trimmed and truncated to 200 characters (`Calendar event` for a blank title). The cache is only as current as its last active-user sync.

The earlier service-only `public.push_publish_item(p_item_key text, p_kind text, p_title text, p_occurs_at timestamptz, p_active boolean, p_recipient_ids uuid[])` remains available for independent trusted publishers. Do not use the reserved `r:task:` or `r:cal:` key prefixes. Manual items have no source-level settings or task/calendar live recheck; their publisher owns authorization and reconciliation.

## Browser API contract

Use the signed-in member's Supabase client. All these tables use membership plus per-user RLS. A caller cannot publish or change recipients. UUID `user_id` below is the current authenticated user.

| Table | Browser access and columns |
|---|---|
| `push_preferences` | Own row select/insert/update/delete: `user_id`, `enabled` (default `false`), `task_lead_minutes` (default 60; tasks without a time), `timed_task_lead_minutes` (default 30; tasks with `due_time`), `calendar_lead_minutes` (default 15). Missing row means disabled. |
| `push_items` | Select only assigned items: `item_key`, `kind`, `title`, `occurs_at`, `active`, `revision`, `published_at`. |
| `push_item_recipients` | Select only own `item_key`, `user_id`. |
| `push_sources` | Read-only `source_key`, `kind`, `task_id`, `calendar_id`, `event_id`. Assigned active tasks and current shared calendar instances are visible to members. |
| `push_source_settings` | Own select/insert/update/delete: `user_id`, `source_key`, `enabled` (default `true`), `lead_minutes` (nullable). Use this for task/event settings across reconciliations and recurring task occurrences. |
| `push_item_settings` | Legacy occurrence-specific override: own `user_id`, assigned `item_key`, `enabled`, `lead_minutes` (nullable). Removing an occurrence recipient deletes this row. Do not use for persistent task/event settings. |
| `push_devices` | Own select/insert/update/delete: `id`, `user_id`, `endpoint`, `p256dh`, `auth_key`, `created_at`. Maximum 20 devices per account. |

Stable source keys are `task:<task UUID>` and `calendar:<64 lowercase hex characters>` where the latter is SHA-256 of UTF-8 PostgreSQL `jsonb_build_array(calendar_id,event_id)::text`. Do not calculate calendar hashes in the browser: query `push_sources` by `kind`, `calendar_id`, and `event_id` (or by `task_id`) and use its returned `source_key`. Sources appear after reconciliation; if absent, retry after the next job. For reference, projected occurrence keys are `r:task:<task UUID>:<user UUID>:<YYYY-MM-DD>` and `r:cal:<calendar hash>:<user UUID>`. They are not stable task-setting keys. An event's source setting survives changes/deletion and reappearance under the same calendar/instance ID; a task's survives completion, void, unassignment and reassignment. Settings for inaccessible sources are hidden by RLS until access returns.

Lead minutes are whole numbers 0–10080. Global, source and occurrence enablement must all be true; a missing source or occurrence setting counts as enabled, so an occurrence cannot override a source opt-out. For lead time, a non-null occurrence `lead_minutes` takes precedence over a non-null source lead, then the kind default. To edit a stable setting:

```js
const { data: source, error: sourceError } = await supabase.from("push_sources")
  .select("source_key").eq("kind", "task").eq("task_id", taskId).single();
if (sourceError) throw sourceError;
const { error } = await supabase.from("push_source_settings").upsert(
  { user_id: userId, source_key: source.source_key, enabled: true, lead_minutes: 60 },
  { onConflict: "user_id,source_key" });
if (error) throw error;
// For calendar, filter kind="calendar", calendar_id and event_id instead.
```

Disabling globally does not erase subscriptions; opt-out on a particular device should delete its row and unsubscribe that browser. Subscription endpoints are globally unique and restricted to known browser push-service hosts. If switching accounts on one browser, remove the old account's device and unsubscribe first; otherwise a unique-constraint error can occur. Never log/export subscription keys or endpoints.

Expose **only** the VAPID public key as `VITE_VAPID_PUBLIC_KEY` at frontend build time. Its value must be identical to the Edge Function's `PUSH_VAPID_PUBLIC_KEY`. The frontend provides the service worker, notification settings and permission flow. iPhone requires iOS 16.4+, the installed Home Screen web app and a permission request directly from a user gesture.

Example registration, from a user-initiated handler, after service-worker registration and auth:

```js
const userId = (await supabase.auth.getUser()).data.user.id;
const permission = await Notification.requestPermission();
if (permission !== "granted") throw new Error("Notifications not permitted");
const reg = await navigator.serviceWorker.ready;
const publicKey = import.meta.env.VITE_VAPID_PUBLIC_KEY;
if (!publicKey) throw new Error("Push public key not configured");
const b64 = publicKey.replace(/-/g, "+").replace(/_/g, "/");
const key = Uint8Array.from(atob(b64 + "=".repeat((4 - b64.length % 4) % 4)), c => c.charCodeAt(0));
const sub = await reg.pushManager.getSubscription() ||
  await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
const serialized = sub.toJSON();
if (!serialized.endpoint || !serialized.keys?.p256dh || !serialized.keys?.auth)
  throw new Error("Incomplete push subscription");
const { data: existing, error: lookupError } = await supabase.from("push_devices")
  .select("id").eq("endpoint", serialized.endpoint).maybeSingle();
if (lookupError) throw lookupError;
const row = { user_id: userId, endpoint: serialized.endpoint,
  p256dh: serialized.keys.p256dh, auth_key: serialized.keys.auth };
const result = existing
  ? await supabase.from("push_devices").update(row).eq("id", existing.id)
  : await supabase.from("push_devices").insert(row);
if (result.error) throw result.error;
// Separately upsert push_preferences with enabled: true after the user opts in.
```

For unregister, while still signed in get the current `PushSubscription`, delete the current user's `push_devices` row matching `sub.endpoint`, check the error, and then `await sub.unsubscribe()`. If either step fails, surface the error and allow retry. To opt out everywhere, set the current user's `push_preferences.enabled` to `false`; deleting local subscriptions on other devices requires those devices. On sign-out/account switch, unregister first.

For a user-controlled test, call `supabase.functions.invoke("push-test", { method: "POST" })` with the signed-in user's access token; the response is `{ devices, sent, expired, failed }` counts, or an error. It sends to **all currently registered devices owned by that account**, even when global reminders are disabled, and is limited to one request/account/60 seconds (HTTP 429); `sent` means accepted by the push service, not displayed. HTTP 401 means invalid login and 403 means revoked membership. A test does not enable scheduled notifications. A test payload is `{"type":"test","title":"Lifelock test notification"}`. A reminder payload is `{"type":"reminder","title": "...","kind":"task"|"calendar"|"birthday"|"all_day_event"|"water"|"steps","itemKey":"...","occursAt":"ISO timestamp"}`.

## Secure deployment and scheduler

1. Generate a dedicated VAPID key pair using a trusted Web Push tool locally. Store the private key in Supabase Edge secrets, never in the browser. Set `PUSH_VAPID_PUBLIC_KEY`, `PUSH_VAPID_PRIVATE_KEY`, and `PUSH_VAPID_SUBJECT` (a valid `mailto:` or HTTPS contact) in Edge secrets. Set the same public key in `VITE_VAPID_PUBLIC_KEY` during frontend build. Supabase supplies `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` to Edge Functions. Never set `ECE_KEYLOG=1`: the underlying encryption library would log sensitive material, and the functions refuse to run. Treat service keys as full database access; rotate/revoke compromised credentials. Rotating VAPID keys requires existing devices to unsubscribe and register again.
2. Generate an independent cryptographically random `PUSH_CRON_SECRET` of at least 32 characters and set it as an Edge secret. Do not pass real secrets in commands saved to shell history or SQL files. Deploy `push-dispatch` and `push-test` with `--no-verify-jwt`: dispatch authenticates the dedicated secret itself; test verifies the caller's actual access token via Supabase Auth and checks active membership server-side. Do **not** disable or remove these checks. Configure function secrets and deploy using owner-controlled Supabase tooling.
3. Enable Supabase Cron, pg_net, and Vault if available on the selected free project. Store the project URL as Vault secret `push_project_url`, the same scheduler secret as `push_cron_secret`, and a project gateway API key as `push_gateway_key`. Restrict Vault, cron configuration, pg_net tables and database login roles to trusted administrators; queued pg_net request headers contain the decrypted scheduler secret until processed. Do not grant arbitrary SQL/cron/pg_net access to browser roles.
4. As the **same database owner that installed `schema.sql`**, create this owner-only schedule once. Remove the earlier `lifelock-push` job first when upgrading; do not keep both. The job reconciles and queues dispatch in the same transaction, so reconciliation failure prevents dispatch:

```sql
select cron.schedule('lifelock-push', '* * * * *', $cron$
  do $job$
  begin
    perform push_private.reconcile();
    perform net.http_post(
      url := (select decrypted_secret from vault.decrypted_secrets where name = 'push_project_url')
        || '/functions/v1/push-dispatch',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'push_gateway_key'),
        'x-push-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'push_cron_secret')
      ),
      body := '{}'::jsonb
    );
  end $job$;
$cron$);
```

Use a project gateway key accepted for deployed functions, preferably a publishable key where supported; the independent cron secret is the authorization. Protect a secret gateway key if used. Verify the cron job (`select jobname, active from cron.job;` and `select status, return_message, start_time from cron.job_run_details order by start_time desc limit 5;`), function logs (never log headers/payloads/subscriptions), pg_net response status and a real test on each device. Members can call `public.push_ensure_source` to create the source row for an item they can see, so per-item reminder settings work before the first reconciliation; it also reports whether the `lifelock-push` job is active. Rotate both Edge and Vault copies of the cron secret together; unschedule with `select cron.unschedule('lifelock-push');`. Set alerts/operational monitoring for repeated failures, check current free-tier quotas and project pausing, and never enable billing implicitly.

## Delivery semantics and validation

Dispatch runs up to 25 jobs per invocation. A due instant is `occurs_at - lead_minutes`; scheduling uses timestamptz instants, not the database server's local timezone. A newly registered device can receive a catch-up reminder up to 24 hours after an occurrence only while that projection remains active; task occurrences are deactivated at the next reconciliation after local midnight. Atomic unique item-revision/device rows and two-minute leases prevent ordinary concurrent duplicate claims. Eligibility, active membership, item revision, preference and timing are rechecked before sending. 404/410 removes only the exact expired subscription; transient errors retry up to five attempts with exponential backoff; other 4xx are marked failed. Old delivery records are pruned after the occurrence is seven days old. Tests are separately rate-limited and have no retry.

This is **best effort, not exactly once**: a send accepted just before a worker crash/lease expiry may be repeated, settings or source data can change between the last check and network delivery, and outages longer than the catch-up window are missed. Reactivating/rescheduling an occurrence creates a new revision and may send again; already delivered notifications cannot be recalled. Browsers/OS/push services may suppress or delay notifications; TTL is 60 seconds. A free-tier pause can stop all jobs; stale calendar cache, rate limits, permission denial and battery/network restrictions also affect delivery. Source identities/settings are retained after source removal to preserve preferences if restored and may accumulate; inactive old occurrence projections are pruned after nine days. No hosted database, cron, device or external service has been provisioned or verified by this implementation.

Run local isolated checks with Node 20+: `npm ci` then `npm test` from this directory. With Deno installed, run `deno test --node-modules-dir=none --no-config --allow-env runtime.test.ts` from this directory and check each function with its own `deno.json`. SQL integration tests exercise the actual core and calendar schemas with a mocked Supabase Auth schema, as well as smaller controlled fixtures, in PGlite—not a hosted Supabase instance. Also test real two-user identities/RLS/revocation, owner-only cron and Vault, DST boundaries in chosen zones, concurrent workers, real calendar sync, and iPhone Home Screen delivery before relying on notifications.
