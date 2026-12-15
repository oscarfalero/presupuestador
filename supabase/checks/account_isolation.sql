-- Run on a disposable LOCAL database after applying migrations. Fixtures roll back.
begin;

insert into auth.users (id, email, invited_at) values
  ('a0000000-0000-4000-8000-000000000001', 'account-a@example.test', now()),
  ('b0000000-0000-4000-8000-000000000002', 'account-b@example.test', now());

-- Keep fixtures in session settings so both simulated users can try known IDs.
select set_config('test.account_a', account_id::text, true) from public.account_memberships
where user_id = 'a0000000-0000-4000-8000-000000000001';
select set_config('test.account_b', account_id::text, true) from public.account_memberships
where user_id = 'b0000000-0000-4000-8000-000000000002';

-- Exercise the same idempotent function used by the backfill.
select account_internal.ensure_personal_account('a0000000-0000-4000-8000-000000000001');

do $$
begin
  if current_setting('test.account_a', true) is null
    or current_setting('test.account_b', true) is null
    or current_setting('test.account_a') = current_setting('test.account_b')
    or (select count(*) from public.account_memberships
        where user_id = 'a0000000-0000-4000-8000-000000000001'
        and account_id = current_setting('test.account_a')::uuid and role = 'owner') <> 1 then
    raise exception 'Invites must get distinct accounts; repeating provisioning must preserve ownership and IDs';
  end if;
  if has_function_privilege('authenticated', 'account_internal.ensure_personal_account(uuid)', 'execute')
    or has_function_privilege('anon', 'account_internal.provision_auth_user()', 'execute') then
    raise exception 'Internal provisioning functions must not be callable by API users';
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);

do $$
begin
  if (select count(*) from public.accounts where id = current_setting('test.account_a')::uuid) <> 1
    or (select count(*) from public.account_memberships) <> 1
    or exists (select from public.accounts where id = current_setting('test.account_b')::uuid)
    or exists (select from public.account_memberships where account_id = current_setting('test.account_b')::uuid) then
    raise exception 'Account A must only see its own data, even when it knows the other account ID';
  end if;

  begin
    update public.account_memberships set account_id = current_setting('test.account_b')::uuid;
    raise exception 'Membership writes must not be available to authenticated clients';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.accounts (personal_owner_id) values ('a0000000-0000-4000-8000-000000000001');
    raise exception 'Account inserts must not be available to authenticated clients';
  exception when insufficient_privilege then null;
  end;
end;
$$;

select set_config('request.jwt.claim.sub', 'b0000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims', '{"sub":"b0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);

do $$
begin
  if (select count(*) from public.accounts where id = current_setting('test.account_b')::uuid) <> 1
    or (select count(*) from public.account_memberships where account_id = current_setting('test.account_b')::uuid) <> 1
    or exists (select from public.accounts where id = current_setting('test.account_a')::uuid)
    or exists (select from public.account_memberships where account_id = current_setting('test.account_a')::uuid) then
    raise exception 'Account B must only see its own account and membership';
  end if;
end;
$$;

reset role;
set local role anon;
do $$
begin
  if has_table_privilege('public.accounts', 'select')
    or has_table_privilege('public.account_memberships', 'select') then
    raise exception 'Anonymous users must not have account or membership read grants';
  end if;
end;
$$;

rollback;
