begin;
set local lock_timeout = '5s';

create table account_internal.assistant_control (
  singleton boolean primary key default true check (singleton),
  paused boolean not null default false,
  invalidate_before timestamptz not null default '-infinity',
  changed_at timestamptz not null default clock_timestamp()
);
insert into account_internal.assistant_control default values;
alter table account_internal.assistant_control enable row level security;
revoke all on account_internal.assistant_control from public, anon, authenticated, service_role;

-- Run in an operator SQL session, never through an app/browser key. The row UPDATE
-- drains writes/admissions with a SHARE lock before the pause is acknowledged.
create function account_internal.set_assistant_paused(p_paused boolean)
returns boolean language plpgsql set search_path = '' as $$
declare current_pause boolean; changed timestamptz;
begin
  if p_paused is null then raise exception 'Set an explicit pause state'; end if;
  select paused into strict current_pause from account_internal.assistant_control where singleton for update;
  if current_pause = p_paused then return current_pause; end if;
  changed := clock_timestamp();
  update account_internal.assistant_control set paused=p_paused, changed_at=changed,
    invalidate_before=case when p_paused then changed else invalidate_before end where singleton;
  return p_paused;
end $$;
revoke all on function account_internal.set_assistant_paused(boolean) from public, anon, authenticated, service_role;

create function public.assistant_admission_open()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select not paused from account_internal.assistant_control where singleton),false);
$$;
revoke all on function public.assistant_admission_open() from public, anon, authenticated, service_role;
grant execute on function public.assistant_admission_open() to service_role;

create function account_internal.fence_assistant_admission()
returns trigger language plpgsql security definer set search_path = '' as $$
declare enabled boolean;
begin
  select not paused into enabled from account_internal.assistant_control where singleton for share;
  if enabled is distinct from true then raise exception 'Assistant paused' using errcode='55000'; end if;
  return new;
end $$;
revoke all on function account_internal.fence_assistant_admission() from public, anon, authenticated, service_role;
create trigger fence_managed_admission before insert on account_internal.managed_agent_turns
  for each row execute function account_internal.fence_assistant_admission();
create trigger fence_legacy_admission before insert or update of started_at on account_internal.assistant_turns
  for each row when (new.state='running') execute function account_internal.fence_assistant_admission();

create function public.managed_turn_may_dispatch(p_account_id uuid, p_actor_id uuid, p_chat_id uuid, p_turn_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select from account_internal.managed_agent_turns t cross join account_internal.assistant_control c
    where t.account_id=p_account_id and t.actor_id=p_actor_id and t.chat_id=p_chat_id and t.id=p_turn_id
      and t.state='pending' and c.singleton and not c.paused and t.created_at>c.invalidate_before
      and account_internal.assistant_turn_owner(p_account_id,p_actor_id));
$$;
revoke all on function public.managed_turn_may_dispatch(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.managed_turn_may_dispatch(uuid,uuid,uuid,uuid) to service_role;

create function public.legacy_turn_may_dispatch(p_account_id uuid, p_actor_id uuid, p_request_id uuid, p_lease uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select from account_internal.assistant_turns t cross join account_internal.assistant_control c
    where t.account_id=p_account_id and t.actor_id=p_actor_id and t.request_id=p_request_id and t.lease=p_lease
      and t.state='running' and t.lease_until>now() and c.singleton and not c.paused and t.started_at>c.invalidate_before
      and account_internal.assistant_turn_owner(p_account_id,p_actor_id));
$$;
revoke all on function public.legacy_turn_may_dispatch(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.legacy_turn_may_dispatch(uuid,uuid,uuid,uuid) to service_role;

create or replace function public.write_budget_version(
  p_account_id uuid, p_actor_id uuid, p_channel text, p_operation_id uuid,
  p_budget_id text, p_action text, p_expected_version bigint, p_document jsonb
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare control account_internal.assistant_control%rowtype;
begin
  if p_channel='assistant' then
    select * into control from account_internal.assistant_control where singleton for share;
    if not found or control.paused then return jsonb_build_object('status','forbidden'); end if;
    -- After a stop, never accept a result admitted before that stop, even after resume.
    if control.invalidate_before > '-infinity' and not (
      exists (select from account_internal.managed_agent_turns t where t.account_id=p_account_id and t.actor_id=p_actor_id
        and t.id=p_operation_id and t.state='pending' and t.created_at>control.invalidate_before)
      or exists (select from account_internal.assistant_turns t where t.account_id=p_account_id and t.actor_id=p_actor_id
        and t.request_id=p_operation_id and t.state='running' and t.started_at>control.invalidate_before)
    ) then return jsonb_build_object('status','forbidden'); end if;
  end if;
  perform 1 from public.accounts where id = p_account_id and versioned_budgets_enabled for share;
  if not found then return jsonb_build_object('status','forbidden'); end if;
  return account_internal.write_budget_version(p_account_id, p_actor_id, p_channel, p_operation_id,
    p_budget_id, p_action, p_expected_version, p_document);
end;
$$;
commit;
