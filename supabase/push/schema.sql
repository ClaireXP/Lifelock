-- Install after the main and calendar schemas. Run as the database owner.
begin;

create schema if not exists push_private;
revoke all on schema push_private from public, anon, authenticated;

create table if not exists public.push_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  task_lead_minutes integer not null default 60 check (task_lead_minutes between 0 and 10080),
  calendar_lead_minutes integer not null default 15 check (calendar_lead_minutes between 0 and 10080)
);
-- task_lead_minutes applies to tasks due at the end of their day; this one to tasks with a time.
alter table public.push_preferences add column if not exists timed_task_lead_minutes integer not null default 30
  check (timed_task_lead_minutes between 0 and 10080);
-- Per-type switches: tasks without a time, tasks with a time, calendar events.
alter table public.push_preferences add column if not exists task_enabled boolean not null default true;
alter table public.push_preferences add column if not exists timed_task_enabled boolean not null default true;
alter table public.push_preferences add column if not exists calendar_enabled boolean not null default true;

-- Several reminders per type (minutes before). Null falls back to the single *_lead_minutes column.
create or replace function push_private.valid_leads(p_leads integer[], p_max integer)
returns boolean language sql immutable set search_path = '' as $$
  select p_leads is null or (cardinality(p_leads) between 1 and 8
    and not exists (select 1 from unnest(p_leads) l where l is null or l < 0 or l > p_max))
$$;
alter table public.push_preferences add column if not exists task_leads integer[]
  check (push_private.valid_leads(task_leads, 10080));
alter table public.push_preferences add column if not exists timed_task_leads integer[]
  check (push_private.valid_leads(timed_task_leads, 10080));
alter table public.push_preferences add column if not exists calendar_leads integer[]
  check (push_private.valid_leads(calendar_leads, 10080));
-- Birthdays are all-day events reminded at 9 AM; default: a week before and the day of.
alter table public.push_preferences add column if not exists birthday_enabled boolean not null default true;
alter table public.push_preferences add column if not exists birthday_leads integer[] not null default '{10080,0}'
  check (push_private.valid_leads(birthday_leads, 86400));

-- Titles like "Alex's Birthday", "bday", "B-day", plus Google's contact Birthdays calendar.
create or replace function push_private.is_birthday(p_title text, p_calendar_id text)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_title ~* '(birthday|\mb[-'']?day\M)', false)
    or coalesce(p_calendar_id like 'addressbook#contacts@%', false)
$$;

create table if not exists public.push_items (
  item_key text primary key check (length(item_key) between 1 and 200),
  kind text not null check (kind in ('task', 'calendar')),
  title text not null check (length(title) between 1 and 200),
  occurs_at timestamptz not null,
  active boolean not null default true,
  revision uuid not null default gen_random_uuid(),
  published_at timestamptz not null default now()
);
-- Water and steps nudges are scheduled items too (see reconcile).
alter table public.push_items drop constraint if exists push_items_kind_check;
alter table public.push_items add constraint push_items_kind_check
  check (kind in ('task', 'calendar', 'water', 'steps', 'offer', 'kudos', 'recap'));
-- Sent right away: task requests & replies and kudos; plus the Sunday-evening weekly recap. On by default.
alter table public.push_preferences add column if not exists offer_enabled boolean not null default true;
alter table public.push_preferences add column if not exists kudos_enabled boolean not null default true;
alter table public.push_preferences add column if not exists recap_enabled boolean not null default true;

-- Nudges at set times of day, skipped once that day's goal is met. Off until switched on.
alter table public.push_preferences add column if not exists water_enabled boolean not null default false;
alter table public.push_preferences add column if not exists water_times time[] not null default '{10:00,13:00,16:00,19:00}'
  check (cardinality(water_times) <= 12);
alter table public.push_preferences add column if not exists steps_enabled boolean not null default false;
alter table public.push_preferences add column if not exists steps_times time[] not null default '{12:00,17:00,20:00}'
  check (cardinality(steps_times) <= 12);

-- Today's progress toward the water (cups) or steps goal; goal is null when none is set.
-- plpgsql so this file still installs before the health tables are checked.
create or replace function push_private.habit_progress(p_kind text, p_user uuid, p_day date)
returns table (done numeric, goal numeric) language plpgsql stable security definer set search_path = '' as $$
begin
  if p_kind = 'water' then
    return query select
      coalesce((select l.cups from public.water_logs l where l.user_id = p_user and l.local_date = p_day), 0)::numeric,
      coalesce((select l.goal_cups from public.water_logs l where l.user_id = p_user and l.local_date = p_day),
        (select g.daily_target from public.health_goals g where g.user_id = p_user and g.metric = 'water'),
        (select s.goal_cups from public.water_settings s where s.user_id = p_user))::numeric;
  else
    return query select
      coalesce((select h.steps from public.health_logs h where h.user_id = p_user and h.local_date = p_day), 0)::numeric,
      coalesce((select h.step_goal from public.health_logs h where h.user_id = p_user and h.local_date = p_day),
        (select g.daily_target from public.health_goals g where g.user_id = p_user and g.metric = 'steps'))::numeric;
  end if;
