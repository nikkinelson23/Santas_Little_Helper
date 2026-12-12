-- Share forms: invite links and QR codes that let someone tell the owner their favorite things.
--
-- Depends on:
--   * the infrastructure core migration: public.accounts, app.current_account_id(),
--     app.is_account_member(), app.set_updated_at()
--   * The Nice List contacts migrations (20261213000100..600): public.people,
--     public.organizations, public.affiliations, public.preferences,
--     public.preference_categories, public.important_dates
--
-- Security model
--   * Respondents never touch tables. The API validates the request (token shape,
--     bot check, answer schema) and calls two SECURITY DEFINER functions with the
--     service role. Those functions return only the form's own wording.
--   * There is no anon policy on any table.
--   * Owners work under RLS. Approval runs as the signed-in owner (SECURITY
--     INVOKER), so new contacts are created_by the owner and private by default.

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

create table public.share_invites (
  id                   uuid primary key default gen_random_uuid(),
  account_id           uuid not null default app.current_account_id() references public.accounts(id) on delete cascade,
  kind                 text not null check (kind in ('individual', 'office')),
  -- Owner-only label, never shown to respondents ("Brightwater team, Dec 2026").
  label                text not null check (char_length(btrim(label)) between 1 and 120),
  -- Office invites must name an office; individual invites may.
  organization_id      uuid references public.organizations(id) on delete set null,
  -- Individual invite created from an existing contact (helps matching; never exposed).
  person_id            uuid references public.people(id) on delete set null,
  -- Text the respondent sees. Every word of it is typed or approved by the owner.
  from_name            text not null default '' check (char_length(from_name) <= 60),   -- "Nikki"
  greeting_name        text check (char_length(greeting_name) <= 60),                   -- "Priya"
  heading              text not null default 'Help me remember your favorite things!' check (char_length(heading) <= 120),
  intro                text not null default '' check (char_length(intro) <= 600),
  show_office_name     boolean not null default true,
  questions            text[] not null check (cardinality(questions) between 1 and 20),
  -- Token: SHA-256 for lookup; AES-GCM ciphertext (server key) so the owner can re-open the QR.
  token_hash           text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  token_sealed         text not null,
  status               text not null default 'active' check (status in ('active', 'deactivated')),
  expires_at           timestamptz,
  max_uses             integer check (max_uses is null or max_uses > 0),
  use_count            integer not null default 0,
  last_submitted_at    timestamptz,
  deactivated_at       timestamptz,
  created_by           uuid not null default auth.uid() references auth.users(id),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  constraint share_invites_office_needs_org check (kind <> 'office' or organization_id is not null),
  constraint share_invites_known_questions check (questions <@ array[
    'name','business','birthday','drink','snack','restaurant','dessert','color',
    'hobbies','sports_team','dietary','brighten','anything_else']::text[])
);
create index share_invites_account_idx on public.share_invites (account_id, status, created_at desc);
create index share_invites_org_idx on public.share_invites (organization_id);

