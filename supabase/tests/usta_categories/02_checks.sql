-- Usta im Sortiment: category proposals (rename, reorder, archive, delete), recorded by the Worker (service role) and
-- accepted or rejected by the person's click, as the caller through the same table writes as Sortiment → Kategorien,
-- audited with source ai. Owners and admins only, own restaurant only, stale against the before-value.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- Usta on for A and B.
do $$
begin
  perform public.set_kitchen_agent_v1('c4700000-0000-4000-8000-00000000000a', true, '{kitchen}', 'Betreiber, Test');
  perform public.set_usta_sortiment_v1('c4700000-0000-4000-8000-00000000000a', '{owner,admin}', 'Betreiber, Test');
  perform public.set_kitchen_agent_v1('c4700000-0000-4000-8000-00000000000b', true, '{kitchen}', 'Betreiber, Test');
  perform public.set_usta_sortiment_v1('c4700000-0000-4000-8000-00000000000b', '{owner}', 'Betreiber, Test');
end $$;

-- Recording: every category kind checked again by the database, refusals named with their hint.
do $$
declare
  t uuid := 'c4700000-0000-4000-8000-00000000000a';
  owner uuid := 'c4700000-0000-4000-8001-000000000001';
  vor uuid := 'c4700000-0000-4000-8002-000000000001';
  k2 uuid := 'c4700000-0000-4000-8002-000000000002';
  leer uuid := 'c4700000-0000-4000-8002-000000000003';
  des uuid := 'c4700000-0000-4000-8002-000000000004';
  sup uuid := 'c4700000-0000-4000-8002-000000000005';
  bei uuid := 'c4700000-0000-4000-8002-000000000006';
  elt uuid := 'c4700000-0000-4000-8002-000000000007';
  kind uuid := 'c4700000-0000-4000-8002-000000000008';
  fremd uuid := 'c4700000-0000-4000-8002-000000000009';
  r jsonb; p jsonb;
begin
  r := uc.record(t, owner, jsonb_build_array(
    jsonb_build_object('kind', 'category.rename', 'payload', jsonb_build_object('categoryId', k2, 'name', ' Getränke ')),
    jsonb_build_object('kind', 'category.rename', 'payload', jsonb_build_object('categoryId', vor, 'name', 'desserts')),
    jsonb_build_object('kind', 'category.rename', 'payload', jsonb_build_object('categoryId', vor, 'name', 'Vorspeisen')),
    jsonb_build_object('kind', 'category.reorder', 'payload', jsonb_build_object('categoryIds', jsonb_build_array(leer, vor))),
    jsonb_build_object('kind', 'category.reorder', 'payload', jsonb_build_object('categoryIds', jsonb_build_array(kind, elt, bei, sup, des, leer, k2, vor))),
    jsonb_build_object('kind', 'category.archive', 'payload', jsonb_build_object('categoryId', sup)),
    jsonb_build_object('kind', 'category.archive', 'payload', jsonb_build_object('categoryId', leer)),
    jsonb_build_object('kind', 'category.rename', 'payload', jsonb_build_object('categoryId', fremd, 'name', 'Meins')),
    jsonb_build_object('kind', 'category.delete', 'payload', jsonb_build_object('categoryId', elt)),
    jsonb_build_object('kind', 'category.delete', 'payload', jsonb_build_object('categoryId', des, 'moveToCategoryId', vor)),
    jsonb_build_object('kind', 'category.rename', 'payload', jsonb_build_object('categoryId', leer, 'name', 'Getränke')),
    jsonb_build_object('kind', 'category.delete', 'payload', jsonb_build_object('categoryId', leer)),
    jsonb_build_object('kind', 'category.reorder', 'payload', jsonb_build_object('categoryIds', jsonb_build_array(vor, kind, elt, bei, sup, des, leer, k2))),
    jsonb_build_object('kind', 'category.archive', 'payload', jsonb_build_object('categoryId', 'kein-uuid'))),
    array['rename K2', 'reorder', 'archive Leer', 'delete Desserts']);
  assert jsonb_array_length(r->'proposals') = 4, 'four kept: '||r::text;
  assert r->'dropped' = '[{"hint": "category_exists", "index": 2}, {"hint": "no_change", "index": 3}, {"hint": "invalid_proposal", "index": 4},
    {"hint": "category_not_empty", "index": 6}, {"hint": "unknown_category", "index": 8}, {"hint": "category_has_children", "index": 9},
    {"hint": "category_exists", "index": 11}, {"hint": "duplicate", "index": 12}, {"hint": "duplicate", "index": 13}, {"hint": "unknown_category", "index": 14}]'::jsonb,
    'dropped with hints: '||(r->'dropped')::text;
  p := r->'proposals'->0;
  assert p->>'kind' = 'category.rename' and p->'payload' = jsonb_build_object('categoryId', k2, 'name', 'Getränke') and p->'before' = '{"name": "K2"}'::jsonb,
    'rename: before → after with the current name: '||p::text;
  p := r->'proposals'->1;
  assert p->'before'->'categories'->0 = jsonb_build_object('id', vor, 'name', 'Vorspeisen') and jsonb_array_length(p->'before'->'categories') = 8
    and p->'payload'->'categoryIds'->0 = to_jsonb(kind), 'reorder: the current order as before: '||p::text;
  p := r->'proposals'->3;
  assert p->'before'->>'name' = 'Desserts' and p->'payload'->>'moveToCategoryId' = vor::text
    and p->'before'->'products' = jsonb_build_array(jsonb_build_object('id', 'c4700000-0000-4000-8003-000000000001', 'name', 'Baklava', 'archived', false),
      jsonb_build_object('id', 'c4700000-0000-4000-8003-000000000002', 'name', 'Alter Kuchen', 'archived', true)),
    'delete: the whole category with every product, archived ones too: '||p::text;
  raise notice 'PASS UC-01 recorded: rename (name taken, no change), complete order only, archive only when empty, delete not with subcategories, other restaurant''s category unknown, one change per category';
