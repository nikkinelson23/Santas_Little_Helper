-- Security review follow-ups (QA thread, 2026-12-12).

-- 1. A revoked API key can never be un-revoked or have its revocation time changed.
create or replace function app.api_keys_revocation_is_final()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.revoked_at is not null and new.revoked_at is distinct from old.revoked_at then
    raise exception 'API key revocation cannot be undone' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger api_keys_revocation_is_final
  before update of revoked_at on public.api_keys
  for each row execute function app.api_keys_revocation_is_final();

-- 2. AI usage is logged by the server only (service role), so quotas cannot
--    be influenced from the client.
drop policy if exists "users log own ai usage" on public.ai_usage;
revoke insert on public.ai_usage from authenticated;

-- 3. Default spaces use the brand palette (cranberry and evergreen).
create or replace function app.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_account uuid;
  name_hint text := coalesce(
    nullif(new.raw_user_meta_data ->> 'display_name', ''),
    nullif(new.raw_user_meta_data ->> 'full_name', ''),
    split_part(coalesce(new.email, ''), '@', 1)
  );
begin
  insert into public.accounts (name, created_by)
  values (coalesce(nullif(name_hint, ''), 'My account'), new.id)
  returning id into new_account;

  insert into public.account_members (account_id, user_id, role)
  values (new_account, new.id, 'owner');

  insert into public.profiles (id, default_account_id, display_name)
  values (new.id, new_account, nullif(name_hint, ''));

  insert into public.spaces (account_id, name, color, sort_order)
  values (new_account, 'Personal', '#93434D', 0),
         (new_account, 'Professional', '#234638', 1);

  insert into public.audit_events (account_id, actor_id, action, entity, entity_id)
  values (new_account, new.id, 'account.created', 'account', new_account::text);

  return new;
end;
$$;

update public.spaces set color = '#93434D' where name = 'Personal' and color = '#C0392B';
update public.spaces set color = '#234638' where name = 'Professional' and color = '#1E6B52';
