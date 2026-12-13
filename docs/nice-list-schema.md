# The Nice List: database contract

Contact and office profiles for The Merry Little Ledger. Supabase Postgres, all tables in `public`, helpers in `app`.
Built on the infrastructure core migration (`public.accounts`, `public.account_members`, `app.current_account_id()`, `app.is_account_member()`, `app.set_updated_at()`).

Migrations: `supabase/migrations/20261213000100` to `...000600_nice_list_*.sql`.

## Conventions

- Every row has `account_id uuid not null` (defaults to `app.current_account_id()` on top-level tables; copied from the parent by trigger on child tables, so clients never send it).
- `id uuid default gen_random_uuid()`, `created_at`, `updated_at`.
- No `space_id`. Personal / Professional / Networking / Referral partners are **contact groups** (many-to-many), so a person can be both Professional and a Referral partner.
- **Private by default.** `people`, `organizations` and `interactions` carry `created_by` (defaults to `auth.uid()`) and `visibility` (`private` default, `shared` for future team accounts). A private row is visible only to its creator. Everything that hangs off a person or office follows the parent's visibility.
- Child tables use `person_id` **or** `organization_id` (exactly one, enforced by a check).
- Only a name is required anywhere. Every other field is optional.

## Tables

| Table | Purpose | Key columns |
| --- | --- | --- |
| `people` | Individual contact profile | `first_name`, `last_name`, `nickname`, `display_name` (generated), `pronouns`, `photo_path`, `company_name`, `job_title`, `preferred_contact_method` (call, text, email, in_person, video, social, no_preference), `preferred_contact_notes`, `relationship_type`, `how_met`, `contact_cadence_days`, `last_contacted_at` (auto from interactions), `notes`, `name_key` (generated, e.g. `mary jo oneil`, trigram indexed), `archived_at` |
| `organizations` | Office or business profile | `name`, `kind` (office, business, school, nonprofit, club, other), `parent_org_id` (branches), `website`, `address_line1/2`, `city`, `region`, `postal_code`, `country`, `lat`, `lng`, `time_zone`, `business_hours` jsonb, `business_hours_notes`, `best_visit_times` jsonb, `best_visit_notes`, `size_band` (1-5, 6-15, 16-50, 51-200, 200+), `approx_headcount`, `notes`, `name_key`, `archived_at` |
| `affiliations` | Who works where (history kept) | `person_id`, `organization_id`, `role_title`, `department`, `is_primary`, `start_date`, `end_date` |
| `contact_methods` | Phones, emails, socials for a person or office | `kind` (phone, email, website, social, other), `label`, `value`, `is_primary`, `value_normalized` (lower email / digits-only phone) |
| `preference_categories` | Built-in plus custom categories | `slug`, `name`, `applies_to`, `is_sensitive`. Built-in slugs: `coffee_drinks`, `restaurants`, `foods`, `snacks_desserts`, `colors`, `flowers`, `hobbies`, `sports_teams`, `conversation`, `family_pets`, `dietary`*, `allergies`*, `avoid`*, `office_treats`, `office_preferences`, `other` (* sensitive) |
| `preferences` | One remembered detail | `category_id`, `value`, `details`, `sentiment` (likes, dislikes, avoid, neutral), `is_sensitive`, `source` (manual, voice, share_form, import, ai_suggestion), `source_ref`, `confirmed_at` (null = awaiting review), `noted_on` |
| `important_dates` | Birthdays and other dates | `kind` (birthday, anniversary, work_anniversary, office_anniversary, custom), `label`, `month`, `day`, `year` (optional), `recurs_yearly`, `remind_days_before` smallint[], `notes`. One birthday per person. `public.next_occurrence(month, day)` gives the next date. |
| `contact_groups` / `contact_group_members` | Categories: Personal, Professional, Networking, Referral partners (built in, created at sign-up) and custom groups | `name`, `slug`, `is_system`, `color` / `group_id` + subject |
| `tags` / `taggings` | Free-form labels | `name`, `color` / `tag_id` + subject |
| `custom_field_definitions` / `custom_field_values` | User-defined fields | `applies_to` (person, organization), `name`, `field_type` (text, long_text, number, date, boolean, select, multi_select, url), `options` / `definition_id`, `value` jsonb (type-checked) |
| `interactions` | Conversation, visit, call, meal, event, message, delivery history; past and planned | `kind`, `status` (planned, completed, cancelled), `occurred_at`, `duration_min`, `location`, `summary`, `body`, `source`, `source_ref`, `created_by`, `visibility` |
| `interaction_participants` | Links an interaction to people and offices | `interaction_id` + subject |

Not in these migrations (owned by other threads, referencing these tables): gifts and appreciation, gift ideas, reminders and follow-ups, visit plans, share forms.

## Functions (RPC, security invoker, RLS applies)

- `search_nice_list(q, entity_types, group_id, tag_id, include_archived, max_results)` returns one row per person/office: `entity_type`, `entity_id`, `title`, `subtitle`, `matched_on`, `snippet`, `score`. Searches names, company, title, phones, emails, preferences, dates, interaction notes, custom fields, tags and groups. Typo tolerant and accent-insensitive.
- `person_profile(id)` and `organization_profile(id)` return the whole profile as JSON (the office version includes each person's favorites, birthdays and a combined dietary summary).

## Duplicate detection (for share forms and imports)

Match on `people.name_key` with `extensions.similarity()` or the `%` operator (trigram index), and on `contact_methods.value_normalized` where `kind = 'email'` or `'phone'`.
