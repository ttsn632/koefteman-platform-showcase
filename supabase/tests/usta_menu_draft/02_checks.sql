-- Usta im Sortiment S2: archive and restore (only through the audited RPC, out of the shop, switches locked, other
-- restaurant refused), and a menu draft recorded and accepted through the same paths as by hand (new category,
-- product with open VAT, existing product moved and listed, archived product restored, option groups with new option
-- products, "alte Produkte archivieren"), audited with source ai.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- Archive by hand: owners and admins only, own restaurant only; out of the shop, nowhere orderable, audited.
do $$
declare
  t uuid := 'b7d00000-0000-4000-8000-00000000000a';
  tb uuid := 'b7d00000-0000-4000-8000-00000000000b';
  owner uuid := 'b7d00000-0000-4000-8001-000000000001';
  staff uuid := 'b7d00000-0000-4000-8001-000000000003';
  owner_b uuid := 'b7d00000-0000-4000-8001-000000000005';
  pizza uuid := 'b7d00000-0000-4000-8003-000000000004';
  doener uuid := 'b7d00000-0000-4000-8003-000000000002';
  jobs integer := (select count(*) from public.integration_jobs);
  v text; r jsonb;
begin
  assert md.run('anon', null, format($q$ select count(*)::text from public.products where id = %L $q$, pizza)) = '1', 'Alte Pizza is in the shop before';
  v := md.member(staff, format($q$ select public.set_products_archived_v1(%L, array[%L]::uuid[], true)::text $q$, t, pizza));
  assert v like 'ERR:42501:%', 'staff cannot archive: '||v;
  v := md.member(owner_b, format($q$ select public.set_products_archived_v1(%L, array[%L]::uuid[], true)::text $q$, t, pizza));
  assert v like 'ERR:42501:%', 'another restaurant''s owner cannot archive A''s product: '||v;
  v := md.member(owner_b, format($q$ select public.set_products_archived_v1(%L, array[%L]::uuid[], true)::text $q$, tb, pizza));
  assert v like 'ERR:22023:%', 'A''s product under B is unknown: '||v;
  v := md.member(owner, format($q$ select public.set_products_archived_v1(%L, array[%L, %L]::uuid[], true)::text $q$, t, pizza, 'b7d00000-0000-4000-8003-000000000009'));
  assert v like 'ERR:22023:%' and not exists (select 1 from public.products where archived_at is not null), 'a foreign id refuses the whole call: '||v;
  v := md.run('anon', null, format($q$ select public.set_products_archived_v1(%L, array[%L]::uuid[], true)::text $q$, t, pizza));
  assert v like 'ERR:42501:%', 'anon cannot archive: '||v;

  r := (md.member(owner, format($q$ select public.set_products_archived_v1(%L, array[%L, %L]::uuid[], true)::text $q$, t, pizza, doener)))::jsonb;
  assert r->>'changed' = '2' and r->'archived' = 'true'::jsonb, 'two archived: '||r::text;
  assert (select bool_and(archived_at is not null and archived_by = owner and not is_available and is_sold_out) from public.products where id in (pizza, doener)),
    'archived: out of the shop, sold out, who and when';
  assert md.run('anon', null, format($q$ select count(*)::text from public.products where id = %L $q$, pizza)) = '0', 'gone from the shop';
  assert (select count(*) = 2 from public.tenant_admin_audit_events where tenant_id = t and action = 'product.archived' and source = 'admin_ui'
    and actor_user_id = owner and actor_role = 'owner' and (next->>'batch')::int = 2 and next->'archived' = 'true'::jsonb), 'audited per product';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'product.archived' and target = pizza::text
    and previous = '{"name": "Alte Pizza", "is_available": true, "is_sold_out": false}'::jsonb), 'previous switches in the audit';
  assert (select count(*) from public.integration_jobs) = jobs, 'archiving pushes nothing to HelloCash';
  assert not exists (select 1 from public.tenant_admin_audit_events where action = 'product.availability_changed' and target in (pizza::text, doener::text)),
    'the product audit trigger (202611030102) leaves the archive to product.archived';
  r := public.hellocash_article_job_context_v1(t, pizza);
  assert r->'product'->'isArchived' = 'true'::jsonb, 'the HelloCash runner sees the archive: '||r::text;
  r := (md.member(owner, format($q$ select public.set_products_archived_v1(%L, array[%L]::uuid[], true)::text $q$, t, pizza)))::jsonb;
  assert r->>'changed' = '0', 'archiving again changes nothing';
  raise notice 'PASS MD-01 archive: owners and admins of the restaurant only, out of the shop and sold out, audited, no HelloCash push';
end $$;

-- An archived product: no direct write of the archive columns, no switch on until restored, no insert as archived.
do $$
declare
  t uuid := 'b7d00000-0000-4000-8000-00000000000a';
  owner uuid := 'b7d00000-0000-4000-8001-000000000001';
  staff uuid := 'b7d00000-0000-4000-8001-000000000003';
  pizza uuid := 'b7d00000-0000-4000-8003-000000000004';
  getraenk uuid := 'b7d00000-0000-4000-8003-000000000003';
  v text;
