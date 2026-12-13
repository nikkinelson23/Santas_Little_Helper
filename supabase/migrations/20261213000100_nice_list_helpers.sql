-- The Nice List: helpers for contact and office profiles.
-- Builds on the core migration (public.accounts, public.account_members,
-- app.current_account_id(), app.is_account_member()).
-- Helper names carry a `nl_` prefix so they never replace a core helper.

create extension if not exists pg_trgm  with schema extensions;
create extension if not exists unaccent with schema extensions;
create extension if not exists citext   with schema extensions;
-- Supabase already grants this; repeated so plain Postgres test runs match.
grant usage on schema extensions to authenticated, service_role;

-- Accent- and case-insensitive text for search and duplicate detection.
create or replace function app.nl_normalize(t text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select lower(extensions.unaccent('extensions.unaccent'::regdictionary, coalesce(t, '')))
$$;

-- Join non-empty parts with a separator. Immutable (unlike concat_ws) so it
-- can be used in generated columns.
create or replace function app.nl_join(sep text, variadic parts text[]) returns text
language sql immutable parallel safe set search_path = '' as $$
  select coalesce(string_agg(btrim(x), sep), '') from unnest(parts) as x where coalesce(btrim(x), '') <> ''
$$;

-- "Mary-Jo  O'Neil" -> "mary jo oneil"
create or replace function app.nl_name_key(t text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select btrim(regexp_replace(regexp_replace(app.nl_normalize(t), '[''’`.]', '', 'g'), '[^a-z0-9]+', ' ', 'g'))
$$;

create or replace function app.set_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- Private by default: a record is visible only to the person who created it.
-- 'shared' is for future team accounts: visible to every account member.
create type public.visibility as enum ('private', 'shared');

create or replace function app.nl_can_see(p_account uuid, p_created_by uuid, p_visibility public.visibility)
returns boolean
language sql stable security definer set search_path = '' as $$
  select app.is_account_member(p_account)
     and (p_created_by = auth.uid() or p_visibility = 'shared')
$$;

-- Viewers on a future team account can read shared records but not change them.
create or replace function app.nl_can_edit(p_account uuid, p_created_by uuid, p_visibility public.visibility)
returns boolean
language sql stable security definer set search_path = '' as $$
  select app.can_write(p_account)
     and (p_created_by = auth.uid() or p_visibility = 'shared')
$$;

grant execute on function app.nl_normalize(text), app.nl_name_key(text),
  app.nl_can_see(uuid, uuid, public.visibility), app.nl_can_edit(uuid, uuid, public.visibility)
  to authenticated, service_role;
