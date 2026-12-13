-- The Nice List: what you remember about people and offices.
-- Preferences (favorites, dietary needs, office treats), important dates,
-- categories (groups), tags and custom fields.

-- ---------------------------------------------------------------------------
-- Preference categories. System rows (account_id null) are shared by everyone;
-- accounts can add their own.
-- ---------------------------------------------------------------------------
create type public.preference_applies_to as enum ('person', 'organization', 'both');

create table public.preference_categories (
  id            uuid primary key default gen_random_uuid(),
  account_id    uuid default app.current_account_id() references public.accounts(id) on delete cascade,
  slug          text not null check (slug ~ '^[a-z0-9_]+$'),
  name          text not null check (btrim(name) <> ''),
  icon          text,
  applies_to    public.preference_applies_to not null default 'person',
  -- Health-related or otherwise delicate. Hidden from lock-screen previews and
  -- only sent to AI features when needed.
  is_sensitive  boolean not null default false,
  sort_order    integer not null default 100,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index preference_categories_system_slug on public.preference_categories(slug) where account_id is null;
create unique index preference_categories_account_slug on public.preference_categories(account_id, slug) where account_id is not null;
create trigger preference_categories_updated_at before update on public.preference_categories
  for each row execute function app.set_updated_at();

insert into public.preference_categories (account_id, slug, name, icon, applies_to, is_sensitive, sort_order) values
  (null, 'coffee_drinks',     'Coffee and drink orders',     'coffee',    'person',       false, 10),
  (null, 'restaurants',       'Favorite restaurants',        'utensils',  'both',         false, 20),
  (null, 'foods',             'Favorite foods',              'pizza',     'person',       false, 30),
  (null, 'snacks_desserts',   'Snacks and desserts',         'cookie',    'person',       false, 40),
  (null, 'colors',            'Favorite colors',             'palette',   'person',       false, 50),
  (null, 'flowers',           'Favorite flowers',            'flower',    'person',       false, 60),
  (null, 'hobbies',           'Hobbies and interests',       'sparkles',  'person',       false, 70),
  (null, 'sports_teams',      'Sports teams',                'trophy',    'person',       false, 80),
  (null, 'conversation',      'Conversation topics',         'message',   'person',       false, 90),
  (null, 'family_pets',       'Family and pets',             'heart',     'person',       false, 100),
  (null, 'dietary',           'Dietary restrictions',        'leaf',      'both',         true,  110),
  (null, 'allergies',         'Allergies',                   'alert',     'both',         true,  120),
  (null, 'avoid',             'Things to avoid',             'ban',       'both',         true,  130),
  (null, 'office_treats',     'Preferred office treats',     'gift',      'organization', false, 140),
  (null, 'office_preferences','Office-wide preferences',     'building',  'organization', false, 150),
  (null, 'other',             'Other preferences',           'star',      'both',         false, 900);

-- ---------------------------------------------------------------------------
-- Preferences: one row per remembered detail, for a person or an office.
-- ---------------------------------------------------------------------------
create type public.preference_sentiment as enum ('likes', 'dislikes', 'avoid', 'neutral');
create type public.fact_source as enum ('manual', 'voice', 'share_form', 'import', 'ai_suggestion');

create table public.preferences (
  id               uuid primary key default gen_random_uuid(),
  account_id       uuid not null references public.accounts(id) on delete cascade,
  person_id        uuid references public.people(id) on delete cascade,
  organization_id  uuid references public.organizations(id) on delete cascade,
  category_id      uuid not null references public.preference_categories(id),
  value            text not null check (btrim(value) <> ''),   -- "Oat-milk latte, extra hot"
  details          text,                                       -- "from Blue Door Coffee on 5th"
  sentiment        public.preference_sentiment not null default 'likes',
  is_sensitive     boolean not null default false,  -- copied from the category, can be raised per row
  source           public.fact_source not null default 'manual',
  source_ref       uuid,            -- voice note, share submission or import batch it came from
  confirmed_at     timestamptz default now(),  -- null while an AI or form suggestion awaits review
  noted_on         date default current_date,
  search_text      text generated always as (app.nl_normalize(app.nl_join(' ', value, details))) stored,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint preferences_one_subject check (num_nonnulls(person_id, organization_id) = 1)
);
create index preferences_person_idx   on public.preferences(person_id);
create index preferences_org_idx      on public.preferences(organization_id);
create index preferences_category_idx on public.preferences(category_id);
create index preferences_search_trgm  on public.preferences using gin (search_text extensions.gin_trgm_ops);
create index preferences_search_fts   on public.preferences using gin (to_tsvector('simple', search_text));

create or replace function app.nl_preference_defaults() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.preference_categories c where c.id = new.category_id and c.is_sensitive) then
    new.is_sensitive := true;
  end if;
  return new;
