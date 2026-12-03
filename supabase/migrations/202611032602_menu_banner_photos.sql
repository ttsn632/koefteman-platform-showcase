-- The banner image from OpenAI (docs/MENU_BANNER.md "KI-Bild"), part B of the banner plan approved by the owner on
-- 04.11.2026. OpenAI draws only the image area of a "Coupon Foto" banner: one transparent cut-out of the menu's products,
-- made from the restaurant's own product photos and a fixed, versioned prompt (packages/agents/src/bannerPhotoPrompt.ts).
-- Logo, texts, price circle and colour stay the platform's drawing. The admin Worker (POST /api/banner/photo) is the only
-- caller of OpenAI; it is off until the owner sets OPENAI_API_KEY and BANNER_AI_PROVIDER=openai.
--
-- * Bucket menu-banner-photos, PRIVATE, PNG only, at most 8 MB: <tenant_id>/<photo id>.png. Owners and admins of the
--   restaurant read their folder (the editor downloads the image with the member's session); only the Worker writes and
--   deletes (service role, no insert/update/delete policy for members).
-- * public.menu_banner_photos: one row per attempt (also failed and rejected ones, they count toward the day cap). What
--   was sent and what came back, so every approved image can be traced on paper: the menu, the products and their library
--   photos in reference order, the style anchor, prompt version and sha256, model, size, quality, OpenAI's request id,
--   tokens, cost and the status:
--     pending    reserved, the call runs (start_banner_photo_v1)
--     generated  stored, waits for the owner (finish_banner_photo_v1)
--     rejected   the output checks refused it (no alpha, nearly empty, the top-left quarter not free, wrong size); not stored
--     failed     OpenAI refused or did not answer, or storing failed
--     approved   "Bild übernehmen": the menu's image (at most one per menu)
--     replaced   was approved, a newer image of the menu was approved
--     discarded  "Verwerfen"
--   Owners and admins read the rows of their restaurant; written only by the RPCs below.
-- * banner_photo_limits / banner_photo_budget_day / banner_photo_budget_allows_v1: the day cap of the owner's decision (3 EUR
--   and 10 images per restaurant and day, every attempt counts) inside the monthly AI budget (ai_budget_allows_v1).
-- * start_banner_photo_v1 (service role): checks the caller (owner/admin of an active restaurant; source 'ai' refused:
--   Usta may not generate images), the menu, the photos (1-4 distinct products of the restaurant with a library photo, the
--   square crop is what is sent), the style anchor (an approved image of the restaurant) and the guard, under a lock per
--   restaurant, and reserves the attempt. Returns the menu name, the product names and the paths the Worker sends.
-- * finish_banner_photo_v1 (service role): the outcome of a reserved attempt; audits bundle.banner_photo_generated.
-- * set_banner_photo_status_v1 (owners and admins, under their JWT): "Bild übernehmen" (approved; the menu's previous
--   image becomes replaced) or "Verwerfen" (discarded; refused while a stored banner uses the image). Source 'ai' refused.
--   Audited (bundle.banner_photo_approved, bundle.banner_photo_discarded).
-- * The composition of a "Coupon Foto" banner may name its image: "cutout": "<photo id>" (optional; absent = the photo
--   tiles). menu_banner_composition_valid accepts the key with template "photo", and set_menu_banner_v1 accepts only an
--   approved image of the same menu and restaurant. Every stored banner stays valid.
-- Explicit grants on every new table and function (docs/DATA_API_GRANTS.md).

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('menu-banner-photos', 'menu-banner-photos', false, 8388608, array['image/png'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- The restaurant a menu-banner-photos object belongs to, or null for any other bucket or name than <tenant>/<uuid>.png.
create function public.menu_banner_photo_object_tenant(p_bucket_id text, p_name text) returns uuid
language sql immutable set search_path = public, pg_temp as $$
  select case when p_bucket_id = 'menu-banner-photos'
    and p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$'
    then split_part(p_name, '/', 1)::uuid end;
$$;
revoke all on function public.menu_banner_photo_object_tenant(text, text) from public, anon;
grant execute on function public.menu_banner_photo_object_tenant(text, text) to authenticated, service_role;

create policy menu_banner_photos_manager_select on storage.objects for select to authenticated
  using (public.has_tenant_role(public.menu_banner_photo_object_tenant(bucket_id, name), '{owner,admin}'));

create table public.menu_banner_photos (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  product_id uuid not null,
  path text unique,
  prompt_version text not null check (prompt_version in ('banner-photo-v1', 'banner-photo-v1.1')),
  prompt_sha256 text not null check (prompt_sha256 ~ '^[0-9a-f]{64}$'),
  model text not null check (model ~ '^[a-z0-9][a-z0-9.-]{0,79}$'),
  size text not null check (size ~ '^[0-9]{3,4}x[0-9]{3,4}$'),
  quality text not null check (quality in ('low', 'medium', 'high')),
  reference_product_ids uuid[] not null check (cardinality(reference_product_ids) between 1 and 4),
  reference_media_ids uuid[] not null check (cardinality(reference_media_ids) = cardinality(reference_product_ids)),
  style_anchor_id uuid references public.menu_banner_photos(id) on delete set null,
  status text not null default 'pending'
    check (status in ('pending', 'generated', 'rejected', 'failed', 'approved', 'replaced', 'discarded')),
  error_code text check (error_code ~ '^[a-z_]{1,40}$'),
  openai_request_id text check (openai_request_id ~ '^[A-Za-z0-9._:-]{1,120}$'),
  input_tokens integer check (input_tokens >= 0),
  output_tokens integer check (output_tokens >= 0),
  cost_eur numeric(12,6) check (cost_eur >= 0),
  source text not null check (source in ('admin_ui', 'api')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  constraint menu_banner_photos_menu_fkey foreign key (tenant_id, product_id)
    references public.product_bundles(tenant_id, product_id) on delete cascade,
  constraint menu_banner_photos_path_check check (path is null
    or (public.menu_banner_photo_object_tenant('menu-banner-photos', path) = tenant_id and path = tenant_id::text || '/' || id::text || '.png')),
  -- An image the owner can see or use has its file.
  constraint menu_banner_photos_file_check check (status not in ('generated', 'approved') or path is not null)
);
comment on table public.menu_banner_photos is
  'Banner images from OpenAI (docs/MENU_BANNER.md "KI-Bild"): one row per attempt with prompt version and hash, model, references, tokens, cost and status. Written by the banner photo RPCs only.';
create unique index menu_banner_photos_one_approved on public.menu_banner_photos(tenant_id, product_id) where status = 'approved';
create index idx_menu_banner_photos_tenant_created on public.menu_banner_photos(tenant_id, created_at desc);
alter table public.menu_banner_photos enable row level security;
revoke all on table public.menu_banner_photos from public, anon, authenticated, service_role;
grant select on table public.menu_banner_photos to authenticated;
grant select on table public.menu_banner_photos to service_role;
create policy menu_banner_photos_manager_read on public.menu_banner_photos for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));

-- ---------------------------------------------------------------------------------------------
-- The day cap inside the monthly AI budget
-- ---------------------------------------------------------------------------------------------
-- The owner's numbers of 04.11.2026; a change is a migration.
create function public.banner_photo_limits() returns jsonb language sql immutable set search_path = public, pg_temp as $$
  select jsonb_build_object('dailyBudgetEur', 3.00, 'dailyImages', 10)
$$;
revoke all on function public.banner_photo_limits() from public, anon, authenticated;
grant execute on function public.banner_photo_limits() to service_role;

-- The banner image spend (feature 'banner.photo') and the images (every attempt) of the restaurant's current day (its
-- time zone, default Europe/Berlin). Null for an unknown restaurant.
create function public.banner_photo_budget_day(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tz text; v_from timestamptz; v_to timestamptz; v_used numeric; v_images integer; l jsonb := public.banner_photo_limits(); begin
  select coalesce(nullif(t.timezone, ''), 'Europe/Berlin') into v_tz from public.tenants t where t.id = p_tenant_id;
  if v_tz is null then return null; end if;
  v_from := date_trunc('day', now() at time zone v_tz) at time zone v_tz;
  v_to := (date_trunc('day', now() at time zone v_tz) + interval '1 day') at time zone v_tz;
  select coalesce(sum(cost_eur), 0) into v_used from public.ai_usage_events
    where tenant_id = p_tenant_id and feature = 'banner.photo' and occurred_at >= v_from and occurred_at < v_to;
  select count(*) into v_images from public.menu_banner_photos
    where tenant_id = p_tenant_id and created_at >= v_from and created_at < v_to;
  return jsonb_build_object('day', to_char(v_from at time zone v_tz, 'YYYY-MM-DD'), 'usedTodayEur', round(v_used, 2),
    'dailyBudgetEur', l->'dailyBudgetEur', 'imagesToday', v_images, 'dailyImages', l->'dailyImages', 'resetsAt', v_to);
end $$;
revoke all on function public.banner_photo_budget_day(uuid) from public, anon, authenticated;

-- The guard before every banner image call: the monthly budget (ai_budget_allows_v1), then the day cap in EUR and in
-- images. The answer of ai_budget_allows_v1 plus the day's numbers; refused with 'daily_budget_exhausted' or
-- 'daily_images_exhausted' and a German message, resetsAt the end of the day.
create function public.banner_photo_budget_allows_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare m jsonb; d jsonb; v_day jsonb; begin
  d := public.banner_photo_budget_day(p_tenant_id);
  if d is null then
    return jsonb_build_object('allowed', false, 'reason', 'unknown_tenant', 'message', 'Diesen Betrieb gibt es nicht.');
  end if;
  m := public.ai_budget_allows_v1(p_tenant_id);
  v_day := jsonb_build_object('usedTodayEur', d->'usedTodayEur', 'dailyBudgetEur', d->'dailyBudgetEur',
    'imagesToday', d->'imagesToday', 'dailyImages', d->'dailyImages');
  if not coalesce((m->>'allowed')::boolean, false) then return m || v_day; end if;
  if (d->>'usedTodayEur')::numeric >= (d->>'dailyBudgetEur')::numeric then
    return m || v_day || jsonb_build_object('allowed', false, 'reason', 'daily_budget_exhausted',
      'message', format('Tagesbudget für KI-Bilder erreicht: heute %s von %s € verbraucht. Morgen geht es weiter.',
        replace(to_char((d->>'usedTodayEur')::numeric, 'FM999990.00'), '.', ','), replace(to_char((d->>'dailyBudgetEur')::numeric, 'FM999990.00'), '.', ',')),
      'resetsAt', d->'resetsAt');
  end if;
  if (d->>'imagesToday')::integer >= (d->>'dailyImages')::integer then
    return m || v_day || jsonb_build_object('allowed', false, 'reason', 'daily_images_exhausted',
      'message', format('Tageslimit für KI-Bilder erreicht: heute %s von %s Bildern erzeugt. Morgen geht es weiter.',
        d->>'imagesToday', d->>'dailyImages'),
      'resetsAt', d->'resetsAt');
  end if;
  return m || v_day;
end $$;
revoke all on function public.banner_photo_budget_allows_v1(uuid) from public, anon, authenticated;
grant execute on function public.banner_photo_budget_allows_v1(uuid) to service_role;

-- A row as the admin and the Worker see it.
create function public.banner_photo_json(p public.menu_banner_photos) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('id', p.id, 'productId', p.product_id, 'path', p.path, 'status', p.status, 'errorCode', p.error_code,
    'promptVersion', p.prompt_version, 'promptSha256', p.prompt_sha256, 'model', p.model, 'size', p.size, 'quality', p.quality,
    'referenceProductIds', to_jsonb(p.reference_product_ids), 'referenceMediaIds', to_jsonb(p.reference_media_ids),
    'styleAnchorId', p.style_anchor_id, 'inputTokens', p.input_tokens, 'outputTokens', p.output_tokens, 'costEur', p.cost_eur,
    'createdAt', p.created_at, 'decidedAt', p.decided_at)
$$;
revoke all on function public.banner_photo_json(public.menu_banner_photos) from public, anon, authenticated;

-- Whether a stored banner of the restaurant uses the image (composition.cutout).
create function public.banner_photo_in_use(p_tenant_id uuid, p_photo_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.product_bundles b where b.tenant_id = p_tenant_id
    and b.banner -> 'composition' ->> 'cutout' = p_photo_id::text);
$$;
revoke all on function public.banner_photo_in_use(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Start and finish of one attempt (admin Worker, service role)
-- ---------------------------------------------------------------------------------------------
create function public.start_banner_photo_v1(p_actor_user_id uuid, p_tenant_id uuid, p_menu_id uuid, p_product_ids uuid[],
  p_style_anchor_id uuid, p_prompt_version text, p_prompt_sha256 text, p_model text, p_size text, p_quality text,
  p_source text default 'admin_ui') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_menu text; v_items jsonb; v_media uuid[]; v_anchor text; v_guard jsonb; v_row public.menu_banner_photos; begin
  if p_source = 'ai' then
    raise exception 'Usta may not generate banner images' using errcode = '42501', hint = 'ai_not_allowed';
  end if;
  perform public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  select p.name into v_menu from public.product_bundles b join public.products p on p.tenant_id = b.tenant_id and p.id = b.product_id
    where b.tenant_id = p_tenant_id and b.product_id = p_menu_id;
  if v_menu is null then raise exception 'menu not found' using errcode = 'P0002', hint = 'menu_not_found'; end if;
  if p_product_ids is null or cardinality(p_product_ids) not between 1 and 4
     or (select count(distinct x) from unnest(p_product_ids) x) <> cardinality(p_product_ids) or array_position(p_product_ids, null) is not null then
    raise exception 'one to four different products' using errcode = '22023', hint = 'invalid_photos';
  end if;
  -- Only own product photos: every product is the restaurant's and has a library photo with its square crop.
  select jsonb_agg(jsonb_build_object('productId', p.id, 'name', p.name, 'mediaId', p.image_media_id, 'path', p.image_square_path) order by x.n),
         array_agg(p.image_media_id order by x.n)
    into v_items, v_media
    from unnest(p_product_ids) with ordinality x(id, n)
    join public.products p on p.tenant_id = p_tenant_id and p.id = x.id
    where p.image_media_id is not null and public.product_image_object_kind(p_tenant_id, p.image_square_path) = 'square';
  if coalesce(jsonb_array_length(v_items), 0) <> cardinality(p_product_ids) then
    raise exception 'A banner image may only use photos of the restaurant''s own products' using errcode = '22023', hint = 'not_own_photo';
  end if;
  if p_style_anchor_id is not null then
    select path into v_anchor from public.menu_banner_photos
      where tenant_id = p_tenant_id and id = p_style_anchor_id and status = 'approved' and path is not null;
    if v_anchor is null then
      raise exception 'The style anchor must be an approved image of the restaurant' using errcode = '22023', hint = 'invalid_anchor';
    end if;
  end if;
  if p_prompt_version is null or p_prompt_version not in ('banner-photo-v1', 'banner-photo-v1.1')
     or (p_prompt_version = 'banner-photo-v1.1') <> (p_style_anchor_id is not null) then
    raise exception 'invalid prompt version' using errcode = '22023', hint = 'invalid_prompt';
  end if;
  -- One attempt at a time per restaurant past the guard, so parallel clicks cannot pass the day cap together.
  perform pg_advisory_xact_lock(hashtextextended('banner_photo:' || p_tenant_id::text, 0));
  v_guard := public.banner_photo_budget_allows_v1(p_tenant_id);
  if not coalesce((v_guard->>'allowed')::boolean, false) then return v_guard; end if;
  insert into public.menu_banner_photos(tenant_id, product_id, prompt_version, prompt_sha256, model, size, quality,
    reference_product_ids, reference_media_ids, style_anchor_id, source, created_by)
  values (p_tenant_id, p_menu_id, p_prompt_version, p_prompt_sha256, p_model, p_size, p_quality, p_product_ids, v_media,
    p_style_anchor_id, p_source, p_actor_user_id)
  returning * into v_row;
  return v_guard || jsonb_build_object('allowed', true, 'id', v_row.id, 'menuName', v_menu, 'items', v_items, 'anchorPath', v_anchor,
    'imagesToday', (v_guard->>'imagesToday')::integer + 1);
end $$;
revoke all on function public.start_banner_photo_v1(uuid, uuid, uuid, uuid[], uuid, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.start_banner_photo_v1(uuid, uuid, uuid, uuid[], uuid, text, text, text, text, text, text) to service_role;

-- The outcome of a reserved attempt: generated (with its stored file), rejected or failed (with a code). Tokens and cost
-- as recorded in ai_usage_events (null when nothing was billed). A finished attempt is not changed again.
create function public.finish_banner_photo_v1(p_tenant_id uuid, p_id uuid, p_status text, p_error_code text default null,
  p_openai_request_id text default null, p_input_tokens integer default null, p_output_tokens integer default null,
  p_cost_eur numeric default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_row public.menu_banner_photos; v_role public.user_role; begin
  if p_status is null or p_status not in ('generated', 'rejected', 'failed') then
    raise exception 'invalid status' using errcode = '22023', hint = 'invalid_status';
  end if;
  if p_status <> 'generated' and p_error_code is null then
    raise exception 'a failed attempt needs a code' using errcode = '22023', hint = 'invalid_status';
  end if;
  update public.menu_banner_photos set status = p_status, error_code = p_error_code, openai_request_id = p_openai_request_id,
      input_tokens = p_input_tokens, output_tokens = p_output_tokens, cost_eur = p_cost_eur, finished_at = now(),
      path = case when p_status = 'generated' then tenant_id::text || '/' || id::text || '.png' end
    where tenant_id = p_tenant_id and id = p_id and status = 'pending'
    returning * into v_row;
  if v_row.id is null then raise exception 'no pending attempt' using errcode = 'P0002', hint = 'not_pending'; end if;
  if p_status = 'generated' then
    select tu.role into v_role from public.tenant_users tu where tu.tenant_id = p_tenant_id and tu.user_id = v_row.created_by;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, v_row.created_by, v_role, v_row.source, 'bundle.banner_photo_generated', v_row.product_id::text, null,
      jsonb_build_object('photoId', v_row.id, 'promptVersion', v_row.prompt_version, 'model', v_row.model,
        'referenceProductIds', to_jsonb(v_row.reference_product_ids), 'costEur', v_row.cost_eur));
  end if;
  return public.banner_photo_json(v_row);
end $$;
revoke all on function public.finish_banner_photo_v1(uuid, uuid, text, text, text, integer, integer, numeric) from public, anon, authenticated;
grant execute on function public.finish_banner_photo_v1(uuid, uuid, text, text, text, integer, integer, numeric) to service_role;

-- ---------------------------------------------------------------------------------------------
-- The owner's decision: "Bild übernehmen" or "Verwerfen" (owners and admins, under their JWT)
-- ---------------------------------------------------------------------------------------------
create function public.set_banner_photo_status_v1(p_tenant_id uuid, p_photo_id uuid, p_status text, p_source text default 'admin_ui')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.menu_banner_photos; v_row public.menu_banner_photos; begin
  if p_source = 'ai' then
    raise exception 'Usta may not approve or discard banner images' using errcode = '42501', hint = 'ai_not_allowed';
  end if;
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_status is null or p_status not in ('approved', 'discarded') then
    raise exception 'invalid status' using errcode = '22023', hint = 'invalid_status';
  end if;
  select * into v_prev from public.menu_banner_photos where tenant_id = p_tenant_id and id = p_photo_id for update;
  if v_prev.id is null then raise exception 'image not found' using errcode = 'P0002', hint = 'not_found'; end if;
  if v_prev.status = p_status then return public.banner_photo_json(v_prev); end if;
  if p_status = 'approved' then
    if v_prev.status not in ('generated', 'replaced') or v_prev.path is null then
      raise exception 'only a stored image can be approved' using errcode = '22023', hint = 'not_approvable';
    end if;
    update public.menu_banner_photos set status = 'replaced'
      where tenant_id = p_tenant_id and product_id = v_prev.product_id and status = 'approved';
  else
    if v_prev.status not in ('generated', 'approved', 'replaced') then
      raise exception 'only a stored image can be discarded' using errcode = '22023', hint = 'not_discardable';
    end if;
    if public.banner_photo_in_use(p_tenant_id, p_photo_id) then
      raise exception 'A stored banner uses this image' using errcode = '22023', hint = 'photo_in_use';
    end if;
  end if;
  update public.menu_banner_photos set status = p_status, decided_by = auth.uid(), decided_at = now()
    where id = v_prev.id returning * into v_row;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source,
    case when p_status = 'approved' then 'bundle.banner_photo_approved' else 'bundle.banner_photo_discarded' end, v_row.product_id::text,
    jsonb_build_object('photoId', v_row.id, 'status', v_prev.status), jsonb_build_object('photoId', v_row.id, 'status', v_row.status,
      'promptVersion', v_row.prompt_version, 'model', v_row.model));
  return public.banner_photo_json(v_row);
end $$;
revoke all on function public.set_banner_photo_status_v1(uuid, uuid, text, text) from public, anon;
grant execute on function public.set_banner_photo_status_v1(uuid, uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The banner's image in the composition (202611032501, with the optional key "cutout")
-- ---------------------------------------------------------------------------------------------
create or replace function public.menu_banner_composition_valid(p_composition jsonb) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(jsonb_typeof(p_composition) = 'object'
    and (select array_agg(k order by k) from jsonb_object_keys(p_composition) k)
      in (array['badge', 'color', 'photos', 'priceCents', 'showSaving', 'singleCents', 'template', 'title', 'validUntil'],
          array['badge', 'color', 'cutout', 'photos', 'priceCents', 'showSaving', 'singleCents', 'template', 'title', 'validUntil'])
    and jsonb_typeof(p_composition -> 'template') = 'string' and jsonb_typeof(p_composition -> 'color') = 'string'
    and ((p_composition ->> 'template' = 'red' and p_composition ->> 'color' in ('#d92423', '#443284', '#121212', '#1e6b46'))
      or (p_composition ->> 'template' = 'photo' and p_composition ->> 'color' in ('#d92423', '#443284', '#fbf1dc')))
    and (not p_composition ? 'cutout' or (p_composition ->> 'template' = 'photo' and jsonb_typeof(p_composition -> 'cutout') = 'string'
      and p_composition ->> 'cutout' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'))
    and jsonb_typeof(p_composition -> 'title') = 'string'
    and char_length(p_composition ->> 'title') between 1 and 22 and btrim(p_composition ->> 'title') <> ''
    and jsonb_typeof(p_composition -> 'badge') = 'string' and char_length(p_composition ->> 'badge') <= 18
    and jsonb_typeof(p_composition -> 'showSaving') = 'boolean'
    and (jsonb_typeof(p_composition -> 'validUntil') = 'null'
      or (jsonb_typeof(p_composition -> 'validUntil') = 'string' and p_composition ->> 'validUntil' ~ '^\d{4}-\d{2}-\d{2}$'
        and pg_input_is_valid(p_composition ->> 'validUntil', 'date')))
    and jsonb_typeof(p_composition -> 'priceCents') = 'number' and p_composition ->> 'priceCents' ~ '^\d{1,9}$'
    and (jsonb_typeof(p_composition -> 'singleCents') = 'null'
      or (jsonb_typeof(p_composition -> 'singleCents') = 'number' and p_composition ->> 'singleCents' ~ '^\d{1,9}$'))
    and jsonb_typeof(p_composition -> 'photos') = 'array'
    and jsonb_array_length(p_composition -> 'photos') between 1 and 4
    and (select bool_and(jsonb_typeof(e) = 'string' and e #>> '{}' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
           and count(distinct e) = count(*)
         from jsonb_array_elements(p_composition -> 'photos') e), false);
$$;
revoke all on function public.menu_banner_composition_valid(jsonb) from public, anon, authenticated;
grant execute on function public.menu_banner_composition_valid(jsonb) to service_role;

-- set_menu_banner_v1 (202611011801) with the check of the banner's image: an approved image of this menu. Everything else
-- unchanged.
create or replace function public.set_menu_banner_v1(p_tenant_id uuid, p_product_id uuid, p_banner jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_banner jsonb := case when jsonb_typeof(p_banner) = 'null' then null else p_banner end;
  v_prev jsonb; v_updated timestamptz; v_name text; v_meta jsonb; v_replaced jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select b.banner, b.banner_updated_at into v_prev, v_updated from public.product_bundles b
    where b.tenant_id = p_tenant_id and b.product_id = p_product_id for update;
  if not found then raise exception 'menu not found' using errcode = 'P0002'; end if;
  if v_banner is not null then
    if not public.menu_banner_valid(p_tenant_id, v_banner) then
      raise exception 'invalid banner' using errcode = '22023';
    end if;
    -- Only own product photos: every photo of a composition is a product of the restaurant that has a photo.
    if v_banner ? 'composition' and exists (
      select 1 from jsonb_array_elements_text(v_banner -> 'composition' -> 'photos') ph(id)
      where not exists (select 1 from public.products p
        where p.tenant_id = p_tenant_id and p.id = ph.id::uuid and p.image_media_id is not null)) then
      raise exception 'A banner composition may only use photos of the restaurant''s own products' using errcode = '22023';
    end if;
    -- The banner's image: an approved image of this menu (the owner's "Bild übernehmen").
    if v_banner -> 'composition' ? 'cutout' and not exists (select 1 from public.menu_banner_photos ph
      where ph.tenant_id = p_tenant_id and ph.product_id = p_product_id and ph.id = (v_banner -> 'composition' ->> 'cutout')::uuid
        and ph.status = 'approved' and ph.path is not null) then
      raise exception 'The banner image must be an approved image of this menu' using errcode = '22023', hint = 'cutout_not_approved';
    end if;
    foreach v_name in array array[v_banner ->> 'source', v_banner ->> 'carousel', v_banner ->> 'card'] loop
      select o.metadata into v_meta from storage.objects o where o.bucket_id = 'menu-banners' and o.name = v_name;
      if not found then raise exception 'Upload the banner file % to Storage first', v_name using errcode = '22023'; end if;
      if coalesce(v_meta ->> 'mimetype', '') not in ('image/jpeg', 'image/png', 'image/webp')
         or coalesce((v_meta ->> 'size')::bigint, 0) not between 1 and 5242880 then
        raise exception 'The banner files must be JPEG, PNG or WebP of at most 5 MB' using errcode = '22023';
      end if;
    end loop;
  end if;
  if v_prev is not distinct from v_banner then
    return jsonb_build_object('productId', p_product_id, 'banner', v_prev, 'updatedAt', v_updated, 'replaced', '[]'::jsonb);
  end if;
  update public.product_bundles set banner = v_banner, banner_updated_at = now()
    where tenant_id = p_tenant_id and product_id = p_product_id returning banner_updated_at into v_updated;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source,
    case when v_banner is null then 'bundle.banner_removed' else 'bundle.banner_set' end, p_product_id::text,
    case when v_prev is not null then jsonb_build_object('banner', v_prev) end,
    case when v_banner is not null then jsonb_build_object('banner', v_banner) end);
  select coalesce(jsonb_agg(f), '[]'::jsonb) into v_replaced
  from (select distinct f from unnest(array[v_prev ->> 'source', v_prev ->> 'carousel', v_prev ->> 'card']) f
    where f is not null and not public.menu_banner_in_use(f) order by f) x;
  return jsonb_build_object('productId', p_product_id, 'banner', v_banner, 'updatedAt', v_updated, 'replaced', v_replaced);
end $$;
revoke all on function public.set_menu_banner_v1(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.set_menu_banner_v1(uuid, uuid, jsonb, text) to authenticated;
