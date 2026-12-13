# Security and privacy design

## Data isolation (multi-user ready)

- Every record belongs to an **account** (`account_id`). Each new user gets their own personal account at sign-up. Shared or team accounts later only add rows to `account_members`; no schema change is needed.
- **Row-level security is on for every table.** Policies use `app.is_account_member(account_id)` (read) and `app.can_write(account_id)` (write: owner or member, not viewer). A user can never read, change or delete another account's rows, even with a hand-crafted API call.
- The browser and the API both talk to Postgres **as the signed-in user** with the publishable key, so RLS applies to every query. The secret (service-role) key is used only in three server-side places: account deletion, writing export files, and the daily cleanup cron. Each verifies the account first.
- `supabase/tests/rls_isolation.sql` signs in as two fictional users and proves they can't see or modify each other's data, files, API keys, audit log or exports. It runs in CI on every pull request.

## Authentication

- Supabase Auth with **email one-time codes** (no passwords stored). Sessions are httpOnly cookies refreshed by `src/proxy.ts`; the server verifies the signed JWT with `getClaims()`.
- Signed-out visitors are redirected away from app pages, and every API route except `/health`, `/openapi.json` and the cron (which needs `CRON_SECRET`) requires a session.
- TOTP multi-factor can be enabled in Supabase; Google/Apple sign-in can be added later without code changes to data access.

## Files and photos

- Private buckets `photos`, `voice-notes`, `attachments`, `exports`. Nothing is public.
- Object keys start with the account id, and storage policies check membership of that folder. Uploads use one-time signed upload URLs; viewing uses 10-minute signed URLs.
- Allowed file types and size limits are enforced by the bucket.

## Secrets

- Only the Supabase URL, publishable key and site URL are public (`NEXT_PUBLIC_*`).
- Server secrets live only in Vercel environment variables (Production, marked Sensitive) and are read through `src/lib/env.server.ts`, which uses `server-only` so a client import fails the build.
- `pnpm check:secrets` scans the built browser bundle for key patterns and secret variable names; CI fails if any appear. `.gitignore` excludes `.env*` and local backups.

## AI (optional)

- AI is off unless an `ANTHROPIC_API_KEY` is configured; `/api/v1/me` reports `ai_available` so screens hide AI features. Without it, nothing is sent to any AI provider.
- Claude and Deepgram are called only from server code (`src/server/ai/*`). Keys never reach the phone.
- Per-account rolling 24-hour call limit (`AI_DAILY_CALL_LIMIT`), an "AI off" setting per user, and usage logging (`ai_usage`) for cost tracking.
- Anthropic's API terms exclude training on API data by default. Send only the records a feature needs.
- AI suggests; the user approves before anything in a profile changes.

## Browser hardening

Strict Content-Security-Policy (only this site and your Supabase project), HSTS, `X-Frame-Options: DENY`, `nosniff`, a strict referrer policy, and a permissions policy that allows only camera and microphone for this site. The service worker never caches pages, API responses or files, so personal data isn't left in the offline cache.

## Audit log

Sign-up, exports and API-key changes are recorded in `audit_events` (append-only for users).

## Before inviting other users

- Replace the draft `/privacy` page with a reviewed privacy policy and terms.
- Set up Resend SMTP (free tier), consider Supabase Pro for managed backups, and Vercel Pro if the app becomes commercial (Hobby is for personal, non-commercial use).
