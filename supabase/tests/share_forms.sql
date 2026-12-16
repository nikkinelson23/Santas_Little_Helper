-- Share forms database tests. Fictional data only.
-- Runs after the core stub, The Nice List migrations and the share-forms migration.
\set ON_ERROR_STOP 1
begin;

insert into auth.users (id, email) values
  ('aaaaaaaa-0000-4000-8000-000000000001', 'owner@example.test'),
  ('bbbbbbbb-0000-4000-8000-000000000002', 'stranger@example.test');

-- ---------- Owner A sets up contacts and an office invite ----------
set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-000000000001","role":"authenticated"}';

insert into public.organizations (id, name, kind) values ('11111111-1111-4111-8111-111111111111', 'Brightwater Dental', 'office');
insert into public.people (id, first_name, last_name, notes) values
  ('33333333-3333-4333-8333-333333333333', 'Priya', 'Raman', 'PRIVATE NOTE: daughter starting college');
insert into public.affiliations (person_id, organization_id) values ('33333333-3333-4333-8333-333333333333', '11111111-1111-4111-8111-111111111111');
insert into public.preferences (person_id, category_id, value)
  select '33333333-3333-4333-8333-333333333333', id, 'Medium roast, black' from public.preference_categories where slug = 'coffee_drinks' and account_id is null;

insert into public.share_invites (id, kind, label, organization_id, from_name, questions, token_hash, token_sealed)
values ('44444444-4444-4444-8444-444444444444', 'office', 'Brightwater team (owner-only label)', '11111111-1111-4111-8111-111111111111', 'Nikki',
        array['name','birthday','drink','snack','dessert','dietary'], repeat('a', 64), 'sealed-secret');
insert into public.share_invites (id, kind, label, from_name, greeting_name, questions, token_hash, token_sealed, max_uses)
values ('55555555-5555-4555-8555-555555555555', 'individual', 'Marcus', 'Nikki', 'Marcus', array['name','drink'], repeat('b', 64), 'sealed-2', 1);

-- Owners cannot read the sealed token.
do $$ begin
  perform token_sealed from public.share_invites limit 1;
  raise exception 'FAIL: authenticated read token_sealed';
exception when insufficient_privilege then null; end $$;

-- Owners cannot call the public functions directly or insert submissions.
do $$ begin
  perform public.share_form_submit(repeat('a', 64), '{}'::jsonb, 'x');
  raise exception 'FAIL: authenticated called share_form_submit';
exception when insufficient_privilege then null; end $$;
do $$ begin
  insert into public.share_submissions (account_id, invite_id, answers)
  select account_id, id, '{}' from public.share_invites limit 1;
  raise exception 'FAIL: authenticated inserted a submission';
exception when insufficient_privilege then null; end $$;
reset role;

-- ---------- Respondents (via the service role) ----------
set local role service_role;
do $$
declare r record;
begin
  select * into r from public.share_form_public(repeat('a', 64));
  assert r.state = 'open', 'office form open';
  assert r.office_name = 'Brightwater Dental', 'office name shown';
  assert r.from_name = 'Nikki', 'from name';
  assert r.questions = array['name','birthday','drink','snack','dessert','dietary'], 'questions';
  assert (select state from public.share_form_public(repeat('f', 64))) = 'not_found', 'unknown token';

  assert (select result from public.share_form_submit(repeat('a', 64), '{"password":"x"}', 'ip1')) = 'invalid', 'unknown key rejected';
  assert (select result from public.share_form_submit(repeat('a', 64),
    '{"name":"Priya Raman","drink":"Decaf oat latte","snack":"Pretzels","dessert":"Lemon bars","dietary":"No shellfish","birthday":{"month":3,"day":14}}', 'ip1')) = 'ok', 'submit ok';
  assert (select result from public.share_form_submit(repeat('a', 64), '{"name":"Theo Park","birthday":{"month":7,"day":4}}', 'ip2')) = 'ok', 'submit 2';
  assert (select result from public.share_form_submit(repeat('a', 64), '{"name":"Priya Ramen"}', 'ip3')) = 'ok', 'submit 3 (typo dup)';
  assert (select result from public.share_form_submit(repeat('a', 64), '{"name":"Theo Park","birthday":{"month":7,"day":4}}', 'ip2')) = 'duplicate', 'identical resubmission stored once';
  for i in 1..20 loop perform public.share_form_submit(repeat('a', 64), jsonb_build_object('name', 'Spam ' || i), 'ip9'); end loop;
  assert (select result from public.share_form_submit(repeat('a', 64), '{"name":"Spam 21"}', 'ip9')) = 'rate_limited', 'rate limit';

  assert (select result from public.share_form_submit(repeat('b', 64), '{"name":"Marcus Lee"}', 'ip4')) = 'ok', 'individual ok';
  assert (select result from public.share_form_submit(repeat('b', 64), '{"name":"Marcus Lee"}', 'ip5')) = 'used', 'single use';
  assert (select state from public.share_form_public(repeat('b', 64))) = 'used', 'used state';
  assert (select heading from public.share_form_public(repeat('b', 64))) is null, 'used form reveals nothing';
