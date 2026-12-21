-- Synthetic, rollback-only checks for the fixed-catalog retirement in 0021.
begin;
insert into auth.users(id,email) values ('a0000000-0000-4000-8000-000000000096','managed-price@example.test');
do $$
declare
  actor uuid := 'a0000000-0000-4000-8000-000000000096';
  account uuid := (select account_id from public.account_memberships where user_id=actor);
  chat uuid := gen_random_uuid();
begin
  if to_regprocedure('public.claim_managed_price_lookup(uuid,uuid,uuid,uuid,text,text,text)') is not null
    or to_regprocedure('public.finish_managed_price_lookup(uuid,uuid,uuid,text,text,uuid,jsonb)') is not null
    or to_regprocedure('public.read_managed_price_evidence(uuid,uuid,uuid,text)') is not null then
    raise exception 'A retired price lookup RPC is still callable';
  end if;
  -- No turn is needed to exercise retention; this also works while admission is paused.
  insert into account_internal.managed_agent_chats(account_id,actor_id,id,title)
    values (account,actor,chat,'Fictional material request');
  insert into account_internal.managed_price_lookups(account_id,actor_id,chat_id,provider_turn,call_id,product_key,started_at)
    values (account,actor,chat,'p_turn','expired','tile_adhesive_25kg',now()-interval '2 days'),
           (account,actor,chat,'p_turn','current','tile_adhesive_25kg',now());
  perform public.prune_assistant_local_history();
  if exists (select from account_internal.managed_price_lookups where chat_id=chat and call_id='expired')
    or not exists (select from account_internal.managed_price_lookups where chat_id=chat and call_id='current') then
    raise exception 'Historical lookup retention no longer works';
  end if;
end $$;
rollback;
