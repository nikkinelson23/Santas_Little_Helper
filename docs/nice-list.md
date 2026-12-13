# The Nice List: contact and office profiles

Individual and office profiles for The Merry Little Ledger: favorite things, preferences, important dates, conversation and visit history, categories, tags and custom fields. Only a name is required; profiles grow as relationships do. The table-by-table contract is in [nice-list-schema.md](nice-list-schema.md).

## Files

| Path | What it is |
| --- | --- |
| `supabase/migrations/20261213000100` to `000600_nice_list_*.sql` | Schema, privacy rules (RLS), search and profile functions |
| `supabase/seed/nice_list_seed.sql` | `app.nl_seed_demo(user_id)`: fictional demo data for local and staging only |
| `supabase/tests/nice_list_rls_and_search.sql` | SQL tests: privacy, validation, profiles, search |
| `scripts/nice-list-test.sh` | Rebuilds a throwaway local database and runs the SQL tests |
| `src/lib/contacts/schemas.ts` | Zod validation shared by API and forms |
| `src/server/routes/contacts-router.ts` | The API (`buildContactsRouter(auth)`, OpenAPIHono, documented in `/api/v1/openapi.json`) |
| `src/server/routes/contacts.ts` | `contacts`: the router with `requireUser`, mounted in `src/server/app.ts` |
| `src/server/routes/contacts.int.test.ts` | End-to-end API tests (real Postgres + PostgREST) |

## Privacy model

- Signed-out visitors can't read or write anything.
- People, offices and interactions are **private to the user who created them** (`visibility = 'private'`). `shared` is for future team accounts: visible to members, editable by owners and members, deletable only by the creator.
- Preferences, dates, contact methods, links, tags, groups and custom values follow their parent's visibility.
- Dietary restrictions, allergies and "things to avoid" are flagged `is_sensitive` so lock-screen previews and AI prompts can leave them out.
- Account deletion cascades from `public.accounts`; data export picks up every table with `account_id`.

## API (all under `/api/v1`, signed-in user's Supabase client)

| Method and path | Purpose |
| --- | --- |
| `GET /search?q=&type=&group=&tag=` | One search box across names, company, phones, emails, favorites, dates, history, tags, groups, custom fields. Typo tolerant. |
| `GET /people?group=&tag=&organization=&archived=` / `POST /people` | List; create (optionally with contact methods, preferences, dates, offices, groups, tags, custom fields in one call) |
| `GET/PATCH/DELETE /people/:id` | Full profile; edit (`archived: true/false`); archive, or `?permanent=true` to delete |
| `GET /organizations` / `POST /organizations` / `GET/PATCH/DELETE /organizations/:id` | Offices and businesses; the profile includes the team, each person's favorites and birthdays, a dietary summary, past and upcoming visits |
| `POST /people/:id/organizations`, `PATCH/DELETE /affiliations/:id` | Link a person to an office |
| `POST /{people,organizations}/:id/{preferences,contact-methods,dates}`, `PATCH/DELETE /{preferences,contact-methods,dates}/:id` | Edit details |
| `PUT /{people,organizations}/:id/{tags,groups}`, `PUT/DELETE .../custom-fields/:definitionId` | Labels and custom values |
| `GET/POST /interactions`, `PATCH/DELETE /interactions/:id` | Conversation and visit history, planned visits |
| `GET/POST /{groups,tags,custom-fields}`, `PATCH/DELETE .../:id`, `GET /preference-categories` | Categories (Personal, Professional, Networking, Referral partners are built in), tags, custom field definitions |

Every route uses `requireUser` and `c.var.supabase`, so RLS applies. The local demo user (Alex Rivera) gets a full fictional Nice List on `supabase db reset`.

## Running the tests

SQL tests (plain Postgres 15+, no Docker; CI runs the same files):

```bash
scripts/nice-list-test.sh
```

API tests need PostgREST pointed at that database and a user with demo data:

```bash
psql -d nice_list_test -c "create role authenticator login password 'local-test-only' noinherit; grant anon, authenticated to authenticator;
  insert into auth.users (id, email) values ('00000000-0000-4000-8000-0000000000c3','sam.fictional@example.com'), ('00000000-0000-4000-8000-0000000000d4','jo.fictional@example.com');
  select app.nl_seed_demo('00000000-0000-4000-8000-0000000000c3');"
postgrest pgrst.conf   # db-uri as authenticator, db-schemas=public, db-anon-role=anon, jwt-secret=local-test-secret-local-test-secret-123456, server-port=3999
NICE_LIST_PGRST_URL=http://localhost:3999 pnpm vitest run src/server/routes/contacts.int.test.ts
```

Without `NICE_LIST_PGRST_URL` the API tests are skipped.

## Owned elsewhere

Gifts and appreciation (Little Surprises, Making Spirits Bright), reminders and visit plans (Checking It Twice), share forms and voice notes reference these tables from their own migrations.
