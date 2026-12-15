-- Notify only committed versioned writes; never broadcast the audit document.
begin;
set local lock_timeout = '5s';

create policy budget_events_receive on realtime.messages
  for select to authenticated using (
    extension = 'broadcast' and topic = (select realtime.topic()) and exists (
      select 1 from public.account_memberships as membership
      where membership.user_id = (select auth.uid())
        and 'budget-changes:' || membership.account_id::text = (select realtime.topic())
    )
  );

-- Keep this namespace private even if another feature adds broad policies.
create policy budget_events_receive_guard on realtime.messages as restrictive
  for select to authenticated using (
    coalesce(topic, '') not like 'budget-changes:%' or (
      extension = 'broadcast' and topic = (select realtime.topic()) and exists (
        select 1 from public.account_memberships as membership
        where membership.user_id = (select auth.uid())
          and 'budget-changes:' || membership.account_id::text = (select realtime.topic())
      )
    )
  );
create policy budget_events_no_anonymous on realtime.messages as restrictive
  for select to anon using (coalesce(topic, '') not like 'budget-changes:%');
create policy budget_events_send_guard on realtime.messages as restrictive
  for insert to public with check (coalesce(topic, '') not like 'budget-changes:%');

create function account_internal.broadcast_budget_change()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send(
    jsonb_build_object('id', new.budget_id, 'version', new.version),
    'budget_changed', 'budget-changes:' || new.account_id::text, true
  );
  return new;
end;
$$;
revoke all on function account_internal.broadcast_budget_change() from public, anon, authenticated, service_role;

-- A replay returns its existing receipt without inserting another audit row.
create trigger budget_change_broadcast after insert on account_internal.budget_changes
  for each row execute function account_internal.broadcast_budget_change();

commit;