end $$;

-- Recording under the service role: a category a promotion or a stamp card names is not proposed for deletion.
do $$
declare
  t uuid := 'c4700000-0000-4000-8000-00000000000a';
  owner uuid := 'c4700000-0000-4000-8001-000000000001';
  sup uuid := 'c4700000-0000-4000-8002-000000000005';
  bei uuid := 'c4700000-0000-4000-8002-000000000006';
  promo uuid := gen_random_uuid();
  card uuid := gen_random_uuid();
  r jsonb;
begin
  begin
    insert into public.promotions(id, tenant_id, name, public_label, trigger, type, percent)
      values (promo, t, 'Suppenwoche', 'Suppenwoche', 'automatic', 'percent_off', 10);
    insert into public.promotion_targets(tenant_id, promotion_id, category_id) values (t, promo, sup);
    insert into public.loyalty_stamp_cards(id, tenant_id, name, stamps_required, reward_product_id)
      values (card, t, 'Beilagenkarte', 5, 'c4700000-0000-4000-8003-000000000004');
    insert into public.loyalty_stamp_card_categories(tenant_id, card_id, category_id) values (t, card, bei);
    r := uc.record(t, owner, jsonb_build_array(
      jsonb_build_object('kind', 'category.delete', 'payload', jsonb_build_object('categoryId', sup)),
      jsonb_build_object('kind', 'category.delete', 'payload', jsonb_build_object('categoryId', bei))), '{}');
    assert jsonb_array_length(r->'proposals') = 0, 'none kept: '||r::text;
    assert r->'dropped' = '[{"hint": "category_in_use", "index": 1}, {"hint": "category_in_use", "index": 2}]'::jsonb,
      'dropped as in use: '||(r->'dropped')::text;
    raise exception 'undo' using errcode = 'UCRBK';
  exception when sqlstate 'UCRBK' then null;
  end;
  raise notice 'PASS UC-01b recorded by the Worker: a category a promotion or a stamp card names is dropped with category_in_use';
end $$;

