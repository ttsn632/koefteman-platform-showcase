-- Usta in Sortiment: sequential checks of the release, the read model, recording proposals (service role only) and
-- accepting or rejecting them (role matrix, other restaurant, stale, expired, same triggers as by hand, audit source ai).
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- Off by default: nobody released, no read, nothing recorded.
do $$
declare
  t uuid := 'a9f00000-0000-4000-8000-00000000000a';
  owner uuid := 'a9f00000-0000-4000-8001-000000000001';
  v text;
begin
  assert (select count(*) = 0 from public.tenant_kitchen_agent_settings), 'the migration switches no restaurant on (none is Köfteman with the kitchen agent on)';
  v := us.member(owner, format($q$ select public.usta_sortiment_access_v1(%L)::text $q$, t));
  assert v::jsonb = '{"enabled": false, "released": false, "role": "owner"}'::jsonb, 'access while off: '||v;
  v := us.member(owner, format($q$ select public.usta_sortiment_read_v1(%L)::text $q$, t));
  assert v like 'ERR:42501:%', 'no read while off: '||v;
  v := us.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', '[{"kind":"category.create","payload":{"name":"Getränke"}}]')::text $q$, t, owner));
  assert v like 'ERR:42501:%', 'nothing recorded while off: '||v;
  raise notice 'PASS US-01 off by default: no release, no read, nothing recorded';
end $$;

-- Closed doors: tenants cannot release Sortiment, read the settings, record proposals or write the table; anon nothing.
do $$
declare
  t uuid := 'a9f00000-0000-4000-8000-00000000000a';
  owner uuid := 'a9f00000-0000-4000-8001-000000000001';
  v text;