begin
  v := md.member(owner, format($q$ update public.products set archived_at = null where id = %L returning id::text $q$, pizza));
  assert v like 'ERR:42501:%', 'no restore through the Data API: '||v;
  v := md.member(owner, format($q$ update public.products set archived_at = now(), is_available = false, is_sold_out = true where id = %L returning id::text $q$, getraenk));
  assert v like 'ERR:42501:%', 'no archive through the Data API: '||v;
  v := md.member(owner, format($q$ update public.products set is_available = true where id = %L returning id::text $q$, pizza));
  assert v like 'ERR:55000:%', 'an archived product cannot be listed: '||v;
  v := md.member(staff, format($q$ update public.products set is_sold_out = false where id = %L returning id::text $q$, pizza));
  assert v like 'ERR:55000:%', 'staff cannot make it orderable: '||v;
  v := md.member(owner, format($q$ insert into public.products(tenant_id, name, slug, price_cents, archived_at, is_available, is_sold_out)
    values (%L, 'X', 'x', 100, now(), false, true) returning id::text $q$, t));
  assert v like 'ERR:42501:%', 'no insert as archived: '||v;
  v := md.member(owner, format($q$ update public.products set name = 'Alte Pizza Margherita' where id = %L returning name $q$, pizza));
  assert v = 'Alte Pizza Margherita', 'other fields stay editable: '||v;
  perform set_config('request.jwt.claim.sub', '', false);
  update public.products set name = 'Alte Pizza' where id = pizza;
  assert (select archived_at is not null and not is_available and is_sold_out from public.products where id = pizza), 'still archived';
  raise notice 'PASS MD-02 archive columns only through the RPC; an archived product stays out of the shop until restored';
end $$;

-- Restore: back hidden and not sold out, audited; the read model of Usta flags archived products.
do $$
declare
  t uuid := 'b7d00000-0000-4000-8000-00000000000a';
  admin uuid := 'b7d00000-0000-4000-8001-000000000002';
  pizza uuid := 'b7d00000-0000-4000-8003-000000000004';
  r jsonb;
begin
  r := (md.member(admin, format($q$ select public.set_products_archived_v1(%L, array[%L]::uuid[], false)::text $q$, t, pizza)))::jsonb;
  assert r->>'changed' = '1' and r->'archived' = 'false'::jsonb, 'restored: '||r::text;
  assert (select archived_at is null and archived_by is null and not is_available and not is_sold_out from public.products where id = pizza), 'back hidden';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'product.restored' and target = pizza::text and actor_role = 'admin'
    and source = 'admin_ui' and next->'archived' = 'false'::jsonb), 'restore audited';
  r := (md.member(admin, format($q$ select public.set_products_archived_v1(%L, array[%L]::uuid[], false)::text $q$, t, pizza)))::jsonb;
  assert r->>'changed' = '0', 'restoring again changes nothing';
  raise notice 'PASS MD-03 restore: back as "nicht im Shop", not sold out, audited';
end $$;

-- Usta on for A; the read model shows the archive state and the option groups.
do $$
declare
  t uuid := 'b7d00000-0000-4000-8000-00000000000a';
  owner uuid := 'b7d00000-0000-4000-8001-000000000001';
  r jsonb;
begin
  perform public.set_kitchen_agent_v1(t, true, '{kitchen}', 'Betreiber, Test');
  perform public.set_usta_sortiment_v1(t, '{owner,admin}', 'Betreiber, Test');
  r := (md.member(owner, format($q$ select public.usta_sortiment_read_v1(%L)::text $q$, t)))::jsonb;
  assert (select count(*) = 1 from jsonb_array_elements(r->'products') p where (p->>'isArchived')::boolean and p->>'name' = 'Alter Döner'), 'archived flagged: '||r::text;
  assert (r->'products'->-1->>'name') = 'Alter Döner', 'archived products last';
  assert (select p->>'slug' from jsonb_array_elements(r->'products') p where p->>'name' = 'Köfte Teller') = 'koefte-teller', 'slug for the draft''s name check';
  assert public.agent_slugify('Cola-Groß') = 'cola-gros' and public.agent_slugify(' Çiğ Köfte (Größe 2) ') = 'cig-kofte-grose-2', 'slug as menuDraft.ts slugify';
  assert r->'optionGroups' = '[]'::jsonb, 'option group names: '||(r->'optionGroups')::text;
  raise notice 'PASS MD-04 read model: archived products flagged and listed last, option group names';
end $$;

-- Recording a draft (service role, as the Worker): checked again; conflicting and unknown entries dropped with a hint.
do $$
declare
  t uuid := 'b7d00000-0000-4000-8000-00000000000a';
  owner uuid := 'b7d00000-0000-4000-8001-000000000001';
  koefte uuid := 'b7d00000-0000-4000-8003-000000000001';
  doener uuid := 'b7d00000-0000-4000-8003-000000000002';
  getraenk uuid := 'b7d00000-0000-4000-8003-000000000003';
  pizza uuid := 'b7d00000-0000-4000-8003-000000000004';
  v text; r jsonb; p jsonb;
