# Lifelock

Lifelock is a shared task and calendar app with an installable iPhone-friendly frontend. The original standalone prototype remains in `lifelock.html`; it relies on a Claude-specific database API and is not the deployed app.

## Important limitations

- GitHub Pages publishes a public static site, not a private database. The database must enforce account and task permissions. Never put task data, Google tokens, passwords, private API keys, or the backend service-role key in the repository or a `VITE_` variable. The Supabase URL, publishable/anon key, and Google OAuth client ID are public configuration, not security boundaries.
- Supabase Free can pause a project after inactivity, stopping the app and scheduled reminders. The free plan has no downloadable automatic database backups. Export important data yourself. No delivery time or availability is guaranteed.
- Calendar changes made while nobody is using the app are not picked up until someone taps **⟳ Update** (or leaves the app open with Calendar connected). Reminders use the last saved calendar snapshot.
- iPhone push requires iOS 16.4 or newer, installation through Safari's Share > Add to Home Screen, and notification permission granted from the installed app. Push can still be delayed or disabled by device settings.
- Tasks without a time are due at 11:59:59 PM on the due date in the assignee's saved time zone; one-time and daily tasks can have an optional time, and their reminders count back from it (the task still counts for the whole day for streaks). All-day calendar reminders use 9:00 AM on the start date; timed calendar reminders use the event's start time. **Settings → Notifications → Notification types & times** has an on/off switch for each type and lets you pick several reminders per type: clock times for tasks without a time, and any mix of "at the time / minutes / hours / days before" for tasks with a time and calendar events. Birthdays are found automatically (events with "birthday", "bday" or "b-day" in the title, or from Google's Birthdays calendar) and default to a week before plus the day of at 9 AM, with options up to 4 weeks before. **Drink water** and **Take steps** nudges are off by default; pick clock times, and each nudge shows today's progress and is skipped once that day's goal is met. A type that's switched off sends nothing, even for items with their own Reminder setting. Any task or event can override its default, but a newly created item may take a minute to appear in reminder settings.
- The database used by the original prototype is not automatically migrated. Do not copy its client-side admin password mechanism.

## Frontend development

Use Node.js 20. Install dependencies with `npm ci`; copy `.env.example` to `.env.local` and supply the public values for your own projects. Run `npm run dev`, `npm test`, and `npm run build`.

The automated SQL tests use a local embedded Postgres test instance, not a hosted Supabase project. For a browser smoke test with a mocked backend, build with `VITE_SUPABASE_URL=https://example.supabase.co`, `VITE_SUPABASE_ANON_KEY=test-publishable-key`, and `VITE_BASE_PATH=/Lifelock/`; run Vite preview with the same base path, then run `npm run test:browser`. Set `CHROME_PATH` if Chrome is not installed at the standard Windows path; set `LIFELOCK_TEST_URL` for another preview URL. This does not test real login, database permissions, or push delivery.

The public environment variables are:

| Variable | Purpose |
| --- | --- |
| `VITE_SUPABASE_URL` | Supabase project URL |
| `VITE_SUPABASE_ANON_KEY` | Supabase publishable/anon key, never the secret or service-role key |
| `VITE_GOOGLE_CLIENT_ID` | Google OAuth web client ID used for read-only Calendar consent |
| `VITE_VAPID_PUBLIC_KEY` | Public web-push key; the corresponding private key must stay on the backend |
| `VITE_BASE_PATH` | `/` locally; `/repository-name/` for a GitHub Pages project site |

## Supabase and sign-in setup

1. Create a Supabase project on its **Free** plan. Do not enable billing. Create a Google Cloud project, enable the Google Calendar API, configure the OAuth consent screen, and add your two Google accounts as test users when using Google testing mode.
2. Configure Google as a Supabase Auth provider using its documented callback URL. Add the deployed app URL and local URL to Supabase's allowed redirect URLs. Keep the Google client secret in Supabase's provider settings, never in the app's public configuration.
3. Using an owner-controlled database session, apply `supabase/migrations/20260101000000_lifelock_core.sql`, then `supabase/migrations/20260101000001_lifelock_settlement_cron.sql`, then `supabase/migrations/20260101000002_lifelock_rewards.sql`, then `supabase/migrations/20260101000006_lifelock_task_times.sql`, then `supabase/calendar/calendar.sql`, then the files in `supabase/push` in the order described by `supabase/push/SETUP.md`, then `supabase/migrations/20260101000003_lifelock_water.sql`, then `supabase/migrations/20260101000004_lifelock_goals.sql`, then `supabase/migrations/20260101000005_lifelock_pets.sql`, then `supabase/pets/species.sql` (the pet roster; safe to rerun), then `supabase/migrations/20260101000007_lifelock_kudos.sql`, `20260101000008_lifelock_full_period_bonuses.sql`, `20260101000009_lifelock_shop_prices.sql`, `20260101000010_lifelock_streak_milestones.sql`, `20260101000011_lifelock_live_steps.sql`, `20260101000012_lifelock_display_names.sql` (names set in Settings → Names; either partner can name either person), `20260101000013_lifelock_task_xp.sql` (+5 XP per completed task to whoever did it, marking/unchecking each other's tasks, kudos sizes 3/10/25 XP) `20260101000014_lifelock_pet_switch_tomorrow.sql` (switching eggs mid-quest takes effect the next day) and `20260101000015_lifelock_counts_and_pet_names.sql` (−/+ counts for several-times-a-week tasks, pet names), then `20260101000016_lifelock_pet_showcase.sql` (pin up to 3 pets), then `20260101000017_lifelock_postpone_needs_password.sql` (moving a one-time task to a later date needs the admin password; changing its time or moving it earlier doesn't), then `20260101000018_lifelock_streak_tiers.sql` (3-of-5 streak tiers: water, steps, screen time, sleep and tasks), `20260101000019_lifelock_pet_xp.sql` (per-pet XP and levels plus `pet_level`/`species_level` unlock requirements) and `20260101000020_lifelock_profile_accent.sql` (your accent color is shared so your partner's cards use it) and `20260101000021_lifelock_sleep_counts_today.sql` (the sleep and screen time you log in the morning check-in count toward that day's 5 goals) and `20260101000022_lifelock_profile_picture.sql` (profile pictures: an egg until you pick a hatched pet) and `20260101000023_lifelock_flat_streak_rewards.sql` (tasks must be one of the 3+ goals that keep the streak; a streak day pays a flat 5/10/15 XP and coins for 3/4/5 goals) and `20260101000024_lifelock_task_offers_and_cheers.sql` (tasks you give someone else wait for them to accept or decline; kudos sizes 0/3/10/25 XP) and `20260101000025_lifelock_admin_and_team.sql` (Admin health checks, keepalive, undo delete, team challenges, push for task requests and kudos; rerun `supabase/push/schema.sql` after it) and `20260101000026_lifelock_random_challenge.sql` (team challenge picked at random each week), then rerun `supabase/pets/species.sql` (it must run after 000019). Review any warnings; in particular, verify that the `lifelock-settle` cron job exists and actually runs. Applying the files creates database objects and is intended for a new project; do not blindly rerun them.
4. As database owner, add the two approved Google emails to the private allowlist. For example, replace the example values **in your private admin session**, not in a committed file:

   ```sql
   insert into lifelock_private.allowlist(email)
   values (lower('first@example.test')), (lower('second@example.test'));
   ```

   To remove access, update the corresponding row to `enabled = false`. Google must report a verified email on the Google identity. Both users must sign in once before they can both be assigned to tasks.
5. Set the shared deletion password from a private, interactive terminal on a trusted computer. First ensure your database/project logging does not record bound query values. Obtain the database **owner** connection URL from Supabase; it contains a secret, so do not put it in chat, a file, or a command typed directly into shell history. In PowerShell, enter it only when prompted:

   ```powershell
   $connection = Read-Host "Database owner connection URL" -AsSecureString
   try {
     $env:LIFELOCK_DB_URL = [System.Net.NetworkCredential]::new("", $connection).Password
     npm run set-admin-password
   } finally {
     if (Test-Path Env:\LIFELOCK_DB_URL) { Remove-Item Env:\LIFELOCK_DB_URL }
     $connection.Dispose()
   }
   ```

   The password prompts hide input and use a parameterized query. Use a unique password of 12–72 UTF-8 bytes. The connection must use verified TLS; omit `sslmode` from the URL or use `sslmode=verify-full`. The connection URL is temporarily present in your terminal process environment, so use a trusted computer and remove it afterward, even if setup fails. Run the same command to rotate the password. Keep the password in the owners' chosen password manager or private location.

6. Configure the push functions, server-only keys, scheduler and public VAPID key as described in `supabase/push/SETUP.md`. Keep the private push key, scheduler secret, database password and service-role key out of the frontend and repository.

Before relying on the app, test with both actual accounts: a third Google account must be denied, owner-controlled task edits and password-protected deletion must be enforced, and both accounts should see the intended shared data. These checks require the real hosted project; the local tests cannot establish the live project's settings.

## Using the app

Four tabs sit at the bottom (Home, Tasks, Calendar, Shop); tap your initials (top right) for Settings.

- **Home**: one top card with the pet you're hatching (or your favorite pet between eggs), your level and your egg's quest, then a big 🔥 streak banner (whether today's tasks are done, progress to the next milestone), coins/XP today/freeze totals, **Stats** and **Pets** buttons, the daily check-in, goal rings (Day/Week/Month), today's checklist, rewards waiting to be enjoyed, your partner's progress and the **Rivalry** scoreboard.
- **Tasks**: Mine/Everyone, grouped into Daily, Weekly and One-time. One-time and daily tasks can have an optional time: they sort earliest-first and appear as blocks in the calendar's Week/Day schedule. Tap the circle to complete; tap ⋯ for reminder, edit, void or delete. Several-times-a-week tasks show a **− 1/3 +** counter instead: + adds a time today (you can do it twice in one day, +5 XP each) and − takes the latest one back, for your own or your partner's copy.
- **Stats** (opened from Home): summary cards for XP (you vs partner), coins, task completion, streak, screen time, sleep and steps. Tap a card to open its graph; choose 7/30/90 days; **Customize** hides or reorders cards (saved per device).
- **Shop**: spend coins on streak freezes (100), task voids (50) and custom rewards you both create. **💡 Reward ideas** (Pick dinner, Pick the movie, date night…) sit right in the shop; tap one to add it, then ⋯ to change its price. A bought reward shows under "Rewards to enjoy" until either of you marks it done. Earnings: a first perfect month is about 1,250 coins, and about 2,400 once your streak passes six weeks. **Streak milestones** add small one-time extras on the day your streak reaches 3 (+15 XP, +10 coins), 5 (+20/+15), 10 (+30/+20), 30 (+75/+50), 50 (+100/+75), 100 (+200/+150), 200 (+300/+200) and 365 days (+500/+365), then every 100 days (+300/+200); Home shows the next one. The reward form shows how many perfect days a price takes from your current streak.
- **Calendar**: **Month**, **Week**, **Day** and **List** views, filtered to **All**, **Events** or **Tasks**. Swipe or use ‹ › to move, **Today** to jump back. Rings show each day's task progress. Tap an event for details and a reminder; tap empty time in Week/Day (or **+**) to add an event or task. **⟳ Update** re-fetches every synced calendar.
- **Settings**: accent color, health goals, water, which calendars to sync, reminder defaults, name and time zone, sign-out.

### Water

In **Settings → Water**, enter weight and height (lb/ft or kg/cm). Lifelock recommends a daily goal in cups (8 fl oz) from an average of 35 mL per kg of body weight and 1,500 mL per m² of body surface area, halved because roughly half of daily water comes from food and other drinks, then clamped to 4–20 cups. You can set your own goal instead. Saving adds a daily **💧 Drink water** task assigned to you; it counts toward your streak like any daily task and can be voided. Tap its ring to log water: quick-add ¼, ½, 1, 2 or 4 cups, add a custom amount (e.g. `1/2`, `1.5`), or set the day's total at once. The task checks itself off when you reach the goal. Your partner sees your goal and progress but never your weight or height. This is a general guide, not medical advice.

### Goals

In **Settings → Goals** each person sets one daily target for **water** (cups), **screen time** (a limit), **sleep** and **steps**. The first value is free to choose; changing it afterwards needs the admin password. Rewards:

- **Daily**: +10 XP for each goal hit (screen time at or under the limit).
- **Weekly** (Mon–Sun): the target is the daily goal × 7. A bonus only pays for a week or month the goal covered from its first day; a goal set mid-period shows "bonus starts next week/month". Water, sleep and steps pay as soon as the week's total reaches it; screen time pays once every day is logged and the total stays within the limit. +50 XP and 25 coins.
- **Monthly**: same rule over the calendar month. +200 XP and 100 coins.

Days before a goal was first set don't count toward its week or month. A correction that undoes a goal takes the reward back (coins only down to zero), and re-earning never pays twice. Partners can see each other's goals, logged numbers and bonuses. Because the check-in logs yesterday, on the first day of a week or month the Week/Month rings for screen time and sleep show the previous period, labeled "(last week)" / "(last month)". Steps and water count today live. The old monthly step goal (`step_goals`) is carried over once and no longer used.

### Pets

Open **Pets** on Home for the compendium (about 50 species, Common to Mythic). Each species shows its **unlock** requirements (level and lifetime achievements) and three **tiers** — Baby (hatches the egg), Grown and Legendary — with every criterion visible up front. Every pet is **tagged** by what its quest needs (💧 Water, 👟 Steps, 😴 Sleep, 📱 Screen time, ✅ Tasks, 📝 Check-ins, 🔥 Streak, 🎯 All goals), and pets with time-based goals carry an orange **⏱ Timed** badge. Tap tags (and **Available**) above the grid to filter down to pets you want to work on.

Pick an unlocked egg to start raising it. Two kinds of requirements:

- **Counted** (cups, steps, tasks, check-ins, goal days): only what you log while raising that pet counts, and it's **saved** if you switch to another egg and come back. Each day belongs to one pet — switching hands today to the new egg — so the same cups can't raise two pets.
- **⏱ Timed** (all goals for N weeks/months, perfect months, streaks): measured in the egg's **own** weeks and months, starting the day you pick it (e.g. picked Jan 15 → quest month 1 is Jan 15–Feb 14). A calendar week or month you already finished can't be reused to hatch pet after pet, and streaks only count the days since you picked the egg. Switching eggs resets timed progress, so only switching away from a pet with timed goals asks **"Are you sure?"**.

A pet keeps any stage it reached; a Legendary pet is complete. Star any hatched pet as your **favorite**: it shows on Home between eggs. Your **profile picture** is an egg 🥚 until you pick a pet in Settings → Profile picture; every pet you hatch unlocks there, and grown pets get a ⭐ badge and legendary ones a 👑. Tap anywhere on the Home pet card to open its details. A pet's stage (Egg → Baby → …) and its level (**Lv N**, from XP earned while raising it) are shown separately. **📌 Pin** up to 3 hatched pets from their page to show them off in a **Showcase** at the top of your pet collection; your partner sees it on your tab. Give any pet you've picked a name (up to 24 characters) from its page; it shows as e.g. "Mochi the Cat" for both of you. Pets are bragging rights only — they give no XP or coins. Hatch/evolve toasts are shown once per device. The ⚔️ Rivalry card compares XP, goals, tasks, water, steps and days each of you hit your sleep and screen-time goals, and lists both of your daily goals side by side.

To add or change species, edit `scripts/pets-catalog.mjs`, run `npm run pets:sql`, and rerun the generated `supabase/pets/species.sql` in the SQL Editor.

The app icon is drawn in `public/icon.svg`; after editing it, run `node scripts/gen-icons.mjs` (uses local Chrome, or `CHROME_PATH`) to regenerate the PNG icons.

### Kudos

On Home, the **🎉 Kudos** card lists tasks your partner completed today or yesterday. Tap **👏 Kudos** (or **Give Partner kudos** in a task's ⋯ menu), pick **🙌 Cheer** (0 XP, just a nice word), **💛 Meaningful** (+3 XP, for something thoughtful that wasn't a big job), **👏 Put in the extra effort** (+10 XP) or **🏆 Above and beyond** (+25 XP) and add an optional note (up to 280 characters). Each completion can get one kudos from you. Your partner sees a toast and the note on their Kudos card; kudos XP counts toward Rivalry.

### Rivalry

The Rivalry card on Home compares you and your partner for this **Week** or **Month**: XP earned, goals hit, tasks completed, water and steps each score one point. Water is scored as your average share of your own daily water goal so far this period (each day counts up to 100%), so a bigger goal doesn't win automatically. Pets hatched and the all-time collection are shown too but **don't score**, since some pets are much harder to hatch than others. It also shows your partner's egg quest and a link to their pets.

### Team challenge, countdowns and weekly recap

- **🤝 Team challenge** (Home): one shared goal a week, picked at random each Monday (never the same as last week) from water, steps, sleep, tasks, streak, screen time and perfect days. Only finished days count. When you've both made it, each of you claims +25 XP and 25 coins (claimable for about 3 weeks).
- **🎂 Coming up** (Home): birthdays and anniversaries from your synced calendars in the next 28 days, with a gift reminder inside 2 weeks. Tap one to hide it as **Not a birthday** (also drops the 🎂 in the calendar), **Duplicate** or **Not relevant**; **Hidden (n)** lets you show it again. Hiding is per device and matches the title, so yearly repeats stay hidden.
- **🏆 Weekly & monthly recaps** (Home): last week's (or this week's on Sunday) and last month's XP, coins, goals, tasks, best day, pets hatched and winner stay at the top until you tap **Got it**, then move to **📜 Activity** at the bottom of Home (last 12 weeks and 2 months). A push arrives Sunday 7 PM if **Weekly recap** notifications are on.
- **📜 Activity** (Home, bottom): a day-by-day log of XP and coins — tasks, goals, streak rewards and milestones, kudos, purchases and hatches.

Every notification type (including **Task requests & replies** and **Kudos & cheers**) can be switched off in **Settings → Notifications**. Completing, unchecking, count changes and deleting a task show an **Undo** toast (deleted tasks can be restored for 15 minutes).

## Admin, keepalive and backups

**Settings → Admin** shows the database and push-schema versions, whether the schedulers exist and when the last keepalive ping arrived, and has **Download backup (JSON)** for a quick copy of everything your account can read. **Error log** lists app crashes and load failures on that device (the last 30; nothing is sent anywhere) with **Copy** and **Clear**. If the database is behind the app, a banner at the top of the app links there.

- **Keepalive**: `.github/workflows/keepalive.yml` pings Supabase every 3 days so the free project isn't paused. It uses the existing `VITE_SUPABASE_URL`/`VITE_SUPABASE_ANON_KEY` repository variables; nothing to set up.
- **Weekly encrypted backups** (optional): `.github/workflows/backup.yml` runs `pg_dump` every Sunday and uploads an encrypted artifact (kept 90 days). Add two repository **secrets**: `SUPABASE_DB_URL` (Supabase → Connect → Session pooler connection string, with your database password) and `BACKUP_PASSPHRASE` (any long passphrase; store it somewhere safe). Without them the workflow just skips. To restore: download the artifact, then `gpg -d lifelock-*.sql.gz.gpg | gunzip > backup.sql`.

## Daily health check-in

The **Daily check-in** (button on Home) asks each person to log **yesterday's** numbers from their iPhone, which web apps cannot read automatically:

- **Screen time** (Settings → Screen Time → See All Activity → Day)
- **Sleep** (Health → Sleep)
- **Steps** (Health → Steps) — confirms the count you tracked live yesterday, or enter it if you didn't
- **Water** (only when you have a water goal) — confirms yesterday's cups; fix the number if you forgot to log some

Each number is scored against your goal (see **Goals** above): +10 XP per goal hit, plus any weekly/monthly bonus it completes. Only yesterday can be logged, and each number is final once submitted. Confirming water or steps in the check-in updates the XP and goal bonuses but doesn't tick yesterday's water/steps task, so log during the day to keep your streak. Numbers you never confirm simply stand as tracked. The numbers are self-reported and visible to both partners.

### Live steps

Once you set a steps goal, Lifelock adds a daily **👟 Walk your steps** task assigned to you (delete it if you don't want it; it won't come back). Tap its ring, or the Steps ring on Home, to update today's steps throughout the day: quick-add 500–5,000, add a custom amount, or set the total you see in Health. It checks itself off when you reach the goal and, like water, counts toward your streak. The Steps rings show today's running total.

To fix a typo, use **Fix a mistake** on the check-in card. It needs the shared admin password (the same one used for deleting tasks, with the same lockout after repeated wrong attempts), works on your own check-ins from the last 7 days, and can change only numbers that were already logged. XP is recalculated from the corrected numbers, so it can go down; the difference is applied on the day of the correction. A level-up already earned is not taken back.

## Google Calendar

Enable the Google Calendar API in the Google Cloud project and configure a web OAuth client. Add the deployed origin (and local development origin) to its authorized JavaScript origins. Configure the OAuth consent screen and add the two accounts as test users if the app is in testing mode. Google may display an unverified-app warning and may require verification before broader publication.

Google sign-in establishes identity; Calendar access is separately requested when a user connects. The app requests `calendar.calendarlist.readonly` (to list calendars) and `calendar.events` (to read events and add new ones); add both scopes to the OAuth consent screen. The events scope can technically access events on calendars available to that Google account, but the app saves only the calendars the users select and only adds events to those. Both authorized app users can see all saved events.

**Choosing calendars** happens in **Settings → Calendars → Choose calendars**: tick any of your Google calendars (your own, shared ones, Birthdays, holidays; up to 20) and tap **Save & sync**. Each person can add calendars from their own Google account, and the list shows who synced each one. **Remove** stops showing a calendar in Lifelock without touching Google.

**Updating**: tap **⟳ Update** on the Calendar tab (or **Sync now** in Settings). It re-fetches every synced calendar your Google account can see; calendars only your partner's account can see are updated when they tap Update. While the app is open and connected, it also updates about every 10 minutes and reloads the shared view when the app returns to the foreground.

To add an event, tap **+** (or empty time in Week/Day) → **Event in Google Calendar**, and pick one of the synced calendars your account can edit (needs **Make changes to events** permission). All-day events can repeat yearly for birthdays and anniversaries (turned on automatically when the title contains "birthday"); timed events use the device's time zone. The app creates the event in Google Calendar and then updates, so it appears for both users and gets reminders. Edit or delete events in Google Calendar itself.

The browser holds the calendar access token only in memory. Each sync replaces that calendar's saved events atomically and expands recurring instances for roughly one year ahead.

### Upgrading an existing project

If your project already ran the earlier single-calendar `calendar.sql`, run these in the SQL Editor, in order: the new `supabase/calendar/calendar.sql`, then `supabase/push/schema.sql` again, then `supabase/migrations/20260101000003_lifelock_water.sql`, then `20260101000004_lifelock_goals.sql`, `20260101000005_lifelock_pets.sql` and `supabase/pets/species.sql`. Existing saved events are kept.

**Adding task times to an existing project:** run `supabase/migrations/20260101000006_lifelock_task_times.sql`, then run `supabase/push/schema.sql` again (it is safe to rerun). Until 000006 is applied, saving tasks from the new app fails. Afterwards open **Settings → Calendars → Choose calendars** and save again to add more calendars and pick up their colors.

**Notification type switches:** rerun `supabase/push/schema.sql` (safe to rerun) to add the per-type on/off columns. Until then, times still save but switching a type off shows an error.

**Per-item reminder settings:** rerun `supabase/push/schema.sql` to add `push_ensure_source`, which lets the Reminder panel on a task or event open immediately instead of waiting for the scheduler. The panel warns when the `lifelock-push` cron job (step 4 in `supabase/push/SETUP.md`) doesn't exist yet; without it, no reminders are sent.

## GitHub Pages

Create a separate GitHub repository for this folder rather than modifying the existing portfolio site. On GitHub Free, Pages from a private repository may require a paid plan; a public repository and its published static files are public. Set Pages' build source to **GitHub Actions**, and configure repository variables for the public `VITE_` values listed above. The workflow defaults to `/<repository-name>/`; set the `VITE_BASE_PATH` repository variable if deploying at a different path.

The deployment build fails if any of the four service values are missing. Enable the deployed URL in the Google and Supabase redirect/origin settings. Do not commit `.env.local` or backend credentials. External service setup and actual installation on an iPhone require the owner's participation.

### This deployment (clairexp)

The app lives at **https://clairexp.github.io/Lifelock/**.

1. Create an empty **public** repository named `Lifelock` at https://github.com/new (no README/license), then push this folder: `git push -u origin main`.
2. Repository **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. **Settings → Secrets and variables → Actions → Variables** tab → add `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_GOOGLE_CLIENT_ID` and `VITE_VAPID_PUBLIC_KEY`, copying the values from `.env.local`. These are public values; never add the service-role key, database password or VAPID private key here.
4. **Actions → Deploy app → Run workflow** (or push again). It goes live in about a minute.
5. **Supabase → Authentication → URL Configuration**: Site URL `https://clairexp.github.io/Lifelock/`, and add `https://clairexp.github.io/Lifelock/**` to Redirect URLs.
6. **Google Cloud → APIs & Services → Credentials → your web OAuth client → Authorized JavaScript origins**: add `https://clairexp.github.io`. The consent screen's App domain fields are optional while the app is in Testing mode; if you fill them, the authorized domain is `clairexp.github.io`.

On each iPhone: open the URL in **Safari**, sign in, tap **Share → Add to Home Screen**, open Lifelock from the home-screen icon, then turn on notifications in **Settings** (web push works only from the installed app, on iOS 16.4+).
