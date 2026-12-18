begin;
set local lock_timeout = '5s';

-- Keep remote IDs independently of chat/account/auth cascades until the API deletion is verified.
-- No account ID, messages, file names or original bytes are copied into this queue.
create table account_internal.managed_session_cleanup (
  session_id text primary key check (session_id ~ '^[A-Za-z0-9_-]{1,160}$'),
  registered_at timestamptz not null default clock_timestamp(),
  due_at timestamptz not null default clock_timestamp()+interval '24 hours',
  retry_at timestamptz not null default '-infinity',
  token uuid,
  attempts integer not null default 0 check (attempts>=0),
  api_missing_at timestamptz
);
create index managed_session_cleanup_due on account_internal.managed_session_cleanup(due_at,session_id) where api_missing_at is null;
create index managed_session_cleanup_verified on account_internal.managed_session_cleanup(api_missing_at) where api_missing_at is not null;
create index managed_chat_retention_due on account_internal.managed_agent_chats(updated_at);
create index managed_chat_provider_session on account_internal.managed_agent_chats(session_id) where session_id is not null;
create index managed_price_retention_due on account_internal.managed_price_lookups(started_at);
alter table account_internal.managed_session_cleanup enable row level security;
revoke all on account_internal.managed_session_cleanup from public,anon,authenticated,service_role;
insert into account_internal.managed_session_cleanup(session_id,registered_at,due_at)
  select distinct on (session_id) session_id,updated_at,updated_at+interval '24 hours'
  from account_internal.managed_agent_chats where session_id is not null order by session_id,updated_at;

create function account_internal.schedule_bound_managed_session()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op='UPDATE' and new.session_id is not null and new.session_id is distinct from old.session_id then
    insert into account_internal.managed_session_cleanup(session_id,registered_at)
      select new.session_id,coalesce(min(t.created_at),clock_timestamp()) from account_internal.managed_agent_turns t
      where (t.account_id,t.actor_id,t.chat_id)=(new.account_id,new.actor_id,new.id) on conflict do nothing;
  elsif tg_op='DELETE' and old.session_id is not null then
    update account_internal.managed_session_cleanup set due_at=least(due_at,clock_timestamp()) where session_id=old.session_id;
  end if;
  return null;
end $$;
revoke all on function account_internal.schedule_bound_managed_session() from public,anon,authenticated,service_role;
create trigger track_bound_managed_session after update of session_id or delete on account_internal.managed_agent_chats
  for each row execute function account_internal.schedule_bound_managed_session();

create or replace function public.managed_turn_may_dispatch(p_account_id uuid, p_actor_id uuid, p_chat_id uuid, p_turn_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select from account_internal.managed_agent_turns t
    join account_internal.managed_agent_chats h on (h.account_id,h.actor_id,h.id)=(t.account_id,t.actor_id,t.chat_id)
    left join account_internal.managed_session_cleanup s on s.session_id=h.session_id
    cross join account_internal.assistant_control c
    where t.account_id=p_account_id and t.actor_id=p_actor_id and t.chat_id=p_chat_id and t.id=p_turn_id
      and t.state='pending' and c.singleton and not c.paused and t.created_at>c.invalidate_before
      and (h.session_id is null or (s.registered_at>c.invalidate_before and s.due_at>now() and s.api_missing_at is null))
      and account_internal.assistant_turn_owner(p_account_id,p_actor_id));
$$;

create function public.request_managed_turn_cleanup(p_account_id uuid,p_actor_id uuid,p_chat_id uuid,p_turn_id uuid)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  -- A scoped service request may retire only the session associated with this pending job.
  update account_internal.managed_session_cleanup s set due_at=least(s.due_at,clock_timestamp())
    from account_internal.managed_agent_chats c join account_internal.managed_agent_turns t on (t.account_id,t.actor_id,t.chat_id)=(c.account_id,c.actor_id,c.id)
    where s.session_id=c.session_id and t.account_id=p_account_id and t.actor_id=p_actor_id and t.chat_id=p_chat_id and t.id=p_turn_id and t.state='pending';
  return found;
end $$;