begin
  v := us.member(owner, format($q$ select public.set_usta_sortiment_v1(%L, '{owner}', 'owner')::text $q$, t));
  assert v like 'ERR:42501:%', 'owner cannot release Sortiment: '||v;
  v := us.member(owner, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', '[{"kind":"category.create","payload":{"name":"X"}}]')::text $q$, t, owner));
  assert v like 'ERR:42501:%', 'a person cannot forge a proposal: '||v;
  v := us.member(owner, format($q$ insert into public.agent_proposals(tenant_id, area, kind, payload, batch_id) values (%L, 'sortiment', 'category.create', '{}', gen_random_uuid()) returning id::text $q$, t));
  assert v like 'ERR:42501:%', 'no insert through the Data API: '||v;
  v := us.member(owner, format($q$ select public.usta_sortiment_role(%L)::text $q$, t));
  assert v like 'ERR:42501:%', 'internal gate not callable: '||v;
  v := us.member(owner, format($q$ select public.agent_proposal_checked(%L, '{}', '{}')::text $q$, t));
  assert v like 'ERR:42501:%', 'internal check not callable: '||v;
  v := us.run('anon', null, format($q$ select public.usta_sortiment_access_v1(%L)::text $q$, t));
  assert v like 'ERR:42501:%', 'anon: access: '||v;
  v := us.run('anon', null, format($q$ select public.accept_agent_proposal_v1(%L, gen_random_uuid())::text $q$, t));
  assert v like 'ERR:42501:%', 'anon: accept: '||v;
  v := us.run('anon', null, $q$ select count(*)::text from public.agent_proposals $q$);
  assert v like 'ERR:42501:%', 'anon: table: '||v;
  raise notice 'PASS US-02 release, settings, recording and the table are closed to tenants; anon reaches nothing';
end $$;

-- The operator: only owner and admin can be released; audited; switch, orders roles and budget stay as they are.
do $$
declare
  t uuid := 'a9f00000-0000-4000-8000-00000000000a';
  v text;
begin
  v := us.run('service_role', null, format($q$ select public.set_usta_sortiment_v1(%L, '{kitchen}', 'Betreiber')::text $q$, t));
  assert v like 'ERR:22023:%', 'kitchen cannot be released for Sortiment: '||v;
  perform public.set_kitchen_agent_v1(t, true, '{kitchen}', 'Betreiber, Test');
  v := us.run('service_role', null, format($q$ select public.set_usta_sortiment_v1(%L, '{admin,owner}', 'Betreiber, Test')::text $q$, t));
  assert v::jsonb = jsonb_build_object('tenantId', t, 'enabled', true, 'sortimentReleasedRoles', '["owner","admin"]'::jsonb), 'released: '||v;
  assert (select released_roles = '{kitchen}' and daily_budget_eur = 1.00 from public.tenant_kitchen_agent_settings where tenant_id = t), 'orders roles and budget kept';
  assert (select count(*) = 1 from public.platform_audit_events where action = 'usta.sortiment_set' and next->>'tenantId' = t::text), 'audited';
  raise notice 'PASS US-03 operator releases owner and admin for Sortiment (audited); kitchen cannot be released there';
end $$;

-- Role matrix: owner and admin are released; staff and kitchen are not (kitchen keeps its orders release); B is off.
do $$
declare
  t uuid := 'a9f00000-0000-4000-8000-00000000000a';
  tb uuid := 'a9f00000-0000-4000-8000-00000000000b';
  owner uuid := 'a9f00000-0000-4000-8001-000000000001';
  admin uuid := 'a9f00000-0000-4000-8001-000000000002';
  staff uuid := 'a9f00000-0000-4000-8001-000000000003';
  kitchen uuid := 'a9f00000-0000-4000-8001-000000000004';
  owner_b uuid := 'a9f00000-0000-4000-8001-000000000005';
  v text; r jsonb;
begin
  assert (us.member(owner, format($q$ select public.usta_sortiment_access_v1(%L)::text $q$, t)))::jsonb->>'released' = 'true', 'owner released';
  assert (us.member(admin, format($q$ select public.usta_sortiment_access_v1(%L)::text $q$, t)))::jsonb->>'released' = 'true', 'admin released';
  assert (us.member(staff, format($q$ select public.usta_sortiment_access_v1(%L)::text $q$, t)))::jsonb->>'released' = 'false', 'staff not';
  assert (us.member(kitchen, format($q$ select public.usta_sortiment_access_v1(%L)::text $q$, t)))::jsonb->>'released' = 'false', 'kitchen not';
  assert (us.member(kitchen, format($q$ select public.kitchen_agent_access_v1(%L)::text $q$, t)))::jsonb->>'released' = 'true', 'kitchen keeps orders';
  v := us.member(kitchen, format($q$ select public.usta_sortiment_read_v1(%L)::text $q$, t));
  assert v like 'ERR:42501:%' and v like '%Sortiment%', 'kitchen cannot read the catalog through Usta: '||v;
  v := us.member(owner_b, format($q$ select public.usta_sortiment_read_v1(%L)::text $q$, t));
  assert v like 'ERR:42501:%', 'another restaurant''s owner reads nothing: '||v;
  v := us.member(owner, format($q$ select public.usta_sortiment_read_v1(%L)::text $q$, tb));
  assert v like 'ERR:42501:%', 'owner of A reads nothing of B: '||v;
  r := (us.member(owner, format($q$ select public.usta_sortiment_read_v1(%L)::text $q$, t)))::jsonb;
  assert jsonb_array_length(r->'products') = 2 and jsonb_array_length(r->'categories') = 1 and (r->>'productCount')::int = 2, 'A''s catalog only: '||r::text;
  assert (select bool_and(not (p ? 'purchasePriceNetCents') and not (p ? 'sku') and (p ? 'foodInfo')) from jsonb_array_elements(r->'products') p), 'explicit columns only';
  raise notice 'PASS US-04 role matrix: owner and admin released, staff and kitchen not (kitchen keeps orders); other restaurant refused';
end $$;

-- Recording (service role, as the Worker): checked again, before-values from the database, bad ones dropped with a hint.
create table us.ids(name text primary key, id uuid);
grant select on us.ids to authenticated;
do $$
declare
  t uuid := 'a9f00000-0000-4000-8000-00000000000a';
  owner uuid := 'a9f00000-0000-4000-8001-000000000001';
  kitchen uuid := 'a9f00000-0000-4000-8001-000000000004';
  koefte uuid := 'a9f00000-0000-4000-8003-000000000001';
  ayran uuid := 'a9f00000-0000-4000-8003-000000000002';
  foreign_product uuid := 'a9f00000-0000-4000-8003-000000000003';
  v text; r jsonb; p jsonb;
begin
  v := us.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', '[{"kind":"category.create","payload":{"name":"X"}}]')::text $q$, t, kitchen));
  assert v like 'ERR:42501:%', 'not recorded for a kitchen person: '||v;
  v := us.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', %L)::text $q$, t, owner, jsonb_build_array(
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Cola', 'priceCents', 250, 'categoryName', 'Getränke')),
    jsonb_build_object('kind', 'category.create', 'payload', jsonb_build_object('name', 'Getränke')),
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Fanta', 'priceCents', 250, 'taxRate', 19, 'categoryName', 'Getränke', 'description', 'Eiskalt')),
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Salat', 'priceCents', 590, 'taxRate', 7, 'description', 'Glutenfrei und vegan')),
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Ayran', 'priceCents', 250)),
    jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', koefte, 'changes', jsonb_build_object('priceCents', 1350, 'description', 'Mit Reis und Salat'))),
    jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', foreign_product, 'changes', jsonb_build_object('priceCents', 1))),
    jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', ayran, 'changes', jsonb_build_object('priceCents', 250))),
    jsonb_build_object('kind', 'product.listing', 'payload', jsonb_build_object('productId', ayran, 'isAvailable', false)),
    jsonb_build_object('kind', 'product.archive', 'payload', jsonb_build_object('productId', ayran)))));
  if v like 'ERR:%' then raise exception 'record failed: %', v; end if;
  r := v::jsonb;
  assert jsonb_array_length(r->'proposals') = 4, 'four kept: '||v;
  assert r->'dropped' = '[{"hint": "unknown_category", "index": 1}, {"hint": "invalid_description", "index": 4}, {"hint": "product_exists", "index": 5},
    {"hint": "unknown_product", "index": 7}, {"hint": "no_change", "index": 8}, {"hint": "invalid_proposal", "index": 10}]'::jsonb, 'dropped with hints: '||(r->'dropped')::text;
  for p in select value from jsonb_array_elements(r->'proposals') loop
    insert into us.ids values (coalesce(p->'payload'->>'name', p->>'kind'), (p->>'id')::uuid);
  end loop;
  p := (select value from jsonb_array_elements(r->'proposals') where value->>'kind' = 'product.update');
  assert p->'before' = '{"name": "Köfte Teller", "priceCents": 1200, "description": "Mit Reis"}'::jsonb, 'before from the database: '||(p->'before')::text;
  assert (select count(distinct batch_id) = 1 and bool_and(status = 'proposed' and requested_by = owner and expires_at > now() + interval '6 days')
    from public.agent_proposals where tenant_id = t), 'one batch, proposed, 7 days';
  raise notice 'PASS US-05 recording: service role only, released person only, checked again (claims, existing, foreign, no change, a malformed archive dropped)';
