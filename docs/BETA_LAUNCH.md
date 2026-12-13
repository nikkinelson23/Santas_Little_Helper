# Version 1.0 private beta: launch checklist

The Merry Little Ledger™ · *Making a list. Making someone's day.* · A Simply Nikki creation

## Status

| Area | Verified locally* | Verified on a deployed build |
|---|---|---|
| Sign-in (6-digit email code) | Session handling only (no email sender locally) | Not yet |
| The Nice List: people, offices, search, history | Yes | Not yet |
| Favorite Things: preferences, birthdays, anniversaries | Yes | Not yet |
| The Little Ledger: typed notes → review → save (free mode) | Yes | Not yet |
| Voice dictation (browser) | Not testable headless | Not yet |
| Little Surprises: ideas, history, upcoming occasions | Yes | Not yet |
| Checking It Twice: reminders, follow-ups, visits, pre-visit summary | Yes | Not yet |
| Making Spirits Bright: gestures | Yes | Not yet |
| Questionnaires: link, QR, no-account reply, review, duplicate guard, revoke | Yes | Not yet |
| The Workshop: export ZIP, account deletion | No (needs Supabase Storage) | Not yet |
| Data isolation between accounts | Yes (SQL tests + API checks) | Not yet |
| PWA manifest, name, icon | Yes | Install on a phone not yet tested |
| Daily reminder cron, nightly GitHub backup | No | Not yet |

\*Local = Postgres 16 with every migration, PostgREST, and the production Next.js build, driven by a mobile-size browser.

## Before you use it (≈ 30 minutes, all free tiers)

1. Merge the release PR into `main` (it replaces PRs 1–6).
2. Follow [SETUP.md](SETUP.md) steps 1, 3 and 4: create the Supabase project `merry-little-ledger` and the Vercel project, paste the env vars, run `npx supabase db push`, set the Magic Link email template.
3. Turn on the nightly backup ([BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md)), then do the restore drill once.
4. On your phone: open the Vercel URL, Add to Home Screen, sign in, and walk the [QA plan](https://claude.ai/artifact/K54xkBqvLrLnmRKxQRMGvP). Mark each workflow only after it works on the deployed build.
5. Sign in with a second email in a private window and confirm it sees nothing of yours.

## Git checkpoints and rollback

- **Pre-beta checkpoint:** `main` at commit `bd2294a` (before the release merge). Restore code with `git checkout bd2294a`, or in Vercel: Deployments → pick an older deployment → **Promote to Production** (instant, no rebuild).
- **Release candidate:** the head of branch `claude/project-thread-lym4f9`. After merging, create the tag in GitHub: Releases → **Draft a new release** → tag `v1.0.0-beta.1` on `main` → mark as pre-release. (Tags couldn't be pushed from the build environment.)
- **Database:** migrations only add tables and columns. To return data to an earlier point, restore the nightly backup into a fresh Supabase project with `scripts/restore.sh` (see BACKUP_AND_RESTORE.md), then point Vercel's env vars at it.

## Naming

User-facing branding is The Merry Little Ledger. Database tables, storage buckets, the repository name, backup file prefixes (`slh-…`) and the export format id (`santas-little-helper-export`) keep their original names on purpose so existing data, backups and restores keep working.