begin
  v := md.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', %L)::text $q$, t, owner, jsonb_build_array(
    jsonb_build_object('kind', 'category.create', 'payload', jsonb_build_object('name', 'Grill')),
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Adana Teller', 'priceCents', 1450, 'categoryName', 'Grill',
      'taxUnclear', true, 'taxNote', 'Vor Ort oder zum Mitnehmen?', 'description', 'Scharf, mit Bulgur')),
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Lahmacun', 'priceCents', 650, 'taxRate', 7, 'categoryName', 'Grill')),
    jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', koefte,
      'changes', jsonb_build_object('priceCents', 1390, 'categoryName', 'Grill', 'isAvailable', true))),
    jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', doener,
      'changes', jsonb_build_object('restore', true, 'isAvailable', true, 'categoryName', 'Grill'))),
    jsonb_build_object('kind', 'option_group.create', 'payload', jsonb_build_object('name', 'Größe Lahmacun', 'isRequired', true, 'maxSelections', 1,
      'taxRate', 7, 'items', jsonb_build_array(jsonb_build_object('name', 'Klein', 'priceCents', 0), jsonb_build_object('name', 'Groß', 'priceCents', 200)),
      'productNames', jsonb_build_array('Lahmacun'))),
    jsonb_build_object('kind', 'option_group.create', 'payload', jsonb_build_object('name', 'Extras', 'isRequired', false,
      'items', jsonb_build_array(jsonb_build_object('name', 'Extra Käse', 'priceCents', 100)),
      'productIds', jsonb_build_array(koefte), 'productNames', jsonb_build_array('Adana Teller'))),
    jsonb_build_object('kind', 'product.archive', 'payload', jsonb_build_object('productIds', jsonb_build_array(pizza, koefte), 'categoryName', 'Alt')),
    jsonb_build_object('kind', 'product.archive', 'payload', jsonb_build_object('productIds', jsonb_build_array(pizza, getraenk), 'categoryName', 'Alt')),
    jsonb_build_object('kind', 'option_group.create', 'payload', jsonb_build_object('name', 'Soßen', 'isRequired', false,
      'items', jsonb_build_array(jsonb_build_object('name', 'Knoblauch', 'priceCents', 50)), 'productNames', jsonb_build_array('Unbekannt'))),
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Pide', 'priceCents', 900, 'taxUnclear', true, 'taxRate', 7)),
    jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', doener, 'changes', jsonb_build_object('priceCents', 800))),
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Ayran', 'priceCents', 0)))));
  if v like 'ERR:%' then raise exception 'record failed: %', v; end if;
  r := v::jsonb;
  assert jsonb_array_length(r->'proposals') = 8, 'eight kept: '||v;
  assert r->'dropped' = '[{"hint": "duplicate", "index": 8}, {"hint": "unknown_product", "index": 10}, {"hint": "invalid_tax", "index": 11},
    {"hint": "product_archived", "index": 12}, {"hint": "invalid_price", "index": 13}]'::jsonb, 'dropped with hints: '||(r->'dropped')::text;
  for p in select value from jsonb_array_elements(r->'proposals') loop
    insert into md.ids values (coalesce(p->'payload'->>'name', p->'before'->>'name', p->>'kind'), (p->>'id')::uuid);
  end loop;
  p := (select value from jsonb_array_elements(r->'proposals') where value->'payload'->>'name' = 'Adana Teller');
  assert p->'payload' = '{"name": "Adana Teller", "priceCents": 1450, "taxUnclear": true, "taxNote": "Vor Ort oder zum Mitnehmen?",
    "description": "Scharf, mit Bulgur", "categoryName": "Grill", "isAvailable": true}'::jsonb, 'open VAT kept as a question: '||(p->'payload')::text;
  p := (select value from jsonb_array_elements(r->'proposals') where value->>'targetId' = doener::text);
  assert p->'before' = '{"name": "Alter Döner", "archived": true, "categoryId": "b7d00000-0000-4000-8002-000000000001", "isAvailable": false}'::jsonb,
    'before of a restore: '||(p->'before')::text;
  p := (select value from jsonb_array_elements(r->'proposals') where value->>'kind' = 'product.archive');
  assert p->'payload'->'productIds' = jsonb_build_array(getraenk, pizza) and jsonb_array_length(p->'before'->'products') = 2, 'archive of the old category: '||p::text;
  raise notice 'PASS MD-05 draft recorded: open VAT, move, restore, option groups, archive; conflicts, unknown products, bad VAT and prices, a change of an archived product without restore dropped';
end $$;

-- Accept the draft: the same paths as by hand, as the person; audit source ai.
do $$
declare
  t uuid := 'b7d00000-0000-4000-8000-00000000000a';
  tb uuid := 'b7d00000-0000-4000-8000-00000000000b';
  owner uuid := 'b7d00000-0000-4000-8001-000000000001';
  staff uuid := 'b7d00000-0000-4000-8001-000000000003';
  owner_b uuid := 'b7d00000-0000-4000-8001-000000000005';
  koefte uuid := 'b7d00000-0000-4000-8003-000000000001';
  doener uuid := 'b7d00000-0000-4000-8003-000000000002';
  getraenk uuid := 'b7d00000-0000-4000-8003-000000000003';
  pizza uuid := 'b7d00000-0000-4000-8003-000000000004';
  grill uuid; adana uuid; lahmacun uuid; grp uuid; v text; r jsonb;
