-- Usta in Sortiment: a set or changed purchase price (EK) is checked against the tenant's price formula; a different
-- formula price becomes ONE open proposal "EK von X auf Y → neuer Preis Z (bisher W)", accepted or rejected like every
-- other proposal; nothing changes by itself. Expected numbers from packages/agents/src/priceFormula.ts (suggestPrice
-- with the gross EK, costLabel "EK brutto").
-- Each accept runs in its own block: accept_agent_proposal_v1 marks its transaction (koefteman.agent_accept); an EK
-- written inside an accept is checked as well, from the EK before named by the proposal.
\set ON_ERROR_STOP on
set client_min_messages = notice;

do $$
begin
  perform public.set_kitchen_agent_v1('c0e00000-0000-4000-8000-00000000000a', true, '{kitchen}', 'Betreiber, Test');
  perform public.set_usta_sortiment_v1('c0e00000-0000-4000-8000-00000000000a', '{owner,admin}', 'Betreiber, Test');
  assert not exists (select 1 from public.agent_proposals), 'fixtures before the switch: no proposals';
end $$;

-- CP-01 The formula in SQL is the one of priceFormula.ts with a gross cost, step for step (rounding half up per step,
-- then up to ,00 / ,50 / ,90; factor and fee out of range fall back to 3 and 7). Since 202611032901 no VAT is added on
-- top of the gross EK (owner's finding of 04.11.2026): grossCents = afterFeeCents.
do $$
declare r record; f jsonb;
begin
  for r in select * from (values
    (214, 7, 3.0, 7.0, 642, 687, 687, 690), (246, 7, 3.0, 7.0, 738, 790, 790, 790), (357, 19, 3.0, 7.0, 1071, 1146, 1146, 1150),
    (179, 19, 2.5, 0.0, 448, 448, 448, 450), (125, 7, 3.25, 7.5, 406, 436, 436, 450), (1190, 19, 20.0, 30.0, 23800, 30940, 30940, 30950),
    (200, 7, 3.0, 7.0, 600, 642, 642, 650), (70, 19, 3.0, 7.0, 210, 225, 225, 250), (214, 7, 0.5, 31.0, 642, 687, 687, 690)
  ) v(cost, tax, factor, fee, a, b, g, price) loop
    f := public.usta_formula_price(r.cost, r.tax, r.factor, r.fee);
    assert (f->>'afterFactorCents')::int = r.a and (f->>'afterFeeCents')::int = r.b and (f->>'grossCents')::int = r.g and (f->>'priceCents')::int = r.price,
      format('formula %s: %s', r, f);
  end loop;
  assert public.usta_formula_price(214, 10, 3, 7) is null and public.usta_formula_price(0, 7, 3, 7) is null, 'only 7 / 19 and a positive cost';
  assert array[public.usta_round_nice(600), public.usta_round_nice(601), public.usta_round_nice(650), public.usta_round_nice(651),
    public.usta_round_nice(690), public.usta_round_nice(691)] = array[600, 650, 650, 690, 690, 700]::bigint[], 'nice endings';
  assert public.usta_euro(100000) = '1.000,00 €' and public.usta_euro(5) = '0,05 €' and public.usta_number(2.50) = '2,5' and public.usta_number(3) = '3', 'German numbers';
  raise notice 'PASS CP-01 the SQL formula equals priceFormula.ts with a gross EK (no VAT on top; each step half up, then up to ,00/,50/,90; defaults for factor/fee out of range)';
end $$;

-- CP-02 The product form changes the EK (Data API, the owner's login): one open proposal with the text, the price, the
-- calculation; the price itself stays.
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; koefte uuid := 'c0e00000-0000-4000-8003-000000000001'; v text; p public.agent_proposals;
begin
  v := cp.set_cost(owner, koefte, 230);
  assert v = '1', 'saved: '||v;
  assert (select count(*) from cp.open(koefte)) = 1, 'one proposal';
  select * into p from cp.open(koefte);
  assert p.area = 'sortiment' and p.kind = 'product.update' and p.requested_by = owner and p.expires_at > now() + interval '6 days', 'an ordinary Usta proposal: '||row_to_json(p)::text;
  assert p.payload->'changes' = '{"priceCents": 790}'::jsonb and p.payload->>'productId' = koefte::text, 'price 7,90 €: '||p.payload::text;
  assert p.before = '{"priceCents": 690, "name": "Köfte"}'::jsonb, 'before: '||p.before::text;
  assert p.payload->'costChange'->>'calculation' = 'EK brutto 2,46 € × 3 = 7,38 € + 7 % = 7,90 € → 7,90 €', p.payload->'costChange'->>'calculation';
  assert (p.payload->'costChange') - 'calculation' = '{"fromCents": 200, "toCents": 230, "fromGrossCents": 214, "toGrossCents": 246, "taxRate": 7, "factor": 3, "feePercent": 7}'::jsonb,
    'numbers: '||(p.payload->'costChange')::text;
  assert (select (price_cents, selling_price_gross_cents, purchase_price_net_cents) = (690, 690, 230) from public.products where id = koefte), 'only the EK changed';
  raise notice 'PASS CP-02 EK 2,14 € → 2,46 € brutto: one open product.update proposal "EK von 2,14 € auf 2,46 € → neuer Preis 7,90 € (bisher 6,90 €)" with the calculation (no VAT on top of the gross EK); the price stays 6,90 €';
end $$;

-- CP-03 A second change replaces the open one (stale, cost_changed); back to an EK whose formula price is today's price:
-- no new proposal, the open one closed.
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; admin uuid := 'c0e00000-0000-4000-8001-000000000002';
  koefte uuid := 'c0e00000-0000-4000-8003-000000000001'; first uuid; p public.agent_proposals;
begin
  select id into first from cp.open(koefte);
  assert cp.set_cost(admin, koefte, 260) = '1', 'admin saves';
  assert (select count(*) from cp.open(koefte)) = 1, 'still one';
  select * into p from cp.open(koefte);
  assert p.id <> first and p.payload->'changes'->>'priceCents' = '900' and p.requested_by = admin, 'the new one: '||p.payload::text;
  assert (p.payload->'costChange'->>'fromGrossCents', p.payload->'costChange'->>'toGrossCents') = ('246', '278'), (p.payload->'costChange')::text;
  assert (select (status, result->>'reason') = ('stale', 'cost_changed') and decided_at is not null from public.agent_proposals where id = first), 'the old one closed';
  assert cp.set_cost(owner, koefte, 200) = '1', 'back to 2,00 € netto';
  assert not exists (select 1 from cp.open(koefte)), 'formula price = today''s price: none';
  assert (select status from public.agent_proposals where id = p.id) = 'stale', 'and the open one closed';
  assert cp.set_cost(owner, koefte, 200) = '1' and not exists (select 1 from cp.open(koefte)), 'saving the same EK: nothing';
  raise notice 'PASS CP-03 a second change replaces the open proposal (one per product, the old one stale with reason cost_changed); an EK whose formula price is today''s price leaves none';
end $$;

-- CP-04 Accept: the price of the proposal, through accept_agent_proposal_v1 as by hand (gross, net, price_cents),
-- audited with source ai; the EK stays; no new proposal from the accept.
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; koefte uuid := 'c0e00000-0000-4000-8003-000000000001';
begin
  assert cp.set_cost(owner, koefte, 230) = '1', 'EK 2,46 € brutto';
end $$;
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; staff uuid := 'c0e00000-0000-4000-8001-000000000003';
  owner_b uuid := 'c0e00000-0000-4000-8001-000000000005'; koefte uuid := 'c0e00000-0000-4000-8003-000000000001'; pid uuid; v text;
begin
  select a.id into pid from cp.open(koefte) a;
  v := cp.member(staff, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, 'c0e00000-0000-4000-8000-00000000000a', pid));
  assert v like 'ERR:42501:%', 'staff is not released: '||v;
  v := cp.member(owner_b, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, 'c0e00000-0000-4000-8000-00000000000a', pid));
  assert v like 'ERR:42501:%', 'another restaurant: '||v;
  v := cp.member(staff, format($q$ select public.reject_agent_proposal_v1(%L, %L)::text $q$, 'c0e00000-0000-4000-8000-00000000000a', pid));
  assert v like 'ERR:42501:%', 'staff does not reject either: '||v;
  v := cp.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, 'c0e00000-0000-4000-8000-00000000000a', pid));
  assert v::jsonb->>'status' = 'accepted' and (v::jsonb->>'changed')::boolean, v;
  assert (select (price_cents, selling_price_gross_cents, selling_price_net_cents, purchase_price_net_cents) = (790, 790, 738, 230)
    from public.products where id = koefte), 'price 7,90 € (net 7,38 €), EK unchanged';
  assert exists (select 1 from public.tenant_admin_audit_events e where e.action = 'product.updated' and e.source = 'ai' and e.target = koefte::text
    and e.previous->>'priceCents' = '690' and e.next->>'priceCents' = '790' and e.next->>'proposalId' = pid::text), 'audited as ai';
  assert not exists (select 1 from cp.open(koefte)), 'nothing new';
  raise notice 'PASS CP-04 "Annehmen" (owner or admin of the restaurant, released for Sortiment): accept_agent_proposal_v1 sets 7,90 € gross/net as by hand, audited with source ai; staff and other restaurants are refused';
