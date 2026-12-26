-- Run on a disposable LOCAL database after 0024. Fixtures roll back.
begin;

insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000024', 'restore-a@example.test'),
  ('b0000000-0000-4000-8000-000000000024', 'restore-b@example.test');
select set_config('test.restore_account', account_id::text, true) from public.account_memberships
where user_id = 'a0000000-0000-4000-8000-000000000024';
select account_internal.cutover_budget_account(current_setting('test.restore_account')::uuid);
insert into public.budgets (account_id, id, document, legacy_position)
values (current_setting('test.restore_account')::uuid, 'legacy',
  '{"items":[{"code":"original","opaque":null}],"updatedAt":"historical"}', 1);

set local role service_role;
do $$
declare
  account_id uuid := current_setting('test.restore_account')::uuid;
  actor uuid := 'a0000000-0000-4000-8000-000000000024';
  outsider uuid := 'b0000000-0000-4000-8000-000000000024';
  operation uuid := '24000000-0000-4000-8000-000000000001';
  edit_id uuid := '24000000-0000-4000-8000-000000000002';
  followup uuid := '24000000-0000-4000-8000-000000000003';
  page jsonb;
  result jsonb;
begin
  if public.read_budget_versions(account_id, outsider, 'legacy', null) is distinct from '{"status":"forbidden"}'::jsonb
    or public.restore_budget_version(account_id, outsider, 'legacy', 1, 1, operation) is distinct from '{"status":"forbidden"}'::jsonb
    or public.read_budget_versions(account_id, actor, 'other', null) is distinct from '{"status":"not_found"}'::jsonb then
    raise exception 'History and restore must be scoped to live budgets and enabled owners';
  end if;
  page := public.read_budget_versions(account_id, actor, 'legacy', null);
  if page is distinct from '{"currentVersion":1,"nextBefore":null,"versions":[{"version":1,"createdAt":null,"channel":"legacy"}]}'::jsonb then
    raise exception 'Expected the unaudited cutover baseline, got %', page;
  end if;
  result := public.write_budget_version(account_id, actor, 'web', edit_id, 'legacy', 'update', 1, '{"id":"legacy","name":"Edited"}');
  if result is distinct from '{"status":"applied","version":2,"replayed":false}'::jsonb then raise exception 'Edit failed: %', result; end if;
  if public.restore_budget_version(account_id, actor, 'legacy', 1, 1, operation) is distinct from '{"status":"conflict","currentVersion":2}'::jsonb
    or public.restore_budget_version(account_id, actor, 'legacy', 8, 2, operation) is distinct from '{"status":"not_found"}'::jsonb then
    raise exception 'Restore must enforce expected version and require an existing source';
  end if;
  result := public.restore_budget_version(account_id, actor, 'legacy', 1, 2, operation);
  if result is distinct from '{"status":"applied","version":3,"replayed":false}'::jsonb then raise exception 'Restore failed: %', result; end if;
  if public.restore_budget_version(account_id, actor, 'legacy', 2, 2, operation) is distinct from '{"status":"idempotency_conflict"}'::jsonb
    or public.restore_budget_version(account_id, actor, 'legacy', 1, 3, operation) is distinct from '{"status":"idempotency_conflict"}'::jsonb
    or public.restore_budget_version(account_id, actor, 'legacy', 1, 3, edit_id) is distinct from '{"status":"idempotency_conflict"}'::jsonb then
    raise exception 'Receipt must bind source, expected version and write type';
  end if;
  result := public.restore_budget_version(account_id, actor, 'legacy', 2, 3, followup);
  if result is distinct from '{"status":"applied","version":4,"replayed":false}'::jsonb
    or public.restore_budget_version(account_id, actor, 'legacy', 1, 2, operation) is distinct from '{"status":"applied","version":3,"replayed":true}'::jsonb then
    raise exception 'A recorded revision must restore, and a retry must return its original version';
  end if;
  page := public.read_budget_versions(account_id, actor, 'legacy', 3);
  if page -> 'currentVersion' is distinct from '4'::jsonb or page -> 'nextBefore' is distinct from 'null'::jsonb
    or (select jsonb_agg(entry -> 'version') from jsonb_array_elements(page -> 'versions') as entry) is distinct from '[2,1]'::jsonb
    or exists (select from jsonb_array_elements(page -> 'versions') as entry where entry - array['version','createdAt','channel'] <> '{}'::jsonb) then
    raise exception 'History must use an exclusive cursor and only expose metadata: %', page;
  end if;