-- Rename: owners and admins of the restaurant only; as the editor writes the row; the slug stays; audited ai.
do $$
declare
  t uuid := 'c4700000-0000-4000-8000-00000000000a';
  tb uuid := 'c4700000-0000-4000-8000-00000000000b';
  owner uuid := 'c4700000-0000-4000-8001-000000000001';
  admin uuid := 'c4700000-0000-4000-8001-000000000002';
  staff uuid := 'c4700000-0000-4000-8001-000000000003';
  owner_b uuid := 'c4700000-0000-4000-8001-000000000005';
  k2 uuid := 'c4700000-0000-4000-8002-000000000002';
  v text; r jsonb;
begin
  v := uc.member(staff, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, uc.id('rename K2')));
  assert v like 'ERR:42501:%', 'staff cannot accept: '||v;
  v := uc.member(owner_b, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, tb, uc.id('rename K2')));
  assert v like 'ERR:P0002:%', 'another restaurant cannot accept A''s proposal: '||v;
  v := uc.member(owner_b, format($q$ select public.reject_agent_proposal_v1(%L, %L)::text $q$, t, uc.id('rename K2')));
  assert v like 'ERR:42501:%', 'another restaurant cannot reject A''s proposal: '||v;
  v := uc.run('anon', null, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, uc.id('rename K2')));
  assert v like 'ERR:42501:%', 'anon cannot accept: '||v;
  assert (select name from public.categories where id = k2) = 'K2', 'nothing changed by the refusals';
  r := (uc.member(admin, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, uc.id('rename K2'))))::jsonb;
  assert r->>'status' = 'accepted' and (r->>'changed')::boolean, 'accepted: '||r::text;
  assert (select name = 'Getränke' and slug = 'k2' from public.categories where id = k2), 'renamed, slug kept';
  assert exists (select 1 from public.tenant_admin_audit_events where tenant_id = t and action = 'category.renamed' and source = 'ai' and actor_user_id = admin
    and actor_role = 'admin' and target = k2::text and previous = '{"name": "K2"}'::jsonb and next->>'name' = 'Getränke'
    and next->>'proposalId' = uc.id('rename K2')::text), 'audited with source ai, before and after';
  r := (uc.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, uc.id('rename K2'))))::jsonb;
  assert r->>'status' = 'accepted' and not (r->>'changed')::boolean, 'a second click changes nothing: '||r::text;
  raise notice 'PASS UC-02 rename: owners and admins of the restaurant only, slug kept, audited ai, decided once';
end $$;

-- Stale: changed by hand after the proposal (rename and order); nothing changes.
do $$
declare
  t uuid := 'c4700000-0000-4000-8000-00000000000a';
  owner uuid := 'c4700000-0000-4000-8001-000000000001';
  vor uuid := 'c4700000-0000-4000-8002-000000000001';
  r jsonb; v text;
begin
  r := uc.record(t, owner, jsonb_build_array(jsonb_build_object('kind', 'category.rename', 'payload', jsonb_build_object('categoryId', vor, 'name', 'Starter'))),
    array['rename Vorspeisen']);
  v := uc.member(owner, format($q$ update public.categories set name = 'Kalte Vorspeisen' where id = %L returning name $q$, vor));
  assert v = 'Kalte Vorspeisen', 'renamed by hand: '||v;
  r := (uc.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, uc.id('rename Vorspeisen'))))::jsonb;
  assert r->>'status' = 'stale' and r->'result'->>'reason' = 'changed_since', 'stale: '||r::text;
  assert (select name from public.categories where id = vor) = 'Kalte Vorspeisen', 'the hand-made name stays';
  assert (select status from public.agent_proposals where id = uc.id('rename Vorspeisen')) = 'stale', 'proposal closed as stale';
  raise notice 'PASS UC-03 stale: a name changed by hand after the proposal is kept, the proposal closes as stale';
end $$;

-- Reorder: the complete order as sort_order 0, 1, 2 …; audited; a hand-made change in between makes another stale.
do $$
declare
  t uuid := 'c4700000-0000-4000-8000-00000000000a';
  owner uuid := 'c4700000-0000-4000-8001-000000000001';
  vor uuid := 'c4700000-0000-4000-8002-000000000001';
  k2 uuid := 'c4700000-0000-4000-8002-000000000002';
  kind uuid := 'c4700000-0000-4000-8002-000000000008';
  r jsonb; v text; ids uuid[];
