-- Server-authoritative task and reward model. Configure private.allowlist and
-- private.admin_secret out of band as the database owner; never via an RPC.
-- Owner provisioning: insert normalized approved Google emails into
-- lifelock_private.allowlist. To set/rotate the password, use a protected,
-- parameterized owner connection and insert/update singleton=true with
-- extensions.crypt($1, extensions.gen_salt('bf', 12)); require a strong unique
-- password of 1..72 UTF-8 bytes. Never put its plaintext in a migration.
-- Ensure database/query logs do not retain the parameter. Revoke a member by
-- setting enabled=false. Test actual Google identity_data.email_verified.
-- Rate limiting relies on committed PostgREST RPC transactions: do not expose
-- authenticated SQL connections or enable client-requested transaction rollback.
-- The companion scheduler settles all profiles while the app is closed.
-- User RPCs also catch up, in order, at most 366 days.
--
-- PostgREST contract (all JSON parameter names are required):
-- bootstrap_profile({p_timezone:"America/Los_Angeles"}); then my_state() returns
-- user_id, timezone, local_date, streak, xp, coins, freezes, level,
-- next_settle_date, caught_up. If not caught up, repeat settle_my_days().
-- save_task({p_task_id:null,p_title:"Walk",p_details:"",p_kind:"daily",
--   p_target:1,p_due_date:null,p_visibility:"shared",p_assignees:["USER_UUID"]})
-- returns the task. Kinds: daily, weekly, x_per_week, once. Targets: 1 except
-- x_per_week 1..7; due_date is required only for once. Visibility: shared or
-- owner (created_by controls editing); both kinds are visible to both members.
-- set_completion({p_task_id:"TASK_UUID",p_completed:true,p_local_date:"YYYY-MM-DD"})
-- void_task({p_task_id:"TASK_UUID",p_request_id:"UUID",p_local_date:"YYYY-MM-DD"})
-- buy_freeze({p_request_id:"UUID"}); set_timezone({p_timezone:"Europe/London"}).
-- Use my_state.local_date, not the device date. Stale completion/void requests
-- are rejected. Reuse a UUID with identical arguments when retrying purchases.
-- delete_task({p_task_id:"TASK_UUID",p_password:"..."}) returns deleted=true or
-- deleted=false with reason invalid_password/rate_limited and optional
-- retry_after_seconds; it soft-deletes even an owner-controlled task.
-- Authenticated members have SELECT, not direct writes, on profiles, tasks,
-- task_assignments, completions, task_voids, day_results and ledger. Filter
-- tasks.deleted_at IS NULL; completions have a completed boolean and local_date.
-- One-time completion can be changed after its due date without changing settled
-- history; the latest dated status wins.
-- Timezone changes require both zones to currently have the same local date.
-- Health check-in: set_step_goal({p_month:"YYYY-MM-01",p_goal:8000}) sets the DAILY step
-- goal for the month
-- of yesterday, this month or next month; a month's goal is final once set.
-- submit_health_log({p_local_date:YESTERDAY,p_screen_minutes,p_sleep_minutes,p_steps})
-- accepts any non-null subset; each value is final except through
-- correct_health_log({p_local_date,p_screen_minutes,p_sleep_minutes,p_steps,p_password}),
-- which needs the admin password, covers your own logs from the last 7 days, changes
-- only already-logged values (null = unchanged), re-scores XP and returns
-- updated=true/xp_change, or updated=false with the same reasons as delete_task.
-- XP: screen time under 240
-- minutes earns floor(10*2^((240-m)/60)), doubling per hour under 4h (3h=20,
-- 2h=40, 1h=80, 0h=160); sleep of at least 450 minutes earns 25;
-- steps >= that month's daily goal earns 10, and once the month's logged steps
-- total at least daily goal x days in the month, a one-time 100 XP bonus is added
-- (step_goals.bonus_xp; a correction that drops below the target takes it back).
-- health_logs/step_goals are readable only by their owner. submit_health_log also
-- returns step_bonus_xp.
create schema if not exists extensions;
create extension if not exists pgcrypto with schema extensions;
do $$
begin
  if not exists (select 1 from pg_extension e join pg_namespace n on n.oid = e.extnamespace
                 where e.extname = 'pgcrypto' and n.nspname = 'extensions') then
    raise exception 'pgcrypto must be installed in the extensions schema';
  end if;
end
$$;
create schema if not exists lifelock_private;
revoke all on schema lifelock_private from public, anon, authenticated;

create table lifelock_private.allowlist (
  email text primary key check (email = lower(btrim(email)) and email <> ''),
  enabled boolean not null default true
);
create table lifelock_private.admin_secret (
  singleton boolean primary key default true check (singleton),
  password_hash text not null check (password_hash ~ '^\$2[aby]\$12\$')
);
create table lifelock_private.password_limit (
  singleton boolean primary key default true check (singleton),
  window_started timestamptz not null default clock_timestamp(),
  failures integer not null default 0 check (failures >= 0)
);
insert into lifelock_private.password_limit (singleton) values (true);

