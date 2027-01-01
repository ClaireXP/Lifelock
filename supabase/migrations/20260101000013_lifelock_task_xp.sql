-- Task XP and helping each other:
-- * Every completed task pays +5 XP to whoever actually did it (taken back if it's unchecked).
-- * Either member can mark the other's task done ("I did it", "they did it", "we both did it").
--   The completion still counts for the person the task is assigned to (streak, day reward, pets).
-- * Either member can uncheck the other's completion from today, to keep each other honest.
-- * Kudos can't be given for a task you did yourself.
-- * Kudos sizes: meaningful +3 XP (new), medium +10 XP, big +25 XP. Kudos already sent keep their XP.
-- Run after 20260101000012_lifelock_display_names.sql. Safe to rerun.

alter table public.ledger drop constraint if exists ledger_kind_check;
alter table public.ledger add constraint ledger_kind_check
  check (kind in ('day_reward', 'freeze_purchase', 'task_void', 'health_reward', 'reward_purchase', 'kudos',
    'streak_milestone', 'task_done'));

-- done_by: who earned the +5 XP for this completion (empty = nobody, e.g. older or auto completions).
-- marked_by: who last checked or unchecked it (null = the assignee, or an automatic water/steps check).
alter table public.kudos drop constraint if exists kudos_size_check;
alter table public.kudos add constraint kudos_size_check check (size in ('meaningful', 'medium', 'big'));

alter table public.completions add column if not exists done_by uuid[] not null default '{}';
alter table public.completions add column if not exists marked_by uuid references public.profiles(id);

create or replace function lifelock_private.task_xp(p_user uuid, p_delta bigint, p_task uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
begin
  update public.profiles set xp = greatest(0, xp + p_delta) where id = p_user;
  insert into public.ledger(user_id, local_date, kind, xp_delta, task_id)
    values (p_user, lifelock_private.user_today(p_user), 'task_done', p_delta, p_task);
end
$$;

-- Checks or unchecks p_user_id's copy of a task for today (their local date).
-- p_doers: who did it when checking (default: the caller). Each earns +5 XP.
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
     and (select count(*) from public.completions c where c.task_id = t.id
       and c.user_id = v_target and c.completed
       and c.local_date between d - (extract(isodow from d)::integer - 1) and d) >= t.target then
    raise exception 'weekly target already reached';
  end if;

  if currently then
    foreach x in array cur.done_by loop
      perform lifelock_private.task_xp(x, -5, t.id);
    end loop;
    update public.completions set done_by = '{}'
      where task_id = cur.task_id and user_id = cur.user_id and local_date = cur.local_date;
  end if;
  insert into public.completions(task_id, user_id, local_date, completed, done_by, marked_by)
  values (t.id, v_target, d, p_completed, doers, case when u = v_target then null else u end)
  on conflict (task_id, user_id, local_date) do update
    set completed = excluded.completed, done_by = excluded.done_by, marked_by = excluded.marked_by,
      completed_at = case when completions.completed is distinct from excluded.completed
        then statement_timestamp() else completions.completed_at end;
  foreach x in array doers loop
    perform lifelock_private.task_xp(x, 5, t.id);
  end loop;
  return jsonb_build_object('task_id', t.id, 'user_id', v_target, 'local_date', d, 'completed', p_completed,
    'done_by', to_jsonb(doers), 'xp', 5 * cardinality(doers));
end
$$;

-- Checking your own task: you did it.
create or replace function public.set_completion(p_task_id uuid, p_completed boolean, p_local_date date) returns jsonb
language sql security definer set search_path = pg_catalog, public, lifelock_private
as $$
  select public.mark_task(p_task_id, null, p_completed, p_local_date, null)
$$;

create or replace function public.give_kudos(
  p_task_id uuid, p_to_user uuid, p_local_date date, p_size text, p_note text default ''
) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; r public.profiles; today date; amount bigint; clean text;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  if p_to_user is null or p_to_user = u then raise exception 'kudos go to your partner'; end if;
  if p_size is null or p_size not in ('meaningful', 'medium', 'big') then
    raise exception 'choose meaningful, medium or big';
  end if;
  clean := btrim(coalesce(p_note, ''));
  if char_length(clean) > 280 then raise exception 'note must be 280 characters or fewer'; end if;
  select * into r from public.profiles where id = p_to_user;
  if not found or not public.is_active_member(p_to_user) then raise exception 'partner not found'; end if;
  today := (lifelock_private.effective_at() at time zone r.timezone)::date;
  if p_local_date is null or p_local_date not between today - 1 and today then
    raise exception 'kudos can only be given for today or yesterday';
  end if;
  if not exists (select 1 from public.completions c join public.tasks t on t.id = c.task_id
      where c.task_id = p_task_id and c.user_id = p_to_user and c.local_date = p_local_date
        and c.completed and t.deleted_at is null) then
    raise exception 'that task was not completed that day';
  end if;
  if exists (select 1 from public.completions c where c.task_id = p_task_id and c.user_id = p_to_user
      and c.local_date = p_local_date and u = any(c.done_by)) then
    raise exception 'you can''t give kudos for a task you did';
  end if;
  if exists (select 1 from public.kudos k where k.from_user = u and k.to_user = p_to_user
      and k.task_id = p_task_id and k.local_date = p_local_date) then
    raise exception 'you already sent kudos for this';
  end if;
  amount := case p_size when 'big' then 25 when 'medium' then 10 else 3 end;
  insert into public.kudos(from_user, to_user, task_id, local_date, size, xp, note)
    values (u, p_to_user, p_task_id, p_local_date, p_size, amount, clean);
  update public.profiles set xp = xp + amount where id = p_to_user;
  insert into public.ledger(user_id, local_date, kind, xp_delta, task_id)
    values (p_to_user, today, 'kudos', amount, p_task_id);
  return jsonb_build_object('task_id', p_task_id, 'to_user', p_to_user, 'local_date', p_local_date, 'xp', amount);
end
$$;

revoke all on function lifelock_private.task_xp(uuid, bigint, uuid) from public, anon, authenticated;
revoke all on function public.mark_task(uuid, uuid, boolean, date, uuid[]) from public, anon;
grant execute on function public.mark_task(uuid, uuid, boolean, date, uuid[]) to authenticated;
revoke all on function public.set_completion(uuid, boolean, date) from public, anon;
grant execute on function public.set_completion(uuid, boolean, date) to authenticated;
