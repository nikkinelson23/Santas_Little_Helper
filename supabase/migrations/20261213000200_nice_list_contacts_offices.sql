-- The Nice List: people (individual contacts), organizations (offices and
-- businesses), the links between them, and their contact details.
-- Only a name is required. Everything else is optional so profiles can grow.

create type public.contact_method_preference as enum
  ('call', 'text', 'email', 'in_person', 'video', 'social', 'no_preference');

create type public.organization_kind as enum
  ('office', 'business', 'school', 'nonprofit', 'club', 'other');

create type public.office_size as enum
  ('1-5', '6-15', '16-50', '51-200', '200+');

-- ---------------------------------------------------------------------------
-- People
-- ---------------------------------------------------------------------------
create table public.people (
  id                         uuid primary key default gen_random_uuid(),
  account_id                 uuid not null default app.current_account_id()
                               references public.accounts(id) on delete cascade,
  created_by                 uuid not null default auth.uid() references auth.users(id) on delete cascade,
  visibility                 public.visibility not null default 'private',

  first_name                 text,
  last_name                  text,
  nickname                   text,
  pronouns                   text,
  display_name               text generated always as (
                               coalesce(nullif(btrim(app.nl_join(' ', coalesce(nickname, first_name), last_name)), ''),
                                        first_name, nickname)) stored,
  photo_path                 text,         -- object key in the private profile-photos bucket

  -- Quick entry when the workplace has no organization profile yet.
  -- Linked offices live in public.affiliations.
  company_name               text,
  job_title                  text,

  preferred_contact_method   public.contact_method_preference,
  preferred_contact_notes    text,         -- e.g. "text, never call before 10"

  relationship_type          text,         -- free label: client, friend, neighbor ...
  how_met                    text,
  contact_cadence_days       integer check (contact_cadence_days > 0),
  last_contacted_at          timestamptz,  -- maintained from interactions
  notes                      text,

  -- Duplicate detection (share forms, imports): "mary jo oneil"
  name_key                   text generated always as
                               (app.nl_name_key(app.nl_join(' ', first_name, last_name))) stored,
  search_text                text generated always as (app.nl_normalize(app.nl_join(' ',
                               first_name, last_name, nickname, company_name, job_title,
                               relationship_type, how_met, notes))) stored,

  archived_at                timestamptz,
  created_at                 timestamptz not null default now(),
  updated_at                 timestamptz not null default now(),

  constraint people_has_a_name check (
    coalesce(btrim(first_name), '') <> '' or coalesce(btrim(last_name), '') <> ''
    or coalesce(btrim(nickname), '') <> '')
);

create index people_account_idx       on public.people(account_id) where archived_at is null;
create index people_name_key_trgm     on public.people using gin (name_key extensions.gin_trgm_ops);
create index people_search_trgm       on public.people using gin (search_text extensions.gin_trgm_ops);
create index people_search_fts        on public.people using gin (to_tsvector('simple', search_text));
create trigger people_updated_at before update on public.people
  for each row execute function app.set_updated_at();

-- ---------------------------------------------------------------------------
-- Organizations: offices and businesses
-- ---------------------------------------------------------------------------
create table public.organizations (
  id                   uuid primary key default gen_random_uuid(),
  account_id           uuid not null default app.current_account_id()
                         references public.accounts(id) on delete cascade,
  created_by           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  visibility           public.visibility not null default 'private',

  name                 text not null check (btrim(name) <> ''),
  kind                 public.organization_kind not null default 'office',
  parent_org_id        uuid references public.organizations(id) on delete set null,
  photo_path           text,
  website              text,

  -- Main address. Extra phones and emails live in public.contact_methods.
  address_line1        text,
  address_line2        text,
  city                 text,
  region               text,
  postal_code          text,
  country              text default 'US',
  lat                  double precision check (lat between -90 and 90),
  lng                  double precision check (lng between -180 and 180),
  time_zone            text,            -- IANA name, e.g. America/Denver

  -- {"mon":[{"open":"08:00","close":"12:00"},{"open":"13:00","close":"17:00"}], "sat":[]}
  business_hours       jsonb,
  business_hours_notes text,
  -- Same shape as business_hours, plus free text ("Tue/Thu after 2pm, avoid Mondays")
  best_visit_times     jsonb,
  best_visit_notes     text,

  size_band            public.office_size,
  approx_headcount     integer check (approx_headcount > 0),
  notes                text,

  name_key             text generated always as (app.nl_name_key(name)) stored,
  search_text          text generated always as (app.nl_normalize(app.nl_join(' ',
                         name, city, region, website, business_hours_notes, best_visit_notes, notes))) stored,

  archived_at          timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),

  constraint organizations_not_own_parent check (parent_org_id is distinct from id),
  constraint organizations_hours_is_object check (business_hours is null or jsonb_typeof(business_hours) = 'object'),
  constraint organizations_visit_is_object check (best_visit_times is null or jsonb_typeof(best_visit_times) = 'object')
);

create index organizations_account_idx   on public.organizations(account_id) where archived_at is null;
create index organizations_parent_idx    on public.organizations(parent_org_id);
create index organizations_name_trgm     on public.organizations using gin (name_key extensions.gin_trgm_ops);
create index organizations_search_trgm   on public.organizations using gin (search_text extensions.gin_trgm_ops);
create index organizations_search_fts    on public.organizations using gin (to_tsvector('simple', search_text));
create trigger organizations_updated_at before update on public.organizations
  for each row execute function app.set_updated_at();

