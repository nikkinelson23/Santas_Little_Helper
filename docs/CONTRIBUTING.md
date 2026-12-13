# Contributing: product principles and conventions

## Product principles (from the owner)

- A simple, standalone little black book for thoughtful people. **Remember the little things that mean the big things.**
- Sections: **The Nice List** (people and office profiles, favorite things, preferences, important dates), **The Little Ledger** (typed or dictated notes; AI suggests updates, the user approves), **Little Surprises** (gift ideas, appreciation history), **Checking It Twice** (gentle reminders, follow-ups, pre-visit briefings), **Making Spirits Bright** (thoughtful gestures), and **favorite-things questionnaires** via secure links and QR codes (no app needed for recipients).
- Mobile first, minimal typing, privacy first, genuine human connection.
- **Never build:** a Naughty List, Coal Vault, sales pipelines, deal stages, relationship scoring, or complicated reporting.
- Works fully on its own. CRM integration is optional and lives behind the public API and `external_links`.
- Fictional demo data only (e.g. Brightwater Dental, Priya Raman, Juniper Lane Studio, Jordan Avery, Marcus Lee, Dana Okafor).
- Brand: Evergreen `#234638`, muted cranberry `#93434D`, warm cream `#F7F0E3`, antique gold `#B79A5D`. Tokens live at the top of `src/app/globals.css`.

## Repository layout

```
src/app/(app)/<feature>/     signed-in screens (shell + auth check in (app)/layout.tsx)
src/app/f/[token]/           public share-form pages (no login)
src/app/api/v1/[[...route]]  mounts the Hono API (src/server/app.ts)
src/server/routes/<feature>.ts  feature API routers
src/server/ai/               all AI calls (server-only)
src/features/<feature>/      feature domain logic and services
src/lib/                     shared helpers and Supabase clients
supabase/migrations/         SQL migrations (timestamped)
supabase/tests/              RLS isolation tests
```

## Database rules (required for every table)

```sql
create table public.example (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null default app.current_account_id()
              references public.accounts(id) on delete cascade,
  -- ...
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index on public.example (account_id);
alter table public.example enable row level security;
create policy "members read"    on public.example for select to authenticated using (app.is_account_member(account_id));
create policy "writers insert"  on public.example for insert to authenticated with check (app.can_write(account_id));
create policy "writers update"  on public.example for update to authenticated using (app.can_write(account_id)) with check (app.can_write(account_id));
create policy "writers delete"  on public.example for delete to authenticated using (app.can_write(account_id));
revoke all on public.example from anon;
create trigger set_updated_at before update on public.example for each row execute function app.set_updated_at();
```

Why it matters: `account_id` + `on delete cascade` is what makes **export** (auto-discovers tables with `account_id`) and **account deletion** (cascades from `accounts`) complete. Add isolation checks for your table to `supabase/tests/rls_isolation.sql`.

Name migrations `YYYYMMDDHHMMSS_<feature>_<what>.sql`, later than existing ones. Never edit a migration that has run in production; add a new one.

Public/anonymous writes (share forms) go through a `security definer` function or a server route that validates the token. Never add a broad `anon` policy.

## API rules

- Feature routers are `OpenAPIHono<AppEnv>` with `middleware: [requireUser] as const` on each `createRoute` (not `app.use('*')`, which would also block public routes). Mount them in `src/server/app.ts`.
- Use `c.var.supabase` (runs as the user, RLS applies). `createAdminClient()` bypasses RLS: only for deletion, cron and backups, always scoped to an account id you verified first.

## Secrets and AI

- **The app must work fully at $0 with no AI key.** Check `aiAvailable()` (server) or `ai_available` from `GET /api/v1/me` (client) and hide AI features when false. Voice capture falls back to browser dictation (Web Speech API) when `transcription_available` is false; typed notes always work.

- Only `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` and `NEXT_PUBLIC_SITE_URL` may be public. Everything else is server-only and read via `src/lib/env.server.ts`.
- AI calls only from `src/server/ai/*` (`import 'server-only'`). Call `assertAiQuota()` before and `recordAiUsage()` after each model call. The AI suggests; the user confirms before any profile changes.

## Storage

Private buckets `photos`, `voice-notes`, `attachments`. Object keys must start with `{account_id}/`. Use `/api/v1/files/upload-url` and `/api/v1/files/view-url` (signed, short-lived). Never make a bucket public.

## Before you merge

`pnpm typecheck && pnpm build && pnpm check:secrets` and the CI database job must pass.