end $$;

-- Reading: owners and admins see the proposals; staff and other restaurants do not.
do $$
declare
  t uuid := 'a9f00000-0000-4000-8000-00000000000a';
  admin uuid := 'a9f00000-0000-4000-8001-000000000002';
  staff uuid := 'a9f00000-0000-4000-8001-000000000003';
  owner_b uuid := 'a9f00000-0000-4000-8001-000000000005';
begin
  assert us.member(admin, $q$ select count(*)::text from public.agent_proposals $q$) = '4', 'admin sees them';
  assert us.member(staff, $q$ select count(*)::text from public.agent_proposals $q$) = '0', 'staff does not';
  assert us.member(owner_b, $q$ select count(*)::text from public.agent_proposals $q$) = '0', 'B does not';
  raise notice 'PASS US-06 proposals readable by owners and admins of the restaurant only';
end $$;

-- Accept: role matrix and other restaurant refused; the product waits for its category; categories first, then the
-- product; the same insert as the editor; audit source ai; a second accept changes nothing.
do $$
declare
  t uuid := 'a9f00000-0000-4000-8000-00000000000a';
  tb uuid := 'a9f00000-0000-4000-8000-00000000000b';
  owner uuid := 'a9f00000-0000-4000-8001-000000000001';
  admin uuid := 'a9f00000-0000-4000-8001-000000000002';
  staff uuid := 'a9f00000-0000-4000-8001-000000000003';
  kitchen uuid := 'a9f00000-0000-4000-8001-000000000004';
  owner_b uuid := 'a9f00000-0000-4000-8001-000000000005';
  cat uuid := (select id from us.ids where name = 'Getränke');
  fanta uuid := (select id from us.ids where name = 'Fanta');
  v text; r jsonb; new_cat uuid; new_product uuid;
