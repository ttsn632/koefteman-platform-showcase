-- Werbemittel packs (docs/WERBEMITTEL.md "Freigabe"): the owner's approval of a menu's ad pack in Marketing ->
-- Werbemittel. The images are not stored: the admin draws them again from the stored snapshot (composeAdAsset,
-- always on paper) whenever the pack is downloaded as a ZIP. Nothing is posted anywhere, no platform API is called.
--
-- public.ad_asset_packs, one row per menu:
--   composition  the snapshot of the menu's banner composition (product_bundles.banner.composition, the shape of
--                menu_banner_composition_valid) with the prices drawn into the pack: priceCents is the menu's shop offer
--                (menu_offer) when the pack was stored, singleCents the "statt" sum of today's single prices or null when
--                the pack shows no saving. Everything else is exactly the banner's (title, photos, showSaving,
--                validUntil, cutout, template, color), so a pack always comes from the owner's banner.
--   lines        the menu's contents as drawn (menuBannerLines), 0-10 lines of 1-120 characters.
--   texts        the texts (apps/admin/src/adCopy.ts, docs/WERBETEXTE.md), checked like checkAdCopy: Google 3-5 headlines
--                (<= 30, distinct ignoring case, no "!"), long headline (<= 90), 2-3 descriptions (<= 90), business name
--                (<= 25); Meta primary text (<= 125), headline (<= 27), description (<= 27, may be empty); TikTok caption
--                (<= 100); Instagram/Facebook post (<= 2200, at most 30 hashtags). Counted in characters after NFC.
--   status       draft | approved; approved_by / approved_at for an approved pack.
-- Owners and admins of the restaurant read the rows (RLS); only the RPCs below write them.
--
-- * save_ad_asset_pack_v1(tenant, menu, composition, lines, texts, source): stores the pack as a draft (also a changed
--   approved pack becomes a draft again). Usta may store drafts (source 'ai', e.g. reworded texts later).
-- * approve_ad_asset_pack_v1(tenant, menu, composition, lines, texts, source): stores and approves in one step, so what
--   is approved is exactly what the owner saw. Source 'ai' is refused: Usta may not approve a pack (hint ai_not_allowed).
-- Both: owners and admins of an active restaurant (tenant_manager_role), under a lock of the menu row. Refused with 22023
-- and a hint: no_banner (the menu has no banner composed from photos), banner_changed (the snapshot is not the banner's
-- composition), invalid_composition / invalid_lines / invalid_texts, no_price (the menu cannot be put together right now)
-- and price_changed: the prices drawn differ from the menu's current offer, the same rule as the shop's banner
-- (get_storefront_menus_v1, bannerStale in menuBannerCompose.ts). A pack approved earlier whose prices no longer match is
-- stale; the admin page asks for a new approval. Unknown menu: P0002 (hint not_found). Storing the same content again
-- changes nothing. Audited as bundle.ad_pack_saved / bundle.ad_pack_approved.
-- Explicit grants on every new table and function (docs/DATA_API_GRANTS.md).

-- The menu's contents as drawn into the pack.
create function public.ad_pack_lines_valid(p_lines text[]) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select p_lines is not null and coalesce(array_ndims(p_lines), 1) = 1 and cardinality(p_lines) <= 10
    and array_position(p_lines, null) is null
    and not exists (select 1 from unnest(p_lines) l where char_length(normalize(l, nfc)) not between 1 and 120 or btrim(l) = '');
$$;
revoke all on function public.ad_pack_lines_valid(text[]) from public, anon, authenticated;
grant execute on function public.ad_pack_lines_valid(text[]) to service_role;

