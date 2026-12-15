-- Run on a disposable LOCAL database after 0008. Fixtures roll back.
begin;
insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000071', 'assistant-a@example.test'),
  ('b0000000-0000-4000-8000-000000000071', 'assistant-b@example.test');

do $$
declare
  actor uuid := 'a0000000-0000-4000-8000-000000000071';
  outsider uuid := 'b0000000-0000-4000-8000-000000000071';
  account uuid := (select account_id from public.account_memberships where user_id = actor);
  original jsonb := '{"id":"history","items":[{"id":"walls","quantity":20},{"id":"ceiling","quantity":10}]}';
  changed jsonb := jsonb_set(original, '{items,0,quantity}', '18');
  newer jsonb := jsonb_set(changed, '{items,1,quantity}', '30');
  op uuid := '71000000-0000-4000-8000-000000000001';
  snapshot jsonb;
  result jsonb;
begin
  perform account_internal.cutover_budget_account(account);
  result := public.write_budget_version(account, actor, 'web', gen_random_uuid(), 'history', 'create', null, original);
  if result ->> 'version' is distinct from '1' then raise exception 'Web create failed'; end if;
  result := public.write_budget_version(account, actor, 'assistant', op, 'history', 'update', 1, changed);
  if result ->> 'version' is distinct from '2' then raise exception 'Assistant write must update directly'; end if;
  if public.write_budget_version(account, actor, 'assistant', op, 'history', 'update', 1, changed) ->> 'replayed' is distinct from 'true'
    or public.read_assistant_budget_receipt(account, actor, op) is distinct from '{"budgetId":"history","version":2,"action":"update"}'::jsonb
    or public.read_assistant_budget_receipt(account, outsider, op) is not null then
    raise exception 'Replay must be safe and scoped to the original actor';
  end if;
  result := public.write_budget_version(account, actor, 'web', gen_random_uuid(), 'history', 'update', 2, newer);
  if result ->> 'version' is distinct from '3' then raise exception 'Parallel web edit failed'; end if;
  snapshot := public.read_assistant_item_revision(account, actor, 'history', 3, 'walls', null);
  if snapshot is distinct from '{"status":"found","version":1,"item":{"id":"walls","quantity":20}}'::jsonb then
    raise exception 'Latest distinct revision must skip unrelated edits: %', snapshot;
  end if;
  if public.read_assistant_item_revision(account, actor, 'history', 3, 'walls', 2) #>> '{item,quantity}' is distinct from '18'
    or public.read_assistant_item_revision(account, outsider, 'history', 3, 'walls', 1) ->> 'status' is distinct from 'conflict' then
    raise exception 'Explicit revision reads must be scoped';
  end if;
  result := public.write_budget_version(account, actor, 'assistant', gen_random_uuid(), 'history', 'update', 2, newer);
  if result ->> 'status' is distinct from 'conflict' then raise exception 'The assistant must not overwrite a stale version'; end if;
  result := public.write_budget_version(account, actor, 'assistant', gen_random_uuid(), 'history', 'update', 3,
    jsonb_set(newer, '{items,0}', snapshot -> 'item'));
  if result ->> 'version' is distinct from '4' or not exists (select from public.budgets b where b.account_id = account and b.id = 'history'
    and b.document #>> '{items,0,quantity}' = '20' and b.document #>> '{items,1,quantity}' = '30') then
    raise exception 'Restoration must append a version and preserve unrelated rows';
  end if;
  if public.write_budget_version(account, actor, 'assistant', gen_random_uuid(), 'history', 'delete', 4, null) ->> 'status' is distinct from 'invalid'
    or (select count(*) from account_internal.budget_changes where account_id = account and channel = 'assistant') <> 2
    or has_function_privilege('authenticated', 'public.read_assistant_item_revision(uuid,uuid,text,bigint,text,bigint)', 'execute') then
    raise exception 'Unexpected audit count, deletion or unauthorized history RPC';
  end if;
end $$;
rollback;
