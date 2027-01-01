-- Streak milestones: small one-time extras on the day a streak reaches 3, 5, 10, 30, 50,
-- 100, 200 and 365 days (then every 100 days). They stack with the usual day reward and
-- the 7-day streak bonus and are paid again if a broken streak climbs back to them.
-- The ledger kind is 'streak_milestone'; day_results.snapshot.milestone records it.
-- Run after 20260101000009_lifelock_shop_prices.sql.

alter table public.ledger drop constraint if exists ledger_kind_check;
alter table public.ledger add constraint ledger_kind_check
  check (kind in ('day_reward', 'freeze_purchase', 'task_void', 'health_reward', 'reward_purchase', 'kudos',
    'streak_milestone'));

create or replace function lifelock_private.streak_milestone(p_streak integer, out xp bigint, out coins bigint)
language sql immutable set search_path = pg_catalog
as $$
  select m.xp, m.coins from (values (3, 15, 10), (5, 20, 15), (10, 30, 20), (30, 75, 50), (50, 100, 75),
    (100, 200, 150), (200, 300, 200), (365, 500, 365)) m(streak, xp, coins)
  where m.streak = p_streak
  union all
  select 300, 200 where p_streak > 365 and p_streak % 100 = 0
$$;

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
        select count(*) into week_count from public.completions c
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

revoke all on function lifelock_private.streak_milestone(integer) from public, anon, authenticated;