end $$;

-- CP-05 Reject closes it and changes nothing; a price changed by hand since makes the proposal stale on accept.
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; koefte uuid := 'c0e00000-0000-4000-8003-000000000001'; pid uuid; v text;
begin
  assert cp.set_cost(owner, koefte, 260) = '1', 'EK 2,78 €';
  select a.id into pid from cp.open(koefte) a;
  v := cp.member(owner, format($q$ select public.reject_agent_proposal_v1(%L, %L)::text $q$, 'c0e00000-0000-4000-8000-00000000000a', pid));
  assert v::jsonb->>'status' = 'rejected', v;
  assert (select price_cents from public.products where id = koefte) = 790, 'price stays';
  assert cp.set_cost(owner, koefte, 120) = '1', 'EK 1,28 € brutto';
  assert (select payload->'changes'->>'priceCents' from cp.open(koefte)) = '450', 'formula 4,50 €';
  v := cp.member(owner, format($q$ with u as (update public.products set price_cents = 800, selling_price_gross_cents = 800, selling_price_net_cents = 748 where id = %L returning id) select count(*)::text from u $q$, koefte));
  assert v = '1', v;
end $$;
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; koefte uuid := 'c0e00000-0000-4000-8003-000000000001'; pid uuid; v text;
begin
  select a.id into pid from cp.open(koefte) a;
  v := cp.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, 'c0e00000-0000-4000-8000-00000000000a', pid));
  assert v::jsonb->>'status' = 'stale' and v::jsonb->'result'->>'reason' = 'changed_since', v;
  assert (select price_cents from public.products where id = koefte) = 800, 'the price by hand stays';
  raise notice 'PASS CP-05 "Ablehnen" closes the proposal without a change; a price changed by hand since makes "Annehmen" stale (changed_since)';
