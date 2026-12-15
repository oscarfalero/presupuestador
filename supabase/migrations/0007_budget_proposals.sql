begin;
set local lock_timeout = '5s';

-- Private drafts. No browser role (including a normal account owner) can
-- update a proposal, a receipt, or the document approved for confirmation.
create table account_internal.budget_proposals (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete cascade,
  budget_id text not null check (char_length(budget_id) between 1 and 255),
  base_version bigint check (base_version > 0),
  operations jsonb not null,
  document jsonb not null,
  review jsonb not null,
  status text not null default 'pending' check (status in ('pending','applied','discarded','conflict')),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default (clock_timestamp() + interval '24 hours'),
  resolved_at timestamptz,
  applied_version bigint,
  applied_operation_id uuid,
  check ((status = 'pending') = (resolved_at is null)),
  check (case when status = 'applied' then applied_version is not null and applied_operation_id is not null
    else applied_version is null and applied_operation_id is null end)
);
create index budget_proposals_account_recent_idx on account_internal.budget_proposals(account_id, actor_id, created_at desc, id desc);
create index budget_proposals_actor_idx on account_internal.budget_proposals(actor_id);
alter table account_internal.budget_proposals enable row level security;
revoke all on account_internal.budget_proposals from public, anon, authenticated, service_role;

