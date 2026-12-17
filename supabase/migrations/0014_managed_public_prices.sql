-- Private, bounded receipts for the managed agent's public-price tool.
begin;
set local lock_timeout = '5s';
create table account_internal.managed_price_lookups (
  account_id uuid not null,
  actor_id uuid not null,
  chat_id uuid not null,
  provider_turn text not null,
  call_id text not null,
  product_key text not null,
  lease uuid not null default gen_random_uuid(),
  started_at timestamptz not null default now(),
  result jsonb,
  primary key (account_id,actor_id,chat_id,provider_turn,call_id),
  foreign key (account_id,actor_id,chat_id) references account_internal.managed_agent_chats(account_id,actor_id,id) on delete cascade
);
alter table account_internal.managed_price_lookups enable row level security;
revoke all on account_internal.managed_price_lookups from public,anon,authenticated,service_role;

create function public.claim_managed_price_lookup(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_turn_id uuid,
  p_provider_turn text,p_call_id text,p_product_key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare previous account_internal.managed_price_lookups%rowtype;
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return jsonb_build_object('status','forbidden'); end if;
  if p_provider_turn is null or p_provider_turn !~ '^[A-Za-z0-9_-]{1,160}$' or p_call_id is null or p_call_id !~ '^[A-Za-z0-9_-]{1,160}$' or
    p_product_key is null or p_product_key not in ('shower_fixed_90','white_paint_10l','tile_adhesive_25kg') then return jsonb_build_object('status','invalid'); end if;
  perform 1 from account_internal.managed_agent_chats c where c.account_id=p_account_id and c.actor_id=p_actor_id and c.id=p_chat_id for update;
  if not found or not exists(select from account_internal.managed_agent_turns t where t.account_id=p_account_id and t.actor_id=p_actor_id
    and t.chat_id=p_chat_id and t.id=p_turn_id and t.state='pending' and t.submitted_at is not null
    and t.provider_previous_turn is distinct from p_provider_turn) then return jsonb_build_object('status','not_found'); end if;
  select * into previous from account_internal.managed_price_lookups l where l.account_id=p_account_id and l.actor_id=p_actor_id
    and l.chat_id=p_chat_id and l.provider_turn=p_provider_turn and l.call_id=p_call_id for update;
  if found then
    if previous.product_key<>p_product_key then return jsonb_build_object('status','invalid'); end if;
    if previous.result is not null then return jsonb_build_object('status','ready','result',previous.result); end if;
    if previous.started_at>clock_timestamp()-interval '45 seconds' then return jsonb_build_object('status','waiting'); end if;
    -- An ambiguous lookup is not repeated or billed again. Fence an old worker's late result.
    update account_internal.managed_price_lookups l set result='[]'::jsonb where l.account_id=p_account_id and l.actor_id=p_actor_id
      and l.chat_id=p_chat_id and l.provider_turn=p_provider_turn and l.call_id=p_call_id;
    return jsonb_build_object('status','ready','result','[]'::jsonb);
  end if;
  if (select count(*) from account_internal.managed_price_lookups l where l.account_id=p_account_id and l.actor_id=p_actor_id
    and l.chat_id=p_chat_id and l.provider_turn=p_provider_turn)>=3 then return jsonb_build_object('status','limited'); end if;
  insert into account_internal.managed_price_lookups(account_id,actor_id,chat_id,provider_turn,call_id,product_key)
    values(p_account_id,p_actor_id,p_chat_id,p_provider_turn,p_call_id,p_product_key) returning * into previous;
  return jsonb_build_object('status','started','lease',previous.lease);
end $$;

create function public.finish_managed_price_lookup(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_provider_turn text,p_call_id text,p_lease uuid,p_result jsonb)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) or jsonb_typeof(p_result) is distinct from 'array' or
    jsonb_array_length(p_result)>3 or octet_length(p_result::text)>18000 then return false; end if;
  update account_internal.managed_price_lookups l set result=p_result
   where l.account_id=p_account_id and l.actor_id=p_actor_id and l.chat_id=p_chat_id and l.provider_turn=p_provider_turn
     and l.call_id=p_call_id and l.lease=p_lease and l.result is null and l.started_at>clock_timestamp()-interval '45 seconds';
  return found;
end $$;

create function public.read_managed_price_evidence(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_provider_turn text)
returns jsonb language sql stable security definer set search_path = '' as $$
  with visible as (
    select l.result from account_internal.managed_price_lookups l
    where l.account_id=p_account_id and l.actor_id=p_actor_id and l.chat_id=p_chat_id and l.provider_turn=p_provider_turn
      and l.started_at>now()-interval '1 day' and account_internal.assistant_turn_owner(p_account_id,p_actor_id)
  ) select jsonb_build_object('searched',exists(select from visible),'candidates',coalesce((
    select jsonb_agg(observation) from visible v cross join lateral jsonb_array_elements(v.result) as observation
  ),'[]'::jsonb));
$$;

revoke all on function public.claim_managed_price_lookup(uuid,uuid,uuid,uuid,text,text,text),
  public.finish_managed_price_lookup(uuid,uuid,uuid,text,text,uuid,jsonb), public.read_managed_price_evidence(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.claim_managed_price_lookup(uuid,uuid,uuid,uuid,text,text,text),
  public.finish_managed_price_lookup(uuid,uuid,uuid,text,text,uuid,jsonb), public.read_managed_price_evidence(uuid,uuid,uuid,text) to service_role;
commit;
