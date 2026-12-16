-- Permanent QR link, preferred contact method, and the owner's public contact card.
-- Additive only: new enum value, new column, new table, new functions; existing
-- functions are replaced with backwards-compatible versions. No data is changed.

-- ---------------------------------------------------------------------------
-- "Call or text" as a preferred contact method
-- ---------------------------------------------------------------------------
alter type public.contact_method_preference add value if not exists 'call_or_text';

-- ---------------------------------------------------------------------------
-- Permanent, reusable link (one per account). Never expires, no response cap,
-- and the token is never rotated, so a printed QR keeps working.
-- ---------------------------------------------------------------------------
alter table public.share_invites add column if not exists is_permanent boolean not null default false;
create unique index if not exists share_invites_one_permanent on public.share_invites (account_id) where is_permanent;
grant select (is_permanent) on public.share_invites to authenticated;

alter table public.share_invites drop constraint if exists share_invites_known_questions;
alter table public.share_invites add constraint share_invites_known_questions check (questions <@ array[
  'name','business','birthday','contact','drink','snack','restaurant','dessert','color',
  'hobbies','sports_team','dietary','brighten','anything_else']::text[]);

create or replace function app.share_invites_permanent_guard() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.is_permanent then
    if new.token_hash is distinct from old.token_hash then
      raise exception 'permanent_link_cannot_rotate' using errcode = '42501';
    end if;
    new.expires_at := null;
    new.max_uses := null;
  end if;
  return new;
end $$;
drop trigger if exists share_invites_permanent_guard on public.share_invites;
create trigger share_invites_permanent_guard before update on public.share_invites
  for each row execute function app.share_invites_permanent_guard();

-- Submissions: identical answers from the same device within a day are stored
-- once (double taps, retries after a dropped connection). Limits sized for a
-- shared office Wi-Fi: 30 per device per hour on the permanent link, 20 on
-- others; 5000 / 1000 per link per day.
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

  if exists (select 1 from public.share_submissions s
              where s.invite_id = inv.id and s.ip_hash = p_ip_hash and s.answers = p_answers
                and s.submitted_at > now() - interval '1 day') then
    return query select 'duplicate'::text, inv.account_id, inv.label; return;
  end if;

  select count(*) into recent from public.share_submissions s
   where s.invite_id = inv.id and s.ip_hash = p_ip_hash and s.submitted_at > now() - interval '1 hour';
  if recent >= (case when inv.is_permanent then 30 else 20 end) then
    return query select 'rate_limited'::text, null::uuid, null::text; return;
  end if;
  select count(*) into recent from public.share_submissions s
   where s.invite_id = inv.id and s.submitted_at > now() - interval '1 day';
  if recent >= (case when inv.is_permanent then 5000 else 1000 end) then
    return query select 'rate_limited'::text, null::uuid, null::text; return;
  end if;

  insert into public.share_submissions (account_id, invite_id, answers, ip_hash)
  values (inv.account_id, inv.id, p_answers, p_ip_hash);
  update public.share_invites set use_count = use_count + 1, last_submitted_at = now() where id = inv.id;
  return query select 'ok'::text, inv.account_id, inv.label;
end $$;
revoke all on function public.share_form_submit(text, jsonb, text) from public, anon, authenticated;
grant execute on function public.share_form_submit(text, jsonb, text) to service_role;