create function public.stage_budget_proposal(p_account_id uuid, p_actor_id uuid, p_budget_id text,
  p_base_version bigint, p_operations jsonb, p_document jsonb, p_review jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  proposal account_internal.budget_proposals%rowtype;
  current_version bigint;
begin
  perform 1 from public.account_memberships m join public.accounts a on a.id = m.account_id
  where m.account_id = p_account_id and m.user_id = p_actor_id and m.role = 'owner' and a.versioned_budgets_enabled
  for share of m;
  if not found then return jsonb_build_object('status','forbidden'); end if;
  if p_budget_id is null or char_length(p_budget_id) not between 1 and 255
    or (p_base_version is not null and p_base_version <= 0)
    or jsonb_typeof(p_operations) is distinct from 'array'
    or jsonb_typeof(p_document) is distinct from 'object'
    or (p_document -> 'id') is distinct from to_jsonb(p_budget_id)
    or jsonb_typeof(p_review -> 'warnings') is distinct from 'array'
    or jsonb_typeof(p_review -> 'changes') is distinct from 'array'
    or jsonb_typeof(p_review -> 'totals') is distinct from 'object'
    or octet_length(p_operations::text) > 500000 or octet_length(p_document::text) > 2500000
    or octet_length(p_review::text) > 2500000 then
    return jsonb_build_object('status','invalid');
  end if;
  if jsonb_array_length(p_operations) not between 1 and 100 or jsonb_array_length(p_review -> 'changes') = 0 then
    return jsonb_build_object('status','invalid');
  end if;
  if p_base_version is not null then
    select version into current_version from public.budgets
    where account_id = p_account_id and id = p_budget_id and deleted_at is null;
    if not found then return jsonb_build_object('status','not_found'); end if;
    if current_version <> p_base_version then return jsonb_build_object('status','conflict'); end if;
  end if;
  insert into account_internal.budget_proposals(account_id, actor_id, budget_id, base_version, operations, document, review)
  values (p_account_id, p_actor_id, p_budget_id, p_base_version, p_operations, p_document, p_review)
  returning * into proposal;
  return jsonb_build_object('status','pending','proposalId',proposal.id,'budgetId',proposal.budget_id,
    'baseVersion',proposal.base_version,'title',left(proposal.document ->> 'name',200),'expiresAt',proposal.expires_at,
    'operations',proposal.operations,'review',proposal.review);
end;
$$;

create function public.manage_budget_proposal(p_account_id uuid, p_actor_id uuid, p_proposal_id uuid, p_action text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  proposal account_internal.budget_proposals%rowtype;
  write_result jsonb;
  operation_id uuid;
  result_status text;
begin
  if p_action is null or p_action not in ('read','confirm','discard') then return jsonb_build_object('status','invalid'); end if;
  -- Hold current membership throughout confirmation. The write service rechecks it too.
  perform 1 from public.account_memberships m join public.accounts a on a.id = m.account_id
  where m.account_id = p_account_id and m.user_id = p_actor_id and m.role = 'owner' and a.versioned_budgets_enabled
  for share of m;
  if not found then return jsonb_build_object('status','forbidden'); end if;
  select * into proposal from account_internal.budget_proposals
  where id = p_proposal_id and account_id = p_account_id and actor_id = p_actor_id for update;
  if not found then return jsonb_build_object('status','not_found'); end if;
  result_status := proposal.status;
  if proposal.status = 'pending' and proposal.expires_at <= clock_timestamp() then
    result_status := 'expired';
  end if;
  if p_action = 'read' then
    return jsonb_build_object('status',result_status,'proposalId',proposal.id,'budgetId',proposal.budget_id,
      'baseVersion',proposal.base_version,'title',left(proposal.document ->> 'name',200),'expiresAt',proposal.expires_at,'operations',proposal.operations,
      'review',proposal.review,'version',proposal.applied_version);
  end if;
  if proposal.status = 'applied' and p_action = 'confirm' then
    return jsonb_build_object('status','applied','proposalId',proposal.id,'budgetId',proposal.budget_id,'version',proposal.applied_version);
  end if;
  if result_status <> 'pending' then return jsonb_build_object('status',result_status); end if;
  if p_action = 'discard' then
    update account_internal.budget_proposals set status = 'discarded', resolved_at = clock_timestamp() where id = proposal.id;
    return jsonb_build_object('status','discarded');
  end if;
  if jsonb_array_length(proposal.review -> 'warnings') > 0 then return jsonb_build_object('status','incomplete'); end if;

  -- A fresh, private operation UUID cannot be pre-claimed by a browser write.
  -- The row lock serializes confirmations. The receipt, audit, Realtime hint and
  -- proposal transition all commit together or all roll back.
  operation_id := gen_random_uuid();
  write_result := public.write_budget_version(p_account_id, p_actor_id, 'web', operation_id,
    proposal.budget_id, case when proposal.base_version is null then 'create' else 'update' end,
    proposal.base_version, proposal.document);
  case write_result ->> 'status'
    when 'applied' then
      update account_internal.budget_proposals set status = 'applied', resolved_at = clock_timestamp(),
        applied_version = (write_result ->> 'version')::bigint, applied_operation_id = operation_id where id = proposal.id;
      return jsonb_build_object('status','applied','proposalId',proposal.id,'budgetId',proposal.budget_id,'version',write_result -> 'version');
    when 'conflict', 'not_found' then
      update account_internal.budget_proposals set status = 'conflict', resolved_at = clock_timestamp() where id = proposal.id;
      return jsonb_build_object('status','conflict');
    else return write_result;
  end case;
end;
$$;

create function public.list_budget_proposals(p_account_id uuid, p_actor_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.account_memberships m join public.accounts a on a.id = m.account_id
  where m.account_id = p_account_id and m.user_id = p_actor_id and m.role = 'owner' and a.versioned_budgets_enabled
  for share of m;
  if not found then return jsonb_build_object('status','forbidden'); end if;
  return jsonb_build_object('status','ok','proposals',coalesce((
    select jsonb_agg(jsonb_build_object('proposalId',p.id,'title',left(p.document ->> 'name',200),
      'baseVersion',p.base_version,'status',case when p.status = 'pending' and p.expires_at <= now() then 'expired' else p.status end,
      'createdAt',p.created_at) order by p.created_at desc, p.id desc)
    from (select id, document, base_version, status, expires_at, created_at from account_internal.budget_proposals
      where account_id = p_account_id and actor_id = p_actor_id order by created_at desc, id desc limit 30) p
  ), '[]'::jsonb));
end;
$$;

revoke all on function public.list_budget_proposals(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.list_budget_proposals(uuid, uuid) to service_role;
revoke all on function public.stage_budget_proposal(uuid, uuid, text, bigint, jsonb, jsonb, jsonb) from public, anon, authenticated, service_role;
revoke all on function public.manage_budget_proposal(uuid, uuid, uuid, text) from public, anon, authenticated, service_role;
grant execute on function public.stage_budget_proposal(uuid, uuid, text, bigint, jsonb, jsonb, jsonb) to service_role;
grant execute on function public.manage_budget_proposal(uuid, uuid, uuid, text) to service_role;

commit;
