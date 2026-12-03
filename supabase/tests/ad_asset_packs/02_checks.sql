-- Werbemittel pack SQL checks (202611033001, docs/WERBEMITTEL.md "Freigabe"). Each block raises on failure and prints
-- PASS on success. Users of A: owner, admin, staff, kitchen; owner b of tenant B (ap.u).
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- P-01 table, RLS and grants: members only read (owners and admins, by policy), only the RPCs write; the validators and
-- the internal store are closed to members and guests.
do $$ declare f text; begin
  assert (select relrowsecurity from pg_class where oid = 'public.ad_asset_packs'::regclass), 'RLS off';
  assert has_table_privilege('authenticated', 'public.ad_asset_packs', 'select'), 'members cannot read';
  assert not has_table_privilege('authenticated', 'public.ad_asset_packs', 'insert,update,delete'), 'members may write';
  assert not has_table_privilege('anon', 'public.ad_asset_packs', 'select,insert,update,delete'), 'guests reach the table';
  foreach f in array array['public.save_ad_asset_pack_v1(uuid,uuid,jsonb,text[],jsonb,text)', 'public.approve_ad_asset_pack_v1(uuid,uuid,jsonb,text[],jsonb,text)'] loop
    assert has_function_privilege('authenticated', f, 'execute'), f || ' closed to members';
    assert not has_function_privilege('anon', f, 'execute'), f || ' open to guests';
  end loop;
  foreach f in array array['public.ad_asset_pack_store(uuid,uuid,jsonb,text[],jsonb,text,boolean)', 'public.ad_pack_texts_valid(jsonb)',
      'public.ad_pack_lines_valid(text[])', 'public.ad_pack_text_ok(jsonb,integer,boolean)', 'public.ad_asset_pack_json(public.ad_asset_packs)'] loop
    assert not has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute'), f || ' open';
  end loop;
  raise notice 'PASS P-01 ad_asset_packs: RLS on, members read only, written only by save/approve_ad_asset_pack_v1';
end $$;

-- P-02 the owner approves the pack: stored with the banner snapshot, today's prices, contents and texts; approved_by and
-- approved_at set; audited bundle.ad_pack_approved. The same content again changes nothing (no second audit row), also
-- when it comes as a draft.
do $$ declare r text; p public.ad_asset_packs; n int; begin
  r := ap.pack(ap.u('owner'), 'approve');
  assert r not like 'ERR%', r;
  p := ap.row();
  assert p.status = 'approved' and p.approved_by = ap.u('owner') and p.approved_at is not null and p.source = 'admin_ui', row_to_json(p)::text;
  assert p.composition = ap.comp() and p.lines = ap.lines() and p.texts = ap.texts(), 'content';
  assert (r::jsonb ->> 'status') = 'approved' and (r::jsonb ->> 'id')::uuid = p.id and r::jsonb -> 'composition' = ap.comp(), r;
  assert (select count(*) from public.tenant_admin_audit_events where action = 'bundle.ad_pack_approved' and target = bm.p('51')::text
    and actor_user_id = ap.u('owner') and actor_role = 'owner' and source = 'admin_ui'
    and next ->> 'packId' = p.id::text and next -> 'priceCents' = ap.comp() -> 'priceCents') = 1, 'audit';
  select count(*) into n from public.tenant_admin_audit_events where action like 'bundle.ad_pack_%';
  r := ap.pack(ap.u('admin'), 'approve');
  assert (r::jsonb ->> 'updatedAt')::timestamptz = p.updated_at and (r::jsonb ->> 'approvedBy')::uuid = ap.u('owner'), 'approve again: ' || r;
  r := ap.pack(ap.u('admin'), 'save');
  assert r::jsonb ->> 'status' = 'approved' and (ap.row()).status = 'approved', 'the same content as a draft: ' || r;
  assert (select count(*) from public.tenant_admin_audit_events where action like 'bundle.ad_pack_%') = n, 'audited again';
  raise notice 'PASS P-02 owner approves: snapshot, prices, contents, texts stored and audited; the same content again changes nothing';
end $$;

