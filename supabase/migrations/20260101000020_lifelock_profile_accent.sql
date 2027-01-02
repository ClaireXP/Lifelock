-- Accent colors live on the profile so each member's card can use their own color on the other's phone.
-- Run after 20260101000019_lifelock_pet_xp.sql. Safe to rerun.

alter table public.profiles add column if not exists accent text;
alter table public.profiles drop constraint if exists profiles_accent_check;
alter table public.profiles add constraint profiles_accent_check
  check (accent is null or accent ~ '^#[0-9a-f]{6}$');

-- Sets your own accent; null or blank clears it.
create or replace function public.set_accent(p_color text)
returns public.profiles
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare v_color text := lower(nullif(btrim(coalesce(p_color, '')), '')); p public.profiles;
begin
  if not public.is_member() then raise exception 'not a member' using errcode = '42501'; end if;
  if v_color is not null and v_color !~ '^#[0-9a-f]{6}$' then
    raise exception 'accent must look like #a1b2c3' using errcode = '22023';
  end if;
  update public.profiles set accent = v_color where id = auth.uid() returning * into p;
  if not found then raise exception 'member not found' using errcode = 'P0002'; end if;
  return p;
end
$$;
revoke all on function public.set_accent(text) from public, anon;
grant execute on function public.set_accent(text) to authenticated;