begin
  v := us.member(staff, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, cat));
  assert v like 'ERR:42501:%', 'staff cannot accept: '||v;
  v := us.member(kitchen, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, cat));
  assert v like 'ERR:42501:%', 'kitchen cannot accept: '||v;
  v := us.member(owner_b, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, tb, cat));
  assert v like 'ERR:42501:%', 'B (switched off) cannot accept: '||v;
  perform public.set_kitchen_agent_v1(tb, true, '{kitchen}', 'Betreiber, Test');
  perform public.set_usta_sortiment_v1(tb, '{owner}', 'Betreiber, Test');
  v := us.member(owner_b, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, tb, cat));
  assert v like 'ERR:P0002:%', 'B cannot accept A''s proposal under its own restaurant: '||v;
  v := us.member(owner_b, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, cat));
  assert v like 'ERR:42501:%', 'B''s owner cannot accept for A: '||v;
  v := us.member(owner_b, format($q$ select public.reject_agent_proposal_v1(%L, %L)::text $q$, t, cat));
  assert v like 'ERR:42501:%', 'B''s owner cannot reject for A: '||v;
  assert (select status = 'proposed' from public.agent_proposals where id = cat), 'still proposed';

  v := us.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, fanta));
  assert v like 'ERR:22023:%' and not exists (select 1 from public.products where name = 'Fanta'), 'the product waits for its category: '||v;

  r := (us.member(admin, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, cat)))::jsonb;
  assert r->>'status' = 'accepted' and (r->>'changed')::boolean, 'category accepted: '||r::text;
  new_cat := (r->'result'->>'categoryId')::uuid;
  assert exists (select 1 from public.categories where id = new_cat and tenant_id = t and name = 'Getränke' and slug = 'getranke' and is_active), 'category row';
  r := (us.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, fanta)))::jsonb;
  assert r->>'status' = 'accepted', 'product accepted: '||r::text;
  new_product := (r->'result'->>'productId')::uuid;
  assert exists (select 1 from public.products where id = new_product and tenant_id = t and category_id = new_cat and slug = 'fanta'
    and price_cents = 250 and selling_price_gross_cents = 250 and selling_price_net_cents = 210 and tax_rate = 19 and is_available
    and description = 'Eiskalt' and image_alt = 'Fanta'), 'product row as the editor writes it';
  assert (select decided_by = owner and decided_role = 'owner' and decided_at is not null from public.agent_proposals where id = fanta), 'decided by';
  assert exists (select 1 from public.tenant_admin_audit_events where tenant_id = t and source = 'ai' and action = 'category.created'
    and actor_user_id = admin and actor_role = 'admin' and target = new_cat::text and next->>'proposalId' = cat::text), 'category audited with source ai';
  assert exists (select 1 from public.tenant_admin_audit_events where tenant_id = t and source = 'ai' and action = 'product.created'
    and actor_user_id = owner and target = new_product::text and (next->>'priceCents')::int = 250), 'product audited with source ai';
  r := (us.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, fanta)))::jsonb;
  assert r->>'status' = 'accepted' and not (r->>'changed')::boolean, 'second accept changes nothing: '||r::text;
  assert (select count(*) = 1 from public.products where tenant_id = t and name = 'Fanta'), 'one product';
  raise notice 'PASS US-07 accept: staff, kitchen and other restaurants refused; category first; same insert as the editor; audit source ai; once only';
end $$;

-- The same triggers as by hand: the price change of a HelloCash-linked product queues its article push; the listing
-- proposal is the switch "Im Shop" (off), never a delete.
do $$
declare
  t uuid := 'a9f00000-0000-4000-8000-00000000000a';
  owner uuid := 'a9f00000-0000-4000-8001-000000000001';
  koefte uuid := 'a9f00000-0000-4000-8003-000000000001';
  ayran uuid := 'a9f00000-0000-4000-8003-000000000002';
  upd uuid := (select id from us.ids where name = 'product.update');
  arch uuid := (select id from us.ids where name = 'product.listing');
  r jsonb; jobs integer := (select count(*) from public.integration_jobs where subject_id = koefte and kind = 'article.push');
