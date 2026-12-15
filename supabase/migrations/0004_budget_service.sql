-- Add the transactional write path. The current editor still uses budget_store.
begin;
set local lock_timeout = '5s';

-- Keep IDs/versions reserved after deletion so a stale writer can never modify
-- a new document that reused the same URL ID. Ordinary reads hide tombstones.
alter table public.budgets add column deleted_at timestamptz;
alter policy budgets_read_membership on public.budgets using (
  deleted_at is null and account_id in (
    select membership.account_id from public.account_memberships as membership
    where membership.user_id = (select auth.uid())
  )
);

-- Private audit and successful operation receipts share a row. Do not expose
-- the before/after documents to API roles; they contain internal prices and PII.
create table account_internal.budget_changes (
  account_id uuid not null,
  budget_id text not null,
  actor_id uuid not null,
  operation_id uuid not null,
  channel text not null check (channel = 'web'),
  action text not null check (action in ('create', 'update', 'delete')),
  request_fingerprint bytea not null,
  previous_version bigint,
  version bigint not null,
  document_before jsonb,
  document_after jsonb,
  recorded_at timestamptz not null default now(),
  primary key (account_id, actor_id, operation_id),
  unique (account_id, budget_id, version),
  foreign key (account_id, budget_id) references public.budgets (account_id, id) on delete cascade
);
alter table account_internal.budget_changes enable row level security;
revoke all on account_internal.budget_changes from public, anon, authenticated, service_role;

-- Executable only by the server's service_role key. The server verifies web
-- Auth and normalizes/validates the domain input before calling this function.
-- Normal browser tokens cannot bypass that validation by calling this RPC.
create function public.write_budget_version(
  p_account_id uuid, p_actor_id uuid, p_channel text, p_operation_id uuid,
  p_budget_id text, p_action text, p_expected_version bigint, p_document jsonb
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  previous public.budgets%rowtype;
  receipt account_internal.budget_changes%rowtype;
  fingerprint bytea;
  next_document jsonb;
  new_version bigint;
  written_at timestamptz;
  stamp text;
begin
  -- Recheck membership in the transaction, even for replay. A shared lock
  -- permits writers on different budgets while preventing concurrent revocation.
  perform 1 from public.account_memberships as membership
  where membership.account_id = p_account_id and membership.user_id = p_actor_id
    and membership.role = 'owner' for share;
  if not found then return jsonb_build_object('status', 'forbidden'); end if;

  if p_channel is distinct from 'web' or p_operation_id is null or p_budget_id is null
    or char_length(p_budget_id) not between 1 and 255 or p_action is null
    or p_action not in ('create', 'update', 'delete')
    or (p_action = 'create' and p_expected_version is not null)
    or (p_action <> 'create' and (p_expected_version is null or p_expected_version <= 0))
    or (p_action = 'delete' and p_document is not null)
    or (p_action <> 'delete' and (jsonb_typeof(p_document) is distinct from 'object'
      or (p_document -> 'id') is distinct from to_jsonb(p_budget_id)
      or octet_length(p_document::text) > 3_000_000)) then
    return jsonb_build_object('status', 'invalid');
  end if;

  next_document := p_document - 'createdAt' - 'updatedAt';
  fingerprint := sha256(convert_to(jsonb_build_array(
    p_channel, p_budget_id, p_action, p_expected_version, next_document
  )::text, 'UTF8'));
  -- Serialize retries of the same operation, not a whole account. The receipts
  -- and budgets also have database uniqueness constraints as a backstop.
  perform pg_advisory_xact_lock(hashtextextended(p_account_id::text || ':' || p_actor_id::text || ':' || p_operation_id::text, 67));
  select * into receipt from account_internal.budget_changes as change
  where change.account_id = p_account_id and change.actor_id = p_actor_id and change.operation_id = p_operation_id;
  if found then
    if receipt.request_fingerprint <> fingerprint then
      return jsonb_build_object('status', 'idempotency_conflict');
    end if;
    return jsonb_build_object('status', 'applied', 'version', receipt.version, 'replayed', true);
  end if;

  select * into previous from public.budgets as budget
  where budget.account_id = p_account_id and budget.id = p_budget_id for update;
  if p_action = 'create' then
    if found then
      return jsonb_build_object('status', 'conflict', 'currentVersion', previous.version);
    end if;
  elsif not found or previous.deleted_at is not null then
    return jsonb_build_object('status', 'not_found');
  elsif previous.version <> p_expected_version then
    return jsonb_build_object('status', 'conflict', 'currentVersion', previous.version);
  end if;

  written_at := clock_timestamp();
  stamp := to_char(written_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  if p_action = 'create' then
    next_document := next_document || jsonb_build_object('createdAt', stamp, 'updatedAt', stamp);
    insert into public.budgets (account_id, id, document)
    values (p_account_id, p_budget_id, next_document)
    on conflict (account_id, id) do nothing returning version into new_version;
    if not found then
      select budget.version into new_version from public.budgets as budget
      where budget.account_id = p_account_id and budget.id = p_budget_id;
      return jsonb_build_object('status', 'conflict', 'currentVersion', new_version);
    end if;
  elsif p_action = 'update' then
    next_document := next_document || jsonb_build_object('updatedAt', stamp);
    if previous.document ? 'createdAt' then
      next_document := next_document || jsonb_build_object('createdAt', previous.document -> 'createdAt');
    end if;
    update public.budgets as budget set document = next_document, version = budget.version + 1
    where budget.account_id = p_account_id and budget.id = p_budget_id returning version into new_version;
  else
    update public.budgets as budget set deleted_at = written_at, version = budget.version + 1
    where budget.account_id = p_account_id and budget.id = p_budget_id returning version into new_version;
  end if;

  insert into account_internal.budget_changes (account_id, budget_id, actor_id, operation_id, channel,
    action, request_fingerprint, previous_version, version, document_before, document_after, recorded_at)
  values (p_account_id, p_budget_id, p_actor_id, p_operation_id, p_channel,
    p_action, fingerprint, previous.version, new_version, previous.document, next_document, written_at);

  return jsonb_build_object('status', 'applied', 'version', new_version, 'replayed', false);
end;
$$;

revoke all on function public.write_budget_version(uuid, uuid, text, uuid, text, text, bigint, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.write_budget_version(uuid, uuid, text, uuid, text, text, bigint, jsonb)
  to service_role;

commit;
