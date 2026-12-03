-- DEV-011 D-13: delivery settings (on/off, zones, fees, minimums, postal codes) are saved in one transaction.
-- The admin UI used to write them with ~2 + 3 x zones separate PostgREST requests. For each zone it deleted the
-- zone's postal codes and inserted the new list, so moving a postal code into an earlier zone hit the primary key
-- (tenant_id, postal_code) on insert after the delete had already committed: that zone was left with 0 postal codes
-- and every delivery to it was refused as "outside the delivery area". Any network failure mid-save did the same.
-- save_delivery_settings_v1 now replaces a tenant's whole delivery configuration at once: it validates the payload
-- first (zone names, fee/minimum amounts, postal code format, a postal code in one zone only, every active zone has
-- postal codes, delivery switched on only with an active zone), then writes, and any error leaves the previous
-- configuration untouched. Owners and admins of an active tenant only (role model A), audited in
-- tenant_admin_audit_events. The admin UI and API/AI callers with a member's token use the same RPC; direct member
-- writes on the three tables are revoked so the audit cannot be bypassed and no partial save is possible.

-- Current configuration of a tenant, the shape save_delivery_settings_v1 accepts and returns. No row in
-- tenant_delivery_settings means delivery is off (create_public_order_v1 refuses it).
create function public.delivery_settings_snapshot(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'is_enabled', coalesce((select s.is_enabled from public.tenant_delivery_settings s where s.tenant_id = p_tenant_id), false),
    'zones', coalesce((select jsonb_agg(jsonb_build_object(
        'id', z.id, 'name', z.name, 'delivery_fee_cents', z.delivery_fee_cents, 'minimum_order_cents', z.minimum_order_cents,
        'is_active', z.is_active, 'sort_order', z.sort_order,
        'postal_codes', coalesce((select jsonb_agg(p.postal_code order by p.postal_code) from public.tenant_delivery_zone_postal_codes p
                                  where p.zone_id = z.id and p.tenant_id = z.tenant_id), '[]'::jsonb))
      order by z.sort_order, z.created_at, z.id)
      from public.tenant_delivery_zones z where z.tenant_id = p_tenant_id), '[]'::jsonb));
$$;
revoke all on function public.delivery_settings_snapshot(uuid) from public, anon, authenticated;

-- Validation error of save_delivery_settings_v1: errcode 22023, an English message, and a JSON detail
-- {"reason", "zone" (1-based position in the payload), "postal_code", "other_zone"} that clients map to their texts.
create function public.raise_delivery_settings_invalid(p_reason text, p_message text, p_zone integer default null,
  p_postal_code text default null, p_other_zone integer default null) returns void
language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception '%', p_message using errcode = '22023', detail = jsonb_strip_nulls(jsonb_build_object(
    'reason', p_reason, 'zone', p_zone, 'postal_code', p_postal_code, 'other_zone', p_other_zone))::text;
end $$;
revoke all on function public.raise_delivery_settings_invalid(text, text, integer, text, integer) from public, anon, authenticated;

