import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";

const a = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const b = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

async function setup() {
  const db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key, active boolean not null default true);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    create function public.is_member() returns boolean language sql stable security definer as $$
      select exists(select 1 from auth.users where id = auth.uid() and active)
    $$;
    create function public.is_active_member(p_user_id uuid) returns boolean language sql stable security definer as $$
      select exists(select 1 from auth.users where id = p_user_id and active)
    $$;
    revoke all on function public.is_active_member(uuid) from public;
    grant execute on function public.is_active_member(uuid) to service_role;
    grant usage on schema auth to authenticated;
    insert into auth.users(id) values ('${a}'), ('${b}');
    create table public.profiles(id uuid primary key, timezone text not null);
    create table public.tasks(id uuid primary key, title text not null, kind text not null,
      target integer not null default 1, due_date date, due_time time, deleted_at timestamptz);
    create table public.task_assignments(task_id uuid, user_id uuid, primary key(task_id,user_id));
    create table public.completions(task_id uuid, user_id uuid, local_date date, completed boolean,
      primary key(task_id,user_id,local_date));
    create table public.task_voids(task_id uuid, user_id uuid, local_date date, primary key(task_id,user_id,local_date));
    create table public.calendar_events(calendar_id text not null default 'shared-calendar', event_id text,
      title text not null, start_at timestamptz, end_at timestamptz, start_date date, end_date date,
      primary key(calendar_id, event_id));
    create table public.water_settings(user_id uuid primary key, goal_cups numeric(4,1) not null);
    create table public.water_logs(user_id uuid, local_date date, cups numeric(5,2) not null default 0,
      goal_cups numeric(4,1) not null, primary key(user_id, local_date));
    create table public.health_goals(user_id uuid, metric text, daily_target numeric(8,1), primary key(user_id, metric));
    create table public.health_logs(user_id uuid, local_date date, steps integer, step_goal integer,
      primary key(user_id, local_date));
    grant select on public.tasks, public.task_assignments, public.calendar_events to authenticated;
  `);
  await db.exec(await readFile(new URL("./schema.sql", import.meta.url), "utf8"));
  return db;
}

test("RLS, publishing, leases, revocation, retries and expired-device cleanup", async () => {
  const db = await setup();
  try {
    await db.exec(`
      set role service_role;
      select public.push_publish_item('task:one', 'task', 'Walk', now() + interval '30 minutes', true, array['${a}','${b}']::uuid[]);
      reset role;
      select set_config('request.jwt.claim.sub', '${a}', false);
      set role authenticated;
      insert into public.push_preferences(user_id,enabled) values ('${a}',true);
      insert into public.push_devices(user_id,endpoint,p256dh,auth_key)
        values ('${a}','https://fcm.googleapis.com/a',repeat('A',87),repeat('B',22));
      reset role;
      select set_config('request.jwt.claim.sub', '${b}', false);
      set role authenticated;
      insert into public.push_preferences(user_id,enabled) values ('${b}',false);
      insert into public.push_devices(user_id,endpoint,p256dh,auth_key)
        values ('${b}','https://fcm.googleapis.com/b',repeat('A',87),repeat('B',22));
    `);
    const visible = await db.query("select user_id from public.push_devices");
    assert.deepEqual(visible.rows.map((r) => r.user_id), [b]);
    await assert.rejects(db.exec(`insert into public.push_item_settings(user_id,item_key) values ('${a}','task:one')`));
    await assert.rejects(db.exec("select * from public.push_claim(25)"));
    await db.exec("reset role; set role service_role;");
    let claimed = await db.query("select * from public.push_claim(25)");
    assert.equal(claimed.rows.length, 1);
    assert.equal((await db.query("select * from public.push_claim(25)")).rows.length, 0);
    let { delivery_id, lease_id } = claimed.rows[0];
    assert.equal((await db.query("select * from public.push_delivery($1,$2)", [delivery_id, lease_id])).rows.length, 1);
    await db.exec(`reset role; update auth.users set active = false where id = '${a}'; set role service_role;`);
    assert.equal((await db.query("select * from public.push_delivery($1,$2)", [delivery_id, lease_id])).rows.length, 0);
    await db.query("select public.push_finish($1,$2,'cancel')", [delivery_id, lease_id]);
    assert.equal((await db.query("select * from public.push_claim(25)")).rows.length, 0);
    await db.exec(`reset role; update auth.users set active = true where id = '${a}'; set role service_role;`);
    claimed = await db.query("select * from public.push_claim(25)");
    ({ delivery_id, lease_id } = claimed.rows[0]);
    await db.query("select public.push_finish($1,$2,'retry')", [delivery_id, lease_id]);
    assert.equal((await db.query("select * from public.push_claim(25)")).rows.length, 0);
    await db.exec("reset role; update push_private.deliveries set next_attempt=now()-interval '1 second'; set role service_role;");
    claimed = await db.query("select * from public.push_claim(25)");
    ({ delivery_id, lease_id } = claimed.rows[0]);
    await db.exec(`reset role; update public.push_devices set p256dh = repeat('C',87) where user_id = '${a}'; set role service_role;`);
    await db.query("select public.push_finish($1,$2,'expired',$3,$4,$5)", [
      delivery_id, lease_id, "https://fcm.googleapis.com/a", "A".repeat(87), "B".repeat(22),
    ]);
    claimed = await db.query("select * from public.push_claim(25)");
    assert.equal(claimed.rows.length, 1, "changed subscription remains and is reconsidered");
    ({ delivery_id, lease_id } = claimed.rows[0]);
    await db.query("select public.push_finish($1,$2,'expired',$3,$4,$5)", [
      delivery_id, lease_id, "https://fcm.googleapis.com/a", "C".repeat(87), "B".repeat(22),
    ]);
    assert.equal((await db.query("select * from public.push_test_devices($1)", [a])).rows.length, 0);
    await assert.rejects(db.query("select * from public.push_test_devices($1)", [a]), /rate limited/);
    await db.exec("reset role;");
    assert.equal((await db.query(`select * from public.push_devices where user_id = '${a}'`)).rows.length, 0);
  } finally {
    await db.close();
  }
});

test("reconciliation derives assignments, deadlines, DST, source settings and cancellations", async () => {
  const db = await setup();
  const daily = "11111111-1111-4111-8111-111111111111";
  const once = "22222222-2222-4222-8222-222222222222";
  const weekly = "33333333-3333-4333-8333-333333333333";
  const deleted = "44444444-4444-4444-8444-444444444444";
  const timedTask = "77777777-7777-4777-8777-777777777777";
  const tick = "select push_private.reconcile('2026-03-07T12:00:00Z')";
  try {
    await db.exec(`
      insert into public.profiles values ('${a}','America/Los_Angeles'), ('${b}','Asia/Tokyo');
      insert into public.tasks(id,title,kind,target,due_date,deleted_at) values
        ('${daily}','Daily','daily',1,null,null), ('${once}','Once','once',1,'2026-03-08',null),
        ('${weekly}','Weekly','x_per_week',2,null,null), ('${deleted}','Deleted','daily',1,null,now());
      insert into public.tasks(id,title,kind,target,due_date,due_time) values
        ('${timedTask}','Dentist','once',1,'2026-03-08','09:30');
      insert into public.task_assignments values ('${timedTask}','${a}');
      insert into public.task_assignments values
        ('${daily}','${a}'), ('${daily}','${b}'), ('${once}','${a}'),
        ('${weekly}','${a}'), ('${weekly}','${b}'), ('${deleted}','${a}');
      insert into public.completions values
        ('${once}','${a}','2026-03-07',true),
        ('${weekly}','${a}','2026-03-02',true), ('${weekly}','${a}','2026-03-03',true),
        ('${weekly}','${b}','2026-03-02',true);
      insert into public.calendar_events(event_id,title,start_date,end_date)
        values ('all-day','All day','2026-03-08','2026-03-09');
      insert into public.calendar_events(event_id,title,start_at,end_at)
        values ('timed','Timed','2026-03-09 10:00Z','2026-03-09 11:00Z');
      ${tick};
    `);
    async function items(source) {
      return (await db.query(`
        select p.user_id, to_char(p.local_date,'YYYY-MM-DD') as day, i.occurs_at, i.active, i.revision
        from push_private.projections p join public.push_items i using(item_key)
        where p.source_key = $1 order by p.user_id, p.local_date`, [source])).rows;
    }
    let rows = await items(`task:${daily}`);
    const find = (all, user, day) => all.find((row) => row.user_id === user && row.day === day);
    assert.equal(find(rows, a, "2026-03-07").occurs_at.toISOString(), "2026-03-08T07:59:59.000Z");
    assert.equal(find(rows, a, "2026-03-08").occurs_at.toISOString(), "2026-03-09T06:59:59.000Z");
    assert.equal(find(rows, b, "2026-03-08").occurs_at.toISOString(), "2026-03-08T14:59:59.000Z");
    assert.equal(find(rows, a, "2026-03-06"), undefined, "do not infer yesterday's assignment history");
    assert.ok(find(rows, a, "2026-03-16"), "at least eight future local days are projected");
    assert.equal((await items(`task:${once}`)).length, 0, "early once completion suppresses reminder");
    assert.equal((await items(`task:${deleted}`)).length, 0);
    rows = await items(`task:${weekly}`);
    assert.equal(find(rows, a, "2026-03-08"), undefined, "met weekly target is suppressed");
    assert.ok(find(rows, b, "2026-03-08"), "unmet weekly target is due Sunday");
    rows = await items(`task:${timedTask}`);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].occurs_at.toISOString(), "2026-03-08T16:30:00.000Z", "timed task is due at its local time (PDT)");
    await db.exec(`update public.tasks set due_time = '18:00' where id = '${timedTask}'; ${tick};`);
    assert.equal((await items(`task:${timedTask}`))[0].occurs_at.toISOString(), "2026-03-09T01:00:00.000Z", "changing the time reschedules");
    await db.exec(`update public.tasks set due_time = null where id = '${timedTask}'; ${tick};`);
    assert.equal((await items(`task:${timedTask}`))[0].occurs_at.toISOString(), "2026-03-09T06:59:59.000Z", "no time falls back to end of day");

    const source = (await db.query("select source_key from public.push_sources where event_id='all-day'")).rows[0].source_key;
    rows = await items(source);
    assert.equal(rows.find((r) => r.user_id === a).occurs_at.toISOString(), "2026-03-08T16:00:00.000Z");
    assert.equal(rows.find((r) => r.user_id === b).occurs_at.toISOString(), "2026-03-08T00:00:00.000Z");
    const timed = (await db.query("select source_key from public.push_sources where event_id='timed'")).rows[0].source_key;
    rows = await items(timed);
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => r.occurs_at.toISOString() === "2026-03-09T10:00:00.000Z"));

    await db.exec(`
      select set_config('request.jwt.claim.sub','${a}',false); set role authenticated;
      insert into public.push_source_settings(user_id,source_key,enabled,lead_minutes)
        values ('${a}','task:${daily}',false,10080);
    `);
    await assert.rejects(db.exec(`insert into public.push_source_settings(user_id,source_key) values ('${b}','task:${daily}')`));
    await db.exec("reset role;");
    const revision = find(await items(`task:${daily}`), a, "2026-03-08").revision;
    await db.exec(await readFile(new URL("./schema.sql", import.meta.url), "utf8"));
    await db.exec(tick);
    assert.equal(find(await items(`task:${daily}`), a, "2026-03-08").revision, revision);
    assert.equal((await db.query(`select enabled from public.push_source_settings where user_id='${a}' and source_key='task:${daily}'`)).rows[0].enabled, false);

    await db.exec(`
      insert into public.completions values ('${daily}','${a}','2026-03-08',true);
      insert into public.task_voids values ('${daily}','${b}','2026-03-08'), ('${weekly}','${b}','2026-03-08');
      update public.completions set completed=false where task_id='${once}' and user_id='${a}';
      delete from public.calendar_events where event_id='all-day';
      delete from public.task_assignments where task_id='${daily}' and user_id='${a}';
      update public.tasks set deleted_at=now() where id='${weekly}';
      ${tick};
    `);
    assert.equal(find(await items(`task:${daily}`), a, "2026-03-08").active, false);
    assert.equal(find(await items(`task:${daily}`), b, "2026-03-08").active, false, "void cancels");
    assert.equal(find(await items(`task:${weekly}`), b, "2026-03-08").active, false);
    assert.ok(find(await items(`task:${once}`), a, "2026-03-08").active, "undoing early completion restores once");
    assert.ok((await items(source)).every((r) => !r.active), "deleted calendar instance cancels for both");
    await db.exec(`insert into public.task_assignments values ('${daily}','${a}'); ${tick};`);
    assert.equal((await db.query(`select lead_minutes from public.push_source_settings where user_id='${a}' and source_key='task:${daily}'`)).rows[0].lead_minutes, 10080, "settings survive removal and reassignment");
    assert.ok(find(await items(`task:${daily}`), a, "2026-03-09").active);
    await db.exec(`update auth.users set active=false where id='${b}'; ${tick};`);
    assert.ok((await items(timed)).filter((r) => r.user_id === b).every((r) => !r.active), "revoked members stop receiving calendar events");
    await db.exec(`
      insert into public.calendar_events(event_id,title,start_date,end_date)
        values ('fall','Fall DST','2026-11-01','2026-11-02');
      select push_private.reconcile('2026-10-31T12:00:00Z');
    `);
    rows = await items(`task:${daily}`);
    assert.equal(find(rows, a, "2026-10-31").occurs_at.toISOString(), "2026-11-01T06:59:59.000Z");
    assert.equal(find(rows, a, "2026-11-01").occurs_at.toISOString(), "2026-11-02T07:59:59.000Z");
    const fall = (await db.query("select source_key from public.push_sources where event_id='fall'")).rows[0].source_key;
    assert.equal((await items(fall)).find((r) => r.user_id === a).occurs_at.toISOString(), "2026-11-01T17:00:00.000Z");
    await db.exec("set role service_role;");
    await assert.rejects(db.query("select push_private.reconcile(now())"), /permission denied/);
  } finally {
    await db.close();
  }
});

test("a completion after reconciliation is rechecked before a leased send", async () => {
  const db = await setup();
  const task = "55555555-5555-4555-8555-555555555555";
  try {
    await db.exec(`
      insert into public.profiles values ('${a}','UTC');
      insert into public.tasks(id,title,kind) values ('${task}','Today','daily');
      insert into public.task_assignments values ('${task}','${a}');
      insert into public.push_preferences(user_id,enabled,task_lead_minutes) values ('${a}',true,0);
      insert into public.push_devices(user_id,endpoint,p256dh,auth_key)
        values ('${a}','https://fcm.googleapis.com/current',repeat('A',87),repeat('B',22));
      select push_private.reconcile();
    `);
    await db.exec(`insert into public.push_source_settings(user_id,source_key,enabled,lead_minutes)
      values ('${a}','task:${task}',false,10080);`);
    await db.exec(`insert into public.push_item_settings(user_id,item_key,enabled)
      select '${a}', item_key, true from push_private.projections where source_key='task:${task}';`);
    assert.equal((await db.query("select * from public.push_claim(25)")).rows.length, 0, "source opt-out blocks all occurrences");
    await db.exec(`update public.push_source_settings set enabled=true where user_id='${a}' and source_key='task:${task}';`);
    const claimed = await db.query("select * from public.push_claim(25)");
    assert.ok(claimed.rows.length > 0, "source-specific seven-day lead overrides the zero-minute default");
    const first = claimed.rows[0];
    assert.equal((await db.query("select * from public.push_delivery($1,$2)", [first.delivery_id, first.lease_id])).rows.length, 1);
    const day = (await db.query("select local_date from push_private.projections p join push_private.deliveries d using(item_key) where d.id=$1", [first.delivery_id])).rows[0].local_date;
    await db.query("insert into public.completions values ($1,$2,$3,true)", [task, a, day]);
    assert.equal((await db.query("select * from public.push_delivery($1,$2)", [first.delivery_id, first.lease_id])).rows.length, 0);
  } finally {
    await db.close();
  }
});

test("tasks with a time use the timed-task default lead; others use the end-of-day default", async () => {
  const db = await setup();
  const plain = "88888888-8888-4888-8888-888888888888";
  const timed = "99999999-9999-4999-8999-999999999999";
  try {
    await db.exec(`
      insert into public.profiles values ('${a}','UTC');
      insert into public.tasks(id,title,kind,due_time) values ('${plain}','Plain','daily',null), ('${timed}','Timed','daily','23:59');
      insert into public.task_assignments values ('${plain}','${a}'), ('${timed}','${a}');
      insert into public.push_preferences(user_id,enabled,task_lead_minutes,timed_task_lead_minutes) values ('${a}',true,0,10080);
      insert into public.push_devices(user_id,endpoint,p256dh,auth_key)
        values ('${a}','https://fcm.googleapis.com/lead',repeat('A',87),repeat('B',22));
      select push_private.reconcile();
    `);
    const claimedSources = async () => {
      await db.query("select * from public.push_claim(100)");
      return (await db.query(`select distinct p.source_key from push_private.deliveries d
        join push_private.projections p using(item_key) order by 1`)).rows.map((r) => r.source_key);
    };
    assert.deepEqual(await claimedSources(), [`task:${timed}`]);
    await db.exec(`delete from push_private.deliveries;
      update public.push_preferences set task_lead_minutes = 10080, timed_task_lead_minutes = 0;`);
    assert.deepEqual(await claimedSources(), [`task:${plain}`]);
    await db.exec(`delete from push_private.deliveries;
      update public.push_preferences set task_lead_minutes = 10080, timed_task_lead_minutes = 10080, task_enabled = false;`);
    assert.deepEqual(await claimedSources(), [`task:${timed}`], "turning off untimed-task reminders keeps timed ones");
    await db.exec(`delete from push_private.deliveries;
      update public.push_preferences set timed_task_enabled = false;`);
    assert.deepEqual(await claimedSources(), [], "both task types can be switched off");
  } finally {
    await db.close();
  }
});

test("birthdays are detected, get their own reminder list, and each type can send several reminders", async () => {
  const db = await setup();
  try {
    await db.exec(`
      insert into public.profiles values ('${a}','UTC');
      insert into public.calendar_events(event_id,title,start_at,end_at,start_date,end_date) values
        ('bd1','Sam''s bday',null,null,current_date + 5,current_date + 6),
        ('bd2','Jo''s Birthday',null,null,current_date + 25,current_date + 26),
        ('lunch','Lunch',now() + interval '3 days',now() + interval '3 days 1 hour',null,null),
        ('far','Dentist',now() + interval '20 days',now() + interval '20 days 1 hour',null,null),
        ('word','Sunday brunch',null,null,current_date + 2,current_date + 3);
      insert into public.push_preferences(user_id,enabled,calendar_leads,birthday_leads)
        values ('${a}',true,'{60,5760}','{43200,10080,0}');
      insert into public.push_devices(user_id,endpoint,p256dh,auth_key)
        values ('${a}','https://fcm.googleapis.com/bday',repeat('A',87),repeat('B',22));
      select push_private.reconcile();
    `);
    await assert.rejects(db.exec("update public.push_preferences set calendar_leads = '{20000}'"), /check/);
    await assert.rejects(db.exec("update public.push_preferences set birthday_leads = '{}'"), /check/);
    const claimed = async () => {
      await db.query("select * from public.push_claim(100)");
      return (await db.query(`select i.title, d.lead_minutes from push_private.deliveries d
        join public.push_items i using(item_key) order by i.title`)).rows.map((r) => `${r.title}@${r.lead_minutes}`);
    };
    assert.deepEqual(await claimed(), ["Jo's Birthday@43200", "Lunch@5760", "Sam's bday@10080", "Sunday brunch@5760"],
      "only the latest passed reminder per item, birthdays a month out, nothing for far-off events");
    assert.deepEqual(await claimed(), ["Jo's Birthday@43200", "Lunch@5760", "Sam's bday@10080", "Sunday brunch@5760"], "no duplicates");
    const kinds = await db.query(`select i.title, (select kind from public.push_delivery(d.id, d.lease_id)) as kind
      from push_private.deliveries d join public.push_items i using(item_key) order by i.title`);
    assert.deepEqual(kinds.rows.map((r) => r.kind), ["birthday", "calendar", "birthday", "all_day_event"]);
    await db.exec(`delete from push_private.deliveries; update public.push_preferences set birthday_enabled = false;`);
    assert.deepEqual(await claimed(), ["Lunch@5760", "Sunday brunch@5760"], "birthdays can be switched off separately from events");
    await db.exec(`delete from push_private.deliveries;
      update public.push_preferences set birthday_enabled = true, calendar_enabled = false, birthday_leads = '{0}';`);
    assert.deepEqual(await claimed(), [], "day-of birthday reminders wait for the day; events can be off");
  } finally {
    await db.close();
  }
});

test("water and steps nudges fire at chosen times, show progress, and stop once the goal is met", async () => {
  const db = await setup();
  try {
    await db.exec(`
      insert into public.profiles values ('${a}','UTC');
      insert into public.water_settings values ('${a}', 8);
      insert into public.water_logs values ('${a}', (now() at time zone 'UTC')::date, 3, 8);
      insert into public.push_preferences(user_id,enabled,water_enabled,water_times,steps_enabled,steps_times)
        values ('${a}',true,true,
          array[((now() - interval '10 minutes') at time zone 'UTC')::time(0), ((now() + interval '3 hours') at time zone 'UTC')::time(0)],
          true, array[((now() - interval '5 minutes') at time zone 'UTC')::time(0)]);
      insert into public.push_devices(user_id,endpoint,p256dh,auth_key)
        values ('${a}','https://fcm.googleapis.com/habit',repeat('A',87),repeat('B',22));
      select push_private.reconcile();
    `);
    const items = await db.query("select kind from public.push_items order by kind, occurs_at");
    assert.deepEqual(items.rows.map((r) => r.kind), ["steps", "steps", "water", "water", "water", "water"],
      "today's and tomorrow's nudges are scheduled");
    const sent = async () => {
      await db.query("select * from public.push_claim(100)");
      return (await db.query(`select (select title from public.push_delivery(d.id, d.lease_id)) as title
        from push_private.deliveries d join public.push_items i using(item_key) order by i.kind`)).rows.map((r) => r.title);
    };
    assert.deepEqual(await sent(), ["👟 Time to get some steps in", "💧 3 of 8 cups so far"],
      "only nudges whose time has come; steps without a goal keep the plain title");
    await db.exec(`delete from push_private.deliveries;
      update public.water_logs set cups = 8;
      insert into public.health_goals values ('${a}','steps',8000);
      insert into public.health_logs values ('${a}', (now() at time zone 'UTC')::date, 4200, null);`);
    assert.deepEqual(await sent(), ["👟 4,200 of 8,000 steps so far"], "a met goal skips the nudge");
    await db.exec(`update public.push_preferences set steps_enabled = false, water_times = '{}';
      select push_private.reconcile();`);
    const left = await db.query("select kind from public.push_items where occurs_at > now()");
    assert.deepEqual(left.rows, [], "switched-off and removed times are cleared");
  } finally {
    await db.close();
  }
});

test("instant notifications send right away, follow their toggles, and the recap lands Sunday at 7 PM", async () => {
  const db = await setup();
  try {
    await db.exec(`
      insert into public.profiles values ('${a}','UTC');
      insert into public.push_preferences(user_id,enabled) values ('${a}',true);
      insert into public.push_devices(user_id,endpoint,p256dh,auth_key)
        values ('${a}','https://fcm.googleapis.com/now',repeat('A',87),repeat('B',22));
      select push_private.notify_now('${a}','offer','i:offer:1','📨 Doug asked you to do “Dishes”');
      select push_private.notify_now('${a}','kudos','i:kudos:1','📣 Doug cheered you on');
      select push_private.notify_now('${a}','offer','i:offer:1','duplicate key is ignored');
    `);
    await assert.rejects(db.exec(`select push_private.notify_now('${a}','task','x','nope')`), /unsupported/);
    const sent = async () => {
      await db.query("select * from public.push_claim(100)");
      return (await db.query(`select p.title, p.kind from push_private.deliveries d
        cross join lateral public.push_delivery(d.id, d.lease_id) p where d.state = 'leased' order by p.kind`)).rows;
    };
    assert.deepEqual(await sent(), [
      { title: "📣 Doug cheered you on", kind: "kudos" },
      { title: "📨 Doug asked you to do “Dishes”", kind: "offer" },
    ]);
    await db.exec(`update push_private.deliveries set state = 'sent', lease_id = null, lease_until = null;
      update public.push_preferences set kudos_enabled = false;
      select push_private.notify_now('${a}','kudos','i:kudos:2','🎉 Doug sent you big kudos');
      select push_private.notify_now('${a}','offer','i:offer:2','🙅 Doug declined “Trash”');`);
    assert.deepEqual((await sent()).map((r) => r.kind), ["offer"], "a switched-off type sends nothing");

    // Saturday 2026-03-07 20:00 UTC: Sunday's 7 PM recap is within the next 36 hours.
    await db.exec("select push_private.reconcile('2026-03-07T20:00:00Z')");
    const recap = await db.query("select item_key, title, occurs_at from public.push_items where kind = 'recap'");
    assert.deepEqual(recap.rows.map((r) => [r.item_key, r.title, r.occurs_at.toISOString()]),
      [[`r:recap:${a}:2026-03-08`, "🏆 Your weekly recap is ready", "2026-03-08T19:00:00.000Z"]]);
    await db.exec("select push_private.reconcile(now() + interval '3 days')");
    assert.equal((await db.query(`select count(*)::int as n from public.push_items
      where kind in ('offer','kudos','recap') and occurs_at < now() + interval '1 day'`)).rows[0].n, 0,
      "old instant and recap notifications are tidied up");
    assert.equal((await db.query("select public.push_schema_version() as v")).rows[0].v, 2);
  } finally {
    await db.close();
  }
});

test("members can create reminder sources for their own visible items before the scheduler runs", async () => {
  const db = await setup();
  const mine = "aaaa1111-1111-4111-8111-111111111111";
  const theirs = "bbbb2222-2222-4222-8222-222222222222";
  try {
    await db.exec(`
      insert into public.profiles values ('${a}','UTC'), ('${b}','UTC');
      insert into public.tasks(id,title,kind) values ('${mine}','Mine','daily'), ('${theirs}','Theirs','daily');
      insert into public.task_assignments values ('${mine}','${a}'), ('${theirs}','${b}');
      insert into public.calendar_events(event_id,title,start_date,end_date) values ('ev','Party','2026-03-08','2026-03-09');
      select set_config('request.jwt.claim.sub','${a}',false); set role authenticated;
    `);
    const task = await db.query("select * from public.push_ensure_source($1)", [mine]);
    assert.deepEqual(task.rows, [{ source_key: `task:${mine}`, scheduler_active: false }]);
    await db.query("select * from public.push_ensure_source($1)", [mine]);
    await assert.rejects(db.query("select * from public.push_ensure_source($1)", [theirs]), /task not found/);
    await assert.rejects(db.query("select * from public.push_ensure_source(null, 'shared-calendar', 'missing')"), /event not found/);
    await assert.rejects(db.query("select * from public.push_ensure_source()"), /either a task/);
    const event = await db.query("select source_key from public.push_ensure_source(null, 'shared-calendar', 'ev')");
    await db.exec(`insert into public.push_source_settings(user_id,source_key,lead_minutes) values ('${a}','task:${mine}',30)`);
    await assert.rejects(db.exec("select push_private.scheduler_active()"), /permission denied/);
    await db.exec("reset role; select push_private.reconcile('2026-03-07T12:00:00Z');");
    const sources = await db.query("select source_key from public.push_sources order by kind, source_key");
    assert.deepEqual(sources.rows.map((r) => r.source_key), [event.rows[0].source_key, `task:${mine}`, `task:${theirs}`],
      "reconcile reuses the same keys instead of creating duplicates");
    await db.exec("select set_config('request.jwt.claim.sub','',false); set role authenticated;");
    await assert.rejects(db.query("select * from public.push_ensure_source($1)", [mine]), /not a member/);
  } finally {
    await db.close();
  }
});

test("adapter works with the real core and calendar schemas and their RLS", async () => {
  const db = new PGlite({ extensions: { pgcrypto } });
  const task = "66666666-6666-4666-8666-666666666666";
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, banned_until timestamptz);
      create table auth.identities(user_id uuid, provider text, identity_data jsonb);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      grant usage on schema auth to authenticated;
    `);
    await db.exec(await readFile(new URL("../migrations/20260101000000_lifelock_core.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../migrations/20260101000006_lifelock_task_times.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("../calendar/calendar.sql", import.meta.url), "utf8"));
    await db.exec(await readFile(new URL("./schema.sql", import.meta.url), "utf8"));
    await db.exec(`
      insert into auth.users(id,email,email_confirmed_at) values
        ('${a}','a@example.invalid',now()), ('${b}','b@example.invalid',now());
      insert into auth.identities values
        ('${a}','google','{"email":"a@example.invalid","email_verified":true}'),
        ('${b}','google','{"email":"b@example.invalid","email_verified":true}');
      insert into lifelock_private.allowlist(email) values ('a@example.invalid'),('b@example.invalid');
      insert into public.profiles(id,timezone,next_settle_date)
        values ('${a}','UTC',current_date), ('${b}','UTC',current_date);
      insert into public.tasks(id,created_by,title,kind,target,visibility)
        values ('${task}','${a}','Core task','daily',1,'shared');
      insert into public.task_assignments values ('${task}','${a}');
      select set_config('request.jwt.claim.sub','${a}',false); set role authenticated;
      select public.sync_calendar('cal','Shared','#38b6ff',jsonb_build_array(
        jsonb_build_object('event_id','instance','title','Event',
          'start_at',now()+interval '30 minutes','end_at',now()+interval '1 hour')));
      insert into public.push_preferences(user_id,enabled,task_lead_minutes,calendar_lead_minutes)
        values ('${a}',true,10080,60);
      insert into public.push_devices(user_id,endpoint,p256dh,auth_key)
        values ('${a}','https://fcm.googleapis.com/core',repeat('A',87),repeat('B',22));
      reset role;
      select push_private.reconcile();
    `);
    await db.exec(`select set_config('request.jwt.claim.sub','${b}',false); set role authenticated;`);
    const bSources = await db.query("select kind from public.push_sources");
    assert.deepEqual(bSources.rows.map((r) => r.kind), ["calendar"]);
    await assert.rejects(db.exec(`insert into public.push_source_settings(user_id,source_key) values ('${b}','task:${task}')`));
    await assert.rejects(db.exec("select push_private.reconcile()"), /permission denied/);
    await db.exec(`reset role; select public.push_claim(25);`);
    const jobs = await db.query(`
      select d.id, d.lease_id, p.source_key, p.local_date
      from push_private.deliveries d join push_private.projections p using(item_key)
      where d.state='leased' and p.user_id='${a}'`);
    const taskJob = jobs.rows.find((r) => r.source_key === `task:${task}` &&
      new Date(r.local_date).toISOString().slice(0, 10) === new Date().toISOString().slice(0, 10));
    const calendarJob = jobs.rows.find((r) => r.source_key.startsWith("calendar:"));
    assert.ok(taskJob && calendarJob);
    assert.equal((await db.query("select * from public.push_delivery($1,$2)", [taskJob.id, taskJob.lease_id])).rows.length, 1);
    await db.exec(`
      select set_config('request.jwt.claim.sub','${a}',false); set role authenticated;
      select public.set_completion('${task}',true,current_date);
      reset role;
    `);
    assert.equal((await db.query("select * from public.push_delivery($1,$2)", [taskJob.id, taskJob.lease_id])).rows.length, 0);
    await db.exec("update lifelock_private.allowlist set enabled=false where email='a@example.invalid'");
    assert.equal((await db.query("select * from public.push_delivery($1,$2)", [calendarJob.id, calendarJob.lease_id])).rows.length, 0);
    await db.exec(`
      update lifelock_private.allowlist set enabled=true where email='a@example.invalid';
      select set_config('request.jwt.claim.sub','${a}',false); set role authenticated;
      select public.sync_calendar('other','Other',null,'[]'::jsonb);
      select public.remove_calendar('cal');
      reset role;
    `);
    assert.equal((await db.query("select * from public.push_delivery($1,$2)", [calendarJob.id, calendarJob.lease_id])).rows.length, 0);
  } finally {
    await db.close();
  }
});

