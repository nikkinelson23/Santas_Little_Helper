-- The Nice List: search and full profile reads.
-- All functions are SECURITY INVOKER, so row-level security decides what each
-- user can match or read.

-- ---------------------------------------------------------------------------
-- search_nice_list: one box that finds people and offices by name, company,
-- title, phone, email, preferences, dates, notes, conversation and visit
-- history, tags, groups and custom fields. Typo tolerant (trigram) and
-- accent-insensitive. Results are one row per person or office.
-- ---------------------------------------------------------------------------
create or replace function public.search_nice_list(
  q              text,
  entity_types   text[]  default array['person', 'organization'],
  group_id       uuid    default null,
  tag_id         uuid    default null,
  include_archived boolean default false,
  max_results    integer default 25
)
returns table (
  entity_type   text,
  entity_id     uuid,
  title         text,
  subtitle      text,
  matched_on    text,
  snippet       text,
  score         real
)
language sql stable security invoker set search_path = '' as $$
with params as (
  select app.nl_normalize(btrim(q)) as nq,
         websearch_to_tsquery('simple', app.nl_normalize(btrim(q))) as tsq,
         regexp_replace(q, '[^0-9]', '', 'g') as digits
),
hits as (
  -- people: names, company, title, notes
  select 'person'::text as et, p.id, 'profile'::text as matched_on, null::text as snippet,
         greatest(extensions.word_similarity(pr.nq, p.search_text),
                  extensions.similarity(pr.nq, p.name_key) * 1.2,
                  case when to_tsvector('simple', p.search_text) @@ pr.tsq then 0.9 else 0 end)::real as score
  from public.people p, params pr
  where (include_archived or p.archived_at is null)
    and (p.search_text operator(extensions.%>) pr.nq or p.name_key operator(extensions.%) pr.nq
         or to_tsvector('simple', p.search_text) @@ pr.tsq)
  union all
  -- organizations: name, city, notes
  select 'organization', o.id, 'profile', null,
         greatest(extensions.word_similarity(pr.nq, o.search_text),
                  extensions.similarity(pr.nq, o.name_key) * 1.2,
                  case when to_tsvector('simple', o.search_text) @@ pr.tsq then 0.9 else 0 end)::real
  from public.organizations o, params pr
  where (include_archived or o.archived_at is null)
    and (o.search_text operator(extensions.%>) pr.nq or o.name_key operator(extensions.%) pr.nq
         or to_tsvector('simple', o.search_text) @@ pr.tsq)
  union all
  -- phones and emails
  select case when c.person_id is not null then 'person' else 'organization' end,
         coalesce(c.person_id, c.organization_id), c.kind::text, c.value, 1.0::real
  from public.contact_methods c, params pr
  where (c.kind = 'email' and c.value_normalized like '%' || pr.nq || '%')
     or (c.kind = 'phone' and length(pr.digits) >= 4 and c.value_normalized like '%' || pr.digits || '%')
     or (c.kind not in ('email', 'phone') and c.value_normalized like '%' || pr.nq || '%')
  union all
  -- preferences: "oat milk", "peanut", "seahawks", "bagels"
  select case when f.person_id is not null then 'person' else 'organization' end,
         coalesce(f.person_id, f.organization_id), 'preference:' || cat.slug,
         cat.name || ': ' || f.value,
         greatest(extensions.word_similarity(pr.nq, f.search_text),
                  case when to_tsvector('simple', f.search_text) @@ pr.tsq then 0.85 else 0 end)::real
  from public.preferences f
  join public.preference_categories cat on cat.id = f.category_id, params pr
  where f.search_text operator(extensions.%>) pr.nq or to_tsvector('simple', f.search_text) @@ pr.tsq
  union all
  -- important dates by label
  select case when d.person_id is not null then 'person' else 'organization' end,
         coalesce(d.person_id, d.organization_id), 'date',
         coalesce(d.label, initcap(replace(d.kind::text, '_', ' '))) || ' ' || to_char(make_date(2000, d.month, d.day), 'Mon FMDD'),
         extensions.word_similarity(pr.nq, app.nl_normalize(coalesce(d.label, d.kind::text)))::real
  from public.important_dates d, params pr
  where app.nl_normalize(coalesce(d.label, '') || ' ' || d.kind::text) operator(extensions.%>) pr.nq
  union all
  -- conversation and visit history
  select case when ip.person_id is not null then 'person' else 'organization' end,
         coalesce(ip.person_id, ip.organization_id), 'interaction:' || i.kind::text,
         to_char(i.occurred_at, 'Mon FMDD, YYYY') || ': ' || left(coalesce(i.summary, i.body), 140),
         (greatest(extensions.word_similarity(pr.nq, i.search_text),
                   case when to_tsvector('simple', i.search_text) @@ pr.tsq then 0.8 else 0 end) * 0.9)::real
  from public.interactions i
  join public.interaction_participants ip on ip.interaction_id = i.id, params pr
  where i.search_text operator(extensions.%>) pr.nq or to_tsvector('simple', i.search_text) @@ pr.tsq
  union all
  -- custom fields
  select case when v.person_id is not null then 'person' else 'organization' end,
         coalesce(v.person_id, v.organization_id), 'custom_field',
         def.name || ': ' || (v.value #>> '{}'),
         extensions.word_similarity(pr.nq, v.search_text)::real
  from public.custom_field_values v
  join public.custom_field_definitions def on def.id = v.definition_id, params pr
  where v.search_text operator(extensions.%>) pr.nq
  union all
  -- tag or group name: typing "referral" lists everyone in Referral partners
  select case when tg.person_id is not null then 'person' else 'organization' end,
         coalesce(tg.person_id, tg.organization_id), 'tag', '#' || t.name, 0.75::real
  from public.taggings tg join public.tags t on t.id = tg.tag_id, params pr
  where app.nl_normalize(t.name::text) like pr.nq || '%'
  union all
  select case when gm.person_id is not null then 'person' else 'organization' end,
         coalesce(gm.person_id, gm.organization_id), 'group', g.name::text, 0.7::real
  from public.contact_group_members gm join public.contact_groups g on g.id = gm.group_id, params pr
  where app.nl_normalize(g.name::text) like pr.nq || '%'
),
best as (
  select distinct on (et, id) et, id, matched_on, snippet, score
  from hits
  where et = any(entity_types)
  order by et, id, score desc
)
select b.et, b.id,
       coalesce(p.display_name, o.name),
       case when p.id is not null then
              nullif(concat_ws(' · ', p.job_title,
                     coalesce(p.company_name, (select o2.name from public.affiliations a
                                               join public.organizations o2 on o2.id = a.organization_id
                                               where a.person_id = p.id and a.end_date is null
                                               order by a.is_primary desc limit 1))), '')
            else nullif(concat_ws(', ', o.city, o.region), '') end,
       b.matched_on, b.snippet, b.score
from best b
left join public.people p        on b.et = 'person'       and p.id = b.id
left join public.organizations o on b.et = 'organization' and o.id = b.id
where coalesce(p.id, o.id) is not null                   -- RLS filtered parents drop out here
  and (include_archived or coalesce(p.archived_at, o.archived_at) is null)
  and (search_nice_list.group_id is null or exists (
        select 1 from public.contact_group_members gm
        where gm.group_id = search_nice_list.group_id
          and (gm.person_id = b.id or gm.organization_id = b.id)))
  and (search_nice_list.tag_id is null or exists (
        select 1 from public.taggings tg
        where tg.tag_id = search_nice_list.tag_id
          and (tg.person_id = b.id or tg.organization_id = b.id)))
order by b.score desc, 3
limit least(greatest(max_results, 1), 100)
$$;

grant execute on function public.search_nice_list(text, text[], uuid, uuid, boolean, integer) to authenticated;
revoke execute on function public.search_nice_list(text, text[], uuid, uuid, boolean, integer) from anon, public;

-- ---------------------------------------------------------------------------
-- person_profile: everything about one person in one call, for the profile
-- screen and pre-visit briefings. Returns null if the person isn't visible.
-- ---------------------------------------------------------------------------
create or replace function public.person_profile(p_person_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select to_jsonb(p) - 'search_text' - 'name_key' || jsonb_build_object(
    'contact_methods', coalesce((select jsonb_agg(to_jsonb(c) - 'value_normalized' - 'account_id' order by c.is_primary desc, c.kind, c.created_at)
                                 from public.contact_methods c where c.person_id = p.id), '[]'),
    'organizations',   coalesce((select jsonb_agg(jsonb_build_object(
                                   'affiliation_id', a.id, 'organization_id', o.id, 'name', o.name, 'kind', o.kind,
                                   'role_title', a.role_title, 'department', a.department,
                                   'is_primary', a.is_primary, 'start_date', a.start_date, 'end_date', a.end_date)
                                   order by a.end_date nulls first, a.is_primary desc)
                                 from public.affiliations a join public.organizations o on o.id = a.organization_id
                                 where a.person_id = p.id), '[]'),
    'preferences',     coalesce((select jsonb_agg(jsonb_build_object(
                                   'id', f.id, 'category', cat.slug, 'category_name', cat.name, 'value', f.value,
                                   'details', f.details, 'sentiment', f.sentiment, 'is_sensitive', f.is_sensitive,
                                   'source', f.source, 'confirmed_at', f.confirmed_at, 'noted_on', f.noted_on)
                                   order by cat.sort_order, f.created_at)
                                 from public.preferences f join public.preference_categories cat on cat.id = f.category_id
                                 where f.person_id = p.id), '[]'),
    'important_dates', coalesce((select jsonb_agg(to_jsonb(d) - 'account_id' - 'person_id' - 'organization_id'
                                   || jsonb_build_object('next_on', public.next_occurrence(d.month, d.day))
                                   order by public.next_occurrence(d.month, d.day))
                                 from public.important_dates d where d.person_id = p.id), '[]'),
    'groups',          coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name, 'color', g.color) order by g.sort_order, g.name)
                                 from public.contact_group_members gm join public.contact_groups g on g.id = gm.group_id
                                 where gm.person_id = p.id), '[]'),
    'tags',            coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'color', t.color) order by t.name)
                                 from public.taggings tg join public.tags t on t.id = tg.tag_id
                                 where tg.person_id = p.id), '[]'),
    'custom_fields',   coalesce((select jsonb_agg(jsonb_build_object('definition_id', def.id, 'name', def.name,
                                   'field_type', def.field_type, 'value', v.value) order by def.sort_order, def.name)
                                 from public.custom_field_values v join public.custom_field_definitions def on def.id = v.definition_id
                                 where v.person_id = p.id and def.archived_at is null), '[]'),
    'recent_interactions', coalesce((select jsonb_agg(x order by x->>'occurred_at' desc) from (
                                 select jsonb_build_object('id', i.id, 'kind', i.kind, 'status', i.status,
                                   'occurred_at', i.occurred_at, 'summary', i.summary, 'location', i.location) as x
                                 from public.interactions i
                                 join public.interaction_participants ip on ip.interaction_id = i.id
                                 where ip.person_id = p.id and i.status <> 'planned'
                                 order by i.occurred_at desc limit 20) s), '[]'),
    'upcoming_interactions', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'kind', i.kind,
                                   'occurred_at', i.occurred_at, 'summary', i.summary, 'location', i.location) order by i.occurred_at)
                                 from public.interactions i
                                 join public.interaction_participants ip on ip.interaction_id = i.id
                                 where ip.person_id = p.id and i.status = 'planned'), '[]')
  )
  from public.people p
  where p.id = p_person_id
