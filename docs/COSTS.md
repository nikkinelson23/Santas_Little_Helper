# Operating costs

Prices checked 2026-12-12 (USD, before tax). Vendors change prices; re-check their pricing pages once a year.

## Personal use (you alone)

| Service | Plan | Monthly | Notes |
|---|---|---|---|
| Supabase | **Pro** | **$25** | Recommended before storing real data: daily backups (7 days), never pauses, 8 GB database, 100 GB files included. Free plan works for testing but has no backups and pauses after 1 week of inactivity. |
| Vercel | Hobby | $0 | Personal, non-commercial use. Includes 1M function calls/month, daily cron jobs, 5-minute function limit. |
| GitHub | Free | $0 | Private repo, Actions minutes for CI and nightly backups well within free limits. |
| Claude API (Anthropic) | Pay as you go | **~$5-10** | Estimate for ~5 voice notes a day plus ~2 briefings a day on Claude Opus 5.5 ($4 / $20 per million input/output tokens). Claude Sonnet 5.5 ($2 / $10) roughly halves this; Claude Haiku 5.5 ($0.10 / $0.50) makes it pennies for simple extraction. |
| Deepgram (voice transcription) | Pay as you go | ~$0.65 | ~150 minutes a month at $0.0043/min. The $200 sign-up credit covers years of personal use. |
| Resend (sign-in emails) | Free | $0 | 3,000 emails/month, 100/day. |
| Domain (optional) | — | ~$1-2 | ~$10-20 per year. |
| **Total** | | **≈ $30-37 / month** | About $25 of this is Supabase Pro. Testing on free plans only: ≈ $5-10 (AI usage). |

### Cost guards already built in

- `AI_DAILY_CALL_LIMIT` (default 200 calls per account per 24 h) blocks runaway AI spend.
- Every AI call is logged in `ai_usage` (tokens, model, audio seconds) so costs can be checked per month.
- Set a **monthly spend limit** in the Anthropic Console (Billing → Limits) and keep Supabase's **spend cap** on (default).
- Supabase Pro includes $10/month of compute credit, which covers the default Micro instance.

## If you invite other users later (rough guide)

| Users | Expected change |
|---|---|
| Up to ~100 | Same plans. AI ≈ $1-3 per active user per month. Move to **Vercel Pro ($20/mo)** if the app becomes commercial (Hobby is non-commercial only). |
| 100-1,000 | Supabase Pro still fits (100k monthly active users included). Possibly Resend Pro ($20/mo) for email volume. Consider per-plan AI limits. |
| Teams / CRM sync | Same infrastructure; costs follow AI and storage usage. |

Optional add-ons not needed now: Supabase point-in-time recovery (~$100/mo), Vercel password protection ($20/mo), error monitoring such as Sentry (free tier available).
