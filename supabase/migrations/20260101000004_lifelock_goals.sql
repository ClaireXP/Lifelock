-- Health goals: each member sets one daily target per metric (water cups, screen-time
-- limit in minutes, sleep minutes, steps). The first value is chosen freely; after
-- that only admin_set_health_goal (admin password) can change it.
--   Daily:   +10 XP for each metric you hit (water >= goal, screen <= limit,
--            sleep >= goal, steps >= goal).
--   Weekly (Mon-Sun) and monthly: the target is the daily goal for every day of the
--   period (days before the goal was first set don't count). Water, sleep and steps
--   earn the bonus as soon as the period total reaches the target; screen time earns
--   it once every day of the period is logged and the total stays within the limit.
--   Week: +50 XP +25 coins. Month: +200 XP +100 coins. Corrections that undo a
--   bonus take it back (coins only down to zero; re-earning never pays twice).
-- Both members can read each other's goals, health logs and bonuses.
-- Run after 20260101000003_lifelock_water.sql. Replaces the old step-goal system.

create table public.health_goals (
  user_id uuid not null references public.profiles(id),
  metric text not null check (metric in ('water', 'screen', 'sleep', 'steps')),
  daily_target numeric(8,1) not null,
  started_on date not null,
  set_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, metric),
  constraint health_goals_range check (case metric
    when 'water' then daily_target between 1 and 30
    when 'screen' then daily_target between 15 and 1440
    when 'sleep' then daily_target between 60 and 1440
    else daily_target between 1000 and 100000 end)
);
create table public.goal_bonuses (
  user_id uuid not null references public.profiles(id),
  metric text not null check (metric in ('water', 'screen', 'sleep', 'steps')),
  period text not null check (period in ('week', 'month')),
  period_start date not null,
  active boolean not null default true,
  xp bigint not null check (xp >= 0),
  coins_held bigint not null default 0 check (coins_held >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, metric, period, period_start)
);
alter table public.health_logs add column if not exists screen_goal integer;
alter table public.health_logs add column if not exists sleep_goal integer;
alter table public.water_logs add column if not exists xp bigint not null default 0 check (xp >= 0);

alter table public.health_goals enable row level security;
alter table public.goal_bonuses enable row level security;
create policy members_read on public.health_goals for select to authenticated using (public.is_member());
create policy members_read on public.goal_bonuses for select to authenticated using (public.is_member());
revoke all on public.health_goals, public.goal_bonuses from public, anon, authenticated;
grant select on public.health_goals, public.goal_bonuses to authenticated;
-- Partners can now see each other's check-in numbers.
drop policy if exists own_read on public.health_logs;
create policy members_read on public.health_logs for select to authenticated using (public.is_member());

-- Carry over existing goals: the latest monthly step goal and the current water goal.
insert into public.health_goals(user_id, metric, daily_target, started_on)
select distinct on (user_id) user_id, 'steps', goal, month from public.step_goals order by user_id, month desc
on conflict do nothing;
insert into public.health_goals(user_id, metric, daily_target, started_on)
select s.user_id, 'water', s.goal_cups,
  coalesce((select min(l.local_date) from public.water_logs l where l.user_id = s.user_id),
           (now() at time zone p.timezone)::date)
from public.water_settings s join public.profiles p on p.id = s.user_id
on conflict do nothing;

create function lifelock_private.goal_period(p_user uuid, p_metric text, p_start date, p_end date)
returns table(total numeric, target numeric, days integer, logged integer)
language sql stable security definer set search_path = pg_catalog, public
as $$
  with g as (
    select daily_target, started_on from public.health_goals where user_id = p_user and metric = p_metric
  ), days as (
    select gs::date as day from g, generate_series(greatest(p_start, g.started_on), p_end - 1, interval '1 day') gs
  ), vals as (
    select case p_metric when 'water' then w.cups when 'screen' then h.screen_minutes
             when 'sleep' then h.sleep_minutes else h.steps end::numeric as value,
           coalesce(case p_metric when 'water' then w.goal_cups when 'screen' then h.screen_goal
             when 'sleep' then h.sleep_goal else h.step_goal end, (select daily_target from g))::numeric as goal
    from days d
    left join public.health_logs h on p_metric <> 'water' and h.user_id = p_user and h.local_date = d.day
    left join public.water_logs w on p_metric = 'water' and w.user_id = p_user and w.local_date = d.day
  )
  select coalesce(sum(value), 0), coalesce(sum(goal), 0), count(*)::integer, count(value)::integer from vals
