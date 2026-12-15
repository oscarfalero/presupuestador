-- Run on a disposable LOCAL database after 0009. All fixtures roll back.
begin;
insert into auth.users (id, email) values
  ('a0000000-0000-4000-8000-000000000072', 'attachment-a@example.test'),
  ('b0000000-0000-4000-8000-000000000072', 'attachment-b@example.test');

do $$
declare
  actor uuid := 'a0000000-0000-4000-8000-000000000072';
  outsider uuid := 'b0000000-0000-4000-8000-000000000072';
  account uuid := (select account_id from public.account_memberships where user_id = actor);
  other_account uuid := (select account_id from public.account_memberships where user_id = outsider);
  operation uuid := '72000000-0000-4000-8000-000000000001';
  fingerprint text := repeat('a',64);
  job jsonb;
  job_id uuid;
  claim jsonb;
  first_lease uuid;
  second_lease uuid;
  third_lease uuid;
begin
  perform account_internal.cutover_budget_account(account);
  perform account_internal.cutover_budget_account(other_account);
  if public.reserve_assistant_attachment(account, outsider, operation, 'medicion.pdf','pdf',100,fingerprint) ->> 'status'
    is distinct from 'forbidden' then raise exception 'Wrong account cannot reserve an original'; end if;
  job := public.reserve_assistant_attachment(account, actor, operation, 'medicion.pdf','pdf',100,fingerprint);
  job_id := (job ->> 'id')::uuid;
  if job ->> 'status' is distinct from 'uploading' or job ->> 'path' is distinct from (account::text || '/' || actor::text || '/' || job_id::text || '.pdf')
    or public.reserve_assistant_attachment(account, actor, operation, 'medicion.pdf','pdf',100,fingerprint) is distinct from job
    or public.reserve_assistant_attachment(account, actor, operation, 'medicion.pdf','pdf',100,repeat('b',64)) ->> 'status' is distinct from 'conflict' then
    raise exception 'Upload reservation must be idempotent and bound to the exact content';
  end if;
  if public.seal_assistant_attachment(account, actor, job_id) ->> 'status' is distinct from 'missing_object'
    or public.claim_assistant_attachment() is not null then raise exception 'An unsealed upload must not be runnable'; end if;
  if public.read_assistant_attachment(other_account, outsider, job_id) ->> 'status' is distinct from 'not_found'
    or public.read_assistant_attachment(account, actor, job_id) ? 'path' then raise exception 'Polling must not expose another account or an object path'; end if;

  -- Simulate metadata written by Storage. The HTTP upload is checked separately.
  insert into storage.objects(bucket_id,name,metadata) values ('assistant-attachments',job ->> 'path','{"size":100}');
  if public.seal_assistant_attachment(account, actor, job_id) ->> 'status' is distinct from 'queued'
    or public.seal_assistant_attachment(account, actor, job_id) ->> 'status' is distinct from 'queued' then
    raise exception 'The same uploaded original may be sealed twice but queued once';
  end if;

  claim := public.claim_assistant_attachment();
  first_lease := (claim ->> 'lease')::uuid;
  if claim ->> 'attempt' is distinct from '1' or claim ->> 'id' is distinct from job_id::text
    or public.claim_assistant_attachment() is not null then raise exception 'One claim per active lease'; end if;
  if public.finish_assistant_attachment(job_id, first_lease, 'retry','temporary',null) is distinct from 'retry'
    or public.claim_assistant_attachment() is not null then raise exception 'A temporary error must delay the retry'; end if;
  update account_internal.attachment_jobs set run_after = now() - interval '1 second' where id = job_id;
  claim := public.claim_assistant_attachment();
  second_lease := (claim ->> 'lease')::uuid;
  if claim ->> 'attempt' is distinct from '2' or second_lease = first_lease
    or public.finish_assistant_attachment(job_id, first_lease, 'ok',null,'{}') is distinct from 'stale_lease' then
    raise exception 'A stale worker must not be able to publish';
  end if;
  update account_internal.attachment_jobs set run_after = now() - interval '1 second' where id = job_id;
  claim := public.claim_assistant_attachment();
  third_lease := (claim ->> 'lease')::uuid;
  if claim ->> 'attempt' is distinct from '3' or third_lease = second_lease
    or public.finish_assistant_attachment(job_id, third_lease, 'retry','temporary',null) is distinct from 'failed'
    or public.read_assistant_attachment(account, actor, job_id) ->> 'errorCode' is distinct from 'temporary'
    or public.claim_assistant_attachment() is not null then raise exception 'Retries must terminate in an observable failure'; end if;
  job := public.reserve_assistant_attachment(account, actor, gen_random_uuid(), 'texto.pdf','pdf',100,fingerprint);
  job_id := (job ->> 'id')::uuid;
  insert into storage.objects(bucket_id,name,metadata) values ('assistant-attachments',job ->> 'path','{"size":100}');
  perform public.seal_assistant_attachment(account, actor, job_id);
  claim := public.claim_assistant_attachment();
  if public.finish_assistant_attachment(job_id, (claim ->> 'lease')::uuid, 'ok',null,
    '{"kind":"pdf","pages":[{"page":2,"text":"Medición ficticia"}]}') is distinct from 'completed' then
    raise exception 'Could not publish extracted evidence for the current lease';
  end if;
  if public.read_assistant_attachment(account, actor, job_id) ? 'evidence'
    or public.read_assistant_attachment(account, actor, job_id, true) #>> '{evidence,pages,0,page}' is distinct from '2'
    or public.read_assistant_attachment(other_account, outsider, job_id, true) ->> 'status' is distinct from 'not_found' then
    raise exception 'Completed evidence must be explicitly requested and confined to the original actor';
  end if;
  if has_function_privilege('authenticated','public.claim_assistant_attachment()','execute')
    or has_table_privilege('authenticated','account_internal.attachment_jobs','select,update') then
    raise exception 'Browser roles must not bypass the job boundary';
  end if;
end $$;
rollback;
