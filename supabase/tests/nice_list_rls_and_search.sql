-- The Nice List: access control, validation, profile and search tests.
-- LOCAL ONLY (scripts/nice-list-test.sh). Fictional users and data.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000000a1', 'casey.fictional@example.com', '{"display_name":"Casey Demo"}'),
  ('00000000-0000-4000-8000-0000000000b2', 'riley.fictional@example.com', '{"display_name":"Riley Demo"}');

select app.nl_seed_demo('00000000-0000-4000-8000-0000000000a1');

create temp table ctx as
select (select default_account_id from public.profiles where id = '00000000-0000-4000-8000-0000000000a1') as acct_a,
       (select default_account_id from public.profiles where id = '00000000-0000-4000-8000-0000000000b2') as acct_b,
       (select id from public.people where first_name = 'Priya') as priya,
       (select id from public.people where first_name = 'Marcus') as marcus,
       (select id from public.organizations where name = 'Brightwater Dental') as bw;
grant select on ctx to authenticated, anon;

do $$ begin
  assert (select count(*) from public.contact_groups g join ctx on g.account_id = ctx.acct_b where g.is_system) = 4,
    'sign-up should create the 4 built-in groups';
  assert (select count(*) from public.people) = 14, 'seed should create 14 people';
end $$;

-- ===== User A: owner of the demo data ======================================
set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000a1","role":"authenticated"}';

do $$
declare r record; p jsonb; o jsonb; new_id uuid; ok boolean;
begin
  assert (select count(*) from public.people) = 14, 'A sees all 14 people';
  assert (select count(*) from public.organizations) = 6, 'A sees all 6 organizations';

  -- Profiles start small: a first name is enough, no name at all is refused.
  insert into public.people(first_name) values ('Wren') returning id into new_id;
  assert (select account_id from public.people where id = new_id) = (select acct_a from ctx), 'account_id defaults';
  assert (select visibility from public.people where id = new_id) = 'private', 'private by default';
  begin
    insert into public.people(job_title) values ('Mystery');
    raise exception 'nameless person was accepted';
  exception when check_violation then null; end;

  -- Child rows inherit account_id; sensitive category flags the row.
  insert into public.preferences(person_id, category_id, value)
    values (new_id, (select id from public.preference_categories where slug = 'allergies' and account_id is null), 'Shellfish');
  assert (select is_sensitive from public.preferences where person_id = new_id), 'allergy is sensitive';

  -- Validation
  begin
    insert into public.important_dates(person_id, kind, month, day) values (new_id, 'birthday', 2, 30);
    raise exception 'Feb 30 accepted';
  exception when check_violation then null; end;
  insert into public.important_dates(person_id, kind, month, day) values (new_id, 'birthday', 2, 29);
  assert public.next_occurrence(2, 29, '2027-01-01') = '2027-02-28', 'leap day falls back in non-leap years';
  assert public.next_occurrence(12, 19, '2026-12-20') = '2027-12-19', 'next occurrence rolls to next year';
  begin
    insert into public.contact_methods(person_id, kind, value) values (new_id, 'email', 'not-an-email');
    raise exception 'bad email accepted';
  exception when check_violation then null; end;
  begin
    insert into public.custom_field_values(person_id, definition_id, value)
      values (new_id, (select id from public.custom_field_definitions where name = 'Referral tier'), '"Platinum"');
    raise exception 'invalid select option accepted';
  exception when invalid_parameter_value then null; end;
  begin
    update public.people set created_by = '00000000-0000-4000-8000-0000000000b2' where id = new_id;
    raise exception 'ownership change accepted';
  exception when insufficient_privilege then null; end;

  -- last_contacted_at follows completed interactions
  assert (select last_contacted_at between now() - interval '6 days' and now() - interval '4 days'
          from public.people where id = (select marcus from ctx)), 'Marcus last contacted ~5 days ago';

  -- Full profiles
  p := public.person_profile((select priya from ctx));
  assert p->>'display_name' = 'Priya Raman', 'person profile name';
  assert jsonb_array_length(p->'preferences') = 6, 'Priya has 6 preferences';
  assert jsonb_array_length(p->'upcoming_interactions') = 1, 'Priya has 1 upcoming visit';
  assert p->'organizations'->0->>'name' = 'Brightwater Dental', 'Priya works at Brightwater';
  assert p ? 'search_text' = false, 'internal columns hidden';

  o := public.organization_profile((select bw from ctx));
  assert jsonb_array_length(o->'people') = 3, 'Brightwater has 3 current people';
  assert o->'dietary_summary' @> '["Tree nuts","Vegetarian"]', 'office dietary summary';
  assert jsonb_array_length(o->'branches') = 1, 'Brightwater has a branch';
  assert jsonb_array_length(o->'past_visits') = 1 and jsonb_array_length(o->'upcoming_visits') = 1, 'office visits';

  -- Search
  for r in select * from (values
      ('oat milk', 'Jordan Avery'), ('oat milk', 'Priya Raman'),
      ('seahawks', 'Marcus Lee'), ('peanut', 'Marcus Lee'),
      ('bagels', 'Brightwater Dental'), ('Priya Ramen', 'Priya Raman'),
      ('tomas', 'Tomás Herrera'), ('555-0101', 'Priya Raman'),
      ('referral', 'Ravi Desai'), ('half marathon', 'Jordan Avery'),
      ('pottery', 'Dana Okafor'), ('gold', 'Ravi Desai'),
      ('popcorn', 'Harbor & Pine Realty'), ('cortado', 'Nell'),
      ('brightwater.example', 'Priya Raman'), ('fishing trip', 'Tomás Herrera'),
      ('Westminster', 'Brightwater Dental North')) as t(q, expected) loop
    select exists (select 1 from public.search_nice_list(r.q) s where s.title = r.expected) into ok;
    if not ok then raise exception 'search "%" did not find %', r.q, r.expected; end if;
  end loop;
  assert (select count(*) from public.search_nice_list('bagels', array['person'])) = 0
      or not exists (select 1 from public.search_nice_list('bagels', array['person']) where entity_type = 'organization'),
    'entity type filter';
  assert not exists (select 1 from public.search_nice_list('oat milk',
      group_id => (select id from public.contact_groups where slug = 'personal')) where title = 'Jordan Avery'),
    'group filter excludes non-members';