begin
  r := (us.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, upd)))::jsonb;
  assert r->>'status' = 'accepted', 'update accepted: '||r::text;
  assert exists (select 1 from public.products where id = koefte and price_cents = 1350 and selling_price_gross_cents = 1350
    and selling_price_net_cents = 1262 and description = 'Mit Reis und Salat' and tax_rate = 7), 'price, net from its VAT rate, description';
  assert (select count(*) from public.integration_jobs where subject_id = koefte and kind = 'article.push') = jobs + 1, 'HelloCash push queued by the trigger';
  assert exists (select 1 from public.tenant_admin_audit_events where tenant_id = t and source = 'ai' and action = 'product.updated' and target = koefte::text
    and (previous->>'priceCents')::int = 1200 and (next->>'priceCents')::int = 1350), 'update audited before/after';
  r := (us.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, arch)))::jsonb;
  assert r->>'status' = 'accepted', 'listing accepted: '||r::text;
  assert exists (select 1 from public.products where id = ayran and not is_available), 'out of the shop, still there';
  assert exists (select 1 from public.tenant_admin_audit_events where tenant_id = t and source = 'ai' and action = 'product.listing_changed' and target = ayran::text
    and previous->>'isAvailable' = 'true' and next->>'isAvailable' = 'false'), 'listing audited';
  raise notice 'PASS US-08 same path as by hand: HelloCash trigger fires on the price change; listing = Im Shop aus, never deleted';
end $$;

-- Stale and expired: a changed before-value or an old proposal changes nothing.
do $$
declare
  t uuid := 'a9f00000-0000-4000-8000-00000000000a';
  owner uuid := 'a9f00000-0000-4000-8001-000000000001';
  koefte uuid := 'a9f00000-0000-4000-8003-000000000001';
  r jsonb; p1 uuid; p2 uuid; v text;
begin
  r := public.record_agent_proposals_v1(t, owner, 'sortiment', jsonb_build_array(
    jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', koefte, 'changes', jsonb_build_object('priceCents', 1400))),
    jsonb_build_object('kind', 'category.create', 'payload', jsonb_build_object('name', 'Desserts'))));
  p1 := (r->'proposals'->0->>'id')::uuid; p2 := (r->'proposals'->1->>'id')::uuid;
  -- By hand in the meantime: the owner changes the price in the editor.
  v := us.member(owner, format($q$ update public.products set price_cents = 1450, selling_price_gross_cents = 1450 where id = %L returning id::text $q$, koefte));
  r := (us.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, p1)))::jsonb;
  assert r->>'status' = 'stale' and not (r->>'changed')::boolean and r->'result'->>'reason' = 'changed_since', 'stale: '||r::text;
  assert (select price_cents = 1450 from public.products where id = koefte), 'nothing changed';
  assert (select status = 'stale' and decided_by = owner from public.agent_proposals where id = p1), 'stored as stale';
  update public.agent_proposals set expires_at = now() - interval '1 minute' where id = p2;
  r := (us.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, p2)))::jsonb;
  assert r->>'status' = 'expired' and not (r->>'changed')::boolean, 'expired: '||r::text;
  assert not exists (select 1 from public.categories where tenant_id = t and name = 'Desserts'), 'no category';
  raise notice 'PASS US-09 stale (before-value changed) and expired (7 days) change nothing';
end $$;

-- A product whose new category ended stale (the category was created by hand meanwhile) is still accepted into that
-- category; with neither an accepted proposal nor such a category it keeps waiting.
do $$
declare
  t uuid := 'a9f00000-0000-4000-8000-00000000000a';
  owner uuid := 'a9f00000-0000-4000-8001-000000000001';
  r jsonb; cat_p uuid; pide uuid; lone uuid; by_hand uuid; v text;
