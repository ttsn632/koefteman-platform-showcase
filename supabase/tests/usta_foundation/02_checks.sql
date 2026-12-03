-- Usta-Fundament (Schritt 0) checks: areas and switches (default off, Mint prepared off), the central role matrix
-- (each role x area x action, server-side), today's releases carried over unchanged (Köfteman), owner-only delete,
-- the guided flow's progress, the platform console's read.
\set ON_ERROR_STOP on

-- The matrix the owner decided (03.11.2026), as this test expects it. Any other (role, area) has no Usta.
create table uf.expected(area text, role public.user_role, access text, primary key (area, role));
insert into uf.expected values
  ('sortiment','owner','propose'), ('sortiment','admin','propose'),
  ('orders','owner','propose'), ('orders','admin','propose'), ('orders','kitchen','propose'), ('orders','staff','read'), ('orders','cashier','read'),
  ('hours','owner','propose'), ('hours','admin','propose'), ('hours','staff','read'), ('hours','cashier','read'),
  ('delivery','owner','propose'), ('delivery','admin','propose'),
  ('promotions','owner','propose'), ('promotions','admin','propose'),
  ('loyalty','owner','propose'), ('loyalty','admin','propose'),
  ('stats','owner','read'), ('stats','admin','read'),
  -- Belege (Stufe 1, migration 202612022101).
  ('documents','owner','propose'), ('documents','admin','propose'),
  -- Arbeitszeiten and HACCP (Stufe 3, migration 202612030101).
  ('staff','owner','propose'), ('staff','admin','propose'), ('haccp','owner','propose'), ('haccp','admin','propose'),
  -- E-Mails (202612030231_usta_mail.sql, docs/USTA_MAIL.md): owners and admins only.
  ('mail','owner','propose'), ('mail','admin','propose');
create table uf.people(role public.user_role primary key, user_id uuid not null);
insert into uf.people values
  ('owner','c5800000-0000-4000-8001-000000000001'), ('admin','c5800000-0000-4000-8001-000000000002'),
  ('staff','c5800000-0000-4000-8001-000000000003'), ('kitchen','c5800000-0000-4000-8001-000000000004'),
  ('driver','c5800000-0000-4000-8001-000000000005'), ('cashier','c5800000-0000-4000-8001-000000000006');

