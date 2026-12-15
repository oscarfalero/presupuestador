-- Run on a disposable LOCAL database after 0010. Fixtures roll back.
begin;
insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000075', 'history-a@example.test'),
  ('b0000000-0000-4000-8000-000000000075', 'history-b@example.test');

do $$
declare
  actor uuid := 'a0000000-0000-4000-8000-000000000075';
  outsider uuid := 'b0000000-0000-4000-8000-000000000075';
  account uuid := (select account_id from public.account_memberships where user_id = actor);
  other_account uuid := (select account_id from public.account_memberships where user_id = outsider);
  budget constant text := 'history-pilot-budget';
  request_one uuid := gen_random_uuid();
  request_two uuid := gen_random_uuid();
  request_extra uuid;
  attachment uuid := gen_random_uuid();
  lease uuid;
  response jsonb;
  answer constant jsonb := '{"status":"ok","message":"Respuesta privada"}';
  edit_doc constant jsonb := '{"id":"history-pilot-budget","name":"Versión editada"}';
  i integer;
begin
  perform account_internal.cutover_budget_account(account);
  perform account_internal.cutover_budget_account(other_account);
  perform public.write_budget_version(account,actor,'web',gen_random_uuid(),budget,'create',null,'{"id":"history-pilot-budget","name":"Versión inicial"}');

  response := public.begin_assistant_turn(account,actor,request_one,null,'Texto privado','es');
  lease := (response ->> 'lease')::uuid;
  if response ->> 'status' is distinct from 'started' or lease is null then raise exception 'Turn must start'; end if;
  if exists (select from account_internal.assistant_turns where account_id = account and user_message is not null)
    or public.begin_assistant_turn(account,actor,request_one,null,'Texto privado','es') ->> 'status' is distinct from 'in_progress'
    or public.begin_assistant_turn(account,actor,request_one,null,'Otro texto','es') ->> 'status' is distinct from 'conflict' then
    raise exception 'Pending requests must not store prompts or charge for duplicated requests'; end if;
  if public.finish_assistant_turn(account,actor,request_one,gen_random_uuid(),null,'Texto privado','es',answer)
    or public.finish_assistant_turn(account,actor,request_one,lease,null,'Otro texto','es',answer) then
    raise exception 'Wrong lease or request body must not change the receipt'; end if;
  if not public.finish_assistant_turn(account,actor,request_one,lease,null,'Texto privado','es',answer) then
    raise exception 'Valid turn must save its reply'; end if;
  response := public.begin_assistant_turn(account,actor,request_one,null,'Texto privado','es');
  if response is distinct from jsonb_build_object('status','replay','reply',answer) then raise exception 'A completed request must replay'; end if;
  if (public.read_assistant_turns(account,actor,null) #>> '{turns,0,message}') is distinct from 'Texto privado'
    or public.read_assistant_turns(account,actor,budget) -> 'turns' is distinct from '[]'::jsonb
    or public.read_assistant_turns(other_account,outsider,null) -> 'turns' is distinct from '[]'::jsonb
    or public.read_assistant_turns(account,outsider,null) ->> 'status' is distinct from 'forbidden'
    or public.read_assistant_turns(other_account,outsider,budget) ->> 'status' is distinct from 'not_found' then
    raise exception 'History must be scoped by actor, account and budget'; end if;

  response := public.begin_assistant_turn(account,actor,request_two,budget,'Edita el título','es');
  lease := (response ->> 'lease')::uuid;
  if public.write_assistant_turn_budget(account,actor,request_two,gen_random_uuid(),budget,'update',1,edit_doc) ->> 'status' is distinct from 'forbidden'
    or public.write_assistant_turn_budget(account,actor,request_two,lease,'other','update',1,edit_doc) ->> 'status' is distinct from 'invalid' then
    raise exception 'A stale lease or different thread must not write'; end if;
  if public.write_assistant_turn_budget(account,actor,request_two,lease,budget,'update',1,edit_doc) ->> 'version' is distinct from '2' then
    raise exception 'Active turn must use the shared budget writer'; end if;
  if not public.finish_assistant_turn(account,actor,request_two,lease,budget,'Edita el título','es',answer)
    or public.write_assistant_turn_budget(account,actor,request_two,lease,budget,'update',2,edit_doc) ->> 'status' is distinct from 'forbidden' then
    raise exception 'A completed turn must not write again'; end if;

  for i in 1..4 loop
    request_extra := gen_random_uuid();
    response := public.begin_assistant_turn(account,actor,request_extra,null,'Texto no guardado','es');
    if response ->> 'status' is distinct from 'started' then raise exception 'Expected remaining quota'; end if;
    if not public.finish_assistant_turn(account,actor,request_extra,(response ->> 'lease')::uuid,null,'Texto no guardado','es',null) then
      raise exception 'Failed turn must release its lease'; end if;
  end loop;
  if public.begin_assistant_turn(account,actor,gen_random_uuid(),budget,'Límite compartido','es') ->> 'status' is distinct from 'limited'
    or exists (select from account_internal.assistant_turns where account_id = account and user_message = 'Texto no guardado')
    or (select sum(succeeded) from account_internal.assistant_usage_minutes where account_id = account) <> 2
    or (select sum(failed) from account_internal.assistant_usage_minutes where account_id = account) <> 4 then
    raise exception 'Quota and metrics must be shared without retaining failed prompts'; end if;

  request_extra := gen_random_uuid();
  response := public.begin_assistant_turn(other_account,outsider,request_extra,null,'Lee el archivo','es',attachment);
  lease := (response ->> 'lease')::uuid;
  if lease is null
    or public.begin_assistant_turn(other_account,outsider,request_extra,null,'Lee el archivo','es') ->> 'status' is distinct from 'conflict'
    or public.write_assistant_turn_budget(other_account,outsider,request_extra,lease,request_extra::text,'create',null,'{}') ->> 'status' is distinct from 'forbidden'
    or not public.finish_assistant_turn(other_account,outsider,request_extra,lease,null,'Lee el archivo','es',answer,attachment) then
    raise exception 'Document turn must bind the attachment to the receipt and never authorize a write'; end if;
  if jsonb_array_length(public.read_assistant_turns(other_account,outsider,null) -> 'turns') <> 1
    or public.read_assistant_turns(other_account,outsider,null,4,false) -> 'turns' is distinct from '[]'::jsonb then
    raise exception 'Document replies must be visible in chat but absent from editing context'; end if;

  update account_internal.assistant_turns set expires_at = now() - interval '1 second' where account_id = account;
  if public.purge_expired_assistant_turns() ->> 'turns' <> '6'
    or has_function_privilege('authenticated','public.begin_assistant_turn(uuid,uuid,uuid,text,text,text,uuid)','execute')
    or has_table_privilege('authenticated','account_internal.assistant_turns','select,update') then
    raise exception 'Expired turns must purge and browser roles must not bypass the boundary'; end if;
end $$;
rollback;
