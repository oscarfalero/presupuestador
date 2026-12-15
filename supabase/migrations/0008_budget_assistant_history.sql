begin;
set local lock_timeout = '5s';
alter table account_internal.budget_changes drop constraint budget_changes_channel_check;
alter table account_internal.budget_changes add constraint budget_changes_channel_check check (channel in ('web', 'assistant'));

-- Keep the same writer, receipts, version fence and Realtime trigger for both sources.
create or replace function account_internal.write_budget_version(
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
  perform 1 from public.account_memberships as membership
  where membership.account_id = p_account_id and membership.user_id = p_actor_id
    and membership.role = 'owner' for share;
  if not found then return jsonb_build_object('status', 'forbidden'); end if;

  if p_channel is null or p_channel not in ('web','assistant') or p_operation_id is null or p_budget_id is null
    or char_length(p_budget_id) not between 1 and 255 or p_action is null
    or p_action not in ('create', 'update', 'delete')
    or (p_channel = 'assistant' and p_action = 'delete')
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

-- Small receipt lookup so a retry doesn't need to call the model again.
create function public.read_assistant_budget_receipt(p_account_id uuid, p_actor_id uuid, p_operation_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('budgetId', c.budget_id, 'version', c.version, 'action', c.action)
  from account_internal.budget_changes c
  join public.account_memberships m on m.account_id = c.account_id and m.user_id = c.actor_id
  join public.accounts a on a.id = c.account_id
  where c.account_id = p_account_id and c.actor_id = p_actor_id and c.operation_id = p_operation_id
    and c.channel = 'assistant' and m.role = 'owner' and a.versioned_budgets_enabled;
$$;

-- Returns a single item from history, never a budget snapshot or an account-wide audit feed.
create function account_internal.budget_item_at(p_document jsonb, p_item_id text)
returns jsonb language sql immutable set search_path = '' as $$
  select row from jsonb_array_elements(case when jsonb_typeof(p_document -> 'items') = 'array'
    then p_document -> 'items' else '[]'::jsonb end) as item(row)
  where row ->> 'id' = p_item_id limit 1;
$$;

create function public.read_assistant_item_revision(p_account_id uuid, p_actor_id uuid,
  p_budget_id text, p_expected_version bigint, p_item_id text, p_source_version bigint default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  current_item jsonb;
  found_revision jsonb;
  placement constant text[] := array['id','chapterId','code','order'];
begin
  select account_internal.budget_item_at(b.document, p_item_id) into current_item
  from public.budgets b
  join public.account_memberships m on m.account_id = b.account_id and m.user_id = p_actor_id
  join public.accounts a on a.id = b.account_id
  where b.account_id = p_account_id and b.id = p_budget_id and b.version = p_expected_version
    and b.deleted_at is null and m.role = 'owner' and a.versioned_budgets_enabled;
  if not found then return jsonb_build_object('status','conflict'); end if;
  if current_item is null then return jsonb_build_object('status','not_found'); end if;

  if p_source_version is not null then
    if p_source_version < 1 or p_source_version >= p_expected_version then return jsonb_build_object('status','not_found'); end if;
    select jsonb_build_object('status','found','version',p_source_version,'item', candidate.item) into found_revision
    from account_internal.budget_changes c
    cross join lateral (select account_internal.budget_item_at(case when c.version = p_source_version
      then c.document_after else c.document_before end, p_item_id) as item) candidate
    where c.account_id = p_account_id and c.budget_id = p_budget_id
      and c.version in (p_source_version, p_source_version + 1) and candidate.item is not null
    order by c.version limit 1;
  else
    select jsonb_build_object('status','found','version',c.previous_version,'item',candidate.item) into found_revision
    from (select previous_version, document_before, version from account_internal.budget_changes
      where account_id = p_account_id and budget_id = p_budget_id and version <= p_expected_version
      order by version desc limit 100) c
    cross join lateral (select account_internal.budget_item_at(c.document_before, p_item_id) as item) candidate
    where candidate.item is not null and (candidate.item - placement) is distinct from (current_item - placement)
    order by c.version desc limit 1;
  end if;
  return coalesce(found_revision, jsonb_build_object('status','not_found'));
end;
$$;

revoke all on function account_internal.budget_item_at(jsonb,text) from public, anon, authenticated, service_role;
revoke all on function public.read_assistant_budget_receipt(uuid,uuid,uuid) from public, anon, authenticated, service_role;
revoke all on function public.read_assistant_item_revision(uuid,uuid,text,bigint,text,bigint) from public, anon, authenticated, service_role;
grant execute on function public.read_assistant_budget_receipt(uuid,uuid,uuid) to service_role;
grant execute on function public.read_assistant_item_revision(uuid,uuid,text,bigint,text,bigint) to service_role;
commit;