-- The one form in which postal codes are stored and compared: trimmed, inner whitespace collapsed to one space,
-- upper case ("w1d  3qf" -> "W1D 3QF"). save_delivery_settings_v1 stores it; create_public_order_v1 compares it.
create function public.normalize_postal_code(p_postal_code text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select upper(btrim(regexp_replace(p_postal_code, '\s+', ' ', 'g')));
$$;
revoke all on function public.normalize_postal_code(text) from public, anon, authenticated;

-- Any member reads the configuration (members already read the tables through RLS).
create function public.get_delivery_settings_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_tenant_member(p_tenant_id) then
    raise exception 'Not a member of this restaurant' using errcode = '42501';
  end if;
  return public.delivery_settings_snapshot(p_tenant_id);
end $$;

-- p_settings: {"is_enabled": bool, "zones": [{"id": uuid (optional, new zone without), "name": text,
--   "delivery_fee_cents": int, "minimum_order_cents": int, "is_active": bool (default true), "postal_codes": [text]}]}
-- The zone order in the array is the display order. Zones of the tenant missing from the array are deleted.
-- Amounts are non-negative whole minor currency units; their size is the tenant's pricing decision, bounded only by
-- the integer columns. The zone and postal code counts are platform abuse limits. Postal codes are normalized
-- (normalize_postal_code, as the checkout compares them) and may hold letters, digits, spaces and hyphens, so
-- non-German formats work too; "AB1" and "ab1" are the same postal code.
create function public.save_delivery_settings_v1(p_tenant_id uuid, p_settings jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  c_max_zones constant integer := 50; c_max_codes constant integer := 1000; c_max_code_length constant integer := 16;
  v_uid uuid := auth.uid(); v_role public.user_role; v_enabled boolean; v_zone jsonb; v_pos integer := 0;
  v_id uuid; v_ids uuid[] := '{}'; v_name text; v_fee integer; v_minimum integer; v_active boolean;
  v_code_value jsonb; v_code text; v_codes text[]; v_owner jsonb := '{}'; v_zones jsonb := '[]'; v_any_active boolean := false;
  v_prev jsonb; v_next jsonb;
begin
  v_role := public.tenant_manager_role(p_tenant_id, v_uid, p_source);

  if p_settings is null or jsonb_typeof(p_settings) <> 'object' or jsonb_typeof(p_settings->'is_enabled') is distinct from 'boolean'
     or jsonb_typeof(p_settings->'zones') is distinct from 'array' then
    perform public.raise_delivery_settings_invalid('invalid_payload', 'Settings need a boolean is_enabled and a zones array');
  end if;
  v_enabled := (p_settings->>'is_enabled')::boolean;
  if jsonb_array_length(p_settings->'zones') > c_max_zones then
    perform public.raise_delivery_settings_invalid('too_many_zones', format('At most %s delivery zones are allowed', c_max_zones));
  end if;

  for v_zone in select value from jsonb_array_elements(p_settings->'zones') loop
    v_pos := v_pos + 1;
    if jsonb_typeof(v_zone) <> 'object' then
      perform public.raise_delivery_settings_invalid('invalid_zone', format('Zone %s is not an object', v_pos), v_pos);
    end if;

    if v_zone->'id' is null or v_zone->'id' = 'null'::jsonb then
      v_id := gen_random_uuid();
    elsif jsonb_typeof(v_zone->'id') <> 'string' or (v_zone->>'id') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
      perform public.raise_delivery_settings_invalid('invalid_zone_id', format('Zone %s has an invalid id', v_pos), v_pos);
    else
      v_id := (v_zone->>'id')::uuid;
      if v_id = any(v_ids) or exists(select 1 from public.tenant_delivery_zones where id = v_id and tenant_id <> p_tenant_id) then
        perform public.raise_delivery_settings_invalid('invalid_zone_id', format('Zone %s has an invalid id', v_pos), v_pos);
      end if;
    end if;
    v_ids := v_ids || v_id;

    v_name := btrim(case when jsonb_typeof(v_zone->'name') = 'string' then v_zone->>'name' else '' end);
    if v_name = '' then
      perform public.raise_delivery_settings_invalid('missing_name', format('Zone %s needs a name', v_pos), v_pos);
    elsif char_length(v_name) > 100 then
      perform public.raise_delivery_settings_invalid('name_too_long', format('Zone %s name is longer than 100 characters', v_pos), v_pos);
    end if;

    if jsonb_typeof(v_zone->'delivery_fee_cents') is distinct from 'number' or (v_zone->>'delivery_fee_cents') !~ '^[0-9]+$'
       or (v_zone->>'delivery_fee_cents')::numeric > 2147483647 then
      perform public.raise_delivery_settings_invalid('invalid_fee',
        format('Zone %s delivery fee must be a non-negative whole amount of minor units', v_pos), v_pos);
    end if;
    v_fee := (v_zone->>'delivery_fee_cents')::integer;
    if jsonb_typeof(v_zone->'minimum_order_cents') is distinct from 'number' or (v_zone->>'minimum_order_cents') !~ '^[0-9]+$'
       or (v_zone->>'minimum_order_cents')::numeric > 2147483647 then
      perform public.raise_delivery_settings_invalid('invalid_minimum',
        format('Zone %s minimum order value must be a non-negative whole amount of minor units', v_pos), v_pos);
    end if;
    v_minimum := (v_zone->>'minimum_order_cents')::integer;

    if v_zone->'is_active' is null then v_active := true;
    elsif jsonb_typeof(v_zone->'is_active') <> 'boolean' then
      perform public.raise_delivery_settings_invalid('invalid_active', format('Zone %s is_active must be a boolean', v_pos), v_pos);
    else v_active := (v_zone->>'is_active')::boolean;
    end if;

    if jsonb_typeof(v_zone->'postal_codes') is distinct from 'array' then
      perform public.raise_delivery_settings_invalid('invalid_postal_codes', format('Zone %s postal_codes must be an array', v_pos), v_pos);
    end if;
    v_codes := '{}';
    for v_code_value in select value from jsonb_array_elements(v_zone->'postal_codes') loop
      v_code := public.normalize_postal_code(case when jsonb_typeof(v_code_value) = 'string' then v_code_value #>> '{}' else '' end);
      if v_code !~ '^[0-9A-Z]([0-9A-Z -]*[0-9A-Z])?$' or char_length(v_code) > c_max_code_length then
        perform public.raise_delivery_settings_invalid('invalid_postal_code',
          format('Zone %s has an invalid postal code %s (letters, digits, spaces and hyphens, at most %s characters)',
            v_pos, coalesce(nullif(v_code, ''), '(empty)'), c_max_code_length), v_pos, nullif(v_code, ''));
      end if;
      continue when v_code = any(v_codes);
      if v_owner ? v_code then
        perform public.raise_delivery_settings_invalid('duplicate_postal_code',
          format('Postal code %s is in zone %s and zone %s; a postal code belongs to one zone only', v_code, v_owner->>v_code, v_pos),
          v_pos, v_code, (v_owner->>v_code)::integer);
      end if;
      v_owner := v_owner || jsonb_build_object(v_code, v_pos);
      v_codes := v_codes || v_code;
    end loop;
    if cardinality(v_codes) > c_max_codes then
      perform public.raise_delivery_settings_invalid('too_many_postal_codes', format('Zone %s has more than %s postal codes', v_pos, c_max_codes), v_pos);
    end if;
    if v_active and cardinality(v_codes) = 0 then
      perform public.raise_delivery_settings_invalid('empty_active_zone', format('Active zone %s needs at least one postal code', v_pos), v_pos);
    end if;
    v_any_active := v_any_active or v_active;

    v_zones := v_zones || jsonb_build_array(jsonb_build_object('id', v_id, 'name', v_name, 'delivery_fee_cents', v_fee,
      'minimum_order_cents', v_minimum, 'is_active', v_active, 'sort_order', v_pos - 1, 'postal_codes', to_jsonb(v_codes)));
  end loop;
  if v_enabled and not v_any_active then
    perform public.raise_delivery_settings_invalid('no_active_zone', 'Delivery is switched on but no zone is active');
  end if;

  -- Serialize concurrent saves per tenant so each audit row records the configuration it replaced.
  perform pg_advisory_xact_lock(hashtextextended('tenant_delivery_settings:' || p_tenant_id::text, 0));
  v_prev := public.delivery_settings_snapshot(p_tenant_id);

  insert into public.tenant_delivery_settings(tenant_id, is_enabled, updated_at) values (p_tenant_id, v_enabled, now())
  on conflict (tenant_id) do update set is_enabled = excluded.is_enabled, updated_at = excluded.updated_at
    where public.tenant_delivery_settings.is_enabled is distinct from excluded.is_enabled;
  -- All postal codes go first, so a code can move between zones in any direction.
  delete from public.tenant_delivery_zone_postal_codes where tenant_id = p_tenant_id;
  delete from public.tenant_delivery_zones where tenant_id = p_tenant_id and id <> all(v_ids);
  insert into public.tenant_delivery_zones(id, tenant_id, name, delivery_fee_cents, minimum_order_cents, sort_order, is_active)
  select (z->>'id')::uuid, p_tenant_id, z->>'name', (z->>'delivery_fee_cents')::integer, (z->>'minimum_order_cents')::integer,
         (z->>'sort_order')::integer, (z->>'is_active')::boolean
  from jsonb_array_elements(v_zones) z
  on conflict (id) do update set name = excluded.name, delivery_fee_cents = excluded.delivery_fee_cents,
    minimum_order_cents = excluded.minimum_order_cents, sort_order = excluded.sort_order, is_active = excluded.is_active, updated_at = now()
    where public.tenant_delivery_zones.tenant_id = excluded.tenant_id
      and (public.tenant_delivery_zones.name, public.tenant_delivery_zones.delivery_fee_cents, public.tenant_delivery_zones.minimum_order_cents,
           public.tenant_delivery_zones.sort_order, public.tenant_delivery_zones.is_active)
          is distinct from (excluded.name, excluded.delivery_fee_cents, excluded.minimum_order_cents, excluded.sort_order, excluded.is_active);
  insert into public.tenant_delivery_zone_postal_codes(zone_id, tenant_id, postal_code)
  select (z->>'id')::uuid, p_tenant_id, c from jsonb_array_elements(v_zones) z, jsonb_array_elements_text(z->'postal_codes') c;

  v_next := public.delivery_settings_snapshot(p_tenant_id);
  if v_next is distinct from v_prev then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, v_uid, v_role, p_source, 'delivery_settings.saved', 'delivery', v_prev, v_next);
  end if;
  return v_next;
end $$;

revoke all on function public.get_delivery_settings_v1(uuid) from public, anon;
revoke all on function public.save_delivery_settings_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.get_delivery_settings_v1(uuid) to authenticated;
grant execute on function public.save_delivery_settings_v1(uuid, jsonb, text) to authenticated;

-- The RPC is the only write path. Members and the storefront keep reading through the existing select policies.
drop policy tenant_delivery_settings_manager_insert on public.tenant_delivery_settings;
drop policy tenant_delivery_settings_manager_update on public.tenant_delivery_settings;
drop policy tenant_delivery_settings_manager_delete on public.tenant_delivery_settings;
drop policy tenant_delivery_zones_manager_insert on public.tenant_delivery_zones;
drop policy tenant_delivery_zones_manager_update on public.tenant_delivery_zones;
drop policy tenant_delivery_zones_manager_delete on public.tenant_delivery_zones;
drop policy tenant_delivery_zone_postal_codes_manager_insert on public.tenant_delivery_zone_postal_codes;
drop policy tenant_delivery_zone_postal_codes_manager_update on public.tenant_delivery_zone_postal_codes;
drop policy tenant_delivery_zone_postal_codes_manager_delete on public.tenant_delivery_zone_postal_codes;
revoke insert, update, delete, truncate on public.tenant_delivery_settings, public.tenant_delivery_zones,
  public.tenant_delivery_zone_postal_codes from anon, authenticated;

-- Checkout looks the customer's postal code up in the same normalized form ("w1d 3qf" finds "W1D 3QF"), on both
-- sides so codes stored before this migration match too. Otherwise unchanged from 202609290001 (search_path as set
-- by 202610101704; the grants revoked by 202610100199 are kept by CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION public.create_public_order_v1(p_tenant_id uuid, p_customer jsonb, p_order_type text, p_payment_method payment_method, p_notes text, p_delivery_address jsonb, p_items jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
 v_order_id uuid; v_customer_id uuid; v_customer_name text:=nullif(trim(coalesce(p_customer->>'name','')),''); v_customer_email text:=nullif(trim(coalesce(p_customer->>'email','')),''); v_customer_phone text:=nullif(trim(coalesce(p_customer->>'phone','')),''); v_subtotal integer:=0; v_delivery_fee integer:=0; v_delivery_settings record; v_delivery_zone record; v_postal_code text; v_line jsonb; v_product record; v_quantity integer; v_option_ids uuid[]; v_option_count integer; v_option_total integer; v_options_snapshot jsonb; v_unit_total integer; v_auth_user uuid:=auth.uid();
begin
 if not exists(select 1 from tenants where id=p_tenant_id and is_active=true) then raise exception 'Restaurant is not available'; end if;
 if not public.tenant_is_open(p_tenant_id,now()) then raise exception 'Restaurant is currently closed'; end if;
 if v_customer_name is null or v_customer_email is null or v_customer_phone is null then raise exception 'Name, email and phone are required'; end if;
 if p_order_type not in('pickup','delivery') then raise exception 'Invalid order type'; end if;
 if p_order_type='delivery' and (p_delivery_address is null or coalesce(p_delivery_address->>'address_line1','')='' or coalesce(p_delivery_address->>'postal_code','')='' or coalesce(p_delivery_address->>'city','')='') then raise exception 'Delivery address is required'; end if;
 if p_order_type='delivery' and p_payment_method='cash' and v_auth_user is null then raise exception 'Cash on delivery requires a customer account'; end if;
 if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)=0 then raise exception 'Cart is empty'; end if;
 if v_auth_user is not null then insert into customers(tenant_id,auth_user_id,name,email,phone,referral_code) values(p_tenant_id,v_auth_user,v_customer_name,v_customer_email,v_customer_phone,upper(substr(replace(gen_random_uuid()::text,'-',''),1,10))) on conflict(tenant_id,auth_user_id) where auth_user_id is not null do update set name=excluded.name,email=excluded.email,phone=excluded.phone,updated_at=now() returning id into v_customer_id; end if;
 insert into orders(tenant_id,customer_id,customer_name,customer_email,customer_phone,delivery_address,order_type,status,payment_method,payment_status,subtotal_cents,delivery_fee_cents,discount_cents,total_cents,notes) values(p_tenant_id,v_customer_id,v_customer_name,v_customer_email,v_customer_phone,case when p_order_type='delivery' then p_delivery_address else null end,p_order_type,'new',p_payment_method,'pending',0,0,0,0,nullif(trim(coalesce(p_notes,'')),'')) returning id into v_order_id;
 for v_line in select value from jsonb_array_elements(p_items) loop
  v_quantity:=greatest(1,least(99,coalesce((v_line->>'quantity')::integer,1)));
  select p.id,p.name,coalesce(p.selling_price_gross_cents,p.price_cents) unit_price into v_product from products p where p.id=(v_line->>'product_id')::uuid and p.tenant_id=p_tenant_id and p.is_available=true; if not found then raise exception 'A product is no longer available'; end if;
  select coalesce(array_agg(value::uuid),array[]::uuid[]) into v_option_ids from jsonb_array_elements_text(coalesce(v_line->'option_ids','[]'::jsonb));
  select count(*),coalesce(sum(priced.charge_cents),0),coalesce(jsonb_agg(jsonb_build_object('id',priced.id,'name',priced.name,'group_id',priced.group_id,'price_delta_cents',priced.charge_cents) order by priced.group_sort,priced.selection_pos,priced.item_sort,priced.name),'[]'::jsonb) into v_option_count,v_option_total,v_options_snapshot from (select i.id,i.name,i.group_id,i.sort_order item_sort,g.sort_order group_sort,sel_id.selection_pos,case when sel.group_position<=coalesce(g.free_selection_count,0) then 0 when not coalesce(g.charge_additional_from_product,true) then 0 when i.linked_product_id is not null then coalesce(lp.selling_price_gross_cents,lp.price_cents,i.price_delta_cents) else i.price_delta_cents end charge_cents from unnest(v_option_ids) with ordinality sel_id(id,selection_pos) join product_option_group_items i on i.id=sel_id.id and i.tenant_id=p_tenant_id and i.is_active=true join product_option_groups g on g.id=i.group_id and g.tenant_id=p_tenant_id and g.is_active=true join product_option_group_products gp on gp.group_id=g.id and gp.tenant_id=p_tenant_id and gp.product_id=v_product.id left join products lp on lp.id=i.linked_product_id and lp.tenant_id=p_tenant_id cross join lateral (select count(*)::integer group_position from unnest(v_option_ids) with ordinality prior(id,pos) join product_option_group_items pi on pi.id=prior.id where pi.group_id=i.group_id and prior.pos<=sel_id.selection_pos) sel) priced;
  if v_option_count<>coalesce(array_length(v_option_ids,1),0) then raise exception 'Invalid product option'; end if;
  if exists(select 1 from product_option_group_products gp join product_option_groups g on g.id=gp.group_id where gp.tenant_id=p_tenant_id and gp.product_id=v_product.id and g.is_active=true and ((select count(*) from product_option_group_items i where i.group_id=g.id and i.id=any(v_option_ids))<case when g.is_required then greatest(1,g.min_selections) else g.min_selections end or (g.max_selections is not null and (select count(*) from product_option_group_items i where i.group_id=g.id and i.id=any(v_option_ids))>g.max_selections))) then raise exception 'Product option requirements are not satisfied'; end if;
  v_unit_total:=v_product.unit_price+v_option_total; v_subtotal:=v_subtotal+(v_unit_total*v_quantity);
  insert into order_items(tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,options,line_total_cents,preparation_note) values(p_tenant_id,v_order_id,v_product.id,v_product.name,v_unit_total,v_quantity,v_options_snapshot,v_unit_total*v_quantity,nullif(trim(coalesce(v_line->>'preparation_note','')),''));
 end loop;
 if p_order_type='delivery' then
  select * into v_delivery_settings from tenant_delivery_settings where tenant_id=p_tenant_id;
  if not found or not v_delivery_settings.is_enabled then raise exception 'Delivery is currently unavailable'; end if;
  v_postal_code:=public.normalize_postal_code(p_delivery_address->>'postal_code');
  select z.* into v_delivery_zone from tenant_delivery_zones z join tenant_delivery_zone_postal_codes zp on zp.zone_id=z.id and zp.tenant_id=z.tenant_id where z.tenant_id=p_tenant_id and z.is_active=true and public.normalize_postal_code(zp.postal_code)=v_postal_code limit 1;
  if not found then raise exception 'Delivery address is outside the delivery area'; end if;
  if v_subtotal<v_delivery_zone.minimum_order_cents then raise exception 'Minimum order value for delivery is not reached'; end if;
  v_delivery_fee:=v_delivery_zone.delivery_fee_cents;
 end if;
 update orders set subtotal_cents=v_subtotal,delivery_fee_cents=v_delivery_fee,total_cents=v_subtotal+v_delivery_fee,updated_at=now() where id=v_order_id;
 return v_order_id;
end;$function$;
