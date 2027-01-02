-- 1. Schema version: the app warns everyone when the database is behind the code.
-- 2. Keepalive: a GitHub Action pings keepalive() every few days so the free project isn't paused.
--    Settings → Admin shows the last ping and other health checks (admin_status).
-- 3. Undo: a deleted task can be restored for 15 minutes (restore_task).
-- 4. Team challenges: one shared goal per week for both of you; each person claims +25 XP and
--    +25 coins once everyone has hit it.
-- 5. Push notifications for task requests, replies and kudos (when the push schema is installed;
--    rerun supabase/push/schema.sql first so these kinds exist). A push problem never blocks saving.
-- Run after 20260101000024_lifelock_task_offers_and_cheers.sql. Safe to rerun.

-- Bump this in every later migration; the app compares it with the version it expects.
create or replace function public.lifelock_schema_version() returns integer
language sql immutable set search_path = pg_catalog as $$ select 25 $$;
revoke all on function public.lifelock_schema_version() from public, anon;
grant execute on function public.lifelock_schema_version() to authenticated, service_role;

create table if not exists lifelock_private.keepalive (
  id boolean primary key default true check (id),
  pinged_at timestamptz not null default now(),
  pings bigint not null default 0
);
revoke all on lifelock_private.keepalive from public, anon, authenticated;

-- Callable with the public anon key. At most one recorded ping a minute; returns null when skipped.
create or replace function public.keepalive() returns timestamptz
language sql volatile security definer set search_path = pg_catalog, lifelock_private as $$
  insert into lifelock_private.keepalive as k (id, pinged_at, pings) values (true, now(), 1)
  on conflict (id) do update set pinged_at = now(), pings = k.pings + 1
    where k.pinged_at < now() - interval '1 minute'
  returning pinged_at
$$;
revoke all on function public.keepalive() from public;
grant execute on function public.keepalive() to anon, authenticated, service_role;

-- Health checks for Settings → Admin. Every check degrades to null when it can't be read.
create or replace function public.admin_status() returns jsonb
language plpgsql volatile security definer set search_path = pg_catalog, public, lifelock_private as $$
declare push_v integer; scheduler boolean; settle boolean; k lifelock_private.keepalive;
begin
  perform lifelock_private.require_member();
  begin
    if to_regprocedure('public.push_schema_version()') is not null then
      execute 'select public.push_schema_version()' into push_v;
    end if;
    if to_regprocedure('push_private.scheduler_active()') is not null then
      execute 'select push_private.scheduler_active()' into scheduler;
    end if;
  exception when others then null;
  end;
  begin
    if to_regclass('cron.job') is null then settle := false;
    else execute 'select exists (select 1 from cron.job where jobname = $1 and active)' into settle using 'lifelock-settle';
    end if;
  exception when others then settle := null;
  end;
  select * into k from lifelock_private.keepalive;
  return jsonb_build_object(
    'schema_version', public.lifelock_schema_version(),
    'push_installed', to_regclass('public.push_items') is not null,
    'push_schema_version', push_v,
    'push_scheduler', scheduler,
    'settle_scheduled', settle,
    'keepalive_at', k.pinged_at,
    'keepalive_pings', k.pings);
end $$;
revoke all on function public.admin_status() from public, anon;
grant execute on function public.admin_status() to authenticated;

