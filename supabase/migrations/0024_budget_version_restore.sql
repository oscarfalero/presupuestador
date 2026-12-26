begin;
set local lock_timeout = '5s';

alter table account_internal.budget_changes drop constraint budget_changes_action_check;
alter table account_internal.budget_changes add constraint budget_changes_action_check
  check (action in ('create', 'update', 'delete', 'restore')) not valid;

-- Keep the existing writer and receipt namespace. Only the restore entry point
-- supplies a source version; normal writes keep their existing fingerprints.
create function account_internal.write_budget_version(
  p_account_id uuid, p_actor_id uuid, p_channel text, p_operation_id uuid,
  p_budget_id text, p_action text, p_expected_version bigint, p_document jsonb, p_source_version bigint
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
    or p_action not in ('create', 'update', 'delete', 'restore')
    or (p_channel = 'assistant' and p_action in ('delete', 'restore'))
    or (p_action = 'restore' and (p_source_version is null or p_source_version <= 0))
    or (p_action <> 'restore' and p_source_version is not null)
    or (p_action = 'create' and p_expected_version is not null)
    or (p_action <> 'create' and (p_expected_version is null or p_expected_version <= 0))
    or (p_action in ('delete', 'restore') and p_document is not null)
    or (p_action in ('create', 'update') and (jsonb_typeof(p_document) is distinct from 'object'
      or (p_document -> 'id') is distinct from to_jsonb(p_budget_id)
      or octet_length(p_document::text) > 3_000_000)) then
    return jsonb_build_object('status', 'invalid');
  end if;

  next_document := p_document - 'createdAt' - 'updatedAt';
  fingerprint := sha256(convert_to(jsonb_build_array(
    p_channel, p_budget_id, p_action, p_expected_version,
    case when p_action = 'restore' then to_jsonb(p_source_version) else next_document end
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
  elsif p_action = 'restore' then
    -- Historical documents are trusted stored snapshots, not new client content.
    -- Keep every field, including legacy shapes and timestamps, byte-for-byte in JSONB terms.
    if p_source_version = previous.version then
      next_document := previous.document;
    else
      select c.document_after into next_document from account_internal.budget_changes c
      where c.account_id = p_account_id and c.budget_id = p_budget_id and c.version = p_source_version;
      if not found and p_source_version = 1 then
        -- Cutover starts at version 1 without a receipt; the first edit retains it.
        select c.document_before into next_document from account_internal.budget_changes c
        where c.account_id = p_account_id and c.budget_id = p_budget_id and c.version = 2;
      end if;
    end if;
    if next_document is null then return jsonb_build_object('status', 'not_found'); end if;
  elsif p_action = 'delete' then
    update public.budgets as budget set deleted_at = written_at, version = budget.version + 1
    where budget.account_id = p_account_id and budget.id = p_budget_id returning version into new_version;
  end if;

  if p_action in ('update', 'restore') then
    update public.budgets as budget set document = next_document, version = budget.version + 1
    where budget.account_id = p_account_id and budget.id = p_budget_id returning version into new_version;
  end if;

  insert into account_internal.budget_changes (account_id, budget_id, actor_id, operation_id, channel,
    action, request_fingerprint, previous_version, version, document_before, document_after, recorded_at)
  values (p_account_id, p_budget_id, p_actor_id, p_operation_id, p_channel,
    p_action, fingerprint, previous.version, new_version, previous.document, next_document, written_at);

  return jsonb_build_object('status', 'applied', 'version', new_version, 'replayed', false);
end;
$$;

create or replace function account_internal.write_budget_version(
  p_account_id uuid, p_actor_id uuid, p_channel text, p_operation_id uuid,
  p_budget_id text, p_action text, p_expected_version bigint, p_document jsonb
)
returns jsonb language sql security definer set search_path = '' as $$
  select account_internal.write_budget_version($1, $2, $3, $4, $5, $6, $7, $8, null::bigint);
$$;

create function public.restore_budget_version(p_account_id uuid, p_actor_id uuid, p_budget_id text,
  p_source_version bigint, p_expected_version bigint, p_operation_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.accounts where id = p_account_id and versioned_budgets_enabled for share;
  if not found then return jsonb_build_object('status', 'forbidden'); end if;
  return account_internal.write_budget_version(p_account_id, p_actor_id, 'web', p_operation_id,
    p_budget_id, 'restore', p_expected_version, null, p_source_version);
end;
$$;

create function public.read_budget_versions(p_account_id uuid, p_actor_id uuid, p_budget_id text, p_before bigint)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  current_version bigint;
  upper_version bigint;
  page_size constant integer := 25;
  history jsonb;
  next_before bigint;
begin
  if not exists (select from public.accounts a join public.account_memberships m on m.account_id = a.id
    where a.id = p_account_id and a.versioned_budgets_enabled and m.user_id = p_actor_id and m.role = 'owner') then
    return jsonb_build_object('status', 'forbidden');
  end if;
  if p_budget_id is null or char_length(p_budget_id) not between 1 and 255 or p_before <= 0 then
    return jsonb_build_object('status', 'invalid');
  end if;

  select b.version into current_version from public.budgets b
  where b.account_id = p_account_id and b.id = p_budget_id and b.deleted_at is null;
  if not found then return jsonb_build_object('status', 'not_found'); end if;
  upper_version := coalesce(least(current_version, p_before - 1), current_version);

  with candidates as (
    (select c.version, c.recorded_at, c.channel from account_internal.budget_changes c
      where c.account_id = p_account_id and c.budget_id = p_budget_id and c.version <= upper_version
      order by c.version desc limit page_size + 1)
    union all
    -- A cutover baseline has no recorded event time.
    select 1::bigint, null::timestamptz, 'legacy'::text
    where upper_version >= 1 and not exists (select from account_internal.budget_changes c
      where c.account_id = p_account_id and c.budget_id = p_budget_id and c.version = 1)
  ), page as (
    select *, row_number() over (order by version desc) as position from candidates
    order by version desc limit page_size + 1
  )
  select coalesce(jsonb_agg(jsonb_build_object('version', version, 'createdAt', recorded_at, 'channel', channel)
      order by version desc) filter (where position <= page_size), '[]'::jsonb),
    case when count(*) > page_size then max(version) filter (where position = page_size) end
  into history, next_before from page;
  return jsonb_build_object('versions', history, 'currentVersion', current_version, 'nextBefore', next_before);
end;
$$;

revoke all on function account_internal.write_budget_version(uuid,uuid,text,uuid,text,text,bigint,jsonb,bigint),
  public.restore_budget_version(uuid,uuid,text,bigint,bigint,uuid), public.read_budget_versions(uuid,uuid,text,bigint)
  from public, anon, authenticated, service_role;
grant execute on function public.restore_budget_version(uuid,uuid,text,bigint,bigint,uuid),
  public.read_budget_versions(uuid,uuid,text,bigint) to service_role;

commit;
