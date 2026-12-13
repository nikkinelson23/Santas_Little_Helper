-- Checking It Twice: reminders, follow-up frequencies, recurring check-ins,
-- office visit plans and integration status.
--
-- Depends on: core migration (public.accounts, app.is_account_member,
-- app.can_write, app.current_account_id, app.set_updated_at) and the Nice
-- List migrations (public.people, public.organizations, public.interactions).
--
-- Reminders are personal: every row has user_id and RLS limits it to that
-- user within an account they belong to, even in a shared account.
-- Calendar sync mappings use public.external_links (entity_type 'reminder'
-- or 'visit_plan'); no separate table here.

create type public.reminder_kind as enum
  ('birthday', 'anniversary', 'occasion', 'office_visit', 'follow_up', 'thank_you', 'planned_gift', 'reconnect', 'check_in', 'custom');
create type public.reminder_status as enum ('open', 'completed', 'dismissed');
create type public.reminder_source as enum ('system', 'user', 'appreciation', 'voice', 'visit_plan');
create type public.reminder_priority as enum ('low', 'normal', 'high');

-- ---------------------------------------------------------------------------
-- Per-user settings (time zone comes from public.profiles.time_zone)
-- ---------------------------------------------------------------------------
create table public.reminder_settings (
  id              uuid primary key default gen_random_uuid(),
  account_id      uuid not null default app.current_account_id() references public.accounts(id) on delete cascade,
  user_id         uuid not null default auth.uid() references auth.users(id) on delete cascade,
  week_starts_on  smallint not null default 1 check (week_starts_on in (1, 7)),
  horizon_days    smallint not null default 90 check (horizon_days between 7 and 366),
  lead_days       jsonb not null default '{}'::jsonb,  -- overrides per kind, e.g. {"birthday": 10}
  disabled_kinds  public.reminder_kind[] not null default '{}',
  digest_time     time not null default '08:00',
  timed_alerts    boolean not null default true,
  quiet_start     time not null default '21:00',
  quiet_end       time not null default '07:30',
  muted_kinds     public.reminder_kind[] not null default '{}',
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (account_id, user_id)
);

-- ---------------------------------------------------------------------------
-- How often to connect: default, per office, per person (most specific wins)
-- ---------------------------------------------------------------------------
create table public.follow_up_policies (
  id               uuid primary key default gen_random_uuid(),
  account_id       uuid not null default app.current_account_id() references public.accounts(id) on delete cascade,
  user_id          uuid not null default auth.uid() references auth.users(id) on delete cascade,
  scope            text not null check (scope in ('default', 'office', 'contact')),
  person_id        uuid references public.people(id) on delete cascade,
  organization_id  uuid references public.organizations(id) on delete cascade,
  every_days       smallint not null check (every_days between 1 and 730),
  paused           boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint follow_up_policies_scope_target check (
    (scope = 'default' and person_id is null and organization_id is null) or
    (scope = 'office'  and person_id is null and organization_id is not null) or
    (scope = 'contact' and person_id is not null and organization_id is null))
);
create unique index follow_up_policies_one_default on public.follow_up_policies(account_id, user_id) where scope = 'default';
create unique index follow_up_policies_one_office  on public.follow_up_policies(account_id, user_id, organization_id) where scope = 'office';
create unique index follow_up_policies_one_person  on public.follow_up_policies(account_id, user_id, person_id) where scope = 'contact';

-- ---------------------------------------------------------------------------
-- Recurring scheduled check-ins ("call Dana on the 1st of every month")
-- ---------------------------------------------------------------------------
create table public.check_in_rules (
  id               uuid primary key default gen_random_uuid(),
  account_id       uuid not null default app.current_account_id() references public.accounts(id) on delete cascade,
  user_id          uuid not null default auth.uid() references auth.users(id) on delete cascade,
  person_id        uuid references public.people(id) on delete cascade,
  organization_id  uuid references public.organizations(id) on delete cascade,
  title            text not null check (btrim(title) <> ''),
  cadence_unit     text not null check (cadence_unit in ('day', 'week', 'month')),
  cadence_every    smallint not null check (cadence_every between 1 and 365),
  weekday          smallint check (weekday between 1 and 7),
  day_of_month     smallint check (day_of_month between 1 and 31),
  starts_on        date not null,
  ends_on          date,
  lead_days        smallint not null default 0 check (lead_days between 0 and 60),
  active           boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint check_in_rules_subject check (num_nonnulls(person_id, organization_id) >= 1),
  constraint check_in_rules_dates check (ends_on is null or ends_on >= starts_on)
);
create index check_in_rules_owner on public.check_in_rules(account_id, user_id) where active;