end $$;

-- Tasks and events always qualify; a nudge only within an hour of its time and while the goal isn't met.
create or replace function push_private.habit_due(p_kind text, p_user uuid, p_at timestamptz)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare v_done numeric; v_goal numeric;
begin
  if p_kind not in ('water', 'steps') then return true; end if;
  if p_at < now() - interval '1 hour' then return false; end if;
  select h.done, h.goal into v_done, v_goal from push_private.habit_progress(p_kind, p_user,
    (p_at at time zone (select p.timezone from public.profiles p where p.id = p_user))::date) h;
  return v_goal is null or v_done < v_goal;
end $$;

-- The bold line of a nudge, with progress as of sending.
create or replace function push_private.habit_title(p_kind text, p_user uuid, p_at timestamptz, p_title text)
returns text language plpgsql stable security definer set search_path = '' as $$
declare v_done numeric; v_goal numeric;
begin
  if p_kind not in ('water', 'steps') then return p_title; end if;
  select h.done, h.goal into v_done, v_goal from push_private.habit_progress(p_kind, p_user,
    (p_at at time zone (select p.timezone from public.profiles p where p.id = p_user))::date) h;
  if v_goal is null then return p_title; end if;
  if p_kind = 'water' then
    return format('💧 %s of %s cups so far', trim_scale(v_done), trim_scale(v_goal));
  end if;
  return format('👟 %s of %s steps so far', to_char(v_done, 'FM999,999,990'), to_char(v_goal, 'FM999,999,990'));
end $$;
revoke all on function push_private.habit_progress(text, uuid, date), push_private.habit_due(text, uuid, timestamptz),
  push_private.habit_title(text, uuid, timestamptz, text) from public, anon, authenticated, service_role;

create table if not exists public.push_item_recipients (
  item_key text not null references public.push_items(item_key) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (item_key, user_id)
);

create table if not exists public.push_item_settings (
  user_id uuid not null references auth.users(id) on delete cascade,
  item_key text not null references public.push_items(item_key) on delete cascade,
  enabled boolean not null default true,
  lead_minutes integer check (lead_minutes between 0 and 10080),
  primary key (user_id, item_key),
  foreign key (item_key, user_id) references public.push_item_recipients(item_key, user_id) on delete cascade
);

create table if not exists public.push_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique check (length(endpoint) between 1 and 2048),
  p256dh text not null check (length(p256dh) between 80 and 100),
  auth_key text not null check (length(auth_key) between 20 and 30),
  created_at timestamptz not null default now()
);

-- A revision changes only when notification content or its scheduled instant changes.
create or replace function push_private.item_revision() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (new.kind, new.title, new.occurs_at, new.active)
     is distinct from (old.kind, old.title, old.occurs_at, old.active) then
    new.revision := gen_random_uuid();
  else
    new.revision := old.revision;
  end if;
  new.published_at := now();
  return new;
end $$;
drop trigger if exists push_item_revision on public.push_items;
create trigger push_item_revision before update on public.push_items
for each row execute function push_private.item_revision();

-- Bound the amount of fan-out and reject non-browser push destinations.
create or replace function push_private.check_device() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.endpoint !~ '^https://(fcm[.]googleapis[.]com|updates[.]push[.]services[.]mozilla[.]com|([a-z0-9-]+[.])*push[.]apple[.]com|([a-z0-9-]+[.])*notify[.]windows[.]com)(/[^[:space:]#]*)?$'
     or new.p256dh !~ '^[A-Za-z0-9_-]+={0,2}$'
     or new.auth_key !~ '^[A-Za-z0-9_-]+={0,2}$' then
    raise exception 'invalid push subscription' using errcode = '22023';
  end if;
  if tg_op = 'UPDATE' and (new.id <> old.id or new.user_id <> old.user_id) then
    raise exception 'device ownership cannot change' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.user_id::text, 127));
  if (select count(*) from public.push_devices d where d.user_id = new.user_id and d.id <> new.id) >= 20 then
    raise exception 'device limit reached' using errcode = '22023';
  end if;
  return new;
end $$;
drop trigger if exists push_check_device on public.push_devices;
create trigger push_check_device before insert or update on public.push_devices
for each row execute function push_private.check_device();

alter table public.push_preferences enable row level security;
alter table public.push_items enable row level security;
alter table public.push_item_recipients enable row level security;
alter table public.push_item_settings enable row level security;
alter table public.push_devices enable row level security;
revoke all on public.push_preferences, public.push_items, public.push_item_recipients,
  public.push_item_settings, public.push_devices from public, anon, authenticated;
grant select, insert, update, delete on public.push_preferences, public.push_item_settings,
  public.push_devices to authenticated;
grant select on public.push_items, public.push_item_recipients to authenticated;
grant all on public.push_preferences, public.push_items, public.push_item_recipients,
  public.push_item_settings, public.push_devices to service_role;

drop policy if exists push_preferences_own on public.push_preferences;
drop policy if exists push_devices_own on public.push_devices;
drop policy if exists push_recipients_own on public.push_item_recipients;
drop policy if exists push_items_recipient on public.push_items;
drop policy if exists push_settings_own on public.push_item_settings;
create policy push_preferences_own on public.push_preferences for all to authenticated
  using (public.is_member() and user_id = auth.uid())
  with check (public.is_member() and user_id = auth.uid());
