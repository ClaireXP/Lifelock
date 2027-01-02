-- Streak tiers. Each day is scored on 5 criteria: water, steps, sleep, screen time (each
-- against your own goal; a goal that isn't set counts as not met) and tasks (nothing due that
-- day was missed; voided tasks count as done). 3 of 5 keeps the streak. The day's streak reward
-- min(10 + streak, 40) (+ the 7-day bonus) is paid by tier: 3/5 → 1/3, 4/5 → 2/3, 5/5 → all.
-- Streak milestones are paid in full. Below 3, a freeze protects the day, otherwise it's missed.
--
-- Sleep and screen time are entered in the next morning's check-in, so a day closes at
-- midnight as 'pending' (tasks are snapshotted then) and is scored when its check-in is
-- complete, or at the end of the following day if it never is.
--
-- Mini-streaks per criterion (snapshot.mini) are display only.
-- "Drink water" and "Walk your steps" are no longer tasks: they're removed from the task
-- list and stop counting as tasks; water and steps count as goals instead.
-- Run after 20260101000017_lifelock_postpone_needs_password.sql. Safe to rerun.

alter table public.day_results drop constraint if exists day_results_outcome_check;
alter table public.day_results add constraint day_results_outcome_check
  check (outcome in ('pending', 'rewarded', 'missed', 'frozen', 'preserved'));

-- Whether the morning check-in for day d is complete: every check-in goal you have
-- (sleep, screen time) is logged. Without either goal, confirming water or steps counts.
create or replace function lifelock_private.checked_in(p_user uuid, p_day date) returns boolean
language plpgsql stable security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare h public.health_logs; has_sleep boolean; has_screen boolean;
begin
  has_sleep := exists (select 1 from public.health_goals where user_id = p_user and metric = 'sleep');
  has_screen := exists (select 1 from public.health_goals where user_id = p_user and metric = 'screen');
  select * into h from public.health_logs where user_id = p_user and local_date = p_day;
  if has_sleep or has_screen then
    return found and (not has_sleep or h.sleep_minutes is not null)
      and (not has_screen or h.screen_minutes is not null);
  end if;
  return (found and h.steps is not null and h.steps_confirmed)
    or exists (select 1 from public.water_logs w where w.user_id = p_user and w.local_date = p_day and w.confirmed);
end
$$;

create or replace function lifelock_private.day_criteria(p_user uuid, p_day date, p_tasks boolean) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare h public.health_logs; w public.water_logs; g_water numeric; g_steps numeric; g_sleep numeric; g_screen numeric;
begin
  select daily_target into g_water from public.health_goals where user_id = p_user and metric = 'water';
  select daily_target into g_steps from public.health_goals where user_id = p_user and metric = 'steps';
  select daily_target into g_sleep from public.health_goals where user_id = p_user and metric = 'sleep';
  select daily_target into g_screen from public.health_goals where user_id = p_user and metric = 'screen';
  select * into h from public.health_logs where user_id = p_user and local_date = p_day;
  select * into w from public.water_logs where user_id = p_user and local_date = p_day;
  g_water := coalesce(w.goal_cups, g_water);
  g_steps := coalesce(h.step_goal, g_steps);
  g_sleep := coalesce(h.sleep_goal, g_sleep);
  g_screen := coalesce(h.screen_goal, g_screen);
  return jsonb_build_object(
    'water', g_water is not null and coalesce(w.cups, 0) >= g_water,
    'steps', g_steps is not null and coalesce(h.steps, 0) >= g_steps,
    'sleep', g_sleep is not null and h.sleep_minutes is not null and h.sleep_minutes >= g_sleep,
    'screen', g_screen is not null and h.screen_minutes is not null and h.screen_minutes <= g_screen,
    'tasks', coalesce(p_tasks, false));
end
$$;

-- Scores pending days in order. Call with the profile row locked (settle_user does).
create or replace function lifelock_private.score_user(p_user uuid) returns integer
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare
  p public.profiles%rowtype; today date; r record; prev jsonb; crit jsonb; mini jsonb; k text;
  hits integer; amount bigint; mult integer; v_outcome text; old_level integer; ms record; milestone jsonb;
  n integer := 0;
