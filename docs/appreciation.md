# Little Surprises and Making Spirits Bright

**Little Surprises** keeps gift ideas and the history of how you've shown appreciation.
**Making Spirits Bright** is where you log or plan thoughtful gestures. Nothing here scores people.

## What's stored

| Table | Holds |
| --- | --- |
| `gestures` | Coffee, breakfast or lunch deliveries, office treats, birthday and holiday gifts, thank-you cards, flowers, congratulations, check-ins, other. Status `planned` / `done` / `cancelled`; direction `given` / `received` (received gifts track thank-yous). Optional date, description, cost, notes, recipient response, occasion, photo, linked visit (`interaction_id`) and plan. |
| `gesture_recipients` | One or more people and/or offices per gesture. |
| `gesture_photos` | Private `photos` bucket, `{account_id}/gifts/...`, resized in the browser to 1600px JPEG before upload. |
| `gift_ideas` | Ideas per person or office (or general), with status `idea` / `planned` / `given` / `archived`. |
| `appreciation_plans` | A plan groups planned gestures for several people or offices. |
| `appreciation_budgets` | Optional: overall, per person, per office or per kind; per month, quarter, year or custom range. |
| `gift_policies` | Optional limits: max per gesture, max per recipient per year, disallowed kinds or words. `warn` shows a note; `block` asks before saving. |

All tables follow the standard RLS pattern and are included in data export automatically.

## How it helps you avoid repeats

Each gesture and idea stores normalized keywords. When you log or save something for someone, it is compared with what you've given them before (same title, very similar keywords, or the same kind of gesture for the same occasion). Matches show as a gentle note; they never block saving. Routine gestures (check-ins, thank-you cards) are not flagged.

## Suggestions

`POST /api/v1/appreciation/suggestions` suggests gestures for one person or office from **stored data only**: confirmed preferences (allergies, dietary and avoid notes are always respected; other sensitive categories are left out), upcoming important dates, past gestures, saved ideas, gift policies and the budget.

- **Without AI (the default, free):** suggestions come from saved gift ideas, "likes" that map to a gesture (coffee order, flowers, treats, restaurants) and upcoming dates. The response says `source: "rules"`.
- **With AI (optional):** if an Anthropic key is configured and AI is on in Settings, Claude proposes ideas. Each must cite the stored records it's based on; anything that cites nothing real is dropped, and repeats, policy limits and budget are re-checked in code. The quota check and usage logging run on every call.

## API

All routes are under `/api/v1/appreciation` and documented in `/api/v1/openapi.json`. Amounts are integer cents.
`/capabilities` reports what's connected (AI, contacts, reminders, photo storage) so the UI never implies an integration works when it doesn't.

## Integration points

- **The Nice List:** names, preferences, important dates and office staff are read from `people`, `organizations`, `preferences`, `important_dates`, `affiliations`.
- **Checking It Twice:** pass a `ReminderSink` to `appreciationRouter({ reminders })` to create reminders for planned gifts and thank-yous owed. Until wired, reminders report `not_connected`.
- **Briefings:** `/people/{id}/summary` and `/organizations/{id}/summary` return recent and planned gestures and open ideas.

## Tests

- `pnpm test` runs the unit tests (repeat detection, policies, budgets, spending, CSV safety).
- `supabase/tests/rls_isolation.sql` covers isolation for these tables (CI database job).
- End-to-end tests run through PostgREST and RLS locally: `EXTRA_MIGRATIONS_DIR=... POSTGREST_BIN=... test/appreciation/setup-db.sh && SLH_IT=1 pnpm test`.
