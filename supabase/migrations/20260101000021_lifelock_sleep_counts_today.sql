-- Sleep and screen time count toward the day you log them. The morning check-in on day D
-- records last night's sleep and yesterday's screen time (stored on day D - 1's health log),
-- and those now count toward day D's 5 goals instead of day D - 1's.
-- Water, steps and tasks still count for their own day, and a day still waits for the next
-- morning's check-in (which confirms its final steps/water) before it's scored.
-- Days already scored are unchanged. Run after 20260101000020_lifelock_profile_accent.sql. Safe to rerun.

create or replace function lifelock_private.day_criteria(p_user uuid, p_day date, p_tasks boolean) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare h public.health_logs; n public.health_logs; w public.water_logs;
  g_water numeric; g_steps numeric; g_sleep numeric; g_screen numeric;
begin
  select daily_target into g_water from public.health_goals where user_id = p_user and metric = 'water';
  select daily_target into g_steps from public.health_goals where user_id = p_user and metric = 'steps';
  select daily_target into g_sleep from public.health_goals where user_id = p_user and metric = 'sleep';
  select daily_target into g_screen from public.health_goals where user_id = p_user and metric = 'screen';
  select * into h from public.health_logs where user_id = p_user and local_date = p_day;
  select * into n from public.health_logs where user_id = p_user and local_date = p_day - 1;
  select * into w from public.water_logs where user_id = p_user and local_date = p_day;
  g_water := coalesce(w.goal_cups, g_water);
  g_steps := coalesce(h.step_goal, g_steps);
  g_sleep := coalesce(n.sleep_goal, g_sleep);
  g_screen := coalesce(n.screen_goal, g_screen);
  return jsonb_build_object(
    'water', g_water is not null and coalesce(w.cups, 0) >= g_water,
    'steps', g_steps is not null and coalesce(h.steps, 0) >= g_steps,
    'sleep', g_sleep is not null and n.sleep_minutes is not null and n.sleep_minutes >= g_sleep,
    'screen', g_screen is not null and n.screen_minutes is not null and n.screen_minutes <= g_screen,
    'tasks', coalesce(p_tasks, false));
end
$$;

revoke all on function lifelock_private.day_criteria(uuid, date, boolean) from public, anon, authenticated;
