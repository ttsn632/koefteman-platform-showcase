-- Kundendisplay: Flyer (docs/KUNDENDISPLAY.md, „Flyer und Werbefläche“).
-- Owner 30.11.2026: "kundendisplay bitte in weiß aber akzente in beige und blende unsere flyer ein einfach, also aktionen
-- Menüs etc. und der kunde soll auch selbst wischen können".
--
-- The idle screen of the customer display becomes a slideshow of the business's flyers (promotions, menus, raffle ...),
-- which the customer may also swipe. Until the business has uploaded flyers it shows fallback slides built from public
-- shop data only: the menus of the shop (name, photo, the shop's price) and, while a raffle actually runs for the
-- business, a raffle notice. Never a refer-a-friend slide, never customer data.
--
-- * customer_display_flyers: one uploaded image per flyer (portrait or landscape, as the iPad stands), its order, on/off
--   and an optional date range (first and last day, inclusive, in the business's time zone). Members of the business read
--   it (RLS); only owners and admins of an active business change it, and only through the RPCs below (audited as
--   customer_display.flyer_added / flyer_changed / flyers_reordered / flyer_deleted). At most 30 flyers per business.
-- * Bucket customer-display-flyers is public like product-images and menu-banners: a flyer is advertising for guests and
--   the display (which has no session) loads it as a plain <img> (/storage/v1/object/public/customer-display-flyers/...).
--   Object names are unguessable (<tenant_id>/<uuid>.<jpg|png|webp>); listing, uploading and deleting are scoped to the
--   business's folder like menu-banners (202610231701). Only JPEG, PNG and WebP up to 5 MB.
-- * get_customer_display_slides_v1(token) (anon, the paired display): the flyers to show today, or the fallback slides.
--   Bound to the display token like get_customer_display_v1; an unknown or disconnected token or a suspended business
--   reads null.
-- Explicit grants on every new table and function (docs/DATA_API_GRANTS.md).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('customer-display-flyers', 'customer-display-flyers', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- The business a flyer object belongs to, or null for any other bucket or a name that is not <tenant uuid>/<uuid>.<ext>.
create function public.customer_display_flyer_object_tenant(p_bucket_id text, p_name text) returns uuid
language sql immutable set search_path = public, pg_temp as $$
  select case when p_bucket_id = 'customer-display-flyers'
    and p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp)$'
    then split_part(p_name, '/', 1)::uuid end;
$$;
revoke all on function public.customer_display_flyer_object_tenant(text, text) from public, anon;
grant execute on function public.customer_display_flyer_object_tenant(text, text) to authenticated, service_role;

create table public.customer_display_flyers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  path text not null unique,
  width integer not null check (width between 1 and 10000),
  height integer not null check (height between 1 and 10000),
  title text not null default '' check (char_length(title) <= 80),
  sort_order integer not null default 0,
  is_active boolean not null default true,
  active_from date,
  active_until date,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint customer_display_flyers_path_check check (public.customer_display_flyer_object_tenant('customer-display-flyers', path) = tenant_id),
  constraint customer_display_flyers_dates_check check (active_from is null or active_until is null or active_from <= active_until)
);
create index customer_display_flyers_tenant_order on public.customer_display_flyers(tenant_id, sort_order, created_at);
alter table public.customer_display_flyers enable row level security;
revoke all on table public.customer_display_flyers from public, anon, authenticated;
grant select on table public.customer_display_flyers to authenticated;
grant select, insert, update, delete on table public.customer_display_flyers to service_role;
create policy customer_display_flyers_member_select on public.customer_display_flyers for select to authenticated
  using (public.is_tenant_member(tenant_id));
comment on table public.customer_display_flyers is
  'Kundendisplay flyers (docs/KUNDENDISPLAY.md): images in the public bucket customer-display-flyers, order, on/off, optional date range. Written only by the customer_display flyer RPCs.';

-- Upload gate: owner/admin of an active business and fewer than 60 files in its folder (30 flyers plus leftovers of
-- interrupted uploads, which the admin deletes before each upload).
create function public.customer_display_flyer_upload_allowed(p_tenant_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_tenant_id is not null and public.can_write_tenant(p_tenant_id, '{owner,admin}')
    and (select count(*) from storage.objects o where o.bucket_id = 'customer-display-flyers' and o.name like p_tenant_id::text || '/%') < 60;
$$;
revoke all on function public.customer_display_flyer_upload_allowed(uuid) from public, anon;
grant execute on function public.customer_display_flyer_upload_allowed(uuid) to authenticated;

-- Whether p_name is the image of a flyer; such a file cannot be deleted until the flyer is deleted.
create function public.customer_display_flyer_in_use(p_name text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.customer_display_flyers f where f.path = p_name);
$$;
revoke all on function public.customer_display_flyer_in_use(text) from public, anon;
grant execute on function public.customer_display_flyer_in_use(text) to authenticated;

create policy customer_display_flyers_member_list on storage.objects for select to authenticated
  using (public.is_tenant_member(public.customer_display_flyer_object_tenant(bucket_id, name)));
create policy customer_display_flyers_manager_insert on storage.objects for insert to authenticated
  with check (public.customer_display_flyer_upload_allowed(public.customer_display_flyer_object_tenant(bucket_id, name)));
create policy customer_display_flyers_manager_delete on storage.objects for delete to authenticated
  using (public.can_write_tenant(public.customer_display_flyer_object_tenant(bucket_id, name), '{owner,admin}')
         and not public.customer_display_flyer_in_use(name));

-- A flyer as the admin, the API and the AI see it.
create function public.customer_display_flyer_json(f public.customer_display_flyers) returns jsonb
language sql immutable set search_path = public, pg_temp as $$
  select jsonb_build_object('id', f.id, 'path', f.path, 'width', f.width, 'height', f.height, 'title', f.title,
    'sortOrder', f.sort_order, 'isActive', f.is_active, 'activeFrom', f.active_from, 'activeUntil', f.active_until,
    'createdAt', f.created_at, 'updatedAt', f.updated_at);
$$;
revoke all on function public.customer_display_flyer_json(public.customer_display_flyers) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Admin, API and AI: add, change, reorder, delete (owners and admins of an active business)
-- ---------------------------------------------------------------------------------------------
-- Adds the uploaded image p_path (already in the business's folder, uploaded with the member's token) as the last flyer,
-- switched on, without a date range. The same image again returns its flyer. Errors: 42501 without the right, 22023 for
-- a file that is missing, of another business, not JPEG/PNG/WebP up to 5 MB, a bad size or title, or a 31st flyer.
create function public.add_customer_display_flyer_v1(p_tenant_id uuid, p_path text, p_width integer, p_height integer,
  p_title text default '', p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_meta jsonb; v_row public.customer_display_flyers%rowtype; v_title text := btrim(coalesce(p_title, '')); begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if public.customer_display_flyer_object_tenant('customer-display-flyers', p_path) is distinct from p_tenant_id then
    raise exception 'invalid flyer file' using errcode = '22023';
  end if;
  select f.* into v_row from public.customer_display_flyers f where f.path = p_path;
  if found then return public.customer_display_flyer_json(v_row); end if;
  if p_width is null or p_height is null or p_width not between 1 and 10000 or p_height not between 1 and 10000 then
    raise exception 'invalid flyer size' using errcode = '22023';
  end if;
  if char_length(v_title) > 80 then raise exception 'flyer title too long' using errcode = '22023'; end if;
  select o.metadata into v_meta from storage.objects o where o.bucket_id = 'customer-display-flyers' and o.name = p_path;
  if not found then raise exception 'Upload the flyer file % to Storage first', p_path using errcode = '22023'; end if;
  if coalesce(v_meta ->> 'mimetype', '') not in ('image/jpeg', 'image/png', 'image/webp')
     or coalesce((v_meta ->> 'size')::bigint, 0) not between 1 and 5242880 then
    raise exception 'The flyer must be a JPEG, PNG or WebP of at most 5 MB' using errcode = '22023';
  end if;
  perform 1 from public.tenants t where t.id = p_tenant_id for update;
  if (select count(*) from public.customer_display_flyers f where f.tenant_id = p_tenant_id) >= 30 then
    raise exception 'at most 30 flyers' using errcode = '22023';
  end if;
  insert into public.customer_display_flyers(tenant_id, path, width, height, title, sort_order, created_by)
  values (p_tenant_id, p_path, p_width, p_height, v_title,
    coalesce((select max(f.sort_order) + 1 from public.customer_display_flyers f where f.tenant_id = p_tenant_id), 0), auth.uid())
  returning * into v_row;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'customer_display.flyer_added', v_row.id::text, null,
    jsonb_build_object('path', v_row.path, 'title', v_row.title));
  return public.customer_display_flyer_json(v_row);
end $$;
revoke all on function public.add_customer_display_flyer_v1(uuid, text, integer, integer, text, text) from public, anon;
grant execute on function public.add_customer_display_flyer_v1(uuid, text, integer, integer, text, text) to authenticated;

-- Sets title, on/off and the date range of a flyer (all four, as shown in the admin). The range is inclusive; either end
-- may be open (null). Errors: 42501, P0002 (no flyer of this business), 22023 (until before from, title too long).
create function public.update_customer_display_flyer_v1(p_tenant_id uuid, p_flyer_id uuid, p_title text, p_is_active boolean,
  p_active_from date, p_active_until date, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.customer_display_flyers%rowtype; v_row public.customer_display_flyers%rowtype;
  v_title text := btrim(coalesce(p_title, '')); begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select f.* into v_prev from public.customer_display_flyers f where f.tenant_id = p_tenant_id and f.id = p_flyer_id for update;
  if not found then raise exception 'flyer not found' using errcode = 'P0002'; end if;
  if p_is_active is null then raise exception 'on or off?' using errcode = '22023'; end if;
  if char_length(v_title) > 80 then raise exception 'flyer title too long' using errcode = '22023'; end if;
  if p_active_from is not null and p_active_until is not null and p_active_from > p_active_until then
    raise exception 'the last day is before the first day' using errcode = '22023';
  end if;
  if (v_prev.title, v_prev.is_active, v_prev.active_from, v_prev.active_until) is not distinct from (v_title, p_is_active, p_active_from, p_active_until) then
    return public.customer_display_flyer_json(v_prev);
  end if;
  update public.customer_display_flyers set title = v_title, is_active = p_is_active, active_from = p_active_from,
    active_until = p_active_until, updated_at = now()
   where id = p_flyer_id returning * into v_row;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'customer_display.flyer_changed', p_flyer_id::text,
    jsonb_build_object('title', v_prev.title, 'isActive', v_prev.is_active, 'activeFrom', v_prev.active_from, 'activeUntil', v_prev.active_until),
    jsonb_build_object('title', v_row.title, 'isActive', v_row.is_active, 'activeFrom', v_row.active_from, 'activeUntil', v_row.active_until));
  return public.customer_display_flyer_json(v_row);
end $$;
revoke all on function public.update_customer_display_flyer_v1(uuid, uuid, text, boolean, date, date, text) from public, anon;
grant execute on function public.update_customer_display_flyer_v1(uuid, uuid, text, boolean, date, date, text) to authenticated;

-- The order of the flyers: p_flyer_ids lists every flyer of the business exactly once, first shown first. Errors: 42501,
-- 22023 (a flyer missing, twice, or of another business). Returns the flyers in the new order.
create function public.reorder_customer_display_flyers_v1(p_tenant_id uuid, p_flyer_ids uuid[], p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  perform 1 from public.customer_display_flyers f where f.tenant_id = p_tenant_id for update;
  if p_flyer_ids is null or array_position(p_flyer_ids, null) is not null
     or cardinality(p_flyer_ids) <> (select count(distinct x) from unnest(p_flyer_ids) x)
     or (select array_agg(x order by x) from unnest(p_flyer_ids) x)
        is distinct from (select array_agg(f.id order by f.id) from public.customer_display_flyers f where f.tenant_id = p_tenant_id) then
    raise exception 'list every flyer of the business exactly once' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(f.id order by f.sort_order, f.created_at, f.id), '[]'::jsonb) into v_prev
    from public.customer_display_flyers f where f.tenant_id = p_tenant_id;
  if v_prev is distinct from to_jsonb(p_flyer_ids) then
    update public.customer_display_flyers f set sort_order = x.n - 1, updated_at = now()
      from unnest(p_flyer_ids) with ordinality x(id, n) where f.id = x.id and f.tenant_id = p_tenant_id;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'customer_display.flyers_reordered', p_tenant_id::text,
      jsonb_build_object('order', v_prev), jsonb_build_object('order', to_jsonb(p_flyer_ids)));
  end if;
  return (select coalesce(jsonb_agg(public.customer_display_flyer_json(f) order by f.sort_order, f.created_at, f.id), '[]'::jsonb)
    from public.customer_display_flyers f where f.tenant_id = p_tenant_id);
end $$;
revoke all on function public.reorder_customer_display_flyers_v1(uuid, uuid[], text) from public, anon;
grant execute on function public.reorder_customer_display_flyers_v1(uuid, uuid[], text) to authenticated;

-- Deletes a flyer. Returns {id, bucket, path}; the caller then deletes the file from Storage (the database cannot).
create function public.delete_customer_display_flyer_v1(p_tenant_id uuid, p_flyer_id uuid, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_row public.customer_display_flyers%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  delete from public.customer_display_flyers f where f.tenant_id = p_tenant_id and f.id = p_flyer_id returning * into v_row;
  if not found then raise exception 'flyer not found' using errcode = 'P0002'; end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'customer_display.flyer_deleted', p_flyer_id::text,
    jsonb_build_object('path', v_row.path, 'title', v_row.title), null);
  return jsonb_build_object('id', v_row.id, 'bucket', 'customer-display-flyers', 'path', v_row.path);
end $$;
revoke all on function public.delete_customer_display_flyer_v1(uuid, uuid, text) from public, anon;
grant execute on function public.delete_customer_display_flyer_v1(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The display (anon key, its token): what the idle slideshow shows
-- ---------------------------------------------------------------------------------------------
-- {"flyers": [{id, path, width, height, title}], "menus": [...], "raffle": {...} | null}
-- * flyers: switched on and within their date range today (the business's time zone), in their order.
-- * Only when there is no such flyer, the fallback from public shop data:
--   menus  the menus of the shop as get_storefront_menus_v1 lists them (available, not sold out, with an offer), at most
--          12: {id, name, priceCents (the shop's price), image: {bucket, path} (the menu's shop photo, else its banner
--          card) or null}
--   raffle only while the business's raffle runs (raffle_auto_entry_tenants, before student_raffle_closes_at()):
--          {closesAt, url, label}; url/label are the display's sign-up QR code (customer_display_settings.signup_*)
--          while it is valid, else null.
-- No customer data, no referral (Freunde werben) slide. null for an unknown or disconnected token or a suspended business.
create function public.get_customer_display_slides_v1(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid; v_today date; v_flyers jsonb; v_menus jsonb; v_raffle jsonb; v_settings public.customer_display_settings%rowtype; begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
  select d.tenant_id, (now() at time zone coalesce(nullif(t.timezone, ''), 'Europe/Berlin'))::date into v_tenant, v_today
    from public.customer_displays d join public.tenants t on t.id = d.tenant_id and t.is_active
   where d.token_hash = extensions.digest(p_token, 'sha256') and d.revoked_at is null;
  if v_tenant is null then return null; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'path', f.path, 'width', f.width, 'height', f.height, 'title', f.title)
      order by f.sort_order, f.created_at, f.id), '[]'::jsonb) into v_flyers
    from public.customer_display_flyers f
   where f.tenant_id = v_tenant and f.is_active
     and (f.active_from is null or f.active_from <= v_today) and (f.active_until is null or f.active_until >= v_today);
  if jsonb_array_length(v_flyers) > 0 then
    return jsonb_build_object('flyers', v_flyers, 'menus', '[]'::jsonb, 'raffle', null);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'priceCents', (m.e -> 'offer' ->> 'priceCents')::integer,
      'image', case when p.image_wide_path is not null then jsonb_build_object('bucket', 'product-images', 'path', p.image_wide_path)
                    when m.e -> 'banner' ->> 'card' is not null then jsonb_build_object('bucket', 'menu-banners', 'path', m.e -> 'banner' ->> 'card') end)
      order by m.n), '[]'::jsonb) into v_menus
    from jsonb_array_elements(public.get_storefront_menus_v1(v_tenant)) with ordinality m(e, n)
    join public.products p on p.id = (m.e ->> 'productId')::uuid and p.tenant_id = v_tenant
   where m.n <= 12 and jsonb_typeof(m.e -> 'offer' -> 'priceCents') = 'number';
  if exists (select 1 from public.raffle_auto_entry_tenants r where r.tenant_id = v_tenant) and now() < public.student_raffle_closes_at() then
    select s.* into v_settings from public.customer_display_settings s where s.tenant_id = v_tenant;
    v_raffle := jsonb_build_object('closesAt', public.student_raffle_closes_at(), 'url', null, 'label', null);
    if v_settings.signup_url is not null and v_settings.signup_label is not null
       and (v_settings.signup_until is null or v_settings.signup_until > now()) then
      v_raffle := v_raffle || jsonb_build_object('url', v_settings.signup_url, 'label', btrim(v_settings.signup_label));
    end if;
  end if;
  return jsonb_build_object('flyers', '[]'::jsonb, 'menus', v_menus, 'raffle', v_raffle);
end $$;
revoke all on function public.get_customer_display_slides_v1(text) from public;
grant execute on function public.get_customer_display_slides_v1(text) to anon, authenticated;
