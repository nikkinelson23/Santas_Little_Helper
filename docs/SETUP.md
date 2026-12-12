# Setup and deployment

Everything below uses **your personal accounts, personal email and personal payment card**. Never use an employer's GitHub organization, Vercel team, Supabase organization, Google account or API keys.

Legend: 🔑 = needs your account access or approval · 📋 = paste a value · ⏱ = approximate time.

## What you will create

| # | Account / resource | Plan to start | Status |
|---|---|---|---|
| 1 | GitHub private repo `nikkinelson23/Santas_Little_Helper` | Free | ✅ done |
| 2 | Supabase project | Free to test, **Pro ($25/mo) before real data** (daily backups, no pausing) | to do |
| 3 | Vercel project | Hobby (free, personal non-commercial use) | to do |
| 4 | Anthropic API key (Claude) | Pay as you go | to do |
| 5 | Deepgram API key (voice transcription) | Pay as you go ($200 free credit at sign-up) | to do |
| 6 | Email sender for sign-in codes (Resend recommended) | Free tier | to do before inviting anyone |
| 7 | Domain (optional) | ~$10-20/yr | optional |

## 1. Supabase 🔑 ⏱ 10 min

1. Sign in at supabase.com with your personal GitHub or email. Create an **organization** with your name (not an employer's).
2. **New project**: name `santas-little-helper`, generate a strong database password and save it in your password manager, region closest to you (e.g. *West US (Oregon)* or *East US*).
3. **Authentication → Sign In / Providers → Email**: enabled. Leave *Confirm email* on. Leave phone off.
4. **Authentication → Email Templates → Magic Link**: replace the body with the contents of [`supabase/templates/magic_link.html`](../supabase/templates/magic_link.html) and set the subject to `Your Santa's Little Helper sign-in code`. This makes the email show a 6-digit code, which is what lets you sign in inside the installed iPhone app.
5. **Authentication → URL Configuration**: Site URL = your Vercel URL (step 3, e.g. `https://santas-little-helper.vercel.app`). Add redirect URL `https://<your-vercel-url>/auth/confirm` and `http://localhost:3000/auth/confirm`.
6. **Authentication → Multi-Factor**: enable TOTP (authenticator app) for later.
7. **Project Settings → API Keys**: copy the **Publishable key** (`sb_publishable_…`) and create/copy a **Secret key** (`sb_secret_…`). Copy the **Project URL** from Project Settings → Data API.
8. Apply the database migrations (from your computer, once):
   ```bash
   pnpm install
   npx supabase login                       # opens browser, personal account
   npx supabase link --project-ref <your-project-ref>
   npx supabase db push                     # applies supabase/migrations/*
   ```
   Re-run `npx supabase db push` whenever a merged PR adds a migration. (Later this can be automated in CI with a `SUPABASE_ACCESS_TOKEN` secret.)

## 2. Anthropic and Deepgram keys 🔑 ⏱ 5 min

- console.anthropic.com → personal account → **Billing**: add a card and a **monthly spend limit** (e.g. $20) → **API Keys** → create `slh-production`.
- console.deepgram.com → personal account → create an API key with *Member* scope, name `slh-production`.

Keep both only in your password manager and Vercel. Never paste them into chat, code, GitHub issues or the browser.

## 3. Vercel 🔑 ⏱ 10 min

1. Sign in at vercel.com with your **personal** GitHub. Use your personal Hobby team.
2. **Add New → Project → Import** `Santas_Little_Helper`. Framework is detected as Next.js. Leave build settings as they are.
3. Before the first deploy, open **Environment Variables** and add (📋):

| Name | Value | Environments |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase Project URL | Production, Preview, Development |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_…` | all |
| `NEXT_PUBLIC_SITE_URL` | `https://<your-vercel-url>` | Production |
| `SUPABASE_SECRET_KEY` | `sb_secret_…` — mark **Sensitive** | Production only |
| `ANTHROPIC_API_KEY` | `sk-ant-…` — **Sensitive** | Production only |
| `DEEPGRAM_API_KEY` | Deepgram key — **Sensitive** | Production only |
| `CRON_SECRET` | output of `openssl rand -hex 32` — **Sensitive** | Production only |
| `AI_DAILY_CALL_LIMIT` | `200` | Production |

   Secrets only on *Production* means preview deployments (pull requests) can't touch real data or spend AI credit.
4. **Deploy**. Then copy the production URL back into Supabase step 1.5.
5. **Settings → Deployment Protection**: keep *Vercel Authentication* on for **Preview** deployments.
6. Optional custom domain: **Settings → Domains**. Update `NEXT_PUBLIC_SITE_URL` and the Supabase URLs to match.

## 4. Email sending (before anyone but you signs in) 🔑 ⏱ 15 min

Supabase's built-in email sender is for testing and is heavily rate-limited. For reliable sign-in codes: create a free Resend account, verify your domain, then in Supabase **Authentication → Emails → SMTP Settings** enter Resend's SMTP host, port, user `resend` and your Resend API key as the password.

## 5. GitHub settings 🔑 ⏱ 5 min

- **Settings → Branches → Add rule** for `main`: require a pull request and require the *CI* status checks.
- **Settings → Secrets and variables → Actions** for nightly backups: see [BACKUP_AND_RESTORE.md](BACKUP_AND_RESTORE.md).
- **Settings → Code security**: turn on secret scanning and push protection, and Dependabot alerts.

## 6. Install on your phone ⏱ 1 min

- **iPhone (Safari):** open your Vercel URL → Share → **Add to Home Screen** → open it from the Home Screen → sign in with the 6-digit email code.
- **Android (Chrome):** open the URL → menu → **Install app**.

## 7. Verify the deployment

- `https://<url>/api/v1/health` returns `{"ok":true}`.
- Sign in, open Settings, press **Download my data**: a ZIP downloads.
- Sign in from a second email in a private window: neither account can see the other's data (CI also tests this on every PR).

## Local development

```bash
cp .env.example .env.local
pnpm db:start && pnpm db:reset    # local Supabase in Docker, seeds two fictional users
pnpm dev
```
Local sign-in emails appear in Mailpit at http://127.0.0.1:54324.