create function public.is_active_member(p_user_id uuid) returns boolean
language sql stable security definer
set search_path = pg_catalog, public, lifelock_private
as $$
  select exists (
    select 1
    from auth.users u
    join lifelock_private.allowlist a on a.email = lower(u.email) and a.enabled
    join auth.identities i on i.user_id = u.id and i.provider = 'google'
    where u.id = p_user_id
      and u.email_confirmed_at is not null
      and lower(i.identity_data ->> 'email') = lower(u.email)
      and coalesce((i.identity_data ->> 'email_verified') = 'true', false)
      and (u.banned_until is null or u.banned_until <= statement_timestamp())
  )
$$;
create function public.is_member() returns boolean
language sql stable security definer
set search_path = pg_catalog, public
as $$ select public.is_active_member(auth.uid()) $$;
revoke all on function public.is_active_member(uuid) from public, anon, authenticated;
grant execute on function public.is_active_member(uuid) to service_role;
revoke all on function public.is_member() from public, anon;
grant execute on function public.is_member() to authenticated, service_role;

create table public.profiles (
  id uuid primary key references auth.users(id),
  timezone text not null,
  streak integer not null default 0 check (streak >= 0),
  xp bigint not null default 0 check (xp >= 0),
  coins bigint not null default 0 check (coins >= 0),
  freezes integer not null default 0 check (freezes >= 0),
  next_settle_date date not null,
  created_at timestamptz not null default now()
);
create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  created_by uuid not null references public.profiles(id),
  title text not null check (char_length(title) between 1 and 200),
  details text not null default '' check (char_length(details) <= 4000),
  kind text not null check (kind in ('daily', 'weekly', 'x_per_week', 'once')),
  target integer not null,
  due_date date,
  visibility text not null check (visibility in ('shared', 'owner')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  check ((kind = 'once' and due_date is not null and target = 1)
      or (kind in ('daily', 'weekly') and due_date is null and target = 1)
      or (kind = 'x_per_week' and due_date is null and target between 1 and 7))
);
create table public.task_assignments (
  task_id uuid not null references public.tasks(id),
  user_id uuid not null references public.profiles(id),
  primary key (task_id, user_id)
);
create index on public.task_assignments(user_id, task_id);
create table public.completions (
  task_id uuid not null references public.tasks(id),
  user_id uuid not null references public.profiles(id),
  local_date date not null,
  completed boolean not null default true,
  completed_at timestamptz not null default now(),
  primary key (task_id, user_id, local_date)
);
create table public.task_voids (
  task_id uuid not null references public.tasks(id),
  user_id uuid not null references public.profiles(id),
  local_date date not null,
  created_at timestamptz not null default now(),
  primary key (task_id, user_id, local_date)
);
create table public.day_results (
  user_id uuid not null references public.profiles(id),
  local_date date not null,
  timezone text not null,
  outcome text not null check (outcome in ('rewarded', 'missed', 'frozen', 'preserved')),
  streak integer not null,
  xp_awarded bigint not null,
  coins_awarded bigint not null,
  multiplier integer not null check (multiplier in (1, 2)),
  snapshot jsonb not null,
  settled_at timestamptz not null default now(),
  primary key (user_id, local_date)
);
create table public.ledger (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles(id),
  local_date date not null,
  kind text not null check (kind in ('day_reward', 'freeze_purchase', 'task_void', 'health_reward')),
  xp_delta bigint not null default 0,
  coin_delta bigint not null default 0,
  task_id uuid references public.tasks(id),
  created_at timestamptz not null default now()
);
create index on public.ledger(user_id, local_date);
create table public.step_goals (
  user_id uuid not null references public.profiles(id),
  month date not null check (extract(day from month) = 1),
  goal integer not null check (goal between 1000 and 100000),
  bonus_xp bigint not null default 0 check (bonus_xp >= 0),
  set_at timestamptz not null default now(),
  primary key (user_id, month)
);
create table public.health_logs (
  user_id uuid not null references public.profiles(id),
  local_date date not null,
  screen_minutes integer check (screen_minutes between 0 and 1440),
  sleep_minutes integer check (sleep_minutes between 0 and 1440),
  steps integer check (steps between 0 and 200000),
  step_goal integer,
  screen_xp bigint not null default 0 check (screen_xp >= 0),
  sleep_xp bigint not null default 0 check (sleep_xp >= 0),
  steps_xp bigint not null default 0 check (steps_xp >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, local_date)
);
create table lifelock_private.requests (
  user_id uuid not null references public.profiles(id),
  request_id uuid not null,
  operation text not null,
  arguments jsonb not null,
  result jsonb not null,
  primary key (user_id, request_id)
);

alter table public.profiles enable row level security;
alter table public.tasks enable row level security;
alter table public.task_assignments enable row level security;
alter table public.completions enable row level security;
alter table public.task_voids enable row level security;
alter table public.day_results enable row level security;
alter table public.ledger enable row level security;
create policy members_read on public.profiles for select to authenticated using (public.is_member());
create policy members_read on public.tasks for select to authenticated using (public.is_member());
create policy members_read on public.task_assignments for select to authenticated using (public.is_member());
create policy members_read on public.completions for select to authenticated using (public.is_member());
create policy members_read on public.task_voids for select to authenticated using (public.is_member());
create policy members_read on public.day_results for select to authenticated using (public.is_member());
create policy members_read on public.ledger for select to authenticated using (public.is_member());
revoke all on public.profiles, public.tasks, public.task_assignments, public.completions,
  public.task_voids, public.day_results, public.ledger from public, anon, authenticated;
