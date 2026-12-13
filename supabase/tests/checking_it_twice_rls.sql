-- Checking It Twice RLS and integrity tests. LOCAL database only.
\set ON_ERROR_STOP on
begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('00000000-0000-4000-8000-0000000000c1', 'casey.fictional@example.com', '{"display_name":"Casey Fictional"}'),
  ('00000000-0000-4000-8000-0000000000c2', 'drew.fictional@example.com', '{"display_name":"Drew Fictional"}');

-- ---- user 1 creates data -----------------------------------------------
set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000c1","role":"authenticated"}';

insert into public.people (id, first_name, last_name) values ('10000000-0000-4000-8000-000000000001', 'Priya', 'Raman');
insert into public.organizations (id, name) values ('20000000-0000-4000-8000-000000000001', 'Brightwater Dental');
insert into public.follow_up_policies (scope, every_days) values ('default', 45);
insert into public.follow_up_policies (scope, person_id, every_days) values ('contact', '10000000-0000-4000-8000-000000000001', 21);
insert into public.reminders (id, kind, title, person_id, due_on, dedupe_key, source)
  values ('30000000-0000-4000-8000-000000000001', 'birthday', 'Priya''s birthday', '10000000-0000-4000-8000-000000000001', '2027-01-03', 'birthday:contact:p1@2027-01-03', 'system');
insert into public.reminder_events (reminder_id, action) values ('30000000-0000-4000-8000-000000000001', 'created');
insert into public.visit_plans (id, visit_on) values ('40000000-0000-4000-8000-000000000001', '2026-12-15');
insert into public.visit_plan_stops (visit_plan_id, organization_id, position) values ('40000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 1);
insert into public.visit_checklist_items (visit_plan_id, organization_id, item_key, section, label, custom)
  values ('40000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'custom:1', 'bring', 'Holiday cookies', true);

do $$
declare n int;
begin
  -- duplicate dedupe key rejected
  begin
    insert into public.reminders (kind, title, due_on, dedupe_key) values ('custom', 'dup', '2027-01-03', 'birthday:contact:p1@2027-01-03');
    raise exception 'duplicate dedupe_key was accepted';
  exception when unique_violation then null; end;
  -- one default policy per user
  begin
    insert into public.follow_up_policies (scope, every_days) values ('default', 30);
    raise exception 'second default policy accepted';
  exception when unique_violation then null; end;
  -- completed needs a timestamp
  begin
    update public.reminders set status = 'completed' where id = '30000000-0000-4000-8000-000000000001';
    raise exception 'completed without completed_at accepted';
  exception when check_violation then null; end;
  -- client can't mark an integration verified
  begin
    insert into public.integration_connections (provider, status, last_verified_at) values ('google_calendar', 'verified', now());
    raise exception 'client inserted integration status';
  exception when insufficient_privilege then null; end;
  select count(*) into n from public.reminder_events where user_id = '00000000-0000-4000-8000-0000000000c1';
  if n <> 1 then raise exception 'event did not inherit owner'; end if;
end $$;

-- ---- user 2 must see none of it and can't point at user 1's records -----
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000c2","role":"authenticated"}';
do $$
declare n int;
begin
  select count(*) into n from public.reminders;              if n <> 0 then raise exception 'user 2 sees % reminders', n; end if;
  select count(*) into n from public.reminder_events;        if n <> 0 then raise exception 'user 2 sees events'; end if;
  select count(*) into n from public.follow_up_policies;     if n <> 0 then raise exception 'user 2 sees policies'; end if;
  select count(*) into n from public.visit_plans;            if n <> 0 then raise exception 'user 2 sees visit plans'; end if;
  select count(*) into n from public.visit_plan_stops;       if n <> 0 then raise exception 'user 2 sees stops'; end if;
  select count(*) into n from public.visit_checklist_items;  if n <> 0 then raise exception 'user 2 sees checklist'; end if;

  update public.reminders set title = 'hacked' where id = '30000000-0000-4000-8000-000000000001';
  get diagnostics n = row_count; if n <> 0 then raise exception 'user 2 updated a reminder'; end if;

  begin
    insert into public.reminders (kind, title, person_id, due_on, dedupe_key) values ('follow_up', 'x', '10000000-0000-4000-8000-000000000001', '2027-01-01', 'k');
    raise exception 'user 2 linked user 1 person';
  exception when raise_exception then
    if sqlerrm like 'user 2%' then raise; end if;
  end;
  begin
    insert into public.visit_plan_stops (visit_plan_id, organization_id, position) values ('40000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 2);
    raise exception 'user 2 added a stop to user 1 plan';
  exception when insufficient_privilege then null; end;
end $$;

-- ---- user 1 still sees their own ----------------------------------------
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-0000000000c1","role":"authenticated"}';
do $$
declare n int;
begin
  select count(*) into n from public.reminders where title = 'hacked'; if n <> 0 then raise exception 'reminder was changed'; end if;
  select count(*) into n from public.reminders;            if n <> 1 then raise exception 'user 1 sees % reminders', n; end if;
  select count(*) into n from public.visit_checklist_items; if n <> 1 then raise exception 'user 1 lost checklist'; end if;
end $$;

rollback;
\echo 'checking_it_twice_rls: PASSED'
