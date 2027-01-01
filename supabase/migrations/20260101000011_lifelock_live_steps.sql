-- Live steps: log steps through the day like water. A private daily "Walk your steps"
-- task checks itself off at the step goal, and the +10 XP / weekly / monthly bonuses
-- follow the running total. The next morning's check-in confirms (and can fix) yesterday's
-- water and steps, then locks them; sleep and screen time are still entered then.
-- Run after 20260101000010_lifelock_streak_milestones.sql.

alter table public.health_logs add column if not exists steps_confirmed boolean not null default true;
alter table public.water_logs add column if not exists confirmed boolean not null default false;
-- Older water days are final; yesterday and today can still be confirmed in the check-in.
update public.water_logs l set confirmed = true from public.profiles p
  where p.id = l.user_id and l.local_date < (now() at time zone p.timezone)::date - 1;

create table if not exists public.step_settings (
  user_id uuid primary key references public.profiles(id),
  task_id uuid references public.tasks(id),
  updated_at timestamptz not null default now()
);
alter table public.step_settings enable row level security;
drop policy if exists members_read on public.step_settings;
create policy members_read on public.step_settings for select to authenticated using (public.is_member());
revoke all on public.step_settings from public, anon, authenticated;
grant select on public.step_settings to authenticated;

-- Creates the daily steps task once. If the member deletes it, it stays deleted.
create or replace function lifelock_private.ensure_step_task(p_user uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare task uuid;
begin
  if exists (select 1 from public.step_settings where user_id = p_user) then
    return (select task_id from public.step_settings where user_id = p_user);
  end if;
  -- Adding a daily task changes which tasks count, so settle earlier days first (like save_task).
  perform lifelock_private.settle_all();
  insert into public.tasks(created_by, title, details, kind, target, due_date, visibility)
    values (p_user, '👟 Walk your steps',
      'Log steps from the steps tracker as you go. This checks itself off when you reach your daily goal; confirm the final count in the next morning''s check-in.',
      'daily', 1, null, 'owner')
    returning id into task;
  insert into public.task_assignments(task_id, user_id) values (task, p_user);
  insert into public.step_settings(user_id, task_id) values (p_user, task);
  return task;
end
$$;

create or replace function lifelock_private.step_goal_task() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
begin
  if new.metric = 'steps' then perform lifelock_private.ensure_step_task(new.user_id); end if;
  return null;
end
$$;
drop trigger if exists step_goal_task on public.health_goals;
create trigger step_goal_task after insert on public.health_goals
  for each row execute function lifelock_private.step_goal_task();

select lifelock_private.ensure_step_task(user_id) from public.health_goals where metric = 'steps';

create or replace function lifelock_private.sync_steps_completion(p_user uuid, p_date date) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare task uuid; h public.health_logs; goal numeric; done boolean;
begin
  select s.task_id into task from public.step_settings s
    join public.tasks t on t.id = s.task_id and t.deleted_at is null
    join public.task_assignments a on a.task_id = t.id and a.user_id = p_user
    where s.user_id = p_user;
  if task is null then return null; end if;
  select * into h from public.health_logs where user_id = p_user and local_date = p_date;
  goal := coalesce(h.step_goal, (select daily_target from public.health_goals where user_id = p_user and metric = 'steps'));
  if goal is null then return null; end if;
  done := coalesce(h.steps, 0) >= goal;
  if done or exists (select 1 from public.completions c
      where c.task_id = task and c.user_id = p_user and c.local_date = p_date) then
    insert into public.completions(task_id, user_id, local_date, completed)
    values (task, p_user, p_date, done)
    on conflict (task_id, user_id, local_date) do update
      set completed = excluded.completed, completed_at = statement_timestamp()
      where completions.completed is distinct from excluded.completed;
  end if;
  return done;
end
$$;

-- Steps' daily +10 XP follows the day's total; settled days keep their task check-off.
create or replace function lifelock_private.sync_steps_day(p_user uuid, p_day date, p_today date) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare h public.health_logs; want bigint; changes jsonb := '[]'::jsonb;
begin
  select * into h from public.health_logs where user_id = p_user and local_date = p_day for update;
  if found then
    want := case when h.steps is not null and h.step_goal is not null and h.steps >= h.step_goal then 10 else 0 end;
    if want <> h.steps_xp then
      update public.health_logs set steps_xp = want where user_id = p_user and local_date = p_day;
      update public.profiles set xp = greatest(0, xp + want - h.steps_xp) where id = p_user;
      insert into public.ledger(user_id, local_date, kind, xp_delta) values (p_user, p_today, 'health_reward', want - h.steps_xp);
      changes := jsonb_build_array(jsonb_build_object('metric', 'steps', 'period', 'day', 'period_start', p_day,
        'change', case when want > 0 then 'earned' else 'revoked' end, 'xp', want - h.steps_xp, 'coins', 0));
    end if;
  end if;
  if p_day = p_today then perform lifelock_private.sync_steps_completion(p_user, p_day); end if;
  return changes || lifelock_private.sync_goal_periods(p_user, 'steps', p_day, p_today);
end
$$;

-- Same as before, except settled days (the check-in confirming yesterday) keep their check-off.
create or replace function lifelock_private.sync_water_day(p_user uuid, p_day date, p_today date) returns jsonb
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
  if p_day = p_today then perform lifelock_private.sync_water_completion(p_user, p_day); end if;
  return changes || lifelock_private.sync_goal_periods(p_user, 'water', p_day, p_today);
end
$$;

-- p_mode 'add' adds p_steps (negative undoes); 'set' replaces today's total.
create or replace function public.log_steps(p_local_date date, p_steps integer, p_mode text) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; goal numeric; total integer; changes jsonb; task_active boolean;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  if p_steps is null or p_mode is null or p_mode not in ('add', 'set')
     or (p_mode = 'set' and p_steps not between 0 and 200000)
     or (p_mode = 'add' and p_steps not between -200000 and 200000) then
    raise exception 'invalid step count';
  end if;
  select daily_target into goal from public.health_goals where user_id = u and metric = 'steps';
  if goal is null then raise exception 'set your step goal first (Settings → Goals)'; end if;
  perform lifelock_private.settle_user(u, 366);
  select * into strict p from public.profiles where id = u;
  d := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p.next_settle_date < d then raise exception 'settlement backlog; call settle_my_days first'; end if;
  if p_local_date is distinct from d then
    raise exception 'stale local date; refresh before logging steps';
  end if;
  total := coalesce((select h.steps from public.health_logs h where h.user_id = u and h.local_date = d), 0);
  total := least(200000, greatest(0, case p_mode when 'add' then total + p_steps else p_steps end));
  insert into public.health_logs(user_id, local_date, steps, step_goal, steps_confirmed)
    values (u, d, total, goal::integer, false)
    on conflict (user_id, local_date) do update set steps = excluded.steps, step_goal = excluded.step_goal,
      steps_confirmed = false, updated_at = statement_timestamp();
  changes := lifelock_private.sync_steps_day(u, d, d);
  task_active := exists (select 1 from public.step_settings s join public.tasks t on t.id = s.task_id
    join public.task_assignments a on a.task_id = t.id and a.user_id = u
    where s.user_id = u and t.deleted_at is null);
  select * into strict p from public.profiles where id = u;
  return jsonb_build_object('local_date', d, 'steps', total, 'goal', goal, 'completed', total >= goal,
    'task_active', task_active, 'bonuses', changes, 'xp', p.xp, 'coins', p.coins);
end
$$;

-- Same as 20260101000004, except live (unconfirmed) steps can still be replaced once.
create or replace function public.submit_health_log(p_local_date date, p_screen_minutes integer,
  p_sleep_minutes integer, p_steps integer) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; h public.health_logs; earned bigint := 0;
        g_screen numeric; g_sleep numeric; g_steps numeric; fresh text[] := '{}'; m text;
        changes jsonb := '[]'::jsonb; old_xp bigint;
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
     or h.steps is not null and h.steps_confirmed and p_steps is distinct from h.steps and p_steps is not null then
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
  if p_steps is not null and (h.steps is null or not h.steps_confirmed) then
    old_xp := h.steps_xp;
    h.steps := p_steps; h.step_goal := coalesce(h.step_goal, g_steps::integer); h.steps_confirmed := true;
    h.steps_xp := case when p_steps >= h.step_goal then 10 else 0 end;
    earned := earned + h.steps_xp - old_xp; fresh := array_append(fresh, 'steps');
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
    screen_xp = h.screen_xp, sleep_xp = h.sleep_xp, steps_xp = h.steps_xp, steps_confirmed = h.steps_confirmed,
    updated_at = statement_timestamp()
    where user_id = u and local_date = p_local_date returning * into h;
  if earned <> 0 then
    update public.profiles set xp = greatest(0, xp + earned) where id = u;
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

-- Yesterday's check-in: confirms water (optional) and then logs/confirms the rest.
create or replace function public.submit_check_in(p_local_date date, p_screen_minutes integer,
  p_sleep_minutes integer, p_steps integer, p_water_cups numeric) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; w public.water_logs; goal numeric; cups numeric;
        water_changes jsonb := '[]'::jsonb; water_xp bigint := 0; result jsonb;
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
  if p_water_cups is not null then
    if p_water_cups not between 0 and 60 then raise exception 'water must be between 0 and 60 cups'; end if;
    cups := round(p_water_cups, 2);
    select * into w from public.water_logs where user_id = u and local_date = p_local_date for update;
    if found and w.confirmed then
      if cups <> w.cups then raise exception 'yesterday''s water was already confirmed and cannot be changed'; end if;
    else
      goal := coalesce(w.goal_cups, (select daily_target from public.health_goals where user_id = u and metric = 'water'));
      if goal is null then raise exception 'set your water goal first (Settings → Goals or Water)'; end if;
      insert into public.water_logs(user_id, local_date, cups, goal_cups, confirmed)
        values (u, p_local_date, cups, goal, true)
        on conflict (user_id, local_date) do update set cups = excluded.cups, confirmed = true,
          updated_at = statement_timestamp();
      water_changes := lifelock_private.sync_water_day(u, p_local_date, d);
      select coalesce(sum((c ->> 'xp')::bigint), 0) into water_xp
        from jsonb_array_elements(water_changes) c where c ->> 'period' = 'day';
    end if;
  end if;
  if p_screen_minutes is not null or p_sleep_minutes is not null or p_steps is not null then
    result := public.submit_health_log(p_local_date, p_screen_minutes, p_sleep_minutes, p_steps);
  elsif p_water_cups is null then
    raise exception 'enter at least one value';
  else
    select * into strict p from public.profiles where id = u;
    result := jsonb_build_object('xp_earned', 0, 'bonuses', '[]'::jsonb, 'xp', p.xp, 'coins', p.coins,
      'level', lifelock_private.level_for(p.xp));
  end if;
  return result || jsonb_build_object('xp_earned', (result ->> 'xp_earned')::bigint + water_xp,
    'bonuses', water_changes || (result -> 'bonuses'), 'water_cups', cups);
end
$$;

revoke all on function lifelock_private.ensure_step_task(uuid) from public, anon, authenticated;
revoke all on function lifelock_private.step_goal_task() from public, anon, authenticated;
revoke all on function lifelock_private.sync_steps_completion(uuid, date) from public, anon, authenticated;
revoke all on function lifelock_private.sync_steps_day(uuid, date, date) from public, anon, authenticated;
revoke all on function lifelock_private.sync_water_day(uuid, date, date) from public, anon, authenticated;
revoke all on function public.log_steps(date, integer, text) from public, anon;
revoke all on function public.submit_health_log(date, integer, integer, integer) from public, anon;
revoke all on function public.submit_check_in(date, integer, integer, integer, numeric) from public, anon;
grant execute on function public.log_steps(date, integer, text),
  public.submit_health_log(date, integer, integer, integer),
  public.submit_check_in(date, integer, integer, integer, numeric) to authenticated;
