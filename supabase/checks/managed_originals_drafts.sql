-- Local only; synthetic fixtures roll back. Requires 0023.
begin;
insert into auth.users(id,email) values
 ('a0000000-0000-4000-8000-000000000102','managed-drafts-a@example.test'),
 ('b0000000-0000-4000-8000-000000000102','managed-drafts-b@example.test');
do $$
declare
  actor uuid := 'a0000000-0000-4000-8000-000000000102';
  outsider uuid := 'b0000000-0000-4000-8000-000000000102';
  account uuid := (select account_id from public.account_memberships where user_id=actor);
  foreign_account uuid := (select account_id from public.account_memberships where user_id=outsider);
  chat uuid := gen_random_uuid(); job uuid := gen_random_uuid(); revised uuid := gen_random_uuid(); followup uuid := gen_random_uuid();
  text_chat uuid := gen_random_uuid(); text_job uuid := gen_random_uuid();
  stopped_chat uuid := gen_random_uuid(); stopped_job uuid := gen_random_uuid();
  files jsonb := '[{"name":"scope.pdf"}]';
  draft jsonb := jsonb_build_object('id',revised::text,'name','Private draft contents','chapters',
    '[{"id":"work","order":0,"title":"Work"}]'::jsonb,'items',
    '[{"id":"item","chapterId":"work","order":0,"code":"1.01","title":"Paint","description":"Scope p. 1","um":"m2","quantity":2,"price":0}]'::jsonb,
    'number','','clientName','','address','','date','','ivaPct',0,'ivaIncluded',false,'intro','','terms','','payment','');
  budget jsonb := '{"id":"draft-baseline","name":"Existing official budget"}';
  result jsonb; history_turn jsonb; expected_turn jsonb; token uuid; lease uuid; role_name text;
  begin_rpc text := 'public.begin_managed_agent_turn(uuid,uuid,uuid,uuid,text,text,jsonb,text)';
  finish_rpc text := 'public.finish_managed_originals_draft(uuid,uuid,uuid,uuid,text,text,jsonb,uuid)';
  read_rpc text := 'public.read_managed_originals_draft(uuid,uuid,uuid,uuid)';
  missing jsonb := '{"status":"not_found"}';
  forbidden jsonb := '{"status":"forbidden"}';
