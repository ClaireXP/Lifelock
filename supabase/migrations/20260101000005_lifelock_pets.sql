-- Pets: pick an egg, complete its quest to raise it Egg -> Baby -> Grown -> Legendary,
-- then pick another. Species live in public.pet_species (seeded by supabase/pets/species.sql)
-- so new pets are a single insert. Each species has:
--   unlock: requirements counted over your whole history (level, pets hatched, species you
--           raised, lifetime milestones) that must be met before you can pick its egg.
--   tiers:  three requirement lists (baby, grown, legendary) counted only while you raise it.
--     Counted requirements (cups, steps, tasks, check-ins, goal days) add up over every stretch
--     you spent raising this pet (public.pet_quests), so switching eggs pauses them. Each day
--     belongs to one pet: switching hands today to the new egg.
--     Timed requirements (weeks, months, perfect months, streaks) use the quest's own windows:
--     week 1 is the 7 days starting the day you picked the egg, month 1 the month from that day.
--     A goal period already finished (or half done) before the egg can't be reused, and
--     switching eggs resets timed progress.
-- The server evaluates all requirements; pet_overview() advances stages as they are met.
-- Both members can read each other's pets. Run after 20260101000004_lifelock_goals.sql.

create table public.pet_species (
  id text primary key check (id ~ '^[a-z0-9_]{1,40}$'),
  name text not null check (char_length(name) between 1 and 60),
  emoji text not null check (char_length(emoji) between 1 and 16),
  rarity text not null check (rarity in ('common', 'uncommon', 'rare', 'epic', 'legendary', 'mythic')),
  blurb text not null default '' check (char_length(blurb) <= 300),
  sort integer not null default 0,
  unlock jsonb not null default '[]'::jsonb check (jsonb_typeof(unlock) = 'array'),
  tiers jsonb not null check (jsonb_typeof(tiers) = 'array' and jsonb_array_length(tiers) = 3),
  active boolean not null default true
);
create table public.pets (
  user_id uuid not null references public.profiles(id),
  species_id text not null references public.pet_species(id),
  stage smallint not null default 0 check (stage between 0 and 3),
  questing boolean not null default false,
  quest_started_on date,
  favorite boolean not null default false,
  chosen_at timestamptz not null default now(),
  hatched_at timestamptz,
  grown_at timestamptz,
  legendary_at timestamptz,
  primary key (user_id, species_id),
  check (not questing or quest_started_on is not null),
  check (not favorite or stage >= 1)
);
create unique index pets_one_quest on public.pets(user_id) where questing;
create unique index pets_one_favorite on public.pets(user_id) where favorite;
-- The stretches of days each pet was being raised (ended_on null = still raising).
create table public.pet_quests (
  user_id uuid not null,
  species_id text not null,
  started_on date not null,
  ended_on date,
  primary key (user_id, species_id, started_on),
  foreign key (user_id, species_id) references public.pets(user_id, species_id),
  check (ended_on is null or ended_on >= started_on)
);
create unique index pet_quests_one_open on public.pet_quests(user_id) where ended_on is null;

alter table public.pet_species enable row level security;
alter table public.pets enable row level security;
alter table public.pet_quests enable row level security;
create policy members_read on public.pet_species for select to authenticated using (public.is_member());
create policy members_read on public.pets for select to authenticated using (public.is_member());
create policy members_read on public.pet_quests for select to authenticated using (public.is_member());
revoke all on public.pet_species, public.pets, public.pet_quests from public, anon, authenticated;
grant select on public.pet_species, public.pets, public.pet_quests to authenticated;

create function lifelock_private.user_today(p_user uuid) returns date
language sql stable security definer set search_path = pg_catalog, public, lifelock_private
as $$
  select (lifelock_private.effective_at() at time zone p.timezone)::date from public.profiles p where p.id = p_user
$$;

