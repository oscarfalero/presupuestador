begin;
insert into auth.users(id,email) values
 ('a0000000-0000-4000-8000-000000000086','quote-context-a@example.test'),
 ('b0000000-0000-4000-8000-000000000086','quote-context-b@example.test'),
 ('c0000000-0000-4000-8000-000000000086','quote-context-c@example.test');
do $$
declare
  actor uuid := 'a0000000-0000-4000-8000-000000000086';
  outsider uuid := 'b0000000-0000-4000-8000-000000000086';
  successor uuid := 'c0000000-0000-4000-8000-000000000086';
  account uuid := (select account_id from public.account_memberships where user_id=actor);
  foreign_account uuid := (select account_id from public.account_memberships where user_id=outsider);
  rule jsonb := '{"hourlyCostEur":31.25}';
  current_rule jsonb;
begin
  perform account_internal.cutover_budget_account(account);
  perform account_internal.cutover_budget_account(foreign_account);
  if public.write_assistant_quote_context(account,outsider,'labor',0,rule)->>'status' is distinct from 'forbidden'
    or public.read_assistant_quote_context(account,outsider)->>'status' is distinct from 'forbidden' then
    raise exception 'Foreign actor could access quote context'; end if;
  if public.write_assistant_quote_context(account,actor,'labor',0,rule)->>'version' is distinct from '1' then
    raise exception 'Could not save company default'; end if;
  if public.write_assistant_quote_context(account,actor,'labor',0,'{"hourlyCostEur":99}')->>'status' is distinct from 'conflict' then
    raise exception 'Stale write was accepted'; end if;
  perform public.write_assistant_quote_context(account,actor,'vat',0,'{"ratePercent":21}','2001-01-01');
  perform public.write_assistant_quote_context(account,actor,'presentation',0,'{"detail":"concise"}');
  current_rule := public.read_assistant_quote_context(account,actor,'labor',true)->'entries'->0;
  if current_rule->'value' is distinct from rule or current_rule ? 'events'
    or public.read_assistant_quote_context(account,actor,null,true)->>'status' is distinct from 'invalid'
    or public.read_assistant_quote_context(account,actor,'vat',true)->'entries' is distinct from '[]'::jsonb then
    raise exception 'Agent view is not bounded to current values of one topic'; end if;
  current_rule := public.write_assistant_quote_context(account,actor,'labor',1,null);
  if current_rule->>'version' is distinct from '2'
    or public.read_assistant_quote_context(account,actor,'labor',true)->'entries' is distinct from '[]'::jsonb then
    raise exception 'Archive did not hide the value'; end if;
  if public.read_assistant_quote_context(account,actor,'labor')->'entries'->0->'events'->0->>'action' is distinct from 'archive' then
    raise exception 'Missing audit event'; end if;

  -- Simulate ownership transfer. Company rules follow the company; personal preferences do not.
  delete from public.account_memberships where user_id in (actor,successor);
  insert into public.account_memberships(account_id,user_id,role) values (account,successor,'owner');
  if public.read_assistant_quote_context(account,actor)->>'status' is distinct from 'forbidden'
    or public.read_assistant_quote_context(account,successor,'labor')->'entries'->0->>'version' is distinct from '2'
    or public.read_assistant_quote_context(account,successor,'presentation')->'entries' is distinct from '[]'::jsonb then
    raise exception 'Ownership change leaked preferences or lost company rules'; end if;
  if has_function_privilege('authenticated','public.write_assistant_quote_context(uuid,uuid,text,integer,jsonb,date)','execute')
    or has_function_privilege('anon','public.read_assistant_quote_context(uuid,uuid,text,boolean)','execute') then
    raise exception 'Quote context RPC executable by browser roles'; end if;
end $$;
rollback;
