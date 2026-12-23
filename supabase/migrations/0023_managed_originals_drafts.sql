-- Keep unsaved drafts under the turn's existing chat/account retention cascade.
begin;
set local lock_timeout = '5s';

alter table account_internal.managed_agent_turns
  add column originals_draft jsonb,
  add constraint managed_agent_originals_draft_storage check (
    originals_draft is null or (state='completed' and octet_length(originals_draft::text)<=3_000_000)
  );

create or replace function public.begin_managed_agent_turn(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_turn_id uuid,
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
  -- Classify under the admission lock, including originals outside the history window.
  if p_files<>'[]'::jsonb or account_internal.managed_chat_has_originals(p_account_id,p_actor_id,p_chat_id) then
    p_budget_id := null;
  end if;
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

create or replace function public.revise_managed_agent_turn(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_old_turn uuid,p_new_turn uuid,p_message text,p_locale text)
returns text language plpgsql security definer set search_path = '' as $$
declare previous account_internal.managed_agent_turns%rowtype; bucket timestamptz;
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return 'forbidden'; end if;
  if p_old_turn is null or p_new_turn is null or p_old_turn=p_new_turn or p_message is null or char_length(p_message) not between 1 and 2000
    or p_locale is null or p_locale not in ('es','en') then return 'invalid'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_account_id::text,87));
  if exists(select from account_internal.managed_agent_turns where account_id=p_account_id and actor_id=p_actor_id and chat_id=p_chat_id
    and id=p_new_turn and revision_of=p_old_turn and message=p_message and locale=p_locale) then return 'existing'; end if;
  perform 1 from account_internal.managed_agent_chats where account_id=p_account_id and actor_id=p_actor_id and id=p_chat_id and session_id is not null for update;
  if not found then return 'not_found'; end if;
  select * into previous from account_internal.managed_agent_turns
    where account_id=p_account_id and actor_id=p_actor_id and chat_id=p_chat_id and id=p_old_turn for update;
  if not found then return 'not_found'; end if;
  if previous.state<>'pending' or previous.created_at<=clock_timestamp()-interval '30 minutes' then return 'revision_conflict'; end if;
  if previous.submitted_at is null then return 'busy'; end if;
  -- Do not carry a pre-0023 budget binding into an originals revision.
  if (previous.budget_id is not null or previous.budget_version is not null)
    and account_internal.managed_chat_has_originals(p_account_id,p_actor_id,p_chat_id) then
    previous.budget_id := null;
    previous.budget_version := null;
  end if;
  bucket := date_trunc('minute',clock_timestamp());
  insert into account_internal.assistant_usage_minutes as u(account_id,minute_start,admitted) values(p_account_id,bucket,1)
    on conflict(account_id,minute_start) do update set admitted=u.admitted+1 where u.admitted<6;
  if not found then return 'limited'; end if;
  update account_internal.managed_agent_turns set state='superseded',reconcile_token=null
    where account_id=p_account_id and actor_id=p_actor_id and id=p_old_turn;
  insert into account_internal.managed_agent_turns(account_id,actor_id,chat_id,id,message,files,locale,budget_id,budget_version,provider_previous_turn,
    state,revision_of,revision_token)
    values(p_account_id,p_actor_id,p_chat_id,p_new_turn,p_message,'[]',p_locale,previous.budget_id,previous.budget_version,previous.provider_previous_turn,
      'pending',p_old_turn,gen_random_uuid());
  update account_internal.managed_agent_chats set updated_at=clock_timestamp() where account_id=p_account_id and actor_id=p_actor_id and id=p_chat_id;
  return 'started';
end $$;

create or replace function public.read_managed_agent_chat(p_account_id uuid,p_actor_id uuid,p_chat_id uuid default null)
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
  return jsonb_build_object('status','ok','sessionId',chat.session_id,'environmentId',chat.environment_id,
    'hasOriginals',account_internal.managed_chat_has_originals(p_account_id,p_actor_id,p_chat_id),'turns',coalesce((
    select jsonb_agg(to_jsonb(t) order by created_at,id) from
    (select id,message,files,locale,budget_id,budget_version,provider_previous_turn,provider_turn,state,reply,created_at,
       failure_code,reconcile_at,reconcile_token,revision_of,revision_token,submitted_at,dispatch_token,dispatch_until
     from account_internal.managed_agent_turns where account_id=p_account_id and actor_id=p_actor_id and chat_id=p_chat_id
     order by created_at desc,id desc limit 30) t),'[]'::jsonb));
