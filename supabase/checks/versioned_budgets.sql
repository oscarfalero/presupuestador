-- Run on a disposable LOCAL database after 0003. Fixtures roll back.
begin;

insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000066', 'migration-a@example.test'),
  ('b0000000-0000-4000-8000-000000000066', 'migration-b@example.test'),
  ('c0000000-0000-4000-8000-000000000066', 'migration-empty@example.test'),
  ('d0000000-0000-4000-8000-000000000066', 'migration-invalid@example.test');

insert into public.budget_store (user_id, data) values
  ('a0000000-0000-4000-8000-000000000066', '{
    "budgets": {
      "shared-ref": {"number":"2024-01","name":"Refit","chapters":[{"id":"ch-1"}],"items":[{"id":"item-1","breakdown":{"notes":"Private"}}],"extension":{"keep":true}},
      "bathroom-2024": {"id":"bathroom-2024","number":"2024-02","createdAt":"2024-01-02T03:04:05.000Z","updatedAt":"2024-02-02T03:04:05.000Z"},
      "outside-order": {"id":"outside-order","date":"2021-12-01"}
    },
    "order":["bathroom-2024","not-present","shared-ref","bathroom-2024",null],
    "activeId":"shared-ref"
  }'),
  ('b0000000-0000-4000-8000-000000000066', '{"budgets":{"shared-ref":{"id":"shared-ref","number":"B-01"}}}'),
  ('d0000000-0000-4000-8000-000000000066', '{"budgets":{"valid":{"id":"valid"},"broken":null},"order":["valid","broken"]}');

insert into public.company_store (user_id, data) values
  ('a0000000-0000-4000-8000-000000000066', '{"name":"Demo fixtures"}');

select set_config('test.account_a', account_id::text, true) from public.account_memberships
where user_id = 'a0000000-0000-4000-8000-000000000066';
select set_config('test.account_b', account_id::text, true) from public.account_memberships
where user_id = 'b0000000-0000-4000-8000-000000000066';

do $$
declare
  account_a uuid := current_setting('test.account_a')::uuid;
  account_b uuid := current_setting('test.account_b')::uuid;
  empty_account uuid := (select account_id from public.account_memberships where user_id = 'c0000000-0000-4000-8000-000000000066');
  invalid_account uuid := (select account_id from public.account_memberships where user_id = 'd0000000-0000-4000-8000-000000000066');
  source_before jsonb := (select data from public.budget_store where user_id = 'a0000000-0000-4000-8000-000000000066');
  verification record;
begin
  select * into verification from account_internal.verify_legacy_budgets(account_a);
  if account_internal.backfill_legacy_budgets(account_a) <> 3 or verification.missing_count <> 3 then
    raise exception 'Uncopied rows must be detected and copied';
  end if;
  if account_internal.backfill_legacy_budgets(account_a) <> 0
    or account_internal.backfill_legacy_budgets(account_b) <> 1
    or account_internal.backfill_legacy_budgets(empty_account) <> 0 then
    raise exception 'Copy must be idempotent and handle absent order and empty accounts';
  end if;
  select * into verification from account_internal.verify_legacy_budgets(empty_account);
  if verification.source_count <> 0 or verification.target_count <> 0 then
    raise exception 'An unsynced account is empty on both sides';
  end if;
  insert into public.budget_store (user_id) values ('c0000000-0000-4000-8000-000000000066');
  if account_internal.backfill_legacy_budgets(empty_account) <> 0 then
    raise exception 'An explicitly empty store stays empty';
  end if;
  select * into verification from account_internal.verify_legacy_budgets(account_a);
  if verification.source_count <> 3 or verification.target_count <> 3
    or verification.missing_count <> 0 or verification.different_count <> 0 or verification.extra_count <> 0 then
    raise exception 'A fresh copy must verify exactly';
  end if;
  if (select array_agg(id order by legacy_position) from public.budgets where account_id = account_a)
      is distinct from array['bathroom-2024', 'shared-ref', 'outside-order'] then
    raise exception 'Preserve URL keys and legacy list order; append unlisted budgets';
  end if;
  if exists (
    select from public.budgets as budget where budget.account_id = account_a
    and (budget.version <> 1 or budget.document is distinct from (source_before -> 'budgets' -> budget.id))
  ) then
    raise exception 'Preserve payload exactly, including dates, optional fields and nested prices';
  end if;
  if (select data from public.budget_store where user_id = 'a0000000-0000-4000-8000-000000000066') is distinct from source_before
    or (select data from public.company_store where user_id = 'a0000000-0000-4000-8000-000000000066') is distinct from '{"name":"Demo fixtures"}'::jsonb then
    raise exception 'Backfill must not modify legacy stores';
  end if;
  begin
    perform account_internal.backfill_legacy_budgets(invalid_account);
    raise exception 'Invalid data must block the copy, not be discarded silently';
  exception when invalid_parameter_value then null;
  end;
  if exists (select from public.budgets where account_id = invalid_account) then
    raise exception 'Invalid accounts must not be partially copied';
  end if;

  -- Simulate legacy saves after a rehearsal: edit, delete and create while
  -- keeping the overall count unchanged. Verification must catch all three.
  update public.budget_store set data = jsonb_set(
    jsonb_set(data, '{budgets,shared-ref,name}', '"Changed after rehearsal"') #- '{budgets,outside-order}',
    '{budgets,new-ref}', '{"id":"new-ref"}'
  ) where user_id = 'a0000000-0000-4000-8000-000000000066';
  select * into verification from account_internal.verify_legacy_budgets(account_a);
  if verification.source_count <> verification.target_count or verification.missing_count <> 1
    or verification.different_count <> 1 or verification.extra_count <> 1 then
    raise exception 'Verification must detect equal-count drift';
  end if;
  if account_internal.backfill_legacy_budgets(account_a) <> 1
    or (select document ->> 'name' from public.budgets where account_id = account_a and id = 'shared-ref') <> 'Refit'
    or not exists (select from public.budgets where account_id = account_a and id = 'outside-order') then
    raise exception 'Backfill must not overwrite or delete already copied rows';
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000066', true);
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000066","role":"authenticated"}', true);

do $$
begin
  if (select count(*) from public.budgets where id = 'shared-ref' and document ->> 'number' = '2024-01') <> 1
    or exists (select from public.budgets where account_id = current_setting('test.account_b')::uuid) then
    raise exception 'Client must see only its own budgets, even when URL IDs collide';
  end if;
  begin
    update public.budgets set version = 99 where id = 'shared-ref';
    raise exception 'Clients must not have direct writes to the versioned table';
  exception when insufficient_privilege then null;
  end;
end;
$$;

select set_config('request.jwt.claim.sub', 'b0000000-0000-4000-8000-000000000066', true);
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-4000-8000-000000000066","role":"authenticated"}', true);

do $$
begin
  if (select count(*) from public.budgets) <> 1
    or not exists (select from public.budgets where id = 'shared-ref' and document ->> 'number' = 'B-01') then
    raise exception 'Account B must only see its own colliding URL ID';
  end if;
end;
$$;

reset role;
do $$
begin
  if has_table_privilege('anon', 'public.budgets', 'select')
    or has_table_privilege('service_role', 'public.budgets', 'insert,update,delete')
    or has_function_privilege('authenticated', 'account_internal.backfill_legacy_budgets(uuid)', 'execute')
    or has_function_privilege('service_role', 'account_internal.backfill_legacy_budgets(uuid)', 'execute') then
    raise exception 'Data API roles must not bypass read-only policies or call operator functions';
  end if;
end;
$$;

rollback;