end $$;

-- CP-06 No proposal: Usta off for the restaurant (B), Sortiment switched off (A), an archived product, a product with
-- its own food cost, a menu, an EK removed.
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; owner_b uuid := 'c0e00000-0000-4000-8001-000000000005'; n integer;
begin
  select count(*) into n from public.agent_proposals;
  assert cp.set_cost(owner_b, 'c0e00000-0000-4000-8003-000000000011', 90) = '1', 'B saves';
  assert cp.set_cost(owner, 'c0e00000-0000-4000-8003-000000000003', 300) = '1', 'archived';
  assert cp.set_cost(owner, 'c0e00000-0000-4000-8003-000000000004', 400) = '1', 'own food cost';
  assert cp.set_cost(owner, 'c0e00000-0000-4000-8003-000000000005', 400) = '1', 'menu';
  assert (select count(*) from public.agent_proposals) = n, 'Usta off (B), archived, food cost, menu: none';
  assert cp.set_cost(owner, 'c0e00000-0000-4000-8003-000000000001', 300) = '1' and (select count(*) from cp.open('c0e00000-0000-4000-8003-000000000001')) = 1, 'Köfte: one';
  assert cp.set_cost(owner, 'c0e00000-0000-4000-8003-000000000001', null) = '1', 'EK removed';
  assert not exists (select 1 from cp.open('c0e00000-0000-4000-8003-000000000001')), 'an EK removed closes it, nothing new';
  perform public.set_usta_sortiment_v1('c0e00000-0000-4000-8000-00000000000a', '{}', 'Betreiber, Test');
  assert cp.set_cost(owner, 'c0e00000-0000-4000-8003-000000000001', 300) = '1', 'Sortiment off';
  assert not exists (select 1 from cp.open('c0e00000-0000-4000-8003-000000000001')), 'Sortiment off: none';
  perform public.set_usta_sortiment_v1('c0e00000-0000-4000-8000-00000000000a', '{owner,admin}', 'Betreiber, Test');
  perform public.set_kitchen_agent_v1('c0e00000-0000-4000-8000-00000000000a', false, '{kitchen}', 'Betreiber, Test');
  assert cp.set_cost(owner, 'c0e00000-0000-4000-8003-000000000001', 310) = '1', 'Usta off';
  assert not exists (select 1 from cp.open('c0e00000-0000-4000-8003-000000000001')), 'Usta off: none';
  perform public.set_kitchen_agent_v1('c0e00000-0000-4000-8000-00000000000a', true, '{kitchen}', 'Betreiber, Test');
  raise notice 'PASS CP-06 no proposal when Usta or Sortiment is off, for another restaurant without Usta, an archived product, a product with its own food cost, a menu, or an EK removed';
