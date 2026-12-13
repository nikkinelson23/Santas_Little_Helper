# The Merry Little Ledger

*Making a list. Making someone's day.*

A simple, standalone digital little black book for thoughtful people: remember the little things that mean the big things. Installable as a phone app (PWA), private by default, and independent of any CRM.

**Stack:** Next.js 16 (App Router, TypeScript) on Vercel · Supabase (Postgres with row-level security, Auth, Storage) · Claude API called only from the server.

| Doc | What it covers |
|---|---|
| [docs/SETUP.md](docs/SETUP.md) | Accounts to create, keys to paste, first deploy, installing on your phone |
| [docs/SECURITY.md](docs/SECURITY.md) | How data isolation, auth, storage and secrets work |
| [docs/BETA_LAUNCH.md](docs/BETA_LAUNCH.md) | **Start here:** private beta checklist, what is verified, rollback |
| [docs/BACKUP_AND_RESTORE.md](docs/BACKUP_AND_RESTORE.md) | Backups, restore drill, export, account deletion |
| [docs/COSTS.md](docs/COSTS.md) | Monthly operating costs |
| [docs/API.md](docs/API.md) | REST API and the optional CRM integration path |
| [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md) | Product principles and code conventions for every feature |

## Local development

```bash
pnpm install
cp .env.example .env.local        # fill in from docs/SETUP.md (or local Supabase values)
pnpm db:start                     # local Supabase (needs Docker)
pnpm db:reset                     # apply migrations + fictional seed users
pnpm dev                          # http://localhost:3000
```

Checks: `pnpm typecheck`, `pnpm build`, `pnpm check:secrets`, and the RLS isolation test (`supabase/tests/rls_isolation.sql`, run in CI).

Fictional demo data only. Never commit real contacts or `.env` files.
