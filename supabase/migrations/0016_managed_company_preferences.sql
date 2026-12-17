begin;

-- Keep the existing Preferences writer authoritative. The assistant receives only one selected field.
create function public.read_managed_company_preference(p_account_id uuid, p_actor_id uuid, p_topic text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  profile jsonb;
  preference text;
  max_chars integer;
begin
  if not account_internal.assistant_turn_owner(p_account_id, p_actor_id) then return jsonb_build_object('status','forbidden'); end if;
  if p_topic is null or p_topic not in ('labor','instructions') then return jsonb_build_object('status','invalid'); end if;
  select c.data into profile from public.company_store c where c.user_id = p_actor_id;
  if p_topic = 'labor' then
    if jsonb_typeof(profile->'hourlyRate') in ('string','number') then preference := profile->>'hourlyRate'; end if;
    max_chars := 2000;
  else
    -- Match the profile's existing legacy normalization without exposing other profile fields.
    preference := concat_ws(E'\n\n',
      case when jsonb_typeof(profile->'instructions') = 'string' then nullif(profile->>'instructions','') end,
      case when jsonb_typeof(profile->'preferredSuppliers') = 'string' and (profile->>'preferredSuppliers') ~ '[^[:space:]]' then profile->>'preferredSuppliers' end,
      case when jsonb_typeof(profile->'preferredSources') = 'string' and (profile->>'preferredSources') ~ '[^[:space:]]' then profile->>'preferredSources' end);
    max_chars := 8000;
  end if;
  if length(preference) > max_chars then return jsonb_build_object('status','too_long'); end if;
  return jsonb_build_object('status','ok','text',case when preference ~ '[^[:space:]]' then preference end);
end $$;

revoke all on function public.read_managed_company_preference(uuid,uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.read_managed_company_preference(uuid,uuid,text) to service_role;
commit;
