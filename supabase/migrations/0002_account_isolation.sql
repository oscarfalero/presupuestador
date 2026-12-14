-- Add account identity without changing budget_store, company_store, or existing logins.
-- Keep the trigger, backfill, and grants atomic, including when applied via psql.
begin;
set local lock_timeout = '5s';

create schema account_internal;
revoke all on schema account_internal from public, anon, authenticated, service_role;

create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  personal_owner_id uuid not null unique references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

-- The pilot has exactly one owner per account and one account per user.
-- Team memberships and ownership transfers are deliberately not exposed yet.
create table public.account_memberships (
  user_id uuid primary key references auth.users (id) on delete cascade,
  account_id uuid not null unique references public.accounts (id) on delete cascade,
  role text not null default 'owner' check (role = 'owner')
);

alter table public.accounts enable row level security;
alter table public.account_memberships enable row level security;

-- Explicitly remove any grants inherited from the project's default privileges.
revoke all on public.accounts, public.account_memberships from public, anon, authenticated;
grant select on public.accounts, public.account_memberships to authenticated;

create policy account_memberships_read_own on public.account_memberships
  for select to authenticated using (user_id = (select auth.uid()));

create policy accounts_read_membership on public.accounts
  for select to authenticated using (
    id in (
      select membership.account_id from public.account_memberships as membership
      where membership.user_id = (select auth.uid())
    )
  );

-- Internal helper. Both the backfill and the Auth trigger use the same path.
-- It is invoker-only and not executable by any Data API role.
create function account_internal.ensure_personal_account(owner_id uuid)
returns void language plpgsql set search_path = '' as $$
begin
  insert into public.accounts (personal_owner_id) values (owner_id)
  on conflict (personal_owner_id) do nothing;

  insert into public.account_memberships (user_id, account_id)
  select owner_id, account.id from public.accounts as account
  where account.personal_owner_id = owner_id
  on conflict (user_id) do nothing;
end;
$$;
revoke all on function account_internal.ensure_personal_account(uuid)
  from public, anon, authenticated, service_role;

-- Auth's database role cannot write the new tables directly. This trigger is
-- the only elevated entry point and uses NEW.id, never user-supplied metadata.
create function account_internal.provision_auth_user()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform account_internal.ensure_personal_account(new.id);
  return new;
end;
$$;
revoke all on function account_internal.provision_auth_user()
  from public, anon, authenticated, service_role;

-- Install the trigger before reading existing users so a concurrent invite
-- cannot fall between the backfill and provisioning (DDL locks until commit).
create trigger provision_presupuestador_account
  after insert on auth.users
  for each row execute function account_internal.provision_auth_user();

do $$
begin
  perform account_internal.ensure_personal_account(existing.id) from auth.users as existing;
end;
$$;

commit;