end $$;

create trigger preferences_account before insert or update of person_id, organization_id
  on public.preferences for each row execute function app.nl_inherit_account_id();
create trigger preferences_sensitive before insert or update of category_id, is_sensitive
  on public.preferences for each row execute function app.nl_preference_defaults();
create trigger preferences_updated_at before update on public.preferences
  for each row execute function app.set_updated_at();

-- ---------------------------------------------------------------------------
-- Important dates: birthdays, anniversaries, office milestones.
-- Month and day with an optional year, because people often know a birthday
-- but not the year.
-- ---------------------------------------------------------------------------
create type public.important_date_kind as enum
  ('birthday', 'anniversary', 'work_anniversary', 'office_anniversary', 'custom');

create table public.important_dates (
  id                  uuid primary key default gen_random_uuid(),
  account_id          uuid not null references public.accounts(id) on delete cascade,
  person_id           uuid references public.people(id) on delete cascade,
  organization_id     uuid references public.organizations(id) on delete cascade,
  kind                public.important_date_kind not null,
  label               text,          -- "Daughter's graduation", required for custom
  month               smallint not null check (month between 1 and 12),
  day                 smallint not null check (day between 1 and 31),
  year                smallint check (year between 1900 and 2200),
  recurs_yearly       boolean not null default true,
  remind_days_before  smallint[] not null default '{7,1}',
  notes               text,
  source              public.fact_source not null default 'manual',
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint important_dates_one_subject check (num_nonnulls(person_id, organization_id) = 1),
  constraint important_dates_custom_label check (kind <> 'custom' or coalesce(btrim(label), '') <> ''),
  constraint important_dates_valid_day check (
    day <= case month when 2 then 29 when 4 then 30 when 6 then 30 when 9 then 30 when 11 then 30 else 31 end),
  constraint important_dates_valid_full_date check (
    year is null or make_date(year, month, day) is not null)
);
create unique index important_dates_one_birthday on public.important_dates(person_id) where kind = 'birthday';
create index important_dates_person_idx on public.important_dates(person_id);
create index important_dates_org_idx    on public.important_dates(organization_id);
create index important_dates_calendar   on public.important_dates(account_id, month, day);
create trigger important_dates_account before insert or update of person_id, organization_id
  on public.important_dates for each row execute function app.nl_inherit_account_id();
create trigger important_dates_updated_at before update on public.important_dates
  for each row execute function app.set_updated_at();

-- Next occurrence on or after a date (Feb 29 falls on Feb 28 in non-leap years).
create or replace function public.next_occurrence(p_month int, p_day int, p_from date default current_date)
returns date language sql immutable set search_path = '' as $$
  with y as (select extract(year from p_from)::int as yr),
  cand as (
    select make_date(yr, p_month, least(p_day, extract(day from (make_date(yr, p_month, 1) + interval '1 month - 1 day'))::int)) as this_year,
           make_date(yr + 1, p_month, least(p_day, extract(day from (make_date(yr + 1, p_month, 1) + interval '1 month - 1 day'))::int)) as next_year
    from y)
  select case when this_year >= p_from then this_year else next_year end from cand
$$;

-- ---------------------------------------------------------------------------
-- Categories ("groups"): Personal, Professional, Networking, Referral partners
-- and any custom group. A contact or office can be in several.
-- ---------------------------------------------------------------------------
create table public.contact_groups (
  id           uuid primary key default gen_random_uuid(),
  account_id   uuid not null default app.current_account_id() references public.accounts(id) on delete cascade,
  created_by   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name         extensions.citext not null check (btrim(name::text) <> ''),
  slug         text,                 -- set for the built-in groups
  is_system    boolean not null default false,
  color        text,
  icon         text,
  sort_order   integer not null default 100,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (account_id, name)
);
create trigger contact_groups_updated_at before update on public.contact_groups
  for each row execute function app.set_updated_at();