grant select on public.profiles, public.tasks, public.task_assignments, public.completions,
  public.task_voids, public.day_results, public.ledger to authenticated;
-- Health numbers are private to each member; only the resulting XP is shared through profiles.
alter table public.step_goals enable row level security;
alter table public.health_logs enable row level security;
create policy own_read on public.step_goals for select to authenticated
  using (public.is_member() and user_id = auth.uid());
create policy own_read on public.health_logs for select to authenticated
  using (public.is_member() and user_id = auth.uid());
revoke all on public.step_goals, public.health_logs from public, anon, authenticated;
grant select on public.step_goals, public.health_logs to authenticated;

-- A single transaction lock serializes membership bootstrap, task changes,
-- settlement, and spending, including changes affecting another member's day.
create function lifelock_private.lock_app() returns void
language plpgsql volatile set search_path = pg_catalog
as $$
begin
  perform pg_advisory_xact_lock(7102498194332201);
  perform set_config('lifelock.effective_at', clock_timestamp()::text, true);
end
$$;
create function lifelock_private.effective_at() returns timestamptz
language sql stable set search_path = pg_catalog
as $$
  select coalesce(nullif(current_setting('lifelock.effective_at', true), '')::timestamptz,
                  clock_timestamp())
$$;
create function lifelock_private.require_member() returns uuid
language plpgsql stable security definer set search_path = pg_catalog, public
as $$
declare u uuid := auth.uid();
begin
  if u is null or not public.is_member() then
    raise exception 'not an approved Google member' using errcode = '42501';
  end if;
  return u;
end
$$;
create function lifelock_private.require_profile() returns uuid
language plpgsql stable security definer set search_path = pg_catalog, public
as $$
declare u uuid := lifelock_private.require_member();
begin
  if not exists (select 1 from public.profiles where id = u) then
    raise exception 'call bootstrap_profile first' using errcode = 'P0001';
  end if;
  return u;
end
$$;
create function lifelock_private.level_for(p_xp bigint) returns integer
language plpgsql immutable strict set search_path = pg_catalog
as $$
declare lo integer := 1; hi integer := 1000000000; mid integer;
begin
  while lo < hi loop
    mid := lo + (hi - lo + 1) / 2;
    if 25::numeric * (mid - 1) * (mid + 2) <= p_xp then
      lo := mid;
    else
      hi := mid - 1;
    end if;
  end loop;
  return lo;
end
$$;
create function public.level_for_xp(p_xp bigint) returns integer
language sql immutable strict security definer set search_path = pg_catalog, lifelock_private
as $$ select lifelock_private.level_for(greatest(0, p_xp)) $$;

create function lifelock_private.settle_user(p_user uuid, p_limit integer)
returns integer
language plpgsql security definer
set search_path = pg_catalog, public, lifelock_private
as $$
declare
  p public.profiles%rowtype;
  d date; today date; n integer := 0;
  item record; applicable integer; voided integer; recurring integer;
  missed boolean; snap jsonb; is_void boolean; is_done boolean;
  week_count integer; amount bigint; mult integer; outcome text;
  old_level integer;