$$;

-- Awards or takes back one weekly/monthly bonus, applying XP/coins to the profile.
-- Returns {metric, period, period_start, change: earned|revoked|null, xp, coins}.
create function lifelock_private.sync_goal_bonus(p_user uuid, p_metric text, p_period text, p_day date, p_today date)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare s date; e date; st record; earned boolean; b public.goal_bonuses; bonus_xp bigint; bonus_coins bigint;
        dx bigint := 0; dc bigint := 0; change text; have bigint;
begin
  if p_period = 'week' then
    s := date_trunc('week', p_day)::date; e := s + 7; bonus_xp := 50; bonus_coins := 25;
  else
    s := date_trunc('month', p_day)::date; e := (s + interval '1 month')::date; bonus_xp := 200; bonus_coins := 100;
  end if;
  select * into st from lifelock_private.goal_period(p_user, p_metric, s, e);
  earned := coalesce(st.days, 0) > 0 and case when p_metric = 'screen'
    then st.logged = st.days and st.total <= st.target else st.total >= st.target end;
  select * into b from public.goal_bonuses
    where user_id = p_user and metric = p_metric and period = p_period and period_start = s for update;
  if earned and not coalesce(b.active, false) then
    dx := bonus_xp; dc := bonus_coins - coalesce(b.coins_held, 0); change := 'earned';
    insert into public.goal_bonuses(user_id, metric, period, period_start, active, xp, coins_held)
      values (p_user, p_metric, p_period, s, true, bonus_xp, bonus_coins)
      on conflict (user_id, metric, period, period_start) do update
        set active = true, xp = excluded.xp, coins_held = excluded.coins_held, updated_at = statement_timestamp();
  elsif not earned and coalesce(b.active, false) then
    select coins into strict have from public.profiles where id = p_user;
    dx := -b.xp; dc := -least(have, b.coins_held); change := 'revoked';
    update public.goal_bonuses set active = false, coins_held = coins_held + dc, updated_at = statement_timestamp()
      where user_id = p_user and metric = p_metric and period = p_period and period_start = s;
  end if;
  if dx <> 0 or dc <> 0 then
    update public.profiles set xp = greatest(0, xp + dx), coins = coins + dc where id = p_user;
    insert into public.ledger(user_id, local_date, kind, xp_delta, coin_delta)
      values (p_user, p_today, 'health_reward', dx, dc);
  end if;
  return jsonb_build_object('metric', p_metric, 'period', p_period, 'period_start', s, 'change', change,
    'xp', dx, 'coins', dc);
end
$$;

-- Re-checks the week and month containing p_day; returns only the bonuses that changed.
create function lifelock_private.sync_goal_periods(p_user uuid, p_metric text, p_day date, p_today date)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare r jsonb; changes jsonb := '[]'::jsonb; per text;
begin
  if not exists (select 1 from public.health_goals where user_id = p_user and metric = p_metric) then
    return changes;
  end if;
  foreach per in array array['week', 'month'] loop
    r := lifelock_private.sync_goal_bonus(p_user, p_metric, per, p_day, p_today);
    if r ->> 'change' is not null then changes := changes || jsonb_build_array(r); end if;
  end loop;
  return changes;
end
$$;

-- Water's daily +10 XP follows the day's total (undoing cups takes it back), then the
-- task check-off and weekly/monthly bonuses are re-synced.
create function lifelock_private.sync_water_day(p_user uuid, p_day date, p_today date) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare l public.water_logs; want bigint; changes jsonb := '[]'::jsonb;
begin
  select * into l from public.water_logs where user_id = p_user and local_date = p_day for update;
  if found then
    want := case when l.cups >= l.goal_cups then 10 else 0 end;
    if want <> l.xp then
      update public.water_logs set xp = want where user_id = p_user and local_date = p_day;
      update public.profiles set xp = greatest(0, xp + want - l.xp) where id = p_user;
      insert into public.ledger(user_id, local_date, kind, xp_delta) values (p_user, p_today, 'health_reward', want - l.xp);
      changes := jsonb_build_array(jsonb_build_object('metric', 'water', 'period', 'day', 'period_start', p_day,
        'change', case when want > 0 then 'earned' else 'revoked' end, 'xp', want - l.xp, 'coins', 0));
    end if;
  end if;
  perform lifelock_private.sync_water_completion(p_user, p_day);
  return changes || lifelock_private.sync_goal_periods(p_user, 'water', p_day, p_today);
