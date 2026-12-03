-- Usta in Belege (Stufe 1) checks: the area exists after Statistiken with owner and admin only and starts off for every
-- restaurant; its gate follows Usta's switch, the area's switch and the role; the sums count only the restaurant's
-- bookkeeping receipts and carry no file, text or id; nothing is writable through these functions.
\set ON_ERROR_STOP on

-- UB-01 The area: after Statistiken, owner and admin propose, nobody else; every restaurant has it off.
do $$
declare a uuid := ub.tenant('a'); owner uuid := 'c5b00000-0000-4000-8001-000000000001'; v text; r jsonb; mint uuid;
begin
  -- Arbeitszeiten and HACCP follow since 202612030101, E-Mails since 202612030231.
  assert (select string_agg(area, ',' order by sort_order) from public.usta_areas) like 'sortiment,orders,hours,delivery,promotions,loyalty,stats,documents%', 'areas in order';
  assert (select label from public.usta_areas where area = 'documents') = 'Belege', 'label';
  assert (select string_agg(role || ':' || access, ',' order by role) from public.usta_role_matrix where area = 'documents') = 'owner:propose,admin:propose', 'owner and admin only';
  assert (select count(*) from public.tenant_usta_areas where area = 'documents' and not enabled) = (select count(*) from public.tenants), 'every restaurant has it, off';
  insert into public.tenants(name, slug, is_active, shop_theme) values ('Mint', 'mint', true, 'mint') returning id into mint;
  assert (select not enabled and released_roles is null from public.tenant_usta_areas where tenant_id = mint and area = 'documents'), 'a new restaurant gets it off';
  delete from public.tenants where id = mint;
  r := (ub.run(owner, format($q$ select public.usta_belege_access_v1(%L)::text $q$, a)))::jsonb;
  assert r->>'enabled' = 'false' and r->>'released' = 'false', 'off: '||r::text;
  v := ub.run(owner, format($q$ select public.usta_receipt_totals_v1(%L, '2026-11-01', '2026-11-30')::text $q$, a));
  assert v = 'ERR:42501:agent_off', 'no sums while off: '||v;
  raise notice 'PASS UB-01 area Belege after Statistiken, owner and admin only, off for every restaurant';
end $$;

-- Usta on for A (the kitchen in the orders, as Köfteman), then Belege on by the operator.
select public.set_kitchen_agent_v1(ub.tenant('a'), true, '{kitchen}', 'Betreiber, Test');
do $$ declare v text; begin
  v := ub.run('c5b00000-0000-4000-8001-000000000001', format($q$ select public.set_usta_area_v1(%L, 'documents', true, null, 'owner')::text $q$, ub.tenant('a')));
  assert v like 'ERR:42501:%', 'an owner cannot switch: '||v;
  v := public.set_usta_area_v1(ub.tenant('a'), 'documents', true, '{kitchen}', 'Betreiber, Test')::text;
  assert false, 'kitchen is not in the matrix for Belege';
exception when others then
  assert sqlerrm like 'A role the matrix does not give this area%', sqlerrm;
end $$;
select public.set_usta_area_v1(ub.tenant('a'), 'documents', true, null, 'Betreiber, Test');

-- UB-02 The gate: owner and admin of A; not the kitchen, not anon, not B's owner; Usta off closes it again.
do $$
declare a uuid := ub.tenant('a'); owner uuid := 'c5b00000-0000-4000-8001-000000000001'; admin uuid := 'c5b00000-0000-4000-8001-000000000002';
  kitchen uuid := 'c5b00000-0000-4000-8001-000000000003'; other uuid := 'c5b00000-0000-4000-8001-000000000011'; v text; r jsonb;