create table public.contact_group_members (
  id               uuid primary key default gen_random_uuid(),
  account_id       uuid not null references public.accounts(id) on delete cascade,
  group_id         uuid not null references public.contact_groups(id) on delete cascade,
  person_id        uuid references public.people(id) on delete cascade,
  organization_id  uuid references public.organizations(id) on delete cascade,
  created_at       timestamptz not null default now(),
  constraint contact_group_members_one_subject check (num_nonnulls(person_id, organization_id) = 1)
);
create unique index contact_group_members_person on public.contact_group_members(group_id, person_id) where person_id is not null;
create unique index contact_group_members_org    on public.contact_group_members(group_id, organization_id) where organization_id is not null;
create index contact_group_members_person_idx on public.contact_group_members(person_id);
create index contact_group_members_org_idx    on public.contact_group_members(organization_id);
create trigger contact_group_members_account before insert or update of person_id, organization_id
  on public.contact_group_members for each row execute function app.nl_inherit_account_id();

-- Built-in groups for an account. Called by the sign-up hook below and safe to re-run.
create or replace function app.nl_seed_account_defaults(p_account uuid, p_user uuid) returns void
language sql security definer set search_path = '' as $$
  insert into public.contact_groups (account_id, created_by, name, slug, is_system, color, icon, sort_order)
  values (p_account, p_user, 'Personal',          'personal',          true, '#C8102E', 'heart',     10),
         (p_account, p_user, 'Professional',      'professional',      true, '#1F6F50', 'briefcase', 20),
         (p_account, p_user, 'Networking',        'networking',        true, '#D4A017', 'users',     30),
         (p_account, p_user, 'Referral partners', 'referral_partners', true, '#2B5C8A', 'handshake', 40)
  on conflict (account_id, name) do nothing
$$;

create or replace function app.nl_on_account_member() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.role::text = 'owner' then
    perform app.nl_seed_account_defaults(new.account_id, new.user_id);
  end if;
  return new;
end $$;
create trigger nl_seed_defaults after insert on public.account_members
  for each row execute function app.nl_on_account_member();

-- ---------------------------------------------------------------------------
-- Tags: free-form labels on people, offices and interactions.
-- ---------------------------------------------------------------------------
create table public.tags (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null default app.current_account_id() references public.accounts(id) on delete cascade,
  created_by  uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name        extensions.citext not null check (btrim(name::text) <> ''),
  color       text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (account_id, name)
);
create trigger tags_updated_at before update on public.tags
  for each row execute function app.set_updated_at();

create table public.taggings (
  id               uuid primary key default gen_random_uuid(),
  account_id       uuid not null references public.accounts(id) on delete cascade,
  tag_id           uuid not null references public.tags(id) on delete cascade,
  person_id        uuid references public.people(id) on delete cascade,
  organization_id  uuid references public.organizations(id) on delete cascade,
  created_at       timestamptz not null default now(),
  constraint taggings_one_subject check (num_nonnulls(person_id, organization_id) = 1)
);
create unique index taggings_person on public.taggings(tag_id, person_id) where person_id is not null;
create unique index taggings_org    on public.taggings(tag_id, organization_id) where organization_id is not null;
create index taggings_person_idx on public.taggings(person_id);
create index taggings_org_idx    on public.taggings(organization_id);
create trigger taggings_account before insert or update of person_id, organization_id
  on public.taggings for each row execute function app.nl_inherit_account_id();

-- Group or tag must belong to the same account as the person or office.
create or replace function app.nl_check_label_account() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  if tg_table_name = 'taggings' then
    select account_id into v from public.tags where id = new.tag_id;
  else
    select account_id into v from public.contact_groups where id = new.group_id;
  end if;
  if v is distinct from new.account_id then
    raise exception 'label belongs to another account' using errcode = '23514';
  end if;
  return new;
end $$;
-- Trigger names sort after *_account, so account_id is already filled in.
create trigger taggings_label_check before insert or update on public.taggings
  for each row execute function app.nl_check_label_account();