create policy push_devices_own on public.push_devices for all to authenticated
  using (public.is_member() and user_id = auth.uid())
  with check (public.is_member() and user_id = auth.uid());
create policy push_recipients_own on public.push_item_recipients for select to authenticated
  using (public.is_member() and user_id = auth.uid());
create policy push_items_recipient on public.push_items for select to authenticated
  using (public.is_member() and exists (
    select 1 from public.push_item_recipients r where r.item_key = push_items.item_key and r.user_id = auth.uid()
  ));
create policy push_settings_own on public.push_item_settings for all to authenticated
  using (public.is_member() and user_id = auth.uid())
  with check (public.is_member() and user_id = auth.uid() and exists (
    select 1 from public.push_item_recipients r where r.item_key = push_item_settings.item_key and r.user_id = auth.uid()
  ));

create table if not exists push_private.deliveries (
  id bigint generated always as identity primary key,
  item_key text not null references public.push_items(item_key) on delete cascade,
  revision uuid not null,
  device_id uuid not null references public.push_devices(id) on delete cascade,
  state text not null default 'pending' check (state in ('pending','leased','sent','failed')),
  attempts integer not null default 0,
  next_attempt timestamptz not null default now(),
  lease_id uuid,
  lease_until timestamptz,
  unique (item_key, revision, device_id)
);
create index if not exists push_deliveries_ready on push_private.deliveries (next_attempt) where state in ('pending', 'leased');
-- One delivery per reminder time; -1 marks rows from before multiple reminders existed.
alter table push_private.deliveries add column if not exists lead_minutes integer not null default -1;
alter table push_private.deliveries drop constraint if exists deliveries_item_key_revision_device_id_key;
do $$ begin
  if not exists (select 1 from pg_catalog.pg_constraint where conname = 'deliveries_item_revision_device_lead_key') then
    alter table push_private.deliveries add constraint deliveries_item_revision_device_lead_key
      unique (item_key, revision, device_id, lead_minutes);
  end if;
end $$;
create table if not exists push_private.test_limits (
  user_id uuid primary key references auth.users(id) on delete cascade,
  last_test timestamptz not null
);

-- BEGIN RECONCILIATION ADAPTER
create table if not exists public.push_sources (
  source_key text primary key,
  kind text not null check (kind in ('task', 'calendar')),
  task_id uuid unique,
  calendar_id text,
  event_id text,
  check ((kind = 'task' and task_id is not null and calendar_id is null and event_id is null)
      or (kind = 'calendar' and task_id is null and calendar_id is not null and event_id is not null))
);
-- Calendar IDs and instance IDs need not fit in a PostgreSQL btree index entry.
alter table public.push_sources drop constraint if exists push_sources_calendar_id_event_id_key;
create table if not exists public.push_source_settings (
  user_id uuid not null references auth.users(id) on delete cascade,
  source_key text not null references public.push_sources(source_key) on delete cascade,
  enabled boolean not null default true,
  lead_minutes integer check (lead_minutes between 0 and 10080),
  primary key (user_id, source_key)
);
alter table public.push_sources enable row level security;
alter table public.push_source_settings enable row level security;
revoke all on public.push_sources, public.push_source_settings from public, anon, authenticated;
grant select on public.push_sources to authenticated;
grant select, insert, update, delete on public.push_source_settings to authenticated;
grant all on public.push_sources, public.push_source_settings to service_role;

drop policy if exists push_source_visible on public.push_sources;
drop policy if exists push_source_settings_own on public.push_source_settings;
create policy push_source_visible on public.push_sources for select to authenticated
using (public.is_member() and (
  (kind = 'task' and exists (
    select 1 from public.task_assignments a join public.tasks t on t.id = a.task_id
    where a.user_id = auth.uid() and a.task_id = push_sources.task_id and t.deleted_at is null
  )) or (kind = 'calendar' and exists (
    select 1 from public.calendar_events e
    where e.calendar_id = push_sources.calendar_id and e.event_id = push_sources.event_id
  ))
));
create policy push_source_settings_own on public.push_source_settings for all to authenticated
using (public.is_member() and user_id = auth.uid()
  and exists (select 1 from public.push_sources s where s.source_key = push_source_settings.source_key))
with check (public.is_member() and user_id = auth.uid()
  and exists (select 1 from public.push_sources s where s.source_key = push_source_settings.source_key));

create table if not exists push_private.projections (
  item_key text primary key references public.push_items(item_key) on delete cascade,
  source_key text not null references public.push_sources(source_key),
  user_id uuid not null references auth.users(id) on delete cascade,
  local_date date
);
create index if not exists push_projections_source_user on push_private.projections (source_key, user_id);