end
$$;

create function lifelock_private.clean_goal(p_metric text, p_target numeric) returns numeric
language plpgsql immutable set search_path = pg_catalog
as $$
declare v numeric; ok boolean;
begin
  if p_metric is null or p_metric not in ('water', 'screen', 'sleep', 'steps') then
    raise exception 'unknown goal';
  end if;
  v := case when p_metric = 'water' then round(p_target * 2) / 2 else round(p_target) end;
  ok := case p_metric
      when 'water' then v between 1 and 30
      when 'screen' then v between 15 and 1440
      when 'sleep' then v between 60 and 1440
      else v between 1000 and 100000 end;
  if not coalesce(ok, false) then
    raise exception using message = case p_metric
      when 'water' then 'water goal must be between 1 and 30 cups'
      when 'screen' then 'screen time limit must be between 15 minutes and 24 hours'
      when 'sleep' then 'sleep goal must be between 1 and 24 hours'
      else 'step goal must be between 1,000 and 100,000' end;
  end if;
  return v;
end
$$;

-- Applies a water goal to the water settings/task and today's log.
create function lifelock_private.apply_water_goal(p_user uuid, p_goal numeric, p_today date) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
begin
  update public.water_settings set goal_cups = p_goal, updated_at = statement_timestamp() where user_id = p_user;
  update public.water_logs set goal_cups = p_goal, updated_at = statement_timestamp()
    where user_id = p_user and local_date = p_today;
  return lifelock_private.sync_water_day(p_user, p_today, p_today);
end
$$;

-- First-time goal for a metric. Once set, only admin_set_health_goal can change it.
create function public.set_health_goal(p_metric text, p_target numeric) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; v numeric; g public.health_goals; changes jsonb := '[]'::jsonb;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  perform lifelock_private.settle_user(u, 366);
  select * into strict p from public.profiles where id = u;
  d := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p.next_settle_date < d then raise exception 'settlement backlog; call settle_my_days first'; end if;
  v := lifelock_private.clean_goal(p_metric, p_target);
  -- Check-ins log yesterday, so a new screen/sleep/steps goal already covers yesterday.
  insert into public.health_goals(user_id, metric, daily_target, started_on)
    values (u, p_metric, v, case when p_metric = 'water' then d else d - 1 end)
    on conflict do nothing returning * into g;
  if g.user_id is null then
    raise exception 'this goal is locked; the admin password is needed to change it';
  end if;
  if p_metric = 'water' then changes := lifelock_private.apply_water_goal(u, v, d); end if;
  return to_jsonb(g) || jsonb_build_object('bonuses', changes);
end
$$;

create function public.admin_set_health_goal(p_metric text, p_target numeric, p_password text) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; v numeric; g public.health_goals; denied jsonb;
        changes jsonb := '[]'::jsonb;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  perform lifelock_private.settle_user(u, 366);
  select * into strict p from public.profiles where id = u;
  d := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p.next_settle_date < d then raise exception 'settlement backlog; call settle_my_days first'; end if;
  v := lifelock_private.clean_goal(p_metric, p_target);
  denied := lifelock_private.verify_admin_password(p_password);
  if denied is not null then return jsonb_build_object('updated', false) || denied; end if;
  insert into public.health_goals(user_id, metric, daily_target, started_on)
    values (u, p_metric, v, case when p_metric = 'water' then d else d - 1 end)
    on conflict (user_id, metric) do update set daily_target = excluded.daily_target, updated_at = statement_timestamp()
    returning * into g;
  if p_metric = 'water' then
    changes := lifelock_private.apply_water_goal(u, v, d);
  else
    changes := lifelock_private.sync_goal_periods(u, p_metric, d - 1, d);
    if date_trunc('week', d) <> date_trunc('week', d - 1) or date_trunc('month', d) <> date_trunc('month', d - 1) then
      changes := changes || lifelock_private.sync_goal_periods(u, p_metric, d, d);
    end if;
  end if;
  select * into strict p from public.profiles where id = u;
  return jsonb_build_object('updated', true, 'goal', to_jsonb(g), 'bonuses', changes, 'xp', p.xp, 'coins', p.coins);