-- Undo a delete shortly after it happened.
create or replace function public.restore_task(p_task_id uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private as $$
declare u uuid; t public.tasks;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  select * into t from public.tasks where id = p_task_id;
  if not found or t.deleted_at is null then raise exception 'task not found or not deleted'; end if;
  if t.deleted_at < statement_timestamp() - interval '15 minutes' then
    raise exception 'too late to undo; add the task again';
  end if;
  perform lifelock_private.check_task_edit(t, u);
  perform lifelock_private.settle_all();
  update public.tasks set deleted_at = null, updated_at = statement_timestamp() where id = p_task_id;
  return jsonb_build_object('restored', true, 'task_id', p_task_id);
end $$;
revoke all on function public.restore_task(uuid) from public, anon;
grant execute on function public.restore_task(uuid) to authenticated;

-- Team challenges. Mirrors src/challenges.js: the list rotates every Monday, starting 2026-01-05.
alter table public.ledger drop constraint if exists ledger_kind_check;
alter table public.ledger add constraint ledger_kind_check
  check (kind in ('day_reward', 'freeze_purchase', 'task_void', 'health_reward', 'reward_purchase', 'kudos',
    'streak_milestone', 'task_done', 'team_challenge'));

create table if not exists public.team_challenge_claims (
  week_start date not null,
  user_id uuid not null references public.profiles(id),
  challenge text not null,
  xp integer not null,
  coins integer not null,
  claimed_at timestamptz not null default now(),
  primary key (week_start, user_id)
);
alter table public.team_challenge_claims enable row level security;
revoke all on public.team_challenge_claims from public, anon, authenticated;
grant select on public.team_challenge_claims to authenticated;
grant all on public.team_challenge_claims to service_role;
drop policy if exists members_read on public.team_challenge_claims;
create policy members_read on public.team_challenge_claims for select to authenticated using (public.is_member());

create or replace function lifelock_private.team_challenge(p_week_start date)
returns table (id text, metric text, goal integer) language sql immutable set search_path = pg_catalog as $$
  select c.id, c.metric, c.goal from (values
    (0, 'water5', 'water', 5), (1, 'steps4', 'steps', 4), (2, 'sleep5', 'sleep', 5), (3, 'tasks6', 'tasks', 6),
    (4, 'streak6', 'streak', 6), (5, 'screen4', 'screen', 4), (6, 'perfect2', 'perfect', 2)) c(n, id, metric, goal)
  where c.n = (((p_week_start - date '2026-01-05') / 7) % 7 + 7) % 7
$$;

-- Finished (settled) days that week that count toward the challenge.
create or replace function lifelock_private.team_challenge_days(p_user uuid, p_week_start date, p_metric text)
returns integer language sql stable set search_path = pg_catalog, public as $$
  select count(*)::integer from public.day_results r
  where r.user_id = p_user and r.local_date between p_week_start and p_week_start + 6 and r.outcome <> 'pending'
    and case p_metric
      when 'streak' then r.outcome = 'rewarded'
      when 'perfect' then coalesce((r.snapshot ->> 'hits')::integer, 0) = 5
      else coalesce((r.snapshot -> 'criteria' ->> p_metric)::boolean, false) end
$$;
revoke all on function lifelock_private.team_challenge(date), lifelock_private.team_challenge_days(uuid, date, text)
  from public, anon, authenticated;

create or replace function public.claim_team_challenge(p_week_start date) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private as $$
declare u uuid; c record; m record; today date; reward constant integer := 25;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  if p_week_start is null or extract(isodow from p_week_start) <> 1 then raise exception 'pick a week that starts on a Monday'; end if;
  select (lifelock_private.effective_at() at time zone p.timezone)::date into today from public.profiles p where p.id = u;
  if p_week_start > today or p_week_start < today - 20 then raise exception 'that challenge can no longer be claimed'; end if;
  if exists (select 1 from public.team_challenge_claims where week_start = p_week_start and user_id = u) then
    raise exception 'you already claimed this challenge';
  end if;
  perform lifelock_private.settle_all();
  select * into strict c from lifelock_private.team_challenge(p_week_start);
  for m in select p.id from public.profiles p where public.is_active_member(p.id) loop
    if lifelock_private.team_challenge_days(m.id, p_week_start, c.metric) < c.goal then
      raise exception 'not done yet: everyone needs % finished days', c.goal;
    end if;
  end loop;
  insert into public.team_challenge_claims(week_start, user_id, challenge, xp, coins)
    values (p_week_start, u, c.id, reward, reward);
  update public.profiles set xp = xp + reward, coins = coins + reward where id = u;
  insert into public.ledger(user_id, local_date, kind, xp_delta, coin_delta) values (u, today, 'team_challenge', reward, reward);
  return jsonb_build_object('week_start', p_week_start, 'challenge', c.id, 'xp', reward, 'coins', reward);
end $$;
revoke all on function public.claim_team_challenge(date) from public, anon;
grant execute on function public.claim_team_challenge(date) to authenticated;

-- Push notifications for task requests and kudos. Sent right away through push_private.notify_now
-- (supabase/push/schema.sql); skipped quietly when push isn't installed or the send can't be queued.
create or replace function lifelock_private.push_now(p_user uuid, p_kind text, p_key text, p_title text) returns void
language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  if p_user is null or p_title is null or to_regprocedure('push_private.notify_now(uuid,text,text,text)') is null then return; end if;
  execute 'select push_private.notify_now($1, $2, $3, $4)' using p_user, p_kind, left(p_key, 200), left(p_title, 200);
exception when others then
  raise warning 'lifelock push skipped: %', sqlerrm;
end $$;

create or replace function lifelock_private.member_name(p_user uuid) returns text
language sql stable security definer set search_path = pg_catalog, public as $$
  select coalesce((select nullif(btrim(display_name), '') from public.profiles where id = p_user), 'Your partner')
$$;

create or replace function lifelock_private.offer_push() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private as $$
declare v_title text; stamp text := extract(epoch from clock_timestamp())::text;
begin
  if tg_op = 'DELETE' then
    -- An offer disappears when it's accepted (the person is now assigned) or the task changes.
    if old.status = 'pending' and exists (select 1 from public.task_assignments a
        where a.task_id = old.task_id and a.user_id = old.user_id) then
      select title into v_title from public.tasks where id = old.task_id;
      perform push_now(old.offered_by, 'offer', 'i:offer:' || old.task_id || ':' || old.user_id || ':yes:' || stamp,
        '✅ ' || member_name(old.user_id) || ' accepted “' || coalesce(v_title, 'a task') || '”');
    end if;
    return old;
  end if;
  select title into v_title from public.tasks where id = new.task_id;
  if new.status = 'pending' and (tg_op = 'INSERT' or old.status <> 'pending') then
    perform push_now(new.user_id, 'offer', 'i:offer:' || new.task_id || ':' || new.user_id || ':ask:' || stamp,
      '📨 ' || member_name(new.offered_by) || ' asked you to do “' || coalesce(v_title, 'a task') || '”');
  elsif tg_op = 'UPDATE' and new.status = 'declined' and old.status = 'pending' then
    perform push_now(new.offered_by, 'offer', 'i:offer:' || new.task_id || ':' || new.user_id || ':no:' || stamp,
      '🙅 ' || member_name(new.user_id) || ' declined “' || coalesce(v_title, 'a task') || '”');
  end if;
  return new;
end $$;
drop trigger if exists task_offers_push on public.task_offers;
create trigger task_offers_push after insert or update or delete on public.task_offers
  for each row execute function lifelock_private.offer_push();

create or replace function lifelock_private.kudos_push() returns trigger
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private as $$
declare v_title text; v_note text := btrim(coalesce(new.note, ''));
begin
  select title into v_title from public.tasks where id = new.task_id;
  perform push_now(new.to_user, 'kudos', 'i:kudos:' || new.id,
    case when new.xp > 0
      then '🎉 ' || member_name(new.from_user) || ' sent you ' || new.size || ' kudos (+' || new.xp || ' XP)'
      else '📣 ' || member_name(new.from_user) || ' cheered you on' end
    || ' for “' || coalesce(v_title, 'a task') || '”'
    || case when v_note <> '' then ': “' || v_note || '”' else '' end);
  return new;
end $$;
drop trigger if exists kudos_push on public.kudos;
create trigger kudos_push after insert on public.kudos
  for each row execute function lifelock_private.kudos_push();

revoke all on function lifelock_private.push_now(uuid, text, text, text), lifelock_private.member_name(uuid),
  lifelock_private.offer_push(), lifelock_private.kudos_push() from public, anon, authenticated;
