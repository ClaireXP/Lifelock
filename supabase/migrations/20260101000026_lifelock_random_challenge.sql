-- Team challenges are picked at random each week (from 2027-01-04), never the same one twice in a row.
-- The pick is a seeded shuffle of the week number, so the app (src/couple-ui.js challengeFor) and the
-- database always agree without storing anything. Earlier weeks keep the old fixed rotation.
-- Run after 20260101000025_lifelock_admin_and_team.sql. Safe to rerun.

create or replace function public.lifelock_schema_version() returns integer
language sql immutable set search_path = pg_catalog as $$ select 26 $$;
revoke all on function public.lifelock_schema_version() from public, anon;
grant execute on function public.lifelock_schema_version() to authenticated, service_role;

create or replace function lifelock_private.team_challenge(p_week_start date)
returns table (id text, metric text, goal integer) language plpgsql immutable set search_path = pg_catalog as $$
declare
  n integer := (p_week_start - date '2026-01-05') / 7;
  r integer := (p_week_start - date '2027-01-04') / 7;
  idx integer;
  k integer;
begin
  if r < 0 then
    idx := (n % 7 + 7) % 7;
  else
    idx := ((n - r - 1) % 7 + 7) % 7;
    for k in 0..r loop
      idx := (idx + 1 + (((k::bigint * 2654435761 + 40503) % 4294967296) / 65536) % 6) % 7;
    end loop;
  end if;
  return query select c.id, c.metric, c.goal from (values
    (0, 'water5', 'water', 5), (1, 'steps4', 'steps', 4), (2, 'sleep5', 'sleep', 5), (3, 'tasks6', 'tasks', 6),
    (4, 'streak6', 'streak', 6), (5, 'screen4', 'screen', 4), (6, 'perfect2', 'perfect', 2)) c(n, id, metric, goal)
  where c.n = idx;
end $$;
revoke all on function lifelock_private.team_challenge(date) from public, anon, authenticated;
