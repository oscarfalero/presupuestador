-- Private originals and an idempotent, leased queue; no extractor or budget writer here.
begin;
set local lock_timeout = '5s';
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('assistant-attachments', 'assistant-attachments', false, 2500000,
  array['application/pdf','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']);

-- Only the server uses Storage for this bucket. A broad policy in another
-- feature must not make these originals listable or writable by a browser.
create policy assistant_attachments_server_only on storage.objects as restrictive
  for all to anon, authenticated using (bucket_id <> 'assistant-attachments')
  with check (bucket_id <> 'assistant-attachments');
create policy assistant_attachment_bucket_server_only on storage.buckets as restrictive
  for all to anon, authenticated using (id <> 'assistant-attachments')
  with check (id <> 'assistant-attachments');

create table account_internal.attachment_jobs (
  id uuid primary key default gen_random_uuid(),
  account_id uuid not null references public.accounts(id) on delete cascade,
  actor_id uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  filename text not null check (char_length(filename) between 1 and 160),
  kind text not null check (kind in ('pdf','xlsx')),
  size_bytes integer not null check (size_bytes between 1 and 2500000),
  digest text not null check (digest ~ '^[0-9a-f]{64}$'),
  status text not null default 'uploading' check (status in ('uploading','queued','processing','retry','completed','failed')),
  attempts integer not null default 0 check (attempts between 0 and 3),
  run_after timestamptz not null default now(),
  lease_token uuid,
  error_code text check (error_code in ('no_text','unsupported','corrupt','temporary','timeout')),
  extracted jsonb,
  created_at timestamptz not null default now(),
  unique (account_id, actor_id, request_id),
  check ((status = 'processing') = (lease_token is not null)),
  check ((status = 'completed') = (extracted is not null))
);
create index attachment_jobs_actor_idx on account_internal.attachment_jobs(actor_id);
create index attachment_jobs_runnable_idx on account_internal.attachment_jobs(run_after, id)
  where status in ('queued','retry','processing');
alter table account_internal.attachment_jobs enable row level security;
revoke all on account_internal.attachment_jobs from public, anon, authenticated, service_role;