create table public.share_submissions (
  id                   uuid primary key default gen_random_uuid(),
  account_id           uuid not null references public.accounts(id) on delete cascade,
  invite_id            uuid not null references public.share_invites(id) on delete cascade,
  answers              jsonb not null check (jsonb_typeof(answers) = 'object' and pg_column_size(answers) < 16384),
  status               text not null default 'pending' check (status in ('pending', 'approved', 'discarded')),
  ip_hash              text,
  submitted_at         timestamptz not null default now(),
  reviewed_at          timestamptz,
  reviewed_by          uuid references auth.users(id),
  result_person_id     uuid references public.people(id) on delete set null,
  result_action        text check (result_action in ('created', 'updated')),
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create index share_submissions_inbox_idx on public.share_submissions (account_id, status, submitted_at desc);
create index share_submissions_rate_idx  on public.share_submissions (invite_id, ip_hash, submitted_at desc);

create trigger share_invites_updated_at before update on public.share_invites
  for each row execute function app.set_updated_at();
create trigger share_submissions_updated_at before update on public.share_submissions
  for each row execute function app.set_updated_at();

-- account_id and created_by can never be rewritten.
create or replace function app.share_invites_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.account_id is distinct from old.account_id or new.created_by is distinct from old.created_by then
    raise exception 'account_id and created_by cannot be changed' using errcode = '42501';
  end if;
  if new.status = 'deactivated' and old.status <> 'deactivated' then new.deactivated_at := now(); end if;
  if new.status = 'active' then new.deactivated_at := null; end if;
  return new;
end $$;
create trigger share_invites_guard before update on public.share_invites
  for each row execute function app.share_invites_guard();

-- ---------------------------------------------------------------------------
-- Row-level security
-- ---------------------------------------------------------------------------

alter table public.share_invites     enable row level security;
alter table public.share_submissions enable row level security;

create policy "members read"   on public.share_invites for select to authenticated using (app.is_account_member(account_id));
create policy "writers insert" on public.share_invites for insert to authenticated
  with check (app.can_write(account_id) and created_by = auth.uid());
create policy "writers update" on public.share_invites for update to authenticated
  using (app.can_write(account_id)) with check (app.can_write(account_id));
create policy "writers delete" on public.share_invites for delete to authenticated using (app.can_write(account_id));

create policy "members read"   on public.share_submissions for select to authenticated using (app.is_account_member(account_id));
create policy "writers update" on public.share_submissions for update to authenticated
  using (app.can_write(account_id)) with check (app.can_write(account_id));
create policy "writers delete" on public.share_submissions for delete to authenticated using (app.can_write(account_id));
-- No insert policy on share_submissions: rows arrive only through share_form_submit().

-- The sealed token is readable only by the service role (the owner route checks
-- ownership under RLS first). Owners may still write it when rotating a link.
revoke all on public.share_invites from anon;
revoke all on public.share_submissions from anon;
revoke select on public.share_invites from authenticated;
grant select (id, account_id, kind, label, organization_id, person_id, from_name, greeting_name, heading, intro,
              show_office_name, questions, token_hash, status, expires_at, max_uses, use_count, last_submitted_at,
              deactivated_at, created_by, created_at, updated_at)
  on public.share_invites to authenticated;
grant insert, update, delete on public.share_invites to authenticated;
grant select, update, delete on public.share_submissions to authenticated;
grant all on public.share_invites, public.share_submissions to service_role;

-- ---------------------------------------------------------------------------
-- Public functions (service role only)
-- ---------------------------------------------------------------------------

create or replace function app.share_invite_state(inv public.share_invites) returns text
language sql stable set search_path = '' as $$
  select case
    when inv.status <> 'active' then 'inactive'
    when inv.expires_at is not null and inv.expires_at <= now() then 'inactive'
    when inv.max_uses is not null and inv.use_count >= inv.max_uses then 'used'
    else 'open' end
$$;

-- Exactly what a respondent may see: the owner's own wording and the question
-- keys. Never contacts, preferences, notes, history or the owner's label.
create or replace function public.share_form_public(p_token_hash text)
returns table (state text, heading text, intro text, from_name text, greeting_name text,
               office_name text, questions text[])
language plpgsql stable security definer set search_path = '' as $$
declare inv public.share_invites; st text;
begin
  select * into inv from public.share_invites where token_hash = p_token_hash;
  if not found then
    return query select 'not_found'::text, null::text, null::text, null::text, null::text, null::text, null::text[];
    return;
  end if;
  st := app.share_invite_state(inv);
  if st <> 'open' then
    return query select st, null::text, null::text, null::text, null::text, null::text, null::text[];
    return;
  end if;
  return query
    select st, inv.heading, inv.intro, inv.from_name, inv.greeting_name,
           case when inv.kind = 'office' and inv.show_office_name
                then (select o.name from public.organizations o where o.id = inv.organization_id) end,
           inv.questions;
end $$;

-- Store a submission the API has already validated. Re-checks the invite under a
-- row lock so max_uses holds under concurrent submits.
create or replace function public.share_form_submit(p_token_hash text, p_answers jsonb, p_ip_hash text)
returns table (result text, account_id uuid, invite_label text)
language plpgsql volatile security definer set search_path = '' as $$
declare inv public.share_invites; st text; recent int;
begin
  select * into inv from public.share_invites i where i.token_hash = p_token_hash for update;
  if not found then return query select 'not_found'::text, null::uuid, null::text; return; end if;
  st := app.share_invite_state(inv);
  if st <> 'open' then return query select st, null::uuid, null::text; return; end if;

  if jsonb_typeof(p_answers) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_answers) k where k <> all (inv.questions)) then
    return query select 'invalid'::text, null::uuid, null::text; return;
  end if;

  -- 5 per hour from one device per link; 300 per day per link.
  select count(*) into recent from public.share_submissions s
   where s.invite_id = inv.id and s.ip_hash = p_ip_hash and s.submitted_at > now() - interval '1 hour';
  if recent >= 5 then return query select 'rate_limited'::text, null::uuid, null::text; return; end if;
  select count(*) into recent from public.share_submissions s
   where s.invite_id = inv.id and s.submitted_at > now() - interval '1 day';
  if recent >= 300 then return query select 'rate_limited'::text, null::uuid, null::text; return; end if;

  insert into public.share_submissions (account_id, invite_id, answers, ip_hash)
  values (inv.account_id, inv.id, p_answers, p_ip_hash);
  update public.share_invites set use_count = use_count + 1, last_submitted_at = now() where id = inv.id;
  return query select 'ok'::text, inv.account_id, inv.label;