-- UF-01 Off by default: eleven areas (Belege since 202612022101, Arbeitszeiten and HACCP since 202612030101, E-Mails since 202612030231) in the owner's order, a row per restaurant and area, all off; a new business (Mint)
-- gets its rows off; nobody switches through the Data API.
do $$
declare t uuid := 'c5800000-0000-4000-8000-00000000000a'; owner uuid := 'c5800000-0000-4000-8001-000000000001'; v text; r jsonb; mint uuid;
begin
  assert (select string_agg(area, ',' order by sort_order) from public.usta_areas) = 'sortiment,orders,hours,delivery,promotions,loyalty,stats,documents,staff,haccp,mail', 'areas in order';
  assert (select count(*) from public.usta_role_matrix) = (select count(*) from uf.expected)
     and not exists (select area, role, access from public.usta_role_matrix except select area, role, access from uf.expected), 'matrix as decided';
  assert (select count(*) from public.tenant_usta_areas where tenant_id = t) = 11 and not exists (select 1 from public.tenant_usta_areas where enabled), 'all off';
  insert into public.tenants(name, slug, is_active, shop_theme) values ('Mint', 'mint', true, 'mint') returning id into mint;
  assert (select count(*) from public.tenant_usta_areas where tenant_id = mint and not enabled and released_roles is null) = 11, 'Mint prepared, all off';
  r := (uf.member(owner, format($q$ select public.usta_access_v1(%L)::text $q$, t)))::jsonb;
  assert r->>'role' = 'owner' and jsonb_array_length(r->'areas') = 11, 'access per area: '||r::text;
  assert (select bool_and(a->>'enabled' = 'false' and a->'access' = 'null'::jsonb) from jsonb_array_elements(r->'areas') a), 'nothing while off: '||r::text;
  assert (select string_agg(x->>'label', ',' order by ord) from jsonb_array_elements(r->'areas') with ordinality as e(x, ord))
    = 'Sortiment,Bestellungen,Öffnungszeiten,Liefergebiet,Angebote/Rabatte,Treueprogramm,Statistiken,Belege,Arbeitszeiten,HACCP,E-Mails', 'labels: '||r::text;
  v := uf.run('anon', null, format($q$ select public.usta_access_v1(%L)::text $q$, t));
  assert v like 'ERR:42501:%', 'anon: '||v;
  v := uf.member(owner, format($q$ insert into public.tenant_usta_areas(tenant_id, area, enabled) values (%L, 'stats', true) on conflict do nothing returning 'x' $q$, t));
  assert v like 'ERR:42501:%', 'no write through the Data API: '||v;
  v := uf.member(owner, format($q$ update public.tenant_usta_areas set enabled = true where tenant_id = %L returning 'x' $q$, t));
  assert v like 'ERR:42501:%', 'no update through the Data API: '||v;
  v := uf.member(owner, format($q$ insert into public.usta_role_matrix values ('stats', 'kitchen', 'read') returning 'x' $q$));
  assert v like 'ERR:42501:%', 'matrix not writable: '||v;
  v := uf.member(owner, format($q$ select public.set_usta_area_v1(%L, 'stats', true, null, 'owner')::text $q$, t));
  assert v like 'ERR:42501:%', 'owner cannot switch: '||v;
  v := uf.member(owner, format($q$ select public.usta_area_role(%L, 'stats', 'read')::text $q$, t));
  assert v like 'ERR:42501:%', 'internal gate not callable: '||v;
  v := uf.member(owner, format($q$ select public.usta_areas_from_legacy(%L)::text $q$, t));
  assert v like 'ERR:42501:%', 'internal backfill not callable: '||v;
  v := uf.member(owner, $q$ select count(*)::text from public.usta_role_matrix $q$);
  assert v = '27', 'members read the matrix: '||v;
  delete from public.tenants where id = mint;
  raise notice 'PASS UF-01 eleven areas in order, every restaurant (Mint too) all off; switches only by the operator';
end $$;

-- UF-02 The operator's switches: per area, audited; a role the matrix does not give an area is refused; the restaurant's
-- Usta switch (set_kitchen_agent_v1) and the Sortiment release keep working and set their areas.
do $$
declare t uuid := 'c5800000-0000-4000-8000-00000000000a'; v text; n int := (select count(*) from public.platform_audit_events);
begin
  v := uf.run('service_role', null, format($q$ select public.set_usta_area_v1(%L, 'sortiment', true, '{kitchen}', 'Betreiber')::text $q$, t));
  assert v like 'ERR:22023:%', 'kitchen not in Sortiment: '||v;
  v := uf.run('service_role', null, format($q$ select public.set_usta_area_v1(%L, 'kasse', true, null, 'Betreiber')::text $q$, t));
  assert v like 'ERR:22023:%', 'unknown area: '||v;
  v := uf.run('service_role', null, format($q$ select public.set_kitchen_agent_v1(%L, true, '{kitchen,driver}', 'Betreiber')::text $q$, t));
  assert v like 'ERR:22023:%', 'driver not in the orders: '||v;
  v := uf.run('service_role', null, format($q$ select public.set_kitchen_agent_v1(%L, true, '{kitchen}', 'Betreiber, Test')::text $q$, t));
  assert v not like 'ERR:%', 'Usta on for the kitchen: '||v;
  assert (select enabled and released_roles = '{kitchen}' from public.tenant_usta_areas where tenant_id = t and area = 'orders'), 'orders follow the kitchen switch';
  v := uf.run('service_role', null, format($q$ select public.set_usta_sortiment_v1(%L, '{owner,admin}', 'Betreiber, Test')::text $q$, t));
  assert v not like 'ERR:%', 'Sortiment released: '||v;
  assert (select enabled and released_roles = '{owner,admin}' from public.tenant_usta_areas where tenant_id = t and area = 'sortiment'), 'sortiment follows its release';
  -- Every area on with every role of the matrix (null).
  perform public.set_usta_area_v1(t, a.area, true, null, 'Betreiber, Test') from public.usta_areas a;
  assert (select count(*) from public.tenant_usta_areas where tenant_id = t and enabled and released_roles is null) = 11, 'all on';
  -- 2 (kitchen switch + its area) + 2 (Sortiment release + its area) + 11 areas; the refused calls leave no row.
  assert (select count(*) from public.platform_audit_events) - n = 15, 'each switch audited: '||((select count(*) from public.platform_audit_events) - n);
  assert exists (select 1 from public.platform_audit_events where action = 'usta.area_set' and next->>'area' = 'stats' and next->>'enabled' = 'true'
    and previous->>'enabled' = 'false'), 'audit has before and after';
  raise notice 'PASS UF-02 operator switches per area (audited), matrix roles only; the kitchen and Sortiment switches set their areas';