-- ---------------------------------------------------------------------------
-- Reminders: one table for every kind, generated or typed in
-- ---------------------------------------------------------------------------
create table public.reminders (
  id               uuid primary key default gen_random_uuid(),
  account_id       uuid not null default app.current_account_id() references public.accounts(id) on delete cascade,
  user_id          uuid not null default auth.uid() references auth.users(id) on delete cascade,
  kind             public.reminder_kind not null,
  status           public.reminder_status not null default 'open',
  title            text not null check (btrim(title) <> ''),
  notes            text,
  person_id        uuid references public.people(id) on delete cascade,
  organization_id  uuid references public.organizations(id) on delete cascade,
  due_on           date not null,
  due_time         time,
  lead_days        smallint not null default 0 check (lead_days between 0 and 60),
  priority         public.reminder_priority not null default 'normal',
  dedupe_key       text not null,
  source           public.reminder_source not null default 'user',
  source_id        text,
  check_in_rule_id uuid references public.check_in_rules(id) on delete set null,
  original_due_on  date,
  completed_at     timestamptz,
  dismissed_at     timestamptz,
  dismiss_reason   text,
  customized       boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint reminders_status_stamps check (
    (status = 'completed' and completed_at is not null) or
    (status = 'dismissed' and dismissed_at is not null) or
    status = 'open'),
  unique (account_id, user_id, dedupe_key)
);
create index reminders_open_by_due on public.reminders(account_id, user_id, due_on) where status = 'open';
create index reminders_person_idx on public.reminders(person_id) where person_id is not null;
create index reminders_org_idx    on public.reminders(organization_id) where organization_id is not null;
create index reminders_rule_idx   on public.reminders(check_in_rule_id) where check_in_rule_id is not null;

