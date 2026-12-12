-- The Nice List: row-level security.
-- Rules:
--  * Nobody signed out (anon) can read or write anything.
--  * People, offices and interactions are private to the user who created them
--    unless marked 'shared' (future team accounts).
--  * Details hanging off a person or office (preferences, dates, contact methods,
--    affiliations, tags, groups, custom values) follow their parent exactly.
--  * Labels (groups, tags, custom field definitions) belong to the account.
-- The API checks access too; RLS is the second wall.

do $$
declare t text;
begin
  foreach t in array array['people','organizations','affiliations','contact_methods',
    'preference_categories','preferences','important_dates','contact_groups',
    'contact_group_members','tags','taggings','custom_field_definitions',
    'custom_field_values','interactions','interaction_participants'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from anon, public', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- Owned records: people, organizations, interactions
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['people','organizations','interactions'] loop
    execute format($f$create policy "owner or shared can read" on public.%1$I
      for select to authenticated using (app.nl_can_see(account_id, created_by, visibility))$f$, t);
    execute format($f$create policy "members create own" on public.%1$I
      for insert to authenticated with check (
        created_by = auth.uid() and app.nl_can_edit(account_id, created_by, visibility))$f$, t);
    execute format($f$create policy "owner or shared editors update" on public.%1$I
      for update to authenticated using (app.nl_can_edit(account_id, created_by, visibility))
      with check (app.nl_can_edit(account_id, created_by, visibility))$f$, t);
    -- Only the creator can delete or change who created a record.
    execute format($f$create policy "owner deletes" on public.%1$I
      for delete to authenticated using (created_by = auth.uid() and app.is_account_member(account_id))$f$, t);
  end loop;
end $$;

-- Nobody can hand a record to someone else by rewriting created_by or account_id.
create or replace function app.nl_lock_ownership() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.created_by is distinct from old.created_by or new.account_id is distinct from old.account_id then
    raise exception 'created_by and account_id cannot be changed' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger people_lock_ownership        before update on public.people        for each row execute function app.nl_lock_ownership();
create trigger organizations_lock_ownership before update on public.organizations for each row execute function app.nl_lock_ownership();
create trigger interactions_lock_ownership  before update on public.interactions  for each row execute function app.nl_lock_ownership();

-- An office's parent must be visible to the person setting it.
create or replace function app.nl_check_parent_org() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.parent_org_id is not null and not exists (
      select 1 from public.organizations o where o.id = new.parent_org_id and o.account_id = new.account_id) then
    raise exception 'parent organization not found' using errcode = '23503';
  end if;
  return new;
end $$;
create trigger organizations_parent_check before insert or update of parent_org_id on public.organizations
  for each row execute function app.nl_check_parent_org();

-- ---------------------------------------------------------------------------
-- Details that hang off one person or one office
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['contact_methods','preferences','important_dates',
                           'contact_group_members','taggings','custom_field_values'] loop
    execute format($f$create policy "visible with parent" on public.%1$I
      for select to authenticated using (app.nl_can_see_subject(person_id, organization_id))$f$, t);
    execute format($f$create policy "editable with parent (insert)" on public.%1$I
      for insert to authenticated with check (app.nl_can_edit_subject(person_id, organization_id))$f$, t);
    execute format($f$create policy "editable with parent (update)" on public.%1$I
      for update to authenticated using (app.nl_can_edit_subject(person_id, organization_id))
      with check (app.nl_can_edit_subject(person_id, organization_id))$f$, t);
    execute format($f$create policy "editable with parent (delete)" on public.%1$I
      for delete to authenticated using (app.nl_can_edit_subject(person_id, organization_id))$f$, t);
  end loop;
end $$;

-- Affiliations need both the person and the office.
create policy "visible with both parents" on public.affiliations for select to authenticated
  using (app.nl_can_see_person(person_id) and app.nl_can_see_org(organization_id));
create policy "editable with both parents (insert)" on public.affiliations for insert to authenticated
  with check (app.nl_can_edit_person(person_id) and app.nl_can_see_org(organization_id));
create policy "editable with both parents (update)" on public.affiliations for update to authenticated
  using (app.nl_can_edit_person(person_id) and app.nl_can_see_org(organization_id))
  with check (app.nl_can_edit_person(person_id) and app.nl_can_see_org(organization_id));
create policy "editable with both parents (delete)" on public.affiliations for delete to authenticated
  using (app.nl_can_edit_person(person_id) or app.nl_can_edit_org(organization_id));

-- Participants need the interaction and the participant.
create or replace function app.nl_can_see_interaction(p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.interactions i
                 where i.id = p_id and app.nl_can_see(i.account_id, i.created_by, i.visibility))
$$;
create or replace function app.nl_can_edit_interaction(p_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.interactions i
                 where i.id = p_id and app.nl_can_edit(i.account_id, i.created_by, i.visibility))
$$;
create policy "visible with interaction and subject" on public.interaction_participants for select to authenticated
  using (app.nl_can_see_interaction(interaction_id) and app.nl_can_see_subject(person_id, organization_id));
create policy "editable with interaction (insert)" on public.interaction_participants for insert to authenticated
  with check (app.nl_can_edit_interaction(interaction_id) and app.nl_can_see_subject(person_id, organization_id));
create policy "editable with interaction (update)" on public.interaction_participants for update to authenticated
  using (app.nl_can_edit_interaction(interaction_id))
  with check (app.nl_can_edit_interaction(interaction_id) and app.nl_can_see_subject(person_id, organization_id));
create policy "editable with interaction (delete)" on public.interaction_participants for delete to authenticated
  using (app.nl_can_edit_interaction(interaction_id));

-- ---------------------------------------------------------------------------
-- Account-level labels
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['contact_groups','tags','custom_field_definitions'] loop
    execute format($f$create policy "members read" on public.%1$I
      for select to authenticated using (app.is_account_member(account_id))$f$, t);
    execute format($f$create policy "members insert" on public.%1$I
      for insert to authenticated with check (app.can_write(account_id))$f$, t);
    execute format($f$create policy "members update" on public.%1$I
      for update to authenticated using (app.can_write(account_id))
      with check (app.can_write(account_id))$f$, t);
    execute format($f$create policy "members delete" on public.%1$I
      for delete to authenticated using (app.can_write(account_id))$f$, t);
  end loop;
end $$;

-- Built-in groups can be renamed or recolored but not deleted.
create policy "system groups stay" on public.contact_groups as restrictive
  for delete to authenticated using (not is_system);

-- Preference categories: everyone reads the built-in list; accounts manage their own.
create policy "read system and own" on public.preference_categories for select to authenticated
  using (account_id is null or app.is_account_member(account_id));
create policy "insert own" on public.preference_categories for insert to authenticated
  with check (account_id is not null and app.can_write(account_id));
create policy "update own" on public.preference_categories for update to authenticated
  using (account_id is not null and app.can_write(account_id))
  with check (account_id is not null and app.can_write(account_id));
create policy "delete own" on public.preference_categories for delete to authenticated
  using (account_id is not null and app.can_write(account_id));

grant execute on all functions in schema app to authenticated, service_role;