begin
  r := (uc.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, uc.id('reorder'))))::jsonb;
  assert r->>'status' = 'accepted', 'accepted: '||r::text;
  ids := (select array_agg(id order by sort_order, name) from public.categories where tenant_id = t);
  assert ids[1] = kind and ids[7] = k2 and ids[8] = vor and (select array_agg(sort_order order by sort_order) from public.categories where tenant_id = t) = array[0,1,2,3,4,5,6,7],
    'new order: '||ids::text;
  assert exists (select 1 from public.tenant_admin_audit_events where tenant_id = t and action = 'category.reordered' and source = 'ai'
    and previous->'order'->>0 = 'Vorspeisen' and next->'order'->>0 = 'Kind'), 'audited before → after';
  -- Back to the old order as a proposal; someone moves Vorspeisen by hand first.
  ids := (select array_agg(id order by sort_order desc) from public.categories where tenant_id = t);
  r := uc.record(t, owner, jsonb_build_array(jsonb_build_object('kind', 'category.reorder', 'payload', jsonb_build_object('categoryIds', to_jsonb(ids)))), array['reorder 2']);
  v := uc.member(owner, format($q$ update public.categories set sort_order = -1 where id = %L returning name $q$, vor));
  r := (uc.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, uc.id('reorder 2'))))::jsonb;
  assert r->>'status' = 'stale' and r->'result'->>'reason' = 'changed_since', 'stale: '||r::text;
  assert (select sort_order from public.categories where id = vor) = -1, 'the hand-made order stays';
  raise notice 'PASS UC-04 reorder: sort order as proposed, audited; a hand-made change in between makes it stale';
end $$;

-- Archive: only when no product that is not archived is left; is_active false hides it from the shop and stays
-- restorable with the editor's switch; audited.
do $$
declare
  t uuid := 'c4700000-0000-4000-8000-00000000000a';
  owner uuid := 'c4700000-0000-4000-8001-000000000001';
  leer uuid := 'c4700000-0000-4000-8002-000000000003';
  sup uuid := 'c4700000-0000-4000-8002-000000000005';
  linse uuid := 'c4700000-0000-4000-8003-000000000003';
  r jsonb; v text;