end
$$;

create or replace function public.submit_health_log(p_local_date date, p_screen_minutes integer,
  p_sleep_minutes integer, p_steps integer) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; h public.health_logs; earned bigint := 0;
        g_screen numeric; g_sleep numeric; g_steps numeric; fresh text[] := '{}'; m text;
        changes jsonb := '[]'::jsonb;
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
  select daily_target into g_screen from public.health_goals where user_id = u and metric = 'screen';
  select daily_target into g_sleep from public.health_goals where user_id = u and metric = 'sleep';
  select daily_target into g_steps from public.health_goals where user_id = u and metric = 'steps';
  insert into public.health_logs(user_id, local_date) values (u, p_local_date) on conflict do nothing;
  select * into strict h from public.health_logs where user_id = u and local_date = p_local_date for update;
  -- Each value is final once logged; resubmitting the same value is a harmless retry.
  if h.screen_minutes is not null and p_screen_minutes is distinct from h.screen_minutes and p_screen_minutes is not null
     or h.sleep_minutes is not null and p_sleep_minutes is distinct from h.sleep_minutes and p_sleep_minutes is not null
     or h.steps is not null and p_steps is distinct from h.steps and p_steps is not null then
    raise exception 'a value for yesterday was already logged and cannot be changed';
  end if;
  if p_screen_minutes is not null and h.screen_minutes is null and g_screen is null then
    raise exception 'set your screen time goal first (Settings → Goals)';
  end if;
  if p_sleep_minutes is not null and h.sleep_minutes is null and g_sleep is null then
    raise exception 'set your sleep goal first (Settings → Goals)';
  end if;
  if p_steps is not null and h.steps is null and g_steps is null then
    raise exception 'set your step goal first (Settings → Goals)';
  end if;
  if p_steps is not null and h.steps is null then
    h.steps := p_steps; h.step_goal := g_steps::integer;
    h.steps_xp := case when p_steps >= g_steps then 10 else 0 end;
    earned := earned + h.steps_xp; fresh := array_append(fresh, 'steps');
  end if;
  if p_screen_minutes is not null and h.screen_minutes is null then
    h.screen_minutes := p_screen_minutes; h.screen_goal := g_screen::integer;
    h.screen_xp := case when p_screen_minutes <= g_screen then 10 else 0 end;
    earned := earned + h.screen_xp; fresh := array_append(fresh, 'screen');
  end if;
  if p_sleep_minutes is not null and h.sleep_minutes is null then
    h.sleep_minutes := p_sleep_minutes; h.sleep_goal := g_sleep::integer;
    h.sleep_xp := case when p_sleep_minutes >= g_sleep then 10 else 0 end;
    earned := earned + h.sleep_xp; fresh := array_append(fresh, 'sleep');
  end if;
  update public.health_logs set screen_minutes = h.screen_minutes, sleep_minutes = h.sleep_minutes,
    steps = h.steps, step_goal = h.step_goal, screen_goal = h.screen_goal, sleep_goal = h.sleep_goal,
    screen_xp = h.screen_xp, sleep_xp = h.sleep_xp, steps_xp = h.steps_xp, updated_at = statement_timestamp()
    where user_id = u and local_date = p_local_date returning * into h;
  if earned > 0 then
    update public.profiles set xp = xp + earned where id = u;
    insert into public.ledger(user_id, local_date, kind, xp_delta) values (u, d, 'health_reward', earned);
  end if;
  foreach m in array fresh loop
    changes := changes || lifelock_private.sync_goal_periods(u, m, p_local_date, d);
  end loop;
  select * into strict p from public.profiles where id = u;
  return to_jsonb(h) || jsonb_build_object('xp_earned', earned, 'bonuses', changes, 'xp', p.xp, 'coins', p.coins,
    'level', lifelock_private.level_for(p.xp));
