-- Weekly/monthly goal bonuses only count for periods the goal covered from the first day.
-- Before this, a goal set on the last day of a month made that one day "the whole month",
-- so a single good night of sleep paid the full +200 XP / 100 coin monthly bonus.
-- Running this also takes back any bonus that was earned that way.

create or replace function lifelock_private.sync_goal_bonus(p_user uuid, p_metric text, p_period text, p_day date, p_today date)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare s date; e date; st record; earned boolean; b public.goal_bonuses; bonus_xp bigint; bonus_coins bigint;
        dx bigint := 0; dc bigint := 0; change text; have bigint;
begin
  if p_period = 'week' then
    s := date_trunc('week', p_day)::date; e := s + 7; bonus_xp := 50; bonus_coins := 25;
  else
    s := date_trunc('month', p_day)::date; e := (s + interval '1 month')::date; bonus_xp := 200; bonus_coins := 100;
  end if;
  select * into st from lifelock_private.goal_period(p_user, p_metric, s, e);
  earned := coalesce(st.days, 0) = e - s and case when p_metric = 'screen'
    then st.logged = st.days and st.total <= st.target else st.total >= st.target end;
  select * into b from public.goal_bonuses
    where user_id = p_user and metric = p_metric and period = p_period and period_start = s for update;
  if earned and not coalesce(b.active, false) then
    dx := bonus_xp; dc := bonus_coins - coalesce(b.coins_held, 0); change := 'earned';
    insert into public.goal_bonuses(user_id, metric, period, period_start, active, xp, coins_held)
      values (p_user, p_metric, p_period, s, true, bonus_xp, bonus_coins)
      on conflict (user_id, metric, period, period_start) do update
        set active = true, xp = excluded.xp, coins_held = excluded.coins_held, updated_at = statement_timestamp();
  elsif not earned and coalesce(b.active, false) then
    select coins into strict have from public.profiles where id = p_user;
    dx := -b.xp; dc := -least(have, b.coins_held); change := 'revoked';
    update public.goal_bonuses set active = false, coins_held = coins_held + dc, updated_at = statement_timestamp()
      where user_id = p_user and metric = p_metric and period = p_period and period_start = s;
  end if;
  if dx <> 0 or dc <> 0 then
    update public.profiles set xp = greatest(0, xp + dx), coins = coins + dc where id = p_user;
    insert into public.ledger(user_id, local_date, kind, xp_delta, coin_delta)
      values (p_user, p_today, 'health_reward', dx, dc);
  end if;
  return jsonb_build_object('metric', p_metric, 'period', p_period, 'period_start', s, 'change', change,
    'xp', dx, 'coins', dc);
end
$$;
revoke all on function lifelock_private.sync_goal_bonus(uuid, text, text, date, date) from public, anon, authenticated;

-- Re-check every bonus currently held under the new rule.
do $$
declare b record;
begin
  perform lifelock_private.lock_app();
  for b in select g.user_id, g.metric, g.period, g.period_start, p.timezone
           from public.goal_bonuses g join public.profiles p on p.id = g.user_id
           where g.active order by g.user_id, g.period_start loop
    perform lifelock_private.sync_goal_bonus(b.user_id, b.metric, b.period, b.period_start,
      (now() at time zone b.timezone)::date);
  end loop;
end $$;
