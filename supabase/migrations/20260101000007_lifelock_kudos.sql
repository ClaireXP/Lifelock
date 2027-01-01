-- Kudos: cheer on your partner's finished tasks from today or yesterday (their local dates).
-- Medium effort gives them +15 XP, big effort +30 XP, with an optional note.
-- One kudos per completion from each giver. Run after the core migration (any time after 000002 is fine too).

alter table public.ledger drop constraint if exists ledger_kind_check;
alter table public.ledger add constraint ledger_kind_check
  check (kind in ('day_reward', 'freeze_purchase', 'task_void', 'health_reward', 'reward_purchase', 'kudos',
    'streak_milestone'));

create table if not exists public.kudos (
  id bigint generated always as identity primary key,
  from_user uuid not null references public.profiles(id),
  to_user uuid not null references public.profiles(id),
  task_id uuid not null references public.tasks(id),
  local_date date not null,
  size text not null check (size in ('medium', 'big')),
  xp bigint not null check (xp > 0),
  note text not null default '' check (char_length(note) <= 280),
  created_at timestamptz not null default now(),
  check (from_user <> to_user),
  unique (from_user, to_user, task_id, local_date)
);
create index if not exists kudos_to_user on public.kudos(to_user, created_at);
alter table public.kudos enable row level security;
revoke all on public.kudos from public, anon, authenticated;
grant select on public.kudos to authenticated;
grant all on public.kudos to service_role;
drop policy if exists members_read on public.kudos;
create policy members_read on public.kudos for select to authenticated using (public.is_member());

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
  if p_size is null or p_size not in ('medium', 'big') then raise exception 'choose medium or big effort'; end if;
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
  if exists (select 1 from public.kudos k where k.from_user = u and k.to_user = p_to_user
      and k.task_id = p_task_id and k.local_date = p_local_date) then
    raise exception 'you already sent kudos for this';
  end if;
  amount := case p_size when 'big' then 30 else 15 end;
  insert into public.kudos(from_user, to_user, task_id, local_date, size, xp, note)
    values (u, p_to_user, p_task_id, p_local_date, p_size, amount, clean);
  update public.profiles set xp = xp + amount where id = p_to_user;
  insert into public.ledger(user_id, local_date, kind, xp_delta, task_id)
    values (p_to_user, today, 'kudos', amount, p_task_id);
  return jsonb_build_object('task_id', p_task_id, 'to_user', p_to_user, 'local_date', p_local_date, 'xp', amount);
end
$$;
revoke all on function public.give_kudos(uuid,uuid,date,text,text) from public, anon;
grant execute on function public.give_kudos(uuid,uuid,date,text,text) to authenticated;
