-- Display names: either member can name themselves or their partner; both see the same names.
-- Run after 20260101000011_lifelock_live_steps.sql. Safe to rerun.

alter table public.profiles add column if not exists display_name text;
alter table public.profiles drop constraint if exists profiles_display_name_check;
alter table public.profiles add constraint profiles_display_name_check
  check (display_name is null or char_length(display_name) between 1 and 40);

-- A blank name clears it (the app falls back to "Partner").
create or replace function public.set_display_name(p_user_id uuid, p_name text)
returns public.profiles
language plpgsql security definer set search_path = pg_catalog, public
as $$
declare v_name text := nullif(btrim(coalesce(p_name, '')), ''); p public.profiles;
begin
  if not public.is_member() then raise exception 'not a member' using errcode = '42501'; end if;
  if not public.is_active_member(p_user_id) then raise exception 'member not found' using errcode = 'P0002'; end if;
  if char_length(v_name) > 40 then raise exception 'names can be at most 40 characters' using errcode = '22023'; end if;
  update public.profiles set display_name = v_name where id = p_user_id returning * into p;
  if not found then raise exception 'member not found' using errcode = 'P0002'; end if;
  return p;
end
$$;
revoke all on function public.set_display_name(uuid, text) from public, anon;
grant execute on function public.set_display_name(uuid, text) to authenticated;