$$;

-- ---------------------------------------------------------------------------
-- organization_profile: the office as a whole, plus each person's own
-- favorites and allergies, so a treat run works for everyone.
-- ---------------------------------------------------------------------------
create or replace function public.organization_profile(p_org_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select to_jsonb(o) - 'search_text' - 'name_key' || jsonb_build_object(
    'parent', (select jsonb_build_object('id', po.id, 'name', po.name) from public.organizations po where po.id = o.parent_org_id),
    'branches', coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'city', b.city) order by b.name)
                          from public.organizations b where b.parent_org_id = o.id and b.archived_at is null), '[]'),
    'contact_methods', coalesce((select jsonb_agg(to_jsonb(c) - 'value_normalized' - 'account_id' order by c.is_primary desc, c.kind)
                                 from public.contact_methods c where c.organization_id = o.id), '[]'),
    'preferences',     coalesce((select jsonb_agg(jsonb_build_object(
                                   'id', f.id, 'category', cat.slug, 'category_name', cat.name, 'value', f.value,
                                   'details', f.details, 'sentiment', f.sentiment, 'is_sensitive', f.is_sensitive)
                                   order by cat.sort_order, f.created_at)
                                 from public.preferences f join public.preference_categories cat on cat.id = f.category_id
                                 where f.organization_id = o.id), '[]'),
    'important_dates', coalesce((select jsonb_agg(to_jsonb(d) - 'account_id' - 'person_id' - 'organization_id'
                                   || jsonb_build_object('next_on', public.next_occurrence(d.month, d.day)))
                                 from public.important_dates d where d.organization_id = o.id), '[]'),
    'people', coalesce((select jsonb_agg(jsonb_build_object(
                          'person_id', p.id, 'display_name', p.display_name, 'photo_path', p.photo_path,
                          'role_title', a.role_title, 'department', a.department,
                          'preferred_contact_method', p.preferred_contact_method,
                          'last_contacted_at', p.last_contacted_at,
                          'birthday', (select jsonb_build_object('month', d.month, 'day', d.day,
                                         'next_on', public.next_occurrence(d.month, d.day))
                                       from public.important_dates d where d.person_id = p.id and d.kind = 'birthday'),
                          'favorites', coalesce((select jsonb_agg(jsonb_build_object('category', cat.slug, 'value', f.value, 'sentiment', f.sentiment) order by cat.sort_order)
                                       from public.preferences f join public.preference_categories cat on cat.id = f.category_id
                                       where f.person_id = p.id and not f.is_sensitive), '[]'),
                          'dietary_and_allergies', coalesce((select jsonb_agg(jsonb_build_object('category', cat.slug, 'value', f.value))
                                       from public.preferences f join public.preference_categories cat on cat.id = f.category_id
                                       where f.person_id = p.id and cat.slug in ('dietary', 'allergies')), '[]'))
                          order by a.is_primary desc, p.last_name, p.first_name)
                        from public.affiliations a join public.people p on p.id = a.person_id
                        where a.organization_id = o.id and a.end_date is null and p.archived_at is null), '[]'),
    -- Everyone's dietary needs at a glance, for ordering treats.
    'dietary_summary', coalesce((select jsonb_agg(distinct f.value)
                        from public.affiliations a
                        join public.preferences f on f.person_id = a.person_id
                        join public.preference_categories cat on cat.id = f.category_id
                        where a.organization_id = o.id and a.end_date is null and cat.slug in ('dietary', 'allergies')), '[]'),
    'past_visits', coalesce((select jsonb_agg(x order by x->>'occurred_at' desc) from (
                        select jsonb_build_object('id', i.id, 'kind', i.kind, 'occurred_at', i.occurred_at,
                          'summary', i.summary, 'location', i.location) as x
                        from public.interactions i
                        join public.interaction_participants ip on ip.interaction_id = i.id
                        where ip.organization_id = o.id and i.status = 'completed'
                        order by i.occurred_at desc limit 20) s), '[]'),
    'upcoming_visits', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'kind', i.kind,
                          'occurred_at', i.occurred_at, 'summary', i.summary) order by i.occurred_at)
                        from public.interactions i
                        join public.interaction_participants ip on ip.interaction_id = i.id
                        where ip.organization_id = o.id and i.status = 'planned'), '[]'),
    'groups', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name))
                        from public.contact_group_members gm join public.contact_groups g on g.id = gm.group_id
                        where gm.organization_id = o.id), '[]'),
    'tags', coalesce((select jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name))
                        from public.taggings tg join public.tags t on t.id = tg.tag_id
                        where tg.organization_id = o.id), '[]'),
    'custom_fields', coalesce((select jsonb_agg(jsonb_build_object('definition_id', def.id, 'name', def.name,
                        'field_type', def.field_type, 'value', v.value))
                        from public.custom_field_values v join public.custom_field_definitions def on def.id = v.definition_id
                        where v.organization_id = o.id and def.archived_at is null), '[]')
  )
  from public.organizations o
  where o.id = p_org_id
$$;

grant execute on function public.person_profile(uuid), public.organization_profile(uuid),
  public.next_occurrence(int, int, date) to authenticated;
revoke execute on function public.person_profile(uuid), public.organization_profile(uuid) from anon, public;
