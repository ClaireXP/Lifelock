-- Custom rewards shop: members create shared rewards, spend their own coins on them,
-- and either member marks a purchase as fulfilled once it has happened.
alter table public.ledger drop constraint if exists ledger_kind_check;
alter table public.ledger add constraint ledger_kind_check
  check (kind in ('day_reward', 'freeze_purchase', 'task_void', 'health_reward', 'reward_purchase', 'kudos',
    'streak_milestone'));

create table public.rewards (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 80),
  emoji text not null default '🎁' check (char_length(emoji) between 1 and 16),
  price integer not null check (price between 10 and 100000),
  created_by uuid not null references public.profiles(id),
  created_at timestamptz not null default now(),
  archived_at timestamptz
);
create table public.reward_purchases (
  id uuid primary key default gen_random_uuid(),
  reward_id uuid not null references public.rewards(id),
  buyer uuid not null references public.profiles(id),
  title text not null,
  emoji text not null,
  price integer not null,
  local_date date not null,
  purchased_at timestamptz not null default now(),
  fulfilled_at timestamptz,
  fulfilled_by uuid references public.profiles(id)
);
create index on public.reward_purchases(buyer, purchased_at);
alter table public.rewards enable row level security;
alter table public.reward_purchases enable row level security;
create policy members_read on public.rewards for select to authenticated using (public.is_member());
create policy members_read on public.reward_purchases for select to authenticated using (public.is_member());
revoke all on public.rewards, public.reward_purchases from public, anon, authenticated;
grant select on public.rewards, public.reward_purchases to authenticated;

create function public.save_reward(p_reward_id uuid, p_title text, p_emoji text, p_price integer)
returns public.rewards
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; r public.rewards;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  if p_reward_id is null then
    insert into public.rewards(title, emoji, price, created_by)
      values (btrim(p_title), coalesce(nullif(btrim(p_emoji), ''), '🎁'), p_price, u) returning * into r;
  else
    update public.rewards set title = btrim(p_title), emoji = coalesce(nullif(btrim(p_emoji), ''), '🎁'),
      price = p_price where id = p_reward_id and archived_at is null returning * into r;
    if not found then raise exception 'reward not found'; end if;
  end if;
  return r;
end
$$;

create function public.archive_reward(p_reward_id uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
begin
  perform lifelock_private.lock_app();
  perform lifelock_private.require_profile();
  update public.rewards set archived_at = statement_timestamp()
    where id = p_reward_id and archived_at is null;
  if not found then raise exception 'reward not found'; end if;
end
$$;

create function public.buy_reward(p_reward_id uuid, p_request_id uuid) returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid; p public.profiles; r public.rewards; d date; result jsonb; args jsonb; purchase uuid;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  args := jsonb_build_object('reward_id', p_reward_id);
  result := lifelock_private.prior_request(u, p_request_id, 'buy_reward', args);
  if result is not null then return result; end if;
  perform lifelock_private.settle_user(u, 366);
  select * into strict p from public.profiles where id = u;
  d := (lifelock_private.effective_at() at time zone p.timezone)::date;
  if p.next_settle_date < d then raise exception 'settlement backlog; call settle_my_days first'; end if;
  select * into r from public.rewards where id = p_reward_id and archived_at is null;
  if not found then raise exception 'reward not found'; end if;
  if p.coins < r.price then raise exception 'insufficient coins'; end if;
  update public.profiles set coins = coins - r.price where id = u returning * into p;
  insert into public.reward_purchases(reward_id, buyer, title, emoji, price, local_date)
    values (r.id, u, r.title, r.emoji, r.price, d) returning id into purchase;
  insert into public.ledger(user_id, local_date, kind, coin_delta)
    values (u, d, 'reward_purchase', -r.price);
  result := jsonb_build_object('purchase_id', purchase, 'local_date', d, 'coins', p.coins);
  insert into lifelock_private.requests values (u, p_request_id, 'buy_reward', args, result);
  return result;
end
$$;

create function public.fulfill_reward(p_purchase_id uuid) returns void
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare u uuid;
begin
  perform lifelock_private.lock_app();
  u := lifelock_private.require_profile();
  update public.reward_purchases set fulfilled_at = statement_timestamp(), fulfilled_by = u
    where id = p_purchase_id and fulfilled_at is null;
  if not found then raise exception 'purchase not found or already fulfilled'; end if;
end
$$;

revoke all on function public.save_reward(uuid,text,text,integer) from public, anon;
revoke all on function public.archive_reward(uuid) from public, anon;
revoke all on function public.buy_reward(uuid,uuid) from public, anon;
revoke all on function public.fulfill_reward(uuid) from public, anon;
grant execute on function public.save_reward(uuid,text,text,integer), public.archive_reward(uuid),
  public.buy_reward(uuid,uuid), public.fulfill_reward(uuid) to authenticated;