begin
  select * into strict p from public.profiles where id = p_user for update;
  today := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p.next_settle_date > today then
    raise exception 'local date already settled; check server clock and timezone';
  end if;
  while p.next_settle_date < today and n < p_limit loop
    d := p.next_settle_date;
    applicable := 0; voided := 0; recurring := 0; missed := false; snap := '[]'::jsonb;
    for item in
      select t.* from public.tasks t
      join public.task_assignments a on a.task_id = t.id
      where a.user_id = p_user and t.deleted_at is null
        and (t.kind <> 'once' or t.due_date = d)
      order by t.id
    loop
      applicable := applicable + 1;
      if item.kind <> 'once' then recurring := recurring + 1; end if;
      select exists(select 1 from public.task_voids v
        where v.task_id = item.id and v.user_id = p_user and v.local_date = d) into is_void;
      if is_void then voided := voided + 1; end if;
      if item.kind = 'once' then
        select coalesce((select c.completed from public.completions c
          where c.task_id = item.id and c.user_id = p_user and c.local_date <= d
          order by c.local_date desc limit 1), false) into is_done;
      else
        select exists(select 1 from public.completions c
          where c.task_id = item.id and c.user_id = p_user and c.local_date = d
            and c.completed) into is_done;
      end if;
      week_count := null;
      if item.kind in ('weekly', 'x_per_week') then
        select count(*) into week_count from public.completions c
        where c.task_id = item.id and c.user_id = p_user
          and c.local_date between d - (extract(isodow from d)::integer - 1) and d
          and c.completed;
      end if;
      if not is_void and (
        (item.kind = 'daily' and not is_done) or
        (item.kind = 'once' and item.due_date = d and not is_done) or
        (item.kind in ('weekly', 'x_per_week') and extract(isodow from d) = 7 and week_count < item.target)
      ) then missed := true; end if;
      snap := snap || jsonb_build_array(jsonb_build_object(
        'task_id', item.id, 'title', item.title, 'kind', item.kind,
        'target', item.target, 'due_date', item.due_date, 'voided', is_void,
        'completed', is_done, 'week_count', week_count));
    end loop;
    amount := 0; mult := 1;
    if missed then
      if p.freezes > 0 then
        p.freezes := p.freezes - 1; outcome := 'frozen';
      else
        p.streak := 0; outcome := 'missed';
      end if;
    elsif recurring > 0 and applicable > voided then
      p.streak := p.streak + 1; outcome := 'rewarded';
      amount := least(10 + p.streak::bigint, 40);
      if p.streak % 7 = 0 then
        amount := amount + least(50 * (p.streak::bigint / 7), 300);
      end if;
      if exists (select 1 from public.day_results r
                 where r.user_id = p_user and r.local_date = d - 1
                   and (r.snapshot ->> 'leveled_up')::boolean) then
        mult := 2;
      end if;
      amount := amount * mult;
    else
      outcome := 'preserved';
    end if;
    -- Health XP awarded during day d counts toward that day's level-up check.
    old_level := lifelock_private.level_for(p.xp - coalesce((select sum(l.xp_delta) from public.ledger l
      where l.user_id = p_user and l.local_date = d and l.kind = 'health_reward'), 0)::bigint);
    p.xp := p.xp + amount;
    p.coins := p.coins + amount;
    insert into public.day_results(user_id, local_date, timezone, outcome, streak,
      xp_awarded, coins_awarded, multiplier, snapshot)
    values (p_user, d, p.timezone, outcome, p.streak, amount, amount, mult,
      jsonb_build_object('tasks', snap, 'leveled_up', lifelock_private.level_for(p.xp) > old_level));
    if amount > 0 then
      insert into public.ledger(user_id, local_date, kind, xp_delta, coin_delta)
      values (p_user, d, 'day_reward', amount, amount);
    end if;
    p.next_settle_date := d + 1;
    n := n + 1;
  end loop;
  update public.profiles set streak = p.streak, xp = p.xp, coins = p.coins,
    freezes = p.freezes, next_settle_date = p.next_settle_date where id = p_user;
  return n;
end
$$;

create function lifelock_private.settle_all() returns void
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare p record;
begin
  for p in select id from public.profiles order by id loop
    perform lifelock_private.settle_user(p.id, 366);
    if exists (select 1 from public.profiles where id = p.id
      and next_settle_date < (lifelock_private.effective_at() at time zone timezone)::date) then
      raise exception 'settlement backlog exceeds 366 days for profile %; run settle_my_days or service catch-up first', p.id;
    end if;
  end loop;
end
$$;

create function public.bootstrap_profile(p_timezone text) returns public.profiles
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_member();
  if not exists (select 1 from pg_timezone_names where name = p_timezone) then
    raise exception 'invalid IANA timezone';
  end if;
  insert into public.profiles(id, timezone, next_settle_date)
  values (u, p_timezone, (lifelock_private.effective_at() at time zone p_timezone)::date)
  on conflict (id) do nothing;
  select * into p from public.profiles where id = u;
  return p;
end
$$;

create function public.settle_my_days() returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; n integer; p public.profiles;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  n := lifelock_private.settle_user(u, 366);
  select * into p from public.profiles where id = u;
  return jsonb_build_object('settled', n, 'next_settle_date', p.next_settle_date,
    'caught_up', p.next_settle_date >= (lifelock_private.effective_at() at time zone p.timezone)::date);
end
$$;

create function public.my_state() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; caught_up boolean;
begin
  u := lifelock_private.require_profile();
  select * into strict p from public.profiles where id = u;
  d := (statement_timestamp() at time zone p.timezone)::date;
  caught_up := p.next_settle_date >= d;
  return jsonb_build_object('user_id', u, 'timezone', p.timezone, 'local_date', d,
    'streak', p.streak, 'xp', p.xp, 'coins', p.coins, 'freezes', p.freezes,
    'level', lifelock_private.level_for(p.xp), 'next_settle_date', p.next_settle_date,
    'caught_up', caught_up);
end
$$;