end $$;

-- CP-07 An EK that comes with an Usta proposal without a price (the menu table's EK, product.update costCents) is
-- checked like one typed in the form: the open EK proposal of before is closed, one new one from the EK the proposal
-- changes from.
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; redbull uuid := 'c0e00000-0000-4000-8003-000000000002'; v text; r jsonb;
begin
  assert cp.set_cost(owner, redbull, 100) = '1', 'Red Bull EK 1,19 € brutto';
  assert (select not (payload->'costChange' ? 'fromGrossCents') and (payload->'costChange'->>'toGrossCents', payload->'changes'->>'priceCents') = ('119', '390')
    from cp.open(redbull)), 'a first EK: no EK before';
  v := cp.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', %L)::text $q$,
    'c0e00000-0000-4000-8000-00000000000a', owner, jsonb_build_array(jsonb_build_object('kind', 'product.update',
      'payload', jsonb_build_object('productId', redbull, 'changes', jsonb_build_object('costCents', 280))))));
  r := v::jsonb;
  assert jsonb_array_length(r->'proposals') = 1, 'recorded: '||v;
  perform set_config('cp.draft', r->'proposals'->0->>'id', false);
end $$;
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; redbull uuid := 'c0e00000-0000-4000-8003-000000000002'; v text;
begin
  v := cp.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, 'c0e00000-0000-4000-8000-00000000000a', current_setting('cp.draft')));
  assert v::jsonb->>'status' = 'accepted', v;
  assert (select purchase_price_net_cents from public.products where id = redbull) = 280, 'EK from the draft';
  assert (select count(*) from cp.open(redbull)) = 1, 'one open';
  assert (select (payload->'costChange'->>'fromCents', payload->'costChange'->>'toCents', payload->'costChange'->>'fromGrossCents', payload->'costChange'->>'toGrossCents',
      payload->'changes'->>'priceCents') = ('100', '280', '119', '333', public.usta_formula_price(333, 19, 3, 7)->>'priceCents') from cp.open(redbull)),
    'EK 1,19 € → 3,33 € brutto: '||(select payload::text from cp.open(redbull));
  assert (select count(*) from public.agent_proposals where target_id = redbull and status = 'stale' and result->>'reason' = 'cost_changed') = 1, 'closed as cost_changed';
  raise notice 'PASS CP-07 an EK set by accepting an Usta proposal without a price is checked (from the EK the proposal changes) and replaces the open EK proposal';
end $$;