end
$$;

create or replace function public.correct_health_log(p_local_date date, p_screen_minutes integer,
  p_sleep_minutes integer, p_steps integer, p_password text) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; h public.health_logs; denied jsonb; delta bigint;
        changes jsonb := '[]'::jsonb; goal numeric;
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
  select * into h from public.health_logs where user_id = u and local_date = p_local_date for update;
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
    goal := coalesce(h.screen_goal, (select daily_target from public.health_goals where user_id = u and metric = 'screen'));
    h.screen_minutes := p_screen_minutes;
    h.screen_xp := case when goal is not null and p_screen_minutes <= goal then 10 else 0 end;
  end if;
  if p_sleep_minutes is not null then
    goal := coalesce(h.sleep_goal, (select daily_target from public.health_goals where user_id = u and metric = 'sleep'));
    h.sleep_minutes := p_sleep_minutes;
    h.sleep_xp := case when goal is not null and p_sleep_minutes >= goal then 10 else 0 end;
  end if;
  if p_steps is not null then
    goal := coalesce(h.step_goal, (select daily_target from public.health_goals where user_id = u and metric = 'steps'));
    h.steps := p_steps;
    h.steps_xp := case when goal is not null and p_steps >= goal then 10 else 0 end;
  end if;
  delta := delta + h.screen_xp + h.sleep_xp + h.steps_xp;
  update public.health_logs set screen_minutes = h.screen_minutes, sleep_minutes = h.sleep_minutes,
    steps = h.steps, screen_xp = h.screen_xp, sleep_xp = h.sleep_xp, steps_xp = h.steps_xp,
    updated_at = statement_timestamp()
    where user_id = u and local_date = p_local_date returning * into h;
  if delta <> 0 then
    update public.profiles set xp = greatest(0, xp + delta) where id = u;
    insert into public.ledger(user_id, local_date, kind, xp_delta) values (u, d, 'health_reward', delta);
  end if;
  if p_screen_minutes is not null then changes := changes || lifelock_private.sync_goal_periods(u, 'screen', p_local_date, d); end if;
  if p_sleep_minutes is not null then changes := changes || lifelock_private.sync_goal_periods(u, 'sleep', p_local_date, d); end if;
  if p_steps is not null then changes := changes || lifelock_private.sync_goal_periods(u, 'steps', p_local_date, d); end if;
  select * into strict p from public.profiles where id = u;
  return to_jsonb(h) || jsonb_build_object('updated', true, 'xp_change', delta, 'bonuses', changes,
    'xp', p.xp, 'coins', p.coins, 'level', lifelock_private.level_for(p.xp));
end
$$;