create table public.reminder_events (
  id           uuid primary key default gen_random_uuid(),
  account_id   uuid not null references public.accounts(id) on delete cascade,
  user_id      uuid not null default auth.uid() references auth.users(id) on delete cascade,
  reminder_id  uuid not null references public.reminders(id) on delete cascade,
  action       text not null check (action in ('created', 'completed', 'rescheduled', 'dismissed', 'customized', 'reopened', 'auto_resolved')),
  at           timestamptz not null default now(),
  detail       jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index reminder_events_reminder on public.reminder_events(reminder_id, at);

-- Events inherit account/user from their reminder so callers can't mislabel them.
create or replace function app.cit_event_owner() returns trigger
language plpgsql set search_path = '' as $$
begin
  select r.account_id, r.user_id into new.account_id, new.user_id from public.reminders r where r.id = new.reminder_id;
  return new;
end $$;
create trigger reminder_events_owner before insert on public.reminder_events
  for each row execute function app.cit_event_owner();

-- ---------------------------------------------------------------------------
-- Office visit plans: several offices on one day, with a checklist per stop
-- ---------------------------------------------------------------------------
create table public.visit_plans (
  id                   uuid primary key default gen_random_uuid(),
  account_id           uuid not null default app.current_account_id() references public.accounts(id) on delete cascade,
  user_id              uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title                text,
  visit_on             date not null,
  status               text not null default 'planned' check (status in ('planned', 'done', 'cancelled')),
  excluded_person_ids  uuid[] not null default '{}',
  interaction_id       uuid references public.interactions(id) on delete set null,  -- optional planned interaction
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create index visit_plans_owner_date on public.visit_plans(account_id, user_id, visit_on);

create table public.visit_plan_stops (
  id               uuid primary key default gen_random_uuid(),
  account_id       uuid not null references public.accounts(id) on delete cascade,
  visit_plan_id    uuid not null references public.visit_plans(id) on delete cascade,
  organization_id  uuid not null references public.organizations(id) on delete cascade,
  position         smallint not null check (position >= 1),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  unique (visit_plan_id, organization_id),
  unique (visit_plan_id, position) deferrable initially deferred
);

create table public.visit_checklist_items (
  id               uuid primary key default gen_random_uuid(),
  account_id       uuid not null references public.accounts(id) on delete cascade,
  visit_plan_id    uuid not null references public.visit_plans(id) on delete cascade,
  organization_id  uuid not null references public.organizations(id) on delete cascade,
  item_key         text not null,      -- stable key from the planner, or custom:<uuid>
  section          text not null check (section in ('people', 'bring', 'orders', 'topics', 'follow_ups', 'occasions')),
  label            text,               -- only for custom items
  checked          boolean not null default false,
  removed          boolean not null default false,
  custom           boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint visit_checklist_custom_label check (not custom or coalesce(btrim(label), '') <> ''),
  unique (visit_plan_id, organization_id, item_key)
);

-- Children inherit account from their plan.
create or replace function app.cit_plan_child_account() returns trigger
language plpgsql set search_path = '' as $$
begin
  select p.account_id into new.account_id from public.visit_plans p where p.id = new.visit_plan_id;
  return new;
end $$;
create trigger visit_plan_stops_account before insert or update of visit_plan_id on public.visit_plan_stops
  for each row execute function app.cit_plan_child_account();
create trigger visit_checklist_items_account before insert or update of visit_plan_id on public.visit_checklist_items
  for each row execute function app.cit_plan_child_account();

-- ---------------------------------------------------------------------------
-- Integration status. NO credentials here: tokens go in Supabase Vault,
-- referenced by vault_secret_id. Status only becomes 'verified' after a
-- server-side live test succeeds.
-- ---------------------------------------------------------------------------
create table public.integration_connections (
  id                uuid primary key default gen_random_uuid(),
  account_id        uuid not null default app.current_account_id() references public.accounts(id) on delete cascade,
  user_id           uuid not null default auth.uid() references auth.users(id) on delete cascade,
  provider          text not null check (provider in ('google_calendar', 'outlook_calendar', 'web_push', 'route_planning')),
  status            text not null default 'not_connected' check (status in ('not_connected', 'connected_unverified', 'verified', 'error')),
  vault_secret_id   uuid,
  last_verified_at  timestamptz,
  last_error        text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  constraint integration_verified_has_timestamp check (status <> 'verified' or last_verified_at is not null),
  unique (account_id, user_id, provider)
);

-- ---------------------------------------------------------------------------
-- updated_at triggers
-- ---------------------------------------------------------------------------
create trigger reminder_settings_updated_at before update on public.reminder_settings for each row execute function app.set_updated_at();
create trigger follow_up_policies_updated_at before update on public.follow_up_policies for each row execute function app.set_updated_at();
create trigger check_in_rules_updated_at before update on public.check_in_rules for each row execute function app.set_updated_at();
create trigger reminders_updated_at before update on public.reminders for each row execute function app.set_updated_at();
create trigger visit_plans_updated_at before update on public.visit_plans for each row execute function app.set_updated_at();
create trigger visit_plan_stops_updated_at before update on public.visit_plan_stops for each row execute function app.set_updated_at();
create trigger visit_checklist_items_updated_at before update on public.visit_checklist_items for each row execute function app.set_updated_at();
create trigger integration_connections_updated_at before update on public.integration_connections for each row execute function app.set_updated_at();

-- ---------------------------------------------------------------------------
-- Row level security: your own rows, in an account you belong to.
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['reminder_settings', 'follow_up_policies', 'check_in_rules', 'reminders', 'reminder_events', 'visit_plans', 'integration_connections'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for select to authenticated using (app.is_account_member(account_id) and user_id = (select auth.uid()))', t || '_select', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (app.can_write(account_id) and user_id = (select auth.uid()))', t || '_insert', t);
    execute format('create policy %I on public.%I for update to authenticated using (app.can_write(account_id) and user_id = (select auth.uid())) with check (app.can_write(account_id) and user_id = (select auth.uid()))', t || '_update', t);
    execute format('create policy %I on public.%I for delete to authenticated using (app.can_write(account_id) and user_id = (select auth.uid()))', t || '_delete', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
  -- Integration status is written by the server after a live test, never by the client.
  revoke insert, update on public.integration_connections from authenticated;
  drop policy integration_connections_insert on public.integration_connections;
  drop policy integration_connections_update on public.integration_connections;

  foreach t in array array['visit_plan_stops', 'visit_checklist_items'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format($p$create policy %I on public.%I for all to authenticated
      using (exists (select 1 from public.visit_plans p where p.id = visit_plan_id and app.is_account_member(p.account_id) and p.user_id = (select auth.uid())))
      with check (exists (select 1 from public.visit_plans p where p.id = visit_plan_id and app.can_write(p.account_id) and p.user_id = (select auth.uid())))$p$, t || '_owner', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;

-- Linked people/offices must be ones the user can see (blocks cross-account ids).
create or replace function app.cit_check_subject() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.person_id is not null and not exists (select 1 from public.people p where p.id = new.person_id and p.account_id = new.account_id) then
    raise exception 'person % is not in this account', new.person_id;
  end if;
  if new.organization_id is not null and not exists (select 1 from public.organizations o where o.id = new.organization_id and o.account_id = new.account_id) then
    raise exception 'organization % is not in this account', new.organization_id;
  end if;
  return new;
end $$;
create trigger reminders_subject before insert or update of person_id, organization_id, account_id on public.reminders for each row execute function app.cit_check_subject();
create trigger follow_up_policies_subject before insert or update of person_id, organization_id, account_id on public.follow_up_policies for each row execute function app.cit_check_subject();
create trigger check_in_rules_subject before insert or update of person_id, organization_id, account_id on public.check_in_rules for each row execute function app.cit_check_subject();

create or replace function app.cit_check_stop_org() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.organizations o where o.id = new.organization_id and o.account_id = new.account_id) then
    raise exception 'organization % is not in this account', new.organization_id;
  end if;
  return new;
end $$;
create trigger visit_plan_stops_org after insert or update on public.visit_plan_stops for each row execute function app.cit_check_stop_org();
create trigger visit_checklist_items_org after insert or update on public.visit_checklist_items for each row execute function app.cit_check_stop_org();

grant execute on function app.cit_event_owner(), app.cit_plan_child_account(), app.cit_check_subject(), app.cit_check_stop_org() to authenticated, service_role;
