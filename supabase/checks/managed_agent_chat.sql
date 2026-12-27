-- Local only; synthetic accounts and budgets are rolled back.
begin;
insert into auth.users (id,email) values
 ('a0000000-0000-4000-8000-000000000087','managed-chat-a@example.test'),
 ('b0000000-0000-4000-8000-000000000087','managed-chat-b@example.test');
do $$
declare
  actor uuid := 'a0000000-0000-4000-8000-000000000087';
  outsider uuid := 'b0000000-0000-4000-8000-000000000087';
  account uuid := (select account_id from public.account_memberships where user_id=actor);
  foreign_account uuid := (select account_id from public.account_memberships where user_id=outsider);
  chat_a uuid := gen_random_uuid(); chat_b uuid := gen_random_uuid();
  request_a uuid := gen_random_uuid(); request_b uuid := gen_random_uuid(); request_foreign uuid := gen_random_uuid();
  document jsonb := '{"id":"managed-fixture","name":"Synthetic quote"}';
  result jsonb;
begin
  perform account_internal.cutover_budget_account(account);
  perform account_internal.cutover_budget_account(foreign_account);
  perform public.write_budget_version(account,actor,'web',gen_random_uuid(),'managed-fixture','create',null,document);
  result := public.begin_managed_agent_turn(account,actor,chat_a,request_a,'managed-fixture','Change item A','[]','en');
  if result->>'status' is distinct from 'started' or result->>'version' is distinct from '1' then raise exception 'Missing budget version fence'; end if;
  -- A legacy chat's only original is on a superseded turn outside the detail window.
  insert into account_internal.managed_agent_chats(account_id,actor_id,id,title)
    values(account,actor,chat_b,'Legacy attachment chat');
  insert into account_internal.managed_agent_turns(account_id,actor_id,chat_id,id,message,files,locale,state,created_at)
    select account,actor,chat_b,gen_random_uuid(),'Historical turn',
      case when n=31 then '[{"name":"catalog.xlsx"}]'::jsonb else '[]'::jsonb end,'en',
      case when n=31 then 'superseded' else 'completed' end,now()-n*interval '1 minute'
    from generate_series(1,31) n;
  if public.begin_managed_agent_turn(account,actor,chat_b,request_b,'managed-fixture','Open Synthetic quote','[]','en')->>'status'
    is distinct from 'started' then raise exception 'Independent chats cannot run concurrently'; end if;
  result := public.read_managed_agent_chat(account,actor,chat_b);
  if result->>'status' is distinct from 'ok' or result->'hasOriginals' is distinct from 'true'::jsonb
    or jsonb_array_length(result->'turns') is distinct from 30
    or exists(select from jsonb_array_elements(result->'turns') t where t->'files' is distinct from '[]'::jsonb) then
    raise exception 'Detail must flag originals outside the history window'; end if;
  result := public.read_managed_agent_chat(account,actor);
  if result ? 'hasOriginals' or exists(select from jsonb_array_elements(result->'chats') c where c ? 'hasOriginals') then
    raise exception 'List must not expose the originals flag'; end if;
  if public.begin_managed_agent_turn(account,actor,chat_a,gen_random_uuid(),null,'Another turn','[]','en')->>'status'
    is distinct from 'busy' then raise exception 'Two turns admitted to the same conversation'; end if;
  if public.read_managed_agent_chat(account,outsider,chat_b) is distinct from '{"status":"forbidden"}'::jsonb
    or public.read_managed_agent_chat(foreign_account,outsider,chat_b) is distinct from '{"status":"not_found"}'::jsonb
    or has_function_privilege('authenticated','public.read_managed_agent_chat(uuid,uuid,uuid)','execute')
    or has_function_privilege('service_role','account_internal.managed_chat_has_originals(uuid,uuid,uuid)','execute') then
    raise exception 'Cross-account/role boundary failed'; end if;
  if not public.bind_managed_agent_session(account,actor,chat_a,request_a,'session_a','environment_a')
    or public.bind_managed_agent_session(account,actor,chat_a,request_a,'another_session','environment_a') then raise exception 'Session binding must be immutable'; end if;
  if public.finish_managed_agent_turn(account,actor,chat_b,request_b,'model_turn_b','Update quote','update',document || '{"name":"Unexpected edit"}')
    or public.finish_managed_agent_turn(account,actor,chat_b,request_b,'model_turn_b','New quote','create',jsonb_build_object('id',request_b::text,'name','New quote'))
    or public.finish_managed_budget_navigation(account,actor,chat_b,request_b,'model_turn_b',null,'Synthetic quote') then
    raise exception 'Attachment history must reject actions and navigation'; end if;
  if not exists(select from public.budgets b where b.account_id=account and b.id='managed-fixture' and b.version=1 and b.document->>'name'='Synthetic quote')
    or exists(select from public.budgets where account_id=account and id=request_b::text) then
    raise exception 'Attachment finalization changed a budget'; end if;
  if public.finish_managed_agent_turn(account,actor,chat_b,request_b,'model_turn_b','Read-only reply') is distinct from true then
    raise exception 'Attachment chat must still allow read-only finalization'; end if;
  result := public.read_managed_agent_chat(account,actor,chat_b);
  if result#>>'{turns,29,state}' is distinct from 'completed'
    or result#>'{turns,29,reply}' is distinct from '{"message":"Read-only reply"}'::jsonb then
    raise exception 'Unexpected read-only receipt'; end if;
  if public.write_budget_version(account,actor,'web',gen_random_uuid(),'managed-fixture','update',1,document || '{"name":"Manual edit wins"}')->>'status'
    is distinct from 'applied' then raise exception 'Native budget write was affected'; end if;
  if not public.finish_managed_agent_turn(account,actor,chat_a,request_a,'model_turn_a','My result','update',document) then
    raise exception 'Conflict receipt failed'; end if;
  if (public.read_managed_agent_chat(account,actor,chat_a)#>>'{turns,0,reply,writeStatus}') is distinct from 'conflict' then
    raise exception 'Agent must not overwrite manual work'; end if;
  -- A clean chat with the same ID in another account is neither flagged nor blocked.
  if public.begin_managed_agent_turn(foreign_account,outsider,chat_b,request_foreign,null,'Create another quote','[]','en')->>'status'
    is distinct from 'started' then raise exception 'Could not start clean chat'; end if;
  if public.read_managed_agent_chat(foreign_account,outsider,chat_b)->'hasOriginals' is distinct from 'false'::jsonb then
    raise exception 'Clean chat must not inherit another account''s flag'; end if;
  if not public.finish_managed_agent_turn(foreign_account,outsider,chat_b,request_foreign,'model_turn_foreign','New quote','create',
    jsonb_build_object('id',request_foreign::text,'name','New quote')) then raise exception 'Could not save managed quote'; end if;
  if public.finish_managed_agent_turn(foreign_account,outsider,chat_b,request_foreign,'model_turn_foreign','Duplicate','create',
    jsonb_build_object('id',request_foreign::text)) then raise exception 'Finalization is not idempotent'; end if;
  if (public.read_managed_agent_chat(foreign_account,outsider,chat_b)#>>'{turns,0,reply,version}') is distinct from '1' then
    raise exception 'Budget receipt not persisted'; end if;
end $$;
rollback;
