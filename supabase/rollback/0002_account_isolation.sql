-- Only for rolling back #65 before any later migration or feature uses account IDs.
-- Review migration history separately; never use CASCADE to force this rollback.
begin;

drop trigger provision_presupuestador_account on auth.users;
drop function account_internal.provision_auth_user();
drop function account_internal.ensure_personal_account(uuid);
drop policy accounts_read_membership on public.accounts;
drop table public.account_memberships;
drop table public.accounts;
drop schema account_internal;

commit;
