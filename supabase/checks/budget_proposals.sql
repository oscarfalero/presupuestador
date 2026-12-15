-- Run on a disposable LOCAL database after 0007. Fixtures roll back.
begin;
insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000070', 'proposal-a@example.test'),
  ('b0000000-0000-4000-8000-000000000070', 'proposal-b@example.test');

do $$
declare
  actor_a uuid := 'a0000000-0000-4000-8000-000000000070';
  actor_b uuid := 'b0000000-0000-4000-8000-000000000070';
  account_a uuid := (select account_id from public.account_memberships where user_id = actor_a);
  account_b uuid := (select account_id from public.account_memberships where user_id = actor_b);
  operations constant jsonb := '[{"op":"set_details","fields":{"name":"Proposal title"}}]';
  review constant jsonb := '{"changes":[{"entity":"budget","field":"name","after":"Proposal title"}],"warnings":[],"totals":{}}';
  document constant jsonb := '{"id":"proposal-budget","name":"Proposal title"}';
  response jsonb;
  receipt jsonb;
  proposal_id uuid;
  stale_id uuid;
  discarded_id uuid;
  expired_id uuid;
  incomplete_id uuid;
begin
  if public.stage_budget_proposal(account_a, actor_a, 'proposal-budget', null, operations, document, review) ->> 'status'
    is distinct from 'forbidden' then raise exception 'Legacy accounts must not create proposals'; end if;
  perform account_internal.cutover_budget_account(account_a);
  perform account_internal.cutover_budget_account(account_b);

  response := public.stage_budget_proposal(account_a, actor_a, 'proposal-budget', null, operations, document, review);
  proposal_id := (response ->> 'proposalId')::uuid;
  if response ->> 'status' is distinct from 'pending' or exists (select from public.budgets where account_id = account_a)
    then raise exception 'Staging a proposal must not publish the budget'; end if;
  if jsonb_array_length(public.list_budget_proposals(account_a, actor_a) -> 'proposals') is distinct from 1
    or public.list_budget_proposals(account_b, actor_b) -> 'proposals' is distinct from '[]'::jsonb
    or public.list_budget_proposals(account_a, actor_b) ->> 'status' is distinct from 'forbidden'
    then raise exception 'Listing proposals must be scoped to the current actor and account'; end if;
  if public.manage_budget_proposal(account_b, actor_b, proposal_id, 'read') ->> 'status' is distinct from 'not_found'
    or public.manage_budget_proposal(account_b, actor_b, proposal_id, 'confirm') ->> 'status' is distinct from 'not_found'
    or public.manage_budget_proposal(account_a, actor_b, proposal_id, 'confirm') ->> 'status' is distinct from 'forbidden'
    then raise exception 'The proposal must be scoped to its actor and account'; end if;

  begin
    receipt := public.manage_budget_proposal(account_a, actor_a, proposal_id, 'confirm');
    if receipt ->> 'version' is distinct from '1' then raise exception 'Expected to apply the proposal'; end if;
    raise sqlstate 'P0070';
  exception when sqlstate 'P0070' then null;
  end;
  if exists (select from public.budgets where account_id = account_a)
    or exists (select from account_internal.budget_changes where account_id = account_a)
    or public.manage_budget_proposal(account_a, actor_a, proposal_id, 'read') ->> 'status' is distinct from 'pending'
    then raise exception 'Confirmation must atomically roll back both the budget/audit and proposal'; end if;

  receipt := public.manage_budget_proposal(account_a, actor_a, proposal_id, 'confirm');
  if receipt ->> 'status' is distinct from 'applied'
    or public.manage_budget_proposal(account_a, actor_a, proposal_id, 'confirm') is distinct from receipt
    or (select count(*) from account_internal.budget_changes where account_id = account_a) <> 1
    or not exists (select from account_internal.budget_changes change join account_internal.budget_proposals proposal
      on (change.account_id, change.actor_id, change.operation_id) = (proposal.account_id, proposal.actor_id, proposal.applied_operation_id)
      where proposal.id = proposal_id) then raise exception 'Confirmation retries must return the same linked receipt'; end if;

  stale_id := (public.stage_budget_proposal(account_a, actor_a, 'proposal-budget', 1, operations, document, review) ->> 'proposalId')::uuid;
  perform public.write_budget_version(account_a, actor_a, 'web', gen_random_uuid(), 'proposal-budget', 'update', 1,
    '{"id":"proposal-budget","name":"Newer official version"}');
  if public.manage_budget_proposal(account_a, actor_a, stale_id, 'confirm') ->> 'status' is distinct from 'conflict'
    or public.manage_budget_proposal(account_a, actor_a, stale_id, 'read') ->> 'status' is distinct from 'conflict'
    or (select b.document ->> 'name' from public.budgets b where b.account_id = account_a and b.id = 'proposal-budget')
       is distinct from 'Newer official version' then raise exception 'Stale proposals must not replace the official budget'; end if;

  discarded_id := (public.stage_budget_proposal(account_a, actor_a, 'proposal-budget', 2, operations, document, review) ->> 'proposalId')::uuid;
  expired_id := (public.stage_budget_proposal(account_a, actor_a, 'proposal-budget', 2, operations, document, review) ->> 'proposalId')::uuid;
  incomplete_id := (public.stage_budget_proposal(account_a, actor_a, 'proposal-budget', 2, operations, document,
    jsonb_set(review, '{warnings}', '[{"code":"price_pending"}]')) ->> 'proposalId')::uuid;
  update account_internal.budget_proposals set expires_at = clock_timestamp() - interval '1 second' where id = expired_id;
  if public.manage_budget_proposal(account_a, actor_a, discarded_id, 'discard') ->> 'status' is distinct from 'discarded'
    or public.manage_budget_proposal(account_a, actor_a, discarded_id, 'confirm') ->> 'status' is distinct from 'discarded'
    or public.manage_budget_proposal(account_a, actor_a, expired_id, 'confirm') ->> 'status' is distinct from 'expired'
    or public.manage_budget_proposal(account_a, actor_a, incomplete_id, 'confirm') ->> 'status' is distinct from 'incomplete'
    or (select count(*) from account_internal.budget_changes where account_id = account_a) <> 2
    then raise exception 'Discarded, expired and incomplete proposals must never write'; end if;
  delete from public.account_memberships where account_id = account_a and user_id = actor_a;
  if public.manage_budget_proposal(account_a, actor_a, proposal_id, 'confirm') ->> 'status' is distinct from 'forbidden'
    then raise exception 'Confirmation retries must recheck current membership'; end if;
  if has_table_privilege('authenticated', 'account_internal.budget_proposals', 'select, insert, update, delete')
    or has_function_privilege('authenticated', 'public.manage_budget_proposal(uuid, uuid, uuid, text)', 'execute')
    or has_function_privilege('anon', 'public.stage_budget_proposal(uuid, uuid, text, bigint, jsonb, jsonb, jsonb)', 'execute')
    then raise exception 'Browser roles must not bypass the server proposal boundary'; end if;
end $$;
rollback;
