-- Private managed-agent threads and a versioned, idempotent finalization boundary.
begin;
set local lock_timeout = '5s';

create table account_internal.managed_agent_chats (
  account_id uuid not null references public.accounts(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete cascade,
  id uuid not null,
  title text not null,
  updated_at timestamptz not null default now(),
  session_id text,
  environment_id text,
  primary key (account_id, actor_id, id)
);
create index managed_chat_actor on account_internal.managed_agent_chats(actor_id);
create index managed_chat_recent on account_internal.managed_agent_chats(account_id,actor_id,updated_at desc,id);

create table account_internal.managed_agent_turns (
  account_id uuid not null,
  actor_id uuid not null,
  chat_id uuid not null,
  id uuid not null,
  message text not null,
  files jsonb not null,
  locale text not null,
  budget_id text,
  budget_version bigint,
  provider_previous_turn text,
  provider_turn text,
  state text not null check (state in ('pending','completed','failed')),
  reply jsonb,
  created_at timestamptz not null default now(),
  primary key (account_id, actor_id, id),
  foreign key (account_id,actor_id,chat_id) references account_internal.managed_agent_chats(account_id,actor_id,id) on delete cascade
);
create index managed_turn_recent on account_internal.managed_agent_turns(account_id,actor_id,chat_id,created_at desc,id);
create unique index managed_turn_active on account_internal.managed_agent_turns(account_id,actor_id,chat_id) where state='pending';
alter table account_internal.managed_agent_chats enable row level security;
alter table account_internal.managed_agent_turns enable row level security;
revoke all on account_internal.managed_agent_chats,account_internal.managed_agent_turns from public,anon,authenticated,service_role;

create function public.read_managed_agent_chat(p_account_id uuid,p_actor_id uuid,p_chat_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare chat account_internal.managed_agent_chats%rowtype;
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return jsonb_build_object('status','forbidden'); end if;
  if p_chat_id is null then
    return jsonb_build_object('status','ok','chats',coalesce((select jsonb_agg(jsonb_build_object('id',id,'title',title) order by updated_at desc,id)
      from (select id,title,updated_at from account_internal.managed_agent_chats where account_id=p_account_id and actor_id=p_actor_id
      and updated_at>now()-interval '30 days' order by updated_at desc,id limit 30) c),'[]'::jsonb));
  end if;
  select * into chat from account_internal.managed_agent_chats where account_id=p_account_id and actor_id=p_actor_id and id=p_chat_id
    and updated_at>now()-interval '30 days';
  if not found then return jsonb_build_object('status','not_found'); end if;
  return jsonb_build_object('status','ok','sessionId',chat.session_id,'environmentId',chat.environment_id,'turns',coalesce((
    select jsonb_agg(to_jsonb(t) - 'account_id' - 'actor_id' - 'chat_id' order by created_at,id) from
    (select * from account_internal.managed_agent_turns where account_id=p_account_id and actor_id=p_actor_id and chat_id=p_chat_id
     order by created_at desc,id desc limit 30) t),'[]'::jsonb));
end $$;

create function public.begin_managed_agent_turn(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_turn_id uuid,
  p_budget_id text,p_message text,p_files jsonb,p_locale text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare chat account_internal.managed_agent_chats%rowtype; prior text; version bigint; document jsonb; bucket timestamptz;
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return jsonb_build_object('status','forbidden'); end if;
  if p_chat_id is null or p_turn_id is null or p_locale is null or p_locale not in ('es','en') or p_message is null
    or char_length(p_message) not between 1 and 2000 or jsonb_typeof(p_files) is distinct from 'array'
    or jsonb_array_length(p_files)>3 or octet_length(p_files::text)>4000 then return jsonb_build_object('status','invalid'); end if;
  perform pg_advisory_xact_lock(hashtextextended(p_account_id::text,87));
  if exists(select from account_internal.managed_agent_turns where account_id=p_account_id and actor_id=p_actor_id and id=p_turn_id) then
    return jsonb_build_object('status','existing'); end if;
  if p_budget_id is not null then
    select b.version,b.document into version,document from public.budgets b where b.account_id=p_account_id and b.id=p_budget_id and b.deleted_at is null;
    if not found then return jsonb_build_object('status','not_found'); end if;
  end if;
  insert into account_internal.managed_agent_chats(account_id,actor_id,id,title) values(p_account_id,p_actor_id,p_chat_id,left(p_message,90))
    on conflict do nothing;
  select * into chat from account_internal.managed_agent_chats where account_id=p_account_id and actor_id=p_actor_id and id=p_chat_id for update;
  if chat.updated_at<=clock_timestamp()-interval '30 days' then return jsonb_build_object('status','expired'); end if;
  if exists(select from account_internal.managed_agent_turns where account_id=p_account_id and actor_id=p_actor_id and chat_id=p_chat_id and state='pending') then
    return jsonb_build_object('status','busy'); end if;
  if chat.session_id is not null and exists (select from account_internal.managed_agent_turns where account_id=p_account_id and actor_id=p_actor_id
    and chat_id=p_chat_id and state='failed' and provider_turn is null) then return jsonb_build_object('status','expired'); end if;
  if (select count(*) from account_internal.managed_agent_turns where account_id=p_account_id and state='pending' and created_at>clock_timestamp()-interval '30 minutes')>=3 then
    return jsonb_build_object('status','limited'); end if;
  bucket := date_trunc('minute',clock_timestamp());
  insert into account_internal.assistant_usage_minutes as u(account_id,minute_start,admitted) values(p_account_id,bucket,1)
    on conflict(account_id,minute_start) do update set admitted=u.admitted+1 where u.admitted<6;
  if not found then return jsonb_build_object('status','limited'); end if;
  select provider_turn into prior from account_internal.managed_agent_turns
    where account_id=p_account_id and actor_id=p_actor_id and chat_id=p_chat_id and provider_turn is not null order by created_at desc,id desc limit 1;
  insert into account_internal.managed_agent_turns(account_id,actor_id,chat_id,id,message,files,locale,budget_id,budget_version,provider_previous_turn,state)
    values(p_account_id,p_actor_id,p_chat_id,p_turn_id,p_message,p_files,p_locale,p_budget_id,version,prior,'pending');
  update account_internal.managed_agent_chats set updated_at=clock_timestamp() where account_id=p_account_id and actor_id=p_actor_id and id=p_chat_id;
  return jsonb_build_object('status','started','sessionId',chat.session_id,'environmentId',chat.environment_id,'document',document,'version',version);
end $$;

create function public.bind_managed_agent_session(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_turn_id uuid,p_session text,p_environment text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return false; end if;
  update account_internal.managed_agent_chats c set session_id=p_session,environment_id=p_environment
    where c.account_id=p_account_id and c.actor_id=p_actor_id and c.id=p_chat_id and c.session_id is null
    and p_session ~ '^[A-Za-z0-9_-]{1,160}$' and p_environment ~ '^[A-Za-z0-9_-]{1,160}$' and exists (
      select from account_internal.managed_agent_turns t where t.account_id=c.account_id and t.actor_id=c.actor_id and t.chat_id=c.id and t.id=p_turn_id and t.state='pending');
  return found;
end $$;

create function public.finish_managed_agent_turn(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_turn_id uuid,p_provider_turn text,
  p_message text,p_action text default null,p_document jsonb default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare current account_internal.managed_agent_turns%rowtype; result jsonb; outcome jsonb; target text;
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return false; end if;
  select * into current from account_internal.managed_agent_turns where account_id=p_account_id and actor_id=p_actor_id and chat_id=p_chat_id and id=p_turn_id and state='pending' for update;
  if not found then return false; end if;
  if p_provider_turn is not null and (p_provider_turn !~ '^[A-Za-z0-9_-]{1,160}$' or p_provider_turn is not distinct from current.provider_previous_turn) then return false; end if;
  if p_action is not null and (current.created_at<=clock_timestamp()-interval '30 minutes' or p_provider_turn is null or p_message is null or p_action not in ('create','update') or
    (p_action='update' and (current.budget_id is null or current.budget_version is null))) then return false; end if;
  if p_message is not null and char_length(p_message) not between 1 and 8000 then return false; end if;
  outcome := case when p_message is not null then jsonb_build_object('message',p_message) end;
  if p_action is not null then
    target := case when p_action='create' then p_turn_id::text else current.budget_id end;
    result := public.write_budget_version(p_account_id,p_actor_id,'assistant',p_turn_id,target,p_action,
      case when p_action='update' then current.budget_version end,p_document);
    if result->>'status'='applied' then
      outcome := outcome || jsonb_build_object('budgetId',target,'version',(result->>'version')::bigint,'writeStatus','applied');
    else
      outcome := outcome || jsonb_build_object('writeStatus',case when result->>'status'='conflict' then 'conflict' else 'rejected' end);
    end if;
  end if;
  update account_internal.managed_agent_turns set provider_turn=p_provider_turn,reply=outcome,
    state=case when p_message is null then 'failed' else 'completed' end where account_id=p_account_id and actor_id=p_actor_id and id=p_turn_id;
  return true;
end $$;

revoke all on function public.read_managed_agent_chat(uuid,uuid,uuid),public.begin_managed_agent_turn(uuid,uuid,uuid,uuid,text,text,jsonb,text),
  public.bind_managed_agent_session(uuid,uuid,uuid,uuid,text,text),public.finish_managed_agent_turn(uuid,uuid,uuid,uuid,text,text,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.read_managed_agent_chat(uuid,uuid,uuid),public.begin_managed_agent_turn(uuid,uuid,uuid,uuid,text,text,jsonb,text),
  public.bind_managed_agent_session(uuid,uuid,uuid,uuid,text,text),public.finish_managed_agent_turn(uuid,uuid,uuid,uuid,text,text,text,jsonb)
  to service_role;
commit;