create function public.settle_member_days(p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare n integer; p public.profiles;
begin
  perform lifelock_private.lock_app();
  n := lifelock_private.settle_user(p_user_id, 366);
  select * into strict p from public.profiles where id = p_user_id;
  return jsonb_build_object('settled', n, 'next_settle_date', p.next_settle_date,
    'caught_up', p.next_settle_date >= (lifelock_private.effective_at() at time zone p.timezone)::date);
end
$$;

create function public.set_timezone(p_timezone text) returns public.profiles
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  if not exists (select 1 from pg_timezone_names where name = p_timezone) then
    raise exception 'invalid IANA timezone';
  end if;
  perform lifelock_private.settle_user(u, 366);
  select * into strict p from public.profiles where id = u;
  if p.next_settle_date < (lifelock_private.effective_at() at time zone p.timezone)::date then
    raise exception 'settlement backlog; call settle_my_days first';
  end if;
  if (lifelock_private.effective_at() at time zone p.timezone)::date <>
     (lifelock_private.effective_at() at time zone p_timezone)::date then
    raise exception 'timezone change requires both zones to have the same local date';
  end if;
  update public.profiles set timezone = p_timezone where id = u returning * into p;
  return p;
end
$$;

create function public.save_task(
  p_task_id uuid, p_title text, p_details text, p_kind text, p_target integer,
  p_due_date date, p_visibility text, p_assignees uuid[]
) returns public.tasks
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; t public.tasks; assignee uuid;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  if p_title is null or char_length(btrim(p_title)) not between 1 and 200
     or p_details is null or char_length(p_details) > 4000
     or p_visibility not in ('shared', 'owner') or p_visibility is null
     or p_kind is null or p_target is null
     or p_assignees is null or cardinality(p_assignees) = 0
     or array_position(p_assignees, null) is not null then
    raise exception 'invalid task fields';
  end if;
  foreach assignee in array p_assignees loop
    if not exists (select 1 from public.profiles where id = assignee)
       or not public.is_active_member(assignee) then
      raise exception 'each assignee must be an active initialized member';
    end if;
  end loop;
  if p_task_id is not null then
    select * into t from public.tasks where id = p_task_id and deleted_at is null;
    if not found then raise exception 'task not found'; end if;
    if t.visibility = 'owner' and t.created_by <> u then
      raise exception 'only the owner can edit this task' using errcode = '42501';
    end if;
  end if;
  perform lifelock_private.settle_all();
  if p_task_id is null then
    insert into public.tasks(created_by, title, details, kind, target, due_date, visibility)
    values(u, btrim(p_title), p_details, p_kind, p_target, p_due_date, p_visibility)
    returning * into t;
  else
    update public.tasks set title = btrim(p_title), details = p_details, kind = p_kind,
      target = p_target, due_date = p_due_date, visibility = p_visibility,
      updated_at = statement_timestamp()
    where id = p_task_id returning * into t;
    delete from public.task_assignments where task_id = t.id;
  end if;
  insert into public.task_assignments(task_id, user_id)
  select t.id, x from unnest(p_assignees) x on conflict do nothing;
  return t;
end
$$;

create function public.set_completion(p_task_id uuid, p_completed boolean, p_local_date date) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; t public.tasks; d date;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  if p_completed is null then raise exception 'completed is required'; end if;
  perform lifelock_private.settle_user(u, 366);
  select * into strict p from public.profiles where id = u;
  d := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p.next_settle_date < d then raise exception 'settlement backlog; call settle_my_days first'; end if;
  if p_local_date is distinct from d then
    raise exception 'stale local date; refresh before changing a completion';
  end if;
  select task.* into t from public.tasks task join public.task_assignments a on a.task_id = task.id
    where task.id = p_task_id and a.user_id = u and task.deleted_at is null;
  if not found then raise exception 'assigned active task not found'; end if;
  if t.kind = 'once' and p_completed = coalesce((select c.completed from public.completions c
       where c.task_id = p_task_id and c.user_id = u and c.local_date <= d
       order by c.local_date desc limit 1), false) then
    return jsonb_build_object('task_id', p_task_id, 'local_date', d, 'completed', p_completed);
  end if;
  if p_completed and t.kind in ('weekly', 'x_per_week')
     and not exists (select 1 from public.completions c where c.task_id = p_task_id
       and c.user_id = u and c.local_date = d and c.completed)
     and (select count(*) from public.completions c where c.task_id = p_task_id
       and c.user_id = u and c.completed
       and c.local_date between d - (extract(isodow from d)::integer - 1) and d) >= t.target then
    raise exception 'weekly target already reached';
  end if;
  insert into public.completions(task_id, user_id, local_date, completed)
  values (p_task_id, u, d, p_completed)
  on conflict (task_id, user_id, local_date) do update
    set completed = excluded.completed, completed_at = statement_timestamp()
    where completions.completed is distinct from excluded.completed;
  return jsonb_build_object('task_id', p_task_id, 'local_date', d, 'completed', p_completed);
end
$$;

create function lifelock_private.prior_request(p_user uuid, p_request uuid, p_op text, p_args jsonb)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, lifelock_private
as $$
declare r lifelock_private.requests%rowtype;
begin
  if p_request is null then raise exception 'request_id is required'; end if;
  select * into r from lifelock_private.requests where user_id = p_user and request_id = p_request;
  if found then
    if r.operation <> p_op or r.arguments <> p_args then
      raise exception 'request_id already used for a different operation';
    end if;
    return r.result;
  end if;
  return null;
end
$$;

create function public.buy_freeze(p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; result jsonb;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  result := lifelock_private.prior_request(u, p_request_id, 'buy_freeze', '{}'::jsonb);
  if result is not null then return result; end if;
  perform lifelock_private.settle_user(u, 366);
  select * into strict p from public.profiles where id = u;
  d := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p.next_settle_date < d then raise exception 'settlement backlog; call settle_my_days first'; end if;
  if p.coins < 500 then raise exception 'insufficient coins'; end if;
  update public.profiles set coins = coins - 500, freezes = freezes + 1
    where id = u returning * into p;
  insert into public.ledger(user_id, local_date, kind, coin_delta)
    values (u, d, 'freeze_purchase', -500);
  result := jsonb_build_object('local_date', d, 'coins', p.coins, 'freezes', p.freezes);
  insert into lifelock_private.requests values (u, p_request_id, 'buy_freeze', '{}'::jsonb, result);
  return result;
end
$$;

create function public.void_task(p_task_id uuid, p_request_id uuid, p_local_date date) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; result jsonb; args jsonb;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  args := jsonb_build_object('task_id', p_task_id, 'local_date', p_local_date);
  result := lifelock_private.prior_request(u, p_request_id, 'void_task', args);
  if result is not null then return result; end if;
  perform lifelock_private.settle_user(u, 366);
  select * into strict p from public.profiles where id = u;
  d := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p.next_settle_date < d then raise exception 'settlement backlog; call settle_my_days first'; end if;
  if p_local_date is distinct from d then
    raise exception 'stale local date; refresh before voiding a task';
  end if;
  if not exists(select 1 from public.tasks t join public.task_assignments a on a.task_id = t.id
    where t.id = p_task_id and a.user_id = u and t.deleted_at is null
      and (t.kind <> 'once' or t.due_date = d)) then
    raise exception 'assigned active task not found for today';
  end if;
  if not exists(select 1 from public.task_voids where task_id = p_task_id and user_id = u and local_date = d) then
    if p.coins < 100 then raise exception 'insufficient coins'; end if;
    update public.profiles set coins = coins - 100 where id = u returning * into p;
    insert into public.task_voids(task_id, user_id, local_date) values (p_task_id, u, d);
    insert into public.ledger(user_id, local_date, kind, coin_delta, task_id)
      values (u, d, 'task_void', -100, p_task_id);
  end if;
  result := jsonb_build_object('task_id', p_task_id, 'local_date', d, 'coins', p.coins, 'voided', true);
  insert into lifelock_private.requests values (u, p_request_id, 'void_task', args, result);
  return result;
end
$$;

create function lifelock_private.screen_time_xp(p_minutes integer) returns bigint
language sql immutable strict set search_path = pg_catalog
as $$
  select case when p_minutes >= 240 then 0::bigint
    else floor(10 * power(2::double precision, (240 - p_minutes) / 60.0) + 1e-9)::bigint end
$$;

-- Grants (or, after a correction, revokes) the 100 XP monthly bonus once the month's
-- logged steps total at least the daily goal times the number of days in that month.
-- Returns the XP change.
create function lifelock_private.sync_step_bonus(p_user uuid, p_month date) returns bigint
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare g public.step_goals; total bigint; target bigint; want bigint;
begin
  select * into g from public.step_goals where user_id = p_user and month = p_month for update;
  if not found then return 0; end if;
  select coalesce(sum(steps), 0) into total from public.health_logs
    where user_id = p_user and local_date >= p_month and local_date < (p_month + interval '1 month')::date;
  target := g.goal::bigint * extract(day from (p_month + interval '1 month' - interval '1 day'))::bigint;
  want := case when total >= target then 100 else 0 end;
  if want = g.bonus_xp then return 0; end if;
  update public.step_goals set bonus_xp = want where user_id = p_user and month = p_month;
  return want - g.bonus_xp;
end
$$;

create function public.set_step_goal(p_month date, p_goal integer) returns public.step_goals
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; g public.step_goals;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  select * into strict p from public.profiles where id = u;
  d := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p_month is null or p_month <> date_trunc('month', p_month)::date
     or p_month not in (date_trunc('month', d - 1)::date, date_trunc('month', d)::date,
                        (date_trunc('month', d) + interval '1 month')::date) then
    raise exception 'step goals can be set for last month (while logging yesterday), this month or next month';
  end if;
  if p_goal is null or p_goal not between 1000 and 100000 then
    raise exception 'step goal must be between 1,000 and 100,000';
  end if;
  insert into public.step_goals(user_id, month, goal) values (u, p_month, p_goal)
    on conflict do nothing returning * into g;
  if g.user_id is null then raise exception 'the step goal for this month is already set'; end if;
  return g;
end
$$;

create function public.submit_health_log(p_local_date date, p_screen_minutes integer,
  p_sleep_minutes integer, p_steps integer) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; h public.health_logs; goal integer; earned bigint := 0;
        bonus bigint := 0;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  perform lifelock_private.settle_user(u, 366);
  select * into strict p from public.profiles where id = u;
  d := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p.next_settle_date < d then raise exception 'settlement backlog; call settle_my_days first'; end if;
  if p_local_date is distinct from d - 1 then
    raise exception 'only yesterday can be logged; refresh and try again';
  end if;
  if p_screen_minutes is null and p_sleep_minutes is null and p_steps is null then
    raise exception 'enter at least one value';
  end if;
  if p_screen_minutes not between 0 and 1440 or p_sleep_minutes not between 0 and 1440 then
    raise exception 'times must be between 0 and 24 hours';
  end if;
  if p_steps not between 0 and 200000 then raise exception 'steps must be between 0 and 200,000'; end if;
  insert into public.health_logs(user_id, local_date) values (u, p_local_date) on conflict do nothing;
  select * into strict h from public.health_logs where user_id = u and local_date = p_local_date;
  -- Each value is final once logged; resubmitting the same value is a harmless retry.
  if h.screen_minutes is not null and p_screen_minutes is distinct from h.screen_minutes and p_screen_minutes is not null
     or h.sleep_minutes is not null and p_sleep_minutes is distinct from h.sleep_minutes and p_sleep_minutes is not null
     or h.steps is not null and p_steps is distinct from h.steps and p_steps is not null then
    raise exception 'a value for yesterday was already logged and cannot be changed';
  end if;
  if p_steps is not null and h.steps is null then
    select s.goal into goal from public.step_goals s
      where s.user_id = u and s.month = date_trunc('month', p_local_date)::date;
    if goal is null then raise exception 'set your step goal for this month first'; end if;
    h.steps := p_steps; h.step_goal := goal;
    h.steps_xp := case when p_steps >= goal then 10 else 0 end;
    earned := earned + h.steps_xp;
  end if;
  if p_screen_minutes is not null and h.screen_minutes is null then
    h.screen_minutes := p_screen_minutes;
    h.screen_xp := lifelock_private.screen_time_xp(p_screen_minutes);
    earned := earned + h.screen_xp;
  end if;
  if p_sleep_minutes is not null and h.sleep_minutes is null then
    h.sleep_minutes := p_sleep_minutes;
    h.sleep_xp := case when p_sleep_minutes >= 450 then 25 else 0 end;
    earned := earned + h.sleep_xp;
  end if;
  update public.health_logs set screen_minutes = h.screen_minutes, sleep_minutes = h.sleep_minutes,
    steps = h.steps, step_goal = h.step_goal, screen_xp = h.screen_xp, sleep_xp = h.sleep_xp,
    steps_xp = h.steps_xp, updated_at = statement_timestamp()
    where user_id = u and local_date = p_local_date returning * into h;
  if p_steps is not null then
    bonus := lifelock_private.sync_step_bonus(u, date_trunc('month', p_local_date)::date);
    earned := earned + bonus;
  end if;
  if earned > 0 then
    update public.profiles set xp = xp + earned where id = u returning * into p;
    insert into public.ledger(user_id, local_date, kind, xp_delta) values (u, d, 'health_reward', earned);
  end if;
  return to_jsonb(h) || jsonb_build_object('xp_earned', earned, 'step_bonus_xp', bonus, 'xp', p.xp,
    'level', lifelock_private.level_for(p.xp));
end
$$;

-- Returns null when the admin password is correct (and resets the shared failure
-- counter), otherwise {reason: invalid_password|rate_limited[, retry_after_seconds]}.
-- Callers must hold lock_app() and must not raise after a failed check, so that
-- the failure count is committed.
create function lifelock_private.verify_admin_password(p_password text) returns jsonb
language plpgsql security definer set search_path = pg_catalog, lifelock_private, extensions
as $$
declare lim lifelock_private.password_limit%rowtype; h text; ok boolean := false; secs integer;
begin
  select * into strict lim from lifelock_private.password_limit where singleton for update;
  if clock_timestamp() >= lim.window_started + interval '15 minutes' then
    update lifelock_private.password_limit set failures = 0, window_started = clock_timestamp()
      where singleton returning * into lim;
  end if;
  if lim.failures >= 5 then
    secs := greatest(1, ceil(extract(epoch from (lim.window_started + interval '15 minutes' - clock_timestamp())))::integer);
    return jsonb_build_object('reason', 'rate_limited', 'retry_after_seconds', secs);
  end if;
  select password_hash into h from lifelock_private.admin_secret where singleton;
  if h is not null and p_password is not null and octet_length(p_password) between 1 and 72 then
    ok := (extensions.crypt(p_password, h) = h);
  end if;
  if not ok then
    update lifelock_private.password_limit set failures = failures + 1 where singleton;
    return jsonb_build_object('reason', 'invalid_password');
  end if;
  update lifelock_private.password_limit set failures = 0, window_started = clock_timestamp() where singleton;
  return null;
end
$$;

-- Admin-password correction of your own check-in from the last 7 days. Only values
-- that were already logged can be changed; null leaves a value unchanged. XP is
-- recomputed and the difference (possibly negative) is applied today.
create function public.correct_health_log(p_local_date date, p_screen_minutes integer,
  p_sleep_minutes integer, p_steps integer, p_password text) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; h public.health_logs; denied jsonb; delta bigint;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  perform lifelock_private.settle_user(u, 366);
  select * into strict p from public.profiles where id = u;
  d := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p.next_settle_date < d then raise exception 'settlement backlog; call settle_my_days first'; end if;
  if p_local_date is null or p_local_date not between d - 7 and d - 1 then
    raise exception 'only check-ins from the last 7 days can be corrected';
  end if;
  select * into h from public.health_logs where user_id = u and local_date = p_local_date;
  if not found then raise exception 'nothing was logged for that day'; end if;
  if p_screen_minutes is null and p_sleep_minutes is null and p_steps is null then
    raise exception 'enter at least one corrected value';
  end if;
  if p_screen_minutes is not null and h.screen_minutes is null
     or p_sleep_minutes is not null and h.sleep_minutes is null
     or p_steps is not null and h.steps is null then
    raise exception 'only values that were already logged can be corrected';
  end if;
  if p_screen_minutes not between 0 and 1440 or p_sleep_minutes not between 0 and 1440 then
    raise exception 'times must be between 0 and 24 hours';
  end if;
  if p_steps not between 0 and 200000 then raise exception 'steps must be between 0 and 200,000'; end if;
  denied := lifelock_private.verify_admin_password(p_password);
  if denied is not null then return jsonb_build_object('updated', false) || denied; end if;
  delta := -(h.screen_xp + h.sleep_xp + h.steps_xp);
  if p_screen_minutes is not null then
    h.screen_minutes := p_screen_minutes;
    h.screen_xp := lifelock_private.screen_time_xp(p_screen_minutes);
  end if;
  if p_sleep_minutes is not null then
    h.sleep_minutes := p_sleep_minutes;
    h.sleep_xp := case when p_sleep_minutes >= 450 then 25 else 0 end;
  end if;
  if p_steps is not null then
    h.steps := p_steps;
    h.steps_xp := case when p_steps >= h.step_goal then 10 else 0 end;
  end if;
  delta := delta + h.screen_xp + h.sleep_xp + h.steps_xp;
  update public.health_logs set screen_minutes = h.screen_minutes, sleep_minutes = h.sleep_minutes,
    steps = h.steps, screen_xp = h.screen_xp, sleep_xp = h.sleep_xp, steps_xp = h.steps_xp,
    updated_at = statement_timestamp()
    where user_id = u and local_date = p_local_date returning * into h;
  if p_steps is not null then
    delta := delta + lifelock_private.sync_step_bonus(u, date_trunc('month', p_local_date)::date);
  end if;
  if delta <> 0 then
    update public.profiles set xp = xp + delta where id = u returning * into p;
    insert into public.ledger(user_id, local_date, kind, xp_delta) values (u, d, 'health_reward', delta);
  end if;
  return to_jsonb(h) || jsonb_build_object('updated', true, 'xp_change', delta, 'xp', p.xp,
    'level', lifelock_private.level_for(p.xp));
end
$$;

create function public.delete_task(p_task_id uuid, p_password text) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; denied jsonb;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  if not exists (select 1 from public.tasks where id = p_task_id and deleted_at is null) then
    raise exception 'task not found';
  end if;
  denied := lifelock_private.verify_admin_password(p_password);
  if denied is not null then return jsonb_build_object('deleted', false) || denied; end if;
  perform lifelock_private.settle_all();
  update public.tasks set deleted_at = statement_timestamp(), updated_at = statement_timestamp()
    where id = p_task_id;
  return jsonb_build_object('deleted', true, 'task_id', p_task_id);
end
$$;

revoke all on all tables in schema lifelock_private from public, anon, authenticated;
revoke all on all functions in schema lifelock_private from public, anon, authenticated;
revoke all on function public.level_for_xp(bigint) from public, anon;
revoke all on function public.bootstrap_profile(text) from public, anon;
revoke all on function public.settle_my_days() from public, anon;
revoke all on function public.my_state() from public, anon;
revoke all on function public.settle_member_days(uuid) from public, anon, authenticated;
revoke all on function public.set_timezone(text) from public, anon;
revoke all on function public.save_task(uuid,text,text,text,integer,date,text,uuid[]) from public, anon;
revoke all on function public.set_completion(uuid,boolean,date) from public, anon;
revoke all on function public.buy_freeze(uuid) from public, anon;
revoke all on function public.void_task(uuid,uuid,date) from public, anon;
revoke all on function public.delete_task(uuid,text) from public, anon;
revoke all on function public.set_step_goal(date,integer) from public, anon;
revoke all on function public.submit_health_log(date,integer,integer,integer) from public, anon;
revoke all on function public.correct_health_log(date,integer,integer,integer,text) from public, anon;
grant execute on function public.level_for_xp(bigint) to authenticated, service_role;
grant execute on function public.bootstrap_profile(text), public.settle_my_days(), public.my_state(),
  public.set_timezone(text), public.save_task(uuid,text,text,text,integer,date,text,uuid[]),
  public.set_completion(uuid,boolean,date), public.buy_freeze(uuid),
  public.void_task(uuid,uuid,date), public.delete_task(uuid,text),
  public.set_step_goal(date,integer), public.submit_health_log(date,integer,integer,integer),
  public.correct_health_log(date,integer,integer,integer,text) to authenticated;
grant execute on function public.settle_member_days(uuid) to service_role;