-- CP-08 A new product with an EK (the product form's insert) is checked too; the tenant's formula (Sortiment →
-- Kalkulation) counts: factor 2,5 without payment costs.
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; v text; p public.agent_proposals;
begin
  insert into public.tenant_calculation_settings(tenant_id, price_factor, price_fee_percent) values ('c0e00000-0000-4000-8000-00000000000a', 2.5, 0);
  v := cp.member(owner, $q$ with i as (insert into public.products(tenant_id, category_id, name, slug, price_cents, selling_price_gross_cents,
      selling_price_net_cents, tax_rate, is_available, sort_order, purchase_price_net_cents)
    values ('c0e00000-0000-4000-8000-00000000000a', 'c0e00000-0000-4000-8002-000000000001', 'Cola', 'cola', 300, 300, 252, 19, true, 9, 150) returning id)
    select id::text from i $q$);
  assert v ~ '^[0-9a-f-]{36}$', 'inserted: '||v;
  select * into p from cp.open(v::uuid);
  assert p.id is not null and p.payload->'changes'->>'priceCents' = '450', 'formula 4,50 €: '||coalesce(p.payload::text, 'none');
  assert not (p.payload->'costChange' ? 'fromGrossCents') and p.payload->'costChange'->>'toGrossCents' = '179', (p.payload->'costChange')::text;
  assert p.payload->'costChange'->>'calculation' = 'EK brutto 1,79 € × 2,5 = 4,48 € → 4,50 €', p.payload->'costChange'->>'calculation';
  raise notice 'PASS CP-08 a new product with an EK is checked as well, with the tenant''s formula (factor 2,5, no payment costs: no fee step in the line)';
end $$;

-- CP-09 The model never sees the EK: Usta's read of the open proposals carries the payload for the Worker, whose line
-- for the model names the price only (packages/agents/src/sortiment.ts openProposalLine); the proposal is read only by
-- owners and admins (RLS).
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; staff uuid := 'c0e00000-0000-4000-8001-000000000003'; v text;
begin
  v := cp.member(staff, $q$ select count(*)::text from public.agent_proposals where payload ? 'costChange' $q$);
  assert v = '0', 'staff reads none: '||v;
  v := cp.member(owner, $q$ select count(*)::text from public.agent_proposals where payload ? 'costChange' and status = 'proposed' $q$);
  assert v::int >= 1, 'the owner reads the open ones (the admin loads them as cards): '||v;
  raise notice 'PASS CP-09 the open EK proposals are readable by owners and admins only (RLS), as the chat loads them';
end $$;

-- CP-10 The gross EK as typed (202611032401 purchase_price_gross_cents): EK brutto 2,60 € at 19 % is stored as net
-- 2,18 € (which gives back only 2,59 €) and as gross 2,60 €; the proposal shows and prices 2,60 €. Changing only the
-- gross is a change too. Not readable through the Data API select, read by members through product_internal_fields_v1.
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; staff uuid := 'c0e00000-0000-4000-8001-000000000003';
  redbull uuid := 'c0e00000-0000-4000-8003-000000000002'; v text; p public.agent_proposals;
begin
  v := cp.member(owner, format($q$ with u as (update public.products set purchase_price_net_cents = 218, purchase_price_gross_cents = 260 where id = %L returning id) select count(*)::text from u $q$, redbull));
  assert v = '1', 'saved: '||v;
  select * into p from cp.open(redbull);
  assert (p.payload->'costChange'->>'fromGrossCents', p.payload->'costChange'->>'toGrossCents', p.payload->'changes'->>'priceCents') = ('333', '260', '650'), p.payload::text;
  assert p.payload->'costChange'->>'calculation' = 'EK brutto 2,60 € × 2,5 = 6,50 € → 6,50 €', p.payload->'costChange'->>'calculation';
  assert (p.payload->'costChange'->>'toGrossCents', p.payload->'costChange'->>'toCents') = ('260', '218'), (p.payload->'costChange')::text;
  v := cp.member(owner, format($q$ with u as (update public.products set purchase_price_gross_cents = 259 where id = %L returning id) select count(*)::text from u $q$, redbull));
  assert v = '1', v;
  assert (select count(*) from cp.open(redbull)) = 1, 'one open';
  assert (select (payload->'costChange'->>'fromGrossCents', payload->'costChange'->>'toGrossCents') = ('260', '259') from cp.open(redbull)), 'only the gross changed: checked again';
  assert (select status from public.agent_proposals where id = p.id) = 'stale', 'the 2,60 € one replaced';
  v := cp.member(owner, format($q$ select purchase_price_gross_cents::text from public.products where id = %L $q$, redbull));
  assert v like 'ERR:42501:%', 'no select through the Data API: '||v;
  v := cp.member(staff, format($q$ select f.purchase_price_gross_cents::text from public.product_internal_fields_v1(%L) f where f.product_id = %L $q$,
    'c0e00000-0000-4000-8000-00000000000a', redbull));
  assert v = '259', 'members read it with the internal fields: '||coalesce(v, 'null');
  raise notice 'PASS CP-10 EK brutto 2,60 € at 19 %% (net 2,18 €): the proposal shows and prices 2,60 €, not 2,59 €; a change of the gross alone is checked; the gross is internal (product_internal_fields_v1 only)';
end $$;

-- CP-11 An Usta draft with a gross EK (costGrossCents next to costCents): stored with the proposal, accept writes both
-- columns; a net EK accepted later clears the gross; a gross without its net is refused.
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; koefte uuid := 'c0e00000-0000-4000-8003-000000000001'; v text; r jsonb;
begin
  v := cp.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', %L)::text $q$,
    'c0e00000-0000-4000-8000-00000000000a', owner, jsonb_build_array(
      jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', koefte, 'changes', jsonb_build_object('costCents', 243, 'costGrossCents', 260))),
      jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Ayran', 'priceCents', 290, 'taxRate', 7,
        'categoryId', 'c0e00000-0000-4000-8002-000000000001', 'costCents', 75, 'costGrossCents', 80, 'isAvailable', true)),
      jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Simit', 'priceCents', 290, 'taxRate', 7,
        'categoryId', 'c0e00000-0000-4000-8002-000000000001', 'costGrossCents', 80, 'isAvailable', true)))));
  r := v::jsonb;
  assert jsonb_array_length(r->'proposals') = 2, 'recorded: '||v;
  assert r->'proposals'->0->'payload'->'changes' = '{"costCents": 243, "costGrossCents": 260}'::jsonb, 'update stored with the gross: '||v;
  assert (r->'proposals'->1->'payload'->>'costGrossCents', r->'proposals'->1->'payload'->>'costCents') = ('80', '75'), 'create stored with the gross: '||v;
  assert r->'dropped'->0->>'hint' = 'invalid_proposal' and (r->'dropped'->0->>'index')::int = 3, 'a gross without its net is refused: '||v;
  perform set_config('cp.update', r->'proposals'->0->>'id', false);
  perform set_config('cp.create', r->'proposals'->1->>'id', false);