create trigger contact_group_members_label_check before insert or update on public.contact_group_members
  for each row execute function app.nl_check_label_account();

-- ---------------------------------------------------------------------------
-- Custom fields: user-defined fields on people or offices.
-- ---------------------------------------------------------------------------
create type public.custom_field_type as enum
  ('text', 'long_text', 'number', 'date', 'boolean', 'select', 'multi_select', 'url');
create type public.custom_field_target as enum ('person', 'organization');

create table public.custom_field_definitions (
  id           uuid primary key default gen_random_uuid(),
  account_id   uuid not null default app.current_account_id() references public.accounts(id) on delete cascade,
  created_by   uuid not null default auth.uid() references auth.users(id) on delete cascade,
  applies_to   public.custom_field_target not null,
  name         extensions.citext not null check (btrim(name::text) <> ''),
  field_type   public.custom_field_type not null default 'text',
  options      text[],                -- choices for select and multi_select
  is_sensitive boolean not null default false,
  sort_order   integer not null default 100,
  archived_at  timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (account_id, applies_to, name),
  constraint custom_field_options check (
    field_type not in ('select', 'multi_select') or coalesce(cardinality(options), 0) > 0)
);
create trigger custom_field_definitions_updated_at before update on public.custom_field_definitions
  for each row execute function app.set_updated_at();

create table public.custom_field_values (
  id               uuid primary key default gen_random_uuid(),
  account_id       uuid not null references public.accounts(id) on delete cascade,
  definition_id    uuid not null references public.custom_field_definitions(id) on delete cascade,
  person_id        uuid references public.people(id) on delete cascade,
  organization_id  uuid references public.organizations(id) on delete cascade,
  value            jsonb not null,    -- "text", 42, true, "2026-05-01", ["a","b"]
  search_text      text generated always as (app.nl_normalize(case jsonb_typeof(value)
                     when 'array' then translate(value::text, '[]"', '   ')
                     else value #>> '{}' end)) stored,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint custom_field_values_one_subject check (num_nonnulls(person_id, organization_id) = 1)
);
create unique index custom_field_values_person on public.custom_field_values(definition_id, person_id) where person_id is not null;
create unique index custom_field_values_org    on public.custom_field_values(definition_id, organization_id) where organization_id is not null;
create index custom_field_values_search_trgm on public.custom_field_values using gin (search_text extensions.gin_trgm_ops);

-- Validate the value against its definition's type and target.
create or replace function app.nl_check_custom_value() returns trigger
language plpgsql security definer set search_path = '' as $$
declare d public.custom_field_definitions; ok boolean;
begin
  select * into d from public.custom_field_definitions where id = new.definition_id;
  if d.account_id is distinct from new.account_id then
    raise exception 'custom field belongs to another account' using errcode = '23514';
  end if;
  if (d.applies_to = 'person') <> (new.person_id is not null) then
    raise exception 'custom field "%" applies to %', d.name, d.applies_to using errcode = '23514';
  end if;
  ok := (case d.field_type
      when 'number'  then jsonb_typeof(new.value) = 'number'
      when 'boolean' then jsonb_typeof(new.value) = 'boolean'
      when 'date'    then jsonb_typeof(new.value) = 'string' and (new.value #>> '{}') ~ '^\d{4}-\d{2}-\d{2}$'
      when 'select'  then jsonb_typeof(new.value) = 'string' and (new.value #>> '{}') = any(d.options)
      when 'multi_select' then jsonb_typeof(new.value) = 'array'
           and not exists (select 1 from jsonb_array_elements_text(new.value) e where e <> all(d.options))
      else jsonb_typeof(new.value) = 'string'
    end);
  if not coalesce(ok, false) then
    raise exception 'invalid value for custom field "%" (%)', d.name, d.field_type using errcode = '22023';
  end if;
  return new;
end $$;

create trigger custom_field_values_account before insert or update of person_id, organization_id
  on public.custom_field_values for each row execute function app.nl_inherit_account_id();
create trigger custom_field_values_check before insert or update
  on public.custom_field_values for each row execute function app.nl_check_custom_value();
create trigger custom_field_values_updated_at before update on public.custom_field_values
  for each row execute function app.set_updated_at();
