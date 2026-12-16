# Favorite-things share forms

Send a link or QR code; the person fills in a short, optional questionnaire on their phone (no app, no account). Answers wait in **Share > To review** until you approve them into a contact.

## How it works

1. **Make a link** (`/share`): one person or a whole office. Pick the questions, heading, a short note, your name as shown, and optional limits (end date, max responses). One-person links default to one response.
2. **Share it**: copy, send, save the QR as a PNG, or print a card. The QR is drawn in the browser; no QR service sees the link.
3. **They answer** at `/f/<token>`: branded, mobile-first, every question optional, a plain-language privacy notice and a consent tick box. Drafts stay on their device until sent.
4. **You review**: suggested matches to existing contacts (same name, nickname, office, birthday; conflicts flagged), the suggested office, and what you already have on file. Per answer: Save / Add / Replace / Keep mine. Approve to create or update the contact and link the office.
5. **Switch off** a link any time, or make a new link (the old one stops working at once).

## Permanent QR code and contact card

- **Permanent QR** (Share > Links, top card): one reusable link per account for cards, signs and events. No expiry, no response cap, no login or app. Its link can't be rotated (printed copies keep working); switch it off if ever needed.
- **Preferred contact method** question: text, call, call or text, email, or no preference, with the matching phone/email fields. Approval saves `people.preferred_contact_method` (new enum value `call_or_text`) and phone/email to `contact_methods`. Profiles show one-tap Call / Text / Email, preferred first.
- **Thank-you screen**: "You're on the Nice List!" with optional "Add <name> to My Contacts" (vCard 3.0 from `GET /api/v1/public/forms/:token/contact-card`) and "Maybe later". The card is edited in The Workshop (`contact_cards` table), so updating it never changes the QR.
- **Duplicates**: identical answers from the same device within a day are stored once; review flags matches on name, birthday, phone or email, and creating a contact with an existing phone/email needs confirmation.
- Limits: 20 submissions per device per hour (30 on the permanent link, for shared office Wi-Fi), 1,000 per link per day (5,000 permanent).

## Privacy and security

- Token: 256-bit random, base64url. The database stores its SHA-256 for lookup and an AES-256-GCM copy (key `SHARE_TOKEN_KEY`) so you can re-open the QR. A leaked database row cannot be turned into a working link.
- Respondents never touch tables. The public API validates the request, then calls `share_form_public` / `share_form_submit` (security definer, service role only), which return only the form's own wording. No anon policies exist.
- Missing, expired, switched-off and rotated links all return the same "not active" page, so tokens cannot be probed.
- Limits: 24 KB body, per-answer length caps, only the questions on that link accepted, consent required, honeypot, per-device and per-link rate limits (above), optional Turnstile. IPs are stored only as an HMAC.
- Approval runs as you (RLS): contacts are created by you and private by default. Facts carry `source = share_form` and `source_ref = <submission id>`.
- Creating a contact whose name closely matches an existing one is refused unless you confirm they are different people.

## Where things live

| Piece | Path |
| --- | --- |
| Migration | `supabase/migrations/20261214000100_share_forms.sql` (needs The Nice List migrations), `20261216000100_permanent_qr_contact_card.sql` |
| DB tests | `supabase/tests/share_forms.sql`, checks in `rls_isolation.sql` |
| Questions, validation | `src/lib/share-forms/questions.ts` |
| Matching and duplicate detection | `src/lib/share-forms/matching.ts` |
| API | `src/server/routes/share-forms.ts`, wired in `src/server/share-forms/index.ts` |
| Public form | `src/app/f/[token]/` |
| Owner screens | `src/app/(app)/share/` |
| Unit and API tests | `src/server/share-forms/__tests__/` (`pnpm test`) |
