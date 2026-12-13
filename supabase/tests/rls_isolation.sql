-- RLS isolation test: two users must never see or change each other's data.
-- Run against a LOCAL database only:
--   supabase db reset && psql "$(supabase status -o env | grep DB_URL | cut -d= -f2- | tr -d '"')" -f supabase/tests/rls_isolation.sql
-- Feature threads: append checks for your tables in the marked section.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000000a1', 'alex.fictional@example.com', '{"display_name":"Alex Rivera"}'),
  ('00000000-0000-4000-8000-0000000000b1', 'blair.fictional@example.com', '{"display_name":"Blair Chen"}');

create temp table t_ctx as
select
  (select default_account_id from public.profiles where id = '00000000-0000-4000-8000-0000000000a1') as acct_a,
  (select default_account_id from public.profiles where id = '00000000-0000-4000-8000-0000000000b1') as acct_b;
grant select on t_ctx to authenticated;

do $$ begin
  if (select count(*) from public.spaces s join t_ctx on s.account_id = t_ctx.acct_a) <> 2 then
    raise exception 'sign-up trigger did not create default spaces';
  end if;
end $$;

-- ---- act as user A --------------------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000a1","role":"authenticated"}';

do $$
declare a uuid; b uuid; n int;
begin
  select acct_a, acct_b into a, b from t_ctx;

  if app.current_account_id() <> a then raise exception 'current_account_id wrong for A'; end if;

  select count(*) into n from public.accounts;            if n <> 1 then raise exception 'A sees % accounts', n; end if;
  select count(*) into n from public.profiles;            if n <> 1 then raise exception 'A sees % profiles', n; end if;
  select count(*) into n from public.spaces where account_id = b;
  if n <> 0 then raise exception 'A can read B spaces'; end if;

  insert into public.spaces (name) values ('Board');      -- default account_id = A
  select count(*) into n from public.spaces;              if n <> 3 then raise exception 'A insert failed (%).', n; end if;

  begin
    insert into public.spaces (account_id, name) values (b, 'Intrusion');
    raise exception 'A inserted into B account';
  exception when insufficient_privilege then null; end;

  update public.spaces set name = 'Hacked' where account_id = b;
  get diagnostics n = row_count;                          if n <> 0 then raise exception 'A updated B rows'; end if;
  delete from public.spaces where account_id = b;
  get diagnostics n = row_count;                          if n <> 0 then raise exception 'A deleted B rows'; end if;

  begin
    update public.profiles set default_account_id = b where id = auth.uid();
    raise exception 'A pointed profile at B account';
  exception when insufficient_privilege then null; end;

  begin
    insert into public.account_members (account_id, user_id, role)
    values (b, auth.uid(), 'owner');
    raise exception 'A joined B account';
  exception when insufficient_privilege then null; end;

  begin
    update public.accounts set plan = 'team';
    raise exception 'A changed own plan from the client';
  exception when insufficient_privilege then null; end;

  begin
    perform app.audit(b, 'spoof');
    raise exception 'A wrote audit into B';
  exception when insufficient_privilege then null; end;

  -- storage: path prefix decides access
  insert into storage.objects (bucket_id, name) values ('photos', a::text || '/people/p1.jpg');
  begin
    insert into storage.objects (bucket_id, name) values ('photos', b::text || '/people/p1.jpg');
    raise exception 'A uploaded into B folder';
  exception when insufficient_privilege then null; end;
  begin
    insert into storage.objects (bucket_id, name) values ('photos', 'not-a-uuid/p1.jpg');
    raise exception 'A uploaded outside any account folder';
  exception when insufficient_privilege then null; end;

  -- api_keys: hash column must not be readable
  insert into public.api_keys (name, key_prefix, key_hash) values ('Test', 'slh_test', 'deadbeef');
  begin
    perform key_hash from public.api_keys;
    raise exception 'key_hash readable by client';
  exception when insufficient_privilege then null; end;

  -- a revoked key stays revoked
  update public.api_keys set revoked_at = now() where name = 'Test';
  begin
    update public.api_keys set revoked_at = null where name = 'Test';
    raise exception 'revoked API key was un-revoked';
  exception when insufficient_privilege then null; end;

  -- ai_usage is server-written only
  begin
    insert into public.ai_usage (task, model, user_id) values ('spoof', 'x', auth.uid());
    raise exception 'client inserted ai_usage';
  exception when insufficient_privilege then null; end;

  -- export contains only A's data
  if (public.export_my_account() -> 'tables' -> 'spaces') @> jsonb_build_array(jsonb_build_object('account_id', b)) then
    raise exception 'export leaked B data';
  end if;
  if jsonb_array_length(public.export_my_account() -> 'tables' -> 'spaces') <> 3 then
    raise exception 'export missing A spaces';
  end if;
  if (public.export_my_account() -> 'tables' -> 'api_keys' -> 0) ? 'key_hash' then
    raise exception 'export includes key_hash';
  end if;
  begin
    perform app.export_account(b);
    raise exception 'A exported B account';
  exception when insufficient_privilege then null; end;

  -- ===== feature threads: add checks for your tables below this line =====

  -- The Nice List (contacts and offices). Fuller tests: supabase/tests/nice_list_rls_and_search.sql
  declare p uuid; o uuid; i uuid;
  begin
    insert into public.people (first_name, last_name) values ('Priya', 'Raman') returning id into p;
    insert into public.organizations (name) values ('Brightwater Dental') returning id into o;
    insert into public.affiliations (person_id, organization_id, role_title) values (p, o, 'Office manager');
    insert into public.preferences (person_id, category_id, value)
      values (p, (select id from public.preference_categories where slug = 'coffee_drinks' and account_id is null), 'Decaf oat-milk latte');
    insert into public.interactions (kind, summary) values ('visit', 'Dropped off bagels') returning id into i;
    insert into public.interaction_participants (interaction_id, organization_id) values (i, o);
    if (select account_id from public.preferences where person_id = p) <> a then raise exception 'preference account_id not inherited'; end if;
    if not exists (select 1 from public.search_nice_list('oat milk') where entity_id = p) then raise exception 'A cannot search own contact'; end if;
    if jsonb_array_length(public.export_my_account() -> 'tables' -> 'people') <> 1 then raise exception 'export missing people'; end if;
    begin
      insert into public.people (account_id, first_name) values (b, 'Intruder');
      raise exception 'A inserted a person into B account';
    exception when insufficient_privilege then null; end;
  end;
  -- share forms: A's invite; sealed token is not client-readable; no client inserts of submissions
  insert into public.share_invites (kind, label, questions, token_hash, token_sealed)
  values ('individual', 'Isolation test', array['name'], repeat('c', 64), 'sealed');
  begin
    perform token_sealed from public.share_invites;
    raise exception 'share token_sealed readable by client';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.share_submissions (account_id, invite_id, answers)
    select account_id, id, '{}' from public.share_invites limit 1;
    raise exception 'client inserted a share submission';
  exception when insufficient_privilege then null; end;
  begin
    perform public.share_form_public(repeat('c', 64));
    raise exception 'client called share_form_public';
  exception when insufficient_privilege then null; end;
  -- voice_notes (The Little Ledger): private to the author, never cross-account.
  insert into public.voice_notes (transcript, status) values ('Stopped by Brightwater Dental.', 'review_ready');
  select count(*) into n from public.voice_notes; if n <> 1 then raise exception 'A sees % voice notes', n; end if;
  begin
    insert into public.voice_notes (account_id, transcript) values (b, 'x');
    raise exception 'A wrote a voice note into B account';
  exception when insufficient_privilege or check_violation then null; end;
  -- appreciation: gestures, gift ideas, budgets, policies, plans
  insert into public.gestures (kind, title, cost) values ('coffee_delivery', 'Lattes for the front desk', 18.50);
  insert into public.gift_ideas (title) values ('Hand-thrown mug');
  insert into public.gift_policies (name, applies_to, max_per_gesture) values ('My limit', 'all', 50);
  insert into public.appreciation_budgets (name, scope, period, amount) values ('Year', 'overall', 'year', 500);
  insert into public.appreciation_plans (title) values ('Holiday treats');
  begin
    insert into public.gestures (account_id, kind, title) values (b, 'other', 'Intrusion');
    raise exception 'A inserted a gesture into B account';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.gift_ideas (account_id, title) values (b, 'Intrusion');
    raise exception 'A inserted a gift idea into B account';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.gesture_photos (gesture_id, storage_path, content_type)
    select id, b::text || '/gifts/x.jpg', 'image/jpeg' from public.gestures limit 1;
    raise exception 'A attached a photo path in B folder';
  exception when check_violation then null; end;
  if jsonb_array_length(public.export_my_account() -> 'tables' -> 'gestures') <> 1 then
    raise exception 'export missing A gestures';
  end if;
