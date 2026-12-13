# Project status: The Merry Little Ledger™

_A Simply Nikki creation. Updated 2026-12-13._

## Where things stand
- Release PR #7 (branch `claude/project-thread-lym4f9`) integrates PRs #1–#6 plus fixes. CI green, no conflicts, not merged.
- Restore point: `main` at `bd2294a`. Release checklist, rollback and naming rules: [docs/BETA_LAUNCH.md](docs/BETA_LAUNCH.md). Backups: [docs/BACKUP_AND_RESTORE.md](docs/BACKUP_AND_RESTORE.md).
- Nothing is deployed. No Supabase or Vercel project exists yet.

## Verified (local full stack: Postgres 16 + PostgREST + production Next.js build, 390×844 browser)
All seven sections, search, editing, reminders, pre-visit summary, questionnaires (no-account reply, duplicate guard, owner approval without overwrite, revoke), session-based auth gating, cross-account isolation, PWA manifest and icons. Typecheck, build, secret scan, 104 unit + 31 DB integration tests, 4 SQL security suites pass.

## Not yet verified
Real email sign-in, browser voice dictation, Storage (export ZIP, photos, account deletion), daily cron, nightly backup, phone install.

## Open issues
- GitHub repo is **public**; make it private (Settings → General → Danger zone → Change visibility). No secrets are committed.
- `main` has no branch protection.
- `pnpm lint` has no ESLint config (not run in CI).
- Delete the leftover `qa/combined-*` branches after merging.
