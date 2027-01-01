-- Optional time of day for one-time and daily tasks (local time in each member's zone).
-- It schedules the reminder and places the task on the calendar; a task still counts
-- for its whole day, so finishing after the time never breaks a streak.
-- Run after the core migration, then rerun supabase/push/schema.sql so reminders use it.

alter table public.tasks add column if not exists due_time time;
alter table public.tasks drop constraint if exists tasks_due_time_kind;
alter table public.tasks add constraint tasks_due_time_kind
  check (due_time is null or kind in ('once', 'daily'));

drop function if exists public.save_task(uuid,text,text,text,integer,date,text,uuid[]);
drop function if exists public.save_task(uuid,text,text,text,integer,date,text,uuid[],time);

create function public.save_task(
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
    if t.visibility = 'owner' and t.created_by <> u then
      raise exception 'only the owner can edit this task' using errcode = '42501';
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
    delete from public.task_assignments where task_id = t.id;
  end if;
  insert into public.task_assignments(task_id, user_id)
  select t.id, x from unnest(p_assignees) x on conflict do nothing;
  return t;
end
$$;

revoke all on function public.save_task(uuid,text,text,text,integer,date,text,uuid[],time) from public, anon;
grant execute on function public.save_task(uuid,text,text,text,integer,date,text,uuid[],time) to authenticated;
