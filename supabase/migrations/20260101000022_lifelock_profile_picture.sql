-- Profile pictures are chosen separately from the favorite companion. Everyone starts as an egg
-- (null) and unlocks each pet as a picture once it hatches.
-- Run after 20260101000021_lifelock_sleep_counts_today.sql. Safe to rerun.

alter table public.profiles add column if not exists picture text;

-- Sets your own picture to a hatched pet; null or blank goes back to the egg.
create or replace function public.set_picture(p_species text)
returns public.profiles
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare v_species text := nullif(btrim(coalesce(p_species, '')), ''); p public.profiles;
begin
  if not public.is_member() then raise exception 'not a member' using errcode = '42501'; end if;
  if v_species is not null and not exists (
    select 1 from public.pets where user_id = auth.uid() and species_id = v_species and stage >= 1
  ) then
    raise exception 'hatch this pet first' using errcode = '22023';
  end if;
  update public.profiles set picture = v_species where id = auth.uid() returning * into p;
  if not found then raise exception 'member not found' using errcode = 'P0002'; end if;
  return p;
end
$$;
revoke all on function public.set_picture(text) from public, anon;
grant execute on function public.set_picture(text) to authenticated;
