begin;

-- Preserve 0017 on deployed databases. A versioned deletion retains a private tombstone,
-- not a navigable or searchable budget. Keep it out of both unique and ambiguous matches.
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

revoke all on function public.finish_managed_budget_navigation(uuid,uuid,uuid,uuid,text,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.finish_managed_budget_navigation(uuid,uuid,uuid,uuid,text,uuid,text) to service_role;
commit;