-- Used both by reconciliation and immediately before each network send.
create or replace function push_private.source_eligible(
  p_source text, p_user uuid, p_day date, p_when timestamptz, p_title text
) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.push_sources s
    join public.profiles p on p.id = p_user
    where s.source_key = p_source and public.is_active_member(p_user) and (
      (s.kind = 'task' and exists (
        select 1 from public.tasks t join public.task_assignments a
          on a.task_id = t.id and a.user_id = p_user
        where t.id = s.task_id and t.deleted_at is null and t.title = p_title
          and p_day is not null
          and coalesce(p_day + t.due_time, (p_day + 1)::timestamp - interval '1 second') at time zone p.timezone = p_when
          and not exists (select 1 from public.task_voids v
            where v.task_id = t.id and v.user_id = p_user and v.local_date = p_day)
          and (
            (t.kind = 'daily' and not exists (
              select 1 from public.completions c where c.task_id = t.id and c.user_id = p_user
                and c.local_date = p_day and c.completed
            )) or
            (t.kind = 'once' and t.due_date = p_day and not coalesce((
              select c.completed from public.completions c
              where c.task_id = t.id and c.user_id = p_user and c.local_date <= p_day
              order by c.local_date desc limit 1
            ), false)) or
            (t.kind in ('weekly', 'x_per_week') and extract(isodow from p_day) = 7 and
              -- Each completion counts its "times" (older databases without the column count 1).
              (select coalesce(sum(coalesce((to_jsonb(c) ->> 'times')::integer, 1)), 0) from public.completions c
                where c.task_id = t.id and c.user_id = p_user and c.completed
                  and c.local_date between p_day - 6 and p_day) < t.target)
          )
      )) or (s.kind = 'calendar' and exists (
        select 1 from public.calendar_events e
        where e.calendar_id = s.calendar_id and e.event_id = s.event_id
          and coalesce(nullif(btrim(e.title), ''), 'Calendar event')::text <> ''
          and left(coalesce(nullif(btrim(e.title), ''), 'Calendar event'), 200) = p_title
          and coalesce(e.start_at, (e.start_date + time '09:00') at time zone p.timezone) = p_when
      ))
    )
  )
$$;
revoke all on function push_private.source_eligible(text,uuid,date,timestamptz,text)
  from public, anon, authenticated, service_role;