end $$;
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; v text;
begin
  v := cp.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, 'c0e00000-0000-4000-8000-00000000000a', current_setting('cp.update')));
  assert v::jsonb->>'status' = 'accepted', v;
end $$;
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; koefte uuid := 'c0e00000-0000-4000-8003-000000000001'; v text; r jsonb;
begin
  v := cp.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, 'c0e00000-0000-4000-8000-00000000000a', current_setting('cp.create')));
  assert v::jsonb->>'status' = 'accepted', v;
  assert (select (purchase_price_net_cents, purchase_price_gross_cents) = (243, 260) from public.products where id = koefte), 'update: net and gross';
  assert (select (purchase_price_net_cents, purchase_price_gross_cents) = (75, 80) from public.products where tenant_id = 'c0e00000-0000-4000-8000-00000000000a' and name = 'Ayran'), 'create: net and gross';
  assert (select count(*) from cp.open(koefte)) = 1, 'one open';
  assert (select (payload->'costChange'->>'fromCents', payload->'costChange'->>'fromGrossCents', payload->'costChange'->>'toCents', payload->'costChange'->>'toGrossCents')
      = ('310', '332', '243', '260') from cp.open(koefte)), 'from the EK before the accept to the gross as given: '||(select payload::text from cp.open(koefte));
  v := cp.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', %L)::text $q$,
    'c0e00000-0000-4000-8000-00000000000a', owner, jsonb_build_array(jsonb_build_object('kind', 'product.update',
      'payload', jsonb_build_object('productId', koefte, 'changes', jsonb_build_object('costCents', 250))))));
  r := v::jsonb;
  assert jsonb_array_length(r->'proposals') = 1 and not (r->'proposals'->0->'payload'->'changes' ? 'costGrossCents'), 'a net EK: '||v;
  perform set_config('cp.net', r->'proposals'->0->>'id', false);
end $$;
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; koefte uuid := 'c0e00000-0000-4000-8003-000000000001'; v text;
begin
  v := cp.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, 'c0e00000-0000-4000-8000-00000000000a', current_setting('cp.net')));
  assert v::jsonb->>'status' = 'accepted', v;
  assert (select purchase_price_net_cents = 250 and purchase_price_gross_cents is null from public.products where id = koefte), 'net accepted: the gross cleared';
  assert (select count(*) from cp.open(koefte)) = 1 and (select (payload->'costChange'->>'fromGrossCents', payload->'costChange'->>'toGrossCents')
      = ('260', '268') from cp.open(koefte)), 'the net EK accepted: from the stored gross to the net one x 1,07: '||(select payload::text from cp.open(koefte));
  raise notice 'PASS CP-11 an Usta draft with a gross EK stores costGrossCents next to costCents and accept writes both columns (update and create), checked from the EK before the accept; a net EK accepted later clears the gross; a gross without its net is refused';
end $$;