end $$;

revoke all on function public.share_form_public(text) from public, anon, authenticated;
revoke all on function public.share_form_submit(text, jsonb, text) from public, anon, authenticated;
grant execute on function public.share_form_public(text) to service_role;
grant execute on function public.share_form_submit(text, jsonb, text) to service_role;

-- ---------------------------------------------------------------------------
-- Owner functions (security invoker: RLS and private-by-default apply)
-- ---------------------------------------------------------------------------

-- Candidate people for matching, by trigram similarity on The Nice List's name_key.
create or replace function public.share_match_people(p_name text, p_limit int default 25)
returns table (id uuid, similarity real)
language sql stable security invoker set search_path = '' as $$
  select p.id, extensions.similarity(p.name_key, app.nl_name_key(p_name))
    from public.people p
   where p.archived_at is null
     and extensions.similarity(p.name_key, app.nl_name_key(p_name)) >= 0.3
   order by 2 desc
   limit least(greatest(p_limit, 1), 50)
$$;
grant execute on function public.share_match_people(text, int) to authenticated;

-- Question key -> preference category slug, sentiment, a details marker, and whether
-- the category belongs to this question alone (so "replace" may clear it).
create or replace function app.share_question_map()
returns table (qkey text, slug text, sentiment public.preference_sentiment, marker text, exclusive boolean)
language sql immutable set search_path = '' as $$
  values ('drink',         'coffee_drinks',   'likes'::public.preference_sentiment,   null::text,                        true),
         ('snack',         'snacks_desserts', 'likes',   'Favorite snack',                  false),
         ('dessert',       'snacks_desserts', 'likes',   'Favorite dessert',                false),
         ('restaurant',    'restaurants',     'likes',   null,                              true),
         ('color',         'colors',          'likes',   null,                              true),
         ('hobbies',       'hobbies',         'likes',   null,                              true),
         ('sports_team',   'sports_teams',    'likes',   null,                              true),
         ('dietary',       'dietary',         'neutral', 'Dietary needs or allergies',      true),
         ('brighten',      'other',           'likes',   'Little things that brighten their day', false),
         ('anything_else', 'other',           'neutral', 'Something they asked me to remember',   false)
$$;

-- p_action:          'create' | 'update'
-- p_person_id:       required for 'update'
-- p_organization:    office to associate (null = none)
-- p_fields:          {"<question key>": "add" | "replace" | "skip"}; missing = skip
-- p_values:          final values as edited on the review screen: first_name,
--                    last_name, nickname, birthday {month, day, year?}, and one
--                    string per preference question
-- p_allow_duplicate: must be true to create a person whose name closely matches
--                    an existing contact
create or replace function public.approve_share_submission(
  p_submission_id uuid, p_action text, p_person_id uuid, p_organization uuid,
  p_fields jsonb, p_values jsonb, p_allow_duplicate boolean default false)