end $$;

-- UF-03 The matrix, server-side: every role x area x action (read, propose) through the internal gate, the caller's
-- view (usta_access_v1), and the real RPCs: orders read (kitchen_agent_orders_v1), orders propose (accept_order_v1
-- with source ai), Sortiment read (usta_sortiment_read_v1) and propose (record_agent_proposals_v1).
do $$
declare t uuid := 'c5800000-0000-4000-8000-00000000000a'; confirmed uuid := 'c5800000-0000-4000-8005-000000000002';
  p record; a record; want text; got text; r jsonb; v text; checked int := 0;
begin
  for p in select * from uf.people order by role loop
    r := (uf.member(p.user_id, format($q$ select public.usta_access_v1(%L)::text $q$, t)))::jsonb;
    for a in select * from public.usta_areas order by sort_order loop
      want := (select e.access from uf.expected e where e.area = a.area and e.role = p.role);
      got := (select x->>'access' from jsonb_array_elements(r->'areas') x where x->>'area' = a.area);
      assert got is not distinct from want, format('usta_access_v1 %s/%s: %s, expected %s', p.role, a.area, got, want);
      got := uf.gate(t, p.user_id, a.area, 'read');
      assert got = case when want is null then 'ERR:role_not_released' else p.role::text end, format('read %s/%s: %s', p.role, a.area, got);
      got := uf.gate(t, p.user_id, a.area, 'propose');
      assert got = case when want is null then 'ERR:role_not_released' when want = 'read' then 'ERR:read_only' else p.role::text end,
        format('propose %s/%s: %s', p.role, a.area, got);
      checked := checked + 2;
    end loop;
    -- Orders: read and the order action as a proposal (an order already confirmed: nothing changes, only the gate counts).
    want := (select e.access from uf.expected e where e.area = 'orders' and e.role = p.role);
    v := uf.member(p.user_id, format($q$ select public.kitchen_agent_orders_v1(%L)::text $q$, t));
    assert (v not like 'ERR:%') = (want is not null), format('orders read %s: %s', p.role, left(v, 120));
    v := uf.member(p.user_id, format($q$ select public.accept_order_v1(%L, %L, 'ai')::text $q$, t, confirmed));
    assert (v not like 'ERR:%') = coalesce(want = 'propose' and p.role <> 'driver', false), format('orders accept (ai) %s: %s', p.role, left(v, 120));
    if want = 'read' then assert v like 'ERR:42501:%reads and answers%', 'read-only refusal: '||v; end if;
    -- By hand (admin_ui) the desk roles accept as before, whatever Usta may do.
    v := uf.member(p.user_id, format($q$ select public.accept_order_v1(%L, %L, 'admin_ui')::text $q$, t, confirmed));
    assert (v not like 'ERR:%') = (p.role <> 'driver'), format('orders accept by hand %s: %s', p.role, left(v, 120));
    -- Sortiment: read and propose (stored as the Worker does, for this person).
    want := (select e.access from uf.expected e where e.area = 'sortiment' and e.role = p.role);
    v := uf.member(p.user_id, format($q$ select public.usta_sortiment_read_v1(%L)::text $q$, t));
    assert (v not like 'ERR:%') = (want is not null), format('sortiment read %s: %s', p.role, left(v, 120));
    v := uf.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', %L)::text $q$, t, p.user_id,
      jsonb_build_array(jsonb_build_object('kind', 'category.create', 'payload', jsonb_build_object('name', 'Neu ' || p.role::text)))));
    assert (v not like 'ERR:%') = coalesce(want = 'propose', false), format('sortiment propose %s: %s', p.role, left(v, 120));
    checked := checked + 5;
  end loop;
  -- A member of another restaurant gets nothing in A.
  assert uf.gate(t, 'c5800000-0000-4000-8001-000000000011', 'orders', 'read') = 'ERR:role_not_released', 'foreign owner';
  raise notice 'PASS UF-03 role matrix server-side: % role x area x action checks, the orders and Sortiment RPCs follow it', checked;
