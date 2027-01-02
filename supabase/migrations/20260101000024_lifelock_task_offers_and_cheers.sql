-- 1. Accepting tasks: assigning a task to someone else sends them an offer to accept or decline.
--    An offered task isn't theirs (no streak, stats or reminders) until they accept. Declining tells
--    the sender; a task nobody is doing anymore is removed. Tasks assigned before this migration,
--    and tasks you assign to yourself, count as accepted.
-- 2. Kudos sizes are 0/3/10/25 XP: a new 0-XP "cheer", then meaningful 3, medium 10, big 25.
-- Run after 20260101000023_lifelock_flat_streak_rewards.sql. Safe to rerun.

create table if not exists public.task_offers (
  task_id uuid not null references public.tasks(id),
  user_id uuid not null references public.profiles(id),
  offered_by uuid not null references public.profiles(id),
  status text not null default 'pending' check (status in ('pending', 'declined')),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  primary key (task_id, user_id)
);
create index if not exists task_offers_user on public.task_offers(user_id);
alter table public.task_offers enable row level security;
revoke all on public.task_offers from public, anon, authenticated;
grant select on public.task_offers to authenticated;
grant all on public.task_offers to service_role;
drop policy if exists members_read on public.task_offers;
create policy members_read on public.task_offers for select to authenticated using (public.is_member());

create or replace function public.save_task(
  p_task_id uuid, p_title text, p_details text, p_kind text, p_target integer,
  p_due_date date, p_visibility text, p_assignees uuid[], p_due_time time default null
) returns public.tasks
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; t public.tasks; assignee uuid;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  if p_title is null or char_length(btrim(p_title)) not between 1 and 200
     or p_details is null or char_length(p_details) > 4000
     or p_visibility not in ('shared', 'owner') or p_visibility is null
     or p_kind is null or p_target is null
     or p_assignees is null or cardinality(p_assignees) = 0
     or array_position(p_assignees, null) is not null then
    raise exception 'invalid task fields';
  end if;
  if p_due_time is not null and p_kind not in ('once', 'daily') then
    raise exception 'only one-time and daily tasks can have a time';
  end if;
  foreach assignee in array p_assignees loop
    if not exists (select 1 from public.profiles where id = assignee)
       or not public.is_active_member(assignee) then
      raise exception 'each assignee must be an active initialized member';
    end if;
  end loop;
  if p_task_id is not null then
    select * into t from public.tasks where id = p_task_id and deleted_at is null;
    if not found then raise exception 'task not found'; end if;
    perform lifelock_private.check_task_edit(t, u);
    if t.kind = 'once' and p_kind = 'once' and p_due_date > t.due_date then
      raise exception 'moving a task to a later date needs the admin password';
    end if;
    if t.kind = 'once' and p_kind in ('weekly', 'x_per_week') then
      raise exception 'a one-time task can''t become weekly; add a new task instead';
    end if;
  end if;
  perform lifelock_private.settle_all();
  if p_task_id is null then
    insert into public.tasks(created_by, title, details, kind, target, due_date, due_time, visibility)
    values(u, btrim(p_title), p_details, p_kind, p_target, p_due_date, p_due_time, p_visibility)
    returning * into t;
  else
    update public.tasks set title = btrim(p_title), details = p_details, kind = p_kind,
      target = p_target, due_date = p_due_date, due_time = p_due_time, visibility = p_visibility,
      updated_at = statement_timestamp()
    where id = p_task_id returning * into t;
    delete from public.task_assignments a where a.task_id = t.id and a.user_id <> all(p_assignees);
    delete from public.task_offers o where o.task_id = t.id and o.user_id <> all(p_assignees);
  end if;
  -- You're added directly; people who already accepted stay; anyone else gets an offer
  -- (re-offered if they had declined it before).
  if u = any(p_assignees) then
    insert into public.task_assignments(task_id, user_id) values (t.id, u) on conflict do nothing;
    delete from public.task_offers where task_id = t.id and user_id = u;
  end if;
  insert into public.task_offers(task_id, user_id, offered_by)
  select t.id, x, u from unnest(p_assignees) x
  where x <> u and not exists (select 1 from public.task_assignments a where a.task_id = t.id and a.user_id = x)
  on conflict (task_id, user_id) do update
    set status = 'pending', offered_by = excluded.offered_by, created_at = statement_timestamp(), responded_at = null
    where task_offers.status = 'declined';
  return t;
