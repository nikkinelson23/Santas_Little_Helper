# Favorite-things share forms

Send a link or QR code; the person fills in a short, optional questionnaire on their phone (no app, no account). Answers wait in **Share > To review** until you approve them into a contact.

## How it works

1. **Make a link** (`/share`): one person or a whole office. Pick the questions, heading, a short note, your name as shown, and optional limits (end date, max responses). One-person links default to one response.
2. **Share it**: copy, send, save the QR as a PNG, or print a card. The QR is drawn in the browser; no QR service sees the link.
3. **They answer** at `/f/<token>`: branded, mobile-first, every question optional, a plain-language privacy notice and a consent tick box. Drafts stay on their device until sent.
4. **You review**: suggested matches to existing contacts (same name, nickname, office, birthday; conflicts flagged), the suggested office, and what you already have on file. Per answer: Save / Add / Replace / Keep mine. Approve to create or update the contact and link the office.
5. **Switch off** a link any time, or make a new link (the old one stops working at once).

## Privacy and security

- Token: 256-bit random, base64url. The database stores its SHA-256 for lookup and an AES-256-GCM copy (key `SHARE_TOKEN_KEY`) so you can re-open the QR. A leaked database row cannot be turned into a working link.
- Respondents never touch tables. The public API validates the request, then calls `share_form_public` / `share_form_submit` (security definer, service role only), which return only the form's own wording. No anon policies exist.
- Missing, expired, switched-off and rotated links all return the same "not active" page, so tokens cannot be probed.
- Limits: 24 KB body, per-answer length caps, only the questions on that link accepted, consent required, honeypot, 5 submissions per device per hour and 300 per link per day, optional Turnstile. IPs are stored only as an HMAC.
- Approval runs as you (RLS): contacts are created by you and private by default. Facts carry `source = share_form` and `source_ref = <submission id>`.
- Creating a contact whose name closely matches an existing one is refused unless you confirm they are different people.

## Where things live

| Piece | Path |
| --- | --- |
| Migration | `supabase/migrations/20261214000100_share_forms.sql` (needs The Nice List migrations) |
| DB tests | `supabase/tests/share_forms.sql`, checks in `rls_isolation.sql` |
| Questions, validation | `src/lib/share-forms/questions.ts` |
| Matching and duplicate detection | `src/lib/share-forms/matching.ts` |
| API | `src/server/routes/share-forms.ts`, wired in `src/server/share-forms/index.ts` |
| Public form | `src/app/f/[token]/` |
| Owner screens | `src/app/(app)/share/` |
| Unit and API tests | `src/server/share-forms/__tests__/` (`pnpm test`) |