end $$;

-- ---- act as user B --------------------------------------------------------
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000b1","role":"authenticated"}';

do $$
declare a uuid; n int;
begin
  select acct_a into a from t_ctx;
  select count(*) into n from public.spaces where account_id = a; if n <> 0 then raise exception 'B reads A spaces'; end if;
  select count(*) into n from storage.objects;                    if n <> 0 then raise exception 'B sees A files'; end if;
  select count(*) into n from public.api_keys;                    if n <> 0 then raise exception 'B sees A api keys'; end if;
  select count(*) into n from public.audit_events where account_id = a; if n <> 0 then raise exception 'B reads A audit'; end if;
  -- The Nice List
  select count(*) into n from public.people;           if n <> 0 then raise exception 'B sees A people'; end if;
  select count(*) into n from public.organizations;    if n <> 0 then raise exception 'B sees A offices'; end if;
  select count(*) into n from public.preferences;      if n <> 0 then raise exception 'B sees A preferences'; end if;
  select count(*) into n from public.interactions;     if n <> 0 then raise exception 'B sees A interactions'; end if;
  select count(*) into n from public.search_nice_list('priya'); if n <> 0 then raise exception 'B search finds A people'; end if;
  update public.people set notes = 'x';
  get diagnostics n = row_count;                       if n <> 0 then raise exception 'B updated A people'; end if;
  select count(*) into n from public.share_invites;               if n <> 0 then raise exception 'B sees A share invites'; end if;
  select count(*) into n from public.share_submissions;           if n <> 0 then raise exception 'B sees A share submissions'; end if;
  update public.share_invites set status = 'deactivated';
  get diagnostics n = row_count;                                   if n <> 0 then raise exception 'B changed A share invites'; end if;
  select count(*) into n from public.voice_notes;                 if n <> 0 then raise exception 'B sees A voice notes'; end if;
  update public.voice_notes set transcript = 'changed';
  get diagnostics n = row_count;                                  if n <> 0 then raise exception 'B changed A voice notes'; end if;
  select count(*) into n from public.gestures;             if n <> 0 then raise exception 'B sees A gestures'; end if;
  select count(*) into n from public.gift_ideas;           if n <> 0 then raise exception 'B sees A gift ideas'; end if;
  select count(*) into n from public.gift_policies;        if n <> 0 then raise exception 'B sees A gift policies'; end if;
  select count(*) into n from public.appreciation_budgets; if n <> 0 then raise exception 'B sees A budgets'; end if;
  select count(*) into n from public.appreciation_plans;   if n <> 0 then raise exception 'B sees A plans'; end if;
  update public.gestures set title = 'Hacked' where account_id = a;
  get diagnostics n = row_count;                           if n <> 0 then raise exception 'B updated A gestures'; end if;
end $$;

-- ---- anonymous ------------------------------------------------------------
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
do $$ begin
  begin
    perform 1 from public.spaces;
    raise exception 'anon can read spaces';
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from public.share_invites;
    raise exception 'anon can read share invites';
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from public.share_submissions;
    raise exception 'anon can read share submissions';
  exception when insufficient_privilege then null; end;
  begin
    perform public.share_form_submit(repeat('c', 64), '{}'::jsonb, 'x');
    raise exception 'anon called share_form_submit directly';
  exception when insufficient_privilege then null; end;
  begin
    perform 1 from public.people;
    raise exception 'anon can read people';
    perform 1 from public.gestures;
    raise exception 'anon can read gestures';
  exception when insufficient_privilege then null; end;
end $$;

reset role;
select 'RLS isolation tests passed' as result;
rollback;

-- Checking It Twice (reminders, visit plans)
\ir checking_it_twice_rls.sql