end $$;

-- UF-04 Narrowing and the kill switch: a release can only narrow the matrix; the restaurant's Usta switch off closes
-- every area (agent_off); an area off closes only that area.
do $$
declare t uuid := 'c5800000-0000-4000-8000-00000000000a'; owner uuid := 'c5800000-0000-4000-8001-000000000001';
  admin uuid := 'c5800000-0000-4000-8001-000000000002'; staff uuid := 'c5800000-0000-4000-8001-000000000003'; v text;
begin
  perform public.set_usta_area_v1(t, 'hours', true, '{owner}', 'Betreiber, Test');
  assert uf.gate(t, owner, 'hours', 'propose') = 'owner', 'owner still';
  assert uf.gate(t, admin, 'hours', 'read') = 'ERR:role_not_released', 'admin narrowed out';
  assert uf.gate(t, staff, 'hours', 'read') = 'ERR:role_not_released', 'staff narrowed out';
  perform public.set_usta_area_v1(t, 'hours', false, null, 'Betreiber, Test');
  assert uf.gate(t, owner, 'hours', 'read') = 'ERR:agent_off', 'area off';
  assert uf.gate(t, owner, 'delivery', 'read') = 'owner', 'other areas stay on';
  perform public.set_kitchen_agent_v1(t, false, '{kitchen}', 'Betreiber, Test');
  assert uf.gate(t, owner, 'sortiment', 'read') = 'ERR:agent_off' and uf.gate(t, owner, 'stats', 'read') = 'ERR:agent_off', 'Usta off: all off';
  v := uf.member(owner, format($q$ select public.usta_sortiment_access_v1(%L)::text $q$, t));
  assert v::jsonb = '{"enabled": false, "released": false, "role": "owner"}'::jsonb, 'the legacy answer, unchanged in shape: '||v;
  update public.tenants set is_active = false where id = t;
  perform public.set_kitchen_agent_v1(t, true, '{owner,admin,kitchen,staff,cashier}', 'Betreiber, Test');
  assert uf.gate(t, owner, 'sortiment', 'read') = 'ERR:agent_off', 'a suspended restaurant has no Usta';
  update public.tenants set is_active = true where id = t;
  assert uf.gate(t, owner, 'sortiment', 'read') = 'owner', 'back on';
  raise notice 'PASS UF-04 releases narrow the matrix only; area off, Usta off and a suspended restaurant close Usta';
end $$;

-- UF-05 Today's releases carried over unchanged: Köfteman (kitchen in the orders, owner and admin in Sortiment) keeps
-- exactly that; a released driver (no Usta in the matrix) is dropped and reported; staff becomes read-only.
do $$
declare k uuid := 'c5800000-0000-4000-8000-00000000000c'; l uuid := 'c5800000-0000-4000-8000-00000000000d';
  owner_k uuid := 'c5800000-0000-4000-8001-000000000011'; kitchen_k uuid := 'c5800000-0000-4000-8001-000000000012';
  admin_k uuid := 'c5800000-0000-4000-8001-000000000013'; v text; dropped public.user_role[];
