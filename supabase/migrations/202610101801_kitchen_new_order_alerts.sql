-- D2 kitchen alert (DEV-013; audit K-01, G1, G9, P7).
-- 1. Realtime: orders and order_items join publication supabase_realtime, so the admin board's
--    postgres_changes subscription comes from migrations instead of dashboard state (K-01).
--    Realtime applies RLS (orders_member_access) to INSERT/UPDATE, so members only receive their tenant.
--    Supabase does not RLS-filter DELETE events (DEV-004 F-11): they would reach every tenant's
--    subscribers with the deleted order's key. The publication therefore publishes only insert and
--    update. This applies to every table in supabase_realtime (none other is published today); a
--    future table that needs DELETE events must use its own channel (e.g. Realtime Authorization).
--    The board polls every 3 s, so it still notices deleted orders.
-- 2. New-order alert settings: tenant defaults plus optional per-device overrides (null = inherit).
--    Clients only read the tables; every write goes through the tenant-scoped RPCs below,
--    which check the caller's tenant role and write kitchen_alert_settings_audit. The admin UI
--    and any API/AI client call the same RPCs (product principles: UI without AI + audited API).
do $$ declare t text; begin
 if not exists (select 1 from pg_publication where pubname='supabase_realtime') then
  create publication supabase_realtime;
 end if;
 alter publication supabase_realtime set (publish = 'insert, update');
 if (select puballtables from pg_publication where pubname='supabase_realtime') then return; end if;
 foreach t in array array['orders','order_items'] loop
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=t) then
   execute format('alter publication supabase_realtime add table public.%I',t);
  end if;
 end loop;
end $$;

create table public.tenant_kitchen_alert_settings (
 tenant_id uuid primary key references public.tenants(id) on delete cascade,
 sound_enabled boolean not null default true,
 order_types text[] not null default array['pickup','delivery'],
 repeat_interval_seconds integer not null default 15 check (repeat_interval_seconds between 5 and 300),
 volume_percent integer not null default 80 check (volume_percent between 10 and 100),
 updated_at timestamptz not null default now(),
 updated_by uuid references auth.users(id) on delete set null,
 check (cardinality(order_types) > 0 and order_types <@ array['pickup','delivery'])
);
create table public.tenant_kitchen_alert_devices (
 tenant_id uuid not null references public.tenants(id) on delete cascade,
 device_id uuid not null,
 label text not null check (char_length(btrim(label)) between 1 and 60),
 sound_enabled boolean,
 order_types text[] check (order_types is null or (cardinality(order_types) > 0 and order_types <@ array['pickup','delivery'])),
 repeat_interval_seconds integer check (repeat_interval_seconds between 5 and 300),
 volume_percent integer check (volume_percent between 10 and 100),
 created_at timestamptz not null default now(),
 created_by uuid references auth.users(id) on delete set null,
 updated_at timestamptz not null default now(),
 updated_by uuid references auth.users(id) on delete set null,
 primary key (tenant_id, device_id)
);
create table public.kitchen_alert_settings_audit (
 id bigint generated always as identity primary key,
 tenant_id uuid not null references public.tenants(id) on delete cascade,
 device_id uuid,
 action text not null check (action in ('tenant_settings_updated','device_settings_updated','device_removed')),
 actor_user_id uuid,
 actor_role public.user_role,
 source text not null check (source in ('admin_ui','api','ai_agent')),
 old_values jsonb,
 new_values jsonb,
 created_at timestamptz not null default now()
);
create index idx_kitchen_alert_settings_audit_tenant on public.kitchen_alert_settings_audit(tenant_id, created_at desc);

alter table public.tenant_kitchen_alert_settings enable row level security;
alter table public.tenant_kitchen_alert_devices enable row level security;
alter table public.kitchen_alert_settings_audit enable row level security;
create policy kitchen_alert_settings_member_read on public.tenant_kitchen_alert_settings for select to authenticated using (public.is_tenant_member(tenant_id));
create policy kitchen_alert_devices_member_read on public.tenant_kitchen_alert_devices for select to authenticated using (public.is_tenant_member(tenant_id));
create policy kitchen_alert_audit_manager_read on public.kitchen_alert_settings_audit for select to authenticated
 using (exists (select 1 from public.tenant_users u where u.tenant_id=kitchen_alert_settings_audit.tenant_id and u.user_id=auth.uid() and u.role in ('owner','admin')));
revoke all on table public.tenant_kitchen_alert_settings, public.tenant_kitchen_alert_devices, public.kitchen_alert_settings_audit from anon, authenticated;
grant select on table public.tenant_kitchen_alert_settings, public.tenant_kitchen_alert_devices, public.kitchen_alert_settings_audit to authenticated;