end;
$$;

reset role;
do $$
declare
  fixture_account uuid := current_setting('test.restore_account')::uuid;
  original jsonb := '{"items":[{"code":"original","opaque":null}],"updatedAt":"historical"}';
begin
  if not exists (select from account_internal.budget_changes where account_id = fixture_account and budget_id = 'legacy'
    and version = 3 and previous_version = 2 and action = 'restore' and channel = 'web' and document_after = original)
    or not exists (select from account_internal.budget_changes restored join account_internal.budget_changes edited
      using (account_id, budget_id) where restored.account_id = fixture_account and restored.version = 4 and edited.version = 2
        and restored.document_before = original and restored.document_after = edited.document_after)
    or not exists (select from public.budgets b join account_internal.budget_changes c using (account_id)
      where b.account_id = fixture_account and b.id = 'legacy' and c.budget_id = b.id and b.version = 4 and c.version = b.version
        and b.legacy_position = 1 and b.document = c.document_after) then
    raise exception 'The writer must advance the budget and record exact historical snapshots';
  end if;
  if exists (select from unnest(array['anon', 'authenticated']) as r(role_name)
    where has_function_privilege(r.role_name, 'public.read_budget_versions(uuid,uuid,text,bigint)', 'execute')
       or has_function_privilege(r.role_name, 'public.restore_budget_version(uuid,uuid,text,bigint,bigint,uuid)', 'execute')) then
    raise exception 'Browser roles must not execute either RPC';
  end if;
end;
$$;

set local role service_role;
do $$
declare
  account_id uuid := current_setting('test.restore_account')::uuid;
  actor uuid := 'a0000000-0000-4000-8000-000000000024';
  op uuid := '24000000-0000-4000-8000-000000000004';
  i integer;
  page jsonb;
begin
  for i in 4..27 loop
    if public.restore_budget_version(account_id, actor, 'legacy', 1, i, gen_random_uuid()) ->> 'status' is distinct from 'applied' then
      raise exception 'Pagination fixture restore failed at version %', i;
    end if;
  end loop;
  page := public.read_budget_versions(account_id, actor, 'legacy', null);
  if jsonb_array_length(page -> 'versions') is distinct from 25 or page -> 'nextBefore' is distinct from '4'::jsonb
    or page #> '{versions,0,version}' is distinct from '28'::jsonb then raise exception 'Invalid first page: %', page; end if;
  page := public.read_budget_versions(account_id, actor, 'legacy', 4);
  if jsonb_array_length(page -> 'versions') is distinct from 3 or page -> 'nextBefore' is distinct from 'null'::jsonb then
    raise exception 'Invalid final page: %', page;
  end if;
  if public.write_budget_version(account_id, actor, 'web', op, 'legacy', 'delete', 28, null) ->> 'status' is distinct from 'applied' then
    raise exception 'Fixture delete failed';
  end if;
  if public.read_budget_versions(account_id, actor, 'legacy', null) is distinct from '{"status":"not_found"}'::jsonb
    or public.restore_budget_version(account_id, actor, 'legacy', 1, 29, gen_random_uuid()) is distinct from '{"status":"not_found"}'::jsonb then
    raise exception 'History must hide tombstones and restore must not resurrect one';
  end if;
end;
$$;

rollback;
