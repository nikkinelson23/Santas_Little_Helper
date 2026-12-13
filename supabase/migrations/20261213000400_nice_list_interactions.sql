-- The Nice List: conversation and visit history.
-- One interactions table covers conversations, calls, visits, meals and events,
-- past and planned. Participants link it to any number of people and offices.
-- Gifts and appreciation (appreciation thread) and reminders and visit plans
-- (reminders thread) live in their own migrations and point at these tables.

create type public.interaction_kind as enum
  ('conversation', 'visit', 'call', 'meal', 'event', 'message', 'delivery', 'other');
create type public.interaction_status as enum ('planned', 'completed', 'cancelled');

create table public.interactions (
  id            uuid primary key default gen_random_uuid(),
  account_id    uuid not null default app.current_account_id() references public.accounts(id) on delete cascade,
  created_by    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  visibility    public.visibility not null default 'private',
  kind          public.interaction_kind not null default 'conversation',
  status        public.interaction_status not null default 'completed',
  occurred_at   timestamptz not null default now(),  -- start time; in the future for planned visits
  duration_min  integer check (duration_min > 0),
  location      text,
  summary       text,          -- one line: "Dropped off bagels, met the new hygienist"
  body          text,          -- longer notes or a voice-note transcript
  source        public.fact_source not null default 'manual',
  source_ref    uuid,
  search_text   text generated always as (app.nl_normalize(app.nl_join(' ', summary, body, location))) stored,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index interactions_account_time on public.interactions(account_id, occurred_at desc);
create index interactions_search_trgm  on public.interactions using gin (search_text extensions.gin_trgm_ops);
create index interactions_search_fts   on public.interactions using gin (to_tsvector('simple', search_text));
create trigger interactions_updated_at before update on public.interactions
  for each row execute function app.set_updated_at();

create table public.interaction_participants (
  id               uuid primary key default gen_random_uuid(),
  account_id       uuid not null references public.accounts(id) on delete cascade,
  interaction_id   uuid not null references public.interactions(id) on delete cascade,
  person_id        uuid references public.people(id) on delete cascade,
  organization_id  uuid references public.organizations(id) on delete cascade,
  created_at       timestamptz not null default now(),
  constraint interaction_participants_one_subject check (num_nonnulls(person_id, organization_id) = 1)
);
create unique index interaction_participants_person on public.interaction_participants(interaction_id, person_id) where person_id is not null;
create unique index interaction_participants_org    on public.interaction_participants(interaction_id, organization_id) where organization_id is not null;
create index interaction_participants_person_idx on public.interaction_participants(person_id);
create index interaction_participants_org_idx    on public.interaction_participants(organization_id);

create or replace function app.nl_participant_account() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v uuid;
begin
  select account_id into new.account_id from public.interactions where id = new.interaction_id;
  if new.person_id is not null then
    select account_id into v from public.people where id = new.person_id;
  else
    select account_id into v from public.organizations where id = new.organization_id;
  end if;
  if new.account_id is null or v is distinct from new.account_id then
    raise exception 'interaction and participant must belong to the same account' using errcode = '23514';
  end if;
  return new;
end $$;
create trigger interaction_participants_account before insert or update
  on public.interaction_participants for each row execute function app.nl_participant_account();

-- people.last_contacted_at follows the latest completed interaction.
create or replace function app.nl_refresh_last_contacted(p_person uuid) returns void
language sql security definer set search_path = '' as $$
  update public.people p
     set last_contacted_at = (
       select max(i.occurred_at)
       from public.interaction_participants ip
       join public.interactions i on i.id = ip.interaction_id
       where ip.person_id = p_person and i.status = 'completed' and i.occurred_at <= now())
   where p.id = p_person
$$;

create or replace function app.nl_on_participant_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op in ('INSERT', 'UPDATE') and new.person_id is not null then
    perform app.nl_refresh_last_contacted(new.person_id);
  end if;
  if tg_op in ('DELETE', 'UPDATE') and old.person_id is not null then
    perform app.nl_refresh_last_contacted(old.person_id);
  end if;
  return null;
end $$;
create trigger interaction_participants_last_contacted
  after insert or update or delete on public.interaction_participants
  for each row execute function app.nl_on_participant_change();

create or replace function app.nl_on_interaction_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare r record;
begin
  for r in select person_id from public.interaction_participants
           where interaction_id = coalesce(new.id, old.id) and person_id is not null loop
    perform app.nl_refresh_last_contacted(r.person_id);
  end loop;
  return null;
end $$;
create trigger interactions_last_contacted
  after update of occurred_at, status on public.interactions
  for each row execute function app.nl_on_interaction_change();
