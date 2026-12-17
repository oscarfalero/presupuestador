-- Fence obsolete outputs immediately; send revised instructions through a leased outbox.
begin;
set local lock_timeout = '5s';
alter table account_internal.managed_agent_turns
  drop constraint managed_agent_turns_state_check,
  add constraint managed_agent_turns_state_check check (state in ('pending','completed','failed','superseded')),
  add column revision_of uuid,
  add column revision_token uuid,
  add column submitted_at timestamptz,
  add column dispatch_token uuid,
  add column dispatch_until timestamptz,
  add constraint managed_agent_revision_pair check ((revision_of is null) = (revision_token is null)),
  drop constraint managed_agent_turns_failure_code_check,
  add constraint managed_agent_turns_failure_code_check check (failure_code in ('dispatch_failed','model_failed','cancelled','incomplete','action_required','session_expired','timed_out','budget_changed'));

create or replace function public.fail_managed_agent_turn(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_turn_id uuid,p_provider_turn text,p_failure_code text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if p_failure_code is null or p_failure_code not in ('dispatch_failed','model_failed','cancelled','incomplete','action_required','session_expired','timed_out','budget_changed') then return false; end if;
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return false; end if;
  update account_internal.managed_agent_turns t set state='failed',provider_turn=p_provider_turn,failure_code=p_failure_code,reconcile_token=null
    where t.account_id=p_account_id and t.actor_id=p_actor_id and t.chat_id=p_chat_id and t.id=p_turn_id and t.state='pending'
    and (p_provider_turn is null or (p_provider_turn ~ '^[A-Za-z0-9_-]{1,160}$' and p_provider_turn is distinct from t.provider_previous_turn));
  return found;
end $$;

create function public.revise_managed_agent_turn(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_old_turn uuid,p_new_turn uuid,p_message text,p_locale text)
returns text language plpgsql security definer set search_path = '' as $$
declare previous account_internal.managed_agent_turns%rowtype; bucket timestamptz;
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return 'forbidden'; end if;
  if p_old_turn is null or p_new_turn is null or p_old_turn=p_new_turn or p_message is null or char_length(p_message) not between 1 and 2000
    or p_locale is null or p_locale not in ('es','en') then return 'invalid'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_account_id::text,87));
  if exists(select from account_internal.managed_agent_turns where account_id=p_account_id and actor_id=p_actor_id and chat_id=p_chat_id
    and id=p_new_turn and revision_of=p_old_turn and message=p_message and locale=p_locale) then return 'existing'; end if;
  perform 1 from account_internal.managed_agent_chats where account_id=p_account_id and actor_id=p_actor_id and id=p_chat_id and session_id is not null for update;
  if not found then return 'not_found'; end if;
  select * into previous from account_internal.managed_agent_turns
    where account_id=p_account_id and actor_id=p_actor_id and chat_id=p_chat_id and id=p_old_turn for update;
  if not found then return 'not_found'; end if;
  if previous.state<>'pending' or previous.created_at<=clock_timestamp()-interval '30 minutes' then return 'revision_conflict'; end if;
  if previous.submitted_at is null then return 'busy'; end if;
  bucket := date_trunc('minute',clock_timestamp());
  insert into account_internal.assistant_usage_minutes as u(account_id,minute_start,admitted) values(p_account_id,bucket,1)
    on conflict(account_id,minute_start) do update set admitted=u.admitted+1 where u.admitted<6;
  if not found then return 'limited'; end if;
  update account_internal.managed_agent_turns set state='superseded',reconcile_token=null
    where account_id=p_account_id and actor_id=p_actor_id and id=p_old_turn;
  insert into account_internal.managed_agent_turns(account_id,actor_id,chat_id,id,message,files,locale,budget_id,budget_version,provider_previous_turn,
    state,revision_of,revision_token)
    values(p_account_id,p_actor_id,p_chat_id,p_new_turn,p_message,'[]',p_locale,previous.budget_id,previous.budget_version,previous.provider_previous_turn,
      'pending',p_old_turn,gen_random_uuid());
  update account_internal.managed_agent_chats set updated_at=clock_timestamp() where account_id=p_account_id and actor_id=p_actor_id and id=p_chat_id;
  return 'started';
end $$;

create function public.claim_managed_agent_revision_dispatch(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_turn_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare token uuid:=gen_random_uuid();
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return null; end if;
  update account_internal.managed_agent_turns set dispatch_token=token,dispatch_until=clock_timestamp()+interval '30 seconds'
    where account_id=p_account_id and actor_id=p_actor_id and chat_id=p_chat_id and id=p_turn_id and state='pending'
    and revision_of is not null and submitted_at is null and (dispatch_until is null or dispatch_until<=clock_timestamp());
  if not found then return null; end if;
  return token;
end $$;

create function public.ack_managed_agent_submission(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_turn_id uuid,p_dispatch_token uuid default null)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return false; end if;
  update account_internal.managed_agent_turns set submitted_at=clock_timestamp(),dispatch_token=null,dispatch_until=null
    where account_id=p_account_id and actor_id=p_actor_id and chat_id=p_chat_id and id=p_turn_id and state='pending' and submitted_at is null
    and ((revision_of is null and p_dispatch_token is null) or
         (revision_of is not null and dispatch_token=p_dispatch_token and dispatch_until>clock_timestamp()));
  return found;
end $$;

-- Keep 0011's atomic writer, but close its old entry point to callers that could omit the revision fence.
alter function public.finish_managed_agent_turn(uuid,uuid,uuid,uuid,text,text,text,jsonb) set schema account_internal;
revoke all on function account_internal.finish_managed_agent_turn(uuid,uuid,uuid,uuid,text,text,text,jsonb) from public,anon,authenticated,service_role;
create function public.finish_managed_agent_turn(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_turn_id uuid,p_provider_turn text,
  p_message text,p_action text default null,p_document jsonb default null,p_revision_token uuid default null)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return false; end if;
  perform 1 from account_internal.managed_agent_turns where account_id=p_account_id and actor_id=p_actor_id and chat_id=p_chat_id and id=p_turn_id
    and state='pending' and revision_token is not distinct from p_revision_token and (revision_of is null or submitted_at is not null) for update;
  if not found then return false; end if;
  return account_internal.finish_managed_agent_turn(p_account_id,p_actor_id,p_chat_id,p_turn_id,p_provider_turn,p_message,p_action,p_document);
end $$;

revoke all on function public.revise_managed_agent_turn(uuid,uuid,uuid,uuid,uuid,text,text),
  public.claim_managed_agent_revision_dispatch(uuid,uuid,uuid,uuid),public.ack_managed_agent_submission(uuid,uuid,uuid,uuid,uuid),
  public.finish_managed_agent_turn(uuid,uuid,uuid,uuid,text,text,text,jsonb,uuid) from public,anon,authenticated,service_role;
grant execute on function public.revise_managed_agent_turn(uuid,uuid,uuid,uuid,uuid,text,text),
  public.claim_managed_agent_revision_dispatch(uuid,uuid,uuid,uuid),public.ack_managed_agent_submission(uuid,uuid,uuid,uuid,uuid),
  public.finish_managed_agent_turn(uuid,uuid,uuid,uuid,text,text,text,jsonb,uuid) to service_role;
commit;
