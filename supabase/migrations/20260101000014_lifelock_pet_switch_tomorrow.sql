-- Pet switches take effect the next day. Before this, the egg you switched to got today,
-- so you could wait to see which goals you hit today and then pick the egg they helped most.
-- Now the pet you're raising keeps today; the new egg starts tomorrow. Choosing the current
-- pet again cancels a pending switch. Picking an egg when none is in progress (your first egg,
-- or right after one turned legendary) still starts today.
-- Run after 20260101000013_lifelock_task_xp.sql. Safe to rerun.

create table if not exists public.pet_switches (
  user_id uuid primary key references public.profiles(id),
  species_id text not null references public.pet_species(id),
  effective_on date not null,
  created_at timestamptz not null default now()
);
alter table public.pet_switches enable row level security;
drop policy if exists members_read on public.pet_switches;
create policy members_read on public.pet_switches for select to authenticated using (public.is_member());
revoke all on public.pet_switches from public, anon, authenticated;
grant select on public.pet_switches to authenticated;
grant all on public.pet_switches to service_role;

-- Advances the quest in progress through every tier met by p_until.
create or replace function lifelock_private.sync_quest(p_user uuid, p_until date) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare q public.pets; s public.pet_species; v_stage integer; tier jsonb;
begin
  select * into q from public.pets where user_id = p_user and questing for update;
  if not found or p_until < q.quest_started_on then return '[]'::jsonb; end if;
  select * into strict s from public.pet_species where id = q.species_id;
  v_stage := q.stage;
  while v_stage < 3 loop
    tier := lifelock_private.pet_check(p_user, s.tiers -> v_stage, q.species_id, q.quest_started_on, p_until);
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
    update public.pet_quests set ended_on = greatest(started_on, p_until)
      where user_id = p_user and species_id = q.species_id and ended_on is null;
  end if;
  return jsonb_build_array(jsonb_build_object('user_id', p_user, 'species_id', q.species_id,
    'from', q.stage, 'to', v_stage));
end
$$;

-- Starts raising p_species on p_start: the open stretch ends the day before (or is dropped
-- if it began on/after p_start), and any pet in progress is paused.
create or replace function lifelock_private.start_quest(p_user uuid, p_species text, p_start date) returns public.pets
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare r public.pets;
begin
  delete from public.pet_quests where user_id = p_user and ended_on is null and started_on >= p_start;
  update public.pet_quests set ended_on = p_start - 1 where user_id = p_user and ended_on is null;
  -- A legendary pet finished on/after p_start hands those days over.
  update public.pet_quests set ended_on = p_start - 1
    where user_id = p_user and ended_on >= p_start and started_on < p_start;
  delete from public.pet_quests where user_id = p_user and ended_on >= p_start and started_on >= p_start;
  update public.pets set questing = false where user_id = p_user and questing;
  insert into public.pets(user_id, species_id, questing, quest_started_on) values (p_user, p_species, true, p_start)
    on conflict (user_id, species_id) do update set questing = true, quest_started_on = excluded.quest_started_on,
      chosen_at = now()
    returning * into r;
  insert into public.pet_quests(user_id, species_id, started_on) values (p_user, p_species, p_start);
  delete from public.pet_switches where user_id = p_user;
  return r;
end
$$;

-- Applies a due switch (after settling the old pet through the day before), then syncs.
create or replace function lifelock_private.sync_pets(p_user uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare sw public.pet_switches; today date; events jsonb := '[]'::jsonb;
begin
  today := lifelock_private.user_today(p_user);
  select * into sw from public.pet_switches where user_id = p_user for update;
  if found and sw.effective_on <= today then
    events := lifelock_private.sync_quest(p_user, sw.effective_on - 1);
    if exists (select 1 from public.pets where user_id = p_user and species_id = sw.species_id and stage = 3) then
      delete from public.pet_switches where user_id = p_user;
    else
      perform lifelock_private.start_quest(p_user, sw.species_id, sw.effective_on);
    end if;
  end if;
  return events || lifelock_private.sync_quest(p_user, today);
end
$$;

create or replace function public.choose_egg(p_species text) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; today date; s public.pet_species; cur public.pets; r public.pets; unlock jsonb; events jsonb;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  events := lifelock_private.sync_pets(u);
  select * into s from public.pet_species where id = p_species and active;
  if not found then raise exception 'unknown pet'; end if;
  today := lifelock_private.user_today(u);
  select * into cur from public.pets where user_id = u and questing;
  if found and cur.species_id = s.id then
    if exists (select 1 from public.pet_switches where user_id = u) then
      delete from public.pet_switches where user_id = u;
      return jsonb_build_object('cancelled', true, 'pet', to_jsonb(cur), 'events', events);
    end if;
    raise exception 'you are already raising the %', s.name;
  end if;
  unlock := lifelock_private.pet_check(u, s.unlock, null, null, today);
  if not (unlock->>'met')::boolean then raise exception 'the % egg is still locked', s.name; end if;
  if exists (select 1 from public.pets where user_id = u and species_id = s.id and stage = 3) then
    raise exception 'your % is already legendary', s.name;
  end if;
  if cur.species_id is not null then
    insert into public.pet_switches(user_id, species_id, effective_on) values (u, s.id, today + 1)
      on conflict (user_id) do update set species_id = excluded.species_id,
        effective_on = excluded.effective_on, created_at = now();
    return jsonb_build_object('scheduled', true, 'species_id', s.id, 'effective_on', today + 1,
      'previous', cur.species_id, 'events', events);
  end if;
  r := lifelock_private.start_quest(u, s.id, today);
  return jsonb_build_object('pet', to_jsonb(r), 'previous', null,
    'events', events || lifelock_private.sync_pets(u));
end
$$;

revoke all on function lifelock_private.sync_quest(uuid, date) from public, anon, authenticated;
revoke all on function lifelock_private.start_quest(uuid, text, date) from public, anon, authenticated;
revoke all on function lifelock_private.sync_pets(uuid) from public, anon, authenticated;
revoke all on function public.choose_egg(text) from public, anon;
grant execute on function public.choose_egg(text) to authenticated;
