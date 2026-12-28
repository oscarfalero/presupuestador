-- Local only; fixtures roll back. Requires migrations through 0025.
begin;
insert into auth.users(id,email) values
 ('a0000000-0000-4000-8000-000000000092','managed-recovery-a@example.test'),
 ('b0000000-0000-4000-8000-000000000092','managed-recovery-b@example.test');
do $$
declare
  actor uuid := 'a0000000-0000-4000-8000-000000000092';
  outsider uuid := 'b0000000-0000-4000-8000-000000000092';
  account uuid := (select account_id from public.account_memberships where user_id=actor);
  foreign_account uuid := (select account_id from public.account_memberships where user_id=outsider);
  chat uuid := gen_random_uuid(); job uuid := gen_random_uuid();
  lease uuid; fresh_lease uuid; result jsonb; saved_document jsonb;
  quote jsonb := '{"id":"managed-recovery-fixture","name":"Original version"}';
begin
  perform account_internal.cutover_budget_account(account);
  perform account_internal.cutover_budget_account(foreign_account);
  perform public.write_budget_version(account,actor,'web',gen_random_uuid(),'managed-recovery-fixture','create',null,quote);
  result := public.begin_managed_agent_turn(account,actor,chat,job,'managed-recovery-fixture','Change the quote','[]','en');
  if result->>'status' is distinct from 'started' then raise exception 'Fixture could not start'; end if;
  update account_internal.managed_agent_turns set reconcile_at=now()-interval '1 day' where account_id=account and id=job;
  result := public.claim_managed_agent_recovery(1);
  lease := (result#>>'{0,token}')::uuid;
  if (result#>>'{0,turnId}')::uuid is distinct from job or lease is null then raise exception 'Worker failed to claim due turn'; end if;
  if exists(select from jsonb_array_elements(public.claim_managed_agent_recovery(8)) as row where row->>'turnId'=job::text) then
    raise exception 'Active lease did not prevent duplicate claims'; end if;
  update account_internal.managed_agent_turns set reconcile_at=now()-interval '1 second' where account_id=account and id=job;
  fresh_lease := (public.claim_managed_agent_recovery(1)#>>'{0,token}')::uuid;
  if fresh_lease is null or fresh_lease=lease then raise exception 'Expired lease was not reclaimed'; end if;
  if public.release_managed_agent_recovery(account,actor,job,lease,20) or
    not public.release_managed_agent_recovery(account,actor,job,fresh_lease,20) then raise exception 'Lease fencing failed'; end if;

  if public.read_managed_agent_recovery_budget(foreign_account,outsider,chat,job)->>'status' is distinct from 'conflict' or
    public.read_managed_agent_recovery_budget(account,outsider,chat,job)->>'status' is distinct from 'forbidden' or
    public.read_managed_agent_recovery_budget(account,actor,chat,job)->'document'->>'name' is distinct from 'Original version' then
    raise exception 'Recovery budget reads are not scoped to the admitted turn'; end if;
  perform public.write_budget_version(account,actor,'web',gen_random_uuid(),'managed-recovery-fixture','update',1,quote||'{"name":"Manual edit"}');
  if public.read_managed_agent_recovery_budget(account,actor,chat,job)->>'status' is distinct from 'conflict' then
    raise exception 'Recovery must not use a newer document'; end if;
  if not public.fail_managed_agent_turn(account,actor,chat,job,'turn_failed_fixture','model_failed') then raise exception 'Failure receipt missing'; end if;
  result := public.read_managed_agent_chat(account,actor,chat);
  if result#>>'{turns,0,failure_code}' is distinct from 'model_failed' or result#>>'{turns,0,state}' is distinct from 'failed' then
    raise exception 'Failure state not persisted'; end if;
  if public.finish_managed_agent_turn(account,actor,chat,job,'turn_failed_fixture','Late result','update',quote) or
    (select version from public.budgets where account_id=account and id='managed-recovery-fixture') is distinct from 2::bigint then
    raise exception 'A legitimate late result must not write after a failure'; end if;
  select document into strict saved_document from public.budgets where account_id=account and id='managed-recovery-fixture';
  job := gen_random_uuid();
  result := public.begin_managed_agent_turn(account,actor,chat,job,'managed-recovery-fixture','Continue the quote','[]','en');
  if result->>'status' is distinct from 'started' then raise exception 'Follow-up could not start'; end if;
  if not public.fail_managed_agent_turn(account,actor,chat,job,'turn_budget_fixture','session_budget_exceeded') then
    raise exception 'Session budget receipt missing'; end if;
  if not exists(select from jsonb_array_elements(public.read_managed_agent_chat(account,actor,chat)->'turns') row
    where row->>'id'=job::text and row->>'failure_code'='session_budget_exceeded' and row->>'state'='failed') then
    raise exception 'Session budget failure not persisted'; end if;
  if public.finish_managed_agent_turn(account,actor,chat,job,'turn_budget_fixture','Late result','update',quote,null) or
    not exists(select from public.budgets where account_id=account and id='managed-recovery-fixture'
      and version=2 and document=saved_document) then
    raise exception 'A stopped follow-up must not change the last saved version'; end if;
  if has_function_privilege('authenticated','public.fail_managed_agent_turn(uuid,uuid,uuid,uuid,text,text)','execute') or
    has_function_privilege('authenticated','public.claim_managed_agent_recovery(integer)','execute') or
    has_function_privilege('anon','public.read_managed_agent_recovery_budget(uuid,uuid,uuid,uuid)','execute') then
    raise exception 'Queue or budget reader exposed to browser roles'; end if;
end $$;
rollback;
