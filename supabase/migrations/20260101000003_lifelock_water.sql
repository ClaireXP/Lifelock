-- Water tracking: each member saves weight and height, gets a recommended daily goal,
-- and logs cups. A private daily "Drink water" task checks itself off at the goal,
-- so water counts toward streaks and rewards like any other daily task.
create table public.water_settings (
  user_id uuid primary key references public.profiles(id),
  weight_kg numeric(5,1) not null check (weight_kg between 25 and 350),
  height_cm numeric(5,1) not null check (height_cm between 100 and 250),
  units text not null default 'imperial' check (units in ('imperial', 'metric')),
  goal_override numeric(4,1) check (goal_override is null or goal_override between 1 and 30),
  goal_cups numeric(4,1) not null check (goal_cups between 1 and 30),
  task_id uuid references public.tasks(id),
  updated_at timestamptz not null default now()
);
create table public.water_logs (
  user_id uuid not null references public.profiles(id),
  local_date date not null,
  cups numeric(5,2) not null default 0 check (cups between 0 and 60),
  goal_cups numeric(4,1) not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, local_date)
);
alter table public.water_settings enable row level security;
alter table public.water_logs enable row level security;
create policy members_read on public.water_settings for select to authenticated using (public.is_member());
create policy members_read on public.water_logs for select to authenticated using (public.is_member());
revoke all on public.water_settings, public.water_logs from public, anon, authenticated;
-- Both members see goals and progress; weight and height stay private (read via my_water_settings).
grant select (user_id, units, goal_override, goal_cups, task_id, updated_at) on public.water_settings to authenticated;
grant select on public.water_logs to authenticated;

-- Average of 35 mL per kg of body weight and 1,500 mL per m² of body surface area
-- (Mosteller, which uses height), in 8 oz cups, rounded to the nearest half cup.
create function lifelock_private.water_goal(p_weight_kg numeric, p_height_cm numeric) returns numeric
language sql immutable strict set search_path = pg_catalog
as $$
  select least(20, greatest(4, round(((35 * p_weight_kg
    + 1500 * sqrt(p_height_cm * p_weight_kg / 3600)) / 2 / 236.588) * 2) / 2))::numeric(4,1)
$$;

create function lifelock_private.sync_water_completion(p_user uuid, p_date date) returns boolean
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare s public.water_settings; cups numeric; done boolean;
begin
  select * into s from public.water_settings where user_id = p_user;
  if not found or s.task_id is null or not exists (
    select 1 from public.tasks t join public.task_assignments a on a.task_id = t.id
    where t.id = s.task_id and a.user_id = p_user and t.deleted_at is null) then
    return null;
  end if;
  cups := coalesce((select l.cups from public.water_logs l where l.user_id = p_user and l.local_date = p_date), 0);
  done := cups >= s.goal_cups;
  if done or exists (select 1 from public.completions c
      where c.task_id = s.task_id and c.user_id = p_user and c.local_date = p_date) then
    insert into public.completions(task_id, user_id, local_date, completed)
    values (s.task_id, p_user, p_date, done)
    on conflict (task_id, user_id, local_date) do update
      set completed = excluded.completed, completed_at = statement_timestamp()
      where completions.completed is distinct from excluded.completed;
  end if;
  return done;
end
$$;

create function public.my_water_settings() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; s public.water_settings;
begin
  u := lifelock_private.require_profile();
  select * into s from public.water_settings where user_id = u;
  if not found then return null; end if;
  return to_jsonb(s) || jsonb_build_object('recommended_cups', lifelock_private.water_goal(s.weight_kg, s.height_cm));
end
$$;

create function public.save_water_settings(
  p_weight_kg numeric, p_height_cm numeric, p_units text, p_goal_override numeric
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; s public.water_settings; task uuid; goal numeric;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  if p_weight_kg is null or p_weight_kg not between 25 and 350
     or p_height_cm is null or p_height_cm not between 100 and 250
     or p_units is null or p_units not in ('imperial', 'metric')
     or (p_goal_override is not null and p_goal_override not between 1 and 30) then
    raise exception 'invalid water settings';
  end if;
  goal := coalesce(round(p_goal_override * 2) / 2, lifelock_private.water_goal(p_weight_kg, p_height_cm));
  select * into s from public.water_settings where user_id = u;
  task := s.task_id;
  if task is null or not exists (select 1 from public.tasks t join public.task_assignments a on a.task_id = t.id
      where t.id = task and a.user_id = u and t.deleted_at is null) then
    -- Adding a daily task changes which tasks count, so settle earlier days first (like save_task).
    perform lifelock_private.settle_all();
    insert into public.tasks(created_by, title, details, kind, target, due_date, visibility)
      values (u, '💧 Drink water', 'Log cups from the water tracker. This checks itself off when you reach your daily goal.',
        'daily', 1, null, 'owner')
      returning id into task;
    insert into public.task_assignments(task_id, user_id) values (task, u);
  end if;
  insert into public.water_settings(user_id, weight_kg, height_cm, units, goal_override, goal_cups, task_id, updated_at)
    values (u, round(p_weight_kg, 1), round(p_height_cm, 1), p_units, round(p_goal_override * 2) / 2, goal, task, statement_timestamp())
    on conflict (user_id) do update set weight_kg = excluded.weight_kg, height_cm = excluded.height_cm,
      units = excluded.units, goal_override = excluded.goal_override, goal_cups = excluded.goal_cups,
      task_id = excluded.task_id, updated_at = excluded.updated_at
    returning * into s;
  select * into strict p from public.profiles where id = u;
  d := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p.next_settle_date <= d then
    update public.water_logs set goal_cups = goal, updated_at = statement_timestamp()
      where user_id = u and local_date = d;
    perform lifelock_private.sync_water_completion(u, d);
  end if;
  return to_jsonb(s) || jsonb_build_object('recommended_cups', lifelock_private.water_goal(s.weight_kg, s.height_cm));
end
$$;

-- p_mode 'add' adds p_cups (negative undoes); 'set' replaces today's total.
create function public.log_water(p_local_date date, p_cups numeric, p_mode text) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; s public.water_settings; total numeric; done boolean;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  if p_cups is null or p_mode is null or p_mode not in ('add', 'set')
     or (p_mode = 'set' and p_cups not between 0 and 60)
     or (p_mode = 'add' and p_cups not between -60 and 60) then
    raise exception 'invalid water amount';
  end if;
  select * into s from public.water_settings where user_id = u;
  if not found then raise exception 'set your weight and height in Settings first'; end if;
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
    values (u, d, total, s.goal_cups)
    on conflict (user_id, local_date) do update set cups = excluded.cups,
      goal_cups = excluded.goal_cups, updated_at = statement_timestamp();
  done := lifelock_private.sync_water_completion(u, d);
  return jsonb_build_object('local_date', d, 'cups', total, 'goal_cups', s.goal_cups,
    'completed', coalesce(done, false), 'task_active', done is not null);
end
$$;

revoke all on function lifelock_private.water_goal(numeric, numeric) from public, anon, authenticated;
revoke all on function lifelock_private.sync_water_completion(uuid, date) from public, anon, authenticated;
revoke all on function public.my_water_settings() from public, anon;
revoke all on function public.save_water_settings(numeric, numeric, text, numeric) from public, anon;
revoke all on function public.log_water(date, numeric, text) from public, anon;
grant execute on function public.my_water_settings(), public.save_water_settings(numeric, numeric, text, numeric),
  public.log_water(date, numeric, text) to authenticated;
