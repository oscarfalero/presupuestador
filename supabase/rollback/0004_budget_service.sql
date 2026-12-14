-- Pre-cutover rollback only. Never remove receipts or re-expose tombstones
-- after the new service has accepted writes. Drop the RPC first to block entry.
begin;
set local lock_timeout = '5s';

drop function public.write_budget_version(uuid, uuid, text, uuid, text, text, bigint, jsonb);
lock table public.budgets, account_internal.budget_changes in access exclusive mode;

do $$
begin
  if exists (select from account_internal.budget_changes)
    or exists (select from public.budgets where deleted_at is not null) then
    raise exception 'Versioned writes exist; follow the cutover recovery procedure instead';
  end if;
end;
$$;

alter policy budgets_read_membership on public.budgets using (
  account_id in (
    select membership.account_id from public.account_memberships as membership
    where membership.user_id = (select auth.uid())
  )
);
drop table account_internal.budget_changes;
alter table public.budgets drop column deleted_at;

commit;