begin
  v := md.member(staff, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, (select id from md.ids where name = 'Grill')));
  assert v like 'ERR:42501:%', 'staff cannot accept: '||v;
  perform public.set_kitchen_agent_v1(tb, true, '{kitchen}', 'Betreiber, Test');
  perform public.set_usta_sortiment_v1(tb, '{owner}', 'Betreiber, Test');
  v := md.member(owner_b, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, tb, (select id from md.ids where name = 'Grill')));
  assert v like 'ERR:P0002:%', 'B cannot accept A''s proposal: '||v;
  v := md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, (select id from md.ids where name = 'Lahmacun')));
  assert v like 'ERR:22023:%Accept the category first%', 'products wait for their category: '||v;
  v := md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, (select id from md.ids where name = 'Größe Lahmacun')));
  assert v like 'ERR:22023:%Accept the products first%', 'an option group waits for its products: '||v;

  r := (md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, (select id from md.ids where name = 'Grill'))))::jsonb;
  grill := (r->'result'->>'categoryId')::uuid;
  assert grill is not null, 'category: '||r::text;

  v := md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, (select id from md.ids where name = 'Adana Teller')));
  assert v like 'ERR:22023:%Choose the VAT rate first%', 'open VAT needs the person''s choice: '||v;
  v := md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L, 5)::text $q$, t, (select id from md.ids where name = 'Adana Teller')));
  assert v like 'ERR:22023:%', 'only 7 or 19: '||v;
  r := (md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L, 19)::text $q$, t, (select id from md.ids where name = 'Adana Teller'))))::jsonb;
  adana := (r->'result'->>'productId')::uuid;
  assert exists (select 1 from public.products where id = adana and tax_rate = 19 and category_id = grill and price_cents = 1450
    and selling_price_net_cents = 1218 and is_available and description = 'Scharf, mit Bulgur'), 'Adana with the chosen VAT: '||r::text;
  r := (md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L, 19)::text $q$, t, (select id from md.ids where name = 'Lahmacun'))))::jsonb;
  lahmacun := (r->'result'->>'productId')::uuid;
  assert exists (select 1 from public.products where id = lahmacun and tax_rate = 19), 'the person''s choice overrides the suggestion';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'product.created' and source = 'ai' and target = lahmacun::text
    and (next->>'taxRate')::numeric = 19 and next->>'categoryId' = grill::text), 'created with source ai';

  -- Existing product moved to the new category and listed.
  r := (md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, (select id from md.ids where name = 'Köfte Teller'))))::jsonb;
  assert r->>'status' = 'accepted', 'Köfte Teller: '||r::text;
  assert exists (select 1 from public.products where id = koefte and category_id = grill and price_cents = 1390 and selling_price_gross_cents = 1390 and is_available),
    'moved, new price, in the shop';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'product.availability_changed' and source = 'ai' and target = koefte::text
    and next->'is_available' = 'true'::jsonb), 'the switch row of the product audit carries source ai';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'product.updated' and source = 'ai' and target = koefte::text
    and next->>'categoryId' = grill::text and previous->>'categoryId' = 'b7d00000-0000-4000-8002-000000000001'), 'update audited';

  -- Archived product of the same name restored, moved and listed.
  r := (md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, (select id from md.ids where name = 'Alter Döner'))))::jsonb;
  assert r->>'status' = 'accepted', 'Alter Döner: '||r::text;
  assert exists (select 1 from public.products where id = doener and archived_at is null and is_available and not is_sold_out and category_id = grill), 'restored and listed';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'product.restored' and source = 'ai' and target = doener::text
    and next->>'proposalId' = (select id from md.ids where name = 'Alter Döner')::text), 'restore audited with the proposal';

  -- Option groups: the sizes create two products "nur als Option"; Extras is offered at an existing and a new product.
  r := (md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, (select id from md.ids where name = 'Größe Lahmacun'))))::jsonb;
  assert r->>'status' = 'accepted', 'sizes: '||r::text;
  grp := (r->'result'->>'optionGroupId')::uuid;
  assert jsonb_array_length(r->'result'->'createdProductIds') = 2, 'two option products';
  assert (select count(*) = 2 from public.products where tenant_id = t and name in ('Klein', 'Groß') and not is_available and tax_rate = 7 and category_id is null),
    'option products not listed on their own, VAT of the suggestion';
  assert exists (select 1 from public.product_option_groups where id = grp and is_required and min_selections = 1 and max_selections = 1 and is_active), 'required, one size';
  assert (select array_agg(i.price_override_cents order by i.sort_order) = '{0,200}' from public.product_option_group_items i where i.group_id = grp), 'surcharges';
  assert exists (select 1 from public.product_option_group_products where group_id = grp and product_id = lahmacun), 'offered at Lahmacun';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'option_group.created' and source = 'ai' and target = grp::text), 'group audited by its RPC';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'agent_proposal.accepted' and source = 'ai' and target = grp::text
    and next->>'kind' = 'option_group.create'), 'proposal audited';
  assert jsonb_array_length(public.product_option_config(t, lahmacun)->'items') = 2, 'the shop offers both sizes';
  r := (md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, (select id from md.ids where name = 'Extras'))))::jsonb;
  grp := (r->'result'->>'optionGroupId')::uuid;
  assert (select count(*) = 2 from public.product_option_group_products where group_id = grp and product_id in (koefte, adana)), 'Extras at Köfte and Adana';

  -- "Alte Produkte archivieren": the old category's products that the new menu does not name.
  r := (md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, (select id from md.ids where name = 'product.archive'))))::jsonb;
  assert r->>'status' = 'accepted' and r->'result'->>'skipped' = '0', 'archived: '||r::text;
  assert (select bool_and(archived_at is not null and archived_by = owner and is_sold_out and not is_available) from public.products where id in (pizza, getraenk)), 'both archived';
  assert (select count(*) = 2 from public.tenant_admin_audit_events where action = 'product.archived' and source = 'ai'
    and next->>'proposalId' = (select id from md.ids where name = 'product.archive')::text), 'archive audited with source ai';
  assert not exists (select 1 from public.products where tenant_id = t and archived_at is not null and id in (koefte, doener)), 'the products of the new menu stay';
  assert (select count(*) from public.products where tenant_id = t) = 9, 'nothing deleted';
  raise notice 'PASS MD-06 draft accepted as by hand: category first, VAT chosen by the person, move, restore, option groups, archive; source ai; nothing deleted';
end $$;