-- P-03 a changed pack saved as a draft is no longer approved (approval cleared); approving it again sets the admin.
do $$ declare r text; t jsonb := jsonb_set(ap.texts(), '{meta,headline}', '"Köfte Menü – jetzt"'); begin
  r := ap.pack(ap.u('admin'), 'save', p_texts => t);
  assert r::jsonb ->> 'status' = 'draft', r;
  assert (ap.row()).status = 'draft' and (ap.row()).approved_at is null and (ap.row()).approved_by is null and (ap.row()).texts = t, row_to_json(ap.row())::text;
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'bundle.ad_pack_saved' and actor_role = 'admin'
    and previous ->> 'status' = 'approved' and next ->> 'status' = 'draft'), 'audit';
  r := ap.pack(ap.u('admin'), 'approve', p_texts => t);
  assert (ap.row()).status = 'approved' and (ap.row()).approved_by = ap.u('admin'), r;
  raise notice 'PASS P-03 a changed pack becomes a draft until it is approved again';
end $$;

-- P-04 Usta (source ai) may not approve, not even with the owner's session; it may store a draft (e.g. reworded texts
-- later). An unknown channel is refused.
do $$ declare r text; t jsonb := jsonb_set(ap.texts(), '{tiktok,caption}', '"Köfte Menü für 11,50 € #köfte"'); begin
  assert ap.pack(ap.u('owner'), 'approve', p_source => 'ai') = 'ERR:42501:ai_not_allowed', 'Usta approved';
  assert (ap.row()).status = 'approved', 'the refused call changed the pack';
  r := ap.pack(ap.u('owner'), 'save', p_texts => t, p_source => 'ai');
  assert r::jsonb ->> 'status' = 'draft' and (ap.row()).source = 'ai', r;
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'bundle.ad_pack_saved' and source = 'ai'), 'audit';
  assert ap.pack(ap.u('owner'), 'approve', p_source => 'x') like 'ERR:22023%', 'unknown source';
  assert ap.pack(ap.u('owner'), 'save', p_source => null) like 'ERR:22023%', 'no source';
  raise notice 'PASS P-04 Usta may store a draft but never approve (ai_not_allowed); unknown channels refused';
end $$;

-- P-05 only owners and admins of the restaurant: staff, kitchen, the owner of another restaurant, a guest and the owner of
-- a suspended restaurant are refused; nothing changes.
do $$ declare before public.ad_asset_packs := ap.row(); w text; begin
  foreach w in array array['staff', 'kitchen', 'owner b'] loop
    assert ap.pack(ap.u(w), 'approve') = 'ERR:42501', w || ': ' || ap.pack(ap.u(w), 'approve');
    assert ap.pack(ap.u(w), 'save') = 'ERR:42501', w || ' save';
  end loop;
  assert ap.pack(null, 'approve') = 'ERR:42501', 'guest';
  update public.tenants set is_active = false where id = bm.t('a');
  assert ap.pack(ap.u('owner'), 'approve') = 'ERR:42501', 'suspended';
  update public.tenants set is_active = true where id = bm.t('a');
  assert row_to_json(ap.row())::text = row_to_json(before)::text, 'changed';
  raise notice 'PASS P-05 staff, kitchen, other restaurants, guests and suspended restaurants cannot store or approve';
end $$;

