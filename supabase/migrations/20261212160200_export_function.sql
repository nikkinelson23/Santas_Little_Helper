-- Full-account data export.
-- Discovers every public table that has an account_id column, so tables added
-- by later migrations are included automatically (follow the template!).

create or replace function app.export_account(target_account uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  t record;
  rows jsonb;
  result jsonb := '{}'::jsonb;
begin
  if auth.role() <> 'service_role' and not app.is_account_member(target_account) then
    raise exception 'not a member of account %', target_account using errcode = '42501';
  end if;

  for t in
    select c.table_name
    from information_schema.columns c
    join information_schema.tables tb
      on tb.table_schema = c.table_schema and tb.table_name = c.table_name
    where c.table_schema = 'public'
      and c.column_name = 'account_id'
      and tb.table_type = 'BASE TABLE'
    order by c.table_name
  loop
    execute format(
      'select coalesce(jsonb_agg(to_jsonb(x) - %L), ''[]''::jsonb) from public.%I x where x.account_id = $1',
      'key_hash', t.table_name
    ) into rows using target_account;
    result := result || jsonb_build_object(t.table_name, rows);
  end loop;

  return jsonb_build_object(
    'format', 'santas-little-helper-export',
    'version', 1,
    'exported_at', now(),
    'account', (select to_jsonb(a) from public.accounts a where a.id = target_account),
    'members', (select coalesce(jsonb_agg(jsonb_build_object(
                    'user_id', m.user_id, 'role', m.role, 'profile', to_jsonb(p))), '[]'::jsonb)
                  from public.account_members m
                  left join public.profiles p on p.id = m.user_id
                 where m.account_id = target_account),
    'tables', result
  );
end;
$$;

revoke all on function app.export_account(uuid) from public, anon;
grant execute on function app.export_account(uuid) to authenticated, service_role;

-- RPC exposed through the Data API: exports the caller's current account.
create or replace function public.export_my_account()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select app.export_account(app.current_account_id());
$$;

revoke all on function public.export_my_account() from public, anon;
grant execute on function public.export_my_account() to authenticated;

-- RPC: the caller's current account id (used by the API to scope requests).
create or replace function public.my_account_id()
returns uuid
language sql
stable
security invoker
set search_path = ''
as $$
  select app.current_account_id();
$$;

revoke all on function public.my_account_id() from public, anon;
grant execute on function public.my_account_id() to authenticated;

-- RPC: record an audit event in the caller's current account.
create or replace function public.audit_event(
  action text,
  entity text default null,
  entity_id text default null,
  metadata jsonb default '{}'::jsonb
)
returns void
language sql
security invoker
set search_path = ''
as $$
  select app.audit(app.current_account_id(), action, entity, entity_id, metadata);
$$;

revoke all on function public.audit_event(text, text, text, jsonb) from public, anon;
grant execute on function public.audit_event(text, text, text, jsonb) to authenticated;
