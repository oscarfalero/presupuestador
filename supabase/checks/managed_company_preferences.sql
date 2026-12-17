begin;
insert into auth.users(id,email) values
 ('a0000000-0000-4000-8000-000000000091','managed-company-a@example.test'),
 ('b0000000-0000-4000-8000-000000000091','managed-company-b@example.test');
do $$
declare
  actor uuid := 'a0000000-0000-4000-8000-000000000091';
  outsider uuid := 'b0000000-0000-4000-8000-000000000091';
  account uuid := (select account_id from public.account_memberships where user_id=actor);
  foreign_account uuid := (select account_id from public.account_memberships where user_id=outsider);
  crew text := E'Oficial + Ayudante = 60 €/h\nSolo oficial = 37 €/h';
begin
  perform account_internal.cutover_budget_account(account);
  perform account_internal.cutover_budget_account(foreign_account);
  insert into public.company_store(user_id,data) values
    (actor,jsonb_build_object('hourlyRate',crew,'instructions','Separar retirada de residuos','preferredSuppliers','Proveedor anterior','taxId','Private test ID')),
    (outsider,'{"hourlyRate":93,"instructions":"Dato de otra cuenta"}');
  perform public.write_assistant_quote_context(account,actor,'labor',0,'{"hourlyCostEur":38.17}');
  if public.read_managed_company_preference(account,actor,'labor') is distinct from jsonb_build_object('status','ok','text',crew)
    or public.read_managed_company_preference(account,actor,'instructions') is distinct from jsonb_build_object('status','ok','text',E'Separar retirada de residuos\n\nProveedor anterior') then
    raise exception 'Preference missing, not preserved verbatim, or returned extra fields';
  end if;
  if public.read_managed_company_preference(foreign_account,actor,'labor')->>'status' is distinct from 'forbidden'
    or public.read_managed_company_preference(account,outsider,'instructions')->>'status' is distinct from 'forbidden'
    or public.read_managed_company_preference(foreign_account,outsider,'labor')->>'text' is distinct from '93'
    or public.read_managed_company_preference(account,actor,'taxId')->>'status' is distinct from 'invalid'
    or has_function_privilege('authenticated','public.read_managed_company_preference(uuid,uuid,text)','execute') then
    raise exception 'Preference lookup authorization or field scope is wrong';
  end if;
  update public.company_store set data = jsonb_build_object('hourlyRate','Por confirmar','instructions',repeat('x',8001)) where user_id=actor;
  if public.read_managed_company_preference(account,actor,'labor')->>'text' is distinct from 'Por confirmar'
    or public.read_managed_company_preference(account,actor,'instructions')->>'status' is distinct from 'too_long' then
    raise exception 'Preference change was stale or oversized text was sent';
  end if;
  update public.company_store set data = '{}' where user_id=actor;
  if public.read_managed_company_preference(account,actor,'labor') is distinct from '{"status":"ok","text":null}'::jsonb then
    raise exception 'Clearing the profile fell back to the duplicate pilot rate';
  end if;
end $$;
rollback;