-- P-06 the price-staleness check: the prices drawn must be the menu's current offer (the shop's banner rule). A "statt"
-- price only with the saving shown and above the price; no "statt" price is always allowed. After a price change the
-- approved pack is stale: approving the old snapshot is refused, a snapshot with the new offer is accepted.
do $$ declare price int := (ap.offer() ->> 'priceCents')::int; single int := (ap.offer() ->> 'singleCents')::int; r text; begin
  assert single > price, 'fixture: the Köfte Menü must be cheaper than its single prices (' || price || ' / ' || single || ')';
  assert ap.pack(ap.u('owner'), 'approve', ap.comp(jsonb_build_object('priceCents', price + 1))) = 'ERR:22023:price_changed', 'price';
  assert ap.pack(ap.u('owner'), 'approve', ap.comp(jsonb_build_object('singleCents', single + 10))) = 'ERR:22023:price_changed', 'statt';
  assert ap.pack(ap.u('owner'), 'approve', ap.comp(jsonb_build_object('showSaving', false))) = 'ERR:22023:banner_changed', 'switch is the banner''s';
  r := ap.pack(ap.u('owner'), 'approve', ap.comp(jsonb_build_object('singleCents', null)));
  assert r::jsonb -> 'composition' -> 'singleCents' = 'null'::jsonb, 'without statt: ' || r;
  -- The menu's main dish gets dearer: the stored pack's prices are no longer the offer.
  update public.products set price_cents = price_cents + 100 where id in (bm.p('01'), bm.p('02'), bm.p('03'));
  update public.products set price_cents = price_cents + 100 where id = bm.p('51');
  assert ((ap.row()).composition -> 'priceCents') <> (ap.offer() -> 'priceCents'), 'the offer did not change';
  assert ap.pack(ap.u('owner'), 'approve', (ap.row()).composition) = 'ERR:22023:price_changed', 'stale snapshot approved';
  assert ap.pack(ap.u('owner'), 'save', (ap.row()).composition) = 'ERR:22023:price_changed', 'stale snapshot saved';
  -- With the banner republished at the new prices, the pack is approved with them.
  update public.product_bundles set banner = jsonb_set(banner, '{composition}', ap.comp()) where product_id = bm.p('51');
  r := ap.pack(ap.u('owner'), 'approve');
  assert r not like 'ERR%' and (ap.row()).composition = ap.comp(), r;
  -- A pack may draw today's offer even while the shop's banner still has the old prices (the shop hides the banner).
  update public.products set price_cents = price_cents - 100 where id in (bm.p('01'), bm.p('02'), bm.p('03'), bm.p('51'));
  r := ap.pack(ap.u('owner'), 'approve');
  assert r not like 'ERR%' and (ap.row()).composition -> 'priceCents' = ap.offer() -> 'priceCents', r;
  -- A "statt" price only when the saving is shown and higher than the price.
  update public.product_bundles set banner = jsonb_set(banner, '{composition,showSaving}', 'false') where product_id = bm.p('51');
  assert ap.pack(ap.u('owner'), 'approve', ap.comp(jsonb_build_object('showSaving', false))) = 'ERR:22023:invalid_composition', 'statt without saving';
  r := ap.pack(ap.u('owner'), 'approve', ap.comp(jsonb_build_object('showSaving', false, 'singleCents', null)));
  assert r not like 'ERR%', r;
  update public.product_bundles set banner = jsonb_set(banner, '{composition,showSaving}', 'true') where product_id = bm.p('51');
  r := ap.pack(ap.u('owner'), 'approve');
  assert r not like 'ERR%', r;
  raise notice 'PASS P-06 prices drawn must be the menu''s current offer (price_changed); a price change makes the stored pack stale';
end $$;

-- P-07 the pack comes from the menu's banner: a menu without a composed banner, a snapshot that is not the banner's
-- composition (title, photos, colour, the KI-Bild), an invalid composition, an unknown menu and a menu of another
-- restaurant are refused.
do $$ begin
  assert ap.pack(ap.u('owner'), 'approve', p_menu => bm.p('52')) = 'ERR:22023:no_banner', 'Mini Menü';
  assert ap.pack(ap.u('owner'), 'approve', ap.comp('{"title": "Anderer Titel"}')) = 'ERR:22023:banner_changed', 'title';
  assert ap.pack(ap.u('owner'), 'approve', ap.comp(jsonb_build_object('photos', jsonb_build_array(bm.p('01'))))) = 'ERR:22023:banner_changed', 'photos';
  assert ap.pack(ap.u('owner'), 'approve', ap.comp('{"color": "#fbf1dc"}')) = 'ERR:22023:banner_changed', 'colour';
  assert ap.pack(ap.u('owner'), 'approve', ap.comp('{"cutout": "f0000000-0000-4000-8000-000000000001"}')) = 'ERR:22023:banner_changed', 'cutout';
  assert ap.pack(ap.u('owner'), 'approve', ap.comp('{"title": ""}')) = 'ERR:22023:invalid_composition', 'empty title';
  assert ap.pack(ap.u('owner'), 'approve', ap.comp('{"extra": 1}')) = 'ERR:22023:invalid_composition', 'extra key';
  assert ap.pack(ap.u('owner'), 'approve', p_menu => gen_random_uuid()) = 'ERR:P0002:not_found', 'unknown menu';
  assert ap.pack(ap.u('owner'), 'approve', p_menu => bm.p('92')) = 'ERR:P0002:not_found', 'menu of B';
  assert ap.pack(ap.u('owner b'), 'approve', p_tenant => bm.t('b'), p_menu => bm.p('51')) = 'ERR:P0002:not_found', 'B names the menu of A';
  raise notice 'PASS P-07 only from the menu''s own banner (no_banner, banner_changed, invalid_composition, not_found)';
