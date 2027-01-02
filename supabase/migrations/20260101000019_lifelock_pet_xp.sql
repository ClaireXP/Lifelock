-- Pet XP and pet levels. Each day belongs to the pet you were raising (public.pet_quests), so a
-- pet's XP is all the XP you earned on its days, and its level uses the same curve as yours.
-- Your player level is still your total XP (XP earned with no egg in progress counts only for you).
-- New requirement types for pet_species.unlock:
--   {"type":"pet_level","n":5}               have any pet at level 5+
--   {"type":"species_level","id":"owl","n":4}  have your Owl at level 4+
-- pet_overview() now also returns members[].pet_xp: {species_id: xp}.
-- Run after 20260101000018_lifelock_streak_tiers.sql, then rerun supabase/pets/species.sql. Safe to rerun.

create or replace function lifelock_private.pet_xp_map(p_user uuid, p_until date) returns jsonb
language sql stable security definer set search_path = pg_catalog, public
as $$
  select coalesce(jsonb_object_agg(x.species_id, x.xp), '{}'::jsonb) from (
    select q.species_id, greatest(0, coalesce(sum(l.xp_delta), 0)) as xp
    from public.pet_quests q
    left join public.ledger l on l.user_id = q.user_id
      and l.local_date between q.started_on and least(coalesce(q.ended_on, p_until), p_until)
    where q.user_id = p_user and q.started_on <= p_until
    group by q.species_id
  ) x
$$;

create or replace function lifelock_private.pet_value(p_user uuid, c jsonb, p_species text, p_since date, p_until date)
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
  elsif t = 'pet_level' then
    select max(lifelock_private.level_for(e.value::bigint)) into v
      from jsonb_each_text(lifelock_private.pet_xp_map(p_user, p_until)) e;
  elsif t = 'species_level' then
    select lifelock_private.level_for(coalesce((lifelock_private.pet_xp_map(p_user, p_until)->>(c->>'id'))::bigint, 0))
      into v
      where exists (select 1 from public.pets where user_id = p_user and species_id = c->>'id');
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

create or replace function public.pet_overview() returns jsonb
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
      'quest', quest, 'unlocks', unlocks, 'saved', saved, 'pet_xp', lifelock_private.pet_xp_map(m.id, today)));
  end loop;
  return jsonb_build_object('members', members, 'events', events);
end
$$;

revoke all on function lifelock_private.pet_xp_map(uuid, date) from public, anon, authenticated;
revoke all on function lifelock_private.pet_value(uuid, jsonb, text, date, date) from public, anon, authenticated;
revoke all on function public.pet_overview() from public, anon;
grant execute on function public.pet_overview() to authenticated;