begin
  assert (select count(*) from public.tenant_usta_areas where tenant_id in (k, l) and enabled) = 0, 'before the backfill: off';
  dropped := public.usta_areas_from_legacy(k);
  assert dropped = '{}', 'nothing dropped for Köfteman';
  assert (select string_agg(area || ':' || coalesce(released_roles::text, 'null'), ' ' order by area) from public.tenant_usta_areas where tenant_id = k and enabled)
    = 'orders:{kitchen} sortiment:{owner,admin}', 'Köfteman: orders and Sortiment on as today';
  -- The same answers as before the matrix (202611021401 / 202611022101).
  v := uf.member(kitchen_k, format($q$ select public.kitchen_agent_access_v1(%L)::text $q$, k));
  assert v::jsonb = '{"enabled": true, "released": true, "role": "kitchen"}'::jsonb, 'kitchen released for the orders: '||v;
  v := uf.member(owner_k, format($q$ select public.kitchen_agent_access_v1(%L)::text $q$, k));
  assert v::jsonb = '{"enabled": true, "released": false, "role": "owner"}'::jsonb, 'owner not released for the orders (as today): '||v;
  v := uf.member(owner_k, format($q$ select public.usta_sortiment_access_v1(%L)::text $q$, k));
  assert v::jsonb = '{"enabled": true, "released": true, "role": "owner"}'::jsonb, 'owner released in Sortiment: '||v;
  v := uf.member(admin_k, format($q$ select public.usta_sortiment_access_v1(%L)::text $q$, k));
  assert v::jsonb = '{"enabled": true, "released": true, "role": "admin"}'::jsonb, 'admin released in Sortiment: '||v;
  v := uf.member(kitchen_k, format($q$ select public.usta_sortiment_access_v1(%L)::text $q$, k));
  assert v::jsonb->>'released' = 'false', 'kitchen not in Sortiment: '||v;
  assert (select count(*) from public.tenant_usta_areas where tenant_id = k and enabled and area not in ('orders', 'sortiment')) = 0, 'the new areas stay off';
  assert uf.gate(k, kitchen_k, 'orders', 'propose') = 'kitchen', 'kitchen proposes in the orders';
  -- L: staff, kitchen and a driver released in the orders.
  dropped := public.usta_areas_from_legacy(l);
  assert dropped = '{driver}', 'driver dropped: '||dropped::text;
  assert (select released_roles = '{staff,kitchen}' and enabled from public.tenant_usta_areas where tenant_id = l and area = 'orders'), 'staff and kitchen kept';
  assert (select not enabled from public.tenant_usta_areas where tenant_id = l and area = 'sortiment'), 'no Sortiment without its release';
  assert uf.gate(l, 'c5800000-0000-4000-8001-000000000022', 'orders', 'read') = 'ERR:role_not_released', 'driver no longer';
  assert uf.gate(l, 'c5800000-0000-4000-8001-000000000023', 'orders', 'read') = 'staff', 'staff reads';
  assert uf.gate(l, 'c5800000-0000-4000-8001-000000000023', 'orders', 'propose') = 'ERR:read_only', 'staff read-only';
  assert public.usta_areas_from_legacy(k) = '{}' and (select count(*) from public.tenant_usta_areas where tenant_id = k) = 11, 'repeatable';
  raise notice 'PASS UF-05 today''s releases carried over unchanged (Köfteman), drivers dropped, staff read-only';
end $$;

-- UF-06 Deleting: Usta only proposes, only the owner accepts (category.delete and every later *.delete); admins see and
-- reject it; everything else admins accept as before.
do $$
declare t uuid := 'c5800000-0000-4000-8000-00000000000a'; owner uuid := 'c5800000-0000-4000-8001-000000000001';
  admin uuid := 'c5800000-0000-4000-8001-000000000002'; r jsonb; v text; del uuid; del2 uuid; arch uuid;