-- ---------------------------------------------------------------------------
-- Owner's public contact card (the "Add to my contacts" vCard)
-- ---------------------------------------------------------------------------
create table if not exists public.contact_cards (
  account_id   uuid primary key default app.current_account_id() references public.accounts(id) on delete cascade,
  full_name    text not null default '' check (char_length(full_name) <= 120),
  organization text not null default '' check (char_length(organization) <= 160),
  title        text not null default '' check (char_length(title) <= 120),
  phone        text not null default '' check (char_length(phone) <= 40),
  email        text not null default '' check (char_length(email) <= 254),
  website      text not null default '' check (char_length(website) <= 500),
  helper_url   text not null default '' check (char_length(helper_url) <= 500),
  note         text not null default '' check (char_length(note) <= 500),
  enabled      boolean not null default true,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
drop trigger if exists contact_cards_updated_at on public.contact_cards;
create trigger contact_cards_updated_at before update on public.contact_cards
  for each row execute function app.set_updated_at();
alter table public.contact_cards enable row level security;
drop policy if exists "members read" on public.contact_cards;
drop policy if exists "writers insert" on public.contact_cards;
drop policy if exists "writers update" on public.contact_cards;
create policy "members read"   on public.contact_cards for select to authenticated using (app.is_account_member(account_id));
create policy "writers insert" on public.contact_cards for insert to authenticated with check (app.can_write(account_id));
create policy "writers update" on public.contact_cards for update to authenticated
  using (app.can_write(account_id)) with check (app.can_write(account_id));
revoke all on public.contact_cards from anon;
grant select, insert, update on public.contact_cards to authenticated;
grant all on public.contact_cards to service_role;

-- The card behind a live share link. Returns nothing for unknown or switched-off
-- links, or when the owner has no card. Works after a one-response link is used.
create or replace function public.share_form_contact_card(p_token_hash text)
returns table (full_name text, organization text, title text, phone text, email text,
               website text, helper_url text, note text, updated_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select c.full_name, c.organization, c.title, c.phone, c.email, c.website, c.helper_url, c.note, c.updated_at
    from public.share_invites i
    join public.contact_cards c on c.account_id = i.account_id
   where i.token_hash = p_token_hash and i.status = 'active' and c.enabled
     and (c.full_name <> '' or c.phone <> '' or c.email <> '')
$$;
revoke all on function public.share_form_contact_card(text) from public, anon, authenticated;
grant execute on function public.share_form_contact_card(text) to service_role;

-- ---------------------------------------------------------------------------
-- Approval: also saves the preferred contact method, phone and email
-- ---------------------------------------------------------------------------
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
  cm jsonb;
  pref text;
  ph text;
  em text;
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
    -- Same phone or email as an existing contact is a duplicate too.
    if not p_allow_duplicate and coalesce(p_fields->>'contact', 'skip') <> 'skip' and exists (
      select 1 from public.contact_methods c join public.people p on p.id = c.person_id
       where p.archived_at is null
         and ((c.kind = 'phone' and length(regexp_replace(coalesce(p_values->'contact'->>'phone', ''), '[^0-9+]', '', 'g')) >= 7
               and c.value_normalized = regexp_replace(p_values->'contact'->>'phone', '[^0-9+]', '', 'g'))
           or (c.kind = 'email' and c.value_normalized = lower(btrim(coalesce(p_values->'contact'->>'email', '')))))) then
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

  -- Preferred contact method, phone and email (question "contact")
  mode := coalesce(p_fields->>'contact', 'skip');
  cm := p_values->'contact';
  if mode <> 'skip' and jsonb_typeof(cm) = 'object' then
    pref := case nullif(btrim(coalesce(cm->>'method', '')), '')
              when 'call_text' then 'call_or_text'
              when 'call' then 'call' when 'text' then 'text' when 'email' then 'email'
              when 'no_preference' then 'no_preference' end;
    if pref is not null then
      if mode = 'replace' then
        execute 'update public.people set preferred_contact_method = $1::public.contact_method_preference where id = $2' using pref, pid;
      else
        execute 'update public.people set preferred_contact_method = coalesce(preferred_contact_method, $1::public.contact_method_preference) where id = $2' using pref, pid;
      end if;
    end if;
    ph := nullif(btrim(coalesce(cm->>'phone', '')), '');
    if ph is not null and not exists (select 1 from public.contact_methods c where c.person_id = pid and c.kind = 'phone'
                                        and c.value_normalized = regexp_replace(ph, '[^0-9+]', '', 'g')) then
      if mode = 'replace' then update public.contact_methods set is_primary = false where person_id = pid and kind = 'phone'; end if;
      insert into public.contact_methods (person_id, kind, label, value, is_primary)
      values (pid, 'phone', 'mobile', left(ph, 40),
              mode = 'replace' or not exists (select 1 from public.contact_methods c where c.person_id = pid and c.kind = 'phone'));
    end if;
    em := nullif(lower(btrim(coalesce(cm->>'email', ''))), '');
    if em is not null and em ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and not exists (
         select 1 from public.contact_methods c where c.person_id = pid and c.kind = 'email' and c.value_normalized = em) then
      if mode = 'replace' then update public.contact_methods set is_primary = false where person_id = pid and kind = 'email'; end if;
      insert into public.contact_methods (person_id, kind, label, value, is_primary)
      values (pid, 'email', 'personal', left(em, 254),
              mode = 'replace' or not exists (select 1 from public.contact_methods c where c.person_id = pid and c.kind = 'email'));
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
