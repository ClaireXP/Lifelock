-- Cheaper power-ups: a streak freeze costs 100 coins (was 500) and voiding a task for
-- the day costs 50 (was 100). Run after 20260101000008_lifelock_full_period_bonuses.sql.

create or replace function public.buy_freeze(p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; result jsonb;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  result := lifelock_private.prior_request(u, p_request_id, 'buy_freeze', '{}'::jsonb);
  if result is not null then return result; end if;
  perform lifelock_private.settle_user(u, 366);
  select * into strict p from public.profiles where id = u;
  d := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p.next_settle_date < d then raise exception 'settlement backlog; call settle_my_days first'; end if;
  if p.coins < 100 then raise exception 'insufficient coins'; end if;
  update public.profiles set coins = coins - 100, freezes = freezes + 1
    where id = u returning * into p;
  insert into public.ledger(user_id, local_date, kind, coin_delta)
    values (u, d, 'freeze_purchase', -100);
  result := jsonb_build_object('local_date', d, 'coins', p.coins, 'freezes', p.freezes);
  insert into lifelock_private.requests values (u, p_request_id, 'buy_freeze', '{}'::jsonb, result);
  return result;
end
$$;

create or replace function public.void_task(p_task_id uuid, p_request_id uuid, p_local_date date) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; d date; result jsonb; args jsonb;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  args := jsonb_build_object('task_id', p_task_id, 'local_date', p_local_date);
  result := lifelock_private.prior_request(u, p_request_id, 'void_task', args);
  if result is not null then return result; end if;
  perform lifelock_private.settle_user(u, 366);
  select * into strict p from public.profiles where id = u;
  d := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p.next_settle_date < d then raise exception 'settlement backlog; call settle_my_days first'; end if;
  if p_local_date is distinct from d then
    raise exception 'stale local date; refresh before voiding a task';
  end if;
  if not exists(select 1 from public.tasks t join public.task_assignments a on a.task_id = t.id
    where t.id = p_task_id and a.user_id = u and t.deleted_at is null
      and (t.kind <> 'once' or t.due_date = d)) then
    raise exception 'assigned active task not found for today';
  end if;
  if not exists(select 1 from public.task_voids where task_id = p_task_id and user_id = u and local_date = d) then
    if p.coins < 50 then raise exception 'insufficient coins'; end if;
    update public.profiles set coins = coins - 50 where id = u returning * into p;
    insert into public.task_voids(task_id, user_id, local_date) values (p_task_id, u, d);
    insert into public.ledger(user_id, local_date, kind, coin_delta, task_id)
      values (u, d, 'task_void', -50, p_task_id);
  end if;
  result := jsonb_build_object('task_id', p_task_id, 'local_date', d, 'coins', p.coins, 'voided', true);
  insert into lifelock_private.requests values (u, p_request_id, 'void_task', args, result);
  return result;
end
$$;