end $$;
delete from public.share_submissions where answers->>'name' like 'Spam%';
reset role;

-- ---------- Anonymous role sees nothing ----------
set local role anon;
do $$ begin
  perform 1 from public.share_invites;
  raise exception 'FAIL: anon read invites';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform public.share_form_public(repeat('a', 64));
  raise exception 'FAIL: anon called share_form_public';
exception when insufficient_privilege then null; end $$;
reset role;

-- ---------- Another account sees nothing ----------
set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-000000000002","role":"authenticated"}';
do $$ begin
  assert (select count(*) from public.share_invites) = 0, 'stranger sees no invites';
  assert (select count(*) from public.share_submissions) = 0, 'stranger sees no submissions';
  assert (select count(*) from public.share_match_people('Priya Raman')) = 0, 'stranger matches nobody';
  update public.share_invites set status = 'deactivated';
  begin
    perform public.approve_share_submission((select id from public.share_submissions limit 1), 'create', null, null, '{}', '{"first_name":"X"}');
  exception when others then null; end;
end $$;
reset role;
set local role service_role;
do $$ begin
  assert (select count(*) from public.share_invites where status = 'active') = 2, 'stranger could not deactivate';
  assert (select count(*) from public.share_submissions where status = 'pending') = 4, 'stranger could not approve';
end $$;
reset role;