begin
  foreach role_name in array array['anon','authenticated','service_role'] loop
    if has_function_privilege(role_name,begin_rpc,'execute') is distinct from (role_name='service_role')
      or has_function_privilege(role_name,finish_rpc,'execute') is distinct from (role_name='service_role')
      or has_function_privilege(role_name,read_rpc,'execute') is distinct from (role_name='service_role')
      or has_column_privilege(role_name,'account_internal.managed_agent_turns','originals_draft','select') then
      raise exception 'Unexpected draft privileges for %',role_name;
    end if;
  end loop;
  perform account_internal.cutover_budget_account(account);
  perform account_internal.cutover_budget_account(foreign_account);
  if public.write_budget_version(account,actor,'web',gen_random_uuid(),'draft-baseline','create',null,budget)->>'status' is distinct from 'applied'
    then raise exception 'Could not seed official budget'; end if;
  select document into strict budget from public.budgets where account_id=account and id='draft-baseline';

  result := public.begin_managed_agent_turn(account,actor,chat,job,'draft-baseline','Draft a budget from these originals',files,'en');
  if result->>'status' is distinct from 'started' or result->'document' is distinct from 'null'::jsonb
    or result->'version' is distinct from 'null'::jsonb or not exists (
      select from account_internal.managed_agent_turns where account_id=account and actor_id=actor and id=job
        and budget_id is null and budget_version is null) then
    raise exception 'Original-bearing turn was not admitted without official budget context'; end if;
  if not public.bind_managed_agent_session(account,actor,chat,job,'draft_synthetic_session','draft_synthetic_env')
    or not public.ack_managed_agent_submission(account,actor,chat,job) then raise exception 'Could not acknowledge original-bearing turn'; end if;
  -- Simulate a pending originals turn admitted before budget binding was fenced.
  update account_internal.managed_agent_turns set budget_id='draft-baseline',budget_version=1
    where account_id=account and actor_id=actor and id=job;
  if public.revise_managed_agent_turn(account,actor,chat,job,revised,'Use the corrected scope','en') is distinct from 'started'
    then raise exception 'Could not revise original-bearing turn'; end if;
  select revision_token into strict token from account_internal.managed_agent_turns
    where account_id=account and actor_id=actor and id=revised and budget_id is null and budget_version is null;
  if public.finish_managed_originals_draft(account,actor,chat,job,'provider_draft','Superseded',draft||jsonb_build_object('id',job::text))
    or public.finish_managed_originals_draft(account,actor,chat,revised,'provider_draft','Unsubmitted',draft,token) then
    raise exception 'Superseded or unsubmitted turn finalized a draft'; end if;
  lease := public.claim_managed_agent_revision_dispatch(account,actor,chat,revised);
  if lease is null or not public.ack_managed_agent_submission(account,actor,chat,revised,lease) then raise exception 'Could not acknowledge revision'; end if;
  if public.finish_managed_originals_draft(account,actor,chat,revised,'provider_draft','Missing token',draft)
    or public.finish_managed_originals_draft(account,actor,chat,revised,'provider_draft','Wrong token',draft,gen_random_uuid())
    or public.finish_managed_originals_draft(account,outsider,chat,revised,'provider_draft','Wrong actor',draft,token)
    or public.finish_managed_originals_draft(foreign_account,outsider,chat,revised,'provider_draft','Wrong account',draft,token)
    or public.finish_managed_originals_draft(account,actor,text_chat,revised,'provider_draft','Wrong chat',draft,token) then
    raise exception 'Scope or revision fence bypassed'; end if;

  if public.finish_managed_originals_draft(account,actor,chat,revised,null,'No provider turn',draft,token)
    or public.finish_managed_originals_draft(account,actor,chat,revised,'invalid turn!','Invalid provider turn',draft,token)
    or public.finish_managed_originals_draft(account,actor,chat,revised,'provider_draft','Wrong ID',draft||jsonb_build_object('id',job::text),token)
    or public.finish_managed_originals_draft(account,actor,chat,revised,'provider_draft','Invalid shape',draft||'{"items":{}}',token)
    or public.finish_managed_originals_draft(account,actor,chat,revised,'provider_draft','Oversize',draft||jsonb_build_object('name',repeat('x',3_000_001)),token)
    or public.finish_managed_originals_draft(account,actor,chat,revised,'provider_draft','Too many chapters',draft||jsonb_build_object('chapters',('['||repeat('{},',5000)||'{}]')::jsonb),token)
    or public.finish_managed_originals_draft(account,actor,chat,revised,'provider_draft','Too many items',draft||jsonb_build_object('items',('['||repeat('{},',5000)||'{}]')::jsonb),token) then
    raise exception 'Malformed draft or provider turn accepted'; end if;
  select entry into strict history_turn from jsonb_array_elements(public.read_managed_agent_chat(account,actor,chat)->'turns') entry
    where entry->>'id'=revised::text;
  if public.read_managed_originals_draft(account,actor,chat,revised) is distinct from missing
    or history_turn->'reply' is distinct from 'null'::jsonb then
    raise exception 'Rejected draft left content or a receipt'; end if;

  if public.finish_managed_originals_draft(account,actor,chat,revised,'provider_draft','Draft ready',draft,token) is distinct from true then
    raise exception 'Draft finalization did not succeed'; end if;
  if public.finish_managed_originals_draft(account,actor,chat,revised,'provider_duplicate','Duplicate finalization',draft,token) is distinct from false then
    raise exception 'Draft finalization succeeded twice'; end if;
  if public.read_managed_originals_draft(account,actor,chat,revised) is distinct from jsonb_build_object('status','ok','draft',draft)
    or public.read_managed_originals_draft(account,outsider,chat,revised) is distinct from forbidden
    or public.read_managed_originals_draft(foreign_account,outsider,chat,revised) is distinct from missing
    or public.read_managed_originals_draft(account,actor,text_chat,revised) is distinct from missing then
    raise exception 'Draft content missing or exposed outside its scope'; end if;
  result := public.read_managed_agent_chat(account,actor,chat);
  select to_jsonb(t)-'originals_draft'-'account_id'-'actor_id'-'chat_id' into strict expected_turn
    from account_internal.managed_agent_turns t where account_id=account and actor_id=actor and id=revised;
  select entry into strict history_turn from jsonb_array_elements(result->'turns') entry where entry->>'id'=revised::text;
  if result->'hasOriginals' is distinct from 'true'::jsonb
    or history_turn is distinct from expected_turn
    or history_turn->'reply' is distinct from '{"message":"Draft ready","draftAvailable":true}'::jsonb
    or history_turn->>'provider_turn' is distinct from 'provider_draft' then
    raise exception 'Chat history did not preserve its metadata-only shape'; end if;
  if (select count(*) from public.budgets where account_id=account)<>1
    or not exists(select from public.budgets where account_id=account and id='draft-baseline' and version=1 and document=budget)
    or (select count(*) from account_internal.budget_changes where account_id=account)<>1
    or exists(select from account_internal.budget_changes where account_id=account and channel='assistant') then
    raise exception 'Draft finalization wrote to an official budget or its audit'; end if;

  -- Move the sole originals turn outside the history window without pruning the chat.
  update account_internal.managed_agent_turns set created_at=now()-interval '1 day'
    where account_id=account and actor_id=actor and id=job;
  insert into account_internal.managed_agent_turns(account_id,actor_id,chat_id,id,message,files,locale,state,created_at)
    select account,actor,chat,gen_random_uuid(),'History fixture','[]','en','completed',now()-interval '1 hour'
    from generate_series(1,30);
  if exists (select from jsonb_array_elements(public.read_managed_agent_chat(account,actor,chat)->'turns') entry
    where entry->'files'<>'[]'::jsonb) then raise exception 'Originals fixture remains in the history window'; end if;
  result := public.begin_managed_agent_turn(account,actor,chat,followup,'missing-budget','Refine that draft','[]','en');
  if result->>'status' is distinct from 'started' or result->'document' is distinct from 'null'::jsonb
    or result->'version' is distinct from 'null'::jsonb or not exists (
      select from account_internal.managed_agent_turns where account_id=account and actor_id=actor and id=followup
        and budget_id is null and budget_version is null) then
    raise exception 'Originals follow-up did not skip official budget lookup and binding'; end if;

  result := public.begin_managed_agent_turn(account,actor,text_chat,text_job,'draft-baseline','Just text','[]','en');
  if result->>'status' is distinct from 'started' or result->'document' is distinct from budget
    or result->'version' is distinct from '1'::jsonb or not exists (
      select from account_internal.managed_agent_turns where account_id=account and actor_id=actor and id=text_job
        and budget_id='draft-baseline' and budget_version=1) then
    raise exception 'Text-only chat lost official budget context'; end if;
  if public.finish_managed_originals_draft(account,actor,text_chat,text_job,'provider_text','Not a draft',draft||jsonb_build_object('id',text_job::text))
    or not public.finish_managed_agent_turn(account,actor,text_chat,text_job,'provider_text','Text answer') then
    raise exception 'Text-only chat accepted draft or could not finalize as text'; end if;
  if public.read_managed_originals_draft(account,actor,text_chat,text_job) is distinct from missing
    or public.read_managed_agent_chat(account,actor,text_chat)#>'{turns,0,reply}' is distinct from '{"message":"Text answer"}'::jsonb then
    raise exception 'Text-only history contains draft metadata or content'; end if;

  if public.begin_managed_agent_turn(account,actor,stopped_chat,stopped_job,null,'Draft from originals',files,'en')->>'status' is distinct from 'started'
    then raise exception 'Could not admit stop fixture'; end if;
  draft := draft||jsonb_build_object('id',stopped_job::text);
  if public.finish_managed_originals_draft(account,actor,stopped_chat,stopped_job,'provider_stopped','Unbound session',draft) is distinct from false then
    raise exception 'Unbound session finalized'; end if;
  if not public.bind_managed_agent_session(account,actor,stopped_chat,stopped_job,'draft_stopped_session','draft_synthetic_env')
    then raise exception 'Could not bind stop fixture'; end if;
  delete from account_internal.managed_session_cleanup where session_id='draft_stopped_session';
  if public.finish_managed_originals_draft(account,actor,stopped_chat,stopped_job,'provider_stopped','Missing cleanup fence',draft) is distinct from false then
    raise exception 'Session without a cleanup fence finalized'; end if;
  insert into account_internal.managed_session_cleanup(session_id,api_missing_at) values('draft_stopped_session',clock_timestamp());
  if public.finish_managed_originals_draft(account,actor,stopped_chat,stopped_job,'provider_stopped','Verified missing',draft) is distinct from false then
    raise exception 'Verified-missing session finalized'; end if;
  update account_internal.managed_session_cleanup set api_missing_at=null where session_id='draft_stopped_session';
  update account_internal.managed_agent_turns set created_at=clock_timestamp()-interval '30 minutes',provider_previous_turn='provider_previous'
    where account_id=account and actor_id=actor and id=stopped_job;
  if public.finish_managed_originals_draft(account,actor,stopped_chat,stopped_job,'provider_stopped','Stale turn',draft) then
    raise exception 'Stale turn finalized'; end if;
  update account_internal.managed_agent_turns set created_at=clock_timestamp() where account_id=account and actor_id=actor and id=stopped_job;
  if public.finish_managed_originals_draft(account,actor,stopped_chat,stopped_job,'provider_previous','Replayed provider turn',draft) then
    raise exception 'Previous provider turn was reused'; end if;
  update account_internal.managed_session_cleanup set due_at=clock_timestamp() where session_id='draft_stopped_session';
  if public.finish_managed_originals_draft(account,actor,stopped_chat,stopped_job,'provider_stopped','Expired session',draft) then
    raise exception 'Non-dispatchable session finalized'; end if;
  update account_internal.managed_session_cleanup set due_at=clock_timestamp()+interval '1 hour' where session_id='draft_stopped_session';
  if not public.managed_turn_may_dispatch(account,actor,stopped_chat,stopped_job) then raise exception 'Stop fixture is not dispatchable'; end if;
  perform account_internal.set_assistant_paused(true);
  if public.finish_managed_originals_draft(account,actor,stopped_chat,stopped_job,'provider_stopped','Paused',draft) then
    raise exception 'Paused turn finalized'; end if;
  perform account_internal.set_assistant_paused(false);
  if public.finish_managed_originals_draft(account,actor,stopped_chat,stopped_job,'provider_stopped','Invalidated',draft)
    or public.read_managed_originals_draft(account,actor,stopped_chat,stopped_job) is distinct from missing then
    raise exception 'Resume reauthorized a stopped turn'; end if;

  update account_internal.managed_agent_chats set updated_at=now()-interval '31 days' where account_id=account and actor_id=actor and id=chat;
  if public.read_managed_agent_chat(account,actor,chat) is distinct from missing
    or public.read_managed_originals_draft(account,actor,chat,revised) is distinct from missing then
    raise exception 'Expired chat or draft is still readable'; end if;
  perform public.prune_assistant_local_history();
  if exists(select from account_internal.managed_agent_turns where account_id=account and actor_id=actor and chat_id=chat) then
    raise exception 'Chat pruning did not cascade to the draft'; end if;
end $$;
rollback;
