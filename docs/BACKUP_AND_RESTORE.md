# Backups, restore, export and deletion

## Layers of protection

| Layer | What | Where | Retention | Setup |
|---|---|---|---|---|
| 1. Nightly encrypted backup (**your main backup on the free plan**) | Database (app tables, users, storage index) + all files | GitHub Actions artifact in your private repo | 7 days | One-time setup below |
| 2. Supabase daily backups | Whole database | Supabase | 7 days | Only on Pro ($25/mo); not used in the $0 setup |
| 3. Manual backup to your computer | Same as layer 2 | Your laptop / personal cloud drive | You decide | `pnpm backup` |
| 4. In-app export | One user's data as JSON + CSV + files | Downloaded ZIP | — | Settings → Download my data |


## One-time setup for the nightly backup 🔑 ⏱ 10 min

1. Create a long random passphrase (e.g. `openssl rand -base64 32`) and save it in your password manager as **SLH backup passphrase**. Without it backups cannot be decrypted.
2. In Supabase → **Connect** → *Session pooler*, copy the URI and put in your database password.
3. In GitHub → repo → **Settings → Secrets and variables → Actions**:
   - Secrets: `SUPABASE_DB_URL` (step 2), `BACKUP_PASSPHRASE` (step 1), `SUPABASE_URL` (project URL), `SUPABASE_SECRET_KEY` (`sb_secret_…`).
   - Variables tab: `BACKUPS_ENABLED` = `true`.
4. **Actions → Nightly encrypted backup → Run workflow** once, and check the run uploads an artifact.

The workflow runs daily at 10:23 UTC (2:23 AM Pacific). Files are AES-256 encrypted with your passphrase before upload. Artifacts are kept 7 days to stay inside GitHub's free 500 MB; once a month, download the newest one to your computer or personal cloud drive for longer history.

## Manual backup

```bash
SUPABASE_DB_URL='postgresql://…' BACKUP_PASSPHRASE='…' \
SUPABASE_URL='https://<ref>.supabase.co' SUPABASE_SECRET_KEY='sb_secret_…' \
pnpm backup                          # writes backups/slh-<timestamp>.tar.gz.gpg
```
Needs `pg_dump` 17 and `gpg`. `backups/` is git-ignored.

## Restore drill (do this once now, then every 3 months) ⏱ 20 min

1. Create a **new, empty** Supabase project (`slh-restore-test`). The free plan allows 2 active projects, so this fits; delete it afterwards.
2. `npx supabase link --project-ref <test-ref> && npx supabase db push` so the schema, functions and policies exist.
3. Download the latest backup artifact from GitHub Actions and run:
   ```bash
   TARGET_DB_URL='postgresql://…test project…' BACKUP_PASSPHRASE='…' bash scripts/restore.sh slh-XXXX.tar.gz.gpg
   SUPABASE_URL='https://<test-ref>.supabase.co' SUPABASE_SECRET_KEY='…' node scripts/restore-storage.mjs <files dir printed by restore.sh>
   ```
4. Point a local `.env.local` at the test project, sign in, and spot-check a few fictional people and photos.
5. Delete the test project.

On the free plan, restoring production means running the same steps against the production project. (On Supabase Pro you could instead use Database → Backups → Restore.)

## In-app export

Settings → **Download my data** builds a ZIP with `data.json` (everything), one CSV per table, and your photos, voice notes and attachments (up to 200 MB of files; anything beyond is listed in `files-not-included.json`). The file is stored privately for 7 days and the download link works for 1 hour. New feature tables are included automatically as long as they follow the `account_id` rule.

API: `POST /api/v1/export`.

## Account and data deletion

Settings → **Delete account** (type `DELETE MY ACCOUNT`) permanently removes, in order: every file in the account's folders, the account row (which cascades to every table), and the login itself. API: `POST /api/v1/account/delete` with `{"confirm":"DELETE MY ACCOUNT"}`.

Deleted data can still exist in the encrypted nightly backups for up to 7 days (and in any backup you downloaded yourself), then ages out. Mention this in the privacy policy.