-- ---------- Owner reviews and approves ----------
set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-000000000001","role":"authenticated"}';
do $$
declare s_priya uuid; s_theo uuid; s_dup uuid; pid uuid; n int;
begin
  select id into s_priya from public.share_submissions where answers->>'name' = 'Priya Raman';
  select id into s_theo  from public.share_submissions where answers->>'name' = 'Theo Park';
  select id into s_dup   from public.share_submissions where answers->>'name' = 'Priya Ramen';
  assert (select count(*) from public.share_submissions where status = 'pending') = 4, 'owner inbox';

  -- Matching finds Priya for both the exact and the typo submission.
  assert (select id from public.share_match_people('Priya Raman') limit 1) = '33333333-3333-4333-8333-333333333333', 'match exact';
  assert (select id from public.share_match_people('Priya Ramen') limit 1) = '33333333-3333-4333-8333-333333333333', 'match typo';

  -- Creating a near-duplicate is refused without explicit override.
  begin
    perform public.approve_share_submission(s_dup, 'create', null, null, '{"name":"add"}', '{"first_name":"Priya","last_name":"Ramen"}');
    raise exception 'FAIL: duplicate created';
  exception when unique_violation then null; end;

  -- Update Priya: replace drink, add snack + dessert + dietary, add birthday.
  pid := public.approve_share_submission(s_priya, 'update', '33333333-3333-4333-8333-333333333333', '11111111-1111-4111-8111-111111111111',
    '{"drink":"replace","snack":"add","dessert":"add","dietary":"add","birthday":"add"}',
    '{"drink":"Decaf oat latte","snack":"Pretzels","dessert":"Lemon bars","dietary":"No shellfish","birthday":{"month":3,"day":14}}');
  assert pid = '33333333-3333-4333-8333-333333333333', 'updated priya';
  assert (select array_agg(value order by value) from public.preferences where person_id = pid)
       = array['Decaf oat latte','Lemon bars','No shellfish','Pretzels'], 'priya prefs';
  assert (select count(*) from public.preferences where person_id = pid and source = 'share_form' and source_ref = s_priya and confirmed_at is not null) = 4, 'provenance';
  assert (select is_sensitive from public.preferences where person_id = pid and value = 'No shellfish'), 'dietary marked sensitive';
  assert (select month * 100 + day from public.important_dates where person_id = pid and kind = 'birthday') = 314, 'birthday';
  assert (select count(*) from public.affiliations where person_id = pid) = 1, 'no duplicate affiliation';

  -- Replace dessert later must not wipe the snack in the shared category.
  -- (simulated by approving the typo submission as an update)
  pid := public.approve_share_submission(s_dup, 'update', '33333333-3333-4333-8333-333333333333', null,
    '{"dessert":"replace"}', '{"dessert":"Tiramisu"}');
  assert (select array_agg(value order by value) from public.preferences p join public.preference_categories c on c.id = p.category_id
           where p.person_id = pid and c.slug = 'snacks_desserts') = array['Pretzels','Tiramisu'], 'shared category replace is scoped';

  -- New contact, linked to the office, private to the owner.
  pid := public.approve_share_submission(s_theo, 'create', null, '11111111-1111-4111-8111-111111111111',
    '{"name":"add","birthday":"add"}', '{"first_name":"Theo","last_name":"Park","birthday":{"month":7,"day":4}}');
  assert (select created_by from public.people where id = pid) = 'aaaaaaaa-0000-4000-8000-000000000001', 'created by owner';
  assert (select visibility from public.people where id = pid) = 'private', 'private by default';
  assert exists (select 1 from public.affiliations where person_id = pid and organization_id = '11111111-1111-4111-8111-111111111111'), 'office linked';

  -- Re-approving is refused.
  begin
    perform public.approve_share_submission(s_theo, 'create', null, null, '{}', '{"first_name":"Theo"}', true);
    raise exception 'FAIL: approved twice';
  exception when sqlstate 'P0001' then null; end;

  -- Deactivate the office link.
  update public.share_invites set status = 'deactivated' where id = '44444444-4444-4444-8444-444444444444';
  assert (select deactivated_at is not null from public.share_invites where id = '44444444-4444-4444-8444-444444444444'), 'deactivated_at set';
end $$;
reset role;

set local role service_role;
do $$ begin
  assert (select state from public.share_form_public(repeat('a', 64))) = 'inactive', 'deactivated link closed';
  assert (select result from public.share_form_submit(repeat('a', 64), '{"name":"Late"}', 'ip7')) = 'inactive', 'deactivated link refuses';
end $$;
reset role;

-- ---------- Permanent QR link, preferred contact, contact card ----------
set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-000000000001","role":"authenticated"}';
insert into public.share_invites (id, kind, label, from_name, questions, token_hash, token_sealed, is_permanent)
values ('66666666-6666-4666-8666-666666666666', 'individual', 'Permanent QR code', 'Nikki', array['name','contact','drink'], repeat('c', 64), 'sealed-3', true);
do $$ begin
  insert into public.share_invites (kind, label, questions, token_hash, token_sealed, is_permanent)
  values ('individual', 'Second permanent', array['name'], repeat('d', 64), 'sealed-4', true);
  raise exception 'FAIL: two permanent links';
exception when unique_violation then null; end $$;
do $$ begin
  update public.share_invites set token_hash = repeat('e', 64) where id = '66666666-6666-4666-8666-666666666666';
  raise exception 'FAIL: permanent link rotated';
exception when insufficient_privilege then null; end $$;
update public.share_invites set max_uses = 1, expires_at = now() - interval '1 day' where id = '66666666-6666-4666-8666-666666666666';
do $$ begin
  assert (select max_uses is null and expires_at is null from public.share_invites where id = '66666666-6666-4666-8666-666666666666'), 'permanent link never limited';
  assert (select is_permanent from public.share_invites where id = '66666666-6666-4666-8666-666666666666'), 'owner can read is_permanent';
