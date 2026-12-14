-- Add the destination schema and operator tools only. No data is copied on deploy,
-- and the existing app continues to read/write budget_store until the cutover.
begin;
set local lock_timeout = '5s';

create table public.budgets (
  account_id uuid not null references public.accounts (id) on delete cascade,
  -- The key in budget_store is the existing URL identifier, not necessarily a UUID.
  id text not null,
  version bigint not null default 1 check (version > 0),
  document jsonb not null check (jsonb_typeof(document) = 'object'),
  legacy_position bigint check (legacy_position > 0),
  primary key (account_id, id)
);

-- Preserve the prior persisted order for legacy hydration. This is not a date.
create index budgets_account_legacy_order_idx on public.budgets (account_id, legacy_position, id);

alter table public.budgets enable row level security;
revoke all on public.budgets from public, anon, authenticated, service_role;
grant select on public.budgets to authenticated;

create policy budgets_read_membership on public.budgets
  for select to authenticated using (
    account_id in (
      select membership.account_id from public.account_memberships as membership
      where membership.user_id = (select auth.uid())
    )
  );

-- Interpret exactly one legacy snapshot, without rewriting the payload or
-- manufacturing dates. The outer key is authoritative for the URL; keep the
-- embedded data intact even when older snapshots lack an embedded id.
create function account_internal.project_legacy_budgets(target_account_id uuid)
returns table (id text, document jsonb, legacy_position bigint)
language plpgsql stable set search_path = '' as $$
declare
  source_user_id uuid;
  snapshot jsonb;
begin
  select membership.user_id into source_user_id
  from public.account_memberships as membership
  where membership.account_id = target_account_id and membership.role = 'owner';
  if not found then
    raise exception 'No legacy owner for account %', target_account_id;
  end if;

  select store.data into snapshot from public.budget_store as store
  where store.user_id = source_user_id;
  if not found then
    return; -- A never-synced account is genuinely empty.
  end if;

  if jsonb_typeof(snapshot -> 'budgets') is distinct from 'object'
    or coalesce(jsonb_typeof(snapshot -> 'order'), 'null') not in ('array', 'null') then
    raise exception 'Invalid legacy snapshot for account %; inspect source before cutover', target_account_id
      using errcode = '22023';
  end if;
  if exists (
    select from jsonb_each(snapshot -> 'budgets') as entry(key, value)
    where entry.key = '' or jsonb_typeof(entry.value) <> 'object'
  ) then
    raise exception 'Invalid legacy budget for account %; inspect source before cutover', target_account_id
      using errcode = '22023';
  end if;

  return query
    with prior_order as (
      select entry.value #>> '{}' as budget_id, min(entry.position) as first_position
      from jsonb_array_elements(
        case when jsonb_typeof(snapshot -> 'order') = 'array' then snapshot -> 'order' else '[]'::jsonb end
      ) with ordinality as entry(value, position)
      where jsonb_typeof(entry.value) = 'string'
      group by entry.value
    )
    select entry.key, entry.value,
      row_number() over (order by prior.first_position nulls last, entry.key collate "C")
    from jsonb_each(snapshot -> 'budgets') as entry(key, value)
    left join prior_order as prior on prior.budget_id = entry.key;
end;
$$;

-- Insert only. No updates/deletes, even if the source changed after a rehearsal.
-- The operator must compare both sides before enabling any new writer.
create function account_internal.backfill_legacy_budgets(target_account_id uuid)
returns bigint language sql set search_path = '' as $$
  with copied as (
    insert into public.budgets (account_id, id, document, legacy_position)
    select $1, projected.id, projected.document, projected.legacy_position
    from account_internal.project_legacy_budgets($1) as projected
    on conflict (account_id, id) do nothing
    returning 1
  )
  select count(*) from copied;
$$;

-- Compare actual JSONB payloads and relative order, not just row counts.
-- This is a pre-cutover check: once the new writer is live, divergence is expected.
create function account_internal.verify_legacy_budgets(target_account_id uuid)
returns table (source_count bigint, target_count bigint, missing_count bigint, different_count bigint, extra_count bigint)
language sql stable set search_path = '' as $$
  with expected as (
    select * from account_internal.project_legacy_budgets($1)
  ), actual as (
    select id, document, legacy_position, version from public.budgets where account_id = $1
  )
  select count(expected.id), count(actual.id),
    count(*) filter (where expected.id is not null and actual.id is null),
    count(*) filter (where expected.id is not null and actual.id is not null
      and (expected.document is distinct from actual.document
        or expected.legacy_position is distinct from actual.legacy_position or actual.version <> 1)),
    count(*) filter (where expected.id is null and actual.id is not null)
  from expected full outer join actual on expected.id = actual.id;
$$;

revoke all on function account_internal.project_legacy_budgets(uuid),
  account_internal.backfill_legacy_budgets(uuid), account_internal.verify_legacy_budgets(uuid)
  from public, anon, authenticated, service_role;

commit;
