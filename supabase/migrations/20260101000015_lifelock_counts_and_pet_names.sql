-- Several-times-a-week tasks can count more than once a day, and their count can be fixed:
-- * completions.times: how many times the task was done that day (1 unless adjusted).
-- * adjust_task_count(+1 / -1): +1 adds a time today (the caller did it, +5 XP); -1 takes back
--   the latest time this week (today first, then earlier days), returning its 5 XP.
-- * Weekly targets, the Sunday check and the target guard count times instead of rows.
-- Pets can have names: pets.nickname, set with set_pet_name (your own pets; blank clears it).
-- Run after 20260101000014_lifelock_pet_switch_tomorrow.sql. Safe to rerun.

alter table public.completions add column if not exists times smallint not null default 1;
alter table public.completions drop constraint if exists completions_times_check;
alter table public.completions add constraint completions_times_check check (times between 1 and 7);

create or replace function lifelock_private.settle_user(p_user uuid, p_limit integer)
returns integer
language plpgsql security definer
set search_path = pg_catalog, public, lifelock_private
as $$
declare
  p public.profiles%rowtype;
  d date; today date; n integer := 0;
  item record; applicable integer; voided integer; recurring integer;
  missed boolean; snap jsonb; is_void boolean; is_done boolean;
  week_count integer; amount bigint; mult integer; outcome text;
  old_level integer; ms record; milestone jsonb;
begin
  select * into strict p from public.profiles where id = p_user for update;
  today := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p.next_settle_date > today then
    raise exception 'local date already settled; check server clock and timezone';
  end if;
  while p.next_settle_date < today and n < p_limit loop
    d := p.next_settle_date;
    applicable := 0; voided := 0; recurring := 0; missed := false; snap := '[]'::jsonb;
    for item in
      select t.* from public.tasks t
      join public.task_assignments a on a.task_id = t.id
      where a.user_id = p_user and t.deleted_at is null
        and (t.kind <> 'once' or t.due_date = d)
      order by t.id
    loop
      applicable := applicable + 1;
      if item.kind <> 'once' then recurring := recurring + 1; end if;
      select exists(select 1 from public.task_voids v
        where v.task_id = item.id and v.user_id = p_user and v.local_date = d) into is_void;
      if is_void then voided := voided + 1; end if;
      if item.kind = 'once' then
        select coalesce((select c.completed from public.completions c
          where c.task_id = item.id and c.user_id = p_user and c.local_date <= d
          order by c.local_date desc limit 1), false) into is_done;
      else
        select exists(select 1 from public.completions c
          where c.task_id = item.id and c.user_id = p_user and c.local_date = d
            and c.completed) into is_done;
      end if;
      week_count := null;
      if item.kind in ('weekly', 'x_per_week') then
        select coalesce(sum(c.times), 0) into week_count from public.completions c
        where c.task_id = item.id and c.user_id = p_user
          and c.local_date between d - (extract(isodow from d)::integer - 1) and d
          and c.completed;
      end if;
      if not is_void and (
        (item.kind = 'daily' and not is_done) or
        (item.kind = 'once' and item.due_date = d and not is_done) or
        (item.kind in ('weekly', 'x_per_week') and extract(isodow from d) = 7 and week_count < item.target)
      ) then missed := true; end if;
      snap := snap || jsonb_build_array(jsonb_build_object(
        'task_id', item.id, 'title', item.title, 'kind', item.kind,
        'target', item.target, 'due_date', item.due_date, 'voided', is_void,
        'completed', is_done, 'week_count', week_count));
    end loop;
    amount := 0; mult := 1; milestone := null;
    if missed then
      if p.freezes > 0 then
        p.freezes := p.freezes - 1; outcome := 'frozen';
      else
        p.streak := 0; outcome := 'missed';
      end if;
    elsif recurring > 0 and applicable > voided then
      p.streak := p.streak + 1; outcome := 'rewarded';
      amount := least(10 + p.streak::bigint, 40);
      if p.streak % 7 = 0 then
        amount := amount + least(50 * (p.streak::bigint / 7), 300);
      end if;
      if exists (select 1 from public.day_results r
                 where r.user_id = p_user and r.local_date = d - 1
                   and (r.snapshot ->> 'leveled_up')::boolean) then
        mult := 2;
      end if;
      amount := amount * mult;
      select * into ms from lifelock_private.streak_milestone(p.streak);
      if ms.xp is not null then
        milestone := jsonb_build_object('streak', p.streak, 'xp', ms.xp, 'coins', ms.coins);
      end if;
    else
      outcome := 'preserved';
    end if;
    -- Health XP awarded during day d counts toward that day's level-up check.
    old_level := lifelock_private.level_for(p.xp - coalesce((select sum(l.xp_delta) from public.ledger l
      where l.user_id = p_user and l.local_date = d and l.kind = 'health_reward'), 0)::bigint);
    p.xp := p.xp + amount + coalesce((milestone ->> 'xp')::bigint, 0);
    p.coins := p.coins + amount + coalesce((milestone ->> 'coins')::bigint, 0);
    insert into public.day_results(user_id, local_date, timezone, outcome, streak,
      xp_awarded, coins_awarded, multiplier, snapshot)
    values (p_user, d, p.timezone, outcome, p.streak, amount, amount, mult,
      jsonb_build_object('tasks', snap, 'leveled_up', lifelock_private.level_for(p.xp) > old_level)
        || case when milestone is null then '{}'::jsonb else jsonb_build_object('milestone', milestone) end);
    if amount > 0 then
      insert into public.ledger(user_id, local_date, kind, xp_delta, coin_delta)
      values (p_user, d, 'day_reward', amount, amount);
    end if;
    if milestone is not null then
      insert into public.ledger(user_id, local_date, kind, xp_delta, coin_delta)
      values (p_user, d, 'streak_milestone', (milestone ->> 'xp')::bigint, (milestone ->> 'coins')::bigint);
    end if;
    p.next_settle_date := d + 1;
    n := n + 1;
  end loop;
  update public.profiles set streak = p.streak, xp = p.xp, coins = p.coins,
    freezes = p.freezes, next_settle_date = p.next_settle_date where id = p_user;
  return n;