-- ---------------------------------------------------------------------------
-- Access helpers for rows that hang off a person or an organization.
-- A child row is visible exactly when its parent is.
-- ---------------------------------------------------------------------------
create or replace function app.nl_can_see_person(p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.people p
                 where p.id = p_id and app.nl_can_see(p.account_id, p.created_by, p.visibility))
$$;
create or replace function app.nl_can_edit_person(p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.people p
                 where p.id = p_id and app.nl_can_edit(p.account_id, p.created_by, p.visibility))
$$;
create or replace function app.nl_can_see_org(p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.organizations o
                 where o.id = p_id and app.nl_can_see(o.account_id, o.created_by, o.visibility))
$$;
create or replace function app.nl_can_edit_org(p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.organizations o
                 where o.id = p_id and app.nl_can_edit(o.account_id, o.created_by, o.visibility))
$$;

-- For child tables with (person_id, organization_id), exactly one set.
create or replace function app.nl_can_see_subject(p_person uuid, p_org uuid) returns boolean
language sql stable set search_path = '' as $$
  select case when p_person is not null then app.nl_can_see_person(p_person)
              when p_org    is not null then app.nl_can_see_org(p_org)
              else false end
$$;
create or replace function app.nl_can_edit_subject(p_person uuid, p_org uuid) returns boolean
language sql stable set search_path = '' as $$
  select case when p_person is not null then app.nl_can_edit_person(p_person)
              when p_org    is not null then app.nl_can_edit_org(p_org)
              else false end
$$;

-- Child rows copy account_id from their parent, so it can never mismatch.
create or replace function app.nl_inherit_account_id() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.person_id is not null then
    select account_id into new.account_id from public.people where id = new.person_id;
  elsif new.organization_id is not null then
    select account_id into new.account_id from public.organizations where id = new.organization_id;
  end if;
  if new.account_id is null then
    raise exception 'parent record not found' using errcode = '23503';
  end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- Affiliations: which people work at which offices (many-to-many, with history)
-- ---------------------------------------------------------------------------
create table public.affiliations (
  id               uuid primary key default gen_random_uuid(),
  account_id       uuid not null references public.accounts(id) on delete cascade,
  person_id        uuid not null references public.people(id) on delete cascade,
  organization_id  uuid not null references public.organizations(id) on delete cascade,
  role_title       text,
  department       text,
  is_primary       boolean not null default true,
  start_date       date,
  end_date         date,          -- set when someone leaves; keeps the history
  notes            text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint affiliations_dates check (end_date is null or start_date is null or end_date >= start_date)
);
create unique index affiliations_current_unique on public.affiliations(person_id, organization_id) where end_date is null;
create index affiliations_org_idx on public.affiliations(organization_id);

-- Affiliations need both parents; account comes from the person and must match the org.
create or replace function app.nl_affiliation_account() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_org_account uuid;
begin
  select account_id into new.account_id from public.people where id = new.person_id;
  select account_id into v_org_account from public.organizations where id = new.organization_id;
  if new.account_id is null or v_org_account is distinct from new.account_id then
    raise exception 'person and organization must belong to the same account' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger affiliations_account before insert or update of person_id, organization_id
  on public.affiliations for each row execute function app.nl_affiliation_account();
create trigger affiliations_updated_at before update on public.affiliations
  for each row execute function app.set_updated_at();

-- ---------------------------------------------------------------------------
-- Contact methods: phones, emails, social handles, for a person or an office
-- ---------------------------------------------------------------------------
create type public.contact_method_kind as enum ('phone', 'email', 'website', 'social', 'other');

create table public.contact_methods (
  id                uuid primary key default gen_random_uuid(),
  account_id        uuid not null references public.accounts(id) on delete cascade,
  person_id         uuid references public.people(id) on delete cascade,
  organization_id   uuid references public.organizations(id) on delete cascade,
  kind              public.contact_method_kind not null,
  label             text,                -- mobile, work, front desk ...
  value             text not null check (btrim(value) <> ''),
  is_primary        boolean not null default false,
  -- lower-cased email or digits-only phone, for matching and duplicate checks
  value_normalized  text generated always as (case
                      when kind = 'email' then lower(btrim(value))
                      when kind = 'phone' then regexp_replace(value, '[^0-9+]', '', 'g')
                      else app.nl_normalize(btrim(value)) end) stored,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint contact_methods_one_subject check (num_nonnulls(person_id, organization_id) = 1),
  constraint contact_methods_email_shape check (kind <> 'email' or value ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
);
create index contact_methods_person_idx on public.contact_methods(person_id);
create index contact_methods_org_idx    on public.contact_methods(organization_id);
create index contact_methods_norm_idx   on public.contact_methods(account_id, kind, value_normalized);
create trigger contact_methods_account before insert or update of person_id, organization_id
  on public.contact_methods for each row execute function app.nl_inherit_account_id();
create trigger contact_methods_updated_at before update on public.contact_methods
  for each row execute function app.set_updated_at();
