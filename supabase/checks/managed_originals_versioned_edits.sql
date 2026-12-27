begin;
insert into auth.users(id,email) values
 ('a0000000-0000-4000-8000-000000000023','managed-original-edit@example.test'),
 ('b0000000-0000-4000-8000-000000000023','managed-original-other@example.test');
do $$
declare
  actor uuid := 'a0000000-0000-4000-8000-000000000023';
  outsider uuid := 'b0000000-0000-4000-8000-000000000023';
  account uuid := (select account_id from public.account_memberships where user_id=actor);
  foreign_account uuid := (select account_id from public.account_memberships where user_id=outsider);
  chat uuid := gen_random_uuid(); job uuid := gen_random_uuid(); next_job uuid := gen_random_uuid();
  revision uuid := gen_random_uuid(); token uuid;
  target text := job::text;
  session_id text := 'original_' || replace(chat::text,'-','');
  document jsonb := jsonb_build_object('id',target,'name','Original quote');
  result jsonb;
  rpc text := 'public.finish_managed_original_edit(uuid,uuid,uuid,uuid,text,text,uuid,text,text,text,bigint,jsonb)';
begin
  if has_function_privilege('anon',rpc,'execute') or has_function_privilege('authenticated',rpc,'execute')
    or not has_function_privilege('service_role',rpc,'execute')
    or has_function_privilege('service_role','account_internal.write_budget_version_with_cutover(uuid,uuid,text,uuid,text,text,bigint,jsonb)','execute') then
    raise exception 'Unexpected write privileges';
  end if;
  perform account_internal.cutover_budget_account(account);
  perform public.begin_managed_agent_turn(account,actor,chat,job,null,'Create a quote','[{"name":"plan.pdf","kind":"pdf"}]','en');
  result := public.finish_managed_original_edit(account,actor,chat,job,session_id,'provider1',null,'Done','create',target,null,document);
  if result->>'status' is distinct from 'forbidden' then raise exception 'Unbound session accepted: %',result; end if;
  perform public.bind_managed_agent_session(account,actor,chat,job,session_id,'environment');
  result := public.finish_managed_original_edit(account,actor,chat,job,session_id,'provider1',null,'Done','create',target,null,document);
  if result->>'status' is distinct from 'forbidden' then raise exception 'Unsubmitted turn accepted: %',result; end if;
  perform public.ack_managed_agent_submission(account,actor,chat,job);
  if public.finish_managed_agent_turn(account,actor,chat,job,'provider1','Done','create',document)
    or public.finish_managed_budget_navigation(account,actor,chat,job,'provider1',null,'quote')
    or (public.write_budget_version(account,actor,'assistant',job,target,'create',null,document)->>'status') is distinct from 'forbidden' then
    raise exception 'An old route accepted an original turn';
  end if;
  if (public.finish_managed_original_edit(account,outsider,chat,job,session_id,'provider1',null,'Done','create',target,null,document)->>'status') is distinct from 'forbidden'
    or (public.finish_managed_original_edit(foreign_account,actor,chat,job,session_id,'provider1',null,'Done','create',target,null,document)->>'status') is distinct from 'forbidden'
    or (public.finish_managed_original_edit(account,actor,gen_random_uuid(),job,session_id,'provider1',null,'Done','create',target,null,document)->>'status') is distinct from 'forbidden'
    or (public.finish_managed_original_edit(account,actor,chat,job,'wrong_session','provider1',null,'Done','create',target,null,document)->>'status') is distinct from 'forbidden'
    or (public.finish_managed_original_edit(account,actor,chat,job,session_id,'provider1',null,'Done','create','wrong-target',null,document)->>'status') is distinct from 'invalid'
    or (public.finish_managed_original_edit(account,actor,chat,job,session_id,'provider1',null,'Done','restore_item',target,null,document)->>'status') is distinct from 'invalid' then
    raise exception 'An unscoped or unsupported edit was accepted';
  end if;
  result := public.finish_managed_original_edit(account,actor,chat,job,session_id,'provider1',null,'Done','create',target,null,document);
  if result is distinct from jsonb_build_object('status','applied','budgetId',target,'version',1) then raise exception 'Create failed: %',result; end if;

  perform public.begin_managed_agent_turn(account,actor,chat,next_job,target,'Update this budget','[]','en');
  perform public.ack_managed_agent_submission(account,actor,chat,next_job);
  perform public.revise_managed_agent_turn(account,actor,chat,next_job,revision,'Update it instead','en');
  select t.revision_token into token from account_internal.managed_agent_turns t where t.id=revision;
  if token is null then raise exception 'Missing revision token'; end if;
  perform public.ack_managed_agent_submission(account,actor,chat,revision,
    public.claim_managed_agent_revision_dispatch(account,actor,chat,revision));
  if (public.finish_managed_original_edit(account,actor,chat,next_job,session_id,'provider2',null,'Done','update',target,1,document)->>'status') is distinct from 'forbidden'
    or (public.finish_managed_original_edit(account,actor,chat,revision,session_id,'provider2',null,'Done','update',target,1,document)->>'status') is distinct from 'forbidden'
    or (public.finish_managed_original_edit(account,actor,chat,revision,session_id,'provider1',token,'Done','update',target,1,document)->>'status') is distinct from 'forbidden'
    or (public.finish_managed_original_edit(account,actor,chat,revision,session_id,'provider2',token,'Done','update',target,2,document)->>'status') is distinct from 'invalid'
    or (public.finish_managed_original_edit(account,actor,chat,revision,session_id,'provider2',token,'Done','update','another-target',1,document)->>'status') is distinct from 'invalid' then
    raise exception 'The turn, revision, or admitted budget fence was bypassed';
  end if;
  result := public.finish_managed_original_edit(account,actor,chat,revision,session_id,'provider2',token,'Done','update',target,1,
    document || '{"name":"Updated quote"}');
  if result is distinct from jsonb_build_object('status','applied','budgetId',target,'version',2) then raise exception 'Update failed: %',result; end if;

  next_job := gen_random_uuid();
  perform public.begin_managed_agent_turn(account,actor,chat,next_job,target,'Update again','[]','en');
  perform public.ack_managed_agent_submission(account,actor,chat,next_job);
  perform public.write_budget_version(account,actor,'web',gen_random_uuid(),target,'update',2,document);
  result := public.finish_managed_original_edit(account,actor,chat,next_job,session_id,'provider3',null,'Done','update',target,2,document);
  if result->>'status' is distinct from 'conflict' then raise exception 'Concurrent version was overwritten: %',result; end if;

  next_job := gen_random_uuid();
  perform public.begin_managed_agent_turn(account,actor,chat,next_job,target,'Update once more','[]','en');
  perform public.ack_managed_agent_submission(account,actor,chat,next_job);
  perform public.request_managed_turn_cleanup(account,actor,chat,next_job);
  if (public.finish_managed_original_edit(account,actor,chat,next_job,session_id,'provider4',null,'Done','update',target,3,document)->>'status') is distinct from 'forbidden' then
    raise exception 'Retired session could still write'; end if;
  -- Rearm only this fixture to exercise the independent operational-stop fence.
  update account_internal.managed_session_cleanup s set due_at=clock_timestamp()+interval '1 hour'
    where s.session_id='original_' || replace(chat::text,'-','');
  perform account_internal.set_assistant_paused(true);
  if (public.finish_managed_original_edit(account,actor,chat,next_job,session_id,'provider4',null,'Done','update',target,3,document)->>'status') is distinct from 'forbidden' then
    raise exception 'Pause did not fence the write'; end if;
  perform account_internal.set_assistant_paused(false);
  if (public.finish_managed_original_edit(account,actor,chat,next_job,session_id,'provider4',null,'Done','update',target,3,document)->>'status') is distinct from 'forbidden' then
    raise exception 'Resume revived an invalidated turn'; end if;
  if (select b.version from public.budgets b where b.account_id=account and b.id=target) is distinct from 3::bigint
    or (select count(*) from account_internal.budget_changes c where c.account_id=account and c.channel='assistant') <> 2
    or exists (select from account_internal.budget_proposals p where p.account_id=account) then
    raise exception 'Unexpected writes or staged drafts';
  end if;

  next_job := gen_random_uuid();
  result := public.begin_named_managed_agent_turn(account,actor,gen_random_uuid(),next_job,
    'Original quote','Update quote "Original quote"','[]','en');
  if result->>'status' is distinct from 'started'
    or (select t.budget_version from account_internal.managed_agent_turns t where t.id=next_job) is distinct from 3::bigint
    or (select t.budget_id from account_internal.managed_agent_turns t where t.id=next_job) is distinct from target then
    raise exception 'Named admission did not bind the exact live budget/version: %',result;
  end if;
  perform public.write_budget_version(account,actor,'web',gen_random_uuid(),'duplicate-original','create',null,
    '{"id":"duplicate-original","name":"Original quote"}');
  result := public.begin_named_managed_agent_turn(account,actor,gen_random_uuid(),gen_random_uuid(),
    'Original quote','Update quote "Original quote"','[]','en');
  if result->>'status' is distinct from 'budget_target_required' then raise exception 'Duplicate selected: %',result; end if;
  result := public.begin_named_managed_agent_turn(account,outsider,gen_random_uuid(),gen_random_uuid(),
    'Original quote','Update quote "Original quote"','[]','en');
  if result->>'status' is distinct from 'forbidden' then raise exception 'Foreign owner resolved a budget: %',result; end if;
end $$;
rollback;