-- Days on which all four daily goals were hit (goal snapshots on the logs).
create function lifelock_private.all_goal_dates(p_user uuid, p_since date, p_until date) returns setof date
language sql stable security definer set search_path = pg_catalog, public
as $$
  select h.local_date from public.health_logs h
  join public.water_logs w on w.user_id = h.user_id and w.local_date = h.local_date
  where h.user_id = p_user and h.local_date between p_since and p_until
    and w.cups >= w.goal_cups
    and h.screen_minutes <= h.screen_goal
    and h.sleep_minutes >= h.sleep_goal
    and h.steps >= h.step_goal
$$;

-- Weeks or months (by start date) in which all four period goal bonuses are held.
create function lifelock_private.full_goal_periods(p_user uuid, p_period text, p_since date, p_until date)
returns setof date
language sql stable security definer set search_path = pg_catalog, public
as $$
  select period_start from public.goal_bonuses
  where user_id = p_user and period = p_period and active
    and period_start >= date_trunc(p_period, p_since::timestamp)::date and period_start <= p_until
  group by period_start having count(distinct metric) = 4
$$;

-- True when day d counts for p_species: it falls in one of the stretches the pet was raised
-- (the open stretch runs to p_until). A null species means "whole history" (unlocks).
create function lifelock_private.quest_day(p_user uuid, p_species text, d date, p_until date) returns boolean
language sql stable security definer set search_path = pg_catalog, public
as $$
  select d <= p_until and (p_species is null or exists (select 1 from public.pet_quests q
    where q.user_id = p_user and q.species_id = p_species
      and d between q.started_on and coalesce(q.ended_on, p_until)))
$$;

-- The quest's own weeks (7 days from the pick day) or months (a month from the pick day)
-- in which all four period goals were met: each total reaches the daily goal x the window's
-- days (screen time: every day logged and the total within the limit). All four goals must
-- already exist on the window's first day.
create function lifelock_private.quest_windows(p_user uuid, p_period text, p_start date, p_until date)
returns table(ws date, we date)
language sql stable security definer set search_path = pg_catalog, public, lifelock_private
as $$
  with w as materialized (
    select (p_start + k * s.step)::date as ws, (p_start + (k + 1) * s.step)::date as we
    from (select case p_period when 'week' then interval '7 days' else interval '1 month' end as step) s,
         generate_series(0, greatest(0, p_until - p_start)) k
    where (p_start + k * s.step)::date <= p_until
  )
  select w.ws, w.we from w
  where (select count(*) from unnest(array['water', 'screen', 'sleep', 'steps']) m,
           lateral lifelock_private.goal_period(p_user, m, w.ws, w.we) st
         where st.days = w.we - w.ws and case when m = 'screen'
           then st.logged = st.days and st.total <= st.target else st.total >= st.target end) = 4
$$;