-- A later archive proposal of products archived meanwhile is stale; Extra Käse archived leaves the option config.
do $$
declare
  t uuid := 'b7d00000-0000-4000-8000-00000000000a';
  owner uuid := 'b7d00000-0000-4000-8001-000000000001';
  koefte uuid := 'b7d00000-0000-4000-8003-000000000001';
  kaese uuid := (select id from public.products where name = 'Extra Käse');
  v text; r jsonb; pid uuid;
begin
  r := public.record_agent_proposals_v1(t, owner, 'sortiment', jsonb_build_array(jsonb_build_object('kind', 'product.archive',
    'payload', jsonb_build_object('productIds', jsonb_build_array(kaese)))));
  pid := (r->'proposals'->0->>'id')::uuid;
  assert jsonb_array_length(public.product_option_config(t, koefte)->'items') = 1, 'Extra Käse offered';
  assert (select (p->>'isOption')::boolean from jsonb_array_elements((md.member(owner, format($q$ select public.usta_sortiment_read_v1(%L)::text $q$, t)))::jsonb->'products') p
    where p->>'name' = 'Extra Käse'), 'the read model marks an active option';
  perform md.member(owner, format($q$ select public.set_products_archived_v1(%L, array[%L]::uuid[], true)::text $q$, t, kaese));
  assert jsonb_array_length(coalesce(public.product_option_config(t, koefte)->'items', '[]'::jsonb)) = 0, 'an archived option is not offered';
  r := (md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, pid)))::jsonb;
  assert r->>'status' = 'stale' and r->'result'->>'reason' = 'nothing_to_archive', 'stale: '||r::text;
  r := public.record_agent_proposals_v1(t, owner, 'sortiment', jsonb_build_array(jsonb_build_object('kind', 'product.listing',
    'payload', jsonb_build_object('productId', kaese, 'isAvailable', true))));
  assert r->'dropped'->0->>'hint' = 'product_archived', 'no listing of an archived product: '||r::text;
  raise notice 'PASS MD-07 the read model marks options; archived options leave the shop''s option config; an archive of archived products is stale';
end $$;

-- Sizes are taxed at their product's rate: Pommes 7 % reuses the option-only "Klein"/"Groß" at 7 %, Cola 19 % gets its
-- own "Cola Klein"/"Cola Groß"; a size whose name is a product in the shop or at another rate is never reused (stale).
do $$
declare
  t uuid := 'b7d00000-0000-4000-8000-00000000000a';
  owner uuid := 'b7d00000-0000-4000-8001-000000000001';
  klein uuid := (select id from public.products where tenant_id = 'b7d00000-0000-4000-8000-00000000000a' and name = 'Klein');
  gross uuid := (select id from public.products where tenant_id = 'b7d00000-0000-4000-8000-00000000000a' and name = 'Groß');
  n integer; r jsonb; p jsonb; pommes uuid; cola uuid; grp uuid;
begin
  insert into public.products(tenant_id, name, slug, price_cents, selling_price_gross_cents, selling_price_net_cents, tax_rate, is_available)
  values (t, 'Mittel', 'mittel', 300, 300, 252, 19, true);
  r := public.record_agent_proposals_v1(t, owner, 'sortiment', jsonb_build_array(
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Pommes', 'priceCents', 300, 'taxRate', 7)),
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Cola', 'priceCents', 250, 'taxRate', 19)),
    jsonb_build_object('kind', 'option_group.create', 'payload', jsonb_build_object('name', 'Größe Pommes', 'isRequired', true, 'maxSelections', 1,
      'taxRate', 7, 'sizes', true, 'items', jsonb_build_array(jsonb_build_object('name', 'Klein', 'priceCents', 0), jsonb_build_object('name', 'Groß', 'priceCents', 150)),
      'productNames', jsonb_build_array('Pommes'))),
    jsonb_build_object('kind', 'option_group.create', 'payload', jsonb_build_object('name', 'Größe Cola', 'isRequired', true, 'maxSelections', 1,
      'taxRate', 7, 'sizes', true, 'items', jsonb_build_array(jsonb_build_object('name', 'Cola Klein', 'priceCents', 0), jsonb_build_object('name', 'Cola Groß', 'priceCents', 100)),
      'productNames', jsonb_build_array('Cola'))),
    jsonb_build_object('kind', 'option_group.create', 'payload', jsonb_build_object('name', 'Größe Cola bar', 'isRequired', true, 'maxSelections', 1,
      'taxRate', 19, 'sizes', true, 'items', jsonb_build_array(jsonb_build_object('name', 'Klein', 'priceCents', 0), jsonb_build_object('name', 'Groß', 'priceCents', 100)),
      'productNames', jsonb_build_array('Cola'))),
    jsonb_build_object('kind', 'option_group.create', 'payload', jsonb_build_object('name', 'Größe Cola mittel', 'isRequired', true, 'maxSelections', 1,
      'taxRate', 19, 'sizes', true, 'items', jsonb_build_array(jsonb_build_object('name', 'Mittel', 'priceCents', 0)),
      'productNames', jsonb_build_array('Cola')))));
  assert jsonb_array_length(r->'proposals') = 6 and r->'dropped' = '[]'::jsonb, 'recorded: '||r::text;
  assert (r->'proposals'->2->'payload'->'sizes') = 'true'::jsonb, 'the sizes mark is kept: '||(r->'proposals'->2)::text;
  -- "Alle annehmen": in the order of the draft.
  for p in select value from jsonb_array_elements(r->'proposals') loop
    perform md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, p->>'id'));
  end loop;
  pommes := (select id from public.products where tenant_id = t and name = 'Pommes');
  cola := (select id from public.products where tenant_id = t and name = 'Cola');
  grp := (select g.id from public.product_option_groups g where g.tenant_id = t and g.name = 'Größe Pommes');
  assert (select array_agg(i.linked_product_id order by i.sort_order) = array[klein, gross] from public.product_option_group_items i where i.group_id = grp),
    'Pommes reuses the option-only sizes at 7 %';
  grp := (select g.id from public.product_option_groups g where g.tenant_id = t and g.name = 'Größe Cola');
  assert (select count(*) = 2 and bool_and(x.tax_rate = 19 and not x.is_available) from public.product_option_group_items i join public.products x on x.id = i.linked_product_id
    where i.group_id = grp and x.name in ('Cola Klein', 'Cola Groß')), 'Cola sizes are their own products at Cola''s 19 %, not a suggested 7 %';
  assert (select tax_rate from public.products where id = gross) = 7, 'Groß stays at 7 %';
  select count(*) into n from public.agent_proposals where tenant_id = t and payload->>'name' in ('Größe Cola bar', 'Größe Cola mittel')
    and status = 'stale' and result->>'reason' = 'option_name_taken';
  assert n = 2, 'a size never reuses a product at another rate or one in the shop';
  assert not exists (select 1 from public.product_option_groups where tenant_id = t and name in ('Größe Cola bar', 'Größe Cola mittel')), 'no group';
  assert (select count(*) from public.products where tenant_id = t and lower(name) in ('klein', 'groß', 'mittel')) = 3, 'no second size product';
  raise notice 'PASS MD-08 sizes taxed at their product''s rate: option-only same-rate products reused, others never (stale option_name_taken)';