returns uuid
language plpgsql volatile security invoker set search_path = '' as $$
declare
  sub public.share_submissions;
  pid uuid;
  m record;
  mode text;
  val text;
  cat uuid;
  b jsonb;
  fname text := nullif(btrim(coalesce(p_values->>'first_name', '')), '');
  lname text := nullif(btrim(coalesce(p_values->>'last_name', '')), '');
  nick  text := nullif(btrim(coalesce(p_values->>'nickname', '')), '');
begin
  select * into sub from public.share_submissions where id = p_submission_id for update;
  if not found then raise exception 'submission_not_found' using errcode = 'P0002'; end if;
  if sub.status <> 'pending' then raise exception 'submission_already_reviewed' using errcode = 'P0001'; end if;

  if p_action = 'create' then
    if fname is null and lname is null and nick is null then raise exception 'name_required' using errcode = '22023'; end if;
    if not p_allow_duplicate and exists (
      select 1 from public.people p
       where p.archived_at is null
         and extensions.similarity(p.name_key, app.nl_name_key(concat_ws(' ', fname, lname))) >= 0.6) then
      raise exception 'possible_duplicate' using errcode = '23505';
    end if;
    insert into public.people (first_name, last_name, nickname)
    values (fname, lname, nick) returning id into pid;
  elsif p_action = 'update' then
    select p.id into pid from public.people p where p.id = p_person_id;   -- RLS decides visibility
    if pid is null then raise exception 'person_not_found' using errcode = 'P0002'; end if;
    if p_fields->>'name' = 'replace' then
      update public.people set first_name = coalesce(fname, first_name), last_name = coalesce(lname, last_name),
                               nickname = coalesce(nick, nickname)
       where id = pid;
    elsif p_fields->>'name' = 'add' and nick is not null then
      update public.people set nickname = coalesce(nickname, nick) where id = pid;
    end if;
  else
    raise exception 'bad_action' using errcode = '22023';
  end if;

  -- Office
  if p_organization is not null then
    insert into public.affiliations (person_id, organization_id, is_primary)
    select pid, p_organization,
           not exists (select 1 from public.affiliations a where a.person_id = pid and a.end_date is null and a.is_primary)
     where not exists (select 1 from public.affiliations a
                        where a.person_id = pid and a.organization_id = p_organization and a.end_date is null);
  end if;

  -- Birthday (one per person)
  mode := coalesce(p_fields->>'birthday', 'skip');
  b := p_values->'birthday';
  if mode <> 'skip' and jsonb_typeof(b) = 'object' then
    if exists (select 1 from public.important_dates d where d.person_id = pid and d.kind = 'birthday') then
      if mode = 'replace' then
        update public.important_dates
           set month = (b->>'month')::smallint, day = (b->>'day')::smallint, year = (b->>'year')::smallint, source = 'share_form'
         where person_id = pid and kind = 'birthday';
      end if;
    else
      insert into public.important_dates (person_id, kind, label, month, day, year, source)
      values (pid, 'birthday', 'Birthday', (b->>'month')::smallint, (b->>'day')::smallint, (b->>'year')::smallint, 'share_form');
    end if;
  end if;

  -- Preferences
  for m in select * from app.share_question_map() loop
    mode := coalesce(p_fields->>m.qkey, 'skip');
    val := nullif(btrim(coalesce(p_values->>m.qkey, '')), '');
    continue when mode = 'skip' or val is null;

    select c.id into cat from public.preference_categories c
     where c.slug = m.slug and (c.account_id is null or c.account_id = sub.account_id)
     order by c.account_id nulls last limit 1;

    if mode = 'replace' then
      delete from public.preferences f
       where f.person_id = pid and f.category_id = cat
         and (m.exclusive or f.details is not distinct from m.marker);
    end if;
    insert into public.preferences (person_id, category_id, value, details, sentiment, source, source_ref, confirmed_at)
    values (pid, cat, left(val, 1000), m.marker, m.sentiment, 'share_form', sub.id, now());
  end loop;

  update public.share_submissions
     set status = 'approved', reviewed_at = now(), reviewed_by = auth.uid(),
         result_person_id = pid, result_action = case when p_action = 'create' then 'created' else 'updated' end
   where id = sub.id;

  return pid;
end $$;
grant execute on function public.approve_share_submission(uuid, text, uuid, uuid, jsonb, jsonb, boolean) to authenticated;
