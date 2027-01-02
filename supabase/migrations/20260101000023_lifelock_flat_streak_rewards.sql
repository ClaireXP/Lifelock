-- Streak rules v2:
--  * Tasks are required: a day keeps the streak only with 3+ of the 5 goals AND the tasks goal among them.
--  * Flat rewards: a streak day pays 5 XP and 5 coins for 3/5 goals, 10 for 4/5 and 15 for 5/5
--    (doubled the day after a level-up). This replaces min(10 + streak, 40) plus the 7-day bonus,
--    scaled by 1/3, 2/3 or all. Streak milestones (3, 5, 10, 30, ... days) are still paid in full.
-- Days already scored keep their rewards. Run after 20260101000022_lifelock_profile_picture.sql. Safe to rerun.
-- Scores pending days in order. Call with the profile row locked (settle_user does).
create or replace function lifelock_private.score_user(p_user uuid) returns integer
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare
  p public.profiles%rowtype; today date; r record; prev jsonb; crit jsonb; mini jsonb; k text;
  hits integer; amount bigint; mult integer; v_outcome text; old_level integer; ms record; milestone jsonb;
  n integer := 0;
begin
  select * into strict p from public.profiles where id = p_user for update;
  today := (lifelock_private.effective_at() at time zone p.timezone)::date;
  for r in select * from public.day_results where user_id = p_user and outcome = 'pending' order by local_date loop
    exit when r.local_date >= today - 1 and not lifelock_private.checked_in(p_user, r.local_date);
    crit := lifelock_private.day_criteria(p_user, r.local_date, (r.snapshot ->> 'tasks_met')::boolean);
    select snapshot -> 'mini' into prev from public.day_results
      where user_id = p_user and local_date = r.local_date - 1;
    mini := '{}'::jsonb; hits := 0;
    foreach k in array array['water', 'steps', 'sleep', 'screen', 'tasks'] loop
      if (crit ->> k)::boolean then
        hits := hits + 1;
        mini := mini || jsonb_build_object(k, coalesce((prev ->> k)::integer, 0) + 1);
      else
        mini := mini || jsonb_build_object(k, 0);
      end if;
    end loop;
    amount := 0; mult := 1; milestone := null;
    if hits < 3 or not coalesce((crit ->> 'tasks')::boolean, false) then
      if p.freezes > 0 then
        p.freezes := p.freezes - 1; v_outcome := 'frozen';
      else
        p.streak := 0; v_outcome := 'missed';
      end if;
    else
      p.streak := p.streak + 1; v_outcome := 'rewarded';
      amount := case hits when 5 then 15 when 4 then 10 else 5 end;

      if exists (select 1 from public.day_results y
                 where y.user_id = p_user and y.local_date = r.local_date - 1
                   and (y.snapshot ->> 'leveled_up')::boolean) then
        mult := 2;
      end if;
      amount := amount * mult;
      select * into ms from lifelock_private.streak_milestone(p.streak);
      if ms.xp is not null then
        milestone := jsonb_build_object('streak', p.streak, 'xp', ms.xp, 'coins', ms.coins);
      end if;
    end if;
    old_level := lifelock_private.level_for(p.xp);
    p.xp := p.xp + amount + coalesce((milestone ->> 'xp')::bigint, 0);
    p.coins := p.coins + amount + coalesce((milestone ->> 'coins')::bigint, 0);
    update public.day_results set outcome = v_outcome, streak = p.streak,
      xp_awarded = amount, coins_awarded = amount, multiplier = mult, settled_at = statement_timestamp(),
      snapshot = snapshot || jsonb_build_object('criteria', crit, 'hits', hits, 'mini', mini,
        'leveled_up', lifelock_private.level_for(p.xp) > old_level)
        || case when milestone is null then '{}'::jsonb else jsonb_build_object('milestone', milestone) end
      where user_id = p_user and local_date = r.local_date;
    if amount > 0 then
      insert into public.ledger(user_id, local_date, kind, xp_delta, coin_delta)
      values (p_user, r.local_date, 'day_reward', amount, amount);
    end if;
    if milestone is not null then
      insert into public.ledger(user_id, local_date, kind, xp_delta, coin_delta)
      values (p_user, r.local_date, 'streak_milestone', (milestone ->> 'xp')::bigint, (milestone ->> 'coins')::bigint);
    end if;
    n := n + 1;
  end loop;
  update public.profiles set streak = p.streak, xp = p.xp, coins = p.coins, freezes = p.freezes where id = p_user;
  update public.day_results set streak = p.streak where user_id = p_user and outcome = 'pending' and streak <> p.streak;
  return n;
end
$$;

revoke all on function lifelock_private.score_user(uuid) from public, anon, authenticated;