begin
  select * into strict p from public.profiles where id = p_user for update;
  today := (lifelock_private.effective_at() at time zone p.timezone)::date;
  for r in select * from public.day_results where user_id = p_user and outcome = 'pending' order by local_date loop
    exit when r.local_date >= today - 1 and not lifelock_private.checked_in(p_user, r.local_date);
    crit := lifelock_private.day_criteria(p_user, r.local_date, (r.snapshot ->> 'tasks_met')::boolean);
    select snapshot -> 'mini' into prev from public.day_results
      where user_id = p_user and local_date = r.local_date - 1;
    mini := '{}'::jsonb; hits := 0;
    foreach k in array array['water', 'steps', 'sleep', 'screen', 'tasks'] loop
      if (crit ->> k)::boolean then
        hits := hits + 1;
        mini := mini || jsonb_build_object(k, coalesce((prev ->> k)::integer, 0) + 1);
      else
        mini := mini || jsonb_build_object(k, 0);
      end if;
    end loop;
    amount := 0; mult := 1; milestone := null;
    if hits < 3 then
      if p.freezes > 0 then
        p.freezes := p.freezes - 1; v_outcome := 'frozen';
      else
        p.streak := 0; v_outcome := 'missed';
      end if;
    else
      p.streak := p.streak + 1; v_outcome := 'rewarded';
      amount := least(10 + p.streak::bigint, 40);
      if p.streak % 7 = 0 then
        amount := amount + least(50 * (p.streak::bigint / 7), 300);
      end if;
      amount := round(amount * (hits - 2) / 3.0)::bigint;
      if exists (select 1 from public.day_results y
                 where y.user_id = p_user and y.local_date = r.local_date - 1
                   and (y.snapshot ->> 'leveled_up')::boolean) then
        mult := 2;
      end if;
      amount := amount * mult;
      select * into ms from lifelock_private.streak_milestone(p.streak);
      if ms.xp is not null then
        milestone := jsonb_build_object('streak', p.streak, 'xp', ms.xp, 'coins', ms.coins);
      end if;
    end if;
    old_level := lifelock_private.level_for(p.xp);
    p.xp := p.xp + amount + coalesce((milestone ->> 'xp')::bigint, 0);
    p.coins := p.coins + amount + coalesce((milestone ->> 'coins')::bigint, 0);
    update public.day_results set outcome = v_outcome, streak = p.streak,
      xp_awarded = amount, coins_awarded = amount, multiplier = mult, settled_at = statement_timestamp(),
      snapshot = snapshot || jsonb_build_object('criteria', crit, 'hits', hits, 'mini', mini,
        'leveled_up', lifelock_private.level_for(p.xp) > old_level)
        || case when milestone is null then '{}'::jsonb else jsonb_build_object('milestone', milestone) end
      where user_id = p_user and local_date = r.local_date;
    if amount > 0 then
      insert into public.ledger(user_id, local_date, kind, xp_delta, coin_delta)
      values (p_user, r.local_date, 'day_reward', amount, amount);
    end if;
    if milestone is not null then
      insert into public.ledger(user_id, local_date, kind, xp_delta, coin_delta)
      values (p_user, r.local_date, 'streak_milestone', (milestone ->> 'xp')::bigint, (milestone ->> 'coins')::bigint);
    end if;
    n := n + 1;
  end loop;
  update public.profiles set streak = p.streak, xp = p.xp, coins = p.coins, freezes = p.freezes where id = p_user;
  update public.day_results set streak = p.streak where user_id = p_user and outcome = 'pending' and streak <> p.streak;
  return n;
end
$$;

-- Closes each finished local day: snapshots its tasks as 'pending', then scores what's ready.
create or replace function lifelock_private.settle_user(p_user uuid, p_limit integer)
returns integer
language plpgsql security definer
set search_path = pg_catalog, public, lifelock_private
as $$
declare
  p public.profiles%rowtype;
  d date; today date; n integer := 0;
  item record; missed boolean; snap jsonb; is_void boolean; is_done boolean; week_count integer;
begin
  select * into strict p from public.profiles where id = p_user for update;
  today := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p.next_settle_date > today then
    raise exception 'local date already settled; check server clock and timezone';
  end if;
  while p.next_settle_date < today and n < p_limit loop
    d := p.next_settle_date;
    missed := false; snap := '[]'::jsonb;
    for item in
      select t.* from public.tasks t
      join public.task_assignments a on a.task_id = t.id
      where a.user_id = p_user and t.deleted_at is null
        and (t.kind <> 'once' or t.due_date = d)
      order by t.id
    loop
      select exists(select 1 from public.task_voids v
        where v.task_id = item.id and v.user_id = p_user and v.local_date = d) into is_void;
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
        select coalesce(sum(c.times), 0) into week_count from public.completions c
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
    insert into public.day_results(user_id, local_date, timezone, outcome, streak,
      xp_awarded, coins_awarded, multiplier, snapshot)
    values (p_user, d, p.timezone, 'pending', p.streak, 0, 0, 1,
      jsonb_build_object('tasks', snap, 'tasks_met', not missed));
    p.next_settle_date := d + 1;
    n := n + 1;
  end loop;
  update public.profiles set next_settle_date = p.next_settle_date where id = p_user;
  perform lifelock_private.score_user(p_user);
  return n;
end
$$;

-- Steps and water are goals now, not tasks.
create or replace function lifelock_private.ensure_step_task(p_user uuid) returns uuid
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
begin
  insert into public.step_settings(user_id, task_id) values (p_user, null) on conflict (user_id) do nothing;
  return null;
end
$$;

create or replace function public.save_water_settings(
  p_weight_kg numeric, p_height_cm numeric, p_units text, p_goal_override numeric
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; s public.water_settings; goal numeric; locked numeric;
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
  insert into public.water_settings(user_id, weight_kg, height_cm, units, goal_override, goal_cups, task_id, updated_at)
    values (u, round(p_weight_kg, 1), round(p_height_cm, 1), p_units,
      case when locked is null then round(p_goal_override * 2) / 2 else s.goal_override end, goal, s.task_id, statement_timestamp())
    on conflict (user_id) do update set weight_kg = excluded.weight_kg, height_cm = excluded.height_cm,
      units = excluded.units, goal_override = excluded.goal_override, goal_cups = excluded.goal_cups,
      updated_at = excluded.updated_at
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

-- Close any finished days first so their snapshots still match the tasks in effect then.
select lifelock_private.settle_all();
update public.tasks set deleted_at = statement_timestamp(), updated_at = statement_timestamp()
  where deleted_at is null and id in (
    select task_id from public.water_settings where task_id is not null
    union select task_id from public.step_settings where task_id is not null);

revoke all on function lifelock_private.checked_in(uuid, date) from public, anon, authenticated;
revoke all on function lifelock_private.day_criteria(uuid, date, boolean) from public, anon, authenticated;
revoke all on function lifelock_private.score_user(uuid) from public, anon, authenticated;
revoke all on function lifelock_private.settle_user(uuid, integer) from public, anon, authenticated;
revoke all on function lifelock_private.ensure_step_task(uuid) from public, anon, authenticated;
revoke all on function public.save_water_settings(numeric, numeric, text, numeric) from public, anon;
grant execute on function public.save_water_settings(numeric, numeric, text, numeric) to authenticated;
