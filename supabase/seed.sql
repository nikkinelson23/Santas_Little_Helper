-- Local development seed: FICTIONAL people only. Never put real contacts here.
-- Creates two test users so you can verify data isolation locally:
--   alex.fictional@example.com and blair.fictional@example.com
-- Sign in locally with the email code from Mailpit (http://127.0.0.1:54324).
insert into auth.users (instance_id, id, aud, role, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-8000-00000000000a', 'authenticated', 'authenticated',
   'alex.fictional@example.com', now(), '{"provider":"email","providers":["email"]}', '{"display_name":"Alex Rivera"}', now(), now()),
  ('00000000-0000-0000-0000-000000000000', '00000000-0000-4000-8000-00000000000b', 'authenticated', 'authenticated',
   'blair.fictional@example.com', now(), '{"provider":"email","providers":["email"]}', '{"display_name":"Blair Chen"}', now(), now())
on conflict (id) do nothing;