begin
  r := (ub.run(owner, format($q$ select public.usta_belege_access_v1(%L)::text $q$, a)))::jsonb;
  assert r->>'enabled' = 'true' and r->>'released' = 'true' and r->>'access' = 'propose' and r->>'role' = 'owner', 'owner: '||r::text;
  r := (ub.run(admin, format($q$ select public.usta_belege_access_v1(%L)::text $q$, a)))::jsonb;
  assert r->>'released' = 'true' and r->>'access' = 'propose', 'admin: '||r::text;
  r := (ub.run(kitchen, format($q$ select public.usta_belege_access_v1(%L)::text $q$, a)))::jsonb;
  assert r->>'enabled' = 'true' and r->>'released' = 'false', 'kitchen: '||r::text;
  v := ub.run(kitchen, format($q$ select public.usta_receipt_totals_v1(%L, '2026-11-01', '2026-11-30')::text $q$, a));
  assert v = 'ERR:42501:role_not_released', 'kitchen gets no sums: '||v;
  v := ub.run(kitchen, format($q$ select public.usta_receipt_latest_v1(%L)::text $q$, a));
  assert v = 'ERR:42501:role_not_released', 'kitchen gets no lines: '||v;
  v := ub.run(null, format($q$ select public.usta_receipt_totals_v1(%L, '2026-11-01', '2026-11-30')::text $q$, a));
  assert v like 'ERR:42501:%', 'anon: '||v;
  v := ub.run(other, format($q$ select public.usta_receipt_totals_v1(%L, '2026-11-01', '2026-11-30')::text $q$, a));
  assert v = 'ERR:42501:role_not_released', 'B''s owner cannot read A: '||v;
  v := ub.run(other, format($q$ select public.usta_receipt_totals_v1(%L, '2026-11-01', '2026-11-30')::text $q$, ub.tenant('b')));
  assert v = 'ERR:42501:agent_off', 'B has Belege off: '||v;
  for v in select unnest(array['usta_receipt_rows(%L)', 'usta_receipt_pick(%L, ''2026-11-01'', ''2026-11-30'', null, null)']) loop
    v := ub.run(owner, format('select count(*)::text from public.' || v, a));
    assert v like 'ERR:42501:%', 'internal reads are not callable: '||v;
  end loop;
  raise notice 'PASS UB-02 gate: owner and admin of the restaurant only, the kitchen, anon and another restaurant refused';
end $$;

-- UB-03 Sums of November: only A's bookkeeping receipts (not rejected, letters, sensitive ones or Z-Berichte; not B's).
do $$
declare a uuid := ub.tenant('a'); owner uuid := 'c5b00000-0000-4000-8001-000000000001'; r jsonb;
begin
  r := (ub.run(owner, format($q$ select public.usta_receipt_totals_v1(%L, '2026-11-01', '2026-11-30')::text $q$, a)))::jsonb;
  assert r->>'count' = '5' and r->>'totalCents' = '21060' and r->>'vatCents' = '3060' and r->>'netCents' = '18000', 'sums: '||r::text;
  assert r->>'withoutAmount' = '1' and r->>'withoutDate' = '1' and r->>'toCheck' = '3' and r->>'approved' = '1' and r->>'sent' = '1', 'counts: '||r::text;
  assert not (r ? 'groups') and r->>'groupBy' = 'none', 'no groups: '||r::text;
  assert r::text !~* '(file|path|text|"id"|created|email|sha)', 'no file, text or id: '||r::text;
  -- "Was hat Le Patron diesen Monat gekostet?": the name anywhere, case ignored (Le Patron and Le Patron GmbH).
  r := (ub.run(owner, format($q$ select public.usta_receipt_totals_v1(%L, '2026-11-01', '2026-11-30', 'none', 'le patron')::text $q$, a)))::jsonb;
  assert r->>'count' = '2' and r->>'totalCents' = '17850' and r->>'vatCents' = '2850' and r->>'supplier' = 'le patron', 'Le Patron: '||r::text;
  -- A % in the filter is a %, not "everything".
  r := (ub.run(owner, format($q$ select public.usta_receipt_totals_v1(%L, '2026-11-01', '2026-11-30', 'none', '%%')::text $q$, a)))::jsonb;
  assert r->>'count' = '1' and r->>'totalCents' = '1070', 'literal percent: '||r::text;
  r := (ub.run(owner, format($q$ select public.usta_receipt_totals_v1(%L, '2026-11-01', '2026-11-30', 'none', null, 'lebensmittel')::text $q$, a)))::jsonb;
  assert r->>'count' = '3' and r->>'totalCents' = '18920', 'category: '||r::text;
  raise notice 'PASS UB-03 November: 5 receipts, 210,60 € gross, 30,60 € VAT; Le Patron 178,50 €; filters literal and case-insensitive';
end $$;

