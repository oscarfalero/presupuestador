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
  request_a uuid := gen_random_uuid(); request_b uuid := gen_random_uuid();
  document jsonb := '{"id":"managed-fixture","name":"Synthetic quote"}';
  result jsonb;
begin
  perform account_internal.cutover_budget_account(account);
  perform account_internal.cutover_budget_account(foreign_account);
  perform public.write_budget_version(account,actor,'web',gen_random_uuid(),'managed-fixture','create',null,document);
  result := public.begin_managed_agent_turn(account,actor,chat_a,request_a,'managed-fixture','Change item A','[]','en');
  if result->>'status' is distinct from 'started' or result->>'version' is distinct from '1' then raise exception 'Missing budget version fence'; end if;
  if public.begin_managed_agent_turn(account,actor,chat_b,request_b,null,'Create another quote','[{"name":"catalog.xlsx"}]','en')->>'status'
    is distinct from 'started' then raise exception 'Independent chats cannot run concurrently'; end if;
  if public.begin_managed_agent_turn(account,actor,chat_a,gen_random_uuid(),null,'Another turn','[]','en')->>'status'
    is distinct from 'busy' then raise exception 'Two turns admitted to the same conversation'; end if;
  if public.read_managed_agent_chat(account,outsider,chat_a)->>'status' is distinct from 'forbidden'
    or public.read_managed_agent_chat(foreign_account,outsider,chat_a)->>'status' is distinct from 'not_found'
    or has_function_privilege('authenticated','public.read_managed_agent_chat(uuid,uuid,uuid)','execute') then
    raise exception 'Cross-account/role boundary failed'; end if;
  if not public.bind_managed_agent_session(account,actor,chat_a,request_a,'session_a','environment_a')
    or public.bind_managed_agent_session(account,actor,chat_a,request_a,'another_session','environment_a') then raise exception 'Session binding must be immutable'; end if;
  perform public.write_budget_version(account,actor,'web',gen_random_uuid(),'managed-fixture','update',1,document || '{"name":"Manual edit wins"}');
  if not public.finish_managed_agent_turn(account,actor,chat_a,request_a,'model_turn_a','My result','update',document) then
    raise exception 'Conflict receipt failed'; end if;
  if (public.read_managed_agent_chat(account,actor,chat_a)#>>'{turns,0,reply,writeStatus}') is distinct from 'conflict' then
    raise exception 'Agent must not overwrite manual work'; end if;
  if not public.finish_managed_agent_turn(account,actor,chat_b,request_b,'model_turn_b','New quote','create',jsonb_build_object('id',request_b::text,'name','New quote')) then
    raise exception 'Could not save managed quote'; end if;
  if public.finish_managed_agent_turn(account,actor,chat_b,request_b,'model_turn_b','Duplicate','create',jsonb_build_object('id',request_b::text)) then
    raise exception 'Finalization is not idempotent'; end if;
  if (public.read_managed_agent_chat(account,actor,chat_b)#>>'{turns,0,reply,version}') is distinct from '1' then
    raise exception 'Budget receipt not persisted'; end if;
end $$;
rollback;
