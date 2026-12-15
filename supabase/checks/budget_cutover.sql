-- Run on a disposable LOCAL database after 0005. Fixtures roll back.
begin;
insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000068', 'cutover-a@example.test'),
  ('b0000000-0000-4000-8000-000000000068', 'cutover-b@example.test');
select set_config('test.cutover_a', account_id::text, true) from public.account_memberships
where user_id = 'a0000000-0000-4000-8000-000000000068';
select set_config('test.cutover_b', account_id::text, true) from public.account_memberships
where user_id = 'b0000000-0000-4000-8000-000000000068';

set local role service_role;
do $$
begin
  if public.write_budget_version(current_setting('test.cutover_a')::uuid, 'a0000000-0000-4000-8000-000000000068', 'web',
   '68000000-0000-4000-8000-000000000001', 'original-link', 'create', null, '{"id":"original-link"}')
     is distinct from '{"status":"forbidden"}'::jsonb then
    raise exception 'New writer must not accept writes before cutover';
  end if;
end;
$$;

reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000068', true);
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000068","role":"authenticated"}', true);
insert into public.budget_store (user_id, data) values ('a0000000-0000-4000-8000-000000000068',
  '{"budgets":{"original-link":{"id":"original-link","name":"Before switch"},"removed":{"id":"removed"}},"order":["original-link","removed"]}');
update public.budget_store set data = (data #- '{budgets,removed}') || '{"order":["original-link"]}'
where user_id = 'a0000000-0000-4000-8000-000000000068';

reset role;
do $$
declare copied bigint;
begin
  copied := account_internal.cutover_budget_account(current_setting('test.cutover_a')::uuid);
  if copied <> 1 then raise exception 'Only the final legacy snapshot should be copied'; end if;
  if not (select versioned_budgets_enabled from public.accounts where id = current_setting('test.cutover_a')::uuid)
     or (select versioned_budgets_enabled from public.accounts where id = current_setting('test.cutover_b')::uuid) then
    raise exception 'The switch must only enable the verified account';
  end if;
end;
$$;

set local role authenticated;
do $$
begin
  begin
    update public.budget_store set data = '{}' where user_id = 'a0000000-0000-4000-8000-000000000068';
    raise exception 'An old JWT must not write after cutover';
  exception when object_not_in_prerequisite_state then null;
  end;
  begin
    insert into public.budget_store (user_id) values ('a0000000-0000-4000-8000-000000000068')
    on conflict (user_id) do update set data = excluded.data;
    raise exception 'The old browser upsert must be fenced';
  exception when object_not_in_prerequisite_state then null;
  end;
  begin
    delete from public.budget_store where user_id = 'a0000000-0000-4000-8000-000000000068';
    raise exception 'The old browser delete must be fenced';
  exception when object_not_in_prerequisite_state then null;
  end;
  if has_table_privilege('authenticated', 'public.budget_store', 'truncate') then
    raise exception 'The client must not bypass the fence with a table-wide delete';
  end if;
  if not exists (select from public.budgets where id = 'original-link' and document ->> 'name' = 'Before switch')
    or exists (select from public.budgets where id = 'removed') then
    raise exception 'The original URL must resolve to the final saved document';
  end if;
end;
$$;
insert into public.company_store (user_id, data) values ('a0000000-0000-4000-8000-000000000068', '{"name":"Unchanged profile writer"}');

select set_config('request.jwt.claim.sub', 'b0000000-0000-4000-8000-000000000068', true);
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-4000-8000-000000000068","role":"authenticated"}', true);
insert into public.budget_store (user_id) values ('b0000000-0000-4000-8000-000000000068');

reset role;
set local role service_role;
do $$
begin
  if public.write_budget_version(current_setting('test.cutover_a')::uuid, 'a0000000-0000-4000-8000-000000000068', 'web',
    '68000000-0000-4000-8000-000000000002', 'original-link', 'update', 1, '{"id":"original-link","name":"After switch"}')
    is distinct from '{"status":"applied","version":2,"replayed":false}'::jsonb then
    raise exception 'The versioned writer must accept edits after cutover';
  end if;
end;
$$;

reset role;
-- Auth account deletion retains its normal cascading semantics.
delete from auth.users where id = 'a0000000-0000-4000-8000-000000000068';
rollback;