-- UB-04 Groups: by supplier (largest first), by month, by category.
do $$
declare a uuid := ub.tenant('a'); admin uuid := 'c5b00000-0000-4000-8001-000000000002'; r jsonb;
begin
  r := (ub.run(admin, format($q$ select public.usta_receipt_totals_v1(%L, '2026-11-01', '2026-11-30', 'supplier')::text $q$, a)))::jsonb;
  assert (select string_agg(g->>'key' || '=' || (g->>'totalCents'), ',' order by o) from jsonb_array_elements(r->'groups') with ordinality e(g, o))
    = 'Le Patron=11900,Le Patron GmbH=5950,Metro=2140,100% Bio=1070,(ohne Lieferant)=0', 'by supplier: '||r::text;
  r := (ub.run(admin, format($q$ select public.usta_receipt_totals_v1(%L, '2026-10-01', '2026-11-30', 'month', 'patron')::text $q$, a)))::jsonb;
  assert r->'groups' = '[{"key": "2026-10", "count": 1, "totalCents": 10000, "vatCents": 1000}, {"key": "2026-11", "count": 2, "totalCents": 17850, "vatCents": 2850}]'::jsonb,
    'by month: '||r::text;
  r := (ub.run(admin, format($q$ select public.usta_receipt_totals_v1(%L, '2026-11-01', '2026-11-30', 'category')::text $q$, a)))::jsonb;
  assert (select string_agg(g->>'key' || '=' || (g->>'count'), ',' order by o) from jsonb_array_elements(r->'groups') with ordinality e(g, o))
    = 'Lebensmittel=3,Getränke=1,(ohne Kategorie)=1', 'by category: '||r::text;
  raise notice 'PASS UB-04 grouped by supplier, month and category';
end $$;

-- UB-05 Refusals of the input.
do $$
declare a uuid := ub.tenant('a'); owner uuid := 'c5b00000-0000-4000-8001-000000000001'; v text;
begin
  v := ub.run(owner, format($q$ select public.usta_receipt_totals_v1(%L, '2026-11-30', '2026-11-01')::text $q$, a));
  assert v = 'ERR:22023:invalid_period', 'reversed: '||v;
  v := ub.run(owner, format($q$ select public.usta_receipt_totals_v1(%L, '2020-01-01', '2026-11-30')::text $q$, a));
  assert v = 'ERR:22023:invalid_period', 'too long: '||v;
  v := ub.run(owner, format($q$ select public.usta_receipt_totals_v1(%L, '2026-11-01', '2026-11-30', 'file')::text $q$, a));
  assert v = 'ERR:22023:invalid_group', 'group: '||v;
  v := ub.run(owner, format($q$ select public.usta_receipt_latest_v1(%L, 21)::text $q$, a));
  assert v = 'ERR:22023:invalid_limit', 'limit: '||v;
  raise notice 'PASS UB-05 periods over two years, unknown groups and more than 20 lines refused';
end $$;

-- UB-06 The newest receipts as lines: day, supplier, amounts, category, kind, status; no id, file, path or text.
do $$
declare a uuid := ub.tenant('a'); owner uuid := 'c5b00000-0000-4000-8001-000000000001'; r jsonb;
begin
  r := (ub.run(owner, format($q$ select public.usta_receipt_latest_v1(%L, 3)::text $q$, a)))::jsonb;
  assert jsonb_array_length(r->'receipts') = 3, 'three: '||r::text;
  assert r->'receipts'->0 @> '{"day": "2026-11-25", "dated": false, "status": "review", "documentType": "receipt_unspecified"}'::jsonb, 'newest (no date: upload day): '||r::text;
  assert r->'receipts'->1 @> '{"day": "2026-11-20", "supplier": "Le Patron GmbH", "totalCents": 5950}'::jsonb
     and r->'receipts'->2 @> '{"day": "2026-11-12", "supplier": "100% Bio"}'::jsonb, 'order: '||r::text;
  assert (select bool_and(not (x ?| array['id', 'path', 'filePath', 'fileName', 'text', 'createdBy', 'note'])) from jsonb_array_elements(r->'receipts') x), 'no id, file or text';
  r := (ub.run(owner, format($q$ select public.usta_receipt_latest_v1(%L, 20, 'Le Patron')::text $q$, a)))::jsonb;
  assert jsonb_array_length(r->'receipts') = 3, 'Le Patron (not the rejected one, not B''s): '||r::text;
  raise notice 'PASS UB-06 newest receipts as lines without id, file or text';
end $$;

-- UB-07 Usta off for the restaurant closes the area again; the area switch off as well.
do $$
declare a uuid := ub.tenant('a'); owner uuid := 'c5b00000-0000-4000-8001-000000000001'; v text;
begin
  perform public.set_usta_area_v1(a, 'documents', false, null, 'Betreiber, Test');
  v := ub.run(owner, format($q$ select public.usta_receipt_latest_v1(%L)::text $q$, a));
  assert v = 'ERR:42501:agent_off', 'area off: '||v;
  perform public.set_usta_area_v1(a, 'documents', true, null, 'Betreiber, Test');
  perform public.set_kitchen_agent_v1(a, false, '{kitchen}', 'Betreiber, Test');
  v := ub.run(owner, format($q$ select public.usta_receipt_latest_v1(%L)::text $q$, a));
  assert v = 'ERR:42501:agent_off', 'Usta off: '||v;
  raise notice 'PASS UB-07 area switch and Usta switch both close Belege';
end $$;