-- CP-12 A gross EK for a product that already has that net EK (saved net before, gross null): net 2,18 € stored, the
-- import says "KV (brutto) 2,60" (costCents 218, costGrossCents 260): kept as a change, accept stores the gross. A gross
-- changed by hand since makes the proposal stale; the same gross as stored is no change.
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; redbull uuid := 'c0e00000-0000-4000-8003-000000000002'; v text; r jsonb;
begin
  v := cp.member(owner, format($q$ with u as (update public.products set purchase_price_gross_cents = null where id = %L returning id) select count(*)::text from u $q$, redbull));
  assert v = '1', v;
  v := cp.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', %L)::text $q$,
    'c0e00000-0000-4000-8000-00000000000a', owner, jsonb_build_array(jsonb_build_object('kind', 'product.update',
      'payload', jsonb_build_object('productId', redbull, 'changes', jsonb_build_object('costCents', 218, 'costGrossCents', 260))))));
  r := v::jsonb;
  assert jsonb_array_length(r->'proposals') = 1, 'kept although the net EK stays: '||v;
  assert r->'proposals'->0->'payload'->'changes' = '{"costCents": 218, "costGrossCents": 260}'::jsonb, v;
  assert r->'proposals'->0->'before' @> '{"costCents": 218, "costGrossCents": null}'::jsonb, 'before with the stored gross: '||v;
  perform set_config('cp.gross', r->'proposals'->0->>'id', false);
end $$;
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; redbull uuid := 'c0e00000-0000-4000-8003-000000000002'; v text;
begin
  v := cp.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, 'c0e00000-0000-4000-8000-00000000000a', current_setting('cp.gross')));
  assert v::jsonb->>'status' = 'accepted', v;
  assert (select (purchase_price_net_cents, purchase_price_gross_cents) = (218, 260) from public.products where id = redbull), 'gross 2,60 € stored';
end $$;
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; redbull uuid := 'c0e00000-0000-4000-8003-000000000002'; v text; r jsonb;
begin
  v := cp.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', %L)::text $q$,
    'c0e00000-0000-4000-8000-00000000000a', owner, jsonb_build_array(
      jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', redbull, 'changes', jsonb_build_object('costCents', 218, 'costGrossCents', 260))))));
  assert jsonb_array_length(v::jsonb->'proposals') = 0 and v::jsonb->'dropped'->0->>'hint' = 'no_change', 'the stored gross again: no change: '||v;
  v := cp.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', %L)::text $q$,
    'c0e00000-0000-4000-8000-00000000000a', owner, jsonb_build_array(
      jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', redbull, 'changes', jsonb_build_object('costCents', 218, 'costGrossCents', 261))))));
  r := v::jsonb;
  assert jsonb_array_length(r->'proposals') = 1, v;
  perform set_config('cp.gross', r->'proposals'->0->>'id', false);
  v := cp.member(owner, format($q$ with u as (update public.products set purchase_price_gross_cents = 262 where id = %L returning id) select count(*)::text from u $q$, redbull));
  assert v = '1', v;
end $$;
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; redbull uuid := 'c0e00000-0000-4000-8003-000000000002'; v text;
begin
  v := cp.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, 'c0e00000-0000-4000-8000-00000000000a', current_setting('cp.gross')));
  assert v::jsonb->>'status' = 'stale' and v::jsonb->'result'->>'reason' = 'changed_since', v;
  assert (select purchase_price_gross_cents from public.products where id = redbull) = 262, 'the gross by hand stays';
  raise notice 'PASS CP-12 net 2,18 € stored without gross, import "KV (brutto) 2,60": the change is kept and accept stores 2,60 €; the stored gross again is no change; a gross changed by hand since makes the proposal stale';
end $$;

-- CP-13 A "Bald verfügbar" product (202611032001) is a real product: its EK change gets a price proposal too, and
-- accepting it changes the price only; coming_soon and available_from stay as they are.
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; soon uuid := 'c0e00000-0000-4000-8003-000000000021'; p public.agent_proposals;
begin
  insert into public.products(id, tenant_id, category_id, name, slug, price_cents, selling_price_gross_cents, selling_price_net_cents,
    tax_rate, is_available, is_sold_out, sort_order, coming_soon, available_from)
  values (soon, 'c0e00000-0000-4000-8000-00000000000a', 'c0e00000-0000-4000-8002-000000000001', 'Lahmacun', 'lahmacun', 500, 500, 467,
    7, true, false, 20, true, current_date + 14);
  assert cp.set_cost(owner, soon, 200) = '1', 'EK 2,14 € brutto';
  select * into p from cp.open(soon);
  assert p.id is not null and (p.payload->'changes'->>'priceCents')::int = (public.usta_formula_price(214, 7, 2.5, 0)->>'priceCents')::int,
    'a proposal by the tenant''s formula: '||coalesce(p.payload::text, 'none');
  perform set_config('cp.soon', p.id::text, false);