-- Value of one requirement. p_species null = whole history (unlocks). Otherwise counted
-- requirements use the pet's raising stretches and timed ones the quest started on p_since
-- (null p_since = not raising it now, so timed progress is 0).
create function lifelock_private.pet_value(p_user uuid, c jsonb, p_species text, p_since date, p_until date)
returns numeric
language plpgsql stable security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare t text := c->>'type'; m text := c->>'metric'; v numeric; lifetime boolean := p_species is null;
begin
  if not lifetime and p_since is null and t in ('all_goal_weeks', 'all_goal_months', 'perfect_month', 'best_streak') then
    return 0;
  end if;
  if t = 'level' then
    select lifelock_private.level_for(xp) into v from public.profiles where id = p_user;
  elsif t = 'pets' then
    select count(*) into v from public.pets where user_id = p_user and stage >= 1;
  elsif t = 'species' then
    select stage into v from public.pets where user_id = p_user and species_id = c->>'id';
  elsif t = 'cups' then
    select sum(cups) into v from public.water_logs
      where user_id = p_user and lifelock_private.quest_day(p_user, p_species, local_date, p_until);
  elsif t = 'steps' then
    select sum(steps) into v from public.health_logs
      where user_id = p_user and lifelock_private.quest_day(p_user, p_species, local_date, p_until);
  elsif t = 'goal_days' and m = 'water' then
    select count(*) into v from public.water_logs
      where user_id = p_user and cups >= goal_cups and lifelock_private.quest_day(p_user, p_species, local_date, p_until);
  elsif t = 'goal_days' and m = 'screen' then
    select count(*) into v from public.health_logs
      where user_id = p_user and screen_minutes <= screen_goal and lifelock_private.quest_day(p_user, p_species, local_date, p_until);
  elsif t = 'goal_days' and m = 'sleep' then
    select count(*) into v from public.health_logs
      where user_id = p_user and sleep_minutes >= sleep_goal and lifelock_private.quest_day(p_user, p_species, local_date, p_until);
  elsif t = 'goal_days' and m = 'steps' then
    select count(*) into v from public.health_logs
      where user_id = p_user and steps >= step_goal and lifelock_private.quest_day(p_user, p_species, local_date, p_until);
  elsif t = 'all_goal_days' then
    select count(*) into v from lifelock_private.all_goal_dates(p_user, date '2000-01-01', p_until) as d(day)
      where lifelock_private.quest_day(p_user, p_species, d.day, p_until);
  elsif t in ('all_goal_weeks', 'all_goal_months') then
    if lifetime then
      select count(*) into v from lifelock_private.full_goal_periods(p_user,
        case t when 'all_goal_weeks' then 'week' else 'month' end, date '2000-01-01', p_until);
    else
      select count(*) into v from lifelock_private.quest_windows(p_user,
        case t when 'all_goal_weeks' then 'week' else 'month' end, p_since, p_until);
    end if;
  elsif t = 'perfect_month' then
    if lifetime then
      select count(*) into v from lifelock_private.full_goal_periods(p_user, 'month', date '2000-01-01', p_until) as pm(period_start)
        where (select count(*) from lifelock_private.all_goal_dates(p_user, pm.period_start,
          least((pm.period_start + interval '1 month')::date - 1, p_until))) >= (c->>'days')::integer;
    else
      select count(*) into v from lifelock_private.quest_windows(p_user, 'month', p_since, p_until) w
        where (select count(*) from lifelock_private.all_goal_dates(p_user, w.ws, least(w.we - 1, p_until)))
          >= (c->>'days')::integer;
    end if;
  elsif t = 'best_streak' then
    if lifetime then
      select max(streak) into v from public.day_results where user_id = p_user and local_date <= p_until;
    else
      -- Only the part of a streak that happened during this quest counts.
      select max(least(streak, local_date - p_since + 1)) into v from public.day_results
        where user_id = p_user and local_date between p_since and p_until;
    end if;
  elsif t = 'tasks' then
    select count(*) into v from public.completions
      where user_id = p_user and completed and lifelock_private.quest_day(p_user, p_species, local_date, p_until);
  elsif t = 'checkins' then
    select count(*) into v from public.health_logs
      where user_id = p_user and screen_minutes is not null and sleep_minutes is not null and steps is not null
        and lifelock_private.quest_day(p_user, p_species, local_date, p_until);
  else
    raise exception 'unknown pet requirement %', t;
  end if;
  return coalesce(v, 0);
end
$$;

-- {met, criteria: [requirement + {value}]} for a list of requirements.
create function lifelock_private.pet_check(p_user uuid, p_list jsonb, p_species text, p_since date, p_until date)
returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare c jsonb; v numeric; result jsonb := '[]'::jsonb; ok boolean := true;
begin
  for c in select value from jsonb_array_elements(p_list) loop
    v := lifelock_private.pet_value(p_user, c, p_species, p_since, p_until);
    result := result || jsonb_build_array(c || jsonb_build_object('value', v));
    if v < (c->>'n')::numeric then ok := false; end if;
  end loop;
  return jsonb_build_object('met', ok, 'criteria', result);
