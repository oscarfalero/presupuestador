-- Keep the existing service-only failure receipt; add a distinct session budget outcome.
begin;
set local lock_timeout = '5s';

alter table account_internal.managed_agent_turns
  drop constraint managed_agent_turns_failure_code_check,
  add constraint managed_agent_turns_failure_code_check check (failure_code in
    ('dispatch_failed','model_failed','session_budget_exceeded','cancelled','incomplete','action_required','session_expired','timed_out','budget_changed'));

create or replace function public.fail_managed_agent_turn(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_turn_id uuid,p_provider_turn text,p_failure_code text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_failure_code is null or p_failure_code not in ('dispatch_failed','model_failed','session_budget_exceeded','cancelled','incomplete','action_required','session_expired','timed_out','budget_changed') then return false; end if;
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return false; end if;
  update account_internal.managed_agent_turns t set state='failed',provider_turn=p_provider_turn,failure_code=p_failure_code,reconcile_token=null
    where t.account_id=p_account_id and t.actor_id=p_actor_id and t.chat_id=p_chat_id and t.id=p_turn_id and t.state='pending'
    and (p_provider_turn is null or (p_provider_turn ~ '^[A-Za-z0-9_-]{1,160}$' and p_provider_turn is distinct from t.provider_previous_turn));
  return found;
end $$;

commit;