end $$;
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; soon uuid := 'c0e00000-0000-4000-8003-000000000021'; v text;
begin
  v := cp.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, 'c0e00000-0000-4000-8000-00000000000a', current_setting('cp.soon')));
  assert v::jsonb->>'status' = 'accepted', v;
  assert (select (selling_price_gross_cents, coming_soon, available_from) = ((public.usta_formula_price(214, 7, 2.5, 0)->>'priceCents')::int, true, current_date + 14)
    from public.products where id = soon), 'price changed, still coming soon from the same day';
  raise notice 'PASS CP-13 a coming-soon product gets the price proposal like any product; accepting it keeps coming_soon and available_from';
end $$;

-- CP-14 A menu import row with a stated price ("Börek 7,50 / KV 2,46" brutto, 7 %: costCents 230, costGrossCents 246)
-- accepted: the EK is checked, ONE open EK proposal with the formula price from the gross as given (none left behind
-- from the net EK before the gross is written). A row priced by the formula ("Pide", the formula price of 2,46 €)
-- accepted: none.
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; v text; r jsonb; v_formula integer := (public.usta_formula_price(246, 7, 2.5, 0)->>'priceCents')::integer;
begin
  assert v_formula <> 750, 'the formula price differs from 7,50 €';
  v := cp.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', %L)::text $q$,
    'c0e00000-0000-4000-8000-00000000000a', owner, jsonb_build_array(
      jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Börek', 'priceCents', 750, 'taxRate', 7,
        'categoryId', 'c0e00000-0000-4000-8002-000000000001', 'costCents', 230, 'costGrossCents', 246, 'isAvailable', true)),
      jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Pide', 'priceCents', v_formula, 'taxRate', 7,
        'categoryId', 'c0e00000-0000-4000-8002-000000000001', 'costCents', 230, 'costGrossCents', 246, 'isAvailable', true)))));
  r := v::jsonb;
  assert jsonb_array_length(r->'proposals') = 2, 'recorded: '||v;
  perform set_config('cp.direct', r->'proposals'->0->>'id', false);
  perform set_config('cp.formula', r->'proposals'->1->>'id', false);
end $$;
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; v text;
begin
  v := cp.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, 'c0e00000-0000-4000-8000-00000000000a', current_setting('cp.direct')));
  assert v::jsonb->>'status' = 'accepted', v;
end $$;
do $$
declare owner uuid := 'c0e00000-0000-4000-8001-000000000001'; v text;
begin
  v := cp.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, 'c0e00000-0000-4000-8000-00000000000a', current_setting('cp.formula')));
  assert v::jsonb->>'status' = 'accepted', v;
end $$;
do $$
declare boerek uuid; pide uuid; p public.agent_proposals;
begin
  select id into boerek from public.products where tenant_id = 'c0e00000-0000-4000-8000-00000000000a' and name = 'Börek';
  select id into pide from public.products where tenant_id = 'c0e00000-0000-4000-8000-00000000000a' and name = 'Pide';
  assert (select (price_cents, purchase_price_net_cents, purchase_price_gross_cents) = (750, 230, 246) from public.products where id = boerek), 'Börek as given';
  assert (select count(*) from public.agent_proposals where target_id = boerek and payload ? 'costChange') = 1, 'exactly one EK proposal, none left behind';
  select * into p from cp.open(boerek);
  assert p.payload->'changes'->>'priceCents' = public.usta_formula_price(246, 7, 2.5, 0)->>'priceCents' and p.before->>'priceCents' = '750',
    'the formula price of 2,46 €: '||coalesce(p.payload::text, 'none');
  assert (p.payload->'costChange') - 'calculation' = '{"toCents": 230, "toGrossCents": 246, "taxRate": 7, "factor": 2.5, "feePercent": 0}'::jsonb, (p.payload->'costChange')::text;
  assert not exists (select 1 from public.agent_proposals where target_id = pide and payload ? 'costChange'), 'priced by the formula: none';
  raise notice 'PASS CP-14 an import row with a stated price (Börek 7,50 € / KV 2,46 € brutto) accepted: one EK proposal with the formula price from the gross as given; a row priced by the formula accepted: none';
end $$;