create function account_internal.attachment_owner(p_account uuid, p_actor uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (select from public.account_memberships m join public.accounts a on a.id = m.account_id
    where m.account_id = p_account and m.user_id = p_actor and m.role = 'owner' and a.versioned_budgets_enabled);
$$;

create function account_internal.attachment_path(p_job account_internal.attachment_jobs)
returns text language sql immutable set search_path = '' as $$
  select p_job.account_id::text || '/' || p_job.actor_id::text || '/' || p_job.id::text || '.' || p_job.kind;
$$;

create function public.reserve_assistant_attachment(p_account_id uuid, p_actor_id uuid, p_request_id uuid,
  p_filename text, p_kind text, p_size_bytes integer, p_digest text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  job account_internal.attachment_jobs%rowtype;
begin
  if not account_internal.attachment_owner(p_account_id, p_actor_id) then return jsonb_build_object('status','forbidden'); end if;
  if p_request_id is null or p_filename is null or char_length(p_filename) not between 1 and 160
    or p_filename ~ '[[:cntrl:]/]' or strpos(p_filename, chr(92)) > 0
    or p_kind is null or p_kind not in ('pdf','xlsx') or p_size_bytes is null or p_size_bytes not between 1 and 2500000
    or p_digest is null or p_digest !~ '^[0-9a-f]{64}$' then return jsonb_build_object('status','invalid'); end if;

  insert into account_internal.attachment_jobs(account_id, actor_id, request_id, filename, kind, size_bytes, digest)
  values (p_account_id, p_actor_id, p_request_id, p_filename, p_kind, p_size_bytes, p_digest)
  on conflict (account_id, actor_id, request_id) do nothing;
  select * into strict job from account_internal.attachment_jobs
  where account_id = p_account_id and actor_id = p_actor_id and request_id = p_request_id;
  if (job.kind, job.size_bytes, job.digest) is distinct from (p_kind, p_size_bytes, p_digest) then
    return jsonb_build_object('status','conflict');
  end if;
  return jsonb_build_object('status',job.status,'id',job.id,'path',account_internal.attachment_path(job));
end;
$$;

create function public.seal_assistant_attachment(p_account_id uuid, p_actor_id uuid, p_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  job account_internal.attachment_jobs%rowtype;
begin
  if not account_internal.attachment_owner(p_account_id, p_actor_id) then return jsonb_build_object('status','forbidden'); end if;
  select * into job from account_internal.attachment_jobs where id = p_id and account_id = p_account_id and actor_id = p_actor_id for update;
  if not found then return jsonb_build_object('status','not_found'); end if;
  if job.status <> 'uploading' then return jsonb_build_object('status',job.status,'id',job.id); end if;
  if not exists (select from storage.objects where bucket_id = 'assistant-attachments'
    and name = account_internal.attachment_path(job) and metadata ->> 'size' = job.size_bytes::text) then
    return jsonb_build_object('status','missing_object');
  end if;
  update account_internal.attachment_jobs set status = 'queued', run_after = now() where id = job.id;
  return jsonb_build_object('status','queued','id',job.id);
end;
$$;

create function public.read_assistant_attachment(p_account_id uuid, p_actor_id uuid, p_id uuid, p_include_evidence boolean default false)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce((select jsonb_build_object('status',j.status,'id',j.id,'filename',j.filename,
    'kind',j.kind,'errorCode',j.error_code) || case when p_include_evidence and j.status = 'completed'
      then jsonb_build_object('evidence',j.extracted) else '{}'::jsonb end from account_internal.attachment_jobs j
    where j.id = p_id and j.account_id = p_account_id and j.actor_id = p_actor_id
      and account_internal.attachment_owner(p_account_id,p_actor_id)), jsonb_build_object('status','not_found'));
$$;

-- Claim a single job without doing any parsing or network I/O in the transaction.
-- run_after is the retry time or, while processing, the lease deadline.
create function public.claim_assistant_attachment()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare job account_internal.attachment_jobs%rowtype;
begin
  update account_internal.attachment_jobs j set status = 'failed', lease_token = null, error_code = 'timeout'
  where j.id in (select expired.id from account_internal.attachment_jobs expired
    where expired.status = 'processing' and expired.attempts = 3 and expired.run_after <= now()
    order by expired.run_after limit 32 for update skip locked);
  update account_internal.attachment_jobs j
  set status = 'processing', attempts = j.attempts + 1, lease_token = gen_random_uuid(), run_after = now() + interval '2 minutes'
  where j.id = (select candidate.id from account_internal.attachment_jobs candidate
    where candidate.status in ('queued','retry','processing') and candidate.attempts < 3 and candidate.run_after <= now()
      and account_internal.attachment_owner(candidate.account_id, candidate.actor_id)
    order by candidate.run_after, candidate.id limit 1 for update skip locked)
  returning * into job;
  if not found then return null; end if;
  return jsonb_build_object('id',job.id,'lease',job.lease_token,'path',account_internal.attachment_path(job),
    'kind',job.kind,'digest',job.digest,'sizeBytes',job.size_bytes,'attempt',job.attempts);
end;
$$;

create function public.finish_assistant_attachment(p_id uuid, p_lease uuid, p_outcome text, p_code text, p_extracted jsonb)
returns text language plpgsql security definer set search_path = '' as $$
declare saved text;
begin
  if p_outcome is null or p_outcome not in ('ok','retry','reject') then return 'invalid'; end if;
  if p_outcome = 'ok' then
    if p_code is not null or jsonb_typeof(p_extracted) is distinct from 'object'
      or octet_length(p_extracted::text) > 500000 then return 'invalid'; end if;
  elsif p_extracted is not null or p_code is null
    or (p_outcome = 'retry' and p_code not in ('temporary','timeout'))
    or (p_outcome = 'reject' and p_code not in ('no_text','unsupported','corrupt')) then
    return 'invalid';
  end if;
  update account_internal.attachment_jobs j set
    status = case when p_outcome = 'ok' then 'completed' when p_outcome = 'retry' and j.attempts < 3 then 'retry' else 'failed' end,
    lease_token = null, error_code = p_code, extracted = p_extracted,
    run_after = now() + (j.attempts * interval '10 seconds')
  where j.id = p_id and j.status = 'processing' and j.lease_token = p_lease and j.run_after > now()
    and account_internal.attachment_owner(j.account_id, j.actor_id)
  returning j.status into saved;
  return coalesce(saved,'stale_lease');
end;
$$;

revoke all on function account_internal.attachment_owner(uuid,uuid), account_internal.attachment_path(account_internal.attachment_jobs)
  from public, anon, authenticated, service_role;
revoke all on function public.reserve_assistant_attachment(uuid,uuid,uuid,text,text,integer,text),
  public.seal_assistant_attachment(uuid,uuid,uuid), public.read_assistant_attachment(uuid,uuid,uuid,boolean),
  public.claim_assistant_attachment(), public.finish_assistant_attachment(uuid,uuid,text,text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.reserve_assistant_attachment(uuid,uuid,uuid,text,text,integer,text),
  public.seal_assistant_attachment(uuid,uuid,uuid), public.read_assistant_attachment(uuid,uuid,uuid,boolean),
  public.claim_assistant_attachment(), public.finish_assistant_attachment(uuid,uuid,text,text,jsonb) to service_role;
commit;