-- Called only by the owner/owner-run cron; never accepts recipients from clients.
create or replace function push_private.reconcile(p_now timestamptz default now())
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_now is null then raise exception 'p_now must not be null'; end if;
  -- Match the source writers' transaction locks; never observe a partial snapshot.
  perform pg_catalog.pg_advisory_xact_lock(7102498194332201);
  perform pg_catalog.pg_advisory_xact_lock(772091641);
  create temporary table if not exists push_stage (
    item_key text primary key, source_key text not null, user_id uuid not null,
    local_date date, kind text not null, title text not null, occurs_at timestamptz not null
  ) on commit drop;
  truncate table pg_temp.push_stage;

  insert into public.push_sources(source_key, kind, task_id)
    select 'task:' || t.id::text, 'task', t.id
    from public.tasks t where t.deleted_at is null
      and exists (select 1 from public.task_assignments a where a.task_id = t.id)
    on conflict (source_key) do nothing;
  insert into public.push_sources(source_key, kind, calendar_id, event_id)
    select 'calendar:' || encode(sha256(convert_to(jsonb_build_array(e.calendar_id, e.event_id)::text, 'UTF8')), 'hex'),
      'calendar', e.calendar_id, e.event_id
    from public.calendar_events e
    on conflict (source_key) do nothing;

  insert into pg_temp.push_stage(item_key, source_key, user_id, local_date, kind, title, occurs_at)
  select 'r:task:' || t.id::text || ':' || p.id::text || ':' || to_char(d.day, 'YYYY-MM-DD'),
    s.source_key, p.id, d.day, 'task', t.title, d.deadline
  from public.tasks t
  join public.task_assignments a on a.task_id = t.id
  join public.profiles p on p.id = a.user_id
  join public.push_sources s on s.task_id = t.id
  cross join lateral (
    -- A task with a time is due at that local time; otherwise at the end of its day.
    select day, coalesce(day + t.due_time, (day + 1)::timestamp - interval '1 second')
        at time zone p.timezone as deadline
    from (select (p_now at time zone p.timezone)::date + n as day from generate_series(0, 9) n) days
  ) d
  where t.deleted_at is null and d.deadline >= p_now - interval '24 hours'
    and (t.kind = 'daily' or (t.kind = 'once' and t.due_date = d.day)
      or (t.kind in ('weekly', 'x_per_week') and extract(isodow from d.day) = 7))
    and push_private.source_eligible(s.source_key, p.id, d.day, d.deadline, t.title);

  insert into pg_temp.push_stage(item_key, source_key, user_id, local_date, kind, title, occurs_at)
  select 'r:cal:' || substring(s.source_key from 10) || ':' || p.id::text,
    s.source_key, p.id, null, 'calendar', event.title, event.starts
  from public.calendar_events e
  join public.push_sources s on s.kind = 'calendar' and s.calendar_id = e.calendar_id and s.event_id = e.event_id
  cross join public.profiles p
  cross join lateral (
    select left(coalesce(nullif(btrim(e.title), ''), 'Calendar event'), 200) as title,
      coalesce(e.start_at, (e.start_date + time '09:00') at time zone p.timezone) as starts
  ) event
  where event.starts between p_now - interval '24 hours'
      and p_now + case when push_private.is_birthday(event.title, e.calendar_id) then interval '62 days' else interval '10 days' end
    and push_private.source_eligible(s.source_key, p.id, null, event.starts, event.title);

  insert into public.push_items(item_key, kind, title, occurs_at, active)
    select item_key, kind, title, occurs_at, true from pg_temp.push_stage order by item_key
    on conflict (item_key) do update set kind = excluded.kind, title = excluded.title,
      occurs_at = excluded.occurs_at, active = true
    where (public.push_items.kind, public.push_items.title, public.push_items.occurs_at, public.push_items.active)
      is distinct from (excluded.kind, excluded.title, excluded.occurs_at, true);
  insert into push_private.projections(item_key, source_key, user_id, local_date)
    select item_key, source_key, user_id, local_date from pg_temp.push_stage
    on conflict (item_key) do update set source_key = excluded.source_key,
      user_id = excluded.user_id, local_date = excluded.local_date;
  insert into public.push_item_recipients(item_key, user_id)
    select item_key, user_id from pg_temp.push_stage on conflict do nothing;
  update public.push_items i set active = false
    where i.active and exists (select 1 from push_private.projections p where p.item_key = i.item_key)
      and not exists (select 1 from pg_temp.push_stage s where s.item_key = i.item_key);
  delete from public.push_item_recipients r using push_private.projections p
    where r.item_key = p.item_key
      and not exists (select 1 from pg_temp.push_stage s where s.item_key = r.item_key and s.user_id = r.user_id);
  delete from public.push_items i using push_private.projections p
    where i.item_key = p.item_key and not i.active and i.occurs_at < p_now - interval '9 days';

  -- Water and steps nudges for today and tomorrow at each person's chosen times.
  create temporary table if not exists push_habit_stage (
    item_key text primary key, user_id uuid not null, kind text not null, title text not null, occurs_at timestamptz not null
  ) on commit drop;
  truncate table pg_temp.push_habit_stage;
  insert into pg_temp.push_habit_stage
  select distinct on (h.item_key) h.item_key, h.user_id, h.kind, h.title, h.occurs_at from (
    select 'r:habit:' || x.kind || ':' || p.user_id::text || ':' || to_char(d.day, 'YYYY-MM-DD') || ':' || to_char(t.at, 'HH24MI') as item_key,
      p.user_id, x.kind, x.title, (d.day + t.at) at time zone pr.timezone as occurs_at
    from public.push_preferences p
    join public.profiles pr on pr.id = p.user_id
    cross join lateral (values ('water', p.water_enabled, p.water_times, '💧 Time for some water'),
      ('steps', p.steps_enabled, p.steps_times, '👟 Time to get some steps in')) x(kind, enabled, times, title)
    cross join lateral unnest(x.times) t(at)
    cross join lateral (select (p_now at time zone pr.timezone)::date + n as day from generate_series(0, 1) n) d
    where p.enabled and x.enabled and public.is_active_member(p.user_id)
  ) h where h.occurs_at between p_now - interval '1 hour' and p_now + interval '36 hours';
  insert into public.push_items(item_key, kind, title, occurs_at, active)
    select item_key, kind, title, occurs_at, true from pg_temp.push_habit_stage order by item_key
    on conflict (item_key) do update set title = excluded.title, occurs_at = excluded.occurs_at, active = true
    where (public.push_items.title, public.push_items.occurs_at, public.push_items.active)
      is distinct from (excluded.title, excluded.occurs_at, true);
  insert into public.push_item_recipients(item_key, user_id)
    select item_key, user_id from pg_temp.push_habit_stage on conflict do nothing;
  -- Drop upcoming nudges that were switched off or moved, and old ones once they can no longer send.
  delete from public.push_items i
    where i.kind in ('water', 'steps')
      and not exists (select 1 from pg_temp.push_habit_stage s where s.item_key = i.item_key)
      and (i.occurs_at > p_now or i.occurs_at < p_now - interval '2 days');

  -- Weekly recap: Sunday at 7 PM local. Switching it off stops the send (lead_set), so no cleanup is needed.
  create temporary table if not exists push_recap_stage (
    item_key text primary key, user_id uuid not null, occurs_at timestamptz not null
  ) on commit drop;
  truncate table pg_temp.push_recap_stage;
  insert into pg_temp.push_recap_stage
  select 'r:recap:' || p.user_id::text || ':' || to_char(d.day, 'YYYY-MM-DD'), p.user_id,
    (d.day + time '19:00') at time zone pr.timezone
  from public.push_preferences p
  join public.profiles pr on pr.id = p.user_id
  cross join lateral (select (p_now at time zone pr.timezone)::date + n as day from generate_series(0, 1) n) d
  where p.enabled and p.recap_enabled and extract(isodow from d.day) = 7 and public.is_active_member(p.user_id)
    and (d.day + time '19:00') at time zone pr.timezone between p_now - interval '1 hour' and p_now + interval '36 hours';
  insert into public.push_items(item_key, kind, title, occurs_at, active)
    select item_key, 'recap', '🏆 Your weekly recap is ready', occurs_at, true from pg_temp.push_recap_stage order by item_key
    on conflict (item_key) do nothing;
  insert into public.push_item_recipients(item_key, user_id)
    select item_key, user_id from pg_temp.push_recap_stage on conflict do nothing;
  -- Instant and recap notifications only send within a day, then get tidied up.
  delete from public.push_items i
    where i.kind in ('offer', 'kudos', 'recap') and i.occurs_at < p_now - interval '2 days';