end $$;

-- An archived product named in the new menu: its size group is recorded with the restore of the same batch, waits for
-- it, and is offered there once restored; without the restore in the batch the archived product stays unknown.
do $$
declare
  t uuid := 'b7d00000-0000-4000-8000-00000000000a';
  owner uuid := 'b7d00000-0000-4000-8001-000000000001';
  doener uuid := 'b7d00000-0000-4000-8003-000000000002';
  sizes jsonb; r jsonb; v text; grp uuid;
begin
  perform md.member(owner, format($q$ select public.set_products_archived_v1(%L, array[%L]::uuid[], true)::text $q$, t, doener));
  sizes := jsonb_build_object('kind', 'option_group.create', 'payload', jsonb_build_object('name', 'Größe Alter Döner', 'isRequired', true, 'maxSelections', 1,
    'taxRate', 7, 'sizes', true, 'items', jsonb_build_array(jsonb_build_object('name', 'Alter Döner Klein', 'priceCents', 0),
      jsonb_build_object('name', 'Alter Döner Groß', 'priceCents', 100)), 'productIds', jsonb_build_array(doener)));
  r := public.record_agent_proposals_v1(t, owner, 'sortiment', jsonb_build_array(sizes));
  assert r->'dropped'->0->>'hint' = 'unknown_product', 'archived and not restored in the batch: '||r::text;
  r := public.record_agent_proposals_v1(t, owner, 'sortiment', jsonb_build_array(
    jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', doener, 'changes', jsonb_build_object('restore', true, 'isAvailable', true))),
    sizes));
  assert jsonb_array_length(r->'proposals') = 2 and r->'dropped' = '[]'::jsonb, 'group recorded with the restore: '||r::text;
  v := md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, r->'proposals'->1->>'id'));
  assert v like 'ERR:22023:%Accept the products first%', 'the group waits for the restore: '||v;
  assert (select status from public.agent_proposals where id = (r->'proposals'->1->>'id')::uuid) = 'proposed', 'still open';
  perform md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, r->'proposals'->0->>'id'));
  v := md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, r->'proposals'->1->>'id'));
  assert (v::jsonb)->>'status' = 'accepted', 'accepted after the restore: '||v;
  grp := ((v::jsonb)->'result'->>'optionGroupId')::uuid;
  assert exists (select 1 from public.product_option_group_products where group_id = grp and product_id = doener), 'offered at the restored product';
  raise notice 'PASS MD-09 a restored product''s size group is recorded with the restore, waits for it, then offered there';
end $$;

-- 202611031401: the EK and the description of a draft are kept. A new product carries costCents and gets it as its
-- purchase price (as the editor's "Einkaufspreis (netto)"); an existing one is completed by product.update (description
-- and EK, before → after); a purchase price changed since makes it stale; no change, no proposal.
do $$
declare
  t uuid := 'b7d00000-0000-4000-8000-00000000000a';
  owner uuid := 'b7d00000-0000-4000-8001-000000000001';
  pommes uuid := 'b7d00000-0000-4000-8003-000000000021';
  kraut uuid := 'b7d00000-0000-4000-8003-000000000022';
  salat uuid := 'b7d00000-0000-4000-8003-000000000023';
  r jsonb; v text; p jsonb; created uuid;