begin
  assert public.usta_kind_owner_only('category.delete') and public.usta_kind_owner_only('product.delete')
    and not public.usta_kind_owner_only('product.archive') and not public.usta_kind_owner_only('category.archive')
    and not public.usta_kind_owner_only('category.deleted') and not public.usta_kind_owner_only(null), 'owner-only kinds';
  v := uf.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', %L)::text $q$, t, admin, jsonb_build_array(
    jsonb_build_object('kind', 'category.delete', 'payload', jsonb_build_object('categoryId', 'c5800000-0000-4000-8002-000000000001')),
    jsonb_build_object('kind', 'category.delete', 'payload', jsonb_build_object('categoryId', 'c5800000-0000-4000-8002-000000000002')),
    jsonb_build_object('kind', 'category.archive', 'payload', jsonb_build_object('categoryId', 'c5800000-0000-4000-8002-000000000003')))));
  r := v::jsonb;
  assert jsonb_array_length(r->'proposals') = 3, 'recorded: '||v;
  del := (r->'proposals'->0->>'id')::uuid; del2 := (r->'proposals'->1->>'id')::uuid; arch := (r->'proposals'->2->>'id')::uuid;
  -- The admin sees the delete proposal…
  v := uf.member(admin, format($q$ select count(*)::text from public.agent_proposals where id = %L $q$, del));
  assert v = '1', 'admin sees it: '||v;
  -- Only accept_agent_proposal_v1 opens a proposal (202611031402): a direct call of agent_proposal_open or of the
  -- accept steps is refused (forbidden), for the owner too, and changes nothing.
  v := uf.hint(owner, format($q$ select public.agent_proposal_open(%L, %L)::text $q$, t, arch));
  assert v = 'ERR:42501:forbidden', 'agent_proposal_open directly: '||v;
  v := uf.hint(owner, format($q$ select public.agent_accept_proposal_steps(%L, %L)::text $q$, t, arch));
  assert v = 'ERR:42501:forbidden', 'the accept steps directly: '||v;
  v := uf.hint(owner, format($q$ select public.agent_proposal_open(%L, %L)::text $q$, t, del));
  assert v = 'ERR:42501:forbidden', 'a delete directly: '||v;
  assert (select count(*) = 3 from public.agent_proposals where id in (del, del2, arch) and status = 'proposed'), 'nothing opened or decided';
  assert exists (select 1 from public.categories where id = 'c5800000-0000-4000-8002-000000000003' and is_active), 'nothing archived';
  -- …but cannot accept it; nothing changes.
  v := uf.member(admin, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, del));
  assert v like 'ERR:42501:Löschen nimmt nur der Inhaber an.%', 'admin cannot accept a delete: '||v;
  assert (select status = 'proposed' from public.agent_proposals where id = del), 'still open';
  assert exists (select 1 from public.categories where id = 'c5800000-0000-4000-8002-000000000001'), 'category still there';
  -- The admin accepts the archive as before.
  v := uf.member(admin, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, arch));
  assert v::jsonb->>'status' = 'accepted', 'admin accepts an archive: '||v;
  -- The owner accepts the delete.
  v := uf.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, del));
  assert v::jsonb->>'status' = 'accepted', 'owner accepts the delete: '||v;
  assert not exists (select 1 from public.categories where id = 'c5800000-0000-4000-8002-000000000001'), 'deleted by the owner''s click';
  assert (select decided_role = 'owner' from public.agent_proposals where id = del), 'decided by the owner';
  -- The admin may reject a delete.
  v := uf.member(admin, format($q$ select public.reject_agent_proposal_v1(%L, %L)::text $q$, t, del2));
  assert v::jsonb->>'status' = 'rejected', 'admin rejects a delete: '||v;
  assert exists (select 1 from public.categories where id = 'c5800000-0000-4000-8002-000000000002'), 'nothing deleted by a reject';
  raise notice 'PASS UF-06 delete only on the owner''s click: admin sees and rejects, accept refused (owner_only); archive as before; no direct open (forbidden)';
end $$;

-- UF-07 Geführter Ablauf: each person marks their own steps; nothing else is stored; no write through the Data API.
do $$
declare t uuid := 'c5800000-0000-4000-8000-00000000000a'; owner uuid := 'c5800000-0000-4000-8001-000000000001';
  admin uuid := 'c5800000-0000-4000-8001-000000000002'; outsider uuid := 'c5800000-0000-4000-8001-000000000011'; v text; r jsonb;
