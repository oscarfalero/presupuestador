-- Install the per-account switch without switching any account on deployment.
begin;
set local lock_timeout = '5s';
alter table public.accounts add column versioned_budgets_enabled boolean not null default false;

-- Keep the original write implementation private and gate its public wrapper.
alter function public.write_budget_version(uuid, uuid, text, uuid, text, text, bigint, jsonb)
  set schema account_internal;
revoke all on function account_internal.write_budget_version(uuid, uuid, text, uuid, text, text, bigint, jsonb)
  from public, anon, authenticated, service_role;

create function public.write_budget_version(
  p_account_id uuid, p_actor_id uuid, p_channel text, p_operation_id uuid,
  p_budget_id text, p_action text, p_expected_version bigint, p_document jsonb
)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.accounts where id = p_account_id and versioned_budgets_enabled for share;
  if not found then return jsonb_build_object('status', 'forbidden'); end if;
  return account_internal.write_budget_version(p_account_id, p_actor_id, p_channel, p_operation_id,
    p_budget_id, p_action, p_expected_version, p_document);
end;
$$;
revoke all on function public.write_budget_version(uuid, uuid, text, uuid, text, text, bigint, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.write_budget_version(uuid, uuid, text, uuid, text, text, bigint, jsonb) to service_role;

-- Defense in depth: old browser clients can still read their original snapshot,
-- but cannot write it after cutover, even when using their old Supabase session.
create function account_internal.fence_legacy_budget_write()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  old_owner uuid;
  new_owner uuid;
begin
  if tg_op <> 'INSERT' then old_owner := old.user_id; end if;
  if tg_op <> 'DELETE' then new_owner := new.user_id; end if;
  -- Allow the existing Auth-user deletion cascade, not direct app deletes.
  if tg_op = 'DELETE' and not exists (select from auth.users where id = old_owner) then return old; end if;
  if exists (
    select from public.accounts where personal_owner_id in (old_owner, new_owner) and versioned_budgets_enabled
  ) then
    raise exception 'This account uses versioned budgets. Reload the editor.' using errcode = '55000';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function account_internal.fence_legacy_budget_write() from public, anon, authenticated, service_role;
create trigger fence_legacy_budget_write before insert or update or delete on public.budget_store
  for each row execute function account_internal.fence_legacy_budget_write();
revoke truncate on public.budget_store from public, anon, authenticated;

-- Run explicitly in the maintenance window. The table lock drains legacy
-- writers and keeps them out until parity and the persistent fence commit.
create function account_internal.cutover_budget_account(target_account_id uuid)
returns bigint language plpgsql set search_path = '' as $$
declare
  copied bigint;
  parity record;
begin
  lock table public.budget_store in share row exclusive mode;
  perform 1 from public.accounts where id = target_account_id and not versioned_budgets_enabled for update;
  if not found then raise exception 'Account does not exist or is already versioned'; end if;
  if exists (select from public.budgets where account_id = target_account_id) then
    raise exception 'Cutover requires an empty destination; do not overwrite staged or committed budgets';
  end if;
  copied := account_internal.backfill_legacy_budgets(target_account_id);
  select * into parity from account_internal.verify_legacy_budgets(target_account_id);
  if parity.missing_count <> 0 or parity.different_count <> 0 or parity.extra_count <> 0 then
    raise exception 'Versioned budget parity check failed';
  end if;
  update public.accounts set versioned_budgets_enabled = true where id = target_account_id;
  return copied;
end;
$$;
revoke all on function account_internal.cutover_budget_account(uuid) from public, anon, authenticated, service_role;

commit;