begin
  insert into public.products(id, tenant_id, name, slug, description, price_cents, selling_price_gross_cents, selling_price_net_cents,
    tax_rate, is_available, is_sold_out, sort_order, purchase_price_net_cents) values
    (pommes, t, 'Pommes MD10', 'pommes-md10', null, 250, 250, 234, 7, true, false, 30, null),
    (kraut, t, 'Krautsalat MD10', 'krautsalat-md10', 'Frisch', 150, 150, 140, 7, true, false, 31, 30),
    (salat, t, 'Salat MD10', 'salat-md10', null, 350, 350, 327, 7, true, false, 32, 90);
  v := md.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', %L)::text $q$, t, owner, jsonb_build_array(
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Joghurtsoße MD10', 'priceCents', 50, 'taxRate', 7,
      'description', 'Hausgemacht mit Joghurt', 'costCents', 10, 'isAvailable', true)),
    jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', pommes,
      'changes', jsonb_build_object('description', 'Knusprig, mit Salz', 'costCents', 60))),
    jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', kraut, 'changes', jsonb_build_object('description', 'Frisch', 'costCents', 30))),
    jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', salat, 'changes', jsonb_build_object('costCents', 110))),
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Gratis MD10', 'priceCents', 50, 'taxRate', 7, 'costCents', 0)),
    jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', pommes, 'changes', jsonb_build_object('costCents', 'viel'))))));
  if v like 'ERR:%' then raise exception 'record failed: %', v; end if;
  r := v::jsonb;
  assert jsonb_array_length(r->'proposals') = 3, 'three kept: '||v;
  assert r->'dropped' = '[{"hint": "no_change", "index": 3}, {"hint": "invalid_price", "index": 5}, {"hint": "invalid_price", "index": 6}]'::jsonb,
    'unchanged EK and a bad EK dropped: '||(r->'dropped')::text;
  assert r->'proposals'->0->'payload' = '{"name": "Joghurtsoße MD10", "priceCents": 50, "taxRate": 7, "description": "Hausgemacht mit Joghurt",
    "costCents": 10, "isAvailable": true}'::jsonb, 'create keeps the EK: '||(r->'proposals'->0->'payload')::text;
  assert r->'proposals'->1->'payload'->'changes' = '{"description": "Knusprig, mit Salz", "costCents": 60}'::jsonb
    and r->'proposals'->1->'before' = '{"name": "Pommes MD10", "description": null, "costCents": null, "costGrossCents": null}'::jsonb, 'update: before → after: '||(r->'proposals'->1)::text;
  assert r->'proposals'->2->'payload'->'changes' = '{"costCents": 110}'::jsonb and r->'proposals'->2->'before' = '{"name": "Salat MD10", "costCents": 90, "costGrossCents": null}'::jsonb,
    'EK only: '||(r->'proposals'->2)::text;
  -- Accepted by the owner (as the person, source ai): the new product with description and purchase price.
  v := md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, r->'proposals'->0->>'id'));
  assert (v::jsonb)->>'status' = 'accepted', 'create accepted: '||v;
  created := ((v::jsonb)->'result'->>'productId')::uuid;
  assert (select description = 'Hausgemacht mit Joghurt' and purchase_price_net_cents = 10 and price_cents = 50 from public.products where id = created),
    'created with description and EK';
  v := md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, r->'proposals'->1->>'id'));
  assert (v::jsonb)->>'status' = 'accepted', 'update accepted: '||v;
  assert (select description = 'Knusprig, mit Salz' and purchase_price_net_cents = 60 and price_cents = 250 from public.products where id = pommes),
    'existing product completed, price unchanged';
  -- The purchase price changed by hand since: stale, nothing written.
  update public.products set purchase_price_net_cents = 95 where id = salat;
  v := md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, r->'proposals'->2->>'id'));
  assert (v::jsonb)->>'status' = 'stale' and (select purchase_price_net_cents from public.products where id = salat) = 95, 'stale on a changed EK: '||v;
  raise notice 'PASS MD-10 draft EK and description kept: create stores the purchase price, update completes existing products (before → after), stale when the EK changed';
end $$;

-- 202611031402: "Preise nach Formel übernehmen" is ONE proposal, accepted as a whole. A size group from the formula with
-- its base price: group and price in one accept; a price changed by hand since makes it stale (nothing written). A base
-- price from the formula for a size group the main batch creates against the kept price: waits for that group, then
-- sets the base and recomputes the surcharges so every size keeps its price.
do $$
declare
  t uuid := 'b7d00000-0000-4000-8000-00000000000a';
  owner uuid := 'b7d00000-0000-4000-8001-000000000001';
  cola uuid := 'b7d00000-0000-4000-8003-000000000031';
  ayran uuid := 'b7d00000-0000-4000-8003-000000000032';
  pide uuid := 'b7d00000-0000-4000-8003-000000000033';
  r jsonb; m jsonb; v text; grp uuid;