begin
  r := (uf.member(owner, format($q$ select public.set_usta_guide_step_v1(%L, 'payment_providers', 'stripe', true)::text $q$, t)))::jsonb;
  assert r = '{"guide": "payment_providers", "done": ["stripe"]}'::jsonb, 'step done: '||r::text;
  r := (uf.member(owner, format($q$ select public.set_usta_guide_step_v1(%L, 'payment_providers', 'paypal', true)::text $q$, t)))::jsonb;
  r := (uf.member(owner, format($q$ select public.set_usta_guide_step_v1(%L, 'payment_providers', 'stripe', true)::text $q$, t)))::jsonb;
  assert jsonb_array_length(r->'done') = 2, 'idempotent: '||r::text;
  r := (uf.member(owner, format($q$ select public.usta_guide_progress_v1(%L)::text $q$, t)))::jsonb;
  assert r->'guides'->'payment_providers' @> '["stripe","paypal"]'::jsonb, 'progress: '||r::text;
  r := (uf.member(admin, format($q$ select public.usta_guide_progress_v1(%L)::text $q$, t)))::jsonb;
  assert r = '{"guides": {}}'::jsonb, 'per person: '||r::text;
  v := uf.member(admin, $q$ select count(*)::text from public.usta_guide_progress $q$);
  assert v = '0', 'admin reads only own rows: '||v;
  r := (uf.member(owner, format($q$ select public.set_usta_guide_step_v1(%L, 'payment_providers', 'stripe', false)::text $q$, t)))::jsonb;
  assert r->'done' = '["paypal"]'::jsonb, 'open again: '||r::text;
  v := uf.member(outsider, format($q$ select public.set_usta_guide_step_v1(%L, 'payment_providers', 'stripe', true)::text $q$, t));
  assert v like 'ERR:42501:%', 'non-member refused: '||v;
  v := uf.member(owner, format($q$ select public.set_usta_guide_step_v1(%L, 'payment_providers', 'Stripe API-Key', true)::text $q$, t));
  assert v like 'ERR:22023:%', 'only a step id, never a value: '||v;
  v := uf.member(owner, format($q$ insert into public.usta_guide_progress(tenant_id, user_id, guide, step) values (%L, %L, 'x', 'y') returning 'x' $q$, t, owner));
  assert v like 'ERR:42501:%', 'no insert through the Data API: '||v;
  v := uf.run('anon', null, format($q$ select public.usta_guide_progress_v1(%L)::text $q$, t));
  assert v like 'ERR:42501:%', 'anon: '||v;
  assert (select array_agg(column_name::text order by ordinal_position) from information_schema.columns
    where table_schema = 'public' and table_name = 'usta_guide_progress') = '{tenant_id,user_id,guide,step,done_at}', 'only a done mark per step';
  raise notice 'PASS UF-07 guided flow: done steps per person only, no values, no Data API writes';
end $$;

-- UF-08 Platform console: the switches of a business read-only (platform admin at aal2, audited); nobody else.
do $$
declare t uuid := 'c5800000-0000-4000-8000-00000000000a'; super uuid := 'c5800000-0000-4000-8001-000000000099'; v text; r jsonb;
  n int := (select count(*) from public.platform_audit_events where action = 'platform.tenant_usta_areas_read');
begin
  perform public.set_usta_area_v1(t, 'hours', true, '{owner,staff}', 'Betreiber, Test');
  v := uf.run('authenticated', super, format($q$ select public.platform_tenant_usta_areas_v1(%L)::text $q$, t), 'aal1');
  assert v like 'ERR:42501:%', 'aal1 refused: '||v;
  v := uf.member('c5800000-0000-4000-8001-000000000001', format($q$ select public.platform_tenant_usta_areas_v1(%L)::text $q$, t));
  assert v like 'ERR:42501:%', 'an owner is no platform admin: '||v;
  r := (uf.run('authenticated', super, format($q$ select public.platform_tenant_usta_areas_v1(%L)::text $q$, t), 'aal2'))::jsonb;
  assert r->>'ustaOn' = 'true' and jsonb_array_length(r->'areas') = 11, 'shape: '||r::text;
  assert r->'areas'->2 = '{"area": "hours", "label": "Öffnungszeiten", "enabled": true, "roles": [{"role": "owner", "access": "propose"}, {"role": "staff", "access": "read"}]}'::jsonb,
    'hours narrowed: '||(r->'areas'->2)::text;
  assert (select count(*) from public.platform_audit_events where action = 'platform.tenant_usta_areas_read') = n + 1, 'audited';
  raise notice 'PASS UF-08 platform console reads the switches (aal2, audited); switching stays SQL';
end $$;