-- A text of the pack: a string of 1..limit characters after NFC (0..limit when it may be empty).
create function public.ad_pack_text_ok(p_text jsonb, p_limit integer, p_optional boolean default false) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(jsonb_typeof(p_text) = 'string'
    and char_length(normalize(p_text #>> '{}', nfc)) <= p_limit
    and (p_optional or btrim(p_text #>> '{}') <> ''), false);
$$;
revoke all on function public.ad_pack_text_ok(jsonb, integer, boolean) from public, anon, authenticated;
grant execute on function public.ad_pack_text_ok(jsonb, integer, boolean) to service_role;

-- The texts of a pack with their platform limits (the rules of checkAdCopy in apps/admin/src/adCopy.ts).
create function public.ad_pack_texts_valid(p_texts jsonb) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(jsonb_typeof(p_texts) = 'object'
    and (select array_agg(k order by k) from jsonb_object_keys(p_texts) k) = array['google', 'meta', 'post', 'tiktok']
    and jsonb_typeof(p_texts -> 'google') = 'object'
    and (select array_agg(k order by k) from jsonb_object_keys(p_texts -> 'google') k)
      = array['businessName', 'descriptions', 'headlines', 'longHeadline']
    and jsonb_typeof(p_texts -> 'google' -> 'headlines') = 'array'
    and jsonb_array_length(p_texts -> 'google' -> 'headlines') between 3 and 5
    and (select bool_and(public.ad_pack_text_ok(h, 30) and position('!' in h #>> '{}') = 0)
           and count(distinct lower(normalize(h #>> '{}', nfc))) = count(*)
         from jsonb_array_elements(p_texts -> 'google' -> 'headlines') h)
    and public.ad_pack_text_ok(p_texts -> 'google' -> 'longHeadline', 90)
    and jsonb_typeof(p_texts -> 'google' -> 'descriptions') = 'array'
    and jsonb_array_length(p_texts -> 'google' -> 'descriptions') between 2 and 3
    and (select bool_and(public.ad_pack_text_ok(d, 90)) from jsonb_array_elements(p_texts -> 'google' -> 'descriptions') d)
    and public.ad_pack_text_ok(p_texts -> 'google' -> 'businessName', 25)
    and jsonb_typeof(p_texts -> 'meta') = 'object'
    and (select array_agg(k order by k) from jsonb_object_keys(p_texts -> 'meta') k) = array['description', 'headline', 'primaryText']
    and public.ad_pack_text_ok(p_texts -> 'meta' -> 'primaryText', 125)
    and public.ad_pack_text_ok(p_texts -> 'meta' -> 'headline', 27)
    and public.ad_pack_text_ok(p_texts -> 'meta' -> 'description', 27, true)
    and jsonb_typeof(p_texts -> 'tiktok') = 'object'
    and (select array_agg(k order by k) from jsonb_object_keys(p_texts -> 'tiktok') k) = array['caption']
    and public.ad_pack_text_ok(p_texts -> 'tiktok' -> 'caption', 100)
    and jsonb_typeof(p_texts -> 'post') = 'object'
    and (select array_agg(k order by k) from jsonb_object_keys(p_texts -> 'post') k) = array['caption']
    and public.ad_pack_text_ok(p_texts -> 'post' -> 'caption', 2200)
    and (select count(*) from regexp_matches(p_texts -> 'post' ->> 'caption', '(^|\s)#[[:alnum:]_]+', 'g')) <= 30, false);
$$;
revoke all on function public.ad_pack_texts_valid(jsonb) from public, anon, authenticated;
grant execute on function public.ad_pack_texts_valid(jsonb) to service_role;

create table public.ad_asset_packs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  product_id uuid not null,
  composition jsonb not null,
  lines text[] not null,
  texts jsonb not null,
  status text not null default 'draft' check (status in ('draft', 'approved')),
  source text not null check (source in ('admin_ui', 'api', 'ai')),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  approved_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz,
  constraint ad_asset_packs_menu_fkey foreign key (tenant_id, product_id)
    references public.product_bundles(tenant_id, product_id) on delete cascade,
  constraint ad_asset_packs_menu_key unique (tenant_id, product_id),
  constraint ad_asset_packs_composition_check check (public.menu_banner_composition_valid(composition)),
  constraint ad_asset_packs_lines_check check (public.ad_pack_lines_valid(lines)),
  constraint ad_asset_packs_texts_check check (public.ad_pack_texts_valid(texts)),
  constraint ad_asset_packs_approval_check check ((status = 'approved') = (approved_at is not null))
);
comment on table public.ad_asset_packs is
  'Werbemittel packs (docs/WERBEMITTEL.md): banner snapshot with the prices drawn, contents, texts and the owner''s approval. Images are drawn again, never stored.';
alter table public.ad_asset_packs enable row level security;
revoke all on table public.ad_asset_packs from public, anon, authenticated, service_role;
grant select on table public.ad_asset_packs to authenticated;
grant select on table public.ad_asset_packs to service_role;
create policy ad_asset_packs_manager_read on public.ad_asset_packs for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));

create function public.ad_asset_pack_json(p public.ad_asset_packs) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('id', p.id, 'productId', p.product_id, 'composition', p.composition, 'lines', to_jsonb(p.lines),
    'texts', p.texts, 'status', p.status, 'source', p.source, 'createdAt', p.created_at, 'updatedAt', p.updated_at,
    'approvedBy', p.approved_by, 'approvedAt', p.approved_at)
$$;
revoke all on function public.ad_asset_pack_json(public.ad_asset_packs) from public, anon, authenticated;

-- Stores (and with p_approve approves) a pack; the checks of both RPCs. Not callable by members directly.
create function public.ad_asset_pack_store(p_tenant_id uuid, p_product_id uuid, p_composition jsonb, p_lines text[], p_texts jsonb,
  p_source text, p_approve boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_banner jsonb; v_offer jsonb; v_prev public.ad_asset_packs; v_row public.ad_asset_packs;
  v_status text := case when p_approve then 'approved' else 'draft' end; v_single jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select b.banner -> 'composition' into v_banner from public.product_bundles b
    where b.tenant_id = p_tenant_id and b.product_id = p_product_id for update;
  if not found then raise exception 'menu not found' using errcode = 'P0002', hint = 'not_found'; end if;
  if v_banner is null or jsonb_typeof(v_banner) <> 'object' then
    raise exception 'The menu has no banner composed from photos' using errcode = '22023', hint = 'no_banner';
  end if;
  if not coalesce(public.menu_banner_composition_valid(p_composition), false) then
    raise exception 'invalid composition' using errcode = '22023', hint = 'invalid_composition';
  end if;
  -- The pack draws the banner as the owner composed it; only the prices are today's.
  if (p_composition - 'priceCents' - 'singleCents') is distinct from (v_banner - 'priceCents' - 'singleCents') then
    raise exception 'The pack must be drawn from the menu''s banner as it is stored' using errcode = '22023', hint = 'banner_changed';
  end if;
  v_single := p_composition -> 'singleCents';
  if jsonb_typeof(v_single) <> 'null' and not ((p_composition -> 'showSaving')::boolean
      and (v_single #>> '{}')::bigint > (p_composition ->> 'priceCents')::bigint) then
    raise exception 'A "statt" price only when the pack shows a saving' using errcode = '22023', hint = 'invalid_composition';
  end if;
  if not public.ad_pack_lines_valid(p_lines) then
    raise exception 'invalid contents' using errcode = '22023', hint = 'invalid_lines';
  end if;
  if not public.ad_pack_texts_valid(p_texts) then
    raise exception 'A text is missing or over its platform limit' using errcode = '22023', hint = 'invalid_texts';
  end if;
  v_offer := public.menu_offer(public.product_menu_config(p_tenant_id, p_product_id));
  if v_offer is null or jsonb_typeof(v_offer -> 'priceCents') <> 'number' then
    raise exception 'The menu has no shop price right now' using errcode = '22023', hint = 'no_price';
  end if;
  if v_offer -> 'priceCents' <> p_composition -> 'priceCents'
     or (jsonb_typeof(v_single) <> 'null' and v_offer -> 'singleCents' is distinct from v_single) then
    raise exception 'The prices drawn differ from the menu''s offer' using errcode = '22023', hint = 'price_changed';
  end if;

  select * into v_prev from public.ad_asset_packs where tenant_id = p_tenant_id and product_id = p_product_id for update;
  if v_prev.id is not null and v_prev.composition = p_composition and v_prev.lines = p_lines and v_prev.texts = p_texts
     and (v_prev.status = 'approved' or not p_approve) then
    -- The same content again: an approved pack stays approved (also when saved as a draft), nothing is audited.
    return public.ad_asset_pack_json(v_prev);
  end if;
  insert into public.ad_asset_packs as a (tenant_id, product_id, composition, lines, texts, status, source, created_by, updated_by,
    approved_by, approved_at)
  values (p_tenant_id, p_product_id, p_composition, p_lines, p_texts, v_status, p_source, auth.uid(), auth.uid(),
    case when p_approve then auth.uid() end, case when p_approve then now() end)
  on conflict (tenant_id, product_id) do update set composition = excluded.composition, lines = excluded.lines,
    texts = excluded.texts, status = excluded.status, source = excluded.source, updated_by = excluded.updated_by,
    updated_at = now(), approved_by = excluded.approved_by, approved_at = excluded.approved_at
  returning * into v_row;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source,
    case when p_approve then 'bundle.ad_pack_approved' else 'bundle.ad_pack_saved' end, p_product_id::text,
    case when v_prev.id is not null then jsonb_build_object('packId', v_prev.id, 'status', v_prev.status,
      'priceCents', v_prev.composition -> 'priceCents', 'singleCents', v_prev.composition -> 'singleCents') end,
    jsonb_build_object('packId', v_row.id, 'status', v_row.status, 'priceCents', v_row.composition -> 'priceCents',
      'singleCents', v_row.composition -> 'singleCents'));
  return public.ad_asset_pack_json(v_row);
end $$;
revoke all on function public.ad_asset_pack_store(uuid, uuid, jsonb, text[], jsonb, text, boolean) from public, anon, authenticated;

create function public.save_ad_asset_pack_v1(p_tenant_id uuid, p_product_id uuid, p_composition jsonb, p_lines text[], p_texts jsonb,
  p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  return public.ad_asset_pack_store(p_tenant_id, p_product_id, p_composition, p_lines, p_texts, p_source, false);
end $$;
revoke all on function public.save_ad_asset_pack_v1(uuid, uuid, jsonb, text[], jsonb, text) from public, anon;
grant execute on function public.save_ad_asset_pack_v1(uuid, uuid, jsonb, text[], jsonb, text) to authenticated;

create function public.approve_ad_asset_pack_v1(p_tenant_id uuid, p_product_id uuid, p_composition jsonb, p_lines text[], p_texts jsonb,
  p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_source = 'ai' then
    raise exception 'Usta may not approve an ad pack' using errcode = '42501', hint = 'ai_not_allowed';
  end if;
  return public.ad_asset_pack_store(p_tenant_id, p_product_id, p_composition, p_lines, p_texts, p_source, true);
end $$;
revoke all on function public.approve_ad_asset_pack_v1(uuid, uuid, jsonb, text[], jsonb, text) from public, anon;
grant execute on function public.approve_ad_asset_pack_v1(uuid, uuid, jsonb, text[], jsonb, text) to authenticated;
