// From Lifelock/tests/backend: npm ci && npm test
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { PGlite } = require('@electric-sql/pglite')
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto')

const migration = path.resolve(__dirname, '../../supabase/migrations/20260101000000_lifelock_core.sql')
const A = '00000000-0000-0000-0000-000000000001'
const B = '00000000-0000-0000-0000-000000000002'
const C = '00000000-0000-0000-0000-000000000003'
const R1 = '10000000-0000-0000-0000-000000000001'
const R2 = '10000000-0000-0000-0000-000000000002'
const R3 = '10000000-0000-0000-0000-000000000003'

async function main () {
  const db = new PGlite({ extensions: { pgcrypto } })
  const exec = sql => db.exec(sql)
  const rows = async sql => (await db.query(sql)).rows
  const one = async sql => (await rows(sql))[0]
  const asUser = async id => {
    await exec(`reset role; set role authenticated; select set_config('request.jwt.claim.sub','${id}',false)`)
  }
  const owner = () => exec('reset role')
  const fails = async (sql, pattern) => {
    await assert.rejects(() => exec(sql), pattern)
  }

  await exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, banned_until timestamptz);
    create table auth.identities(user_id uuid, provider text, identity_data jsonb);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    grant usage on schema auth to authenticated, service_role;
    grant execute on function auth.uid() to authenticated, service_role;
  `)
  await exec(fs.readFileSync(migration, 'utf8'))
  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000001_lifelock_settlement_cron'), 'utf8'))
  await exec(`
    insert into auth.users values
      ('${A}','a@example.test',now(),null),
      ('${B}','b@example.test',now(),null),
      ('${C}','c@example.test',now(),null);
    insert into auth.identities
      select id, 'google', jsonb_build_object('email', email, 'email_verified', true) from auth.users;
    insert into lifelock_private.allowlist values ('a@example.test',true),('b@example.test',true);
    insert into lifelock_private.admin_secret values (true, extensions.crypt('test password', extensions.gen_salt('bf',12)));
  `)
  await asUser(C)
  assert.equal((await one('select public.is_member() as member')).member, false)
  await fails("select public.bootstrap_profile('UTC')", /not an approved/)
  assert.equal((await one('select count(*)::int as n from public.profiles')).n, 0)
  await asUser(A)
  assert.equal((await one('select public.is_member() as member')).member, true)
  await fails(`select public.is_active_member('${A}')`, /permission denied/)
  await fails("select public.bootstrap_profile('not/a-zone')", /invalid IANA/)
  await exec("select public.bootstrap_profile('UTC')")
  assert.equal((await one('select public.my_state() as state')).state.timezone, 'UTC')
  assert.equal((await one('select public.level_for_xp(250) as level')).level, 3)
  assert.equal((await one('select public.level_for_xp(249) as level')).level, 2)
  assert.ok((await one('select public.level_for_xp(9223372036854775807) as level')).level > 1)
  await asUser(B)
  await exec("select public.bootstrap_profile('UTC')")
  await fails('update public.profiles set coins=1000', /permission denied/)
  await asUser(A)
  const task = await one(`select (public.save_task(null,'Daily','', 'daily',1,null,'owner',array['${A}'::uuid,'${B}'::uuid])).id as id`)
  const id = task.id
  await fails(`select public.set_completion('${id}',true,(now() at time zone 'UTC')::date-1)`, /stale local date/)
  await exec(`select public.set_completion('${id}',true,(now() at time zone 'UTC')::date)`)
  await asUser(B)
  await fails(`select public.save_task('${id}','Changed','','daily',1,null,'shared',array['${B}'::uuid])`, /only the owner/)
  await exec(`select public.set_completion('${id}',true,(now() at time zone 'UTC')::date)`)
  await owner()
  await exec(`update public.profiles set next_settle_date = (now() at time zone 'UTC')::date - 1 where id = '${A}';
    insert into public.completions(task_id,user_id,local_date,completed)
    values ('${id}','${A}',(now() at time zone 'UTC')::date - 1,true)`)
  await asUser(A)
  assert.equal((await one("select public.settle_my_days() as r")).r.settled, 1)
  let profile = await one(`select * from public.profiles where id='${A}'`)
  assert.equal(Number(profile.xp), 11)
  assert.equal(profile.streak, 1)
  assert.equal((await one("select public.settle_my_days() as r")).r.settled, 0)
  await owner()
  await exec(`update public.profiles set coins=1000 where id='${A}'`)
  await asUser(A)
  assert.equal(Number((await one(`select public.buy_freeze('${R1}') as r`)).r.coins), 500)
  assert.equal(Number((await one(`select public.buy_freeze('${R1}') as r`)).r.coins), 500)
  await fails(`select public.void_task('${id}','${R1}',(now() at time zone 'UTC')::date)`, /different operation/)
  await fails(`select public.void_task('${id}','${R2}',(now() at time zone 'UTC')::date-1)`, /stale local date/)
  assert.equal(Number((await one(`select public.void_task('${id}','${R2}',(now() at time zone 'UTC')::date) as r`)).r.coins), 400)
  assert.equal(Number((await one(`select public.void_task('${id}','${R3}',(now() at time zone 'UTC')::date) as r`)).r.coins), 400)
  assert.equal((await one(`select count(*)::int as n from public.ledger where user_id='${A}' and kind='task_void'`)).n, 1)
  await owner()
  await exec(`update public.profiles set next_settle_date=(now() at time zone 'UTC')::date+1 where id='${A}'`)
  await asUser(A)
  await fails('select public.settle_my_days()', /local date already settled/)
  await owner()
  await exec(`update public.profiles set next_settle_date=(now() at time zone 'UTC')::date where id='${A}'`)
  await asUser(A)
  assert.equal((await one(`select public.delete_task('${id}','wrong') as r`)).r.reason, 'invalid_password')
  for (let i = 0; i < 4; i++) await one(`select public.delete_task('${id}','wrong') as r`)
  assert.equal((await one(`select public.delete_task('${id}','test password') as r`)).r.reason, 'rate_limited')
  await owner()
  await exec("update lifelock_private.password_limit set window_started=now()-interval '16 minutes'")
  await asUser(B)
  assert.equal((await one(`select public.delete_task('${id}','test password') as r`)).r.deleted, true)
  const day = await one(`select snapshot from public.day_results where user_id='${A}'`)
  assert.equal(day.snapshot.tasks[0].title, 'Daily')

  await owner()
  const screenXp = await one(`select lifelock_private.screen_time_xp(240) a, lifelock_private.screen_time_xp(239) b,
    lifelock_private.screen_time_xp(180) c, lifelock_private.screen_time_xp(120) d,
    lifelock_private.screen_time_xp(60) e, lifelock_private.screen_time_xp(0) f, lifelock_private.screen_time_xp(600) g`)
  assert.deepEqual(Object.values(screenXp).map(Number), [0, 10, 20, 40, 80, 160, 0])
  await asUser(A)
  const yesterday = "(now() at time zone 'UTC')::date - 1"
  const yMonth = `date_trunc('month', ${yesterday})::date`
  const log = (screen, sleep, steps, date = yesterday) =>
    one(`select public.submit_health_log(${date}, ${screen}, ${sleep}, ${steps}) as r`)
  await fails(`select public.set_step_goal((date_trunc('month', now() at time zone 'UTC') + interval '2 months')::date, 8000)`, /can be set/)
  await fails(`select public.set_step_goal(${yMonth} + 1, 8000)`, /can be set/)
  await fails(`select public.set_step_goal(${yMonth}, 500)`, /between 1,000/)
  await fails("select public.submit_health_log((now() at time zone 'UTC')::date, 60, null, null)", /only yesterday/)
  await fails(`select public.submit_health_log(${yesterday}, null, null, 9000)`, /step goal/)
  await fails(`select public.submit_health_log(${yesterday}, null, null, null)`, /at least one/)
  await exec(`select public.set_step_goal(${yMonth}, 8000)`)
  await fails(`select public.set_step_goal(${yMonth}, 1000)`, /already set/)
  const xpBefore = Number((await one(`select xp from public.profiles where id='${A}'`)).xp)
  let health = (await log(60, null, null)).r
  assert.equal(Number(health.xp_earned), 80)
  health = (await log(60, 480, 9000)).r
  assert.equal(Number(health.xp_earned), 35)
  assert.equal(Number(health.step_bonus_xp), 0)
  assert.deepEqual([health.screen_minutes, health.sleep_minutes, health.steps, health.step_goal], [60, 480, 9000, 8000])
  assert.equal(Number((await log(60, null, null)).r.xp_earned), 0)
  await fails(`select public.submit_health_log(${yesterday}, 30, null, null)`, /cannot be changed/)
  assert.equal(Number((await one(`select xp from public.profiles where id='${A}'`)).xp), xpBefore + 115)
  assert.equal((await one(`select sum(xp_delta)::int as n from public.ledger where user_id='${A}' and kind='health_reward'`)).n, 115)
  const correct = (screen, sleep, steps, password, date = yesterday) =>
    one(`select public.correct_health_log(${date}, ${screen}, ${sleep}, ${steps}, '${password}') as r`)
  assert.equal((await correct(200, null, null, 'wrong')).r.reason, 'invalid_password')
  assert.equal((await one(`select screen_minutes from public.health_logs where user_id='${A}'`)).screen_minutes, 60)
  await fails(`select public.correct_health_log(${yesterday} - 7, 200, null, null, 'test password')`, /last 7 days/)
  await fails(`select public.correct_health_log(${yesterday} - 1, 200, null, null, 'test password')`, /nothing was logged/)
  await fails(`select public.correct_health_log(${yesterday}, null, null, null, 'test password')`, /at least one/)
  // 3h20m screen time now earns 15 instead of 80, and 7,000 steps misses the 8,000 goal.
  health = (await correct(200, null, 7000, 'test password')).r
  assert.equal(health.updated, true)
  assert.equal(Number(health.xp_change), -75)
  assert.deepEqual([health.screen_minutes, health.sleep_minutes, health.steps], [200, 480, 7000])
  assert.deepEqual([health.screen_xp, health.sleep_xp, health.steps_xp].map(Number), [15, 25, 0])
  assert.equal(Number((await one(`select xp from public.profiles where id='${A}'`)).xp), xpBefore + 40)
  assert.equal((await one(`select sum(xp_delta)::int as n from public.ledger where user_id='${A}' and kind='health_reward'`)).n, 40)
  // Every other day this month logs 8,000 (one day 8,500), leaving yesterday's 7,000 just
  // short of 8,000 x days; correcting yesterday up to 8,000 crosses the target.
  await owner()
  await exec(`insert into public.health_logs(user_id, local_date, steps, step_goal)
    select '${A}', d::date, case when d::date = ${yMonth} + (${yesterday} = ${yMonth})::int then 8500 else 8000 end, 8000
    from generate_series(${yMonth}, ${yMonth} + interval '1 month' - interval '1 day', interval '1 day') d
    where d::date <> ${yesterday}`)
  await asUser(A)
  health = (await correct(null, null, 8000, 'test password')).r
  assert.equal(Number(health.xp_change), 110)
  assert.equal(Number((await one(`select bonus_xp from public.step_goals where user_id='${A}'`)).bonus_xp), 100)
  health = (await correct(null, null, 7499, 'test password')).r
  assert.equal(Number(health.xp_change), -110)
  assert.equal(Number((await one(`select bonus_xp from public.step_goals where user_id='${A}'`)).bonus_xp), 0)
  health = (await correct(null, null, 7500, 'test password')).r
  assert.equal(Number(health.xp_change), 100)
  assert.equal(Number((await one(`select xp from public.profiles where id='${A}'`)).xp), xpBefore + 140)
  await owner()
  assert.equal((await one('select failures from lifelock_private.password_limit')).failures, 0)
  await asUser(A)
  await fails(`insert into public.health_logs(user_id, local_date) values ('${A}', '2020-01-01')`, /permission denied/)
  await fails(`insert into public.step_goals(user_id, month, goal) values ('${A}', '2020-01-01', 1000)`, /permission denied/)
  await asUser(B)
  assert.equal((await one('select count(*)::int as n from public.health_logs')).n, 0)
  assert.equal((await one('select count(*)::int as n from public.step_goals')).n, 0)
  await exec(`select public.set_step_goal(${yMonth}, 20000)`)
  assert.equal(Number((await one(`select public.submit_health_log(${yesterday}, 300, 450, 19999) as r`)).r.xp_earned), 25)
  await owner()
  await exec("update lifelock_private.allowlist set enabled=false where email='a@example.test'")
  await asUser(A)
  assert.equal((await one('select public.is_member() as member')).member, false)
  await fails('select public.settle_my_days()', /not an approved/)
  await owner()
  await exec(`
    truncate public.ledger, public.day_results, public.task_voids, public.completions,
      public.task_assignments, public.tasks, lifelock_private.requests, public.profiles cascade;
    insert into public.profiles(id,timezone,streak,xp,coins,freezes,next_settle_date)
      values ('${A}','America/Los_Angeles',6,99,0,1,'2024-12-29');
    insert into public.tasks(id,created_by,title,kind,target,visibility)
      values ('20000000-0000-0000-0000-000000000001','${A}','Weekly','x_per_week',2,'shared');
    insert into public.task_assignments values ('20000000-0000-0000-0000-000000000001','${A}');
    insert into public.completions(task_id,user_id,local_date)
      values ('20000000-0000-0000-0000-000000000001','${A}','2024-12-28');
  `)
  await exec(`select lifelock_private.settle_user('${A}', 1)`)
  let result = await one(`select * from public.day_results where user_id='${A}' and local_date='2024-12-29'`)
  assert.equal(result.outcome, 'frozen')
  assert.equal(result.streak, 6)
  assert.equal(Number(result.xp_awarded), 0)
  await exec(`select lifelock_private.settle_user('${A}', 2)`)
  result = await one(`select * from public.day_results where user_id='${A}' and local_date='2024-12-30'`)
  assert.equal(Number(result.xp_awarded), 67)
  assert.equal(result.snapshot.leveled_up, true)
  result = await one(`select * from public.day_results where user_id='${A}' and local_date='2024-12-31'`)
  assert.equal(Number(result.xp_awarded), 36)
  assert.equal(result.multiplier, 2)
  assert.equal((await one('select public.level_for_xp(250) as level')).level, 3)
  await exec(`insert into public.task_voids(task_id,user_id,local_date)
    values ('20000000-0000-0000-0000-000000000001','${A}','2025-01-01');
    select lifelock_private.settle_user('${A}', 1)`)
  result = await one(`select * from public.day_results where user_id='${A}' and local_date='2025-01-01'`)
  assert.equal(result.outcome, 'preserved')
  assert.equal(result.streak, 8)
  await exec(`
    insert into public.tasks(id,created_by,title,kind,target,due_date,visibility)
      values ('20000000-0000-0000-0000-000000000002','${A}','One-time','once',1,'2025-01-02','shared');
    insert into public.task_assignments values ('20000000-0000-0000-0000-000000000002','${A}');
    insert into public.completions(task_id,user_id,local_date)
      values ('20000000-0000-0000-0000-000000000002','${A}','2024-12-31');
    select lifelock_private.settle_user('${A}', 1);
  `)
  result = await one(`select * from public.day_results where user_id='${A}' and local_date='2025-01-02'`)
  assert.equal(result.outcome, 'rewarded')
  assert.equal(result.snapshot.tasks.find(t => t.title === 'One-time').completed, true)
  await exec(`
    update public.tasks set due_date='2025-01-03' where title='One-time';
    insert into public.completions(task_id,user_id,local_date,completed)
      values ('20000000-0000-0000-0000-000000000002','${A}','2025-01-03',false);
    select lifelock_private.settle_user('${A}', 2);
  `)
  result = await one(`select * from public.day_results where user_id='${A}' and local_date='2025-01-03'`)
  assert.equal(result.outcome, 'missed')
  result = await one(`select * from public.day_results where user_id='${A}' and local_date='2025-01-04'`)
  assert.equal(result.outcome, 'rewarded')
  assert.equal(result.streak, 1)
  await exec(`insert into public.task_voids(task_id,user_id,local_date)
    values ('20000000-0000-0000-0000-000000000001','${A}','2025-01-05');
    select lifelock_private.settle_user('${A}', 1)`)
  result = await one(`select * from public.day_results where user_id='${A}' and local_date='2025-01-05'`)
  assert.equal(result.outcome, 'preserved')
  assert.equal(result.streak, 1)
  const dst = await one(`select
    ('2024-03-10 07:59:00+00'::timestamptz at time zone 'America/Los_Angeles')::date::text as before_midnight,
    ('2024-03-10 08:00:00+00'::timestamptz at time zone 'America/Los_Angeles')::date::text as after_midnight,
    extract(hour from ('2024-03-10 10:00:00+00'::timestamptz at time zone 'America/Los_Angeles'))::int as spring_hour`)
  assert.deepEqual(dst, { before_midnight: '2024-03-09', after_midnight: '2024-03-10', spring_hour: 3 })
  const late = '20000000-0000-0000-0000-000000000003'
  await owner()
  await exec(`
    update lifelock_private.allowlist set enabled=true;
    update public.profiles set timezone='UTC', streak=5, freezes=0,
      next_settle_date=(now() at time zone 'UTC')::date-2 where id='${A}';
    delete from public.task_assignments;
    insert into public.tasks(id,created_by,title,kind,target,due_date,visibility)
      values ('${late}','${A}','Overdue','once',1,(now() at time zone 'UTC')::date-2,'shared');
    insert into public.task_assignments values ('${late}','${A}');
  `)
  await asUser(A)
  const complete = done => exec(`select public.set_completion('${late}',${done},(now() at time zone 'UTC')::date)`)
  const history = () => rows(`select local_date = (now() at time zone 'UTC')::date as today, completed, completed_at
    from public.completions where task_id='${late}'`)
  const closed = () => rows(`select * from public.day_results where user_id='${A}'
    and local_date >= (now() at time zone 'UTC')::date-2 order by local_date`)
  const balances = () => one(`select streak, xp, coins from public.profiles where id='${A}'`)
  await complete(false)
  assert.equal((await history()).length, 0)
  const before = { days: await closed(), balances: await balances() }
  assert.equal(before.days[0].outcome, 'missed')
  await complete(true)
  const first = await history()
  assert.deepEqual(first.map(r => [r.today, r.completed]), [[true, true]])
  await complete(true)
  assert.deepEqual(await history(), first)
  assert.deepEqual({ days: await closed(), balances: await balances() }, before)
  await complete(false)
  assert.deepEqual((await history()).map(r => r.completed), [false])
  await complete(true)
  await owner()
  await exec(`update public.completions set local_date=local_date-1 where task_id='${late}'`)
  await asUser(A)
  await complete(true)
  assert.deepEqual((await history()).map(r => r.today), [false])

  await owner()
  const tz = (await one("select case when extract(isodow from now() at time zone 'Etc/GMT+12')=1 then 'Pacific/Kiritimati' else 'Etc/GMT+12' end as tz")).tz
  const today = `(now() at time zone '${tz}')::date`
  const monday = `date_trunc('week', now() at time zone '${tz}')::date`
  const W1 = '20000000-0000-0000-0000-000000000004'
  const W2 = '20000000-0000-0000-0000-000000000005'
  await exec(`update public.profiles set timezone='${tz}', next_settle_date=${today} where id='${A}';
    insert into public.tasks(id,created_by,title,kind,target,visibility) values
      ('${W1}','${A}','Once a week','weekly',1,'shared'),('${W2}','${A}','Twice','x_per_week',2,'shared');
    insert into public.task_assignments values ('${W1}','${A}'),('${W2}','${A}');
    insert into public.completions(task_id,user_id,local_date) values
      ('${W1}','${A}',${monday}),('${W2}','${A}',${monday}-1)`)
  await asUser(A)
  const set = (t, done) => exec(`select public.set_completion('${t}',${done},${today})`)
  await assert.rejects(() => set(W1, true), /weekly target already reached/)
  await set(W1, false)
  await set(W2, true)
  await set(W2, true)
  await owner()
  await exec(`update public.tasks set target=1 where id='${W2}'`)
  await asUser(A)
  await set(W2, true)
  await set(W2, false)
  await set(W2, true)
  await owner()
  await exec(`insert into public.completions(task_id,user_id,local_date) values ('${W2}','${A}',${monday})
    on conflict do nothing; update public.completions set completed=false where task_id='${W2}' and local_date=${today}`)
  await asUser(A)
  await assert.rejects(() => set(W2, true), /weekly target already reached/)
  await fails('select lifelock_private.settle_due_members()', /permission denied/)
  await owner()
  await exec(`select set_config('request.jwt.claim.sub','',false);
    update public.profiles set timezone='UTC', next_settle_date=(now() at time zone 'UTC')::date+5 where id='${A}';
    insert into public.profiles(id,timezone,next_settle_date)
      values ('${B}','UTC',(now() at time zone 'UTC')::date-3)`)
  const sweep = async () => (await one('select lifelock_private.settle_due_members(2) as r')).r
  const run = await sweep()
  assert.equal(run.settled, 2)
  assert.deepEqual(run.failed.map(f => f.user_id), [A])
  assert.equal((await sweep()).settled, 1)
  assert.equal((await sweep()).settled, 0)

  const H = '20000000-0000-0000-0000-000000000009'
  await exec(`
    delete from public.task_assignments where user_id='${A}';
    update public.profiles set timezone='UTC', streak=0, xp=90, next_settle_date='2025-02-01' where id='${A}';
    insert into public.ledger(user_id, local_date, kind, xp_delta) values ('${A}','2025-02-01','health_reward',30);
    update public.profiles set xp=120 where id='${A}';
    insert into public.tasks(id,created_by,title,kind,target,visibility) values ('${H}','${A}','Daily H','daily',1,'shared');
    insert into public.task_assignments values ('${H}','${A}');
    insert into public.completions(task_id,user_id,local_date) values ('${H}','${A}','2025-02-01'),('${H}','${A}','2025-02-02');
    select lifelock_private.settle_user('${A}', 2);`)
  result = await one(`select * from public.day_results where user_id='${A}' and local_date='2025-02-01'`)
  assert.equal(result.snapshot.leveled_up, true, 'health XP earned on a day counts toward that day level-up')
  result = await one(`select * from public.day_results where user_id='${A}' and local_date='2025-02-02'`)
  assert.equal(result.multiplier, 2)

  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000002_lifelock_rewards'), 'utf8'))
  await exec(`delete from public.task_assignments where user_id='${A}';
    update public.profiles set timezone='UTC', coins=350, next_settle_date=(now() at time zone 'UTC')::date where id='${A}'`)
  await asUser(A)
  await fails("select public.save_reward(null,'Pick dinner','🍕',5)", /check constraint/)
  const reward = (await one("select (public.save_reward(null,'  Pick dinner ','🍕',300)).*"))
  assert.equal(reward.title, 'Pick dinner')
  const R4 = '10000000-0000-0000-0000-000000000004'
  const bought = (await one(`select public.buy_reward('${reward.id}','${R4}') as r`)).r
  assert.equal(Number(bought.coins), 50)
  assert.deepEqual((await one(`select public.buy_reward('${reward.id}','${R4}') as r`)).r, bought, 'buy_reward is idempotent')
  await fails(`select public.buy_reward('${reward.id}','10000000-0000-0000-0000-000000000005')`, /insufficient coins/)
  assert.equal(Number((await one(`select coin_delta from public.ledger where kind='reward_purchase'`)).coin_delta), -300)
  await asUser(B)
  assert.equal((await one('select count(*)::int as n from public.reward_purchases where fulfilled_at is null')).n, 1)
  await exec(`select public.fulfill_reward('${bought.purchase_id}')`)
  await fails(`select public.fulfill_reward('${bought.purchase_id}')`, /already fulfilled/)
  await fails('update public.rewards set price = 10', /permission denied/)
  await exec(`select public.archive_reward('${reward.id}')`)
  await asUser(A)
  await fails(`select public.buy_reward('${reward.id}','10000000-0000-0000-0000-000000000006')`, /reward not found/)
  await asUser(C)
  assert.equal((await one('select count(*)::int as n from public.rewards')).n, 0)

  await owner()
  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000003_lifelock_water'), 'utf8'))
  assert.equal(Number((await one('select lifelock_private.water_goal(68, 167.6) as g')).g), 10.5)
  await asUser(A)
  const waterDay = "(now() at time zone 'UTC')::date"
  await fails(`select public.log_water(${waterDay}, 1, 'add')`, /weight and height/)
  await fails("select public.save_water_settings(10, 170, 'imperial', null)", /invalid water settings/)
  let water = (await one("select public.save_water_settings(68, 167.6, 'imperial', null) as r")).r
  assert.equal(Number(water.goal_cups), 10.5)
  const waterTask = water.task_id
  assert.equal((await one(`select kind, visibility from public.tasks where id='${waterTask}'`)).kind, 'daily')
  assert.equal((await one(`select count(*)::int as n from public.task_assignments where task_id='${waterTask}' and user_id='${A}'`)).n, 1)
  await fails(`select public.log_water(${waterDay}-1, 1, 'add')`, /stale local date/)
  let logged = (await one(`select public.log_water(${waterDay}, 4, 'add') as r`)).r
  assert.equal(Number(logged.cups), 4)
  assert.equal(logged.completed, false)
  logged = (await one(`select public.log_water(${waterDay}, 6.5, 'add') as r`)).r
  assert.equal(logged.completed, true, 'reaching the goal checks off the water task')
  assert.equal((await one(`select completed from public.completions where task_id='${waterTask}' and user_id='${A}' and local_date=${waterDay}`)).completed, true)
  logged = (await one(`select public.log_water(${waterDay}, -0.5, 'add') as r`)).r
  assert.equal(logged.completed, false, 'dropping below the goal unchecks it')
  water = (await one("select public.save_water_settings(68, 167.6, 'metric', 8) as r")).r
  assert.equal(water.task_id, waterTask, 'saving again keeps the same task')
  assert.equal((await one(`select completed from public.completions where task_id='${waterTask}' and user_id='${A}' and local_date=${waterDay}`)).completed, true, 'a lower custom goal re-checks the task')
  assert.equal(Number((await one(`select public.log_water(${waterDay}, 0, 'set') as r`)).r.cups), 0)
  assert.equal(Number((await one(`select public.log_water(${waterDay}, -5, 'add') as r`)).r.cups), 0, 'totals never go negative')
  assert.equal(Number((await one('select public.my_water_settings() as r')).r.weight_kg), 68)
  await asUser(B)
  await fails('select weight_kg from public.water_settings', /permission denied/)
  assert.equal(Number((await one(`select goal_cups from public.water_settings where user_id='${A}'`)).goal_cups), 8)
  assert.equal((await one('select public.my_water_settings() as r')).r, null)

  await owner()
  await exec(`insert into public.step_goals(user_id, month, goal) values ('${B}', '2024-01-01', 9000), ('${B}', '2024-02-01', 20000)`)
  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000004_lifelock_goals'), 'utf8'))
  assert.equal(Number((await one(`select daily_target from public.health_goals where user_id='${A}' and metric='water'`)).daily_target), 8, 'existing water goal carries over')
  assert.equal(Number((await one(`select daily_target from public.health_goals where user_id='${B}' and metric='steps'`)).daily_target), 20000, 'existing step goal carries over')
  await exec(`delete from public.health_logs where user_id='${A}'; delete from public.health_goals where user_id='${A}' and metric <> 'water'`)
  const profileOf = async id => one(`select xp::int, coins::int from public.profiles where id='${id}'`)
  await asUser(A)
  await fails("select public.set_health_goal('steps', 500)", /between 1,000/)
  await fails("select public.set_health_goal('water', 9)", /locked/)
  await exec("select public.set_health_goal('steps', 8000)")
  await fails("select public.set_health_goal('steps', 9000)", /locked/)
  await fails(`select public.submit_health_log(${yesterday}, 100, null, null)`, /screen time goal/)
  await exec("select public.set_health_goal('screen', 120); select public.set_health_goal('sleep', 420)")
  health = (await log(100, 480, 7000)).r
  assert.equal(Number(health.xp_earned), 20, 'screen under the limit and enough sleep earn 10 XP each; missed steps earn 0')
  assert.deepEqual([health.screen_goal, health.sleep_goal, health.step_goal], [120, 420, 8000])

  await owner()
  await exec(`update public.health_goals set started_on='2024-01-01' where user_id='${A}';
    update public.profiles set coins=0 where id='${A}';
    insert into public.health_logs(user_id, local_date, steps, step_goal, screen_minutes, screen_goal)
    select '${A}', d::date, 8000, 8000, 100, 120 from generate_series('2024-01-01'::date, '2024-01-06'::date, interval '1 day') d`)
  const sync = async (metric, day) => (await one(`select lifelock_private.sync_goal_periods('${A}', '${metric}', '${day}', ${waterDay}) as r`)).r
  assert.deepEqual(await sync('steps', '2024-01-06'), [], 'six of seven days is short of the weekly target')
  assert.deepEqual(await sync('screen', '2024-01-06'), [], 'screen time waits for the whole week')
  await exec(`insert into public.health_logs(user_id, local_date, steps, step_goal, screen_minutes, screen_goal)
    values ('${A}', '2024-01-07', 8000, 8000, 100, 120)`)
  let start = await profileOf(A)
  let changes = await sync('steps', '2024-01-07')
  assert.deepEqual(changes.map(c => [c.period, c.change, c.xp, c.coins]), [['week', 'earned', 50, 25]])
  changes = await sync('screen', '2024-01-07')
  assert.deepEqual(changes.map(c => [c.period, c.change]), [['week', 'earned']])
  assert.deepEqual(await profileOf(A), { xp: start.xp + 100, coins: start.coins + 50 })
  await exec(`update public.health_logs set screen_minutes=300 where user_id='${A}' and local_date='2024-01-07'`)
  assert.deepEqual((await sync('screen', '2024-01-07')).map(c => [c.change, c.xp, c.coins]), [['revoked', -50, -25]])
  await exec(`update public.profiles set coins=10 where id='${A}';
    update public.health_logs set steps=0 where user_id='${A}' and local_date='2024-01-07'`)
  assert.deepEqual((await sync('steps', '2024-01-07')).map(c => [c.change, c.coins]), [['revoked', -10]], 'coins never go negative')
  await exec(`update public.health_logs set steps=8000 where user_id='${A}' and local_date='2024-01-07'`)
  assert.deepEqual((await sync('steps', '2024-01-07')).map(c => [c.change, c.coins]), [['earned', 10]], 're-earning only returns what was taken back')
  await exec(`insert into public.health_logs(user_id, local_date, steps, step_goal)
    select '${A}', d::date, 8000, 8000 from generate_series('2024-01-08'::date, '2024-01-31'::date, interval '1 day') d`)
  assert.deepEqual((await sync('steps', '2024-01-31')).map(c => [c.period, c.xp, c.coins]), [['month', 200, 100]], 'a week running into February is not complete yet')

  await asUser(A)
  let watered = (await one(`select public.log_water(${waterDay}, 8, 'set') as r`)).r
  assert.deepEqual(watered.bonuses.filter(c => c.period === 'day').map(c => c.xp), [10], 'hitting the water goal earns 10 XP')
  watered = (await one(`select public.log_water(${waterDay}, -1, 'add') as r`)).r
  assert.deepEqual(watered.bonuses.filter(c => c.period === 'day').map(c => c.xp), [-10], 'undoing cups takes it back')
  assert.equal((await one(`select public.admin_set_health_goal('water', 6, 'wrong') as r`)).r.updated, false)
  const adminGoal = (await one(`select public.admin_set_health_goal('water', 6, 'test password') as r`)).r
  assert.equal(adminGoal.updated, true)
  assert.deepEqual(adminGoal.bonuses.filter(c => c.period === 'day').map(c => c.xp), [10], 'a lower goal re-scores today')
  assert.equal(Number((await one(`select goal_cups from public.water_settings where user_id='${A}'`)).goal_cups), 6)
  water = (await one("select public.save_water_settings(70, 170, 'metric', 12) as r")).r
  assert.equal(Number(water.goal_cups), 6, 'weight changes do not unlock the goal')
  assert.equal(Number((await one(`select public.admin_set_health_goal('steps', 9000, 'test password') -> 'goal' ->> 'daily_target' as g`)).g), 9000)
  await asUser(B)
  assert.ok((await one(`select count(*)::int as n from public.health_logs where user_id='${A}'`)).n > 0, 'partners see each other')
  assert.equal((await one(`select count(*)::int as n from public.health_goals where user_id='${A}'`)).n, 4)
  await fails(`update public.health_goals set daily_target=1 where user_id='${A}'`, /permission denied/)

  await owner()
  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000005_lifelock_pets'), 'utf8'))
  // Pet level requirements need migration 000019, which runs later in this file.
  const speciesBefore19 = fs.readFileSync(path.resolve(__dirname, '../../supabase/pets/species.sql'), 'utf8')
    .replace(/,\{"type":"(pet_level|species_level)"[^}]*\}/g, '')
  await exec(speciesBefore19)
  await exec(speciesBefore19)
  assert.ok((await one('select count(*)::int as n from public.pet_species')).n >= 50, 'species seed is re-runnable')
  const petDay = "(now() at time zone 'UTC')::date"
  const overview = async () => (await one('select public.pet_overview() as r')).r
  const petOf = async species => one(`select stage, questing, favorite, quest_started_on::text as started from public.pets where user_id='${B}' and species_id='${species}'`)
  await exec(`delete from public.water_logs where user_id='${B}'`)
  await asUser(B)
  let pets = await overview()
  assert.equal(pets.members.length, 2)
  const mine = pets.members.find(m => m.user_id === B)
  assert.equal(mine.unlocks.chick.met, true, 'common eggs start unlocked')
  assert.equal(mine.unlocks.dragon.met, false)
  assert.deepEqual(mine.unlocks.dragon.criteria.map(c => c.type), ['level', 'pets', 'species'])
  await fails("select public.choose_egg('dragon')", /still locked/)
  await exec("select public.choose_egg('chick')")
  await fails("select public.choose_egg('chick')", /already raising/)
  await fails("select public.set_favorite_pet('chick')", /hatch this pet first/)
  await owner()
  await exec(`insert into public.water_logs(user_id, local_date, cups, goal_cups) values ('${B}', ${petDay}, 25, 8)`)
  await asUser(B)
  pets = await overview()
  assert.deepEqual(pets.events.map(e => [e.species_id, e.from, e.to]), [['chick', 0, 1]], '20 cups hatches the chick')
  assert.deepEqual(pets.members.find(m => m.user_id === B).quest.tiers.map(t => t.met), [true, false, false])
  assert.equal((await petOf('chick')).favorite, true, 'the first hatched pet becomes the favorite')
  const switched = (await one("select public.choose_egg('cat') as r")).r
  assert.equal(switched.previous, 'chick')
  assert.deepEqual(await petOf('chick'), { stage: 1, questing: false, favorite: true, started: (await petOf('chick')).started })
  await exec("select public.choose_egg('chick')")
  const stretches = async () => (await one(`select coalesce(json_agg(json_build_array(species_id, ended_on is null) order by species_id), '[]') as r
    from public.pet_quests where user_id='${B}'`)).r
  assert.deepEqual(await stretches(), [['chick', true]], 'switching back the same day leaves one stretch and hands today over')
  await owner()
  await exec(`update public.water_logs set cups=60 where user_id='${B}';
    insert into public.water_logs(user_id, local_date, cups, goal_cups) values ('${B}', ${petDay} - 1, 60, 8)`)
  await asUser(B)
  assert.deepEqual((await overview()).events.map(e => [e.from, e.to]), [[1, 2]], 'only cups while raising it count')
  await owner()
  await exec(`update public.pet_quests set started_on = ${petDay} - 1 where user_id='${B}' and species_id='chick'`)
  await asUser(B)
  assert.deepEqual((await overview()).events.map(e => [e.from, e.to]), [[2, 3]])
  assert.deepEqual(await petOf('chick'), { stage: 3, questing: false, favorite: true, started: (await petOf('chick')).started })
  assert.equal((await overview()).members.find(m => m.user_id === B).quest, null, 'a legendary pet ends the quest')
  await fails("select public.choose_egg('chick')", /already legendary/)
  await exec("select public.choose_egg('frog')")
  assert.equal((await one(`select (ended_on = ${petDay} - 1) as ok from public.pet_quests where user_id='${B}' and species_id='chick'`)).ok, true,
    'the legendary pet hands today to the next egg')
  await owner()
  await exec(`insert into public.goal_bonuses(user_id, metric, period, period_start, xp)
      select '${B}', m, 'month', '2024-03-01', 0 from unnest(array['water','screen','sleep','steps']) m;
    insert into public.water_logs(user_id, local_date, cups, goal_cups)
      select '${B}', d::date, 8, 8 from generate_series('2024-03-01'::date, '2024-03-16'::date, interval '1 day') d;
    insert into public.health_logs(user_id, local_date, screen_minutes, screen_goal, sleep_minutes, sleep_goal, steps, step_goal)
      select '${B}', d::date, 60, 120, 480, 420, 9000, 8000 from generate_series('2024-03-01'::date, '2024-03-16'::date, interval '1 day') d`)
  const value = async (criterion, species = null, since = null) =>
    Number((await one(`select lifelock_private.pet_value('${B}', '${JSON.stringify(criterion)}', ${species ? `'${species}'` : 'null'},
      ${since ? `'${since}'` : 'null'}, '2024-03-31') as v`)).v)
  assert.equal(await value({ type: 'all_goal_days', n: 1 }), 16)
  assert.equal(await value({ type: 'all_goal_months', n: 1 }), 1)
  assert.equal(await value({ type: 'perfect_month', days: 15, n: 1 }), 1, 'a full month with 15+ perfect days')
  assert.equal(await value({ type: 'perfect_month', days: 20, n: 1 }), 0)
  assert.equal(await value({ type: 'goal_days', metric: 'screen', n: 1 }), 16)
  assert.equal(await value({ type: 'checkins', n: 1 }), 16)
  // A paused pet raised Mar 1-5, then resumed from Mar 10.
  await exec(`insert into public.pets(user_id, species_id) values ('${B}', 'dog');
    insert into public.pet_quests(user_id, species_id, started_on, ended_on)
      values ('${B}', 'dog', '2024-03-01', '2024-03-05'), ('${B}', 'dog', '2024-03-10', '2024-03-31');
    insert into public.health_goals(user_id, metric, daily_target, started_on)
      values ('${B}', 'water', 8, '2024-01-01'), ('${B}', 'screen', 120, '2024-01-01'),
             ('${B}', 'sleep', 420, '2024-01-01'), ('${B}', 'steps', 8000, '2024-01-01')
      on conflict (user_id, metric) do update set daily_target = excluded.daily_target, started_on = excluded.started_on`)
  assert.equal(await value({ type: 'goal_days', metric: 'screen', n: 1 }, 'dog'), 12, 'counted progress adds up over every stretch')
  assert.equal(await value({ type: 'cups', n: 1 }, 'dog'), 96)
  assert.equal(await value({ type: 'all_goal_weeks', n: 1 }, 'dog', '2024-03-01'), 2, 'the quest\'s own weeks')
  assert.equal(await value({ type: 'all_goal_weeks', n: 1 }, 'dog', '2024-03-05'), 1)
  assert.equal(await value({ type: 'all_goal_weeks', n: 1 }, 'dog', null), 0, 'timed progress only counts on the current quest')
  assert.equal(await value({ type: 'all_goal_months', n: 1 }, 'dog', '2024-03-01'), 0, 'an unfinished quest month does not count')
  await exec(`insert into public.water_logs(user_id, local_date, cups, goal_cups)
      select '${B}', d::date, 8, 8 from generate_series('2024-03-17'::date, '2024-03-31'::date, interval '1 day') d;
    insert into public.health_logs(user_id, local_date, screen_minutes, screen_goal, sleep_minutes, sleep_goal, steps, step_goal)
      select '${B}', d::date, 60, 120, 480, 420, 9000, 8000 from generate_series('2024-03-17'::date, '2024-03-31'::date, interval '1 day') d`)
  assert.equal(await value({ type: 'all_goal_months', n: 1 }, 'dog', '2024-03-01'), 1)
  assert.equal(await value({ type: 'perfect_month', days: 25, n: 1 }, 'dog', '2024-03-01'), 1)
  assert.equal(await value({ type: 'all_goal_months', n: 1 }, 'dog', '2024-03-05'), 0,
    'an egg picked mid-month can\'t reuse that calendar month')
  assert.equal(await value({ type: 'perfect_month', days: 15, n: 1 }, 'dog', '2024-03-05'), 0)
  await asUser(A)
  assert.ok((await one(`select count(*)::int as n from public.pets where user_id='${B}'`)).n >= 3, 'partners see each other\'s pets')
  await fails(`update public.pets set stage=3 where user_id='${A}'`, /permission denied/)
  await fails(`select lifelock_private.sync_pets('${A}')`, /permission denied/)
  await owner()
  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000006_lifelock_task_times'), 'utf8'))
  await asUser(A)
  const timedTask = await one(`select (public.save_task(null,'Dentist','','once',1,'2030-01-02','owner',array['${A}'::uuid],'09:30')).due_time as t`)
  assert.equal(timedTask.t, '09:30:00')
  const untimed = await one(`select (public.save_task(null,'Plain','','daily',1,null,'owner',array['${A}'::uuid])).due_time as t`)
  assert.equal(untimed.t, null, 'time is optional and the old call shape still works')
  await fails(`select public.save_task(null,'Weekly','','weekly',1,null,'owner',array['${A}'::uuid],'09:30')`, /one-time and daily/)
  await owner()
  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000007_lifelock_kudos'), 'utf8'))
  await asUser(B)
  const chore = (await one(`select (public.save_task(null,'Dishes','','daily',1,null,'shared',array['${B}'::uuid])).id as id`)).id
  const bToday = "(now() at time zone 'UTC')::date"
  await fails(`select public.give_kudos('${chore}','${B}',${bToday},'big','')`, /partner/)
  await asUser(A)
  await fails(`select public.give_kudos('${chore}','${B}',${bToday},'big','')`, /not completed/)
  await asUser(B)
  await exec(`select public.set_completion('${chore}',true,${bToday})`)
  const kudosBefore = Number((await one(`select xp from public.profiles where id='${B}'`)).xp)
  await asUser(A)
  await fails(`select public.give_kudos('${chore}','${B}',${bToday},'huge','')`, /medium or big/)
  await fails(`select public.give_kudos('${chore}','${B}',${bToday},'big',repeat('x',281))`, /280/)
  const sent = await one(`select public.give_kudos('${chore}','${B}',${bToday},'big','  You crushed it!  ') as r`)
  assert.equal(sent.r.xp, 30)
  await fails(`select public.give_kudos('${chore}','${B}',${bToday},'medium','')`, /already sent/)
  assert.equal(Number((await one(`select xp from public.profiles where id='${B}'`)).xp), kudosBefore + 30)
  const kudo = await one(`select note, size from public.kudos where to_user='${B}'`)
  assert.deepEqual(kudo, { note: 'You crushed it!', size: 'big' })
  assert.equal(Number((await one(`select sum(xp_delta) as n from public.ledger where user_id='${B}' and kind='kudos'`)).n), 30)
  await owner()
  await exec(`insert into public.completions(task_id,user_id,local_date,completed) values
    ('${chore}','${B}',${bToday}-1,true),('${chore}','${B}',${bToday}-2,true)`)
  await asUser(A)
  assert.equal((await one(`select public.give_kudos('${chore}','${B}',${bToday}-1,'medium') as r`)).r.xp, 15, 'yesterday counts')
  await fails(`select public.give_kudos('${chore}','${B}',${bToday}-2,'medium','')`, /today or yesterday/)
  await fails(`insert into public.kudos(from_user,to_user,task_id,local_date,size,xp) values ('${A}','${B}','${chore}',${bToday}-2,'big',999)`, /permission denied/)
  await owner()
  await exec(`delete from public.goal_bonuses where user_id='${A}';
    insert into public.health_goals(user_id, metric, daily_target, started_on) values ('${A}','sleep',450,'2023-05-31')
      on conflict (user_id, metric) do update set daily_target = 450, started_on = '2023-05-31';
    insert into public.health_logs(user_id, local_date, sleep_minutes, sleep_goal) values ('${A}','2023-05-31',480,450);
    insert into public.goal_bonuses(user_id, metric, period, period_start, active, xp, coins_held)
      values ('${A}','sleep','month','2023-05-01',true,200,100);
    update public.profiles set xp = xp + 200, coins = coins + 100 where id='${A}'`)
  const beforeFix = await one(`select xp, coins from public.profiles where id='${A}'`)
  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000008_lifelock_full_period_bonuses'), 'utf8'))
  assert.equal((await one(`select active from public.goal_bonuses where user_id='${A}' and period_start='2023-05-01'`)).active, false,
    'a goal set on the last day no longer counts as the whole month')
  const afterFix = await one(`select xp, coins from public.profiles where id='${A}'`)
  assert.equal(Number(afterFix.xp), Number(beforeFix.xp) - 200)
  assert.equal(Number(afterFix.coins), Number(beforeFix.coins) - 100)
  await exec(`update public.health_goals set started_on = '2023-05-01' where user_id='${A}' and metric='sleep';
    insert into public.health_logs(user_id, local_date, sleep_minutes, sleep_goal)
      select '${A}', d::date, 480, 450 from generate_series('2023-05-01'::date, '2023-05-30'::date, interval '1 day') d`)
  assert.equal((await one(`select lifelock_private.sync_goal_bonus('${A}','sleep','month','2023-05-31','2023-06-01') as r`)).r.change, 'earned',
    'a goal held all month still earns the bonus')

  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000009_lifelock_shop_prices'), 'utf8'))
  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000010_lifelock_streak_milestones'), 'utf8'))
  const cheap = '20000000-0000-0000-0000-0000000000a9'
  await exec(`update public.profiles set coins = 1000 where id='${A}';
    insert into public.tasks(id,created_by,title,kind,target,due_date,visibility)
      values ('${cheap}','${A}','Cheap void','daily',1,null,'owner');
    insert into public.task_assignments values ('${cheap}','${A}')`)
  await asUser(A)
  assert.equal(Number((await one(`select public.buy_freeze('30000000-0000-0000-0000-000000000001') as r`)).r.coins), 900)
  assert.equal(Number((await one(`select public.void_task('${cheap}','30000000-0000-0000-0000-000000000002',
    (now() at time zone 'UTC')::date) as r`)).r.coins), 850)
  await owner()
  const streaky = '20000000-0000-0000-0000-0000000000b0'
  await exec(`delete from public.task_assignments where user_id='${B}';
    delete from public.day_results where user_id='${B}' and local_date >= (now() at time zone 'UTC')::date - 1;
    update public.profiles set streak = 2, freezes = 0, next_settle_date = (now() at time zone 'UTC')::date - 1 where id='${B}';
    insert into public.tasks(id,created_by,title,kind,target,due_date,visibility)
      values ('${streaky}','${B}','Streak task','daily',1,null,'owner');
    insert into public.task_assignments values ('${streaky}','${B}');
    insert into public.completions(task_id,user_id,local_date,completed)
      values ('${streaky}','${B}',(now() at time zone 'UTC')::date - 1,true)`)
  const bBefore = await one(`select xp, coins from public.profiles where id='${B}'`)
  await asUser(B)
  assert.equal((await one('select public.settle_my_days() as r')).r.settled, 1)
  await owner()
  const day3 = await one(`select streak, xp_awarded, snapshot from public.day_results
    where user_id='${B}' and local_date=(now() at time zone 'UTC')::date - 1`)
  assert.equal(day3.streak, 3)
  assert.deepEqual(day3.snapshot.milestone, { streak: 3, xp: 15, coins: 10 })
  const bAfter = await one(`select xp, coins from public.profiles where id='${B}'`)
  assert.equal(Number(bAfter.xp) - Number(bBefore.xp), Number(day3.xp_awarded) + 15)
  assert.equal(Number(bAfter.coins) - Number(bBefore.coins), Number(day3.xp_awarded) + 10)
  assert.equal((await one(`select count(*)::int as n from public.ledger where user_id='${B}' and kind='streak_milestone'`)).n, 1)
  assert.equal((await one('select xp from lifelock_private.streak_milestone(4)')).xp, null)
  assert.deepEqual(await one('select xp::int, coins::int from lifelock_private.streak_milestone(500)'), { xp: 300, coins: 200 })

  await owner()
  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000011_lifelock_live_steps'), 'utf8'))
  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000011_lifelock_live_steps'), 'utf8'))
  const stepTask = (await one(`select task_id from public.step_settings where user_id='${A}'`)).task_id
  assert.ok(stepTask, 'existing step goals get a daily steps task')
  assert.equal((await one(`select count(*)::int as n from public.step_settings`)).n, 2, 'rerunning does not add tasks')
  const myWaterTask = (await one(`select task_id from public.water_settings where user_id='${A}'`)).task_id
  await exec(`delete from public.health_logs where user_id='${A}' and local_date >= ${yesterday};
    delete from public.completions where user_id='${A}' and local_date >= ${yesterday};
    delete from public.water_logs where user_id='${A}' and local_date >= ${yesterday};
    insert into public.water_logs(user_id, local_date, cups, goal_cups) values ('${A}', ${yesterday}, 3, 6);
    insert into public.health_logs(user_id, local_date, steps, step_goal, steps_confirmed) values ('${A}', ${yesterday}, 4000, 9000, false)`)
  const checkInStart = await profileOf(A)
  await asUser(A)
  await fails(`select public.log_steps(${yesterday}, 100, 'add')`, /stale local date/)
  let walked = (await one(`select public.log_steps(${waterDay}, 5000, 'add') as r`)).r
  assert.deepEqual([walked.steps, walked.completed, walked.task_active], [5000, false, true])
  walked = (await one(`select public.log_steps(${waterDay}, 4500, 'add') as r`)).r
  assert.deepEqual([walked.steps, walked.completed], [9500, true])
  assert.deepEqual(walked.bonuses.filter(c => c.period === 'day').map(c => c.xp), [10], 'reaching the step goal earns 10 XP live')
  assert.equal((await one(`select completed from public.completions where task_id='${stepTask}' and local_date=${waterDay}`)).completed, true)
  walked = (await one(`select public.log_steps(${waterDay}, 100, 'set') as r`)).r
  assert.deepEqual(walked.bonuses.filter(c => c.period === 'day').map(c => c.xp), [-10], 'lowering the total takes it back')
  assert.equal((await one(`select completed from public.completions where task_id='${stepTask}' and local_date=${waterDay}`)).completed, false)
  assert.equal((await one(`select steps_confirmed from public.health_logs where user_id='${A}' and local_date=${waterDay}`)).steps_confirmed, false)

  const checked = (await one(`select public.submit_check_in(${yesterday}, 60, 480, 9100, 6) as r`)).r
  assert.equal(Number(checked.xp_earned), 40, 'water and steps confirmed at goal plus screen and sleep earn 10 XP each')
  assert.equal(checked.steps, 9100)
  assert.equal(checked.steps_confirmed, true)
  assert.equal(Number(checked.water_cups), 6)
  const waterRow = await one(`select cups, confirmed, xp from public.water_logs where user_id='${A}' and local_date=${yesterday}`)
  assert.deepEqual([Number(waterRow.cups), waterRow.confirmed, Number(waterRow.xp)], [6, true, 10])
  assert.equal((await one(`select count(*)::int as n from public.completions where task_id in ('${myWaterTask}','${stepTask}') and local_date=${yesterday}`)).n, 0,
    'confirming a settled day does not change its tasks')
  assert.ok((await profileOf(A)).xp - checkInStart.xp >= 40)
  await fails(`select public.submit_check_in(${yesterday}, null, null, 5000, null)`, /cannot be changed/)
  await fails(`select public.submit_check_in(${yesterday}, null, null, null, 2)`, /water was already confirmed/)
  assert.equal(Number((await one(`select public.submit_check_in(${yesterday}, null, null, 9100, 6) as r`)).r.xp_earned), 0, 'retries are harmless')
  await fails(`select public.submit_check_in(${waterDay}, null, null, null, 2)`, /only yesterday/)

  await owner()
  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000012_lifelock_display_names'), 'utf8'))
  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000012_lifelock_display_names'), 'utf8'))
  await asUser(A)
  await exec(`select public.set_display_name('${A}', '  Claire  ')`)
  await exec(`select public.set_display_name('${B}', 'Dylan')`)
  assert.deepEqual((await rows('select id, display_name from public.profiles order by id')).map(r => r.display_name), ['Claire', 'Dylan'])
  await fails(`select public.set_display_name('${C}', 'Stranger')`, /member not found/)
  await fails(`select public.set_display_name('${B}', '${'x'.repeat(41)}')`, /at most 40/)
  await fails(`update public.profiles set display_name = 'Nope' where id = '${A}'`, /permission denied/)
  await asUser(B)
  await exec(`select public.set_display_name('${A}', '')`)
  assert.equal((await one(`select display_name from public.profiles where id = '${A}'`)).display_name, null, 'a blank name clears it')
  await asUser(C)
  await fails(`select public.set_display_name('${C}', 'Me')`, /not a member/)

  await owner()
  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000013_lifelock_task_xp'), 'utf8'))
  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000013_lifelock_task_xp'), 'utf8'))
  await asUser(B)
  const helped = (await one(`select (public.save_task(null,'Laundry','','daily',1,null,'shared',array['${B}'::uuid])).id as id`)).id
  const weeklyHelp = (await one(`select (public.save_task(null,'Vacuum','','x_per_week',2,null,'shared',array['${B}'::uuid])).id as id`)).id
  const xpOf = async id => Number((await profileOf(id)).xp)
  const completionOf = async t => one(`select completed, done_by, marked_by from public.completions
    where task_id='${t}' and user_id='${B}' and local_date=${waterDay}`)
  let [aXp, bXp] = [await xpOf(A), await xpOf(B)]
  await asUser(A)
  await fails(`select public.mark_task('${helped}','${B}',true,${waterDay}-1,array['${A}'::uuid])`, /stale local date/)
  await fails(`select public.mark_task('${helped}','${C}',true,${waterDay},null)`, /member not found/)
  await fails(`select public.mark_task('${helped}','${B}',true,${waterDay},array['${C}'::uuid])`, /member not found/)
  await fails(`select public.mark_task('${helped}','${B}',true,${waterDay},'{}'::uuid[])`, /who did it/)
  let marked = (await one(`select public.mark_task('${helped}','${B}',true,${waterDay},null) as r`)).r
  assert.deepEqual([marked.completed, marked.done_by, marked.xp], [true, [A], 5], 'marking your partner\'s task done: you did it')
  assert.deepEqual(await completionOf(helped), { completed: true, done_by: [A], marked_by: A }, 'it counts as their completion')
  assert.deepEqual([await xpOf(A) - aXp, await xpOf(B) - bXp], [5, 0], 'the doer earns the 5 XP')
  await exec(`select public.mark_task('${helped}','${B}',true,${waterDay},array['${B}'::uuid,'${A}'::uuid,'${A}'::uuid])`)
  assert.deepEqual([await xpOf(A) - aXp, await xpOf(B) - bXp], [5, 5], 'we both did it: each earns 5, nothing doubles')
  await exec(`select public.mark_task('${helped}','${B}',true,${waterDay},array['${B}'::uuid,'${A}'::uuid])`)
  assert.deepEqual([await xpOf(A) - aXp, await xpOf(B) - bXp], [5, 5], 'repeating the same mark is harmless')
  await fails(`select public.give_kudos('${helped}','${B}',${waterDay},'big','')`, /a task you did/)
  await exec(`select public.mark_task('${helped}','${B}',false,${waterDay},null)`)
  assert.deepEqual([await xpOf(A) - aXp, await xpOf(B) - bXp], [0, 0], 'a partner can uncheck it; the XP goes back')
  assert.deepEqual(await completionOf(helped), { completed: false, done_by: [], marked_by: A })
  await asUser(B)
  await fails(`select public.mark_task('${myWaterTask}','${A}',true,${waterDay},null)`, /check themselves off/)
  await exec(`select public.set_completion('${helped}',true,${waterDay})`)
  assert.deepEqual(await completionOf(helped), { completed: true, done_by: [B], marked_by: null }, 'checking your own task: you did it')
  assert.equal(await xpOf(B) - bXp, 5)
  await asUser(A)
  await fails(`select public.give_kudos('${helped}','${B}',${waterDay},'tiny','')`, /meaningful, medium or big/)
  assert.equal((await one(`select public.give_kudos('${helped}','${B}',${waterDay},'meaningful','Thank you') as r`)).r.xp, 3, 'meaningful kudos are +3 XP')
  assert.equal(await xpOf(B) - bXp, 8)
  await owner()
  await exec(`delete from public.kudos where to_user = '${B}' and task_id = '${helped}'`)
  await asUser(A)
  assert.equal((await one(`select public.give_kudos('${helped}','${B}',${waterDay},'medium','') as r`)).r.xp, 10, 'medium kudos are +10 XP')
  await owner()
  await exec(`delete from public.kudos where to_user = '${B}' and task_id = '${helped}'`)
  await asUser(A)
  assert.equal((await one(`select public.give_kudos('${helped}','${B}',${waterDay},'big','') as r`)).r.xp, 25, 'big kudos are +25 XP')
  bXp += 3 + 10 + 25
  await asUser(B)
  await exec(`select public.mark_task('${weeklyHelp}','${B}',true,${waterDay},array['${A}'::uuid])`)
  assert.deepEqual(await completionOf(weeklyHelp), { completed: true, done_by: [A], marked_by: null }, 'you can mark your own task as done by your partner')
  const isoDow = (await one(`select extract(isodow from ${waterDay})::int as d`)).d
  if (isoDow >= 3) {
    await owner()
    await exec(`delete from public.completions where task_id='${weeklyHelp}';
      insert into public.completions(task_id,user_id,local_date,completed)
        values ('${weeklyHelp}','${B}',${waterDay}-1,true),('${weeklyHelp}','${B}',${waterDay}-2,true)`)
    await asUser(A)
    await fails(`select public.mark_task('${weeklyHelp}','${B}',true,${waterDay},null)`, /weekly target already reached/)
  }
  await owner()
  assert.equal((await one(`select count(*)::int as n from public.ledger where kind='task_done'`)).n > 0, true)

  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000014_lifelock_pet_switch_tomorrow'), 'utf8'))
  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000014_lifelock_pet_switch_tomorrow'), 'utf8'))
  await asUser(B)
  const questOf = async () => one(`select species_id, quest_started_on::text as started from public.pets where user_id='${B}' and questing`)
  const raising = await questOf()
  const other = raising.species_id === 'cat' ? 'dog' : 'cat'
  const scheduled = (await one(`select public.choose_egg('${other}') as r`)).r
  assert.equal(scheduled.scheduled, true)
  assert.equal((await questOf()).species_id, raising.species_id, 'the current pet keeps today')
  assert.equal((await one(`select (effective_on = ${petDay} + 1) as ok from public.pet_switches where user_id='${B}'`)).ok, true,
    'the switch starts tomorrow')
  assert.equal((await one(`select public.choose_egg('${raising.species_id}') as r`)).r.cancelled, true, 'picking the current pet cancels')
  assert.equal((await one(`select count(*)::int as n from public.pet_switches where user_id='${B}'`)).n, 0)
  await exec(`select public.choose_egg('${other}')`)
  await fails(`insert into public.pet_switches values ('${B}','chick',${petDay})`, /permission denied/)
  await owner()
  await exec(`update public.pet_switches set effective_on = ${petDay} where user_id='${B}'`)
  await asUser(B)
  await overview()
  const now = await questOf()
  assert.equal(now.species_id, other, 'the switch applies once its day arrives')
  assert.equal((await one(`select (quest_started_on = ${petDay}) as ok from public.pets where user_id='${B}' and questing`)).ok, true)
  assert.equal((await one(`select count(*)::int as n from public.pet_switches where user_id='${B}'`)).n, 0)
  assert.deepEqual((await rows(`select species_id from public.pet_quests where user_id='${B}' and ended_on is null`)).map(r => r.species_id), [other])
  await owner()

  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000015_lifelock_counts_and_pet_names'), 'utf8'))
  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000015_lifelock_counts_and_pet_names'), 'utf8'))
  await exec(`delete from public.completions where task_id='${weeklyHelp}'`)
  await asUser(B)
  const bStart = await xpOf(B)
  const adjust = async delta => (await one(`select public.adjust_task_count('${weeklyHelp}','${B}',${delta},${waterDay}) as r`)).r
  await fails(`select public.adjust_task_count('${helped}','${B}',1,${waterDay})`, /several-times-a-week/)
  await fails(`select public.adjust_task_count('${weeklyHelp}','${B}',2,${waterDay})`, /one at a time/)
  await fails(`select public.adjust_task_count('${weeklyHelp}','${B}',-1,${waterDay})`, /nothing to take back/)
  assert.equal((await adjust(1)).week_count, 1)
  assert.equal((await adjust(1)).week_count, 2, 'a task can count twice in one day')
  assert.equal((await one(`select times from public.completions where task_id='${weeklyHelp}'`)).times, 2)
  assert.equal(await xpOf(B) - bStart, 10, '+5 XP per time')
  await fails(`select public.adjust_task_count('${weeklyHelp}','${B}',1,${waterDay})`, /weekly target already reached/)
  await asUser(A)
  assert.equal((await one(`select public.adjust_task_count('${weeklyHelp}','${B}',-1,${waterDay}) as r`)).r.week_count, 1, 'a partner can take one back')
  assert.equal(await xpOf(B) - bStart, 5)
  await asUser(B)
  await exec(`select public.adjust_task_count('${weeklyHelp}','${B}',1,${waterDay})`)
  await exec(`select public.set_completion('${weeklyHelp}',false,${waterDay})`)
  assert.equal(await xpOf(B) - bStart, 0, 'unchecking a day done twice returns both times\' XP')
  assert.deepEqual(await one(`select completed, times from public.completions where task_id='${weeklyHelp}'`), { completed: false, times: 1 })
  if (isoDow >= 2) {
    await owner()
    await exec(`insert into public.completions(task_id,user_id,local_date,completed) values ('${weeklyHelp}','${B}',${waterDay}-1,true)`)
    await asUser(B)
    assert.equal((await adjust(-1)).week_count, 0, 'taking one back reaches earlier days this week')
    assert.equal((await one(`select completed from public.completions where task_id='${weeklyHelp}' and local_date=${waterDay}-1`)).completed, false)
  }

  assert.equal((await one(`select public.set_pet_name('${other}','  Mochi  ') as r`)).r, 'Mochi')
  assert.equal((await one(`select nickname from public.pets where user_id='${B}' and species_id='${other}'`)).nickname, 'Mochi')
  await fails(`select public.set_pet_name('${other}',repeat('x',25))`, /24 characters/)
  await fails(`select public.set_pet_name('not-a-pet','Rex')`, /pick this egg first/)
  assert.equal((await one(`select public.set_pet_name('${other}','   ') as r`)).r, null, 'a blank name clears it')
  await fails(`update public.pets set nickname='Hack' where user_id='${B}'`, /permission denied/)
  await owner()

  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000016_lifelock_pet_showcase'), 'utf8'))
  await exec(fs.readFileSync(migration.replace('000000_lifelock_core', '000016_lifelock_pet_showcase'), 'utf8'))
  await exec(`insert into public.pets(user_id,species_id,stage,hatched_at)
    select '${B}', id, 1, now() from public.pet_species where id not in (select species_id from public.pets where user_id='${B}') limit 4`)
  await exec(`update public.pets set stage = greatest(stage, 1) where user_id='${B}'`)
  await asUser(B)
  const hatched = (await rows(`select species_id from public.pets where user_id='${B}' order by species_id`)).map(r => r.species_id)
  for (const id of hatched.slice(0, 3)) await exec(`select public.set_pet_pinned('${id}', true)`)
  await exec(`select public.set_pet_pinned('${hatched[0]}', true)`)
  await fails(`select public.set_pet_pinned('${hatched[3]}', true)`, /up to 3 pets/)
  await exec(`select public.set_pet_pinned('${hatched[1]}', false)`)
  await exec(`select public.set_pet_pinned('${hatched[3]}', true)`)
  assert.deepEqual((await rows(`select species_id from public.pets where user_id='${B}' and pinned_at is not null order by species_id`)).map(r => r.species_id),
    [hatched[0], hatched[2], hatched[3]])
  await fails(`select public.set_pet_pinned('not-a-pet', true)`, /hatch this pet first/)
  await fails(`update public.pets set pinned_at=now() where user_id='${B}'`, /permission denied/)
  await owner()

  const postponeSql = fs.readFileSync(migration.replace('000000_lifelock_core', '000017_lifelock_postpone_needs_password'), 'utf8')
  await exec(postponeSql)
  await exec(postponeSql)
  await exec("update lifelock_private.password_limit set failures=0, window_started=now()")
  await asUser(B)
  const errand = (await one(`select (public.save_task(null,'Errand','','once',1,'2030-03-10','shared',array['${B}'::uuid])).id as id`)).id
  const saveErrand = (date, time = null, kind = 'once') =>
    `select public.save_task('${errand}','Errand','','${kind}',1,${date ? `'${date}'` : 'null'},'shared',array['${B}'::uuid],${time ? `'${time}'` : 'null'})`
  await fails(saveErrand('2030-03-11'), /later date needs the admin password/)
  await fails(saveErrand(null, null, 'weekly'), /can't become weekly/)
  await exec(saveErrand('2030-03-10', '18:00'))
  await exec(saveErrand('2030-03-08'))
  await fails(`select public.postpone_task('${errand}','2030-03-08','test password')`, /pick a later date/)
  assert.equal((await one(`select public.postpone_task('${errand}','2030-03-12','wrong') as r`)).r.reason, 'invalid_password')
  assert.equal((await one(`select due_date::text as d from public.tasks where id='${errand}'`)).d, '2030-03-08')
  assert.equal((await one(`select public.postpone_task('${errand}','2030-03-12','test password') as r`)).r.updated, true)
  assert.equal((await one(`select due_date::text as d from public.tasks where id='${errand}'`)).d, '2030-03-12')
  await exec(saveErrand('2030-03-12', '09:00'))
  await owner()

  const tiersSql = fs.readFileSync(migration.replace('000000_lifelock_core', '000018_lifelock_streak_tiers'), 'utf8')
  await exec(tiersSql)
  await exec(tiersSql)
  assert.equal((await one(`select count(*)::int as n from public.tasks t where t.deleted_at is null and t.id in
    (select task_id from public.water_settings union select task_id from public.step_settings)`)).n, 0,
  'water and steps are goals, not tasks')
  const T = "(now() at time zone 'UTC')::date"
  await exec(`
    update public.profiles set timezone='UTC', streak=4, xp=0, coins=0, freezes=0, next_settle_date=${T}-3 where id='${A}';
    delete from public.ledger where user_id='${A}';
    delete from public.day_results where user_id='${A}';
    delete from public.task_assignments where user_id='${A}';
    delete from public.health_logs where user_id='${A}';
    delete from public.water_logs where user_id='${A}';
    delete from public.goal_bonuses where user_id='${A}';
    delete from public.health_goals where user_id='${A}';
    insert into public.health_goals(user_id,metric,daily_target,started_on) values
      ('${A}','water',8,${T}-30),('${A}','steps',5000,${T}-30),('${A}','sleep',420,${T}-30),('${A}','screen',120,${T}-30);
    insert into public.water_logs(user_id,local_date,cups,goal_cups,confirmed) values ('${A}',${T}-3,8,8,true),('${A}',${T}-2,2,8,true);
    insert into public.health_logs(user_id,local_date,steps,step_goal,sleep_minutes,screen_minutes) values
      ('${A}',${T}-3,6000,5000,480,60),('${A}',${T}-2,1000,5000,480,60);
  `)
  await exec(`select lifelock_private.settle_user('${A}', 10)`)
  const tierDays = async () => rows(`select local_date = ${T}-3 as d1, outcome, streak, xp_awarded::int as xp, snapshot
    from public.day_results where user_id='${A}' order by local_date`)
  let scored = await tierDays()
  assert.deepEqual(scored.map(r => [r.outcome, r.streak, r.xp]), [['rewarded', 5, 15], ['rewarded', 6, 5], ['pending', 6, 0]],
    '5/5 pays the full 15, 3/5 pays a third of 16; yesterday waits for its check-in')
  assert.equal(scored[0].snapshot.hits, 5)
  assert.deepEqual(scored[0].snapshot.milestone, { streak: 5, xp: 20, coins: 15 })
  assert.deepEqual(scored[1].snapshot.criteria, { water: false, steps: false, sleep: true, screen: true, tasks: true })
  assert.deepEqual(scored[1].snapshot.mini, { water: 0, steps: 0, sleep: 2, screen: 2, tasks: 2 })
  let tierProfile = await one(`select streak, xp::int, coins::int from public.profiles where id='${A}'`)
  assert.deepEqual(tierProfile, { streak: 6, xp: 40, coins: 35 })
  await exec(`insert into public.health_logs(user_id,local_date,sleep_minutes) values ('${A}',${T}-1,300);
    select lifelock_private.settle_user('${A}', 10)`)
  assert.equal((await tierDays())[2].outcome, 'pending', 'screen time still missing from the check-in')
  await exec(`update public.health_logs set screen_minutes=200 where user_id='${A}' and local_date=${T}-1;
    select lifelock_private.settle_user('${A}', 10)`)
  scored = await tierDays()
  assert.deepEqual([scored[2].outcome, scored[2].streak, scored[2].snapshot.hits], ['missed', 0, 1])
  assert.deepEqual(scored[2].snapshot.mini, { water: 0, steps: 0, sleep: 0, screen: 0, tasks: 3 })
  await exec(`update public.profiles set freezes=1, next_settle_date=${T}-2 where id='${A}';
    delete from public.day_results where user_id='${A}' and local_date>=${T}-2;
    update public.health_logs set sleep_minutes=null, screen_minutes=null where user_id='${A}' and local_date=${T}-2;
    select lifelock_private.settle_user('${A}', 10)`)
  scored = await tierDays()
  assert.deepEqual(scored.slice(1).map(r => r.outcome), ['frozen', 'missed'],
    'a day without its check-in is scored at the end of the next day; a freeze covers 1/5')
  await asUser(A)
  await exec(`select public.save_water_settings(70, 170, 'metric', null)`)
  await owner()
  assert.equal((await one(`select count(*)::int as n from public.tasks where deleted_at is null and title like '%Drink water%'`)).n, 0)

  const petXpSql = fs.readFileSync(migration.replace('000000_lifelock_core', '000019_lifelock_pet_xp'), 'utf8')
  await exec(petXpSql)
  await exec(petXpSql)
  await exec(fs.readFileSync(path.resolve(__dirname, '../../supabase/pets/species.sql'), 'utf8'))
  await exec(`
    delete from public.pet_quests where user_id='${A}';
    delete from public.ledger where user_id='${A}';
    insert into public.pets(user_id, species_id, stage) values ('${A}','cat',1),('${A}','dog',0) on conflict do nothing;
    insert into public.pet_quests(user_id, species_id, started_on, ended_on) values
      ('${A}','cat',${T}-10,${T}-6),('${A}','dog',${T}-5,null);
    insert into public.ledger(user_id, local_date, kind, xp_delta) values
      ('${A}',${T}-12,'day_reward',20),('${A}',${T}-8,'day_reward',100),('${A}',${T}-7,'day_reward',50),('${A}',${T}-3,'day_reward',30);
  `)
  assert.deepEqual((await one(`select lifelock_private.pet_xp_map('${A}', ${T}) as m`)).m, { cat: 150, dog: 30 },
    'a pet earns the XP from the days it was being raised')
  const petValue = async c => Number((await one(`select lifelock_private.pet_value('${A}', '${JSON.stringify(c)}'::jsonb, null, null, ${T}) as v`)).v)
  assert.equal(await petValue({ type: 'pet_level', n: 2 }), 2)
  assert.equal(await petValue({ type: 'species_level', id: 'cat', n: 2 }), 2)
  assert.equal(await petValue({ type: 'species_level', id: 'dog', n: 2 }), 1)
  assert.equal(await petValue({ type: 'species_level', id: 'owl', n: 1 }), 0, 'a pet you never raised has no level')
  await asUser(A)
  const xpOverview = (await one('select public.pet_overview() as o')).o
  assert.equal(xpOverview.members.find(m => m.user_id === A).pet_xp.cat, 150)
  await owner()

  const accentSql = fs.readFileSync(migration.replace('000000_lifelock_core', '000020_lifelock_profile_accent'), 'utf8')
  await exec(accentSql)
  await exec(accentSql)
  await asUser(A)
  await exec(`select public.set_accent('#FF6B9A')`)
  await fails(`select public.set_accent('red')`, /accent must look like/)
  await asUser(B)
  assert.equal((await one(`select accent from public.profiles where id='${A}'`)).accent, '#ff6b9a', 'the partner can see your accent')
  await exec(`select public.set_accent('#38b6ff')`)
  assert.equal((await one(`select accent from public.profiles where id='${A}'`)).accent, '#ff6b9a', 'set_accent only changes your own')
  await asUser(A)
  await exec(`select public.set_accent(null)`)
  assert.equal((await one(`select accent from public.profiles where id='${A}'`)).accent, null)
  await asUser(C)
  await fails(`select public.set_accent('#000000')`, /not a member/)
  await owner()

  const sleepTodaySql = fs.readFileSync(migration.replace('000000_lifelock_core', '000021_lifelock_sleep_counts_today'), 'utf8')
  await exec(sleepTodaySql)
  await exec(sleepTodaySql)
  const crit = async day => (await one(`select lifelock_private.day_criteria('${A}', ${day}, true) as c`)).c
  assert.deepEqual(await crit(`${T}-2`), { water: false, steps: false, sleep: true, screen: true, tasks: true },
    "a day counts the sleep and screen time logged in that morning's check-in (the previous day's log)")
  assert.deepEqual([(await crit(`${T}-1`)).sleep, (await crit(`${T}-1`)).screen], [false, false])
  await exec(`update public.health_logs set sleep_minutes=480 where user_id='${A}' and local_date=${T}-1`)
  assert.deepEqual([(await crit(T)).sleep, (await crit(T)).screen], [true, false], "this morning's sleep counts for today")

  const pictureSql = fs.readFileSync(migration.replace('000000_lifelock_core', '000022_lifelock_profile_picture'), 'utf8')
  await exec(pictureSql)
  await exec(pictureSql)
  assert.equal((await one(`select picture from public.profiles where id='${A}'`)).picture, null, 'everyone starts as an egg')
  const hatchedPet = (await one(`select species_id from public.pets where user_id='${A}' and stage >= 1 limit 1`)).species_id
  const eggPet = (await one(`select id from public.pet_species where id not in (select species_id from public.pets where user_id='${A}' and stage >= 1) limit 1`)).id
  await asUser(A)
  await exec(`select public.set_picture('${hatchedPet}')`)
  await fails(`select public.set_picture('${eggPet}')`, /hatch this pet first/)
  assert.equal((await one(`select picture from public.profiles where id='${A}'`)).picture, hatchedPet)
  await exec(`select public.set_picture(null)`)
  assert.equal((await one(`select picture from public.profiles where id='${A}'`)).picture, null)
  await asUser(C)
  await fails(`select public.set_picture(null)`, /not a member/)
  await owner()

  const flatSql = fs.readFileSync(migration.replace('000000_lifelock_core', '000023_lifelock_flat_streak_rewards'), 'utf8')
  await exec(flatSql)
  await exec(flatSql)
  await exec(`
    update public.profiles set timezone='UTC', streak=6, xp=0, coins=0, freezes=0, next_settle_date=${T}-4 where id='${A}';
    delete from public.ledger where user_id='${A}';
    delete from public.day_results where user_id='${A}';
    delete from public.health_logs where user_id='${A}';
    delete from public.water_logs where user_id='${A}';
    insert into public.water_logs(user_id,local_date,cups,goal_cups,confirmed) values
      ('${A}',${T}-4,8,8,true),('${A}',${T}-3,8,8,true),('${A}',${T}-2,2,8,true);
    insert into public.health_logs(user_id,local_date,steps,step_goal,sleep_minutes,screen_minutes) values
      ('${A}',${T}-5,null,null,480,60),('${A}',${T}-4,6000,5000,480,60),('${A}',${T}-3,1000,5000,480,60),('${A}',${T}-2,1000,5000,480,60);
    select lifelock_private.settle_user('${A}', 10);
  `)
  const flatDays = await rows(`select outcome, streak, xp_awarded::int as xp, coins_awarded::int as coins, snapshot
    from public.day_results where user_id='${A}' and local_date between ${T}-4 and ${T}-2 order by local_date`)
  assert.deepEqual(flatDays.map(r => [r.snapshot.hits, r.streak, r.xp, r.coins]), [[5, 7, 15, 15], [4, 8, 10, 10], [3, 9, 5, 5]],
    'a streak day pays a flat 5/10/15 for 3/4/5 goals, with no 7-day bonus mixed in')
  assert.equal((await one(`select count(*)::int as n from public.ledger where user_id='${A}' and kind='streak_milestone'`)).n, 0)
  await exec(`
    update public.profiles set streak=7, freezes=0 where id='${A}';
    update public.day_results set outcome='pending', snapshot = snapshot || '{"tasks_met": false}'::jsonb
      where user_id='${A}' and local_date=${T}-3;
    select lifelock_private.score_user('${A}');
  `)
  const noTasks = await one(`select outcome, streak, xp_awarded::int as xp, snapshot from public.day_results
    where user_id='${A}' and local_date=${T}-3`)
  assert.deepEqual([noTasks.outcome, noTasks.streak, noTasks.xp, noTasks.snapshot.hits, noTasks.snapshot.criteria.tasks],
    ['missed', 0, 0, 3, false], '3/5 without the tasks goal loses the streak')

  const offersSql = fs.readFileSync(migration.replace('000000_lifelock_core', '000024_lifelock_task_offers_and_cheers'), 'utf8')
  await exec(offersSql)
  await exec(offersSql)
  const taskPeople = async id => ({
    assigned: (await rows(`select user_id from public.task_assignments where task_id='${id}' order by user_id`)).map(r => r.user_id),
    offers: await rows(`select user_id, offered_by, status from public.task_offers where task_id='${id}'`),
  })
  await asUser(A)
  const together = (await one(`select (public.save_task(null,'Date night','','once',1,${T}+3,'shared',array['${A}'::uuid,'${B}'::uuid])).id as id`)).id
  assert.deepEqual(await taskPeople(together), { assigned: [A], offers: [{ user_id: B, offered_by: A, status: 'pending' }] },
    "you're on your own task right away; your partner gets an offer")
  await fails(`select public.respond_task_offer('${together}', true)`, /no pending task/)
  await asUser(B)
  await exec(`select public.respond_task_offer('${together}', true)`)
  assert.deepEqual(await taskPeople(together), { assigned: [A, B].sort(), offers: [] }, 'accepting makes it theirs')
  await asUser(A)
  await exec(`select public.save_task('${together}','Date night!','','once',1,${T}+2,'shared',array['${A}'::uuid,'${B}'::uuid])`)
  assert.deepEqual((await taskPeople(together)).offers, [], 'editing keeps people who already accepted')
  const forB = (await one(`select (public.save_task(null,'Fix the bike','','daily',1,null,'shared',array['${B}'::uuid])).id as id`)).id
  assert.deepEqual((await taskPeople(forB)).assigned, [], "an offered task isn't theirs until they accept")
  await asUser(B)
  assert.equal((await one(`select public.respond_task_offer('${forB}', false) as r`)).r.task_removed, true)
  await owner()
  assert.notEqual((await one(`select deleted_at from public.tasks where id='${forB}'`)).deleted_at, null, 'nobody is doing it, so it goes away')
  assert.deepEqual((await taskPeople(forB)).offers, [{ user_id: B, offered_by: A, status: 'declined' }])
  await asUser(B)
  await exec(`select public.dismiss_task_offer('${forB}','${B}')`)
  assert.equal((await taskPeople(forB)).offers.length, 1, 'only the sender clears the declined notice')
  await asUser(A)
  await exec(`select public.dismiss_task_offer('${forB}','${B}')`)
  assert.equal((await taskPeople(forB)).offers.length, 0)

  await owner()
  await exec(`insert into public.completions(task_id,user_id,local_date,completed) values
    ('${together}','${B}',${T},true),('${together}','${B}',${T}-1,true) on conflict do nothing`)
  const bXpBefore = Number((await one(`select xp from public.profiles where id='${B}'`)).xp)
  const bLedgerBefore = (await one(`select count(*)::int as n from public.ledger where user_id='${B}'`)).n
  await asUser(A)
  assert.equal((await one(`select public.give_kudos('${together}','${B}',${T},'cheer','Go you!') as r`)).r.xp, 0)
  assert.equal(Number((await one(`select xp from public.profiles where id='${B}'`)).xp), bXpBefore, 'a cheer gives 0 XP')
  assert.equal((await one(`select count(*)::int as n from public.ledger where user_id='${B}'`)).n, bLedgerBefore)
  assert.equal((await one(`select public.give_kudos('${together}','${B}',${T}-1,'meaningful') as r`)).r.xp, 3)
  await owner()

  const adminSql = fs.readFileSync(migration.replace('000000_lifelock_core', '000025_lifelock_admin_and_team'), 'utf8')
  await exec(adminSql)
  await exec(adminSql)
  await asUser(A)
  assert.equal((await one('select public.lifelock_schema_version() as v')).v, 25)
  await exec("reset role; set role anon; select set_config('request.jwt.claim.sub','',false)")
  assert.notEqual((await one('select public.keepalive() as at')).at, null, 'the anon key can ping')
  assert.equal((await one('select public.keepalive() as at')).at, null, 'at most one recorded ping a minute')
  await fails('select public.admin_status()', /permission denied/)
  await asUser(A)
  const status = (await one('select public.admin_status() as s')).s
  assert.deepEqual([status.schema_version, status.push_installed, status.keepalive_pings], [25, false, 1])
  await asUser(C)
  await fails('select public.admin_status()', /not an approved/)

  await owner()
  const randomSql = fs.readFileSync(migration.replace('000000_lifelock_core', '000026_lifelock_random_challenge'), 'utf8')
  await exec(randomSql)
  await exec(randomSql)
  const { challengeFor } = await import('../../src/couple-ui.js')
  const sqlPicks = (await db.query(`select w::date::text as week, (select id from lifelock_private.team_challenge(w::date)) as id
    from generate_series(date '2026-10-05', date '2029-12-31', interval '7 days') w`)).rows
  assert.deepEqual(sqlPicks.map((row) => row.id), sqlPicks.map((row) => challengeFor(row.week).id), 'the app and database pick the same challenge')
  await asUser(A)
  assert.equal((await one('select public.lifelock_schema_version() as v')).v, 26)

  await asUser(A)
  const oops = (await one(`select (public.save_task(null,'Oops','','daily',1,null,'shared',array['${A}'::uuid])).id as id`)).id
  assert.equal((await one(`select public.delete_task('${oops}','test password') as r`)).r.deleted, true)
  await exec(`select public.restore_task('${oops}')`)
  assert.equal((await one(`select deleted_at from public.tasks where id='${oops}'`)).deleted_at, null, 'undo brings it back')
  await fails(`select public.restore_task('${oops}')`, /not found or not deleted/)
  await exec(`select public.delete_task('${oops}','test password')`)
  await owner()
  await exec(`update public.tasks set deleted_at = now() - interval '20 minutes' where id='${oops}'`)
  await asUser(A)
  await fails(`select public.restore_task('${oops}')`, /too late/)

  await owner()
  const week = (await one(`select date_trunc('week', ${T} - 7)::date::text as ws`)).ws
  const challenge = await one(`select * from lifelock_private.team_challenge('${week}')`)
  const fillWeek = (user, met) => exec(`
    insert into public.day_results(user_id, local_date, timezone, outcome, streak, xp_awarded, coins_awarded, multiplier, snapshot)
    select '${user}', d::date, 'UTC', '${met ? 'rewarded' : 'missed'}', 1, 0, 0, 1,
      jsonb_build_object('hits', ${met ? 5 : 0}, 'criteria', jsonb_build_object('water', ${met}, 'steps', ${met},
        'sleep', ${met}, 'screen', ${met}, 'tasks', ${met}))
    from generate_series('${week}'::date, '${week}'::date + 6, interval '1 day') d
    on conflict (user_id, local_date) do update set outcome = excluded.outcome, snapshot = excluded.snapshot`)
  await fillWeek(A, true)
  await fillWeek(B, false)
  await asUser(A)
  await fails(`select public.claim_team_challenge('${week}')`, new RegExp(`everyone needs ${challenge.goal}`))
  await fails(`select public.claim_team_challenge('${week}'::date + 1)`, /Monday/)
  await owner()
  await fillWeek(B, true)
  const aBefore = await one(`select xp, coins from public.profiles where id='${A}'`)
  await asUser(A)
  assert.deepEqual((await one(`select public.claim_team_challenge('${week}') as r`)).r,
    { week_start: week, challenge: challenge.id, xp: 25, coins: 25 })
  await fails(`select public.claim_team_challenge('${week}')`, /already claimed/)
  const aAfter = await one(`select xp, coins from public.profiles where id='${A}'`)
  assert.deepEqual([Number(aAfter.xp) - Number(aBefore.xp), Number(aAfter.coins) - Number(aBefore.coins)], [25, 25])
  assert.equal((await rows('select user_id from public.team_challenge_claims')).length, 1, 'each person claims their own')
  await asUser(B)
  await exec(`select public.claim_team_challenge('${week}')`)

  // With the push system installed, task requests, replies and kudos queue a notification right away.
  await owner()
  await exec(fs.readFileSync(path.resolve(__dirname, '../../supabase/calendar/calendar.sql'), 'utf8'))
  await exec(fs.readFileSync(path.resolve(__dirname, '../../supabase/push/schema.sql'), 'utf8'))
  await asUser(A)
  const pushed = async () => {
    await owner()
    return rows(`select i.kind, i.title, r.user_id from public.push_items i join public.push_item_recipients r using (item_key)
      where i.kind in ('offer','kudos') order by i.published_at, i.title`)
  }
  const trash = (await one(`select (public.save_task(null,'Trash','','once',1,${T}+1,'shared',array['${B}'::uuid])).id as id`)).id
  await asUser(B)
  await exec(`select public.respond_task_offer('${trash}', false)`)
  await asUser(A)
  const chore2 = (await one(`select (public.save_task(null,'Laundry','','once',1,${T}+1,'shared',array['${B}'::uuid])).id as id`)).id
  await asUser(B)
  await exec(`select public.respond_task_offer('${chore2}', true)`)
  await owner()
  await exec(`insert into public.completions(task_id,user_id,local_date,completed) values ('${chore2}','${B}',${T},true) on conflict do nothing`)
  await asUser(A)
  await exec(`select public.give_kudos('${chore2}','${B}',${T},'cheer','Nice!')`)
  assert.deepEqual((await pushed()).map(r => [r.kind, r.title, r.user_id]), [
    ['offer', '📨 Your partner asked you to do “Trash”', B],
    ['offer', '🙅 Dylan declined “Trash”', A],
    ['offer', '📨 Your partner asked you to do “Laundry”', B],
    ['offer', '✅ Dylan accepted “Laundry”', A],
    ['kudos', '📣 Your partner cheered you on for “Laundry”: “Nice!”', B],
  ])
  await exec(`create or replace function push_private.notify_now(p_user uuid, p_kind text, p_key text, p_title text) returns void
    language plpgsql as $$ begin raise exception 'push is broken'; end $$`)
  await asUser(A)
  await exec(`select public.save_task(null,'Still saves','','once',1,${T}+1,'shared',array['${B}'::uuid])`)
  await owner()
  assert.equal((await one("select count(*)::int as n from public.task_offers o join public.tasks t on t.id = o.task_id where t.title = 'Still saves'")).n, 1,
    'a broken push never blocks saving')
  await db.close()
  console.log('core backend checks passed')
}

main().catch(error => { console.error(error); process.exitCode = 1 })
