begin;
set local lock_timeout = '5s';

-- Keep the existing cutover and operational-stop checks on both write paths.
alter function public.write_budget_version(uuid,uuid,text,uuid,text,text,bigint,jsonb)
  rename to write_budget_version_with_cutover;
alter function public.write_budget_version_with_cutover(uuid,uuid,text,uuid,text,text,bigint,jsonb)
  set schema account_internal;

create function public.write_budget_version(
  p_account_id uuid, p_actor_id uuid, p_channel text, p_operation_id uuid,
  p_budget_id text, p_action text, p_expected_version bigint, p_document jsonb
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare managed_chat uuid;
begin
  if p_channel='assistant' then
    select t.chat_id into managed_chat from account_internal.managed_agent_turns t
      where t.account_id=p_account_id and t.actor_id=p_actor_id and t.id=p_operation_id for update;
    if found and account_internal.managed_chat_has_originals(p_account_id,p_actor_id,managed_chat) then
      return jsonb_build_object('status','forbidden');
    end if;
  end if;
  return account_internal.write_budget_version_with_cutover(p_account_id,p_actor_id,p_channel,p_operation_id,
    p_budget_id,p_action,p_expected_version,p_document);
end $$;

revoke all on function account_internal.write_budget_version_with_cutover(uuid,uuid,text,uuid,text,text,bigint,jsonb),
  public.write_budget_version(uuid,uuid,text,uuid,text,text,bigint,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.write_budget_version(uuid,uuid,text,uuid,text,text,bigint,jsonb) to service_role;

-- Only the trusted server supplies action, target and version, after verifying the
-- provider response belongs to this session and authorizing a direct edit. The
-- database independently checks those values against the admitted turn.
create function public.finish_managed_original_edit(
  p_account_id uuid, p_actor_id uuid, p_chat_id uuid, p_turn_id uuid,
  p_session_id text, p_provider_turn text, p_revision_token uuid, p_message text,
  p_action text, p_budget_id text, p_expected_version bigint, p_document jsonb
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  current_turn account_internal.managed_agent_turns%rowtype;
  session_state account_internal.managed_session_cleanup%rowtype;
  control account_internal.assistant_control%rowtype;
  result jsonb;
  outcome jsonb;
  status text;
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return jsonb_build_object('status','forbidden'); end if;
  if p_session_id is null or p_provider_turn is null or p_provider_turn !~ '^[A-Za-z0-9_-]{1,160}$'
    or p_message is null or char_length(p_message) not between 1 and 8000
    or p_action is null or p_action not in ('create','update') or p_budget_id is null then
    return jsonb_build_object('status','invalid');
  end if;

  -- Same chat-before-turn lock order as revision admission. Hold the session and
  -- stop fences through the write so cleanup, revision and pause cannot slip in.
  perform 1 from account_internal.managed_agent_chats c
    where (c.account_id,c.actor_id,c.id)=(p_account_id,p_actor_id,p_chat_id)
      and c.session_id=p_session_id and c.environment_id is not null for update;
  if not found then return jsonb_build_object('status','forbidden'); end if;
  select * into current_turn from account_internal.managed_agent_turns t
    where (t.account_id,t.actor_id,t.chat_id,t.id)=(p_account_id,p_actor_id,p_chat_id,p_turn_id)
      and t.state='pending' and t.submitted_at is not null and t.revision_token is not distinct from p_revision_token
    for update;
  if not found or not account_internal.managed_chat_has_originals(p_account_id,p_actor_id,p_chat_id)
    or p_provider_turn is not distinct from current_turn.provider_previous_turn
    or exists (select from account_internal.managed_agent_turns t
      where (t.account_id,t.actor_id,t.chat_id)=(p_account_id,p_actor_id,p_chat_id) and t.provider_turn=p_provider_turn) then
    return jsonb_build_object('status','forbidden');
  end if;

  if (p_action='create' and (p_budget_id<>p_turn_id::text or p_expected_version is not null
      or current_turn.budget_id is not null or current_turn.budget_version is not null))
    or (p_action='update' and (p_budget_id is distinct from current_turn.budget_id
      or p_expected_version is null or p_expected_version<=0
      or p_expected_version is distinct from current_turn.budget_version)) then
    return jsonb_build_object('status','invalid');
  end if;

  select * into session_state from account_internal.managed_session_cleanup s where s.session_id=p_session_id for share;
  if not found then return jsonb_build_object('status','forbidden'); end if;
  select * into control from account_internal.assistant_control where singleton for share;
  if not found or control.paused or current_turn.created_at<=control.invalidate_before
    or current_turn.created_at<=clock_timestamp()-interval '30 minutes'
    or session_state.registered_at<=control.invalidate_before or session_state.due_at<=clock_timestamp()
    or session_state.api_missing_at is not null or session_state.token is not null then
    return jsonb_build_object('status','forbidden');
  end if;

  result := account_internal.write_budget_version_with_cutover(p_account_id,p_actor_id,'assistant',p_turn_id,
    p_budget_id,p_action,p_expected_version,p_document);
  status := case when result->>'status'='applied' and result->>'replayed'='false' then 'applied'
    when result->>'status' in ('conflict','not_found') then 'conflict' else 'rejected' end;
  outcome := jsonb_build_object('message',p_message,'writeStatus',status);
  if status='applied' then
    outcome := outcome || jsonb_build_object('budgetId',p_budget_id,'version',result->'version');
  end if;
  update account_internal.managed_agent_turns t set provider_turn=p_provider_turn,reply=outcome,state='completed',reconcile_token=null
    where (t.account_id,t.actor_id,t.chat_id,t.id)=(p_account_id,p_actor_id,p_chat_id,p_turn_id);
  return (outcome - 'message' - 'writeStatus') || jsonb_build_object('status',status);
end $$;

revoke all on function public.finish_managed_original_edit(uuid,uuid,uuid,uuid,text,text,uuid,text,text,text,bigint,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.finish_managed_original_edit(uuid,uuid,uuid,uuid,text,text,uuid,text,text,text,bigint,jsonb)
  to service_role;

-- Resolve a typed exact name/number and hold its row through admission. Lock
-- at most two rows; a partial or non-unique match must never select a target.
create function public.begin_named_managed_agent_turn(p_account_id uuid, p_actor_id uuid, p_chat_id uuid,
  p_turn_id uuid, p_name text, p_message text, p_files jsonb, p_locale text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare matches text[];
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return jsonb_build_object('status','forbidden'); end if;
  if p_name is null or char_length(p_name) not between 1 and 200 or strpos(p_message,p_name)=0 then
    return jsonb_build_object('status','invalid');
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_account_id::text,87));
  perform 1 from account_internal.managed_agent_chats c
    where (c.account_id,c.actor_id,c.id)=(p_account_id,p_actor_id,p_chat_id) for update;
  if exists (select from account_internal.managed_agent_turns t
    where (t.account_id,t.actor_id,t.id)=(p_account_id,p_actor_id,p_turn_id)) then
    return jsonb_build_object('status','existing');
  end if;
  select array_agg(m.id) into matches from (
    select b.id from public.budgets b
    where b.account_id=p_account_id and b.deleted_at is null
      and length(b.id) between 1 and 255 and b.id not in ('.','..') and b.id !~ '[/[:cntrl:]]' and strpos(b.id,chr(92))=0
      and (b.document->>'name'=p_name or b.document->>'number'=p_name)
    order by b.id limit 2 for share
  ) m;
  if cardinality(matches) is distinct from 1 then return jsonb_build_object('status','budget_target_required'); end if;
  return public.begin_managed_agent_turn(p_account_id,p_actor_id,p_chat_id,p_turn_id,matches[1],p_message,p_files,p_locale);
end $$;

revoke all on function public.begin_named_managed_agent_turn(uuid,uuid,uuid,uuid,text,text,jsonb,text)
  from public,anon,authenticated,service_role;
grant execute on function public.begin_named_managed_agent_turn(uuid,uuid,uuid,uuid,text,text,jsonb,text) to service_role;

commit;