end
$$;

-- The three tier checks for one of a member's pets.
create function lifelock_private.pet_tiers(p_user uuid, p_species text, p_since date, p_until date) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare s public.pet_species; tiers jsonb := '[]'::jsonb;
begin
  select * into strict s from public.pet_species where id = p_species;
  for i in 0..2 loop
    tiers := tiers || jsonb_build_array(lifelock_private.pet_check(p_user, s.tiers -> i, p_species, p_since, p_until));
  end loop;
  return tiers;
end
$$;

-- Advances the member's current quest through every tier that is now met.
create function lifelock_private.sync_pets(p_user uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare q public.pets; s public.pet_species; today date; v_stage integer; tier jsonb;
begin
  select * into q from public.pets where user_id = p_user and questing for update;
  if not found then return '[]'::jsonb; end if;
  select * into strict s from public.pet_species where id = q.species_id;
  today := lifelock_private.user_today(p_user);
  v_stage := q.stage;
  while v_stage < 3 loop
    tier := lifelock_private.pet_check(p_user, s.tiers -> v_stage, q.species_id, q.quest_started_on, today);
    exit when not (tier->>'met')::boolean;
    v_stage := v_stage + 1;
  end loop;
  if v_stage = q.stage then return '[]'::jsonb; end if;
  update public.pets set stage = v_stage, questing = v_stage < 3,
      hatched_at = coalesce(hatched_at, now()),
      grown_at = case when v_stage >= 2 then coalesce(grown_at, now()) else grown_at end,
      legendary_at = case when v_stage >= 3 then coalesce(legendary_at, now()) else legendary_at end,
      favorite = favorite or not exists (select 1 from public.pets f where f.user_id = p_user and f.favorite)
    where user_id = p_user and species_id = q.species_id;
  if v_stage = 3 then
    update public.pet_quests set ended_on = greatest(started_on, today)
      where user_id = p_user and species_id = q.species_id and ended_on is null;
  end if;
  return jsonb_build_array(jsonb_build_object('user_id', p_user, 'species_id', q.species_id,
    'from', q.stage, 'to', v_stage));
end
$$;

-- Syncs every member's quest, then returns for each member: unlock status of every species,
-- the current quest's tiers, and saved (paused) progress of pets raised before:
-- {members: [{user_id, today, quest, unlocks: {species_id: check}, saved: {species_id: tiers}}], events}.
create function public.pet_overview() returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare m public.profiles; q public.pets; s public.pet_species; p public.pets; today date;
  events jsonb := '[]'::jsonb; members jsonb := '[]'::jsonb; unlocks jsonb; saved jsonb; quest jsonb;
begin
  perform lifelock_private.lock_app();
  perform lifelock_private.require_profile();
  for m in select * from public.profiles order by created_at loop
    events := events || lifelock_private.sync_pets(m.id);
    today := lifelock_private.user_today(m.id);
    unlocks := '{}'::jsonb;
    for s in select * from public.pet_species where active order by sort loop
      unlocks := unlocks || jsonb_build_object(s.id, lifelock_private.pet_check(m.id, s.unlock, null, null, today));
    end loop;
    quest := null;
    select * into q from public.pets where user_id = m.id and questing;
    if found then
      quest := jsonb_build_object('species_id', q.species_id, 'started_on', q.quest_started_on,
        'stage', q.stage, 'tiers', lifelock_private.pet_tiers(m.id, q.species_id, q.quest_started_on, today));
    end if;
    saved := '{}'::jsonb;
    for p in select * from public.pets where user_id = m.id and not questing and stage < 3 loop
      saved := saved || jsonb_build_object(p.species_id, lifelock_private.pet_tiers(m.id, p.species_id, null, today));
    end loop;
    members := members || jsonb_build_array(jsonb_build_object('user_id', m.id, 'today', today,
      'quest', quest, 'unlocks', unlocks, 'saved', saved));
  end loop;
  return jsonb_build_object('members', members, 'events', events);
end
$$;

-- Starts (or resumes) raising an unlocked egg. The pet in progress is paused: it keeps its
-- stage and counted progress (through yesterday; today goes to the new egg) but its timed
-- progress resets. Resuming a pet keeps its counted progress and restarts its timed windows.
create function public.choose_egg(p_species text) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; today date; s public.pet_species; cur public.pets; r public.pets; unlock jsonb;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  perform lifelock_private.sync_pets(u);
  select * into s from public.pet_species where id = p_species and active;
  if not found then raise exception 'unknown pet'; end if;
  today := lifelock_private.user_today(u);
  unlock := lifelock_private.pet_check(u, s.unlock, null, null, today);
  if not (unlock->>'met')::boolean then raise exception 'the % egg is still locked', s.name; end if;
  if exists (select 1 from public.pets where user_id = u and species_id = s.id and stage = 3) then
    raise exception 'your % is already legendary', s.name;
  end if;
  select * into cur from public.pets where user_id = u and questing;
  if found and cur.species_id = s.id then raise exception 'you are already raising the %', s.name; end if;
  -- Today belongs to the new egg: end the open stretch yesterday (or drop it if it began today).
  delete from public.pet_quests where user_id = u and ended_on is null and started_on >= today;
  update public.pet_quests set ended_on = today - 1 where user_id = u and ended_on is null;
  -- A legendary pet finished today also hands today over.
  update public.pet_quests set ended_on = today - 1 where user_id = u and ended_on = today and started_on < today;
  delete from public.pet_quests where user_id = u and ended_on = today and started_on = today;
  update public.pets set questing = false where user_id = u and questing;
  insert into public.pets(user_id, species_id, questing, quest_started_on) values (u, s.id, true, today)
    on conflict (user_id, species_id) do update set questing = true, quest_started_on = excluded.quest_started_on,
      chosen_at = now()
    returning * into r;
  insert into public.pet_quests(user_id, species_id, started_on) values (u, s.id, today);
  return jsonb_build_object('pet', to_jsonb(r), 'previous', cur.species_id,
    'events', lifelock_private.sync_pets(u));
end
$$;

create function public.set_favorite_pet(p_species text) returns void
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  if not exists (select 1 from public.pets where user_id = u and species_id = p_species and stage >= 1) then
    raise exception 'hatch this pet first';
  end if;
  update public.pets set favorite = false where user_id = u and favorite and species_id <> p_species;
  update public.pets set favorite = true where user_id = u and species_id = p_species;
end
$$;

revoke all on function lifelock_private.user_today(uuid) from public, anon, authenticated;
revoke all on function lifelock_private.all_goal_dates(uuid, date, date) from public, anon, authenticated;
revoke all on function lifelock_private.full_goal_periods(uuid, text, date, date) from public, anon, authenticated;
revoke all on function lifelock_private.quest_day(uuid, text, date, date) from public, anon, authenticated;
revoke all on function lifelock_private.quest_windows(uuid, text, date, date) from public, anon, authenticated;
revoke all on function lifelock_private.pet_value(uuid, jsonb, text, date, date) from public, anon, authenticated;
revoke all on function lifelock_private.pet_check(uuid, jsonb, text, date, date) from public, anon, authenticated;
revoke all on function lifelock_private.pet_tiers(uuid, text, date, date) from public, anon, authenticated;
revoke all on function lifelock_private.sync_pets(uuid) from public, anon, authenticated;
revoke all on function public.pet_overview() from public, anon;
revoke all on function public.choose_egg(text) from public, anon;
revoke all on function public.set_favorite_pet(text) from public, anon;
grant execute on function public.pet_overview(), public.choose_egg(text), public.set_favorite_pet(text) to authenticated;