begin
  assert uc.run('anon', null, format($q$ select count(*)::text from public.categories where id = %L $q$, leer)) = '1', 'Leer is in the shop before';
  r := (uc.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, uc.id('archive Leer'))))::jsonb;
  assert r->>'status' = 'accepted', 'accepted: '||r::text;
  assert (select not is_active from public.categories where id = leer), 'inactive';
  assert uc.run('anon', null, format($q$ select count(*)::text from public.categories where id = %L $q$, leer)) = '0', 'gone from the shop';
  assert exists (select 1 from public.tenant_admin_audit_events where tenant_id = t and action = 'category.archived' and source = 'ai' and target = leer::text
    and previous = '{"name": "Leer", "isActive": true}'::jsonb and next->'isActive' = 'false'::jsonb), 'audited';
  -- The batch archives the soup first: recorded; accept waits for it.
  r := uc.record(t, owner, jsonb_build_array(
    jsonb_build_object('kind', 'product.archive', 'payload', jsonb_build_object('productIds', jsonb_build_array(linse), 'categoryName', 'Suppen')),
    jsonb_build_object('kind', 'category.archive', 'payload', jsonb_build_object('categoryId', sup))), array['archive Linsensuppe', 'archive Suppen']);
  assert jsonb_array_length(r->'proposals') = 2, 'archive with the product archive of the same batch: '||r::text;
  v := uc.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, uc.id('archive Suppen')));
  assert v like 'ERR:22023:Noch Produkte in der Kategorie: Linsensuppe%', 'refused while the soup is still there: '||v;
  assert (select status from public.agent_proposals where id = uc.id('archive Suppen')) = 'proposed' and (select is_active from public.categories where id = sup),
    'still open, nothing changed';
  r := (uc.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, uc.id('archive Linsensuppe'))))::jsonb;
  r := (uc.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, uc.id('archive Suppen'))))::jsonb;
  assert r->>'status' = 'accepted' and (select not is_active from public.categories where id = sup), 'archived after the product: '||r::text;
  -- Restore as by hand (the editor's switch).
  v := uc.member(owner, format($q$ update public.categories set is_active = true where id = %L returning is_active::text $q$, sup));
  assert v = 'true', 'restorable by hand: '||v;
  raise notice 'PASS UC-05 archive: empty categories only (or emptied by the same batch first), out of the shop, restorable, audited';
end $$;

-- Delete with products: the person chooses (move or archive); nothing is left for the foreign key; audited with the
-- before snapshot.
do $$
declare
  t uuid := 'c4700000-0000-4000-8000-00000000000a';
  owner uuid := 'c4700000-0000-4000-8001-000000000001';
  vor uuid := 'c4700000-0000-4000-8002-000000000001';
  des uuid := 'c4700000-0000-4000-8002-000000000004';
  bei uuid := 'c4700000-0000-4000-8002-000000000006';
  fremd uuid := 'c4700000-0000-4000-8002-000000000009';
  baklava uuid := 'c4700000-0000-4000-8003-000000000001';
  kuchen uuid := 'c4700000-0000-4000-8003-000000000002';
  pommes uuid := 'c4700000-0000-4000-8003-000000000004';
  r jsonb; v text;
begin
  v := uc.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, uc.id('delete Desserts')));
  assert v like 'ERR:22023:%' and v like '%first%', 'a choice is needed first: '||v;
  v := uc.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L, null, %L)::text $q$, t, uc.id('delete Desserts'),
    jsonb_build_object('products', 'move', 'categoryId', des)));
  assert v like 'ERR:22023:%', 'not into itself: '||v;
  v := uc.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L, null, %L)::text $q$, t, uc.id('delete Desserts'),
    jsonb_build_object('products', 'move', 'categoryId', fremd)));
  assert v like 'ERR:22023:%', 'not into another restaurant''s category: '||v;
  v := uc.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L, null, %L)::text $q$, t, uc.id('delete Desserts'), '{"products": "drop"}'));
  assert v like 'ERR:22023:%', 'only move or archive: '||v;
  assert exists (select 1 from public.categories where id = des) and (select count(*) from public.products where category_id = des) = 2, 'nothing changed yet';
  r := (uc.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L, null, %L)::text $q$, t, uc.id('delete Desserts'),
    jsonb_build_object('products', 'move', 'categoryId', vor))))::jsonb;
  assert r->>'status' = 'accepted', 'accepted: '||r::text;
  assert not exists (select 1 from public.categories where id = des), 'deleted';
  assert (select bool_and(category_id = vor) from public.products where id in (baklava, kuchen)), 'both products moved, none without category';
  assert (select archived_at is not null from public.products where id = kuchen) and (select archived_at is null from public.products where id = baklava),
    'archive state unchanged by a move';
  assert exists (select 1 from public.tenant_admin_audit_events where tenant_id = t and action = 'category.deleted' and source = 'ai' and target = des::text
    and previous->>'name' = 'Desserts' and previous->>'slug' = 'desserts' and jsonb_array_length(previous->'products') = 2
    and next->>'products' = 'move' and next->>'categoryId' = vor::text), 'audited with the before snapshot and the choice';

  -- Archive the products, then delete.
  r := uc.record(t, owner, jsonb_build_array(jsonb_build_object('kind', 'category.delete', 'payload', jsonb_build_object('categoryId', bei))), array['delete Beilagen']);
  r := (uc.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L, null, %L)::text $q$, t, uc.id('delete Beilagen'), '{"products": "archive"}')))::jsonb;
  assert r->>'status' = 'accepted', 'accepted: '||r::text;
  assert not exists (select 1 from public.categories where id = bei), 'deleted';
  assert (select archived_at is not null and category_id is null and not is_available from public.products where id = pommes), 'Pommes archived, out of the category';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'product.archived' and source = 'ai' and target = pommes::text
    and next->>'proposalId' = uc.id('delete Beilagen')::text), 'the archive audited ai like by hand';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'category.deleted' and target = bei::text and next->>'products' = 'archive'
    and previous->'products' = jsonb_build_array(jsonb_build_object('id', pommes, 'name', 'Pommes', 'archived', false))), 'delete audited with the snapshot';
  raise notice 'PASS UC-06 delete with products: a choice first (move to another own category or archive), products never left to the foreign key, audited';
