begin;
insert into auth.users(id,email) values
 ('a0000000-0000-4000-8000-000000000080','managed-nav-a@example.test'),
 ('b0000000-0000-4000-8000-000000000080','managed-nav-b@example.test');
do $$
declare
  actor uuid := 'a0000000-0000-4000-8000-000000000080';
  outsider uuid := 'b0000000-0000-4000-8000-000000000080';
  account uuid := (select account_id from public.account_memberships where user_id=actor);
  foreign_account uuid := (select account_id from public.account_memberships where user_id=outsider);
  chat uuid := gen_random_uuid(); job uuid := gen_random_uuid();
  provider text;
  phrase text;
  expected text;
  actual jsonb;
begin
  perform account_internal.cutover_budget_account(account);
  perform account_internal.cutover_budget_account(foreign_account);
  insert into public.budgets(account_id,id,document) values
    (account,'local-carlos','{"name":"Cocina Carlos","clientName":"Carlos"}'),
    (account,'bath-carlos','{"name":"Baño Carlos"}'),
    (account,'extension-carlos','{"name":"Cocina Carlos ampliación"}'),
    (foreign_account,'foreign-carlos','{"name":"Cocina Carlos"}'),
    (foreign_account,'foreign','{"name":"Secreto ajeno"}'),
    (account,'..','{"name":"Ruta inválida"}');
  insert into public.budgets(account_id,id,document,deleted_at) values
    (account,'deleted-name','{"name":"Presupuesto borrado"}',now()),
    (account,'deleted-duplicate','{"name":"Cocina Carlos"}',now());
  for provider,phrase,expected in values ('provider1','Cocina Carlos','local-carlos'), ('provider2','Carlos',null),
    ('provider3','Secreto ajeno',null), ('provider4','Ruta inválida',null), ('provider5','No se pidió',null),
    ('provider6','Presupuesto borrado',null) loop
    perform public.begin_managed_agent_turn(account,actor,chat,job,null,
      case when provider='provider5' then 'No hay destino' else 'Abre '||phrase end,'[]','es');
    perform public.ack_managed_agent_submission(account,actor,chat,job);
    if public.finish_managed_budget_navigation(account,outsider,chat,job,provider,null,phrase)
      or public.finish_managed_budget_navigation(account,actor,chat,job,provider,gen_random_uuid(),phrase) then
      raise exception 'Wrong actor or revision could resolve a destination'; end if;
    if not public.finish_managed_budget_navigation(account,actor,chat,job,provider,null,phrase) then raise exception 'Navigation not finalized'; end if;
    select t.reply into actual from account_internal.managed_agent_turns t where t.id=job;
    if actual->>'openBudgetId' is distinct from expected or actual ? 'writeStatus' then raise exception 'Wrong navigation receipt: %',actual; end if;
    if provider='provider2' and actual->>'message' not like 'Hay varios%' then raise exception 'Ambiguity was not reported'; end if;
    if provider='provider6' and actual->>'message' not like 'No encontré%' then raise exception 'Deleted name was still visible'; end if;
    if public.finish_managed_budget_navigation(account,actor,chat,job,provider,null,phrase) then raise exception 'Old result was replayed'; end if;
    job := gen_random_uuid();
  end loop;
  if exists(select from public.budgets where account_id=account and version<>1)
    or has_function_privilege('authenticated','public.finish_managed_budget_navigation(uuid,uuid,uuid,uuid,text,uuid,text)','execute') then
    raise exception 'The resolver wrote a budget or is exposed to browsers'; end if;
end $$;
rollback;
