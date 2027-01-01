-- Settles closed days in the database, including while the app is closed.
-- Inspect cron.job and database warnings; paused projects do not run jobs.
create function lifelock_private.settle_due_members(p_limit integer default 366)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, public, lifelock_private
as $$
declare p record; settled integer := 0; failed jsonb := '[]'::jsonb;
begin
  if p_limit is null or p_limit < 1 then raise exception 'p_limit must be positive'; end if;
  perform lifelock_private.lock_app();
  for p in select id from public.profiles order by id loop
    begin
      settled := settled + lifelock_private.settle_user(p.id, p_limit);
    exception when others then
      raise warning 'lifelock settlement failed for profile %: %', p.id, sqlerrm;
      failed := failed || jsonb_build_array(jsonb_build_object('user_id', p.id, 'error', sqlerrm));
    end;
  end loop;
  return jsonb_build_object('settled', settled, 'failed', failed);
end
$$;
revoke all on function lifelock_private.settle_due_members(integer)
  from public, anon, authenticated, service_role;
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
    perform cron.schedule('lifelock-settle', '*/15 * * * *',
      'select lifelock_private.settle_due_members()');
  else
    raise warning 'pg_cron unavailable: lifelock settlement is NOT scheduled';
  end if;
end
$$;
