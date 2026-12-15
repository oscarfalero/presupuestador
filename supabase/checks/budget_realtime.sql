-- Run on a disposable LOCAL database after 0006. Fixtures roll back.
begin;
insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000069', 'realtime-a@example.test'),
  ('b0000000-0000-4000-8000-000000000069', 'realtime-b@example.test');
select set_config('test.account_a', account_id::text, true) from public.account_memberships
where user_id = 'a0000000-0000-4000-8000-000000000069';
select account_internal.cutover_budget_account(current_setting('test.account_a')::uuid);

set local role service_role;
do $$
declare
  account uuid := current_setting('test.account_a')::uuid;
  actor uuid := 'a0000000-0000-4000-8000-000000000069';
  result jsonb;
begin
  result := public.write_budget_version(account, actor, 'web', '69000000-0000-4000-8000-000000000001',
    'realtime-id', 'create', null, '{"id":"realtime-id","name":"Not included in notifications"}');
  if result ->> 'status' <> 'applied' then raise exception 'Expected a successful write'; end if;
  result := public.write_budget_version(account, actor, 'web', '69000000-0000-4000-8000-000000000001',
    'realtime-id', 'create', null, '{"id":"realtime-id","name":"Not included in notifications"}');
  if result ->> 'replayed' <> 'true' then raise exception 'Expected an idempotent replay'; end if;
  result := public.write_budget_version(account, actor, 'web', '69000000-0000-4000-8000-000000000002',
    'realtime-id', 'delete', 2, null);
  if result ->> 'status' <> 'conflict' then raise exception 'Expected a rejected stale write'; end if;
  begin
    perform public.write_budget_version(account, actor, 'web', '69000000-0000-4000-8000-000000000003',
      'realtime-id', 'delete', 1, null);
    raise sqlstate 'P0069';
  exception when sqlstate 'P0069' then null;
  end;
  result := public.write_budget_version(account, actor, 'web', '69000000-0000-4000-8000-000000000004',
    'realtime-id', 'delete', 1, null);
  if result ->> 'version' <> '2' then raise exception 'Expected a successful delete'; end if;
end $$;
reset role;

do $$
begin
  if (select jsonb_agg(payload order by (payload ->> 'version')::integer) from realtime.messages
    where topic = 'budget-changes:' || current_setting('test.account_a') and private and event = 'budget_changed')
    is distinct from '[{"id":"realtime-id","version":1},{"id":"realtime-id","version":2}]'::jsonb then
    raise exception 'Only committed creates/deletes should emit private ID/version messages, once each';
  end if;
end $$;

set local role authenticated;
select set_config('realtime.topic', 'budget-changes:' || current_setting('test.account_a'), true);
select set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000069', true);
do $$
begin
  if (select count(*) from realtime.messages where topic = current_setting('realtime.topic')) <> 2 then
    raise exception 'A member can receive their own topic';
  end if;
  begin
    insert into realtime.messages (topic, extension, event, private, payload)
    values (current_setting('realtime.topic'), 'broadcast', 'budget_changed', true, '{"id":"realtime-id","version":999}');
    raise exception 'Clients must not be able to publish budget notifications';
  exception when insufficient_privilege then null;
  end;
end $$;
select set_config('request.jwt.claim.sub', 'b0000000-0000-4000-8000-000000000069', true);
do $$
begin
  if exists (select from realtime.messages where topic = current_setting('realtime.topic')) then
    raise exception 'A second account must not receive the first account topic';
  end if;
end $$;
rollback;
