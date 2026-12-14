-- Run on a disposable LOCAL database after 0004. Fixtures roll back.
begin;

insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000067', 'service-a@example.test'),
  ('b0000000-0000-4000-8000-000000000067', 'service-b@example.test');
select set_config('test.service_account_a', account_id::text, true) from public.account_memberships
where user_id = 'a0000000-0000-4000-8000-000000000067';
select set_config('test.service_account_b', account_id::text, true) from public.account_memberships
where user_id = 'b0000000-0000-4000-8000-000000000067';

-- When 0005 is also installed, enable the new writer for the isolated fixture.
do $$
begin
  if to_regprocedure('account_internal.cutover_budget_account(uuid)') is not null then
    perform account_internal.cutover_budget_account(current_setting('test.service_account_a')::uuid);
  end if;
end;
$$;

-- A backfilled budget must retain an absent creation timestamp on update.
insert into public.budgets (account_id, id, document, legacy_position)
values (current_setting('test.service_account_a')::uuid, 'legacy', '{"id":"legacy"}', 1);

set local role service_role;
do $$
declare
  account_a uuid := current_setting('test.service_account_a')::uuid;
  account_b uuid := current_setting('test.service_account_b')::uuid;
  actor_a uuid := 'a0000000-0000-4000-8000-000000000067';
  request_one uuid := '67000000-0000-4000-8000-000000000001';
  doc jsonb := '{"id":"test-budget","createdAt":"forged","name":"Original"}';
  result jsonb;
begin
  result := public.write_budget_version(account_b, actor_a, 'web', request_one, 'test-budget', 'create', null, doc);
  if result is distinct from '{"status":"forbidden"}'::jsonb then
    raise exception 'A verified actor must still belong to the requested account';
  end if;
  result := public.write_budget_version(account_a, actor_a, 'web', request_one, 'test-budget', 'create', null, '{"id":"other"}');
  if result is distinct from '{"status":"invalid"}'::jsonb then raise exception 'Invalid target must not write'; end if;
  result := public.write_budget_version(account_a, actor_a, 'web', request_one, 'test-budget', 'create', null, doc);
  if result is distinct from '{"status":"applied","version":1,"replayed":false}'::jsonb then
    raise exception 'Create must return version 1 (got %)', result;
  end if;
  result := public.write_budget_version(account_a, actor_a, 'web', request_one, 'test-budget', 'create', null, doc);
  if result is distinct from '{"status":"applied","version":1,"replayed":true}'::jsonb then
    raise exception 'Retry must return the original result';
  end if;
  result := public.write_budget_version(account_a, actor_a, 'web', request_one, 'test-budget', 'create', null, doc || '{"name":"Altered"}');
  if result is distinct from '{"status":"idempotency_conflict"}'::jsonb then
    raise exception 'A reused operation ID must not apply a different request';
  end if;
  result := public.write_budget_version(account_a, actor_a, 'web', '67000000-0000-4000-8000-000000000002',
    'test-budget', 'update', 1, doc || '{"name":"Edited"}');
  if result is distinct from '{"status":"applied","version":2,"replayed":false}'::jsonb then
    raise exception 'The first editor of this version must advance to version 2';
  end if;
  result := public.write_budget_version(account_a, actor_a, 'web', '67000000-0000-4000-8000-000000000003',
    'test-budget', 'update', 1, doc || '{"name":"Stale"}');
  if result is distinct from '{"status":"conflict","currentVersion":2}'::jsonb then
    raise exception 'A stale version must surface a conflict';
  end if;
  result := public.write_budget_version(account_a, actor_a, 'web', request_one, 'test-budget', 'create', null, doc);
  if result is distinct from '{"status":"applied","version":1,"replayed":true}'::jsonb then
    raise exception 'Retry after another commit must still return its original version';
  end if;
  result := public.write_budget_version(account_a, actor_a, 'web', '67000000-0000-4000-8000-000000000004',
    'legacy', 'update', 1, '{"id":"legacy","name":"Updated"}');
  if result ->> 'status' <> 'applied' then raise exception 'A different budget retains its independent version'; end if;
  result := public.write_budget_version(account_a, actor_a, 'web', '67000000-0000-4000-8000-000000000005',
    'test-budget', 'delete', 2, null);
  if result is distinct from '{"status":"applied","version":3,"replayed":false}'::jsonb then
    raise exception 'Delete must advance version while retaining the ID';
  end if;
  result := public.write_budget_version(account_a, actor_a, 'web', '67000000-0000-4000-8000-000000000006',
    'test-budget', 'create', null, doc);
  if result is distinct from '{"status":"conflict","currentVersion":3}'::jsonb then
    raise exception 'Deleted IDs must not be reused';
  end if;
end;
$$;

reset role;
-- Force the audit insert to fail after the write; the budget must roll back too.
create function pg_temp.reject_test_audit() returns trigger language plpgsql as $$
begin
  raise exception 'Injected audit failure' using errcode = '23514';
end;
$$;
create trigger test_reject_audit before insert on account_internal.budget_changes
  for each row execute function pg_temp.reject_test_audit();

do $$
declare
  account_a uuid := current_setting('test.service_account_a')::uuid;
begin
  begin
    perform public.write_budget_version(account_a, 'a0000000-0000-4000-8000-000000000067', 'web',
      '67000000-0000-4000-8000-000000000007', 'legacy', 'update', 2, '{"id":"legacy","name":"Unlogged"}');
    raise exception 'A write with a failed audit insert must not succeed';
  exception when check_violation then null;
  end;
  if not exists (select from public.budgets where account_id = account_a and id = 'legacy'
      and version = 2 and document ->> 'name' = 'Updated' and not (document ? 'createdAt') and document ? 'updatedAt')
    or (select count(*) from account_internal.budget_changes where account_id = account_a) <> 4
    or not exists (select from account_internal.budget_changes where account_id = account_a and budget_id = 'test-budget'
      and version = 3 and previous_version = 2 and channel = 'web' and action = 'delete'
      and actor_id = 'a0000000-0000-4000-8000-000000000067'
      and document_before ->> 'name' = 'Edited' and document_before ->> 'createdAt' <> 'forged' and document_after is null) then
    raise exception 'Audit must keep exactly one row per success and the actual before/after state';
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000067', true);
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000067","role":"authenticated"}', true);
do $$
begin
  if exists (select from public.budgets where id = 'test-budget')
    or not exists (select from public.budgets where id = 'legacy') then
    raise exception 'Reads must hide tombstones even from the owner';
  end if;
  if has_table_privilege('authenticated', 'public.budgets', 'insert,update,delete')
    or has_function_privilege('authenticated', 'public.write_budget_version(uuid,uuid,text,uuid,text,text,bigint,jsonb)', 'execute')
    or has_function_privilege('anon', 'public.write_budget_version(uuid,uuid,text,uuid,text,text,bigint,jsonb)', 'execute') then
    raise exception 'API users must not bypass the server-only service';
  end if;
end;
$$;

rollback;
