-- The Nice List: FICTIONAL demo data for local and staging only.
-- Every name, business, phone number and address here is invented. Any
-- resemblance to real people or companies is unintended. Phone numbers use the
-- reserved 555-01xx range and emails use example.com.
--
-- Usage (as a database admin, never from the app):
--   select app.nl_seed_demo('<auth user id>');
-- The user must already exist and own an account. Safe to run once per user.

create or replace function app.nl_seed_demo(p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  acct uuid;
  g_personal uuid; g_prof uuid; g_net uuid; g_ref uuid; g_vip uuid;
  t_coffee uuid; t_holiday uuid;
  cf_parking uuid; cf_tier uuid;
  bw uuid; bw_north uuid; jl uuid; hp uuid; cc uuid; sb uuid;
  priya uuid; tomas uuid; aisha uuid; ben uuid; marcus uuid; dana uuid; jordan uuid;
  lena uuid; ravi uuid; sofia uuid; elliot uuid; grace uuid; omar uuid; nell uuid;
  i uuid;
  cat jsonb;
begin
  select account_id into acct from public.account_members where user_id = p_user and role::text = 'owner' limit 1;
  if acct is null then raise exception 'user % has no account', p_user; end if;
  if exists (select 1 from public.people where account_id = acct and created_by = p_user and notes like '%[demo]%') then
    raise notice 'demo data already present'; return;
  end if;

  perform app.nl_seed_account_defaults(acct, p_user);
  select jsonb_object_agg(slug, id) into cat from public.preference_categories where account_id is null;
  select id into g_personal from public.contact_groups where account_id = acct and slug = 'personal';
  select id into g_prof     from public.contact_groups where account_id = acct and slug = 'professional';
  select id into g_net      from public.contact_groups where account_id = acct and slug = 'networking';
  select id into g_ref      from public.contact_groups where account_id = acct and slug = 'referral_partners';
  insert into public.contact_groups(account_id, created_by, name, color) values (acct, p_user, 'Holiday card list', '#7A1E3A') returning id into g_vip;
  insert into public.tags(account_id, created_by, name, color) values (acct, p_user, 'coffee-run', '#6B4F3A') returning id into t_coffee;
  insert into public.tags(account_id, created_by, name, color) values (acct, p_user, 'holiday-gift-2026', '#C8102E') returning id into t_holiday;
  insert into public.custom_field_definitions(account_id, created_by, applies_to, name, field_type)
    values (acct, p_user, 'organization', 'Parking', 'long_text') returning id into cf_parking;
  insert into public.custom_field_definitions(account_id, created_by, applies_to, name, field_type, options)
    values (acct, p_user, 'person', 'Referral tier', 'select', array['Gold','Silver','New']) returning id into cf_tier;

  -- Offices ------------------------------------------------------------------
  insert into public.organizations(account_id, created_by, name, kind, website, address_line1, city, region, postal_code,
      lat, lng, time_zone, business_hours, business_hours_notes, best_visit_times, best_visit_notes, size_band, approx_headcount, notes)
  values (acct, p_user, 'Brightwater Dental', 'business', 'https://brightwater.example.com', '410 Lakeview Ave', 'Denver', 'CO', '80203',
      39.7310, -104.9790, 'America/Denver',
      '{"mon":[{"open":"08:00","close":"17:00"}],"tue":[{"open":"08:00","close":"17:00"}],"wed":[{"open":"08:00","close":"17:00"}],"thu":[{"open":"08:00","close":"17:00"}],"fri":[{"open":"08:00","close":"13:00"}]}',
      'Closed for lunch 12 to 1', '{"tue":[{"open":"14:00","close":"16:00"}],"thu":[{"open":"14:00","close":"16:00"}]}',
      'Tue or Thu after 2pm. Avoid Monday mornings.', '16-50', 22, 'Main office. Team loves Friday bagels. [demo]')
  returning id into bw;
  insert into public.organizations(account_id, created_by, name, kind, parent_org_id, address_line1, city, region, postal_code,
      time_zone, size_band, approx_headcount, best_visit_notes, notes)
  values (acct, p_user, 'Brightwater Dental North', 'office', bw, '88 Ridge Rd', 'Westminster', 'CO', '80031',
      'America/Denver', '6-15', 9, 'Fridays before 11am', 'Satellite office. [demo]')
  returning id into bw_north;
  insert into public.organizations(account_id, created_by, name, kind, website, address_line1, city, region, postal_code,
      time_zone, size_band, approx_headcount, best_visit_notes, notes)
  values (acct, p_user, 'Juniper Lane Studio', 'business', 'https://juniperlane.example.com', '1200 Market St, Suite 4', 'Boulder', 'CO', '80302',
      'America/Denver', '6-15', 6, 'Late morning. They do a team lunch on Wednesdays.', 'Design agency. Prefers handwritten thank-you cards. [demo]')
  returning id into jl;
  insert into public.organizations(account_id, created_by, name, kind, address_line1, city, region, postal_code,
      time_zone, size_band, approx_headcount, notes)
  values (acct, p_user, 'Harbor & Pine Realty', 'office', '77 Harbor Way', 'Golden', 'CO', '80401', 'America/Denver', '1-5', 3,
      'Holiday gift history for two years. [demo]')
  returning id into hp;
  insert into public.organizations(account_id, created_by, name, kind, city, region, time_zone, size_band, notes)
  values (acct, p_user, 'Cedar Creek Family Practice', 'office', 'Lakewood', 'CO', 'America/Denver', '16-50', 'Referral partner office. [demo]')
  returning id into cc;
  insert into public.organizations(account_id, created_by, name, kind, city, region, notes)
  values (acct, p_user, 'Summit Bakers Guild', 'club', 'Denver', 'CO', 'Networking group, meets first Thursday. [demo]')
  returning id into sb;

  insert into public.contact_methods(person_id, organization_id, kind, label, value, is_primary) values
    (null, bw, 'phone', 'Front desk', '(303) 555-0142', true),
    (null, bw, 'email', 'Office', 'hello@brightwater.example.com', true),
    (null, bw_north, 'phone', 'Front desk', '(303) 555-0177', true),
    (null, jl, 'phone', 'Studio', '(720) 555-0110', true),
    (null, hp, 'phone', 'Office', '(303) 555-0190', true);

  insert into public.preferences(organization_id, category_id, value, details, sentiment) values
    (bw, (cat->>'office_treats')::uuid, 'Bagels and cream cheese', 'Friday mornings, at least 2 dozen', 'likes'),
    (bw, (cat->>'office_treats')::uuid, 'Fruit tray', 'Good option for the hygienists', 'likes'),
    (bw, (cat->>'office_preferences')::uuid, 'Nut-free kitchen', 'Shared fridge is nut-free', 'avoid'),
    (bw, (cat->>'office_preferences')::uuid, 'Drop off at the side door', null, 'neutral'),
    (bw_north, (cat->>'office_treats')::uuid, 'Breakfast burritos', null, 'likes'),
    (jl, (cat->>'office_treats')::uuid, 'Local pastries from a neighborhood bakery', null, 'likes'),
    (jl, (cat->>'office_preferences')::uuid, 'Handwritten thank-you cards', 'They pin them on the studio wall', 'likes'),
    (hp, (cat->>'office_treats')::uuid, 'Popcorn tins', 'Holiday favorite two years running', 'likes');

  insert into public.important_dates(organization_id, kind, label, month, day, year) values
    (bw, 'office_anniversary', 'Office anniversary', 5, 12, 2011);
  insert into public.custom_field_values(organization_id, definition_id, value) values
    (bw, cf_parking, '"Visitor spots behind the building"');

  -- People -------------------------------------------------------------------
  insert into public.people(account_id, created_by, first_name, last_name, job_title, preferred_contact_method, preferred_contact_notes, relationship_type, how_met, contact_cadence_days, notes)
  values (acct, p_user, 'Priya', 'Raman', 'Office manager', 'text', 'Text first, calls after 3pm', 'client', 'Intro from Tomas at a lunch-and-learn', 30, 'Daughter starts college in Denver next fall; she is nervous about it. [demo]') returning id into priya;
  insert into public.people(account_id, created_by, first_name, last_name, job_title, preferred_contact_method, relationship_type, notes)
  values (acct, p_user, 'Tomás', 'Herrera', 'Dentist and owner', 'email', 'client', 'Runs the Saturday clinic once a month. [demo]') returning id into tomas;
  insert into public.people(account_id, created_by, first_name, last_name, job_title, preferred_contact_method, notes)
  values (acct, p_user, 'Aisha', 'Bello', 'Hygienist', 'in_person', 'New this fall. [demo]') returning id into aisha;
  insert into public.people(account_id, created_by, first_name, last_name, nickname, job_title, notes)
  values (acct, p_user, 'Benjamin', 'Cho', 'Ben', 'Front desk lead', 'Knows everyone''s schedule. [demo]') returning id into ben;
  insert into public.people(account_id, created_by, first_name, last_name, preferred_contact_method, relationship_type, how_met, contact_cadence_days, notes)
  values (acct, p_user, 'Marcus', 'Lee', 'text', 'friend', 'College roommate', 14, 'Personal friend. [demo]') returning id into marcus;
  insert into public.people(account_id, created_by, first_name, last_name, company_name, job_title, preferred_contact_method, relationship_type, contact_cadence_days, notes)
  values (acct, p_user, 'Dana', 'Okafor', 'Northfield Analytics', 'Data lead', 'call', 'former colleague', 45, 'Partner is Sam. [demo]') returning id into dana;
  insert into public.people(account_id, created_by, first_name, last_name, pronouns, job_title, preferred_contact_method, relationship_type, notes)
  values (acct, p_user, 'Jordan', 'Avery', 'they/them', 'Creative director', 'email', 'client', 'Training for a half marathon in April. [demo]') returning id into jordan;
  insert into public.people(account_id, created_by, first_name, last_name, job_title, notes)
  values (acct, p_user, 'Lena', 'Fischer', 'Studio manager', '[demo]') returning id into lena;
  insert into public.people(account_id, created_by, first_name, last_name, job_title, preferred_contact_method, relationship_type, notes)
  values (acct, p_user, 'Ravi', 'Desai', 'Broker', 'call', 'referral partner', 'Sends two or three referrals a quarter. [demo]') returning id into ravi;
  insert into public.people(account_id, created_by, first_name, last_name, job_title, notes)
  values (acct, p_user, 'Sofía', 'Navarro', 'Agent', '[demo]') returning id into sofia;
  insert into public.people(account_id, created_by, first_name, last_name, job_title, relationship_type, notes)
  values (acct, p_user, 'Elliot', 'Grant', 'Practice administrator', 'referral partner', '[demo]') returning id into elliot;
  insert into public.people(account_id, created_by, first_name, last_name, relationship_type, how_met, notes)
  values (acct, p_user, 'Grace', 'Whitfield', 'networking', 'Summit Bakers Guild', 'Bakes for the guild raffle. [demo]') returning id into grace;
  insert into public.people(account_id, created_by, first_name, last_name, notes)
  values (acct, p_user, 'Omar', 'Haddad', 'Neighbor. [demo]') returning id into omar;
  -- A profile that has only a first name, to show profiles can start small.
  insert into public.people(account_id, created_by, first_name, notes)
  values (acct, p_user, 'Nell', 'Met at the coffee cart, works somewhere downtown. [demo]') returning id into nell;

  insert into public.affiliations(person_id, organization_id, role_title, department, is_primary, start_date) values
    (priya, bw, 'Office manager', 'Front office', true, '2019-03-01'),
    (tomas, bw, 'Dentist and owner', null, true, '2011-05-12'),
    (tomas, bw_north, 'Dentist', null, false, '2020-01-15'),
    (aisha, bw, 'Hygienist', 'Clinical', true, '2026-09-08'),
    (ben, bw_north, 'Front desk lead', 'Front office', true, '2022-06-01'),
    (jordan, jl, 'Creative director', null, true, '2021-02-01'),
    (lena, jl, 'Studio manager', null, true, '2023-04-17'),
    (ravi, hp, 'Broker', null, true, null),
    (sofia, hp, 'Agent', null, true, null),
    (elliot, cc, 'Practice administrator', null, true, null),
    (grace, sb, 'Member', null, true, null);
  -- Someone who moved on keeps their history.
  insert into public.affiliations(person_id, organization_id, role_title, is_primary, start_date, end_date)
    values (dana, jl, 'Strategist', false, '2018-01-08', '2023-06-30');

  insert into public.contact_methods(person_id, organization_id, kind, label, value, is_primary) values
    (priya, null, 'phone', 'Mobile', '(303) 555-0101', true),
    (priya, null, 'email', 'Work', 'priya.raman@brightwater.example.com', true),
    (tomas, null, 'email', 'Work', 'dr.herrera@brightwater.example.com', true),
    (marcus, null, 'phone', 'Mobile', '(206) 555-0123', true),
    (dana, null, 'phone', 'Mobile', '(312) 555-0188', true),
    (dana, null, 'email', 'Personal', 'dana.okafor@example.com', false),
    (jordan, null, 'email', 'Work', 'jordan@juniperlane.example.com', true),
    (jordan, null, 'social', 'Instagram', '@jordan.makes', false),
    (ravi, null, 'phone', 'Mobile', '(303) 555-0155', true),
    (elliot, null, 'email', 'Work', 'egrant@cedarcreek.example.com', true);

  insert into public.preferences(person_id, category_id, value, details, sentiment, source) values
    (priya, (cat->>'coffee_drinks')::uuid, 'Decaf oat-milk latte', 'Switched to decaf in November', 'likes', 'voice'),
    (priya, (cat->>'flowers')::uuid, 'Peonies', null, 'likes', 'manual'),
    (priya, (cat->>'colors')::uuid, 'Teal', null, 'likes', 'manual'),
    (priya, (cat->>'snacks_desserts')::uuid, 'Lemon bars', null, 'likes', 'manual'),
    (priya, (cat->>'family_pets')::uuid, 'Daughter Maya, starting college next fall', null, 'neutral', 'voice'),
    (priya, (cat->>'dietary')::uuid, 'Vegetarian', null, 'neutral', 'share_form'),
    (tomas, (cat->>'coffee_drinks')::uuid, 'Double espresso', null, 'likes', 'manual'),
    (tomas, (cat->>'sports_teams')::uuid, 'Colorado Avalanche', null, 'likes', 'manual'),
    (tomas, (cat->>'hobbies')::uuid, 'Fly fishing', null, 'likes', 'manual'),
    (aisha, (cat->>'allergies')::uuid, 'Tree nuts', 'Carries an EpiPen', 'avoid', 'manual'),
    (aisha, (cat->>'snacks_desserts')::uuid, 'Dark chocolate', null, 'likes', 'manual'),
    (ben, (cat->>'coffee_drinks')::uuid, 'Iced cold brew, black', null, 'likes', 'manual'),
    (ben, (cat->>'dietary')::uuid, 'Gluten-free', null, 'neutral', 'manual'),
    (marcus, (cat->>'sports_teams')::uuid, 'Seattle Seahawks', null, 'likes', 'manual'),
    (marcus, (cat->>'allergies')::uuid, 'Peanuts', null, 'avoid', 'manual'),
    (marcus, (cat->>'restaurants')::uuid, 'Pho Saigon Corner', 'Always gets the brisket pho', 'likes', 'manual'),
    (marcus, (cat->>'avoid')::uuid, 'Talking about his old job', null, 'avoid', 'manual'),
    (dana, (cat->>'foods')::uuid, 'Spicy ramen', null, 'likes', 'manual'),
    (dana, (cat->>'hobbies')::uuid, 'Pottery', null, 'likes', 'manual'),
    (jordan, (cat->>'coffee_drinks')::uuid, 'Oat-milk latte', 'Extra hot', 'likes', 'manual'),
    (jordan, (cat->>'hobbies')::uuid, 'Running', 'Training for a half marathon', 'likes', 'voice'),
    (jordan, (cat->>'flowers')::uuid, 'Ranunculus', null, 'likes', 'manual'),
    (jordan, (cat->>'conversation')::uuid, 'Vintage synthesizers', null, 'likes', 'manual'),
    (lena, (cat->>'snacks_desserts')::uuid, 'Macarons', null, 'likes', 'manual'),
    (ravi, (cat->>'coffee_drinks')::uuid, 'Chai latte', null, 'likes', 'manual'),
    (ravi, (cat->>'sports_teams')::uuid, 'Denver Nuggets', null, 'likes', 'manual'),
    (elliot, (cat->>'restaurants')::uuid, 'The Copper Kettle', 'Prefers lunch meetings', 'likes', 'manual'),
    (grace, (cat->>'hobbies')::uuid, 'Sourdough baking', null, 'likes', 'manual'),
    (omar, (cat->>'foods')::uuid, 'Grilled halloumi', null, 'likes', 'manual'),
    (nell, (cat->>'coffee_drinks')::uuid, 'Cortado', null, 'likes', 'manual'),
    (nell, (cat->>'other')::uuid, 'Collects enamel pins', null, 'likes', 'manual');

  insert into public.important_dates(person_id, kind, label, month, day, year, notes) values
    (priya, 'birthday', null, 3, 14, null, null),
    (priya, 'custom', 'Maya starts college', 8, 24, 2027, null),
    (tomas, 'birthday', null, 11, 2, 1975, null),
    (marcus, 'birthday', null, 12, 19, 1990, null),
    (dana, 'anniversary', 'Anniversary with Sam', 6, 21, 2016, null),
    (jordan, 'birthday', null, 2, 29, null, 'Leap day birthday'),
    (jordan, 'custom', 'Half marathon', 4, 18, 2027, null),
    (ravi, 'work_anniversary', 'Opened Harbor & Pine', 9, 1, 2018, null),
    (aisha, 'work_anniversary', 'Started at Brightwater', 9, 8, 2026, null);

  insert into public.custom_field_values(person_id, definition_id, value) values
    (ravi, cf_tier, '"Gold"'), (elliot, cf_tier, '"Silver"');

  -- Categories and tags --------------------------------------------------------
  insert into public.contact_group_members(group_id, person_id, organization_id) values
    (g_prof, priya, null), (g_prof, tomas, null), (g_prof, aisha, null), (g_prof, ben, null),
    (g_prof, jordan, null), (g_prof, lena, null), (g_prof, null, bw), (g_prof, null, bw_north), (g_prof, null, jl),
    (g_personal, marcus, null), (g_personal, omar, null), (g_personal, dana, null), (g_personal, nell, null),
    (g_net, dana, null), (g_net, grace, null), (g_net, null, sb),
    (g_ref, ravi, null), (g_ref, sofia, null), (g_ref, elliot, null), (g_ref, null, hp), (g_ref, null, cc),
    (g_vip, priya, null), (g_vip, marcus, null), (g_vip, jordan, null), (g_vip, ravi, null);
  insert into public.taggings(tag_id, person_id, organization_id) values
    (t_coffee, priya, null), (t_coffee, jordan, null), (t_coffee, ravi, null),
    (t_holiday, null, bw), (t_holiday, null, hp), (t_holiday, marcus, null);

  -- Conversation and visit history ---------------------------------------------
  insert into public.interactions(account_id, created_by, kind, status, occurred_at, location, summary, body, source)
  values (acct, p_user, 'visit', 'completed', now() - interval '12 days', 'Brightwater Dental',
      'Dropped off bagels, met Aisha', 'Priya mentioned Maya is touring campuses. Tomas is planning a fishing trip in spring.', 'voice')
  returning id into i;
  insert into public.interaction_participants(interaction_id, person_id, organization_id) values
    (i, null, bw), (i, priya, null), (i, aisha, null), (i, tomas, null);

  insert into public.interactions(account_id, created_by, kind, status, occurred_at, location, summary)
  values (acct, p_user, 'delivery', 'completed', now() - interval '40 days', 'Brightwater Dental North', 'Breakfast burritos for the team meeting')
  returning id into i;
  insert into public.interaction_participants(interaction_id, person_id, organization_id) values (i, null, bw_north), (i, ben, null);

  insert into public.interactions(account_id, created_by, kind, status, occurred_at, summary, body)
  values (acct, p_user, 'call', 'completed', now() - interval '62 days', 'Caught up with Dana', 'Dana is thinking about a pottery class in the spring.')
  returning id into i;
  insert into public.interaction_participants(interaction_id, person_id) values (i, dana);

  insert into public.interactions(account_id, created_by, kind, status, occurred_at, location, summary)
  values (acct, p_user, 'meal', 'completed', now() - interval '5 days', 'Pho Saigon Corner', 'Lunch with Marcus, talked playoffs')
  returning id into i;
  insert into public.interaction_participants(interaction_id, person_id) values (i, marcus);

  insert into public.interactions(account_id, created_by, kind, status, occurred_at, location, summary, body)
  values (acct, p_user, 'conversation', 'completed', now() - interval '20 days', 'Juniper Lane Studio',
      'Portfolio review coffee with Jordan', 'Jordan''s long run is up to 9 miles. Lena is redoing the studio wall of thank-you cards.')
  returning id into i;
  insert into public.interaction_participants(interaction_id, person_id, organization_id) values (i, jordan, null), (i, lena, null), (i, null, jl);

  insert into public.interactions(account_id, created_by, kind, status, occurred_at, summary)
  values (acct, p_user, 'message', 'completed', now() - interval '9 days', 'Thanked Ravi for the referral')
  returning id into i;
  insert into public.interaction_participants(interaction_id, person_id) values (i, ravi);

  -- Upcoming visits
  insert into public.interactions(account_id, created_by, kind, status, occurred_at, location, summary)
  values (acct, p_user, 'visit', 'planned', now() + interval '4 days', 'Brightwater Dental', 'Holiday treat drop-off: bagels and a fruit tray')
  returning id into i;
  insert into public.interaction_participants(interaction_id, person_id, organization_id) values (i, null, bw), (i, priya, null);

  insert into public.interactions(account_id, created_by, kind, status, occurred_at, location, summary)
  values (acct, p_user, 'visit', 'planned', now() + interval '9 days', 'Harbor & Pine Realty', 'Deliver popcorn tins')
  returning id into i;
  insert into public.interaction_participants(interaction_id, person_id, organization_id) values (i, null, hp), (i, ravi, null), (i, sofia, null);
end $$;

revoke all on function app.nl_seed_demo(uuid) from public, anon, authenticated;

-- Local `supabase db reset`: give the fictional Alex Rivera user from seed.sql a
-- full demo Nice List. Does nothing if that user doesn't exist.
select app.nl_seed_demo(id) from auth.users where id = '00000000-0000-4000-8000-00000000000a';
