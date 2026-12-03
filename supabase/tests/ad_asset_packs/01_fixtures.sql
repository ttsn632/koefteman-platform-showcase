-- Werbemittel pack fixtures, on top of the menu fixtures (../product_bundles/01_fixtures.sql: tenant A with "Köfte Menü"
-- bm.p('51') and "Mini Menü" bm.p('52'), owner …101, staff …103, kitchen …104; tenant B with "Menü B" and its owner …111)
-- and ../menu_banner/01_fixtures.sql (admin …102 of A). The Köfte Menü gets a banner composed from photos ("Coupon Foto",
-- red) with today's offer; the Mini Menü has none. Synthetic data only; run in a disposable database without network.
\set ON_ERROR_STOP on

create schema ap;
-- Today's offer of a menu of A (menu_offer, as the shop computes it).
create function ap.offer(p_menu uuid default bm.p('51')) returns jsonb language sql stable as $$
  select public.menu_offer(public.product_menu_config(bm.t('a'), p_menu)) $$;
-- The banner composition of the Köfte Menü without prices.
create function ap.design() returns jsonb language sql immutable as $$
  select jsonb_build_object('template', 'photo', 'color', '#d92423', 'title', 'Köfte Menü', 'badge', '', 'showSaving', true,
    'validUntil', null, 'photos', jsonb_build_array(bm.p('01'), bm.p('11'))) $$;
-- The pack's composition: the banner's with the prices drawn (default: today's offer, "statt" the single sum when it is
-- higher), p_over merged on top.
create function ap.comp(p_over jsonb default '{}') returns jsonb language sql stable as $$
  select ap.design() || jsonb_build_object('priceCents', ap.offer() -> 'priceCents',
    'singleCents', case when (ap.offer() ->> 'singleCents')::int > (ap.offer() ->> 'priceCents')::int then ap.offer() -> 'singleCents' else 'null'::jsonb end)
    || p_over $$;
create function ap.lines() returns text[] language sql immutable as $$ select array['Köfte nach Wahl', 'Beilage nach Wahl', 'Getränk nach Wahl'] $$;
-- Texts within every limit (the shape of adCopy.ts).
create function ap.texts() returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'google', jsonb_build_object('headlines', jsonb_build_array('Köfte Menü', 'Köfte Menü 11,50 €', 'Jetzt online bestellen', 'Direkt im Shop bestellen'),
      'longHeadline', 'Köfte Menü: Köfte nach Wahl, Beilage nach Wahl und Getränk nach Wahl für 11,50 €',
      'descriptions', jsonb_build_array('Köfte nach Wahl, Beilage nach Wahl und Getränk nach Wahl. Jetzt online bestellen.', 'Direkt im Shop bestellen.'),
      'businessName', 'Menu Test A'),
    'meta', jsonb_build_object('primaryText', 'Köfte Menü für nur 11,50 €. Jetzt online bestellen!', 'headline', 'Köfte Menü 11,50 €', 'description', 'Jetzt online bestellen'),
    'tiktok', jsonb_build_object('caption', 'Köfte Menü für 11,50 € – jetzt online bestellen! #köfte'),
    'post', jsonb_build_object('caption', E'Köfte Menü für nur 11,50 €. Jetzt online bestellen!\n\n#köfte #menü')) $$;
-- The banner of the Köfte Menü as the editor publishes it (files of tenant A, the composition with today's offer).
update public.product_bundles set banner = jsonb_build_object(
    'source', bm.t('a') || '/c1000000-0000-4000-8000-000000000001.webp',
    'carousel', bm.t('a') || '/c1000000-0000-4000-8000-000000000002-carousel.webp',
    'card', bm.t('a') || '/c1000000-0000-4000-8000-000000000002-card.webp',
    'crops', jsonb_build_object('carousel', jsonb_build_object('x', 0, 'y', 0, 'w', 1, 'h', 1),
                                'card', jsonb_build_object('x', -0.1666667, 'y', 0, 'w', 1.3333333, 'h', 1)),
    'composition', ap.comp())
  where tenant_id = bm.t('a') and product_id = bm.p('51');

-- Runs p_sql as the user (role authenticated with the JWT subject, as PostgREST does) or as a guest (null) and returns
-- its single value as text, or ERR:<sqlstate>[:<hint>].
create function ap.call(p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; v_hint text; begin
  begin
    perform set_config('role', case when p_user is null then 'anon' else 'authenticated' end, true);
    perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
    perform set_config('request.jwt.claims', case when p_user is null then '' else json_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
    execute p_sql into v;
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint;
    v := 'ERR:' || sqlstate || coalesce(':' || nullif(v_hint, ''), '');
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
-- One RPC call as p_user: fn is 'save' or 'approve'.
create function ap.pack(p_user uuid, p_fn text, p_comp jsonb default null, p_lines text[] default null, p_texts jsonb default null,
  p_source text default 'admin_ui', p_menu uuid default null, p_tenant uuid default null) returns text language sql as $$
  select ap.call(p_user, format('select public.%s_ad_asset_pack_v1(%L::uuid, %L::uuid, %L::jsonb, %L::text[], %L::jsonb, %L)::text',
    p_fn, coalesce(p_tenant, bm.t('a')), coalesce(p_menu, bm.p('51')), coalesce(p_comp, ap.comp()), coalesce(p_lines, ap.lines()),
    coalesce(p_texts, ap.texts()), p_source)) $$;
-- The users.
create function ap.u(p_who text) returns uuid language sql immutable as $$
  select (case p_who when 'owner' then 'b0a20000-0000-4000-8000-000000000101' when 'admin' then 'b0a20000-0000-4000-8000-000000000102'
    when 'staff' then 'b0a20000-0000-4000-8000-000000000103' when 'kitchen' then 'b0a20000-0000-4000-8000-000000000104'
    when 'owner b' then 'b0a20000-0000-4000-8000-000000000111' end)::uuid $$;
-- The stored pack of a menu of A.
create function ap.row(p_menu uuid default bm.p('51')) returns public.ad_asset_packs language sql stable as $$
  select * from public.ad_asset_packs where tenant_id = bm.t('a') and product_id = p_menu $$;
