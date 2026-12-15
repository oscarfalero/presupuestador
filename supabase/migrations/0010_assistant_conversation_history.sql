-- Private turn receipts, 30-day history and a shared per-account quota.
begin;
set local lock_timeout = '5s';

create table account_internal.assistant_usage_minutes (
  account_id uuid not null references public.accounts(id) on delete cascade,
  minute_start timestamptz not null,
  admitted integer not null check (admitted between 1 and 6),
  succeeded integer not null default 0,
  failed integer not null default 0,
  latency_ms bigint not null default 0,
  primary key (account_id, minute_start)
);
create index assistant_usage_expiry_idx on account_internal.assistant_usage_minutes(minute_start);

create table account_internal.assistant_turns (
  account_id uuid not null references public.accounts(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  -- Empty means the list/new-budget conversation; stored budget IDs cannot be empty.
  thread_key text not null check (char_length(thread_key) <= 255),
  fingerprint bytea not null,
  document_turn boolean not null,
  state text not null check (state in ('running','completed','failed')),
  lease uuid,
  lease_until timestamptz,
  started_at timestamptz not null,
  usage_minute timestamptz not null,
  completed_at timestamptz,
  expires_at timestamptz not null,
  user_message text,
  reply jsonb,
  primary key (account_id, actor_id, request_id),
  check ((state = 'running') = (lease is not null and lease_until is not null)),
  check ((state = 'completed') = (reply is not null and user_message is not null and completed_at is not null))
);
create index assistant_turn_actor_idx on account_internal.assistant_turns(actor_id);
create index assistant_turn_history_idx on account_internal.assistant_turns(account_id, actor_id, thread_key, completed_at desc, request_id desc)
  where state = 'completed';
create index assistant_turn_expiry_idx on account_internal.assistant_turns(expires_at);

alter table account_internal.assistant_usage_minutes enable row level security;
alter table account_internal.assistant_turns enable row level security;
revoke all on account_internal.assistant_usage_minutes, account_internal.assistant_turns from public, anon, authenticated, service_role;

create function account_internal.assistant_turn_owner(p_account uuid, p_actor uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (select from public.account_memberships m join public.accounts a on a.id = m.account_id
    where m.account_id = p_account and m.user_id = p_actor and m.role = 'owner' and a.versioned_budgets_enabled);
$$;

create function public.begin_assistant_turn(p_account_id uuid, p_actor_id uuid, p_request_id uuid, p_budget_id text,
  p_message text, p_locale text, p_attachment_id uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  previous account_internal.assistant_turns%rowtype;
  started timestamptz;
  bucket timestamptz;
  turn_lease uuid := gen_random_uuid();
  input_hash bytea;
begin
  if not account_internal.assistant_turn_owner(p_account_id, p_actor_id) then return jsonb_build_object('status','forbidden'); end if;
  if p_request_id is null or p_message is null or char_length(p_message) not between 1 and 2000
    or p_locale is null or p_locale not in ('es','en') or (p_budget_id is not null and char_length(p_budget_id) not between 1 and 255)
    then return jsonb_build_object('status','invalid'); end if;
  if p_budget_id is not null and not exists (select from public.budgets b
    where b.account_id = p_account_id and b.id = p_budget_id and b.deleted_at is null)
    then return jsonb_build_object('status','not_found'); end if;
  input_hash := sha256(convert_to(jsonb_build_array(p_budget_id, p_locale, p_message, p_attachment_id)::text, 'UTF8'));
  perform pg_advisory_xact_lock(hashtextextended(p_account_id::text || ':' || p_actor_id::text || ':' || p_request_id::text, 71));
  select * into previous from account_internal.assistant_turns t
    where t.account_id = p_account_id and t.actor_id = p_actor_id and t.request_id = p_request_id for update;
  started := clock_timestamp();
  if found then
    if previous.fingerprint <> input_hash or previous.expires_at <= started then return jsonb_build_object('status','conflict'); end if;
    if previous.state = 'completed' then return jsonb_build_object('status','replay','reply',previous.reply); end if;
    if previous.state = 'running' and previous.lease_until > started then return jsonb_build_object('status','in_progress'); end if;
  end if;

  bucket := date_trunc('minute', started);
  insert into account_internal.assistant_usage_minutes as u (account_id,minute_start,admitted)
  values (p_account_id,bucket,1) on conflict (account_id,minute_start) do update
    set admitted = u.admitted + 1 where u.admitted < 6;
  if not found then return jsonb_build_object('status','limited'); end if;

  insert into account_internal.assistant_turns(account_id,actor_id,request_id,thread_key,fingerprint,document_turn,state,lease,lease_until,
    started_at,usage_minute,expires_at)
  values(p_account_id,p_actor_id,p_request_id,coalesce(p_budget_id,''),input_hash,p_attachment_id is not null,'running',turn_lease,started + interval '60 seconds',
    started,bucket,started + interval '30 days')
  on conflict (account_id,actor_id,request_id) do update
    set state = 'running', lease = excluded.lease, lease_until = excluded.lease_until,
      started_at = excluded.started_at, usage_minute = excluded.usage_minute;
  return jsonb_build_object('status','started','lease',turn_lease);
end;
$$;

create function public.finish_assistant_turn(p_account_id uuid, p_actor_id uuid, p_request_id uuid, p_lease uuid,
  p_budget_id text, p_message text, p_locale text, p_reply jsonb, p_attachment_id uuid default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare previous account_internal.assistant_turns%rowtype;
  finished timestamptz := clock_timestamp();
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return false; end if;
  if p_reply is not null and (jsonb_typeof(p_reply) is distinct from 'object' or p_reply ->> 'status' is distinct from 'ok'
    or jsonb_typeof(p_reply -> 'message') is distinct from 'string' or octet_length(p_reply::text) > 25000) then return false; end if;
  update account_internal.assistant_turns t set
    state = case when p_reply is null then 'failed' else 'completed' end,
    lease = null, lease_until = null,
    completed_at = case when p_reply is not null then finished end,
    user_message = case when p_reply is not null then p_message end, reply = p_reply
  where t.account_id = p_account_id and t.actor_id = p_actor_id and t.request_id = p_request_id
    and t.state = 'running' and t.lease = p_lease and t.lease_until > finished
    and t.fingerprint = sha256(convert_to(jsonb_build_array(p_budget_id,p_locale,p_message,p_attachment_id)::text,'UTF8'))
  returning * into previous;
  if not found then return false; end if;
  update account_internal.assistant_usage_minutes u set
    succeeded = u.succeeded + case when p_reply is not null then 1 else 0 end,
    failed = u.failed + case when p_reply is null then 1 else 0 end,
    latency_ms = u.latency_ms + greatest(0, (extract(epoch from finished - previous.started_at) * 1000)::bigint)
  where u.account_id = p_account_id and u.minute_start = previous.usage_minute;
  return true;
end;
$$;

create function public.read_assistant_turns(p_account_id uuid, p_actor_id uuid, p_budget_id text, p_limit integer default 20,
  p_include_documents boolean default true)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not account_internal.assistant_turn_owner(p_account_id,p_actor_id) then return jsonb_build_object('status','forbidden'); end if;
  if p_budget_id is not null and not exists (select from public.budgets b
    where b.account_id = p_account_id and b.id = p_budget_id and b.deleted_at is null)
    then return jsonb_build_object('status','not_found'); end if;
  return jsonb_build_object('status','ok','turns',coalesce((
    select jsonb_agg(jsonb_build_object('requestId',t.request_id,'message',t.user_message,'reply',t.reply)
      order by t.completed_at, t.request_id)
    from (select request_id, user_message, reply, completed_at from account_internal.assistant_turns
      where account_id = p_account_id and actor_id = p_actor_id and thread_key = coalesce(p_budget_id,'')
        and state = 'completed' and expires_at > now() and (p_include_documents or not document_turn)
      order by completed_at desc, request_id desc limit least(greatest(coalesce(p_limit,20),1),20)) t
  ),'[]'::jsonb));
end;
$$;

-- Fence a slow/reclaimed model turn at the point where it writes. The shared
-- writer still owns membership locking, optimistic versions and its receipt.
create function public.write_assistant_turn_budget(p_account_id uuid, p_actor_id uuid, p_request_id uuid, p_lease uuid,
  p_budget_id text, p_action text, p_expected_version bigint, p_document jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare current_thread text;
begin
  select thread_key into current_thread from account_internal.assistant_turns t
  where t.account_id = p_account_id and t.actor_id = p_actor_id and t.request_id = p_request_id
    and t.state = 'running' and not t.document_turn and t.lease = p_lease for update;
  if not found or not exists (select from account_internal.assistant_turns t where t.account_id = p_account_id
    and t.actor_id = p_actor_id and t.request_id = p_request_id and t.lease_until > clock_timestamp())
    then return jsonb_build_object('status','forbidden'); end if;
  if p_action is null or p_action not in ('create','update') or p_budget_id is null
    or (p_action = 'create' and p_budget_id <> p_request_id::text)
    or (p_action = 'update' and current_thread <> p_budget_id) then return jsonb_build_object('status','invalid'); end if;
  return public.write_budget_version(p_account_id,p_actor_id,'assistant',p_request_id,
    p_budget_id,p_action,p_expected_version,p_document);
end;
$$;

-- Run in short batches as a maintenance job. The audit history of budgets is independent.
create function public.purge_expired_assistant_turns()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare turns_count integer; minutes_count integer;
begin
  delete from account_internal.assistant_turns t where (t.account_id,t.actor_id,t.request_id) in
    (select account_id,actor_id,request_id from account_internal.assistant_turns where expires_at <= now()
      order by expires_at limit 500 for update skip locked);
  get diagnostics turns_count = row_count;
  delete from account_internal.assistant_usage_minutes u where (u.account_id,u.minute_start) in
    (select account_id,minute_start from account_internal.assistant_usage_minutes where minute_start < now() - interval '30 days'
      order by minute_start limit 500 for update skip locked);
  get diagnostics minutes_count = row_count;
  return jsonb_build_object('turns',turns_count,'minutes',minutes_count);
end;
$$;

revoke all on function account_internal.assistant_turn_owner(uuid,uuid) from public, anon, authenticated, service_role;
revoke all on function public.begin_assistant_turn(uuid,uuid,uuid,text,text,text,uuid),
  public.finish_assistant_turn(uuid,uuid,uuid,uuid,text,text,text,jsonb,uuid), public.read_assistant_turns(uuid,uuid,text,integer,boolean),
  public.write_assistant_turn_budget(uuid,uuid,uuid,uuid,text,text,bigint,jsonb),
  public.purge_expired_assistant_turns() from public, anon, authenticated, service_role;
grant execute on function public.begin_assistant_turn(uuid,uuid,uuid,text,text,text,uuid),
  public.finish_assistant_turn(uuid,uuid,uuid,uuid,text,text,text,jsonb,uuid), public.read_assistant_turns(uuid,uuid,text,integer,boolean),
  public.write_assistant_turn_budget(uuid,uuid,uuid,uuid,text,text,bigint,jsonb),
  public.purge_expired_assistant_turns() to service_role;
commit;
