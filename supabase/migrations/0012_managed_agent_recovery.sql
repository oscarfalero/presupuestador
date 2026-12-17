-- Recover admitted work without a browser session. Only service-role callers may claim work.
begin;
set local lock_timeout = '5s';

alter table account_internal.managed_agent_turns
  add column failure_code text check (failure_code in ('dispatch_failed','model_failed','cancelled','incomplete','action_required','session_expired','timed_out')),
  add column reconcile_at timestamptz not null default now(),
  add column reconcile_token uuid;
create index managed_turn_due on account_internal.managed_agent_turns(reconcile_at,created_at,id) where state='pending';

create function public.claim_managed_agent_recovery(p_limit integer default 4)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare result jsonb;
begin
  perform account_internal.abort_revoked_managed_agent_turns(8);
  with due as (
    select t.account_id,t.actor_id,t.id from account_internal.managed_agent_turns t
    where t.state='pending' and t.reconcile_at<=now() and account_internal.assistant_turn_owner(t.account_id,t.actor_id)
    order by t.reconcile_at,t.created_at,t.id limit least(greatest(coalesce(p_limit,4),1),8)
    for update skip locked
  ), claimed as (
    update account_internal.managed_agent_turns t set reconcile_at=now()+interval '90 seconds',reconcile_token=gen_random_uuid()
    from due d where t.account_id=d.account_id and t.actor_id=d.actor_id and t.id=d.id
    returning t.account_id,t.actor_id,t.chat_id,t.id,t.reconcile_token
  ) select coalesce(jsonb_agg(jsonb_build_object('accountId',account_id,'userId',actor_id,
    'chatId',chat_id,'turnId',id,'token',reconcile_token)),'[]'::jsonb) into result from claimed;
  return result;
end $$;

create function public.release_managed_agent_recovery(p_account_id uuid,p_actor_id uuid,p_turn_id uuid,p_token uuid,p_delay_seconds integer)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update account_internal.managed_agent_turns t set reconcile_at=clock_timestamp()+make_interval(secs=>least(greatest(coalesce(p_delay_seconds,10),1),60)),
    reconcile_token=null where t.account_id=p_account_id and t.actor_id=p_actor_id and t.id=p_turn_id and t.state='pending'
    and t.reconcile_token=p_token and t.reconcile_at>clock_timestamp();
  return found;
end $$;

-- Distinguish terminal failures without persisting provider error text or partial assistant output.
create function public.fail_managed_agent_turn(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_turn_id uuid,p_provider_turn text,p_failure_code text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_failure_code is null or p_failure_code not in ('dispatch_failed','model_failed','cancelled','incomplete','action_required','session_expired','timed_out') then return false; end if;
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return false; end if;
  update account_internal.managed_agent_turns t set state='failed',provider_turn=p_provider_turn,failure_code=p_failure_code,reconcile_token=null
    where t.account_id=p_account_id and t.actor_id=p_actor_id and t.chat_id=p_chat_id and t.id=p_turn_id and t.state='pending'
    and (p_provider_turn is null or (p_provider_turn ~ '^[A-Za-z0-9_-]{1,160}$' and p_provider_turn is distinct from t.provider_previous_turn));
  return found;
end $$;

-- Recovery has no interactive cookie. Read only the budget bound at admission, and only its original version.
create function public.read_managed_agent_recovery_budget(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_turn_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare document jsonb;
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return jsonb_build_object('status','forbidden'); end if;
  select b.document into document from account_internal.managed_agent_turns t
    join public.budgets b on b.account_id=t.account_id and b.id=t.budget_id and b.version=t.budget_version and b.deleted_at is null
    where t.account_id=p_account_id and t.actor_id=p_actor_id and t.chat_id=p_chat_id and t.id=p_turn_id and t.state='pending';
  if not found then return jsonb_build_object('status','conflict'); end if;
  return jsonb_build_object('status','ok','document',document);
end $$;

-- Revocation should neither resume the turn nor keep consuming queue slots.
create function account_internal.abort_revoked_managed_agent_turns(p_limit integer default 8)
returns integer language plpgsql security definer set search_path = '' as $$
declare affected integer;
begin
  with revoked as (
    select t.account_id,t.actor_id,t.id from account_internal.managed_agent_turns t
    where t.state='pending' and t.reconcile_at<=now()
      and not account_internal.assistant_turn_owner(t.account_id,t.actor_id)
    order by t.reconcile_at,t.created_at,t.id limit least(greatest(coalesce(p_limit,8),1),8)
    for update skip locked
  ) update account_internal.managed_agent_turns t set state='failed',failure_code='cancelled',reconcile_token=null
     from revoked r where t.account_id=r.account_id and t.actor_id=r.actor_id and t.id=r.id;
  get diagnostics affected=row_count;
  return affected;
end $$;

revoke all on function public.claim_managed_agent_recovery(integer), public.release_managed_agent_recovery(uuid,uuid,uuid,uuid,integer),
  public.fail_managed_agent_turn(uuid,uuid,uuid,uuid,text,text),public.read_managed_agent_recovery_budget(uuid,uuid,uuid,uuid),
  account_internal.abort_revoked_managed_agent_turns(integer) from public,anon,authenticated,service_role;
grant execute on function public.claim_managed_agent_recovery(integer), public.release_managed_agent_recovery(uuid,uuid,uuid,uuid,integer),
  public.fail_managed_agent_turn(uuid,uuid,uuid,uuid,text,text), public.read_managed_agent_recovery_budget(uuid,uuid,uuid,uuid) to service_role;
commit;
