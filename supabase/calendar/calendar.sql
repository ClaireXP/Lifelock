-- Apply after the core migration. Synced calendars are intentionally shared by both members.
-- Safe to rerun: it also upgrades the earlier single-calendar layout (calendar_sync) in place.
create table if not exists public.calendar_sources (
  calendar_id text primary key check (length(calendar_id) between 1 and 1000),
  calendar_name text not null check (length(calendar_name) between 1 and 300),
  color text check (color is null or color ~ '^#[0-9a-fA-F]{6}$'),
  synced_at timestamptz not null default now(),
  synced_by uuid not null references auth.users(id)
);

create table if not exists public.calendar_events (
  calendar_id text not null,
  event_id text not null,
  title text not null check (length(title) <= 300),
  start_at timestamptz,
  end_at timestamptz,
  start_date date,
  end_date date,
  primary key (calendar_id, event_id),
  check (
    (start_at is not null and end_at is not null and start_at <= end_at
      and start_date is null and end_date is null)
    or (start_date is not null and end_date is not null and start_date < end_date
      and start_at is null and end_at is null)
  )
);

-- Upgrade from the single-calendar layout: tag existing events with their calendar.
alter table public.calendar_events add column if not exists calendar_id text;
do $$
begin
  if to_regclass('public.calendar_sync') is not null then
    insert into public.calendar_sources(calendar_id, calendar_name, synced_at, synced_by)
      select calendar_id, calendar_name, synced_at, synced_by from public.calendar_sync where id
      on conflict (calendar_id) do nothing;
    update public.calendar_events
      set calendar_id = (select calendar_id from public.calendar_sync where id)
      where calendar_id is null;
  end if;
  delete from public.calendar_events where calendar_id is null;
  if (select array_length(conkey, 1) from pg_constraint
      where conrelid = 'public.calendar_events'::regclass and contype = 'p') = 1 then
    alter table public.calendar_events drop constraint calendar_events_pkey;
    alter table public.calendar_events add primary key (calendar_id, event_id);
  end if;
  if not exists (select 1 from pg_constraint
      where conrelid = 'public.calendar_events'::regclass and conname = 'calendar_events_source_fkey') then
    alter table public.calendar_events add constraint calendar_events_source_fkey
      foreign key (calendar_id) references public.calendar_sources(calendar_id) on delete cascade;
  end if;
end
$$;
alter table public.calendar_events alter column calendar_id set not null;
create index if not exists calendar_events_start_date on public.calendar_events (start_date);
create index if not exists calendar_events_start_at on public.calendar_events (start_at);

alter table public.calendar_sources enable row level security;
alter table public.calendar_events enable row level security;
revoke all on public.calendar_sources, public.calendar_events from anon, authenticated;
grant select on public.calendar_sources, public.calendar_events to authenticated;
drop policy if exists "members can read calendar sources" on public.calendar_sources;
drop policy if exists "members can read shared calendar events" on public.calendar_events;
create policy "members can read calendar sources" on public.calendar_sources
  for select to authenticated using (public.is_member());
create policy "members can read shared calendar events" on public.calendar_events
  for select to authenticated using (public.is_member());

drop function if exists public.replace_calendar_snapshot(text, text, jsonb);

-- Replaces one calendar's cached events atomically; other calendars are untouched.
create or replace function public.sync_calendar(
  p_calendar_id text, p_calendar_name text, p_color text, p_events jsonb
) returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if not public.is_member() then raise exception 'Not an authorized member'; end if;
  if p_calendar_id is null or length(p_calendar_id) not between 1 and 1000
    or p_calendar_name is null or length(p_calendar_name) not between 1 and 300
    or (p_color is not null and p_color !~ '^#[0-9a-fA-F]{6}$')
    or jsonb_typeof(p_events) is distinct from 'array'
    or jsonb_array_length(p_events) > 5000 then
    raise exception 'Invalid calendar snapshot';
  end if;
  perform pg_advisory_xact_lock(772091641);
  if not exists (select 1 from public.calendar_sources where calendar_id = p_calendar_id)
    and (select count(*) from public.calendar_sources) >= 20 then
    raise exception 'You can sync up to 20 calendars';
  end if;
  insert into public.calendar_sources(calendar_id, calendar_name, color, synced_at, synced_by)
    values (p_calendar_id, p_calendar_name, p_color, now(), auth.uid())
    on conflict (calendar_id) do update set calendar_name = excluded.calendar_name,
      color = excluded.color, synced_at = excluded.synced_at, synced_by = excluded.synced_by;
  -- Supabase's safeupdate guard rejects a DELETE without a WHERE clause.
  delete from public.calendar_events where calendar_id = p_calendar_id;
  insert into public.calendar_events(calendar_id, event_id, title, start_at, end_at, start_date, end_date)
    select p_calendar_id, event_id, title, start_at, end_at, start_date, end_date
    from jsonb_to_recordset(p_events) as e(
      event_id text, title text, start_at timestamptz, end_at timestamptz,
      start_date date, end_date date
    );
end;
$$;

create or replace function public.remove_calendar(p_calendar_id text) returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if not public.is_member() then raise exception 'Not an authorized member'; end if;
  perform pg_advisory_xact_lock(772091641);
  delete from public.calendar_sources where calendar_id = p_calendar_id;
end;
$$;
revoke all on function public.sync_calendar(text, text, text, jsonb) from public, anon;
revoke all on function public.remove_calendar(text) from public, anon;
grant execute on function public.sync_calendar(text, text, text, jsonb) to authenticated;
grant execute on function public.remove_calendar(text) to authenticated;