end $$;
insert into public.contact_cards (full_name, phone, email, helper_url) values ('Test Owner', '555-010-0000', 'owner@example.test', 'https://example.test/f/x');
reset role;

set local role service_role;
do $$ begin
  assert (select result from public.share_form_submit(repeat('c', 64),
    '{"name":"Rosa Diaz","contact":{"method":"call_text","phone":"(555) 222-3333"}}', 'ipA')) = 'ok', 'permanent submit';
  assert (select result from public.share_form_submit(repeat('c', 64),
    '{"name":"Sam Wu","contact":{"method":"email","email":"sam@example.test"}}', 'ipB')) = 'ok', 'permanent submit 2';
  assert (select result from public.share_form_submit(repeat('c', 64),
    '{"name":"Sam Woo","contact":{"method":"email","email":"sam@example.test"}}', 'ipC')) = 'ok', 'permanent submit 3';
  assert (select state from public.share_form_public(repeat('c', 64))) = 'open', 'permanent stays open';
  assert (select full_name from public.share_form_contact_card(repeat('c', 64))) = 'Test Owner', 'card served';
  assert (select full_name from public.share_form_contact_card(repeat('b', 64))) = 'Test Owner', 'card served after one-use link is used';
  assert (select count(*) from public.share_form_contact_card(repeat('f', 64))) = 0, 'no card for unknown token';
end $$;
reset role;
set local role anon;
do $$ begin
  perform public.share_form_contact_card(repeat('c', 64));
  raise exception 'FAIL: anon called share_form_contact_card';
exception when insufficient_privilege then null; end $$;
do $$ begin
  perform 1 from public.contact_cards;
  raise exception 'FAIL: anon read contact_cards';
exception when insufficient_privilege then null; end $$;
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub":"bbbbbbbb-0000-4000-8000-000000000002","role":"authenticated"}';
do $$ begin
  assert (select count(*) from public.contact_cards) = 0, 'stranger sees no contact card';
end $$;
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub":"aaaaaaaa-0000-4000-8000-000000000001","role":"authenticated"}';
do $$
declare s_rosa uuid; s_sam uuid; s_sam2 uuid; pid uuid;
begin
  select id into s_rosa from public.share_submissions where answers->>'name' = 'Rosa Diaz';
  select id into s_sam  from public.share_submissions where answers->>'name' = 'Sam Wu';
  select id into s_sam2 from public.share_submissions where answers->>'name' = 'Sam Woo';
  pid := public.approve_share_submission(s_rosa, 'create', null, null, '{"name":"add","contact":"add"}',
    '{"first_name":"Rosa","last_name":"Diaz","contact":{"method":"call_text","phone":"(555) 222-3333"}}');
  assert (select preferred_contact_method::text from public.people where id = pid) = 'call_or_text', 'preferred method saved';
  assert (select value from public.contact_methods where person_id = pid and kind = 'phone' and is_primary) = '(555) 222-3333', 'phone saved as primary';

  pid := public.approve_share_submission(s_sam, 'create', null, null, '{"name":"add","contact":"add"}',
    '{"first_name":"Sam","last_name":"Wu","contact":{"method":"email","email":"Sam@Example.test"}}');
  assert (select value from public.contact_methods where person_id = pid and kind = 'email') = 'sam@example.test', 'email saved';

  -- A different name with the same email is refused as a duplicate.
  begin
    perform public.approve_share_submission(s_sam2, 'create', null, null, '{"name":"add","contact":"add"}',
      '{"first_name":"Samantha","last_name":"Woolf","contact":{"method":"email","email":"sam@example.test"}}');
    raise exception 'FAIL: same-email duplicate created';
  exception when unique_violation then null; end;

  -- Updating with the same email adds nothing twice.
  perform public.approve_share_submission(s_sam2, 'update', pid, null, '{"contact":"add"}',
    '{"contact":{"method":"text","email":"sam@example.test"}}');
  assert (select count(*) from public.contact_methods where person_id = pid and kind = 'email') = 1, 'no duplicate email';
  assert (select preferred_contact_method::text from public.people where id = pid) = 'email', 'add keeps the existing preference';
end $$;
reset role;

rollback;
\echo 'share_forms_test: ALL PASSED'
