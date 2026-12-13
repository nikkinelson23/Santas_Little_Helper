# API and optional CRM integration

The Merry Little Ledger works completely on its own. Integrations are optional add-ons that talk to its documented REST API; nothing in the core depends on any CRM.

## REST API

- Base URL: `https://<your-domain>/api/v1`
- Machine-readable spec: `GET /api/v1/openapi.json` (OpenAPI 3.1, generated from the code, so it is always current).
- Auth today: the signed-in session cookie (web app) or `Authorization: Bearer <Supabase access token>` (native apps, scripts).
- Every request is limited to the caller's account by row-level security.

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Uptime check (no auth) |
| GET | `/me` | Current user, profile and account |
| POST | `/export` | Full data export (ZIP link) |
| POST | `/account/delete` | Delete account, data, files and login |
| POST | `/files/upload-url` | Signed upload URL in your account folder |
| POST | `/files/view-url` | Short-lived signed URL to view a file |
| GET/POST | `/api-keys`, `/api-keys/{id}/revoke` | Manage personal API keys (owner only) |

Feature threads add their own routes (people, organizations, notes, reminders, gifts, share forms); they appear in `openapi.json` automatically.

## Integration design (for your CRM later)

Building blocks already in place:

1. **API keys** (`api_keys` table, `/api-keys` routes). Keys look like `slh_…`, are shown once, stored only as a SHA-256 hash, carry scopes (`read`, `write`), and can expire or be revoked. Creating and revoking keys is audited.
2. **External links** (`external_links` table): maps any record here (`entity_type`, `entity_id`) to a record in another system (`provider`, `external_id`, `last_synced_at`). The core tables never get CRM-specific columns, so removing an integration is just deleting its links.
3. **Versioned API** (`/api/v1`): breaking changes would go to `/v2`, so an integration keeps working.
4. **Export format** (`data.json`, versioned) for one-off bulk transfer.

Planned next steps (not built yet, to keep the app simple until needed):

- Accept `Authorization: Bearer slh_…` API keys on read endpoints, mapping the key to its account and scopes and updating `last_used_at`. Recommended approach: a security-definer Postgres function that resolves the key hash to an account and runs queries scoped to it, so RLS-equivalent isolation still holds without the service-role key.
- Outbound **webhooks** (e.g. `person.updated`) with HMAC-signed payloads, so a CRM can stay in sync without polling.
- A small provider adapter per CRM (`src/server/integrations/<provider>.ts`) that reads/writes through the public API and records `external_links`. Credentials for a CRM would be stored encrypted (Supabase Vault) and only used server-side.

Integration rules: opt-in per account, the CRM never becomes the source of truth for personal notes, and disconnecting deletes its credentials and links without touching your data.
