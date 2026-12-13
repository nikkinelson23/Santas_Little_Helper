-- The Merry Little Ledger: core tenancy, profiles and security helpers.
--
-- Isolation model
--   Every piece of user data belongs to an ACCOUNT (a tenant). A user is linked
--   to accounts through ACCOUNT_MEMBERS. Today every user gets exactly one
--   personal account at sign-up; teams/shared accounts later just add members.
--   All tables live in `public` (served by the Supabase Data API) and have
--   row-level security enabled. Helper functions live in the private `app`
--   schema, which is not exposed over the API.
--
-- Feature-table template (copy this for every new table):
--   account_id uuid not null default app.current_account_id()
--              references public.accounts(id) on delete cascade,
--   alter table ... enable row level security;
--   select policy  using (app.is_account_member(account_id))
--   insert policy  with check (app.can_write(account_id))
--   update policy  using (app.can_write(account_id)) with check (app.can_write(account_id))
--   delete policy  using (app.can_write(account_id))

create schema if not exists app;
revoke all on schema app from public;
grant usage on schema app to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.accounts (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 1 and 120),
  plan        text not null default 'personal' check (plan in ('personal', 'pro', 'team')),
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
comment on table public.accounts is 'Tenant boundary. All user data rows carry account_id.';

create table public.account_members (
  account_id  uuid not null references public.accounts (id) on delete cascade,
  user_id     uuid not null references auth.users (id) on delete cascade,
  role        text not null default 'owner' check (role in ('owner', 'member', 'viewer')),
  created_at  timestamptz not null default now(),
  primary key (account_id, user_id)
);
create index account_members_user_idx on public.account_members (user_id);

create table public.profiles (
  id                    uuid primary key references auth.users (id) on delete cascade,
  default_account_id    uuid references public.accounts (id) on delete set null,
  display_name          text check (char_length(display_name) <= 120),
  time_zone             text not null default 'UTC',
  ai_enabled            boolean not null default true,
  audio_retention_days  integer not null default 30 check (audio_retention_days between 0 and 3650),
  lock_screen_previews  boolean not null default false,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
comment on column public.profiles.audio_retention_days is '0 = delete raw audio right after transcription.';

create table public.spaces (
  id          uuid primary key default gen_random_uuid(),
  account_id  uuid not null references public.accounts (id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 60),
  color       text check (color ~ '^#[0-9a-fA-F]{6}$'),
  sort_order  integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (account_id, name)
);
create index spaces_account_idx on public.spaces (account_id);

-- Append-only security/history log. Written only through app.audit().
create table public.audit_events (
  id          bigint generated always as identity primary key,
  account_id  uuid references public.accounts (id) on delete cascade,
  actor_id    uuid,
  action      text not null,
  entity      text,
  entity_id   text,
  metadata    jsonb not null default '{}'::jsonb,
  at          timestamptz not null default now()
);
create index audit_events_account_at_idx on public.audit_events (account_id, at desc);

-- AI cost tracking (one row per model call), used for quotas and the cost report.
create table public.ai_usage (
  id             bigint generated always as identity primary key,
  account_id     uuid not null references public.accounts (id) on delete cascade,
  user_id        uuid references auth.users (id) on delete set null,
  task           text not null,
  model          text not null,
  input_tokens   integer not null default 0,
  output_tokens  integer not null default 0,
  audio_seconds  numeric(10, 2) not null default 0,
  created_at     timestamptz not null default now()
);
create index ai_usage_account_created_idx on public.ai_usage (account_id, created_at desc);

-- Public API keys for optional future integrations (CRMs, Zapier, scripts).
-- Only a SHA-256 hash is stored; the plaintext key is shown once at creation.
create table public.api_keys (
  id            uuid primary key default gen_random_uuid(),
  account_id    uuid not null references public.accounts (id) on delete cascade,
  name          text not null check (char_length(name) between 1 and 80),
  key_prefix    text not null,
  key_hash      text not null unique,
  scopes        text[] not null default array['read']::text[],
  created_by    uuid references auth.users (id) on delete set null,
  last_used_at  timestamptz,
  expires_at    timestamptz,
  revoked_at    timestamptz,
  created_at    timestamptz not null default now()
);
create index api_keys_account_idx on public.api_keys (account_id);

-- Generic mapping between our records and records in an external system
-- (e.g. a CRM contact id). Keeps the core model free of CRM-specific columns.
create table public.external_links (
  id              uuid primary key default gen_random_uuid(),
  account_id      uuid not null references public.accounts (id) on delete cascade,
  entity_type     text not null,
  entity_id       uuid not null,
  provider        text not null,
  external_id     text not null,
  last_synced_at  timestamptz,
  metadata        jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (account_id, provider, entity_type, external_id)
);
create index external_links_entity_idx on public.external_links (account_id, entity_type, entity_id);

-- ---------------------------------------------------------------------------
-- Helper functions (security definer, fixed search_path)
-- ---------------------------------------------------------------------------

create or replace function app.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

-- True when the signed-in user belongs to the account (any role).
create or replace function app.is_account_member(target_account uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.account_members m
    where m.account_id = target_account
      and m.user_id = (select auth.uid())
  );
$$;

-- True when the signed-in user may change data in the account (owner or member).
create or replace function app.can_write(target_account uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.account_members m
    where m.account_id = target_account
      and m.user_id = (select auth.uid())
      and m.role in ('owner', 'member')
  );
$$;

create or replace function app.is_account_owner(target_account uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.account_members m
    where m.account_id = target_account
      and m.user_id = (select auth.uid())
      and m.role = 'owner'
  );
$$;

-- The account new rows go into by default (the user's personal account).
create or replace function app.current_account_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select p.default_account_id
       from public.profiles p
       join public.account_members m
         on m.account_id = p.default_account_id and m.user_id = p.id
      where p.id = (select auth.uid())),
    (select m.account_id from public.account_members m
      where m.user_id = (select auth.uid())
      order by m.created_at limit 1)
  );