end $$;

-- Delete: empty; stale when a product came in; reject changes nothing.
do $$
declare
  t uuid := 'c4700000-0000-4000-8000-00000000000a';
  owner uuid := 'c4700000-0000-4000-8001-000000000001';
  vor uuid := 'c4700000-0000-4000-8002-000000000001';
  k2 uuid := 'c4700000-0000-4000-8002-000000000002';
  leer uuid := 'c4700000-0000-4000-8002-000000000003';
  r jsonb; v text;
begin
  r := uc.record(t, owner, jsonb_build_array(
    jsonb_build_object('kind', 'category.delete', 'payload', jsonb_build_object('categoryId', leer)),
    jsonb_build_object('kind', 'category.delete', 'payload', jsonb_build_object('categoryId', k2)),
    jsonb_build_object('kind', 'category.delete', 'payload', jsonb_build_object('categoryId', vor))),
    array['delete Leer', 'delete Getränke', 'delete Vorspeisen']);
  r := (uc.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, uc.id('delete Leer'))))::jsonb;
  assert r->>'status' = 'accepted' and not exists (select 1 from public.categories where id = leer), 'empty: deleted without a choice: '||r::text;
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'category.deleted' and target = leer::text and previous->>'name' = 'Leer'
    and previous->'products' = '[]'::jsonb), 'audited';
  -- A product came into Getränke after the card was made.
  v := uc.member(owner, format($q$ insert into public.products(tenant_id, category_id, name, slug, price_cents) values (%L, %L, 'Ayran', 'ayran', 250) returning name $q$, t, k2));
  assert v = 'Ayran', 'product added by hand: '||v;
  r := (uc.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L, null, '{"products": "archive"}')::text $q$, t, uc.id('delete Getränke'))))::jsonb;
  assert r->>'status' = 'stale' and r->'result'->>'reason' = 'changed_since', 'stale: '||r::text;
  assert exists (select 1 from public.categories where id = k2) and (select archived_at is null from public.products where name = 'Ayran' and tenant_id = t),
    'nothing deleted or archived';
  r := (uc.member(owner, format($q$ select public.reject_agent_proposal_v1(%L, %L)::text $q$, t, uc.id('delete Vorspeisen'))))::jsonb;
  assert r->>'status' = 'rejected' and exists (select 1 from public.categories where id = vor), 'rejected, the category stays: '||r::text;
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'agent_proposal.rejected' and source = 'ai' and next->>'kind' = 'category.delete'),
    'reject audited';
  r := (uc.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, uc.id('delete Vorspeisen'))))::jsonb;
  assert r->>'status' = 'rejected' and not (r->>'changed')::boolean and exists (select 1 from public.categories where id = vor), 'a rejected one cannot be accepted';
  raise notice 'PASS UC-07 delete: empty without a choice, stale when a product came in, reject changes nothing';
end $$;

-- The earlier kinds still run through the renamed checks (product.create into an existing category).
do $$
declare
  t uuid := 'c4700000-0000-4000-8000-00000000000a';
  owner uuid := 'c4700000-0000-4000-8001-000000000001';
  vor uuid := 'c4700000-0000-4000-8002-000000000001';
  r jsonb;
begin
  r := uc.record(t, owner, jsonb_build_array(
    jsonb_build_object('kind', 'category.create', 'payload', jsonb_build_object('name', 'Grill')),
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Sigara Börek', 'priceCents', 590, 'taxRate', 7, 'categoryId', vor))),
    array['create Grill', 'create Börek']);
  assert jsonb_array_length(r->'proposals') = 2 and r->'dropped' = '[]'::jsonb, 'earlier kinds unchanged: '||r::text;
  r := (uc.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L, 7)::text $q$, t, uc.id('create Börek'))))::jsonb;
  assert r->>'status' = 'accepted' and exists (select 1 from public.products where name = 'Sigara Börek' and category_id = vor), 'product accepted: '||r::text;
  raise notice 'PASS UC-08 earlier proposal kinds unchanged';
end $$;
