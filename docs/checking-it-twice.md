# Checking It Twice

Gentle reminders, follow-ups, visit planning and a daily briefing. Fictional data only.

## Where things live (Next.js + Hono + Supabase layout)

| Path | What |
|---|---|
| `src/features/checking-it-twice/domain/` | Pure logic, no I/O: dates, frequencies, reminder engine, views, actions, visit planner, briefing, notifications, integration seams |
| `src/features/checking-it-twice/service.ts` | Wires domain to storage; what routes, cron and sibling features call |
| `src/features/checking-it-twice/repo/` | Storage port, Supabase implementation, in-memory repo for tests |
| `src/features/checking-it-twice/routes.ts`, `server.ts` | OpenAPI router (`buildRemindersRouter`) and `remindersFor(supabase)` for other features |
| `src/server/routes/reminders.ts` | Mounts the router with `requireUser`, plus the daily `/cron/reminders` job |
| `src/app/(app)/today`, `src/app/(app)/visits` | Today screen (four views, Done / Tomorrow / Next week / Not needed) and visit planning screens |
| `supabase/migrations/20261213000900_checking_it_twice_reminders.sql` | Tables, RLS, integrity triggers |
| `supabase/tests/checking_it_twice_rls.sql` | RLS/integrity checks (included from `rls_isolation.sql`) |
| `src/features/checking-it-twice/__tests__/` | Unit, service and HTTP tests; `supabase.int.test.ts` runs against Postgres + PostgREST when `SLH_PGRST_URL`, `SLH_JWT_SECRET`, `SLH_PSQL` are set |

## Reminder types

| Need | Kind | Where it comes from |
|---|---|---|
| Birthdays | `birthday` | Engine, from `important_dates` (kind birthday) |
| Anniversaries | `anniversary` | Engine, from `important_dates` (anniversary / work / office) |
| Important personal occasions | `occasion` | Engine, from `important_dates` custom, yearly or one-off |
| Scheduled office visits | `office_visit` | Created per stop when a visit plan is made |
| Promised follow-ups | `follow_up` | Typed in, or from voice notes (`source: voice`) |
| Thank-you messages | `thank_you` | Appreciation feature, or typed in |
| Planned gifts | `planned_gift` | Appreciation/gift feature |
| Not connected recently | `reconnect` | Engine, from follow-up frequency + last interaction |
| Recurring check-ins | `check_in` | Engine, from a check-in rule (daily/weekly/monthly) |

**Follow-up frequency**: one default, then per office, then per person; most specific wins. Pause any of them. Offices only get their own "reconnect" from an explicit office frequency, and any interaction with someone who works there counts.

**Engine guarantees**: idempotent (unique `dedupe_key`), never resurrects completed/dismissed, never overwrites a customized or rescheduled reminder, resolves on its own when the source goes away (archived person, kind turned off, newer interaction logged). Run it from a daily cron and after relevant edits.

## Views

Today (anything due today or earlier, plus lead-time heads-ups like a birthday 7 days out), This Week (tomorrow to end of week), This Month (rest of month), Upcoming (to 90 days). They don't overlap. Wording is gentle: past-due items are "carried over", never scored.

## Actions

Complete (a reconnect, check-in or visit also logs an interaction), reschedule (date/time or snooze: later today, tomorrow, this weekend, next week, in a month; original date kept), dismiss (with optional reason), reopen, customize (title, notes, lead time, priority, time). Every action is recorded in `reminder_events`.

## Visit planning

Pick several offices for a day. Each stop gets: people to see (with why), items to bring (planned/bought gifts, thank-you cards), coffee and food orders (missing ones flagged with a nudge to send the preference form, never guessed), conversation topics, outstanding follow-ups, upcoming occasions (incl. belated). Check off, remove or add items; state is saved. Optional stop order by straight-line distance, labelled as an estimate, not a route.

## Daily briefing

Costs nothing by default: with no AI configured it shows a plain briefing built straight from your records. Facts are built from stored reminders and today's visit plan, each tied to a source row. The shared `LlmClient.generateJson` (task `briefing`) may only rephrase them and must cite fact ids; lines citing unknown or no facts are dropped. No facts means no AI call. AI off or failing means a plain list from the same facts.

## Integrations (none connected)

`google_calendar`, `outlook_calendar`, `web_push`, `route_planning` all report `not_connected`. Only `verified` (a live server-side test passed) is usable; calls otherwise throw `IntegrationNotConnectedError` (HTTP 409). Clients can't write integration status. Calendar mappings will use core `external_links`. Tokens go in Supabase Vault, never in tables.

## API (`/api/v1`)

`GET reminders/views` · `POST reminders` · `POST reminders/sourced` · `POST reminders/sourced/resolve` · `POST reminders/refresh` · `POST reminders/:id/{complete,reschedule,dismiss,reopen}` · `PATCH reminders/:id` · `GET reminders/:id/history` · `GET|PUT follow-up-policies` · `DELETE follow-up-policies/:id` · `GET|PUT check-in-rules` · `GET|POST visit-plans` · `GET|PATCH visit-plans/:id` · `PATCH|POST visit-plans/:id/checklist` · `POST visit-plans/:id/suggest-order` · `GET briefings/daily` · `GET notifications/planned` · `GET integrations`

## For sibling features

- Appreciation/gifts and voice notes: call `upsertSourcedReminder({kind, title, dueOn, contactId?, officeId?, source, sourceId})`; idempotent on (source, kind, sourceId). Call `resolveSourcedReminder` when done.
- `upcomingOccasions(contacts, occasions, from, days)` is exported for gift suggestions.

## Still to do

1. Plug the shared AI client into `remindersFor(..., { llm })` once it lands, gated on `ai_available`, `assertAiQuota` and `recordAiUsage`. Until then briefings are plain and free.
2. Screens for frequencies, check-in rules, customizing a reminder and adding a follow-up (API exists).
3. Web Push (free, VAPID): subscription table + sender, then flip `web_push` to verified only after a real device test.
4. Calendar and route integrations, each only with a passing live `verify()` and tests.
