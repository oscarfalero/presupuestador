-- Local only; fixtures roll back. Requires 0013 and 0014.
begin;
insert into auth.users(id,email) values
 ('a0000000-0000-4000-8000-000000000096','managed-price-a@example.test'),
 ('b0000000-0000-4000-8000-000000000096','managed-price-b@example.test');
do $$
declare
  actor uuid := 'a0000000-0000-4000-8000-000000000096';
  outsider uuid := 'b0000000-0000-4000-8000-000000000096';
  account uuid := (select account_id from public.account_memberships where user_id=actor);
  foreign_account uuid := (select account_id from public.account_memberships where user_id=outsider);
  chat uuid := gen_random_uuid(); job uuid := gen_random_uuid();
  response jsonb; lease uuid;
  observation jsonb := '[{"id":"d0000000-0000-4000-8000-000000000096","price":7.43}]';
begin
  perform account_internal.cutover_budget_account(account);
  perform account_internal.cutover_budget_account(foreign_account);
  perform public.begin_managed_agent_turn(account,actor,chat,job,null,'Fictional material request','[]','en');
  if public.claim_managed_price_lookup(account,actor,chat,job,'p_turn','call_a','tile_adhesive_25kg')->>'status' is distinct from 'not_found' then
    raise exception 'Unsubmitted turn was allowed to make a paid lookup'; end if;
  perform public.ack_managed_agent_submission(account,actor,chat,job);
  if public.claim_managed_price_lookup(foreign_account,outsider,chat,job,'p_turn','call_a','tile_adhesive_25kg')->>'status' is distinct from 'not_found'
    or public.claim_managed_price_lookup(account,actor,chat,job,'p_turn','call_a','customer text')->>'status' is distinct from 'invalid' then
    raise exception 'Price tool accepted foreign work or free-form searches'; end if;
  response := public.claim_managed_price_lookup(account,actor,chat,job,'p_turn','call_a','tile_adhesive_25kg');
  lease := (response->>'lease')::uuid;
  if lease is null or public.claim_managed_price_lookup(account,actor,chat,job,'p_turn','call_a','tile_adhesive_25kg')->>'status' is distinct from 'waiting' then
    raise exception 'Duplicate lookup was admitted'; end if;
  if not public.finish_managed_price_lookup(account,actor,chat,'p_turn','call_a',lease,observation) then raise exception 'Lookup was not saved'; end if;
  if public.claim_managed_price_lookup(account,actor,chat,job,'p_turn','call_a','tile_adhesive_25kg')->'result' is distinct from observation
    or public.read_managed_price_evidence(account,actor,chat,'p_turn')->'candidates' is distinct from observation
    or public.read_managed_price_evidence(account,actor,chat,'other_turn')->>'searched' is distinct from 'false'
    or public.read_managed_price_evidence(foreign_account,outsider,chat,'p_turn')->>'searched' is distinct from 'false' then
    raise exception 'Price evidence did not replay or was not scoped'; end if;
  perform public.claim_managed_price_lookup(account,actor,chat,job,'p_turn','call_b','tile_adhesive_25kg');
  perform public.claim_managed_price_lookup(account,actor,chat,job,'p_turn','call_c','tile_adhesive_25kg');
  if public.claim_managed_price_lookup(account,actor,chat,job,'p_turn','call_d','tile_adhesive_25kg')->>'status' is distinct from 'limited'
    or has_function_privilege('authenticated','public.claim_managed_price_lookup(uuid,uuid,uuid,uuid,text,text,text)','execute') then
    raise exception 'Spent more than allowed or exposed tool receipts to the browser'; end if;
end $$;
rollback;
