-- Making Spirits Bright (gesture log) + Little Surprises (gift ideas), budgets, gift policies, plans.
-- Follows the core conventions: account_id default app.current_account_id(), RLS via app.is_account_member,
-- money as numeric(12,2) + currency char(3).
--
-- Depends on the core migration (accounts, app.* helpers) and the contact profiles migrations
-- (public.people, public.organizations, public.important_dates, public.interactions).
-- Recipients are people or organizations (offices). Deleting a person or office removes them from
-- gestures but keeps the gesture in history.

create table public.appreciation_plans (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null default app.current_account_id() references public.accounts(id) on delete cascade,
  title text not null check (length(title) between 1 and 200),
  planned_for date,
  budget numeric(12,2) check (budget >= 0),
  currency char(3) not null default 'USD',
  notes text,
  status text not null default 'active' check (status in ('draft','active','completed','cancelled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.gift_ideas (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null default app.current_account_id() references public.accounts(id) on delete cascade,
  person_id uuid references public.people(id) on delete cascade,
  organization_id uuid references public.organizations(id) on delete cascade,
  title text not null check (length(title) between 1 and 200),
  description text,
  url text,
  est_cost numeric(12,2) check (est_cost >= 0),
  currency char(3) not null default 'USD',
  occasion_label text,
  notes text,
  status text not null default 'idea' check (status in ('idea','planned','given','archived')),
  source text not null default 'manual' check (source in ('manual','ai_suggestion','voice_note')),
  given_gesture_id uuid,
  item_tags text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (not (person_id is not null and organization_id is not null))
);

create table public.gestures (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null default app.current_account_id() references public.accounts(id) on delete cascade,
  kind text not null check (kind in (
    'coffee_delivery','breakfast_delivery','lunch_delivery','office_treats','birthday_gift',
    'thank_you_card','flowers','holiday_gift','congratulations','personal_check_in','other')),
  status text not null default 'done' check (status in ('planned','done','cancelled')),
  direction text not null default 'given' check (direction in ('given','received')),
  title text not null check (length(title) between 1 and 200),
  occurred_on date,
  planned_for date,
  -- The date a gesture counts on: when it happened, or when it's planned for.
  effective_date date generated always as (coalesce(occurred_on, planned_for)) stored,
  description text,
  cost numeric(12,2) check (cost >= 0),
  currency char(3) not null default 'USD',
  notes text,
  recipient_response text,
  occasion_label text,
  occasion_id uuid references public.important_dates(id) on delete set null,
  interaction_id uuid references public.interactions(id) on delete set null, -- e.g. treats brought on a visit
  plan_id uuid references public.appreciation_plans on delete set null,
  gift_idea_id uuid references public.gift_ideas on delete set null,
  item_tags text[] not null default '{}',
  thank_you_sent_at timestamptz,    -- for direction = 'received'
  policy_notes jsonb not null default '[]',
  deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.gift_ideas
  add constraint gift_ideas_given_gesture_fk foreign key (given_gesture_id) references public.gestures on delete set null;

create table public.gesture_recipients (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null default app.current_account_id() references public.accounts(id) on delete cascade,
  gesture_id uuid not null references public.gestures on delete cascade,
  person_id uuid references public.people(id) on delete cascade,
  organization_id uuid references public.organizations(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((person_id is null) <> (organization_id is null))
);

create table public.gesture_photos (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null default app.current_account_id() references public.accounts(id) on delete cascade,
  gesture_id uuid not null references public.gestures on delete cascade,
  storage_path text not null,       -- private bucket "photos", path {account_id}/gestures/{gesture_id}/{uuid}.{ext}
  content_type text not null check (content_type in ('image/jpeg','image/png','image/webp','image/heic','image/heif')),
  caption text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (storage_path like account_id::text || '/%')
);

create table public.appreciation_budgets (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null default app.current_account_id() references public.accounts(id) on delete cascade,
  name text not null,
  scope text not null check (scope in ('overall','person','organization','kind')),
  person_id uuid references public.people(id) on delete cascade,
  organization_id uuid references public.organizations(id) on delete cascade,
  kind text,
  period text not null check (period in ('month','quarter','year','custom')),
  starts_on date,
  ends_on date,
  amount numeric(12,2) not null check (amount >= 0),
  currency char(3) not null default 'USD',
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (period <> 'custom' or (starts_on is not null and ends_on is not null and starts_on <= ends_on))
);

create table public.gift_policies (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null default app.current_account_id() references public.accounts(id) on delete cascade,
  name text not null,
  applies_to text not null check (applies_to in ('all','organization','person')),
  organization_id uuid,
  person_id uuid,
  max_per_gesture numeric(12,2) check (max_per_gesture >= 0),
  max_per_recipient_per_year numeric(12,2) check (max_per_recipient_per_year >= 0),
  disallowed_kinds text[] not null default '{}',
  disallowed_keywords text[] not null default '{}',
  enforcement text not null default 'warn' check (enforcement in ('warn','block')),
  notes text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index gestures_account_date_idx on public.gestures (account_id, effective_date desc) where deleted_at is null;
create index gestures_plan_idx on public.gestures (plan_id) where plan_id is not null;
create index gesture_recipients_person_idx on public.gesture_recipients (account_id, person_id) where person_id is not null;
create index gesture_recipients_organization_idx on public.gesture_recipients (account_id, organization_id) where organization_id is not null;
create index gesture_recipients_gesture_idx on public.gesture_recipients (gesture_id);
create index gesture_photos_gesture_idx on public.gesture_photos (gesture_id);
create index gift_ideas_person_idx on public.gift_ideas (account_id, person_id) where person_id is not null;
create index gift_ideas_organization_idx on public.gift_ideas (account_id, organization_id) where organization_id is not null;
create index gestures_tags_idx on public.gestures using gin (item_tags);

create index appreciation_plans_account_idx on public.appreciation_plans (account_id);
create index gift_ideas_account_idx on public.gift_ideas (account_id);
create index gesture_photos_account_idx on public.gesture_photos (account_id);
create index appreciation_budgets_account_idx on public.appreciation_budgets (account_id);
create index gift_policies_account_idx on public.gift_policies (account_id);

-- updated_at trigger + standard RLS (members read, writers change) on every table.
do $$
declare t text;
begin
  foreach t in array array['appreciation_plans','gift_ideas','gestures','gesture_recipients','gesture_photos','appreciation_budgets','gift_policies'] loop
    execute format('create trigger set_updated_at before update on public.%I for each row execute function app.set_updated_at()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "members read" on public.%I for select to authenticated using (app.is_account_member(account_id))', t);
    execute format('create policy "writers insert" on public.%I for insert to authenticated with check (app.can_write(account_id))', t);
    execute format('create policy "writers update" on public.%I for update to authenticated using (app.can_write(account_id)) with check (app.can_write(account_id))', t);
    execute format('create policy "writers delete" on public.%I for delete to authenticated using (app.can_write(account_id))', t);
    execute format('revoke all on public.%I from anon', t);
  end loop;
end $$;
