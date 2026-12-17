-- Local only; fixtures roll back. Requires 0013.
begin;
insert into auth.users(id,email) values
 ('a0000000-0000-4000-8000-000000000095','managed-revision-a@example.test'),
 ('b0000000-0000-4000-8000-000000000095','managed-revision-b@example.test');
do $$
declare
  actor uuid := 'a0000000-0000-4000-8000-000000000095';
  outsider uuid := 'b0000000-0000-4000-8000-000000000095';
  account uuid := (select account_id from public.account_memberships where user_id=actor);
  foreign_account uuid := (select account_id from public.account_memberships where user_id=outsider);
  chat uuid := gen_random_uuid(); job uuid := gen_random_uuid(); revised uuid := gen_random_uuid();
  concurrent_chat uuid := gen_random_uuid(); concurrent_job uuid := gen_random_uuid();
  lease uuid; fresh_lease uuid; result jsonb; old_entry jsonb; new_entry jsonb; nonce uuid;
  quote jsonb := '{"id":"managed-revision-fixture","name":"Original version"}';
begin
  perform account_internal.cutover_budget_account(account);
  perform account_internal.cutover_budget_account(foreign_account);
  perform public.write_budget_version(account,actor,'web',gen_random_uuid(),'managed-revision-fixture','create',null,quote);
  perform public.begin_managed_agent_turn(account,actor,chat,job,'managed-revision-fixture','Use tiles A','[]','en');
  perform public.begin_managed_agent_turn(account,actor,concurrent_chat,concurrent_job,null,'Independent task','[]','en');
  if not public.bind_managed_agent_session(account,actor,chat,job,'revision_test_session','revision_test_env') then raise exception 'Fixture binding failed'; end if;
  if public.revise_managed_agent_turn(account,actor,chat,job,revised,'Use tiles B','en') is distinct from 'busy' then raise exception 'Revised unacknowledged input'; end if;
  if not public.ack_managed_agent_submission(account,actor,chat,job) then raise exception 'Fixture acknowledgement failed'; end if;
  if public.revise_managed_agent_turn(foreign_account,outsider,chat,job,revised,'Use tiles B','en') is distinct from 'not_found' then raise exception 'Cross-account revision was accepted'; end if;
  if public.revise_managed_agent_turn(account,actor,chat,job,revised,'Use tiles B','en') is distinct from 'started' then raise exception 'Revision not queued'; end if;
  if public.revise_managed_agent_turn(account,actor,chat,job,revised,'Use tiles B','en') is distinct from 'existing' then raise exception 'Duplicate revision was not idempotent'; end if;
  if public.revise_managed_agent_turn(account,actor,chat,job,gen_random_uuid(),'Use tiles C','en') is distinct from 'revision_conflict' then raise exception 'Revised obsolete instruction twice'; end if;
  result := public.read_managed_agent_chat(account,actor,chat);
  select entry into old_entry from jsonb_array_elements(result->'turns') as entry where entry->>'id'=job::text;
  select entry into new_entry from jsonb_array_elements(result->'turns') as entry where entry->>'id'=revised::text;
  nonce := (new_entry->>'revision_token')::uuid;
  if old_entry->>'state' is distinct from 'superseded' or new_entry->>'budget_version' is distinct from '1' or nonce is null then
    raise exception 'Revision did not retain the frozen target and fence the old result'; end if;
  if public.finish_managed_agent_turn(account,actor,chat,job,'provider_turn_a','Stale result','update',quote) then raise exception 'Superseded output was written'; end if;
  if public.finish_managed_agent_turn(account,actor,chat,revised,'provider_turn_a','Too early','update',quote,nonce) then raise exception 'Unsubmitted revision wrote'; end if;
  lease := public.claim_managed_agent_revision_dispatch(account,actor,chat,revised);
  if lease is null or public.claim_managed_agent_revision_dispatch(account,actor,chat,revised) is not null then raise exception 'No exclusive dispatch lease'; end if;
  update account_internal.managed_agent_turns set dispatch_until=clock_timestamp()-interval '1 second' where account_id=account and id=revised;
  fresh_lease := public.claim_managed_agent_revision_dispatch(account,actor,chat,revised);
  if fresh_lease is null or fresh_lease=lease then raise exception 'Expired dispatch lease could not be reclaimed'; end if;
  if public.ack_managed_agent_submission(account,actor,chat,revised,lease) or not public.ack_managed_agent_submission(account,actor,chat,revised,fresh_lease) then
    raise exception 'Acknowledgement not fenced by lease'; end if;
  if public.finish_managed_agent_turn(account,actor,chat,revised,'provider_turn_a','Missing token','update',quote) or
    public.finish_managed_agent_turn(account,actor,chat,revised,'provider_turn_a','Wrong token','update',quote,gen_random_uuid()) then raise exception 'Revision token was bypassed'; end if;
  if not public.finish_managed_agent_turn(account,actor,chat,revised,'provider_turn_a','Correct revision','update',quote||'{"name":"Tiles B"}',nonce) then
    raise exception 'Latest revision did not save'; end if;
  if not exists(select from public.budgets where account_id=account and id='managed-revision-fixture' and version=2 and document->>'name'='Tiles B') then
    raise exception 'Incorrect official budget'; end if;
  if (public.read_managed_agent_chat(account,actor,concurrent_chat)#>>'{turns,0,state}') is distinct from 'pending' then raise exception 'Independent turn was interrupted'; end if;
  if has_function_privilege('authenticated','public.revise_managed_agent_turn(uuid,uuid,uuid,uuid,uuid,text,text)','execute') or
    has_function_privilege('service_role','account_internal.finish_managed_agent_turn(uuid,uuid,uuid,uuid,text,text,text,jsonb)','execute') then
    raise exception 'Browser revision or direct writer bypass exposed'; end if;
end $$;
rollback;