end
$$;

-- Accept or decline a task someone assigned to you.
create or replace function public.respond_task_offer(p_task_id uuid, p_accept boolean) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; o public.task_offers; removed boolean := false;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  if p_accept is null then raise exception 'choose accept or decline'; end if;
  select * into o from public.task_offers where task_id = p_task_id and user_id = u and status = 'pending';
  if not found then raise exception 'no pending task to answer'; end if;
  if not exists (select 1 from public.tasks where id = p_task_id and deleted_at is null) then
    delete from public.task_offers where task_id = p_task_id and user_id = u;
    raise exception 'that task was deleted';
  end if;
  perform lifelock_private.settle_all();
  if p_accept then
    insert into public.task_assignments(task_id, user_id) values (p_task_id, u) on conflict do nothing;
    delete from public.task_offers where task_id = p_task_id and user_id = u;
  else
    update public.task_offers set status = 'declined', responded_at = statement_timestamp()
      where task_id = p_task_id and user_id = u;
    if not exists (select 1 from public.task_assignments where task_id = p_task_id)
       and not exists (select 1 from public.task_offers where task_id = p_task_id and status = 'pending') then
      update public.tasks set deleted_at = statement_timestamp(), updated_at = statement_timestamp() where id = p_task_id;
      removed := true;
    end if;
  end if;
  return jsonb_build_object('task_id', p_task_id, 'accepted', p_accept, 'task_removed', removed);
end
$$;

-- The sender clears a "declined" notice.
create or replace function public.dismiss_task_offer(p_task_id uuid, p_user uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  delete from public.task_offers where task_id = p_task_id and user_id = p_user and offered_by = u and status = 'declined';
end
$$;

alter table public.kudos drop constraint if exists kudos_size_check;
alter table public.kudos add constraint kudos_size_check check (size in ('cheer', 'meaningful', 'medium', 'big'));
alter table public.kudos drop constraint if exists kudos_xp_check;
alter table public.kudos add constraint kudos_xp_check check (xp >= 0);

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
  if p_size is null or p_size not in ('cheer', 'meaningful', 'medium', 'big') then
    raise exception 'choose cheer, meaningful, medium or big';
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
  amount := case p_size when 'big' then 25 when 'medium' then 10 when 'meaningful' then 3 else 0 end;
  insert into public.kudos(from_user, to_user, task_id, local_date, size, xp, note)
    values (u, p_to_user, p_task_id, p_local_date, p_size, amount, clean);
  if amount > 0 then
    update public.profiles set xp = xp + amount where id = p_to_user;
    insert into public.ledger(user_id, local_date, kind, xp_delta, task_id)
      values (p_to_user, today, 'kudos', amount, p_task_id);
  end if;
  return jsonb_build_object('task_id', p_task_id, 'to_user', p_to_user, 'local_date', p_local_date, 'xp', amount);
end
$$;

revoke all on function public.save_task(uuid,text,text,text,integer,date,text,uuid[],time) from public, anon;
grant execute on function public.save_task(uuid,text,text,text,integer,date,text,uuid[],time) to authenticated;
revoke all on function public.respond_task_offer(uuid, boolean) from public, anon;
grant execute on function public.respond_task_offer(uuid, boolean) to authenticated;
revoke all on function public.dismiss_task_offer(uuid, uuid) from public, anon;
grant execute on function public.dismiss_task_offer(uuid, uuid) to authenticated;
revoke all on function public.give_kudos(uuid,uuid,date,text,text) from public, anon;
grant execute on function public.give_kudos(uuid,uuid,date,text,text) to authenticated;
