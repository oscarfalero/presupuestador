-- Pre-cutover rollback for 0003 only. Never remove populated versioned storage.
begin;
set local lock_timeout = '5s';
lock table public.budgets in access exclusive mode;

do $$
begin
  if exists (select from public.budgets) then
    raise exception 'Versioned budget storage is populated; use the documented cutover recovery procedure';
  end if;
end;
$$;

drop function account_internal.verify_legacy_budgets(uuid);
drop function account_internal.backfill_legacy_budgets(uuid);
drop function account_internal.project_legacy_budgets(uuid);
drop table public.budgets;

commit;