end $$;

create function public.finish_managed_originals_draft(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_turn_id uuid,
  p_provider_turn text,p_message text,p_draft jsonb,p_revision_token uuid default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  chat account_internal.managed_agent_chats%rowtype;
  current_turn account_internal.managed_agent_turns%rowtype;
  session_due_at timestamptz;
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) or p_provider_turn is null
    or p_provider_turn !~ '^[A-Za-z0-9_-]{1,160}$' or p_message is null or char_length(p_message) not between 1 and 8000 then
    return false;
  end if;
  -- Full Budget validation is in TS: match its array bounds and allow JSONB's
  -- expanded text representation, as the existing official budget RPC does.
  if jsonb_typeof(p_draft) is distinct from 'object' or p_draft->>'id' is distinct from p_turn_id::text
    or jsonb_typeof(p_draft->'chapters') is distinct from 'array' or jsonb_typeof(p_draft->'items') is distinct from 'array'
    or octet_length(p_draft::text)>3_000_000 then return false; end if;
  if jsonb_array_length(p_draft->'chapters')>5000 or jsonb_array_length(p_draft->'items')>5000 then return false; end if;

  -- Lock chat before turn, as revision does, and hold both stop and session
  -- cleanup fences until commit so finalization cannot race their updates.
  select * into chat from account_internal.managed_agent_chats
    where account_id=p_account_id and actor_id=p_actor_id and id=p_chat_id for share;
  if not found or chat.session_id is null then return false; end if;
  select * into current_turn from account_internal.managed_agent_turns
    where account_id=p_account_id and actor_id=p_actor_id and chat_id=p_chat_id and id=p_turn_id and state='pending'
      and revision_token is not distinct from p_revision_token and (revision_of is null or submitted_at is not null)
    for update;
  if not found or p_provider_turn is not distinct from current_turn.provider_previous_turn then return false; end if;
  if not account_internal.managed_chat_has_originals(p_account_id,p_actor_id,p_chat_id) then return false; end if;
  perform 1 from account_internal.assistant_control where singleton and not paused for share;
  if not found then return false; end if;
  select due_at into session_due_at from account_internal.managed_session_cleanup where session_id=chat.session_id for share;
  if not found then return false; end if;
  if not public.managed_turn_may_dispatch(p_account_id,p_actor_id,p_chat_id,p_turn_id)
    or session_due_at<=clock_timestamp() or chat.updated_at<=clock_timestamp()-interval '30 days'
    or current_turn.created_at<=clock_timestamp()-interval '30 minutes'
  then return false; end if;

  update account_internal.managed_agent_turns set provider_turn=p_provider_turn,state='completed',
    reply=jsonb_build_object('message',p_message,'draftAvailable',true),originals_draft=p_draft
    where account_id=p_account_id and actor_id=p_actor_id and chat_id=p_chat_id and id=p_turn_id;
  return found;
end $$;

create function public.read_managed_originals_draft(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_turn_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare draft jsonb;
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return jsonb_build_object('status','forbidden'); end if;
  select t.originals_draft into draft from account_internal.managed_agent_chats h
    join account_internal.managed_agent_turns t on (t.account_id,t.actor_id,t.chat_id)=(h.account_id,h.actor_id,h.id)
    where h.account_id=p_account_id and h.actor_id=p_actor_id and h.id=p_chat_id and t.id=p_turn_id
      and h.updated_at>now()-interval '30 days' and t.state='completed' and t.originals_draft is not null;
  if not found then return jsonb_build_object('status','not_found'); end if;
  return jsonb_build_object('status','ok','draft',draft);
end $$;

revoke all on function public.finish_managed_originals_draft(uuid,uuid,uuid,uuid,text,text,jsonb,uuid),
  public.read_managed_originals_draft(uuid,uuid,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.finish_managed_originals_draft(uuid,uuid,uuid,uuid,text,text,jsonb,uuid),
  public.read_managed_originals_draft(uuid,uuid,uuid,uuid) to service_role;
commit;
