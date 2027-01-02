-- Pin up to 3 hatched pets to show off at the top of your pet collection (both members see them).
-- pets.pinned_at orders the showcase; set_pet_pinned(species, true/false) pins or unpins your own pet.
-- Run after 20260101000015_lifelock_counts_and_pet_names.sql. Safe to rerun.

alter table public.pets add column if not exists pinned_at timestamptz;
alter table public.pets drop constraint if exists pets_pinned_hatched_check;
alter table public.pets add constraint pets_pinned_hatched_check check (pinned_at is null or stage >= 1);

create or replace function public.set_pet_pinned(p_species text, p_pinned boolean) returns void
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  if not coalesce(p_pinned, false) then
    update public.pets set pinned_at = null where user_id = u and species_id = p_species;
    return;
  end if;
  if not exists (select 1 from public.pets where user_id = u and species_id = p_species and stage >= 1) then
    raise exception 'hatch this pet first';
  end if;
  if exists (select 1 from public.pets where user_id = u and species_id = p_species and pinned_at is not null) then
    return;
  end if;
  if (select count(*) from public.pets where user_id = u and pinned_at is not null) >= 3 then
    raise exception 'you can pin up to 3 pets; unpin one first';
  end if;
  update public.pets set pinned_at = statement_timestamp() where user_id = u and species_id = p_species;
end
$$;

revoke all on function public.set_pet_pinned(text, boolean) from public, anon;
grant execute on function public.set_pet_pinned(text, boolean) to authenticated;