end $$;
revoke all on function push_private.reconcile(timestamptz) from public, anon, authenticated, service_role;

-- Queues a notification to send now (task requests & replies, kudos). Called by the app's database triggers.
create or replace function push_private.notify_now(p_user uuid, p_kind text, p_key text, p_title text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_kind not in ('offer', 'kudos') then raise exception 'unsupported instant kind %', p_kind; end if;
  insert into public.push_items(item_key, kind, title, occurs_at, active)
    values (left(p_key, 200), p_kind, left(p_title, 200), now(), true)
    on conflict (item_key) do nothing;
  insert into public.push_item_recipients(item_key, user_id) values (left(p_key, 200), p_user) on conflict do nothing;
end $$;
revoke all on function push_private.notify_now(uuid, text, text, text) from public, anon, authenticated, service_role;

-- The app checks this to tell whether this file needs rerunning. Bump it whenever this file changes.
create or replace function public.push_schema_version() returns integer
language sql immutable set search_path = '' as $$ select 2 $$;
revoke all on function public.push_schema_version() from public, anon;
grant execute on function public.push_schema_version() to authenticated, service_role;

-- True when the owner-created 'lifelock-push' cron job exists and is active; null when it can't be checked.
create or replace function push_private.scheduler_active()
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare v_active boolean;
begin
  if pg_catalog.to_regclass('cron.job') is null then return false; end if;
  execute 'select exists (select 1 from cron.job where jobname = $1 and active)' into v_active using 'lifelock-push';
  return coalesce(v_active, false);
exception when insufficient_privilege then return null;
end $$;
revoke all on function push_private.scheduler_active() from public, anon, authenticated, service_role;

-- Lets a member open reminder settings for a visible item before the scheduler's next reconciliation.
-- Keys match reconcile(); eligibility is still rechecked by reconcile and before every send.
create or replace function public.push_ensure_source(
  p_task_id uuid default null, p_calendar_id text default null, p_event_id text default null
) returns table (source_key text, scheduler_active boolean)
language plpgsql security definer set search_path = '' as $$
declare v_key text;
begin
  if not public.is_member() then raise exception 'not a member' using errcode = '42501'; end if;
  if p_task_id is not null and p_calendar_id is null and p_event_id is null then
    if not exists (select 1 from public.task_assignments a join public.tasks t on t.id = a.task_id
        where a.task_id = p_task_id and a.user_id = auth.uid() and t.deleted_at is null) then
      raise exception 'task not found' using errcode = 'P0002';
    end if;
    v_key := 'task:' || p_task_id::text;
    insert into public.push_sources(source_key, kind, task_id) values (v_key, 'task', p_task_id)
      on conflict do nothing;
  elsif p_task_id is null and p_calendar_id is not null and p_event_id is not null then
    if not exists (select 1 from public.calendar_events e
        where e.calendar_id = p_calendar_id and e.event_id = p_event_id) then
      raise exception 'event not found' using errcode = 'P0002';
    end if;
    v_key := 'calendar:' || encode(sha256(convert_to(jsonb_build_array(p_calendar_id, p_event_id)::text, 'UTF8')), 'hex');
    insert into public.push_sources(source_key, kind, calendar_id, event_id)
      values (v_key, 'calendar', p_calendar_id, p_event_id)
      on conflict do nothing;
  else
    raise exception 'pass either a task ID or a calendar and event ID' using errcode = '22023';
  end if;
  return query select v_key, push_private.scheduler_active();
end $$;
revoke all on function public.push_ensure_source(uuid, text, text) from public, anon;
grant execute on function public.push_ensure_source(uuid, text, text) to authenticated;
-- END RECONCILIATION ADAPTER

-- A trusted adapter publishes a complete snapshot of an individual source item.
create or replace function public.push_publish_item(
  p_item_key text, p_kind text, p_title text, p_occurs_at timestamptz,
  p_active boolean, p_recipient_ids uuid[]
) returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_recipient_ids is null or array_position(p_recipient_ids, null) is not null then
    raise exception 'recipient IDs must be a non-null array without nulls' using errcode = '22023';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_item_key, 128));
  insert into public.push_items(item_key, kind, title, occurs_at, active)
    values (p_item_key, p_kind, p_title, p_occurs_at, p_active)
  on conflict (item_key) do update set
    kind = excluded.kind, title = excluded.title, occurs_at = excluded.occurs_at, active = excluded.active;
  delete from public.push_item_recipients
    where item_key = p_item_key and not (user_id = any(p_recipient_ids));
  insert into public.push_item_recipients(item_key, user_id)
    select p_item_key, u from unnest(p_recipient_ids) as u
    on conflict do nothing;
