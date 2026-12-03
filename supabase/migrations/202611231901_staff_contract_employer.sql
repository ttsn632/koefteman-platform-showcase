-- Arbeitsvertrag of the Personalbogen (docs/PERSONALBOGEN.md "Arbeitsvertrag"): the employer's details the contract
-- prints. Name and address of the restaurant come from public.tenants (Einstellungen -> Betrieb); the owner's name
-- (the person who signs as employer, "Inhaber") is not stored anywhere yet, so it gets its own row here.
--
-- * staff_employer_details: one optional row per restaurant with owner_name. Kept out of public.tenants on purpose,
--   because the storefront reads tenant rows anonymously (policy tenants_public_storefront). Closed to every Data API
--   role like staff_records: only the admin Worker reaches it, through the service-role RPCs below.
-- * staff_employer_v1: owners and admins of an active restaurant (staff_record_manager, source 'ai' refused first);
--   the restaurant's name and address and the owner's name. No personnel data, so no staff_record_events row: the view
--   of the employee's values for the contract is logged by staff_record_for_manager_v1 as before.
-- * save_staff_employer_v1: the same callers set or clear (null/empty) the owner's name.
--
-- The contract's new optional clauses (weekend, public holiday, late shift) and the fields it already used live in the
-- encrypted employment envelope of staff_records; they need no column.

create table public.staff_employer_details (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  owner_name text not null check (owner_name = btrim(owner_name) and length(owner_name) between 1 and 100
    and owner_name !~ '[[:cntrl:]]'),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
alter table public.staff_employer_details enable row level security;
revoke all on table public.staff_employer_details from public, anon, authenticated, service_role;
create policy staff_employer_details_select_manager on public.staff_employer_details for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
comment on table public.staff_employer_details is
  'Arbeitsvertrag: the owner''s name the employment contract prints as employer. No Data API access; service-role RPCs only, never for AI.';

create function public.staff_employer_json(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('name', nullif(btrim(t.name), ''), 'ownerName', d.owner_name,
    'addressLine1', nullif(btrim(t.address_line1), ''), 'addressLine2', nullif(btrim(t.address_line2), ''),
    'postalCode', nullif(btrim(t.postal_code), ''), 'city', nullif(btrim(t.city), ''))
  from public.tenants t left join public.staff_employer_details d on d.tenant_id = t.id
  where t.id = p_tenant_id;
$$;
revoke all on function public.staff_employer_json(uuid) from public, anon, authenticated, service_role;

create function public.staff_employer_v1(p_actor_user_id uuid, p_tenant_id uuid, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.staff_record_manager(p_tenant_id, p_actor_user_id, p_source, false);
  return public.staff_employer_json(p_tenant_id);
end $$;

create function public.save_staff_employer_v1(p_actor_user_id uuid, p_tenant_id uuid, p_owner_name text,
  p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_name text := nullif(btrim(coalesce(p_owner_name, '')), ''); begin
  perform public.staff_record_manager(p_tenant_id, p_actor_user_id, p_source, false);
  if v_name is not null and (length(v_name) > 100 or v_name ~ '[[:cntrl:]]') then
    raise exception 'Invalid owner name' using errcode = '22023', hint = 'invalid_owner_name';
  end if;
  if v_name is null then
    delete from public.staff_employer_details where tenant_id = p_tenant_id;
  else
    insert into public.staff_employer_details(tenant_id, owner_name, updated_at, updated_by)
    values (p_tenant_id, v_name, now(), p_actor_user_id)
    on conflict (tenant_id) do update set owner_name = excluded.owner_name, updated_at = now(), updated_by = excluded.updated_by;
  end if;
  return public.staff_employer_json(p_tenant_id);
end $$;

revoke all on function public.staff_employer_v1(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.staff_employer_v1(uuid, uuid, text) to service_role;
revoke all on function public.save_staff_employer_v1(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.save_staff_employer_v1(uuid, uuid, text, text) to service_role;