-- Weight and height can always be updated; once a water goal exists it stays locked
-- (the recommendation is still returned so the app can show it).
create or replace function public.save_water_settings(
  p_weight_kg numeric, p_height_cm numeric, p_units text, p_goal_override numeric
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; s public.water_settings; task uuid; goal numeric; locked numeric;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  if p_weight_kg is null or p_weight_kg not between 25 and 350
     or p_height_cm is null or p_height_cm not between 100 and 250
     or p_units is null or p_units not in ('imperial', 'metric')
     or (p_goal_override is not null and p_goal_override not between 1 and 30) then
    raise exception 'invalid water settings';
  end if;
  select daily_target into locked from public.health_goals where user_id = u and metric = 'water';
  goal := coalesce(locked, round(p_goal_override * 2) / 2, lifelock_private.water_goal(p_weight_kg, p_height_cm));
  select * into s from public.water_settings where user_id = u;
  task := s.task_id;
  if task is null or not exists (select 1 from public.tasks t join public.task_assignments a on a.task_id = t.id
      where t.id = task and a.user_id = u and t.deleted_at is null) then
    perform lifelock_private.settle_all();
    insert into public.tasks(created_by, title, details, kind, target, due_date, visibility)
      values (u, '💧 Drink water', 'Log cups from the water tracker. This checks itself off when you reach your daily goal.',
        'daily', 1, null, 'owner')
      returning id into task;
    insert into public.task_assignments(task_id, user_id) values (task, u);
  end if;
  insert into public.water_settings(user_id, weight_kg, height_cm, units, goal_override, goal_cups, task_id, updated_at)
    values (u, round(p_weight_kg, 1), round(p_height_cm, 1), p_units,
      case when locked is null then round(p_goal_override * 2) / 2 else s.goal_override end, goal, task, statement_timestamp())
    on conflict (user_id) do update set weight_kg = excluded.weight_kg, height_cm = excluded.height_cm,
      units = excluded.units, goal_override = excluded.goal_override, goal_cups = excluded.goal_cups,
      task_id = excluded.task_id, updated_at = excluded.updated_at
    returning * into s;
  select * into strict p from public.profiles where id = u;
  d := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if locked is null then
    insert into public.health_goals(user_id, metric, daily_target, started_on) values (u, 'water', goal, d);
  end if;
  if p.next_settle_date <= d then perform lifelock_private.apply_water_goal(u, goal, d); end if;
  return to_jsonb(s) || jsonb_build_object('recommended_cups', lifelock_private.water_goal(s.weight_kg, s.height_cm),
    'goal_locked', true);
end
$$;

-- p_mode 'add' adds p_cups (negative undoes); 'set' replaces today's total.
create or replace function public.log_water(p_local_date date, p_cups numeric, p_mode text) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; goal numeric; total numeric; changes jsonb; task_active boolean;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  if p_cups is null or p_mode is null or p_mode not in ('add', 'set')
     or (p_mode = 'set' and p_cups not between 0 and 60)
     or (p_mode = 'add' and p_cups not between -60 and 60) then
    raise exception 'invalid water amount';
  end if;
  select daily_target into goal from public.health_goals where user_id = u and metric = 'water';
  if goal is null then raise exception 'set your water goal first (Settings → Goals or Water)'; end if;
  perform lifelock_private.settle_user(u, 366);
  select * into strict p from public.profiles where id = u;
  d := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p.next_settle_date < d then raise exception 'settlement backlog; call settle_my_days first'; end if;
  if p_local_date is distinct from d then
    raise exception 'stale local date; refresh before logging water';
  end if;
  total := coalesce((select l.cups from public.water_logs l where l.user_id = u and l.local_date = d), 0);
  total := least(60, greatest(0, round(case p_mode when 'add' then total + p_cups else p_cups end, 2)));
  insert into public.water_logs(user_id, local_date, cups, goal_cups)
    values (u, d, total, goal)
    on conflict (user_id, local_date) do update set cups = excluded.cups,
      goal_cups = excluded.goal_cups, updated_at = statement_timestamp();
  changes := lifelock_private.sync_water_day(u, d, d);
  task_active := exists (select 1 from public.water_settings s join public.tasks t on t.id = s.task_id
    join public.task_assignments a on a.task_id = t.id and a.user_id = u
    where s.user_id = u and t.deleted_at is null);
  select * into strict p from public.profiles where id = u;
  return jsonb_build_object('local_date', d, 'cups', total, 'goal_cups', goal, 'completed', total >= goal,
    'task_active', task_active, 'bonuses', changes, 'xp', p.xp, 'coins', p.coins);
end
$$;

drop function if exists public.set_step_goal(date, integer);
drop function if exists lifelock_private.sync_step_bonus(uuid, date);
drop function if exists lifelock_private.screen_time_xp(integer);

revoke all on function lifelock_private.goal_period(uuid, text, date, date) from public, anon, authenticated;
revoke all on function lifelock_private.sync_goal_bonus(uuid, text, text, date, date) from public, anon, authenticated;
revoke all on function lifelock_private.sync_goal_periods(uuid, text, date, date) from public, anon, authenticated;
revoke all on function lifelock_private.sync_water_day(uuid, date, date) from public, anon, authenticated;
revoke all on function lifelock_private.clean_goal(text, numeric) from public, anon, authenticated;
revoke all on function lifelock_private.apply_water_goal(uuid, numeric, date) from public, anon, authenticated;
revoke all on function public.set_health_goal(text, numeric) from public, anon;
revoke all on function public.admin_set_health_goal(text, numeric, text) from public, anon;
grant execute on function public.set_health_goal(text, numeric),
  public.admin_set_health_goal(text, numeric, text) to authenticated;