$$;

-- Parses text to uuid without raising (used by storage policies).
create or replace function app.try_uuid(value text)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
begin
  return value::uuid;
exception when others then
  return null;
end;
$$;

-- Writes an audit event for an account the caller belongs to.
create or replace function app.audit(
  target_account uuid,
  action text,
  entity text default null,
  entity_id text default null,
  metadata jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if target_account is not null
     and auth.role() <> 'service_role'
     and not app.is_account_member(target_account) then
    raise exception 'not a member of account %', target_account using errcode = '42501';
  end if;
  insert into public.audit_events (account_id, actor_id, action, entity, entity_id, metadata)
  values (target_account, auth.uid(), action, entity, entity_id, coalesce(metadata, '{}'::jsonb));
end;
$$;

-- Creates the personal account, owner membership, profile and default spaces
-- for every new auth user.
create or replace function app.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_account uuid;
  name_hint text := coalesce(
    nullif(new.raw_user_meta_data ->> 'display_name', ''),
    nullif(new.raw_user_meta_data ->> 'full_name', ''),
    split_part(coalesce(new.email, ''), '@', 1)
  );
begin
  insert into public.accounts (name, created_by)
  values (coalesce(nullif(name_hint, ''), 'My account'), new.id)
  returning id into new_account;

  insert into public.account_members (account_id, user_id, role)
  values (new_account, new.id, 'owner');

  insert into public.profiles (id, default_account_id, display_name)
  values (new.id, new_account, nullif(name_hint, ''));

  insert into public.spaces (account_id, name, color, sort_order)
  values (new_account, 'Personal', '#C0392B', 0),
         (new_account, 'Professional', '#1E6B52', 1);

  insert into public.audit_events (account_id, actor_id, action, entity, entity_id)
  values (new_account, new.id, 'account.created', 'account', new_account::text);

  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function app.handle_new_user();

revoke all on all functions in schema app from public, anon;
grant execute on function
  app.is_account_member(uuid),
  app.can_write(uuid),
  app.is_account_owner(uuid),
  app.current_account_id(),
  app.try_uuid(text),
  app.audit(uuid, text, text, text, jsonb)
to authenticated, service_role;
grant execute on function app.set_updated_at() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- updated_at triggers
-- ---------------------------------------------------------------------------

create trigger set_updated_at before update on public.accounts
  for each row execute function app.set_updated_at();
create trigger set_updated_at before update on public.profiles
  for each row execute function app.set_updated_at();
create trigger set_updated_at before update on public.spaces
  for each row execute function app.set_updated_at();
create trigger set_updated_at before update on public.external_links
  for each row execute function app.set_updated_at();

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table public.accounts        enable row level security;
alter table public.account_members enable row level security;
alter table public.profiles        enable row level security;
alter table public.spaces          enable row level security;
alter table public.audit_events    enable row level security;
alter table public.ai_usage        enable row level security;
alter table public.api_keys        enable row level security;
alter table public.external_links  enable row level security;

-- accounts: members read; owners rename. Create/delete happen server-side only.
create policy "members read account" on public.accounts
  for select to authenticated using (app.is_account_member(id));
create policy "owners update account" on public.accounts
  for update to authenticated
  using (app.is_account_owner(id)) with check (app.is_account_owner(id));

-- account_members: members see who else is in their account. No client writes yet.
create policy "members read membership" on public.account_members
  for select to authenticated using (app.is_account_member(account_id));

-- profiles: each user reads and edits only their own profile.
create policy "read own profile" on public.profiles
  for select to authenticated using (id = (select auth.uid()));
create policy "update own profile" on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (
    id = (select auth.uid())
    and (default_account_id is null or app.is_account_member(default_account_id))
  );

-- spaces: standard template.
create policy "members read spaces" on public.spaces
  for select to authenticated using (app.is_account_member(account_id));
create policy "writers insert spaces" on public.spaces
  for insert to authenticated with check (app.can_write(account_id));
create policy "writers update spaces" on public.spaces
  for update to authenticated
  using (app.can_write(account_id)) with check (app.can_write(account_id));
create policy "writers delete spaces" on public.spaces
  for delete to authenticated using (app.can_write(account_id));
alter table public.spaces alter column account_id set default app.current_account_id();

-- audit_events: members read; inserts only through app.audit().
create policy "members read audit" on public.audit_events
  for select to authenticated using (app.is_account_member(account_id));

-- ai_usage: members read; a user may log usage only for themselves.
create policy "members read ai usage" on public.ai_usage
  for select to authenticated using (app.is_account_member(account_id));
create policy "users log own ai usage" on public.ai_usage
  for insert to authenticated
  with check (app.is_account_member(account_id) and user_id = (select auth.uid()));
alter table public.ai_usage alter column account_id set default app.current_account_id();

-- api_keys: owners manage. key_hash is never selectable by clients (column grant below).
create policy "owners read api keys" on public.api_keys
  for select to authenticated using (app.is_account_owner(account_id));
create policy "owners create api keys" on public.api_keys
  for insert to authenticated with check (app.is_account_owner(account_id));
create policy "owners revoke api keys" on public.api_keys
  for update to authenticated
  using (app.is_account_owner(account_id)) with check (app.is_account_owner(account_id));
create policy "owners delete api keys" on public.api_keys
  for delete to authenticated using (app.is_account_owner(account_id));
alter table public.api_keys alter column account_id set default app.current_account_id();

-- external_links: standard template.
create policy "members read external links" on public.external_links
  for select to authenticated using (app.is_account_member(account_id));
create policy "writers insert external links" on public.external_links
  for insert to authenticated with check (app.can_write(account_id));
create policy "writers update external links" on public.external_links
  for update to authenticated
  using (app.can_write(account_id)) with check (app.can_write(account_id));
create policy "writers delete external links" on public.external_links
  for delete to authenticated using (app.can_write(account_id));
alter table public.external_links alter column account_id set default app.current_account_id();

-- ---------------------------------------------------------------------------
-- Grants: anon gets nothing on these tables; authenticated is limited by RLS.
-- ---------------------------------------------------------------------------

revoke all on public.accounts, public.account_members, public.profiles, public.spaces,
  public.audit_events, public.ai_usage, public.api_keys, public.external_links
from anon;

revoke all on public.api_keys from authenticated;
grant select (id, account_id, name, key_prefix, scopes, created_by, last_used_at, expires_at, revoked_at, created_at)
  on public.api_keys to authenticated;
grant insert (account_id, name, key_prefix, key_hash, scopes, expires_at) on public.api_keys to authenticated;
grant update (name, revoked_at) on public.api_keys to authenticated;
grant delete on public.api_keys to authenticated;

revoke insert, update, delete on public.audit_events from authenticated;
revoke update, delete on public.ai_usage from authenticated;
revoke insert, delete on public.accounts from authenticated;
revoke insert, update, delete on public.account_members from authenticated;
revoke insert, delete on public.profiles from authenticated;
-- Clients may only rename an account; plan changes go through the server.
revoke update on public.accounts from authenticated;
grant update (name) on public.accounts to authenticated;
-- Profiles: everything except the primary key is user-editable.
revoke update on public.profiles from authenticated;
grant update (default_account_id, display_name, time_zone, ai_enabled, audio_retention_days, lock_screen_previews)
  on public.profiles to authenticated;