end $$;

-- P-08 the texts: every platform limit counted in characters after NFC, 3-5 distinct Google headlines without "!", 2-3
-- descriptions, a business name, the Meta description may be empty, at most 30 hashtags in the post, exactly the keys.
do $$ declare t jsonb := ap.texts(); bad text := 'ERR:22023:invalid_texts'; ok text;
  long30 text := repeat('x', 29) || 'o' || chr(776); begin
  assert char_length(long30) = 31 and char_length(normalize(long30, nfc)) = 30, 'fixture';
  ok := ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{google,headlines,0}', to_jsonb(long30)));
  assert ok not like 'ERR%', 'a decomposed umlaut counts once: ' || ok;
  assert ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{google,headlines,0}', to_jsonb(repeat('x', 31)))) = bad, 'headline 31';
  assert ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{google,headlines}', '["A","B"]')) = bad, '2 headlines';
  assert ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{google,headlines}', '["A","B","C","D","E","F"]')) = bad, '6 headlines';
  assert ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{google,headlines}', '["Köfte","KÖFTE","C"]')) = bad, 'duplicate';
  assert ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{google,headlines,1}', '"Jetzt bestellen!"')) = bad, '"!"';
  assert ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{google,headlines,1}', '"  "')) = bad, 'blank headline';
  assert ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{google,longHeadline}', to_jsonb(repeat('x', 91)))) = bad, 'long headline 91';
  assert ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{google,descriptions}', '["A"]')) = bad, '1 description';
  assert ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{google,descriptions,0}', to_jsonb(repeat('x', 91)))) = bad, 'description 91';
  assert ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{google,businessName}', to_jsonb(repeat('x', 26)))) = bad, 'business 26';
  assert ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{google,businessName}', 'null')) = bad, 'no business name';
  assert ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{meta,primaryText}', to_jsonb(repeat('x', 126)))) = bad, 'primary 126';
  assert ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{meta,headline}', to_jsonb(repeat('x', 28)))) = bad, 'meta headline 28';
  assert ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{meta,description}', to_jsonb(repeat('x', 28)))) = bad, 'meta description 28';
  ok := ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{meta,description}', '""'));
  assert ok not like 'ERR%', 'empty Meta description: ' || ok;
  assert ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{tiktok,caption}', to_jsonb(repeat('x', 101)))) = bad, 'tiktok 101';
  assert ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{post,caption}', to_jsonb(repeat('x', 2201)))) = bad, 'post 2201';
  assert ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{post,caption}',
    to_jsonb('Post ' || (select string_agg('#t' || g, ' ') from generate_series(1, 31) g)))) = bad, '31 hashtags';
  ok := ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{post,caption}', to_jsonb('Post ' || (select string_agg('#t' || g, ' ') from generate_series(1, 30) g))));
  assert ok not like 'ERR%', '30 hashtags: ' || ok;
  assert ap.pack(ap.u('owner'), 'save', p_texts => t - 'post') = bad, 'missing post';
  assert ap.pack(ap.u('owner'), 'save', p_texts => t || '{"x": {}}') = bad, 'extra key';
  assert ap.pack(ap.u('owner'), 'save', p_texts => jsonb_set(t, '{meta,extra}', '"x"')) = bad, 'extra Meta key';
  assert ap.pack(ap.u('owner'), 'save', p_texts => '[]') = bad, 'array';
  raise notice 'PASS P-08 texts checked against every platform limit (NFC), headline rules, at most 30 hashtags (invalid_texts)';