end
$$;

create or replace function public.mark_task(
  p_task_id uuid, p_user_id uuid, p_completed boolean, p_local_date date, p_doers uuid[] default null
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; v_target uuid; p public.profiles; t public.tasks; d date; doers uuid[]; x uuid;
  cur public.completions; currently boolean;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  if p_completed is null then raise exception 'completed is required'; end if;
  v_target := coalesce(p_user_id, u);
  if not exists (select 1 from public.profiles where id = v_target) or not public.is_active_member(v_target) then
    raise exception 'member not found';
  end if;
  perform lifelock_private.settle_user(v_target, 366);
  select * into strict p from public.profiles where id = v_target;
  d := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p.next_settle_date < d then raise exception 'settlement backlog; call settle_my_days first'; end if;
  if p_local_date is distinct from d then
    raise exception 'stale local date; refresh before changing a completion';
  end if;
  select task.* into t from public.tasks task join public.task_assignments a on a.task_id = task.id
    where task.id = p_task_id and a.user_id = v_target and task.deleted_at is null;
  if not found then raise exception 'assigned active task not found'; end if;
  if v_target <> u and (exists (select 1 from public.water_settings w where w.task_id = t.id)
      or exists (select 1 from public.step_settings s where s.task_id = t.id)) then
    raise exception 'water and step tasks check themselves off from their logs';
  end if;

  doers := '{}';
  if p_completed then
    doers := coalesce(p_doers, array[u]);
    if cardinality(doers) = 0 or array_position(doers, null) is not null then
      raise exception 'choose who did it';
    end if;
    select coalesce(array_agg(distinct v order by v), '{}') into doers from unnest(doers) v;
    foreach x in array doers loop
      if not exists (select 1 from public.profiles where id = x) or not public.is_active_member(x) then
        raise exception 'member not found';
      end if;
      perform lifelock_private.settle_user(x, 366);
    end loop;
  end if;

  -- The completion currently in effect (one-time tasks stay done from the day they were checked).
  if t.kind = 'once' then
    select * into cur from public.completions c where c.task_id = t.id and c.user_id = v_target and c.local_date <= d
      order by c.local_date desc limit 1;
  else
    select * into cur from public.completions c where c.task_id = t.id and c.user_id = v_target and c.local_date = d;
  end if;
  currently := coalesce(cur.completed, false);
  if currently = p_completed and (not p_completed or cur.done_by = doers) then
    return jsonb_build_object('task_id', t.id, 'user_id', v_target, 'local_date', d, 'completed', p_completed,
      'done_by', to_jsonb(coalesce(cur.done_by, '{}')));
  end if;
  if p_completed and not currently and t.kind in ('weekly', 'x_per_week')
     and (select coalesce(sum(c.times), 0) from public.completions c where c.task_id = t.id
       and c.user_id = v_target and c.completed
       and c.local_date between d - (extract(isodow from d)::integer - 1) and d) >= t.target then
    raise exception 'weekly target already reached';
  end if;

  if currently then
    foreach x in array cur.done_by loop
      perform lifelock_private.task_xp(x, -5 * cur.times, t.id);
    end loop;
    update public.completions set done_by = '{}'
      where task_id = cur.task_id and user_id = cur.user_id and local_date = cur.local_date;
  end if;
  insert into public.completions(task_id, user_id, local_date, completed, times, done_by, marked_by)
  values (t.id, v_target, d, p_completed, 1, doers, case when u = v_target then null else u end)
  on conflict (task_id, user_id, local_date) do update
    set completed = excluded.completed, times = 1, done_by = excluded.done_by, marked_by = excluded.marked_by,
      completed_at = case when completions.completed is distinct from excluded.completed
        then statement_timestamp() else completions.completed_at end;
  foreach x in array doers loop
    perform lifelock_private.task_xp(x, 5, t.id);
  end loop;
  return jsonb_build_object('task_id', t.id, 'user_id', v_target, 'local_date', d, 'completed', p_completed,
    'done_by', to_jsonb(doers), 'xp', 5 * cardinality(doers));
end
$$;

create or replace function public.adjust_task_count(
  p_task_id uuid, p_user_id uuid, p_delta integer, p_local_date date
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; v_target uuid; p public.profiles; t public.tasks; d date; wk date; total integer;
  cur public.completions; x uuid; marker uuid;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  if p_delta is null or p_delta not in (-1, 1) then raise exception 'change the count by one at a time'; end if;
  v_target := coalesce(p_user_id, u);
  if not exists (select 1 from public.profiles where id = v_target) or not public.is_active_member(v_target) then
    raise exception 'member not found';
  end if;
  perform lifelock_private.settle_user(v_target, 366);
  perform lifelock_private.settle_user(u, 366);
  select * into strict p from public.profiles where id = v_target;
  d := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p.next_settle_date < d then raise exception 'settlement backlog; call settle_my_days first'; end if;
  if p_local_date is distinct from d then
    raise exception 'stale local date; refresh before changing a completion';
  end if;
  select task.* into t from public.tasks task join public.task_assignments a on a.task_id = task.id
    where task.id = p_task_id and a.user_id = v_target and task.deleted_at is null;
  if not found then raise exception 'assigned active task not found'; end if;
  if t.kind <> 'x_per_week' then raise exception 'only several-times-a-week tasks have a count'; end if;
  wk := d - (extract(isodow from d)::integer - 1);
  select coalesce(sum(c.times), 0) into total from public.completions c
    where c.task_id = t.id and c.user_id = v_target and c.completed and c.local_date between wk and d;
  marker := case when u = v_target then null else u end;

  if p_delta = 1 then
    if total >= t.target then raise exception 'weekly target already reached'; end if;
    select * into cur from public.completions c where c.task_id = t.id and c.user_id = v_target and c.local_date = d;
    if found and cur.completed then
      update public.completions set times = times + 1, marked_by = marker,
        done_by = (select coalesce(array_agg(distinct v order by v), '{}') from unnest(cur.done_by || u) v)
        where task_id = t.id and user_id = v_target and local_date = d;
    else
      insert into public.completions(task_id, user_id, local_date, completed, times, done_by, marked_by)
      values (t.id, v_target, d, true, 1, array[u], marker)
      on conflict (task_id, user_id, local_date) do update
        set completed = true, times = 1, done_by = excluded.done_by, marked_by = excluded.marked_by,
          completed_at = statement_timestamp();
    end if;
    perform lifelock_private.task_xp(u, 5, t.id);
  else
    if total = 0 then raise exception 'nothing to take back this week'; end if;
    select * into cur from public.completions c
      where c.task_id = t.id and c.user_id = v_target and c.completed and c.local_date between wk and d
      order by c.local_date desc limit 1;
    foreach x in array cur.done_by loop
      perform lifelock_private.task_xp(x, -5, t.id);
    end loop;
    if cur.times > 1 then
      update public.completions set times = times - 1, marked_by = marker
        where task_id = cur.task_id and user_id = cur.user_id and local_date = cur.local_date;
    else
      update public.completions set completed = false, times = 1, done_by = '{}', marked_by = marker,
        completed_at = statement_timestamp()
        where task_id = cur.task_id and user_id = cur.user_id and local_date = cur.local_date;
    end if;
  end if;
  return jsonb_build_object('task_id', t.id, 'user_id', v_target, 'local_date', d,
    'week_count', total + p_delta, 'target', t.target, 'xp', case when p_delta = 1 then 5 else 0 end);
end
$$;

alter table public.pets add column if not exists nickname text;
alter table public.pets drop constraint if exists pets_nickname_check;
alter table public.pets add constraint pets_nickname_check
  check (nickname is null or char_length(nickname) between 1 and 24);

create or replace function public.set_pet_name(p_species text, p_name text) returns text
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; clean text;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  clean := nullif(btrim(coalesce(p_name, '')), '');
  if char_length(clean) > 24 then raise exception 'pet names must be 24 characters or fewer'; end if;
  update public.pets set nickname = clean where user_id = u and species_id = p_species;
  if not found then raise exception 'pick this egg first'; end if;
  return clean;
end
$$;

revoke all on function public.adjust_task_count(uuid, uuid, integer, date) from public, anon;
grant execute on function public.adjust_task_count(uuid, uuid, integer, date) to authenticated;
revoke all on function public.set_pet_name(text, text) from public, anon;
grant execute on function public.set_pet_name(text, text) to authenticated;