end $$;

-- The reminder times (minutes before) that apply to one item for one person, or null when its type is off.
create or replace function push_private.lead_set(
  p public.push_preferences, p_kind text, p_timed boolean, p_birthday boolean, p_override integer
) returns integer[] language sql stable set search_path = '' as $$
  select case when not x.enabled then null when p_override is not null then array[p_override] else x.leads end
  from (select
    case when p_kind = 'water' then p.water_enabled
         when p_kind = 'steps' then p.steps_enabled
         when p_kind = 'offer' then p.offer_enabled
         when p_kind = 'kudos' then p.kudos_enabled
         when p_kind = 'recap' then p.recap_enabled
         when p_kind = 'calendar' and p_birthday then p.birthday_enabled
         when p_kind = 'calendar' then p.calendar_enabled
         when p_timed then p.timed_task_enabled else p.task_enabled end as enabled,
    case when p_kind in ('water', 'steps', 'offer', 'kudos', 'recap') then array[0]
         when p_kind = 'calendar' and p_birthday then coalesce(p.birthday_leads, array[10080, 0])
         when p_kind = 'calendar' then coalesce(p.calendar_leads, array[p.calendar_lead_minutes])
         when p_timed then coalesce(p.timed_task_leads, array[p.timed_task_lead_minutes])
         else coalesce(p.task_leads, array[p.task_lead_minutes]) end as leads) x
$$;
revoke all on function push_private.lead_set(public.push_preferences, text, boolean, boolean, integer)
  from public, anon, authenticated, service_role;

-- Service-only: create due work and lease a bounded batch, including abandoned leases.
create or replace function public.push_claim(p_limit integer default 25)
returns table (delivery_id bigint, lease_id uuid)
language plpgsql security definer set search_path = '' as $$
begin
  delete from push_private.deliveries q using public.push_items i
    where q.item_key = i.item_key and i.occurs_at < now() - interval '7 days';
  update push_private.deliveries q set state = 'failed', lease_id = null, lease_until = null
    where q.state = 'leased' and q.lease_until <= now() and q.attempts >= 5;
  -- Only the latest reminder time that has passed is sent, so missed earlier ones aren't sent in a burst.
  insert into push_private.deliveries(item_key, revision, device_id, lead_minutes)
  select i.item_key, i.revision, d.id, pick.lead
  from public.push_items i
  join public.push_item_recipients r on r.item_key = i.item_key
  join public.push_preferences p on p.user_id = r.user_id and p.enabled
  join public.push_devices d on d.user_id = r.user_id
  left join public.push_item_settings s on s.item_key = i.item_key and s.user_id = r.user_id
  left join push_private.projections pr on pr.item_key = i.item_key
  left join public.push_source_settings ss on ss.source_key = pr.source_key and ss.user_id = r.user_id
  left join public.push_sources src on src.source_key = pr.source_key
  left join public.tasks tk on tk.id = src.task_id
  cross join lateral (select push_private.lead_set(p, i.kind, tk.due_time is not null,
    push_private.is_birthday(i.title, src.calendar_id), coalesce(s.lead_minutes, ss.lead_minutes)) as leads) ls
  cross join lateral (select min(l) as lead from unnest(ls.leads) l
    where i.occurs_at - make_interval(mins => l) <= now()) pick
  where i.active and coalesce(s.enabled, true) and coalesce(ss.enabled, true) and public.is_active_member(r.user_id)
    and (pr.item_key is null or (pr.user_id = r.user_id
      and push_private.source_eligible(pr.source_key, pr.user_id, pr.local_date, i.occurs_at, i.title)))
    and pick.lead is not null
    and i.occurs_at >= now() - interval '24 hours'
    and push_private.habit_due(i.kind, r.user_id, i.occurs_at)
    -- A reminder sent before multiple reminders existed already covers times that had passed by then.
    and not exists (select 1 from push_private.deliveries old
      where old.item_key = i.item_key and old.revision = i.revision and old.device_id = d.id
        and old.lead_minutes = -1 and old.next_attempt >= i.occurs_at - make_interval(mins => pick.lead))
  order by i.item_key, d.id
  on conflict (item_key, revision, device_id, lead_minutes) do nothing;

  return query
  with selected as (
    select q.id from push_private.deliveries q
    where ((q.state = 'pending' and q.next_attempt <= now())
       or (q.state = 'leased' and q.lease_until <= now()))
      and q.attempts < 5
    order by q.next_attempt, q.id
    for update skip locked limit greatest(1, least(coalesce(p_limit,25), 100))
  )
  update push_private.deliveries q
    set state = 'leased', lease_id = gen_random_uuid(), lease_until = now() + interval '2 minutes',
        attempts = q.attempts + 1
  from selected where q.id = selected.id
  returning q.id, q.lease_id;
end $$;

