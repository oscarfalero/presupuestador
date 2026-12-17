begin;

create table account_internal.assistant_quote_context (
  account_id uuid not null references public.accounts(id) on delete cascade,
  scope_owner uuid not null,
  personal_actor uuid references auth.users(id) on delete cascade,
  topic text not null check (topic in ('vat', 'labor', 'margin', 'presentation')),
  version integer not null check (version > 0),
  value jsonb check (jsonb_typeof(value) = 'object' and octet_length(value::text) <= 2000),
  valid_through date,
  primary key (account_id, scope_owner, topic),
  check ((topic = 'presentation' and personal_actor is not null and scope_owner = personal_actor)
    or (topic <> 'presentation' and personal_actor is null and scope_owner = account_id)),
  check (value is not null or valid_through is null)
);

create table account_internal.assistant_quote_context_events (
  account_id uuid not null,
  scope_owner uuid not null,
  topic text not null,
  version integer not null,
  actor_id uuid references auth.users(id) on delete set null,
  action text not null check (action in ('set', 'archive')),
  recorded_at timestamptz not null default now(),
  primary key (account_id, scope_owner, topic, version),
  foreign key (account_id, scope_owner, topic) references account_internal.assistant_quote_context on delete cascade
);

alter table account_internal.assistant_quote_context enable row level security;
alter table account_internal.assistant_quote_context_events enable row level security;
revoke all on account_internal.assistant_quote_context, account_internal.assistant_quote_context_events from public, anon, authenticated, service_role;

create function public.write_assistant_quote_context(p_account_id uuid, p_actor_id uuid, p_topic text,
  p_expected_version integer, p_value jsonb, p_valid_through date default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  subject uuid;
  written integer;
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return jsonb_build_object('status','forbidden'); end if;
  if p_topic is null or p_topic not in ('vat','labor','margin','presentation') or p_expected_version is null or p_expected_version < 0
    or (p_value is null and (p_expected_version = 0 or p_valid_through is not null))
    or (p_value is not null and jsonb_typeof(p_value) <> 'object') then
    return jsonb_build_object('status','invalid');
  end if;
  subject := case when p_topic = 'presentation' then p_actor_id else p_account_id end;
  if p_expected_version = 0 then
    insert into account_internal.assistant_quote_context(account_id,scope_owner,personal_actor,topic,version,value,valid_through)
    values(p_account_id,subject,case when p_topic = 'presentation' then p_actor_id end,p_topic,1,p_value,p_valid_through)
    on conflict do nothing returning version into written;
  else
    update account_internal.assistant_quote_context
    set version = version + 1, value = p_value, valid_through = p_valid_through
    where account_id = p_account_id and scope_owner = subject and topic = p_topic and version = p_expected_version
    returning version into written;
  end if;
  if written is null then return jsonb_build_object('status','conflict'); end if;
  insert into account_internal.assistant_quote_context_events(account_id,scope_owner,topic,version,actor_id,action)
  values(p_account_id,subject,p_topic,written,p_actor_id,case when p_value is null then 'archive' else 'set' end);
  return jsonb_build_object('status','saved','version',written);
end $$;

create function public.read_assistant_quote_context(p_account_id uuid, p_actor_id uuid,
  p_topic text default null, p_for_agent boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return jsonb_build_object('status','forbidden'); end if;
  if p_for_agent and (p_topic is null or p_topic not in ('vat','labor','margin','presentation')) then
    return jsonb_build_object('status','invalid');
  end if;
  return jsonb_build_object('status','ok','entries',coalesce((
    select jsonb_agg(jsonb_build_object('topic',c.topic,'value',c.value,'version',c.version,'validThrough',c.valid_through) ||
      case when p_for_agent then '{}'::jsonb else jsonb_build_object('events',(
        select jsonb_agg(to_jsonb(recent) order by recent.version desc) from (
          select e.version,e.actor_id,e.action,e.recorded_at from account_internal.assistant_quote_context_events e
          where e.account_id=c.account_id and e.scope_owner=c.scope_owner and e.topic=c.topic order by e.version desc limit 20
        ) recent
      )) end order by c.topic)
    from account_internal.assistant_quote_context c
    where c.account_id=p_account_id and c.scope_owner=case when c.topic='presentation' then p_actor_id else p_account_id end
      and (p_topic is null or c.topic=p_topic)
      and (not p_for_agent or (c.value is not null and (c.valid_through is null or c.valid_through >= (now() at time zone 'UTC')::date)))
  ),'[]'::jsonb));
end $$;

revoke all on function public.write_assistant_quote_context(uuid,uuid,text,integer,jsonb,date),
  public.read_assistant_quote_context(uuid,uuid,text,boolean) from public, anon, authenticated, service_role;
grant execute on function public.write_assistant_quote_context(uuid,uuid,text,integer,jsonb,date),
  public.read_assistant_quote_context(uuid,uuid,text,boolean) to service_role;
commit;
