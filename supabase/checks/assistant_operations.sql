-- Synthetic, rollback-only checks for migrations 0019–0020.
begin;
insert into auth.users(id,email) values ('a0000000-0000-4000-8000-000000000098','assistant-ops@example.test');
do $$
declare
  actor uuid := 'a0000000-0000-4000-8000-000000000098';
  account uuid := (select account_id from public.account_memberships where user_id=actor);
  chat uuid := gen_random_uuid(); job uuid := gen_random_uuid(); legacy uuid := gen_random_uuid();
  doc jsonb := '{"id":"ops-fixture","name":"Manual edit during pause"}';
  registry jsonb; lease uuid; legacy_lease uuid;
begin
  perform account_internal.cutover_budget_account(account);
  perform public.write_budget_version(account,actor,'web',gen_random_uuid(),'ops-fixture','create',null,doc);
  legacy_lease := (public.begin_assistant_turn(account,actor,legacy,'ops-fixture','Legacy edit','en')->>'lease')::uuid;
  if not public.legacy_turn_may_dispatch(account,actor,legacy,legacy_lease) then raise exception 'Could not authorize the legacy fixture'; end if;
  perform public.begin_managed_agent_turn(account,actor,chat,job,'ops-fixture','Managed edit','[]','en');
  if not public.bind_managed_agent_session(account,actor,chat,job,'ops_synthetic_session','ops_synthetic_environment')
    or not public.managed_turn_may_dispatch(account,actor,chat,job) then raise exception 'Could not track an admitted session'; end if;
  perform account_internal.set_assistant_paused(true);
  if public.assistant_admission_open() or public.managed_turn_may_dispatch(account,actor,chat,job) then raise exception 'Pause did not fence managed work'; end if;
  begin
    perform public.begin_managed_agent_turn(account,actor,gen_random_uuid(),gen_random_uuid(),null,'Paused job','[]','en');
    raise exception 'Managed job admitted during a pause';
  exception when sqlstate '55000' then null; end;
  begin
    perform public.begin_assistant_turn(account,actor,gen_random_uuid(),null,'Paused legacy job','en');
    raise exception 'Legacy job admitted during a pause';
  exception when sqlstate '55000' then null; end;
  if public.write_budget_version(account,actor,'assistant',job,'ops-fixture','update',1,doc)->>'status' is distinct from 'forbidden'
    or public.write_budget_version(account,actor,'web',gen_random_uuid(),'ops-fixture','update',1,doc)->>'status' is distinct from 'applied' then
    raise exception 'Pause failed to distinguish assistant and manual writes'; end if;
  perform account_internal.set_assistant_paused(false);
  if not public.assistant_admission_open() or public.managed_turn_may_dispatch(account,actor,chat,job)
    or public.legacy_turn_may_dispatch(account,actor,legacy,legacy_lease)
    or public.write_budget_version(account,actor,'assistant',job,'ops-fixture','update',2,doc)->>'status' is distinct from 'forbidden'
    or public.write_budget_version(account,actor,'assistant',legacy,'ops-fixture','update',2,doc)->>'status' is distinct from 'forbidden' then
    raise exception 'Resuming reauthorized work from before the stop'; end if;

  update account_internal.managed_agent_chats set updated_at=now()-interval '31 days' where id=chat;
  perform public.prune_assistant_local_history();
  if exists(select from account_internal.managed_agent_chats where id=chat) then raise exception 'Expired chat was not pruned'; end if;
  -- Prior demo sessions can be due as well; reserve these unrelated fixtures temporarily inside this rollback.
  update account_internal.managed_session_cleanup set retry_at=now()+interval '1 minute' where session_id<>'ops_synthetic_session';
  registry := public.claim_managed_session_cleanup();
  lease := (registry#>>'{0,token}')::uuid;
  if registry#>>'{0,sessionId}' is distinct from 'ops_synthetic_session' or lease is null then raise exception 'Lifecycle lost session ID on chat removal'; end if;
  if public.settle_managed_session_cleanup('ops_synthetic_session',gen_random_uuid(),true)
    or not public.settle_managed_session_cleanup('ops_synthetic_session',lease,false) then raise exception 'Cleanup lease fence failed'; end if;
  if (select api_missing_at from account_internal.managed_session_cleanup where session_id='ops_synthetic_session') is not null then
    raise exception 'Retry was reported as verified deletion'; end if;
  update account_internal.managed_session_cleanup set retry_at=now() where session_id='ops_synthetic_session';
  registry := public.claim_managed_session_cleanup();
  if (registry#>>'{0,attempts}')::int is distinct from 2 or not public.settle_managed_session_cleanup('ops_synthetic_session',(registry#>>'{0,token}')::uuid,true)
    then raise exception 'Cleanup did not retry and verify'; end if;
  if has_function_privilege('service_role','account_internal.set_assistant_paused(boolean)','execute')
    or has_function_privilege('authenticated','public.claim_managed_session_cleanup()','execute') then raise exception 'Worker/admin boundary exposed'; end if;
  if (select version from public.budgets where account_id=account and id='ops-fixture') is distinct from 2::bigint then raise exception 'Budget parity failed'; end if;
end $$;
rollback;
