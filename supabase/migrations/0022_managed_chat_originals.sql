-- Originals can remain in a managed session even after their turn leaves the history window.
begin;
set local lock_timeout = '5s';

create function account_internal.managed_chat_has_originals(p_account_id uuid,p_actor_id uuid,p_chat_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select from account_internal.managed_agent_turns t
    where t.account_id=p_account_id and t.actor_id=p_actor_id and t.chat_id=p_chat_id
      and t.files<>'[]'::jsonb
  );
$$;
revoke all on function account_internal.managed_chat_has_originals(uuid,uuid,uuid) from public,anon,authenticated,service_role;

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
    select jsonb_agg(to_jsonb(t) - 'account_id' - 'actor_id' - 'chat_id' order by created_at,id) from
    (select * from account_internal.managed_agent_turns where account_id=p_account_id and actor_id=p_actor_id and chat_id=p_chat_id
     order by created_at desc,id desc limit 30) t),'[]'::jsonb));
end $$;

-- Keep the public revision fence and the budget writer's operational stop in place.
create or replace function account_internal.finish_managed_agent_turn(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_turn_id uuid,p_provider_turn text,
  p_message text,p_action text default null,p_document jsonb default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare current account_internal.managed_agent_turns%rowtype; result jsonb; outcome jsonb; target text;
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return false; end if;
  select * into current from account_internal.managed_agent_turns where account_id=p_account_id and actor_id=p_actor_id and chat_id=p_chat_id and id=p_turn_id and state='pending' for update;
  if not found then return false; end if;
  if p_provider_turn is not null and (p_provider_turn !~ '^[A-Za-z0-9_-]{1,160}$' or p_provider_turn is not distinct from current.provider_previous_turn) then return false; end if;
  if p_action is not null and (current.created_at<=clock_timestamp()-interval '30 minutes' or p_provider_turn is null or p_message is null or p_action not in ('create','update') or
    (p_action='update' and (current.budget_id is null or current.budget_version is null)) or
    account_internal.managed_chat_has_originals(p_account_id,p_actor_id,p_chat_id)) then return false; end if;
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

create or replace function public.finish_managed_budget_navigation(p_account_id uuid, p_actor_id uuid, p_chat_id uuid,
  p_turn_id uuid, p_provider_turn text, p_revision_token uuid, p_name text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  current_turn account_internal.managed_agent_turns%rowtype;
  matches text[];
  target text;
  response text;
  search_name text := lower(btrim(p_name));
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) or p_provider_turn is null then return false; end if;
  select * into current_turn from account_internal.managed_agent_turns
    where account_id=p_account_id and actor_id=p_actor_id and chat_id=p_chat_id and id=p_turn_id and state='pending'
      and revision_token is not distinct from p_revision_token and (revision_of is null or submitted_at is not null)
      and created_at > clock_timestamp()-interval '30 minutes'
    for update;
  if not found then return false; end if;
  if account_internal.managed_chat_has_originals(p_account_id,p_actor_id,p_chat_id) then return false; end if;
  if length(search_name) between 2 and 200 and strpos(lower(current_turn.message),search_name)>0 then
    select coalesce(array_agg(found.id) filter (where found.exact), array_agg(found.id)) into matches from (
      select b.id, coalesce(lower(btrim(b.document->>'name'))=search_name,false) as exact
      from public.budgets b where b.account_id=p_account_id and b.deleted_at is null
        and length(b.id) between 1 and 255 and b.id not in ('.','..') and b.id !~ '[/[:cntrl:]]' and strpos(b.id,chr(92))=0
        and (strpos(lower(b.document->>'name'),search_name)>0 or strpos(lower(b.document->>'clientName'),search_name)>0)
      order by exact desc
      limit 2
    ) found;
  end if;
  if cardinality(matches)=1 then
    target := matches[1];
    response := case current_turn.locale when 'es' then 'Encontré el presupuesto. No hice cambios.' else 'I found the budget. I made no changes.' end;
  elsif cardinality(matches)>1 then
    response := case current_turn.locale when 'es' then 'Hay varios presupuestos que coinciden. ¿Cuál es el nombre completo? Si tienen el mismo nombre, abre el correcto desde la lista.' else 'Several budgets match. What is the full name? If they have the same name, open the right one from the list.' end;
  else
    response := case current_turn.locale when 'es' then 'No encontré ese presupuesto. ¿Cuál es su nombre en la lista?' else 'I did not find that budget. What is its name in the list?' end;
  end if;
  if not public.finish_managed_agent_turn(p_account_id,p_actor_id,p_chat_id,p_turn_id,p_provider_turn,response,null,null,p_revision_token) then
    return false;
  end if;
  if target is not null then
    update account_internal.managed_agent_turns set reply=reply||jsonb_build_object('openBudgetId',target)
      where account_id=p_account_id and actor_id=p_actor_id and chat_id=p_chat_id and id=p_turn_id;
  end if;
  return true;
end $$;

commit;