end $$;

-- P-09 the contents: 0-10 lines of 1-120 characters, no empty or null line.
do $$ declare bad text := 'ERR:22023:invalid_lines'; ok text; begin
  ok := ap.pack(ap.u('owner'), 'save', p_lines => '{}');
  assert ok not like 'ERR%', 'no lines: ' || ok;
  assert ap.pack(ap.u('owner'), 'save', p_lines => array(select 'Zeile ' || g from generate_series(1, 11) g)) = bad, '11 lines';
  assert ap.pack(ap.u('owner'), 'save', p_lines => array['Köfte', ' ']) = bad, 'blank line';
  assert ap.pack(ap.u('owner'), 'save', p_lines => array['Köfte', null]) = bad, 'null line';
  assert ap.pack(ap.u('owner'), 'save', p_lines => array[repeat('x', 121)]) = bad, '121 characters';
  assert ap.pack(ap.u('owner'), 'save', p_lines => '{{a,b},{c,d}}') = bad, 'two dimensions';
  raise notice 'PASS P-09 contents: 0-10 lines of 1-120 characters (invalid_lines)';
end $$;

-- P-10 who reads the packs: owners and admins of the restaurant; not staff, kitchen, another restaurant or guests. Members
-- cannot write the table directly, not even the owner.
do $$ declare q text := format('select count(*)::text from public.ad_asset_packs where tenant_id = %L', bm.t('a')); begin
  perform ap.pack(ap.u('owner'), 'approve');
  assert ap.call(ap.u('owner'), q) = '1' and ap.call(ap.u('admin'), q) = '1', 'owner/admin';
  assert ap.call(ap.u('staff'), q) = '0' and ap.call(ap.u('kitchen'), q) = '0' and ap.call(ap.u('owner b'), q) = '0', 'others read';
  assert ap.call(null, q) like 'ERR:42501%', 'guest: ' || ap.call(null, q);
  assert ap.call(ap.u('owner'), format('update public.ad_asset_packs set status = %L where tenant_id = %L returning id::text', 'draft', bm.t('a'))) like 'ERR:42501%', 'owner update';
  assert ap.call(ap.u('owner'), format('delete from public.ad_asset_packs where tenant_id = %L returning id::text', bm.t('a'))) like 'ERR:42501%', 'owner delete';
  assert ap.call(ap.u('owner'), format('insert into public.ad_asset_packs(tenant_id, product_id, composition, lines, texts, source) values (%L, %L, %L, %L, %L, %L) returning id::text',
    bm.t('a'), bm.p('52'), ap.comp(), ap.lines(), ap.texts(), 'api')) like 'ERR:42501%', 'owner insert';
  raise notice 'PASS P-10 owners and admins read their packs, nobody else; members never write the table directly';
end $$;

-- P-11 the constraints hold for every writer (also the service role): approval needs approved_at; deleting the menu
-- deletes its pack.
do $$ begin
  begin
    update public.ad_asset_packs set approved_at = null where tenant_id = bm.t('a') and product_id = bm.p('51');
    raise exception 'approved without approved_at';
  exception when check_violation then null; end;
  begin
    update public.ad_asset_packs set texts = jsonb_set(texts, '{tiktok,caption}', to_jsonb(repeat('x', 101))) where product_id = bm.p('51');
    raise exception 'a text over its limit was stored';
  exception when check_violation then null; end;
  assert ap.row() is not null, 'pack';
  delete from public.product_bundles where tenant_id = bm.t('a') and product_id = bm.p('51');
  assert not exists (select 1 from public.ad_asset_packs where product_id = bm.p('51')), 'pack of a deleted menu';
  raise notice 'PASS P-11 table checks hold for every writer; a deleted menu takes its pack with it';
end $$;