begin
  insert into public.products(id, tenant_id, name, slug, price_cents, selling_price_gross_cents, selling_price_net_cents, tax_rate, is_available, is_sold_out, sort_order) values
    (cola, t, 'Cola MD11', 'cola-md11', 200, 200, 168, 19, true, false, 40),
    (ayran, t, 'Ayran MD11', 'ayran-md11', 200, 200, 187, 7, true, false, 41),
    (pide, t, 'Pide MD11', 'pide-md11', 200, 200, 187, 7, true, false, 42);
  r := public.record_agent_proposals_v1(t, owner, 'sortiment', jsonb_build_array(
    jsonb_build_object('kind', 'option_group.create', 'payload', jsonb_build_object('name', 'Größe Cola MD11', 'isRequired', true, 'maxSelections', 1,
      'sizes', true, 'items', jsonb_build_array(jsonb_build_object('name', 'Cola MD11 klein', 'priceCents', 0), jsonb_build_object('name', 'Cola MD11 groß', 'priceCents', 50)),
      'productIds', jsonb_build_array(cola), 'basePriceCents', 250, 'baseFromFormula', true)),
    jsonb_build_object('kind', 'option_group.create', 'payload', jsonb_build_object('name', 'Größe Ayran MD11', 'isRequired', true, 'maxSelections', 1,
      'sizes', true, 'items', jsonb_build_array(jsonb_build_object('name', 'Ayran MD11 klein', 'priceCents', 0), jsonb_build_object('name', 'Ayran MD11 groß', 'priceCents', 50)),
      'productIds', jsonb_build_array(ayran), 'basePriceCents', 250, 'baseFromFormula', true))));
  assert jsonb_array_length(r->'proposals') = 2 and r->'dropped' = '[]'::jsonb, 'bundles recorded: '||r::text;
  assert r->'proposals'->0->'payload'->>'basePriceCents' = '250' and r->'proposals'->0->'before' = '{"name": "Cola MD11", "priceCents": 200}'::jsonb,
    'the base price is kept with its before: '||(r->'proposals'->0)::text;
  v := md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, r->'proposals'->0->>'id'));
  assert (v::jsonb)->>'status' = 'accepted', 'bundle accepted: '||v;
  grp := ((v::jsonb)->'result'->>'optionGroupId')::uuid;
  assert (select price_cents = 250 and selling_price_gross_cents = 250 and selling_price_net_cents = 210 from public.products where id = cola), 'base price set with the group';
  assert (select array_agg(i.price_override_cents order by i.sort_order) = array[0, 50] from public.product_option_group_items i where i.group_id = grp), 'sizes as proposed';
  update public.products set price_cents = 220, selling_price_gross_cents = 220 where id = ayran;
  v := md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, r->'proposals'->1->>'id'));
  assert (v::jsonb)->>'status' = 'stale' and (v::jsonb)->'result'->>'reason' = 'changed_since', 'a price changed by hand: stale: '||v;
  assert not exists (select 1 from public.product_option_groups where tenant_id = t and name = 'Größe Ayran MD11')
    and (select price_cents from public.products where id = ayran) = 220, 'nothing written';
  -- The main batch: groß 3,50 against the kept 2,00; the bundle: the formula base 2,50 with every size's price.
  m := public.record_agent_proposals_v1(t, owner, 'sortiment', jsonb_build_array(
    jsonb_build_object('kind', 'option_group.create', 'payload', jsonb_build_object('name', 'Größe Pide MD11', 'isRequired', true, 'maxSelections', 1,
      'sizes', true, 'items', jsonb_build_array(jsonb_build_object('name', 'Pide MD11 klein', 'priceCents', 0), jsonb_build_object('name', 'Pide MD11 groß', 'priceCents', 150)),
      'productIds', jsonb_build_array(pide)))));
  r := public.record_agent_proposals_v1(t, owner, 'sortiment', jsonb_build_array(
    jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', pide, 'changes', jsonb_build_object('priceCents', 250,
      'sizes', jsonb_build_object('group', 'Größe Pide MD11', 'items', jsonb_build_array(jsonb_build_object('name', 'Pide MD11 klein', 'priceCents', 250),
        jsonb_build_object('name', 'Pide MD11 groß', 'priceCents', 350))))))));
  assert jsonb_array_length(r->'proposals') = 1 and r->'proposals'->0->'payload'->'changes'->'sizes'->'items'->1->>'priceCents' = '350', 'one bundle: '||r::text;
  v := md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, r->'proposals'->0->>'id'));
  assert v like 'ERR:22023:%Accept the sizes first%' and (select price_cents from public.products where id = pide) = 200, 'waits for the size group: '||v;
  perform md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, m->'proposals'->0->>'id'));
  v := md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, r->'proposals'->0->>'id'));
  assert (v::jsonb)->>'status' = 'accepted', 'bundle accepted: '||v;
  grp := (select g.id from public.product_option_groups g where g.tenant_id = t and g.name = 'Größe Pide MD11');
  assert (select price_cents from public.products where id = pide) = 250
    and (select array_agg(i.price_override_cents order by i.sort_order) = array[0, 100] from public.product_option_group_items i where i.group_id = grp),
    'base 2,50, groß still 3,50';
  -- Only accept_agent_proposal_v1 accepts: the steps called directly are refused, nothing written.
  r := public.record_agent_proposals_v1(t, owner, 'sortiment', jsonb_build_array(
    jsonb_build_object('kind', 'option_group.create', 'payload', jsonb_build_object('name', 'Größe Ayran MD11', 'isRequired', true, 'maxSelections', 1,
      'sizes', true, 'items', jsonb_build_array(jsonb_build_object('name', 'Ayran MD11 klein', 'priceCents', 0), jsonb_build_object('name', 'Ayran MD11 groß', 'priceCents', 50)),
      'productIds', jsonb_build_array(ayran), 'basePriceCents', 250, 'baseFromFormula', true))));
  v := md.member(owner, format($q$ select public.agent_accept_proposal_steps(%L, %L)::text $q$, t, r->'proposals'->0->>'id'));
  assert v like 'ERR:42501:%accept_agent_proposal_v1%', 'the steps are not callable directly: '||v;
  assert not exists (select 1 from public.product_option_groups where tenant_id = t and name = 'Größe Ayran MD11')
    and (select status from public.agent_proposals where id = (r->'proposals'->0->>'id')::uuid) = 'proposed', 'nothing written, still open';
  v := md.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, r->'proposals'->0->>'id'));
  assert (v::jsonb)->>'status' = 'accepted' and (select price_cents from public.products where id = ayran) = 250, 'the wrapper accepts it: '||v;
  raise notice 'PASS MD-11 Preise nach Formel: one proposal, group and base price as a whole; stale when changed by hand; sizes keep their prices';
end $$;