test("calendar.sql upgrades the single-calendar layout and keeps calendars separate", async () => {
  const db = new PGlite({ extensions: { pgcrypto } });
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, banned_until timestamptz);
      create table auth.identities(user_id uuid, provider text, identity_data jsonb);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      grant usage on schema auth to authenticated;
    `);
    await db.exec(await readFile(new URL("../migrations/20260101000000_lifelock_core.sql", import.meta.url), "utf8"));
    await db.exec(`
      insert into auth.users(id,email,email_confirmed_at) values ('${a}','a@example.invalid',now());
      insert into auth.identities values ('${a}','google','{"email":"a@example.invalid","email_verified":true}');
      insert into lifelock_private.allowlist(email) values ('a@example.invalid');
      create table public.calendar_sync(id boolean primary key default true check (id), calendar_id text not null,
        calendar_name text not null, synced_at timestamptz not null default now(), synced_by uuid not null references auth.users(id));
      create table public.calendar_events(event_id text primary key, title text not null,
        start_at timestamptz, end_at timestamptz, start_date date, end_date date);
      insert into public.calendar_sync values (true,'old','Old calendar',now(),'${a}');
      insert into public.calendar_events(event_id,title,start_date,end_date) values ('bday','Birthday','2027-01-02','2027-01-03');
    `);
    const calendarSql = await readFile(new URL("../calendar/calendar.sql", import.meta.url), "utf8");
    await db.exec(calendarSql);
    await db.exec(calendarSql);
    assert.deepEqual((await db.query("select calendar_id, event_id from public.calendar_events")).rows,
      [{ calendar_id: "old", event_id: "bday" }]);
    assert.equal((await db.query("select calendar_name from public.calendar_sources")).rows[0].calendar_name, "Old calendar");
    await db.exec(`
      select set_config('request.jwt.claim.sub','${a}',false); set role authenticated;
      select public.sync_calendar('work','Work','#ff6b9a',jsonb_build_array(
        jsonb_build_object('event_id','bday','title','Same id, other calendar','start_date','2027-01-05','end_date','2027-01-06')));
      select public.sync_calendar('old','Old calendar',null,'[]'::jsonb);
    `);
    assert.deepEqual((await db.query("select calendar_id, title from public.calendar_events")).rows,
      [{ calendar_id: "work", title: "Same id, other calendar" }]);
    await db.exec("select public.remove_calendar('work')");
    assert.equal((await db.query("select count(*)::int as n from public.calendar_events")).rows[0].n, 0);
    assert.equal((await db.query("select count(*)::int as n from public.calendar_sources")).rows[0].n, 1);
  } finally {
    await db.close();
  }
});