create function public.claim_managed_session_cleanup()
returns jsonb language sql security definer set search_path = '' as $$
  with due as (
    select s.session_id from account_internal.managed_session_cleanup s cross join account_internal.assistant_control c
    where c.singleton and s.api_missing_at is null and s.retry_at<=now()
      and (s.due_at<=now() or s.registered_at<=c.invalidate_before)
    order by s.due_at,s.session_id limit 4 for update of s skip locked
  ), leased as (
    update account_internal.managed_session_cleanup s set token=gen_random_uuid(),retry_at=now()+interval '90 seconds',attempts=s.attempts+1
    from due d where s.session_id=d.session_id returning s.session_id,s.token,s.attempts
  ) select coalesce(jsonb_agg(jsonb_build_object('sessionId',session_id,'token',token,'attempts',attempts)),'[]'::jsonb) from leased;
$$;

create function public.settle_managed_session_cleanup(p_session_id text,p_token uuid,p_verified_missing boolean)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update account_internal.managed_session_cleanup s set token=null,
    api_missing_at=case when p_verified_missing then clock_timestamp() end,
    retry_at=clock_timestamp()+make_interval(secs=>least(1800,15 * least(s.attempts,120)))
    where s.session_id=p_session_id and s.token=p_token and s.retry_at>clock_timestamp() and s.api_missing_at is null;
  return found;
end $$;

create function public.prune_assistant_local_history()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare chats integer; prices integer; turns integer; usage integer; confirmations integer; overdue integer;
begin
  with expired as (select account_id,actor_id,id from account_internal.managed_agent_chats
    where updated_at<now()-interval '30 days' order by updated_at limit 50 for update skip locked)
  delete from account_internal.managed_agent_chats h using expired e where (h.account_id,h.actor_id,h.id)=(e.account_id,e.actor_id,e.id);
  get diagnostics chats=row_count;
  with expired as (select ctid from account_internal.managed_price_lookups where started_at<now()-interval '1 day' order by started_at limit 100 for update skip locked)
  delete from account_internal.managed_price_lookups t using expired e where t.ctid=e.ctid;
  get diagnostics prices=row_count;
  with expired as (select ctid from account_internal.assistant_turns where expires_at<=now() limit 100 for update skip locked)
  delete from account_internal.assistant_turns t using expired e where t.ctid=e.ctid;
  get diagnostics turns=row_count;
  with expired as (select ctid from account_internal.assistant_usage_minutes where minute_start<now()-interval '30 days' limit 100 for update skip locked)
  delete from account_internal.assistant_usage_minutes t using expired e where t.ctid=e.ctid;
  get diagnostics usage=row_count;
  -- Don't remove a verification while a chat still references the remote ID.
  with expired as (select s.session_id from account_internal.managed_session_cleanup s where s.api_missing_at<now()-interval '30 days'
    and not exists(select from account_internal.managed_agent_chats c where c.session_id=s.session_id) limit 100 for update of s skip locked)
  delete from account_internal.managed_session_cleanup s using expired e where s.session_id=e.session_id;
  get diagnostics confirmations=row_count;
  select count(*) into overdue from account_internal.managed_session_cleanup s cross join account_internal.assistant_control c
    where c.singleton and s.api_missing_at is null and (s.due_at<now()-interval '1 hour' or (s.registered_at<=c.invalidate_before and c.invalidate_before<now()-interval '1 hour'));
  return jsonb_build_object('chats',chats,'prices',prices,'turns',turns,'usage',usage,'confirmations',confirmations,'overdue',overdue);
end $$;

revoke all on function public.request_managed_turn_cleanup(uuid,uuid,uuid,uuid),public.claim_managed_session_cleanup(),
  public.settle_managed_session_cleanup(text,uuid,boolean),public.prune_assistant_local_history() from public,anon,authenticated,service_role;
grant execute on function public.request_managed_turn_cleanup(uuid,uuid,uuid,uuid),public.claim_managed_session_cleanup(),
  public.settle_managed_session_cleanup(text,uuid,boolean),public.prune_assistant_local_history() to service_role;
commit;
