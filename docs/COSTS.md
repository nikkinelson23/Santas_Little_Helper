# Operating costs: $0 setup

The Merry Little Ledger is set up to run for **$0 a month** on free plans. Prices and limits checked 2026-12-12; vendors change them, so re-check once a year.

| Service | Plan | Cost | Free-plan limits that matter |
|---|---|---|---|
| GitHub | Free | $0 | Private repo; 2,000 Actions minutes/month (CI + nightly backup use well under 200); 500 MB artifact storage (backups kept 7 days). |
| Vercel | Hobby | $0 | Personal, non-commercial use only. 1M function calls/month, daily cron jobs, 5-minute function limit. |
| Supabase | Free | $0 | 500 MB database, 1 GB file storage, 5 GB egress, 2 active projects. **No automatic backups** (our nightly GitHub backup covers this). **Pauses after 7 days with no activity** (our daily cron and nightly backup keep it active; a paused project can be resumed from the dashboard with data intact). |
| Sign-in emails | Supabase built-in email | $0 | Low hourly sending limit; fine for one person signing in occasionally. Resend's free tier (3,000/month) is an optional upgrade, still $0. |
| AI (Claude) | **Not used** | $0 | Optional. With no key, AI features are hidden; notes, dictation and all records work normally. |
| Voice transcription | Browser dictation | $0 | Uses the phone's built-in speech-to-text (Safari/Chrome). Deepgram is optional; its $200 sign-up credit would also be $0 out of pocket. |
| Domain | Not used | $0 | Use the free `*.vercel.app` address. |
| **Total** | | **$0 / month** | No credit card needed for any required service. |

## Staying inside the free limits

- **Files (1 GB):** photos are resized before upload where possible; raw voice audio is deleted after transcription when Settings → audio retention is 0 days (recommended on the free plan).
- **Database (500 MB):** text records are tiny; thousands of contacts and notes fit easily.
- **Backups:** nightly encrypted database dump to GitHub, kept 7 days. Download one to your own computer or personal cloud drive monthly for longer history.
- **Keep it awake:** the daily Vercel cron (`/api/v1/cron/cleanup`) runs a database query, and the nightly backup connects to the database, so the project shouldn't hit 7 idle days. If it ever pauses, open the Supabase dashboard and click Restore project.

## Optional paid upgrades (only if you choose later)

| Upgrade | Price | What it adds |
|---|---|---|
| Claude API key | Pay per use, about $5-10/month for personal use on Claude Opus 5.5 ($4 / $20 per million tokens); Claude Haiku 5.5 is pennies | AI-organized notes and pre-visit briefings. Protected by a daily call cap and an Anthropic spend limit. |
| Supabase Pro | $25/month | Daily managed backups, never pauses, 8 GB database, 100 GB files |
| Vercel Pro | $20/month | Required only if the app becomes commercial |
| Custom domain | ~$10-20/year | Your own web address |

Nothing in the code requires any of these. Turning AI on is just adding `ANTHROPIC_API_KEY` in Vercel and redeploying.