-- Caller's role in the tenant; raises 42501 for non-members and for roles outside p_allowed.
create function public.kitchen_alert_require_role(p_tenant_id uuid, p_allowed public.user_role[])
returns public.user_role language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v public.user_role; begin
 select role into v from public.tenant_users where tenant_id=p_tenant_id and user_id=auth.uid();
 if v is null then raise exception 'not a member of this tenant' using errcode='42501'; end if;
 if not v = any(p_allowed) then raise exception 'role % may not change these alert settings', v using errcode='42501'; end if;
 return v;
end $$;

-- Validates a settings patch. Keys absent = unchanged; on a device, JSON null = inherit the tenant default.
create function public.kitchen_alert_check_patch(p jsonb, p_device boolean)
returns void language plpgsql immutable set search_path=public,pg_temp as $$
declare k text; v jsonb; begin
 if p is null or jsonb_typeof(p)<>'object' then raise exception 'settings must be a JSON object' using errcode='22023'; end if;
 for k, v in select * from jsonb_each(p) loop
  if k not in ('soundEnabled','orderTypes','repeatIntervalSeconds','volumePercent') and not (p_device and k='label') then
   raise exception 'unknown setting %', k using errcode='22023';
  end if;
  if jsonb_typeof(v)='null' then
   if not p_device or k='label' then raise exception 'setting % may not be null', k using errcode='22023'; end if;
   continue;
  end if;
  if k='soundEnabled' and jsonb_typeof(v)<>'boolean' then raise exception 'soundEnabled must be true or false' using errcode='22023'; end if;
  if k='label' and (jsonb_typeof(v)<>'string' or char_length(btrim(v#>>'{}')) not between 1 and 60) then
   raise exception 'label must be 1 to 60 characters' using errcode='22023';
  end if;
  if k='orderTypes' and (jsonb_typeof(v)<>'array' or jsonb_array_length(v)=0
   or exists (select 1 from jsonb_array_elements(v) e where e not in ('"pickup"'::jsonb,'"delivery"'::jsonb))) then
   raise exception 'orderTypes must be a non-empty subset of ["pickup","delivery"]' using errcode='22023';
  end if;
  if k='repeatIntervalSeconds' and (jsonb_typeof(v)<>'number' or (v#>>'{}')::numeric not between 5 and 300 or (v#>>'{}')::numeric%1<>0) then
   raise exception 'repeatIntervalSeconds must be a whole number from 5 to 300' using errcode='22023';
  end if;
  if k='volumePercent' and (jsonb_typeof(v)<>'number' or (v#>>'{}')::numeric not between 10 and 100 or (v#>>'{}')::numeric%1<>0) then
   raise exception 'volumePercent must be a whole number from 10 to 100' using errcode='22023';
  end if;
 end loop;
end $$;

-- Owner/admin may change any device; staff and kitchen only the devices they created.
create function public.kitchen_alert_can_edit_device(p_role public.user_role, p_created_by uuid)
returns boolean language sql stable set search_path=public,pg_temp as $$
 select p_role in ('owner','admin') or (p_role in ('staff','kitchen') and coalesce(p_created_by=auth.uid(),false)) $$;

create function public.kitchen_alert_order_types(v jsonb) returns text[] language sql immutable set search_path=public,pg_temp as $$
 select case when v is null or jsonb_typeof(v)='null' then null
  else array(select distinct e from jsonb_array_elements_text(v) e order by e) end $$;

create function public.kitchen_alert_check_source(p_source text) returns void language plpgsql immutable set search_path=public,pg_temp as $$
begin
 if p_source is null or p_source not in ('admin_ui','api','ai_agent') then
  raise exception 'source must be admin_ui, api or ai_agent' using errcode='22023';
 end if;
end $$;

-- Tenant defaults, the optional device override, the effective values for that device and all devices.
create function public.get_kitchen_alert_settings_v1(p_tenant_id uuid, p_device_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_role public.user_role; s public.tenant_kitchen_alert_settings%rowtype; d public.tenant_kitchen_alert_devices%rowtype;
 v_tenant jsonb; v_device jsonb; begin
 v_role := public.kitchen_alert_require_role(p_tenant_id, enum_range(null::public.user_role));
 select * into s from public.tenant_kitchen_alert_settings where tenant_id=p_tenant_id;
 if not found then s.sound_enabled:=true; s.order_types:=array['pickup','delivery']; s.repeat_interval_seconds:=15; s.volume_percent:=80; end if;
 v_tenant := jsonb_build_object('soundEnabled',s.sound_enabled,'orderTypes',to_jsonb(s.order_types),
  'repeatIntervalSeconds',s.repeat_interval_seconds,'volumePercent',s.volume_percent,'updatedAt',s.updated_at);
 if p_device_id is not null then
  select * into d from public.tenant_kitchen_alert_devices where tenant_id=p_tenant_id and device_id=p_device_id;
  if found then
   v_device := jsonb_build_object('deviceId',d.device_id,'label',d.label,'soundEnabled',d.sound_enabled,'orderTypes',to_jsonb(d.order_types),
    'repeatIntervalSeconds',d.repeat_interval_seconds,'volumePercent',d.volume_percent,'updatedAt',d.updated_at,
    'canEdit',public.kitchen_alert_can_edit_device(v_role,d.created_by));
  end if;
 end if;
 return jsonb_build_object(
  'tenant',v_tenant,
  'device',v_device,
  'effective',jsonb_build_object(
   'soundEnabled',coalesce(d.sound_enabled,s.sound_enabled),
   'orderTypes',to_jsonb(coalesce(d.order_types,s.order_types)),
   'repeatIntervalSeconds',coalesce(d.repeat_interval_seconds,s.repeat_interval_seconds),
   'volumePercent',coalesce(d.volume_percent,s.volume_percent)),
  'devices',coalesce((select jsonb_agg(jsonb_build_object('deviceId',x.device_id,'label',x.label,'soundEnabled',x.sound_enabled,
    'orderTypes',to_jsonb(x.order_types),'repeatIntervalSeconds',x.repeat_interval_seconds,'volumePercent',x.volume_percent,
    'updatedAt',x.updated_at,'canEdit',public.kitchen_alert_can_edit_device(v_role,x.created_by)) order by x.label, x.device_id)
   from public.tenant_kitchen_alert_devices x where x.tenant_id=p_tenant_id),'[]'::jsonb),
  'canEditTenant',v_role in ('owner','admin'),
  'canEditDevice',v_role in ('owner','admin','staff','kitchen') and (v_device is null or public.kitchen_alert_can_edit_device(v_role,d.created_by)));
end $$;

-- Tenant defaults: owner/admin only.
create function public.set_kitchen_alert_settings_v1(p_tenant_id uuid, p_settings jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_role public.user_role; v_old jsonb; v_new jsonb; begin
 v_role := public.kitchen_alert_require_role(p_tenant_id, array['owner','admin']::public.user_role[]);
 perform public.kitchen_alert_check_source(p_source);
 perform public.kitchen_alert_check_patch(p_settings, false);
 insert into public.tenant_kitchen_alert_settings(tenant_id) values(p_tenant_id) on conflict do nothing;
 select to_jsonb(s)-'tenant_id'-'updated_at'-'updated_by' into v_old from public.tenant_kitchen_alert_settings s where tenant_id=p_tenant_id for update;
 update public.tenant_kitchen_alert_settings set
  sound_enabled=case when p_settings ? 'soundEnabled' then (p_settings->>'soundEnabled')::boolean else sound_enabled end,
  order_types=case when p_settings ? 'orderTypes' then public.kitchen_alert_order_types(p_settings->'orderTypes') else order_types end,
  repeat_interval_seconds=case when p_settings ? 'repeatIntervalSeconds' then (p_settings->>'repeatIntervalSeconds')::integer else repeat_interval_seconds end,
  volume_percent=case when p_settings ? 'volumePercent' then (p_settings->>'volumePercent')::integer else volume_percent end,
  updated_at=now(), updated_by=auth.uid()
 where tenant_id=p_tenant_id
 returning to_jsonb(tenant_kitchen_alert_settings)-'tenant_id'-'updated_at'-'updated_by' into v_new;
 insert into public.kitchen_alert_settings_audit(tenant_id,action,actor_user_id,actor_role,source,old_values,new_values)
 values(p_tenant_id,'tenant_settings_updated',auth.uid(),v_role,p_source,v_old,v_new);
 return public.get_kitchen_alert_settings_v1(p_tenant_id);
end $$;

-- Device override: any role that works the board (owner, admin, staff, kitchen) may add a device; changing an
-- existing one follows kitchen_alert_can_edit_device. A new device needs a label.
create function public.set_kitchen_alert_device_settings_v1(p_tenant_id uuid, p_device_id uuid, p_settings jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_role public.user_role; v_old jsonb; v_new jsonb; v_created_by uuid; begin
 v_role := public.kitchen_alert_require_role(p_tenant_id, array['owner','admin','staff','kitchen']::public.user_role[]);
 perform public.kitchen_alert_check_source(p_source);
 perform public.kitchen_alert_check_patch(p_settings, true);
 if p_device_id is null then raise exception 'device id is required' using errcode='22023'; end if;
 select to_jsonb(d)-'tenant_id'-'device_id'-'created_at'-'created_by'-'updated_at'-'updated_by', d.created_by into v_old, v_created_by
  from public.tenant_kitchen_alert_devices d where tenant_id=p_tenant_id and device_id=p_device_id for update;
 if v_old is null then
  if not p_settings ? 'label' then raise exception 'a new device needs a label' using errcode='22023'; end if;
  insert into public.tenant_kitchen_alert_devices(tenant_id,device_id,label,created_by,updated_by) values(p_tenant_id,p_device_id,btrim(p_settings->>'label'),auth.uid(),auth.uid());
 elsif not public.kitchen_alert_can_edit_device(v_role,v_created_by) then
  raise exception 'role % may only change devices it created', v_role using errcode='42501';
 end if;
 update public.tenant_kitchen_alert_devices set
  label=case when p_settings ? 'label' then btrim(p_settings->>'label') else label end,
  sound_enabled=case when p_settings ? 'soundEnabled' then (p_settings->>'soundEnabled')::boolean else sound_enabled end,
  order_types=case when p_settings ? 'orderTypes' then public.kitchen_alert_order_types(p_settings->'orderTypes') else order_types end,
  repeat_interval_seconds=case when p_settings ? 'repeatIntervalSeconds' then (p_settings->>'repeatIntervalSeconds')::integer else repeat_interval_seconds end,
  volume_percent=case when p_settings ? 'volumePercent' then (p_settings->>'volumePercent')::integer else volume_percent end,
  updated_at=now(), updated_by=auth.uid()
 where tenant_id=p_tenant_id and device_id=p_device_id
 returning to_jsonb(tenant_kitchen_alert_devices)-'tenant_id'-'device_id'-'created_at'-'created_by'-'updated_at'-'updated_by' into v_new;
 insert into public.kitchen_alert_settings_audit(tenant_id,device_id,action,actor_user_id,actor_role,source,old_values,new_values)
 values(p_tenant_id,p_device_id,'device_settings_updated',auth.uid(),v_role,p_source,v_old,v_new);
 return public.get_kitchen_alert_settings_v1(p_tenant_id,p_device_id);
end $$;

create function public.remove_kitchen_alert_device_v1(p_tenant_id uuid, p_device_id uuid, p_source text default 'api')
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v_role public.user_role; v_old jsonb; v_created_by uuid; begin
 v_role := public.kitchen_alert_require_role(p_tenant_id, array['owner','admin','staff','kitchen']::public.user_role[]);
 perform public.kitchen_alert_check_source(p_source);
 select to_jsonb(d)-'tenant_id'-'device_id'-'created_at'-'created_by'-'updated_at'-'updated_by', d.created_by into v_old, v_created_by
  from public.tenant_kitchen_alert_devices d where tenant_id=p_tenant_id and device_id=p_device_id for update;
 if v_old is null then return false; end if;
 if not public.kitchen_alert_can_edit_device(v_role,v_created_by) then
  raise exception 'role % may only remove devices it created', v_role using errcode='42501';
 end if;
 delete from public.tenant_kitchen_alert_devices where tenant_id=p_tenant_id and device_id=p_device_id;
 insert into public.kitchen_alert_settings_audit(tenant_id,device_id,action,actor_user_id,actor_role,source,old_values,new_values)
 values(p_tenant_id,p_device_id,'device_removed',auth.uid(),v_role,p_source,v_old,null);
 return true;
end $$;

revoke all on function public.kitchen_alert_require_role(uuid,public.user_role[]) from public, anon, authenticated;
revoke all on function public.kitchen_alert_check_patch(jsonb,boolean) from public, anon, authenticated;
revoke all on function public.kitchen_alert_can_edit_device(public.user_role,uuid) from public, anon, authenticated;
revoke all on function public.kitchen_alert_order_types(jsonb) from public, anon, authenticated;
revoke all on function public.kitchen_alert_check_source(text) from public, anon, authenticated;
revoke all on function public.get_kitchen_alert_settings_v1(uuid,uuid) from public, anon;
revoke all on function public.set_kitchen_alert_settings_v1(uuid,jsonb,text) from public, anon;
revoke all on function public.set_kitchen_alert_device_settings_v1(uuid,uuid,jsonb,text) from public, anon;
revoke all on function public.remove_kitchen_alert_device_v1(uuid,uuid,text) from public, anon;
grant execute on function public.get_kitchen_alert_settings_v1(uuid,uuid) to authenticated;
grant execute on function public.set_kitchen_alert_settings_v1(uuid,jsonb,text) to authenticated;
grant execute on function public.set_kitchen_alert_device_settings_v1(uuid,uuid,jsonb,text) to authenticated;
grant execute on function public.remove_kitchen_alert_device_v1(uuid,uuid,text) to authenticated;
