# Setup and deployment

Everything below uses **your personal accounts, personal email and personal payment card**. Never use an employer's GitHub organization, Vercel team, Supabase organization, Google account or API keys.

Legend: 🔑 = needs your account access or approval · 📋 = paste a value · ⏱ = approximate time.

## What you will create

Everything required is **free** (no credit card). See [COSTS.md](COSTS.md).

| # | Account / resource | Plan | Status |
|---|---|---|---|
| 1 | GitHub private repo `nikkinelson23/santas_little_helper` | Free | ✅ done |
| 2 | Supabase project | Free | to do |
| 3 | Vercel project | Hobby (free) | to do |
| 4 | Nightly backup secrets in GitHub | Free | to do |
| – | Anthropic API key (AI features) | Optional, paid | skip |
| – | Deepgram key (server transcription) | Optional | skip; phone dictation is used instead |
| – | Resend (email sender) | Optional, free tier | skip for now |

## 1. Supabase 🔑 ⏱ 10 min

1. Sign in at supabase.com with your personal GitHub or email. Create an **organization** with your name (not an employer's).
2. **New project**: name `merry-little-ledger`, generate a strong database password and save it in your password manager, region closest to you (e.g. *West US (Oregon)* or *East US*).
3. **Authentication → Sign In / Providers → Email**: enabled. Leave *Confirm email* on. Leave phone off.
4. **Authentication → Email Templates → Magic Link**: replace the body with the contents of [`supabase/templates/magic_link.html`](../supabase/templates/magic_link.html) and set the subject to `Your Merry Little Ledger sign-in code`. This makes the email show a 6-digit code, which is what lets you sign in inside the installed iPhone app.
   Note: Supabase now only lets you edit email templates after you set up custom SMTP (e.g. Resend's free tier). Until then the default email has a sign-in **link** but no code. The link works in the same browser you requested it from (the app accepts both link styles at `/auth/confirm`); signing in inside the installed iPhone app needs the code, so set up SMTP and this template before you install it on your phone.
5. **Authentication → URL Configuration**: Site URL = your Vercel URL (step 3, e.g. `https://merry-little-ledger.vercel.app`). Add redirect URL `https://<your-vercel-url>/auth/confirm` and `http://localhost:3000/auth/confirm`.
6. **Authentication → Multi-Factor**: enable TOTP (authenticator app) for later.
   Free plan note: there are no automatic backups and the project pauses after 7 idle days. The nightly GitHub backup (step 4) and the app's daily cron cover both.
7. **Project Settings → API Keys**: copy the **Publishable key** (`sb_publishable_…`) and create/copy a **Secret key** (`sb_secret_…`). Copy the **Project URL** from Project Settings → Data API.
8. Apply the database migrations (from your computer, once):
   ```bash
   pnpm install
   npx supabase login                       # opens browser, personal account
   npx supabase link --project-ref <your-project-ref>
   npx supabase db push                     # applies supabase/migrations/*
   ```
   Re-run `npx supabase db push` whenever a merged PR adds a migration. (Later this can be automated in CI with a `SUPABASE_ACCESS_TOKEN` secret.)

## 2. AI keys: skip (optional, paid)

The app runs fully without AI. Voice notes use your phone's built-in dictation, and you confirm details yourself. If you ever want AI-organized notes and briefings, create a key at console.anthropic.com (set a monthly spend limit), add it as `ANTHROPIC_API_KEY` in Vercel and redeploy. Never paste keys into chat, code or GitHub.

## 3. Vercel 🔑 ⏱ 10 min

1. Sign in at vercel.com with your **personal** GitHub. Use your personal Hobby team.
2. **Add New → Project → Import** `santas_little_helper`. Framework is detected as Next.js. Leave build settings as they are.
3. Before the first deploy, open **Environment Variables** and add (📋):

| Name | Value | Environments |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase Project URL | Production, Preview, Development |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_…` | all |
| `NEXT_PUBLIC_SITE_URL` | `https://<your-vercel-url>` | Production |
| `SUPABASE_SECRET_KEY` | `sb_secret_…` — mark **Sensitive** | Production only |
| `CRON_SECRET` | output of `openssl rand -hex 32` — **Sensitive** | Production only |
| `SHARE_TOKEN_KEY` | output of `openssl rand -base64 32` — **Sensitive** (questionnaire links stop working if this changes) | Production only |
| `IP_HASH_SECRET` | output of `openssl rand -hex 32` — **Sensitive** | Production only |

   Leave `ANTHROPIC_API_KEY`, `DEEPGRAM_API_KEY`, `TURNSTILE_*` and `RESEND_API_KEY` empty to stay at $0. Everything works without them (typed notes, browser dictation, rule-based organizing).

   Secrets only on *Production* means preview deployments (pull requests) can't touch real data or spend AI credit.
4. **Deploy**. Then copy the production URL back into Supabase step 1.5.
5. **Settings → Deployment Protection**: keep *Vercel Authentication* on for **Preview** deployments.
6. Optional custom domain: **Settings → Domains**. Update `NEXT_PUBLIC_SITE_URL` and the Supabase URLs to match.

## 4. GitHub settings and nightly backup 🔑 ⏱ 10 min

- **Settings → Secrets and variables → Actions**: add the 4 backup secrets and the `BACKUPS_ENABLED` variable as described in [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md). On the free Supabase plan this is your only automatic backup, so don't skip it.
- **Settings → Branches → Add rule** for `main`: require a pull request and the *CI* checks.
- **Settings → Code security**: turn on secret scanning and push protection, and Dependabot alerts.

Sign-in emails come from Supabase's built-in sender, which is free but allows only a few emails per hour. That's fine for you alone. If you later invite others, connect Resend's free tier under Supabase **Authentication → Emails → SMTP Settings**.

## 5. Install on your phone ⏱ 1 min

- **iPhone (Safari):** open your Vercel URL → Share → **Add to Home Screen** → open it from the Home Screen → sign in with the 6-digit email code.
- **Android (Chrome):** open the URL → menu → **Install app**.

## 6. Verify the deployment

- `https://<url>/api/v1/health` returns `{"ok":true}`.
- Sign in, open More → The Workshop, press **Download my data**: a ZIP downloads.
- Sign in from a second email in a private window: neither account can see the other's data (CI also tests this on every PR).

## Local development

```bash
cp .env.example .env.local
pnpm db:start && pnpm db:reset    # local Supabase in Docker, seeds two fictional users
pnpm dev
```
Local sign-in emails appear in Mailpit at http://127.0.0.1:54324.