-- Recheck entitlement, settings and revision immediately before network delivery.
-- kind is 'task', 'calendar', 'all_day_event', 'birthday', 'water', 'steps', 'offer', 'kudos' or 'recap' so the phone can word it.
drop function if exists public.push_delivery(bigint, uuid);
create function public.push_delivery(p_id bigint, p_lease uuid)
returns table (endpoint text, p256dh text, auth_key text, title text, kind text, item_key text, occurs_at timestamptz)
language sql security definer set search_path = '' as $$
  select d.endpoint, d.p256dh, d.auth_key, push_private.habit_title(i.kind, d.user_id, i.occurs_at, i.title),
    case when i.kind <> 'calendar' then i.kind
         when push_private.is_birthday(i.title, src.calendar_id) then 'birthday'
         when exists (select 1 from public.calendar_events ce where ce.calendar_id = src.calendar_id
           and ce.event_id = src.event_id and ce.start_date is not null) then 'all_day_event'
         else 'calendar' end,
    i.item_key, i.occurs_at
  from push_private.deliveries q
  join public.push_devices d on d.id = q.device_id
  join public.push_items i on i.item_key = q.item_key and i.revision = q.revision and i.active
  join public.push_item_recipients r on r.item_key = i.item_key and r.user_id = d.user_id
  join public.push_preferences p on p.user_id = d.user_id and p.enabled
  left join public.push_item_settings s on s.item_key = i.item_key and s.user_id = d.user_id
  left join push_private.projections pr on pr.item_key = i.item_key
  left join public.push_source_settings ss on ss.source_key = pr.source_key and ss.user_id = d.user_id
  left join public.push_sources src on src.source_key = pr.source_key
  left join public.tasks tk on tk.id = src.task_id
  cross join lateral (select push_private.lead_set(p, i.kind, tk.due_time is not null,
    push_private.is_birthday(i.title, src.calendar_id), coalesce(s.lead_minutes, ss.lead_minutes)) as leads) ls
  where q.id = p_id and q.state = 'leased' and q.lease_id = p_lease and q.lease_until > now()
    and coalesce(s.enabled, true) and coalesce(ss.enabled, true) and public.is_active_member(d.user_id)
    and (pr.item_key is null or (pr.user_id = d.user_id
      and push_private.source_eligible(pr.source_key, pr.user_id, pr.local_date, i.occurs_at, i.title)))
    and i.occurs_at >= now() - interval '24 hours'
    and push_private.habit_due(i.kind, d.user_id, i.occurs_at)
    and exists (select 1 from unnest(ls.leads) l
      where (q.lead_minutes = -1 or l = q.lead_minutes) and i.occurs_at - make_interval(mins => l) <= now())
$$;

-- If a preference change moved the fire time into the future, retry instead of losing it.
create or replace function public.push_finish(
  p_id bigint, p_lease uuid, p_result text,
  p_endpoint text default null, p_p256dh text default null, p_auth_key text default null
)
returns void language plpgsql security definer set search_path = '' as $$
declare q push_private.deliveries%rowtype;
begin
  if p_result not in ('sent','retry','expired','cancel','failed') then raise exception 'invalid result'; end if;
  select * into q from push_private.deliveries
    where id = p_id and state = 'leased' and lease_id = p_lease for update;
  if not found then return; end if;
  if p_result = 'expired' then
    delete from public.push_devices where id = q.device_id and endpoint = p_endpoint
      and p256dh = p_p256dh and auth_key = p_auth_key;
    -- If the device was replaced during the send, retain it and reconsider the work.
    delete from push_private.deliveries where id = q.id;
  elsif p_result = 'cancel' then
    -- Removing the row permits re-creation if a setting or membership is later restored.
    delete from push_private.deliveries where id = q.id;
  else
    update push_private.deliveries set
      state = case when p_result = 'sent' then 'sent' when p_result = 'failed' or attempts >= 5 then 'failed' else 'pending' end,
      next_attempt = now() + (least(3600, 30 * power(2, greatest(0, attempts - 1))) * interval '1 second'),
      lease_id = null, lease_until = null where id = q.id;
  end if;
end $$;

-- Atomic per-account rate limit; test always targets only the authenticated account.
create or replace function public.push_test_devices(p_user_id uuid)
returns table (endpoint text, p256dh text, auth_key text)
language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_active_member(p_user_id) then raise exception 'not a member' using errcode = '42501'; end if;
  insert into push_private.test_limits(user_id, last_test) values (p_user_id, now())
  on conflict (user_id) do update set last_test = excluded.last_test
    where push_private.test_limits.last_test <= now() - interval '60 seconds';
  if not found then raise exception 'test rate limited' using errcode = 'P0001'; end if;
  return query select d.endpoint, d.p256dh, d.auth_key from public.push_devices d where d.user_id = p_user_id;
end $$;

revoke all on function public.push_claim(integer), public.push_delivery(bigint,uuid),
  public.push_finish(bigint,uuid,text,text,text,text), public.push_test_devices(uuid),
  public.push_publish_item(text,text,text,timestamptz,boolean,uuid[]) from public, anon, authenticated;
grant execute on function public.push_claim(integer), public.push_delivery(bigint,uuid),
  public.push_finish(bigint,uuid,text,text,text,text), public.push_test_devices(uuid),
  public.push_publish_item(text,text,text,timestamptz,boolean,uuid[]) to service_role;
commit;