end $$;

-- ===== User B: a different account sees nothing ============================
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000b2","role":"authenticated"}';
do $$
declare n int;
begin
  assert (select count(*) from public.people) = 0, 'B sees no people';
  assert (select count(*) from public.preferences) = 0, 'B sees no preferences';
  assert (select count(*) from public.interactions) = 0, 'B sees no interactions';
  assert (select count(*) from public.search_nice_list('priya')) = 0, 'B search finds nothing';
  assert public.person_profile((select priya from ctx)) is null, 'B cannot read profile';
  update public.people set notes = 'hacked' where id = (select priya from ctx);
  get diagnostics n = row_count;
  assert n = 0, 'B cannot update A''s person';
  begin
    insert into public.preferences(person_id, category_id, value)
      values ((select priya from ctx), (select id from public.preference_categories where slug = 'other' and account_id is null), 'x');
    raise exception 'B wrote to A''s person';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.people(account_id, first_name) values ((select acct_a from ctx), 'Intruder');
    raise exception 'B inserted into A''s account';
  exception when insufficient_privilege then null; end;
end $$;

-- ===== Private within a shared account ======================================
reset role;
insert into public.account_members(account_id, user_id, role)
  select acct_a, '00000000-0000-4000-8000-0000000000b2', 'member' from ctx;

set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000b2","role":"authenticated"}';
do $$ begin
  assert (select count(*) from public.people) = 0, 'teammate cannot see private profiles';
end $$;

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000a1","role":"authenticated"}';
update public.people set visibility = 'shared' where id = (select priya from ctx);

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000b2","role":"authenticated"}';
do $$ declare n int; begin
  assert (select count(*) from public.people) = 1, 'teammate sees the shared profile only';
  assert (select count(*) from public.preferences where person_id = (select priya from ctx)) = 6, 'shared profile details visible';
  update public.people set preferred_contact_notes = 'Text before noon' where id = (select priya from ctx);
  get diagnostics n = row_count;
  assert n = 1, 'member can edit a shared profile';
  delete from public.people where id = (select priya from ctx);
  get diagnostics n = row_count;
  assert n = 0, 'only the creator can delete';
end $$;

reset role;
update public.account_members set role = 'viewer'
  where user_id = '00000000-0000-4000-8000-0000000000b2' and account_id = (select acct_a from ctx);
set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000b2","role":"authenticated"}';
do $$ declare n int; begin
  update public.people set notes = 'viewer edit' where id = (select priya from ctx);
  get diagnostics n = row_count;
  assert n = 0, 'viewer cannot edit';
end $$;

-- ===== Signed out =============================================================
set local role anon;
do $$ begin
  perform 1 from public.people;
  raise exception 'anon read people';
exception when insufficient_privilege then null; end $$;

rollback;
\echo 'nice_list_rls_and_search: all checks passed'