begin
  r := public.record_agent_proposals_v1(t, owner, 'sortiment', jsonb_build_array(
    jsonb_build_object('kind', 'category.create', 'payload', jsonb_build_object('name', 'Pide')),
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Vegetarische Pide', 'priceCents', 890, 'categoryName', 'Pide'))));
  assert jsonb_array_length(r->'proposals') = 2 and r->'dropped' = '[]'::jsonb, 'an owner-given name with vegetarisch is recorded: '||r::text;
  cat_p := (r->'proposals'->0->>'id')::uuid; pide := (r->'proposals'->1->>'id')::uuid;
  r := public.record_agent_proposals_v1(t, owner, 'sortiment', jsonb_build_array(
    jsonb_build_object('kind', 'category.create', 'payload', jsonb_build_object('name', 'Suppen')),
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Linsensuppe', 'priceCents', 550, 'categoryName', 'Suppen'))));
  lone := (r->'proposals'->1->>'id')::uuid;
  v := us.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, lone));
  assert v = 'ERR:22023:Accept the category first', 'no accepted proposal and no such category: waits: '||v;
  -- By hand in the meantime: the owner creates the category in the Kategorien tab.
  by_hand := (us.member(owner, format($q$ insert into public.categories(tenant_id, name, slug, sort_order, is_active) values (%L, 'pide', 'pide', 50, true) returning id::text $q$, t)))::uuid;
  r := (us.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, cat_p)))::jsonb;
  assert r->>'status' = 'stale' and r->'result'->>'reason' = 'category_exists', 'the category proposal is stale: '||r::text;
  r := (us.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, pide)))::jsonb;
  assert r->>'status' = 'accepted', 'the product is accepted into the existing category: '||r::text;
  assert exists (select 1 from public.products where id = (r->'result'->>'productId')::uuid and category_id = by_hand and name = 'Vegetarische Pide'), 'in the category made by hand';
  raise notice 'PASS US-09b a product whose category proposal went stale lands in the category of that name; none: still waits';
end $$;

-- Reject changes nothing; staff cannot; the bookkeeping helper cannot be called on its own.
do $$
declare
  t uuid := 'a9f00000-0000-4000-8000-00000000000a';
  owner uuid := 'a9f00000-0000-4000-8001-000000000001';
  staff uuid := 'a9f00000-0000-4000-8001-000000000003';
  r jsonb; p uuid; p2 uuid; v text;
begin
  r := public.record_agent_proposals_v1(t, owner, 'sortiment', '[{"kind":"category.create","payload":{"name":"Suppen"}},{"kind":"category.create","payload":{"name":"Saucen"}}]');
  p := (r->'proposals'->0->>'id')::uuid; p2 := (r->'proposals'->1->>'id')::uuid;
  v := us.member(owner, format($q$ select public.agent_proposal_settle(%L, %L, 'accepted', 'x', null, null, null)::text $q$, t, p));
  assert v like 'ERR:42501:%' and v like '%not opened%', 'settle alone is refused: '||v;
  assert (select status = 'proposed' from public.agent_proposals where id = p), 'still proposed';
  v := us.member(staff, format($q$ select public.reject_agent_proposal_v1(%L, %L)::text $q$, t, p));
  assert v like 'ERR:42501:%', 'staff cannot reject: '||v;
  r := (us.member(owner, format($q$ select public.reject_agent_proposal_v1(%L, %L)::text $q$, t, p)))::jsonb;
  assert r->>'status' = 'rejected', 'rejected: '||r::text;
  assert not exists (select 1 from public.categories where tenant_id = t and name = 'Suppen'), 'nothing created';
  assert exists (select 1 from public.tenant_admin_audit_events where tenant_id = t and source = 'ai' and action = 'agent_proposal.rejected' and next->>'proposalId' = p::text), 'audited';
  r := (us.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, p)))::jsonb;
  assert r->>'status' = 'rejected' and not (r->>'changed')::boolean, 'accept after reject changes nothing';
  -- Switched off: accept refused, reject still works.
  perform public.set_kitchen_agent_v1(t, false, '{kitchen}', 'Betreiber, Test');
  v := us.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, p2));
  assert v like 'ERR:42501:%', 'switched off: accept refused: '||v;
  r := (us.member(owner, format($q$ select public.reject_agent_proposal_v1(%L, %L)::text $q$, t, p2)))::jsonb;
  assert r->>'status' = 'rejected', 'switched off: reject works';
  raise notice 'PASS US-10 reject changes nothing (owner/admin, also when off); settle cannot be called on its own; off refuses accept';
end $$;
