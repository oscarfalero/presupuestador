-- The fixed-catalog tool is retired. Keep existing receipts and their retention job.
begin;
set local lock_timeout = '5s';

drop function public.claim_managed_price_lookup(uuid, uuid, uuid, uuid, text, text, text) restrict;
drop function public.finish_managed_price_lookup(uuid, uuid, uuid, text, text, uuid, jsonb) restrict;
drop function public.read_managed_price_evidence(uuid, uuid, uuid, text) restrict;

commit;
