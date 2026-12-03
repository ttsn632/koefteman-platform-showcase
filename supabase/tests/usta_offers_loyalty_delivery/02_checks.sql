-- Usta in Angebote/Rabatte, Treueprogramm und Liefergebiet (Stufe 4) checks: the three areas start off for every
-- restaurant; the gates follow Usta's switch, the area's switch and the role; the reads carry counts and names only, no
-- customer; every card write checks 'propose', refuses a state changed meanwhile (stale), keeps deleting and removing a
-- zone to the owner, never changes a referral offer or the terms text, and runs the existing RPC with source ai.
\set ON_ERROR_STOP on

-- UO-01 Off for every restaurant: gates closed, reads and writes refused.
do $$
declare a uuid := uo.tenant('a'); owner uuid := 'c5d00000-0000-4000-8001-000000000001'; v text; r jsonb; ar text;
begin
  assert (select count(*) from public.tenant_usta_areas where area in ('promotions', 'loyalty', 'delivery') and enabled) = 0, 'all off';
  assert (select string_agg(role || ':' || access, ',' order by area, role) from public.usta_role_matrix where area in ('promotions', 'loyalty', 'delivery'))
    = 'owner:propose,admin:propose,owner:propose,admin:propose,owner:propose,admin:propose', 'owner and admin propose, nobody else';
  foreach ar in array array['promotions', 'loyalty', 'delivery'] loop
    r := (uo.run(owner, format('select public.usta_%s_access_v1(%L)::text', ar, a)))::jsonb;
    assert r->>'enabled' = 'false' and r->>'released' = 'false', ar || ' off: ' || r::text;
    v := uo.run(owner, format('select public.usta_%s_read_v1(%L)::text', ar, a));
    assert v = 'ERR:42501:agent_off', ar || ' no read while off: ' || v;
  end loop;
  v := uo.run(owner, format($q$ select public.usta_set_promotion_active_v1(%L, %L, false, %L)::text $q$, a, uo.id(4, 1), public.promotion_snapshot(uo.id(4, 1))));
  assert v = 'ERR:42501:agent_off', 'no write while off: ' || v;
  raise notice 'PASS UO-01 Angebote/Rabatte, Treueprogramm, Liefergebiet off for every restaurant; reads and writes refused';
end $$;

-- Usta on for A (the kitchen in the orders, as Köfteman), then the three areas on by the operator.
select null from public.set_kitchen_agent_v1(uo.tenant('a'), true, '{kitchen}', 'Betreiber, Test');
select null from public.set_usta_area_v1(uo.tenant('a'), 'promotions', true, null, 'Betreiber, Test');
select null from public.set_usta_area_v1(uo.tenant('a'), 'loyalty', true, null, 'Betreiber, Test');
select null from public.set_usta_area_v1(uo.tenant('a'), 'delivery', true, null, 'Betreiber, Test');

-- UO-02 The gates: owner and admin propose; the kitchen and B's owner get nothing; internal helpers are not callable.
do $$
declare a uuid := uo.tenant('a'); owner uuid := 'c5d00000-0000-4000-8001-000000000001'; admin uuid := 'c5d00000-0000-4000-8001-000000000002';
  kitchen uuid := 'c5d00000-0000-4000-8001-000000000003'; other uuid := 'c5d00000-0000-4000-8001-000000000011'; v text; r jsonb; ar text;
begin
  foreach ar in array array['promotions', 'loyalty', 'delivery'] loop
    r := (uo.run(owner, format('select public.usta_%s_access_v1(%L)::text', ar, a)))::jsonb;
    assert r->>'enabled' = 'true' and r->>'access' = 'propose' and r->>'role' = 'owner', ar || ' owner: ' || r::text;
    r := (uo.run(admin, format('select public.usta_%s_access_v1(%L)::text', ar, a)))::jsonb;
    assert r->>'access' = 'propose', ar || ' admin: ' || r::text;
    r := (uo.run(kitchen, format('select public.usta_%s_access_v1(%L)::text', ar, a)))::jsonb;
    assert r->>'enabled' = 'true' and r->>'released' = 'false', ar || ' kitchen: ' || r::text;
    v := uo.run(kitchen, format('select public.usta_%s_read_v1(%L)::text', ar, a));
    assert v = 'ERR:42501:role_not_released', ar || ' kitchen reads nothing: ' || v;
    v := uo.run(other, format('select public.usta_%s_read_v1(%L)::text', ar, a));
    assert v = 'ERR:42501:role_not_released', ar || ' B''s owner reads nothing of A: ' || v;
    v := uo.run(null, format('select public.usta_%s_read_v1(%L)::text', ar, a));
    assert v like 'ERR:42501:%', ar || ' anon: ' || v;
  end loop;
  foreach v in array array['usta_catalog_names(%L)', 'usta_promotion_is_referral(%L, null)'] loop
    v := uo.run(owner, format('select public.' || v || '::text', a));
    assert v like 'ERR:42501:%', 'internal helpers are not callable: ' || v;
  end loop;
  raise notice 'PASS UO-02 gates: owner and admin propose, kitchen and another restaurant get nothing';
end $$;

-- UO-03 Offers read: A's offers only, uses and discount, 30 days, referral flag, catalogue names; no customer or order.
do $$
declare a uuid := uo.tenant('a'); owner uuid := 'c5d00000-0000-4000-8001-000000000001'; r jsonb; p jsonb;
begin
  r := (uo.run(owner, format('select public.usta_promotions_read_v1(%L)::text', a)))::jsonb;
  assert jsonb_array_length(r->'promotions') = 4, 'A''s four offers: ' || (r->'promotions')::text;
  assert not (r::text like '%B-Aktion%') and not (r::text like '%Pide B%'), 'nothing of B';
  select x into p from jsonb_array_elements(r->'promotions') x where x->>'name' = 'Gratis-Lieferung';
  assert (p->>'uses')::int = 1 and (p->>'uses30')::int = 1 and (p->>'discountCents')::int = 250 and p->>'deletable' = 'false', 'usage: ' || p::text;
  select x into p from jsonb_array_elements(r->'promotions') x where x->>'name' = 'Willkommen';
  assert p->>'referral' = 'true', 'referral flag';
  select x into p from jsonb_array_elements(r->'promotions') x where x->>'name' = 'Sommer-Coupon';
  assert p->'codes'->0->>'code' = 'SOMMER5' and p->>'referral' = 'false', 'codes: ' || p::text;
  assert jsonb_array_length(r->'catalog'->'products') = 3 and jsonb_array_length(r->'catalog'->'categories') = 2, 'catalogue';
  assert (select bool_or((x->>'archived')::boolean) from jsonb_array_elements(r->'catalog'->'products') x), 'archived flag';
  assert not (r::text ~* '(customerId|customer_id|"email"|example\.invalid|orderId|orderNumber|Synthetisch|Kund)'), 'no customer or order: ' || r::text;
  raise notice 'PASS UO-03 offers read: uses, discount, 30 days, referral flag, catalogue; no customer, no order';
end $$;

-- UO-04 Create and change an offer from a card: audited with source ai; stale when changed meanwhile; a new coupon needs
-- its first code, saved in the same transaction (a taken code leaves no offer); the referral offer is never changed.
do $$
declare a uuid := uo.tenant('a'); owner uuid := 'c5d00000-0000-4000-8001-000000000001'; admin uuid := 'c5d00000-0000-4000-8001-000000000002';
  kitchen uuid := 'c5d00000-0000-4000-8001-000000000003'; v text; r jsonb; snap jsonb; n int; new_offer jsonb;
begin
  new_offer := jsonb_build_object('id', null, 'name', 'Abend 15 %', 'publicLabel', '15 % ab 18 Uhr', 'trigger', 'automatic', 'type', 'percent_off',
    'percent', 15, 'amountCents', null, 'minOrderCents', 1500, 'startsAt', null, 'endsAt', null, 'orderTypes', '["pickup","delivery"]'::jsonb,
    'audience', 'all', 'newCustomerDays', null, 'bundleRule', 'exclude', 'isCombinable', false, 'usageLimitTotal', null,
    'usageLimitPerCustomer', null, 'isActive', true, 'targets', '[]'::jsonb);
  v := uo.run(kitchen, format('select public.usta_save_promotion_v1(%L, %L)::text', a, new_offer));
  assert v = 'ERR:42501:role_not_released', 'kitchen cannot: ' || v;
  r := (uo.run(admin, format('select public.usta_save_promotion_v1(%L, %L)::text', a, new_offer)))::jsonb;
  assert r->>'created' = 'true' and (r->'promotion'->>'percent')::numeric = 15, 'created: ' || r::text;
  assert (select source || ':' || action from public.tenant_admin_audit_events where tenant_id = a and target = r->>'savedId') = 'ai:promotion.created', 'audited ai';
  -- Change: the snapshot the card showed; a change made meanwhile is refused and nothing is written.
  snap := public.promotion_snapshot(uo.id(4, 1));
  v := uo.run(owner, format('select public.usta_save_promotion_v1(%L, %L, %L)::text', a,
    snap || jsonb_build_object('id', uo.id(4, 1), 'percent', 12), snap || '{"percent": 11}'));
  assert v = 'ERR:40001:stale', 'stale: ' || v;
  assert (select percent from public.promotions where id = uo.id(4, 1)) = 10, 'nothing written when stale';
  r := (uo.run(owner, format('select public.usta_save_promotion_v1(%L, %L, %L)::text', a, snap || jsonb_build_object('id', uo.id(4, 1), 'percent', 12), snap)))::jsonb;
  assert (select percent from public.promotions where id = uo.id(4, 1)) = 12 and r->>'created' = 'false', 'changed';
  assert (select count(*) from public.promotion_targets where promotion_id = uo.id(4, 1)) = 1, 'targets kept';
  -- The validation of save_promotion_v1 stays: 150 % is refused.
  snap := public.promotion_snapshot(uo.id(4, 1));
  v := uo.run(owner, format('select public.usta_save_promotion_v1(%L, %L, %L)::text', a, snap || jsonb_build_object('id', uo.id(4, 1), 'percent', 150), snap));
  assert v like 'ERR:22023:%', 'invalid percent: ' || v;
  -- A new coupon needs its code; with it both are saved; a taken code saves neither.
  new_offer := new_offer || '{"name": "Herbst-Coupon", "publicLabel": "3 € Rabatt", "trigger": "coupon", "type": "amount_off", "percent": null, "amountCents": 300}';
  v := uo.run(owner, format('select public.usta_save_promotion_v1(%L, %L)::text', a, new_offer));
  assert v = 'ERR:22023:code_needed', 'code needed: ' || v;
  n := (select count(*) from public.promotions where tenant_id = a);
  v := uo.run(owner, format('select public.usta_save_promotion_v1(%L, %L, null, %L)::text', a, new_offer, 'sommer5'));
  assert v like 'ERR:23505:%' and (select count(*) from public.promotions where tenant_id = a) = n, 'taken code: no offer left behind: ' || v;
  r := (uo.run(owner, format('select public.usta_save_promotion_v1(%L, %L, null, %L)::text', a, new_offer, 'herbst3')))::jsonb;
  assert (select code from public.coupon_codes where promotion_id = (r->>'savedId')::uuid) = 'HERBST3', 'coupon with its code';
  -- The referral offer is never changed from the chat.
  snap := public.promotion_snapshot(uo.id(4, 3));
  v := uo.run(owner, format('select public.usta_save_promotion_v1(%L, %L, %L)::text', a, snap || jsonb_build_object('id', uo.id(4, 3), 'percent', 50), snap));
  assert v = 'ERR:42501:referral', 'referral: ' || v;
  v := uo.run(owner, format('select public.usta_set_promotion_active_v1(%L, %L, false, %L)::text', a, uo.id(4, 3), snap));
  assert v = 'ERR:42501:referral', 'referral pause: ' || v;
  raise notice 'PASS UO-04 offers created and changed from a card (source ai), stale refused, coupon with code in one transaction, referral offer untouched';
end $$;

-- UO-05 Pause and resume; delete only by the owner, never an offer in use.
do $$
declare a uuid := uo.tenant('a'); owner uuid := 'c5d00000-0000-4000-8001-000000000001'; admin uuid := 'c5d00000-0000-4000-8001-000000000002';
  v text; snap jsonb; abend uuid := (select id from public.promotions where name = 'Abend 15 %');
begin
  snap := public.promotion_snapshot(uo.id(4, 2));
  v := uo.run(admin, format('select public.usta_set_promotion_active_v1(%L, %L, false, %L)::text', a, uo.id(4, 2), snap));
  assert v not like 'ERR:%' and not (select is_active from public.promotions where id = uo.id(4, 2)), 'paused: ' || v;
  v := uo.run(admin, format('select public.usta_set_promotion_active_v1(%L, %L, true, %L)::text', a, uo.id(4, 2), snap));
  assert v = 'ERR:40001:stale', 'resume with the old snapshot is stale: ' || v;
  v := uo.run(admin, format('select public.usta_delete_promotion_v1(%L, %L, %L)::text', a, abend, public.promotion_snapshot(abend)));
  assert v = 'ERR:42501:owner_only' and exists (select 1 from public.promotions where id = abend), 'admin cannot delete: ' || v;
  v := uo.run(owner, format('select public.usta_delete_promotion_v1(%L, %L, %L)::text', a, uo.id(4, 4), public.promotion_snapshot(uo.id(4, 4))));
  assert v = 'ERR:23503:', 'an offer in use stays: ' || v;
  v := uo.run(owner, format('select public.usta_delete_promotion_v1(%L, %L, %L)::text', a, abend, public.promotion_snapshot(abend)));
  assert v not like 'ERR:%' and not exists (select 1 from public.promotions where id = abend), 'owner deletes: ' || v;
  assert (select source from public.tenant_admin_audit_events where target = abend::text and action = 'promotion.deleted') = 'ai', 'delete audited ai';
  raise notice 'PASS UO-05 pause and resume from a card; delete owner only, an offer in use stays';
end $$;

-- UO-06 Loyalty: counts only, no terms text; a card created and changed (stale refused); the plan values keep the terms.
do $$
declare a uuid := uo.tenant('a'); owner uuid := 'c5d00000-0000-4000-8001-000000000001'; admin uuid := 'c5d00000-0000-4000-8001-000000000002';
  v text; r jsonb; c jsonb; snap jsonb;
begin
  r := (uo.run(owner, format('select public.usta_loyalty_read_v1(%L)::text', a)))::jsonb;
  c := r->'cards'->0;
  assert (c->>'collectors')::int = 2 and (c->>'openStamps')::int = 9 and (c->>'rewardsReady')::int = 1, 'counts: ' || c::text;
  assert (r->'totals'->>'members')::int = 2 and (r->'totals'->>'rewardsReady')::int = 1, 'totals: ' || (r->'totals')::text;
  assert r->'settings'->>'hasTerms' = 'true' and not (r->'settings' ? 'termsText') and not (r::text like '%Teilnahmebedingungen%'), 'no terms text';
  assert not (r::text ~* '(customerId|customer_id|"email"|example\.invalid|Kund|Synthetisch|orderId)'), 'no customer: ' || r::text;
  -- Change the card: 5 → 8 stamps.
  snap := public.loyalty_card_snapshot(uo.id(8, 1));
  v := uo.run(admin, format('select public.usta_save_loyalty_card_v1(%L, %L, %L)::text', a, snap || jsonb_build_object('id', uo.id(8, 1), 'stampsRequired', 8),
    snap || '{"stampsRequired": 6}'));
  assert v = 'ERR:40001:stale', 'stale: ' || v;
  v := uo.run(admin, format('select public.usta_save_loyalty_card_v1(%L, %L, %L)::text', a, snap || jsonb_build_object('id', uo.id(8, 1), 'stampsRequired', 8), snap));
  assert v not like 'ERR:%' and (select stamps_required from public.loyalty_stamp_cards where id = uo.id(8, 1)) = 8, 'changed: ' || v;
  assert (select source from public.tenant_admin_audit_events where target = uo.id(8, 1)::text order by created_at desc limit 1) = 'ai', 'audited ai';
  -- A new card.
  v := uo.run(owner, format('select public.usta_save_loyalty_card_v1(%L, %L)::text', a, jsonb_build_object('id', null, 'name', 'Getränke-Karte', 'stampsRequired', 10,
    'rewardProductId', 'c5d00000-0000-4000-8003-000000000002', 'qualifyingProductIds', '[]'::jsonb,
    'qualifyingCategories', jsonb_build_array(jsonb_build_object('categoryId', 'c5d00000-0000-4000-8002-000000000002', 'exclude', false)), 'isActive', false)));
  assert v not like 'ERR:%' and exists (select 1 from public.loyalty_stamp_cards where name = 'Getränke-Karte' and not is_active), 'created: ' || v;
  -- Plan values; the terms text stays, and is never accepted from the chat.
  v := uo.run(owner, format($q$ select public.usta_save_loyalty_settings_v1(%L, '{"plannedRedemptionRate": 0.7, "costBudgetPercent": 3, "plannedNetRevenueCents": 5000000, "termsText": "x"}', %L)::text $q$,
    a, public.loyalty_settings_snapshot(a) - 'termsText'));
  assert v = 'ERR:22023:', 'terms text refused: ' || v;
  v := uo.run(owner, format($q$ select public.usta_save_loyalty_settings_v1(%L, '{"plannedRedemptionRate": 0.7, "costBudgetPercent": 3, "plannedNetRevenueCents": 5000000}', %L)::text $q$,
    a, public.loyalty_settings_snapshot(a) - 'termsText'));
  assert v not like 'ERR:%', 'plan values: ' || v;
  assert (select planned_redemption_rate = 0.70 and cost_budget_percent = 3 and terms_text like 'Teilnahmebedingungen%' from public.loyalty_settings where tenant_id = a), 'terms kept';
  v := uo.run(owner, format($q$ select public.usta_save_loyalty_settings_v1(%L, '{"plannedRedemptionRate": 0.6, "costBudgetPercent": 3, "plannedNetRevenueCents": null}', '{"plannedRedemptionRate": 0.8, "costBudgetPercent": 2, "plannedNetRevenueCents": null}')::text $q$, a));
  assert v = 'ERR:40001:stale', 'settings stale: ' || v;
  raise notice 'PASS UO-06 loyalty: counts only, no terms text; cards created and changed (stale refused); plan values keep the terms';
end $$;

-- UO-07 Delivery: read; a fee changed (stale refused); a zone removed only by the owner; the admin's validation stays;
-- wait times audited.
do $$
declare a uuid := uo.tenant('a'); owner uuid := 'c5d00000-0000-4000-8001-000000000001'; admin uuid := 'c5d00000-0000-4000-8001-000000000002';
  v text; r jsonb; snap jsonb; next jsonb;
begin
  r := (uo.run(owner, format('select public.usta_delivery_read_v1(%L)::text', a)))::jsonb;
  assert r->>'is_enabled' = 'true' and jsonb_array_length(r->'zones') = 2 and (r->>'deliveryMinutes')::int = 40, 'read: ' || r::text;
  snap := public.delivery_settings_snapshot(a);
  next := jsonb_set(snap, '{zones,0,delivery_fee_cents}', '300');
  v := uo.run(admin, format('select public.usta_save_delivery_settings_v1(%L, %L, %L)::text', a, next, jsonb_set(snap, '{zones,0,delivery_fee_cents}', '200')));
  assert v = 'ERR:40001:stale', 'stale: ' || v;
  v := uo.run(admin, format('select public.usta_save_delivery_settings_v1(%L, %L, %L)::text', a, next, snap));
  assert v not like 'ERR:%' and (select delivery_fee_cents from public.tenant_delivery_zones where id = uo.id(9, 1)) = 300, 'fee changed: ' || v;
  assert (select source from public.tenant_admin_audit_events where tenant_id = a and action like 'delivery%' order by created_at desc limit 1) = 'ai', 'audited ai';
  -- Removing zone Nord: owner only.
  snap := public.delivery_settings_snapshot(a);
  next := jsonb_set(snap, '{zones}', jsonb_build_array(snap->'zones'->0));
  v := uo.run(admin, format('select public.usta_save_delivery_settings_v1(%L, %L, %L)::text', a, next, snap));
  assert v = 'ERR:42501:owner_only', 'admin cannot remove a zone: ' || v;
  -- The admin's validation: a postal code in two zones is refused.
  v := uo.run(admin, format('select public.usta_save_delivery_settings_v1(%L, %L, %L)::text', a,
    jsonb_set(snap, '{zones,1,postal_codes}', '["13347","10115"]'), snap));
  assert v = 'ERR:22023:', 'duplicate postal code refused: ' || v;
  v := uo.run(owner, format('select public.usta_save_delivery_settings_v1(%L, %L, %L)::text', a, next, snap));
  assert v not like 'ERR:%' and (select count(*) from public.tenant_delivery_zones where tenant_id = a) = 1, 'owner removes: ' || v;
  -- Wait times.
  v := uo.run(admin, format($q$ select public.usta_set_wait_times_v1(%L, 15, 45, '{"pickupMinutes": 15, "deliveryMinutes": 35}')::text $q$, a));
  assert v = 'ERR:40001:stale', 'wait stale: ' || v;
  v := uo.run(admin, format($q$ select public.usta_set_wait_times_v1(%L, 15, 300, '{"pickupMinutes": 15, "deliveryMinutes": 40}')::text $q$, a));
  assert v = 'ERR:22023:invalid_minutes', 'wait bounds: ' || v;
  v := uo.run(admin, format($q$ select public.usta_set_wait_times_v1(%L, 15, 45, '{"pickupMinutes": 15, "deliveryMinutes": 40}')::text $q$, a));
  assert v not like 'ERR:%' and (select delivery_minutes from public.tenants where id = a) = 45, 'wait set: ' || v;
  assert (select e.source || ':' || (e.next->>'deliveryMinutes') from public.tenant_admin_audit_events e where e.tenant_id = a and e.action = 'shop.wait_times_updated') = 'ai:45', 'wait audited';
  raise notice 'PASS UO-07 delivery: fee changed (stale refused), zone removal owner only, admin validation kept, wait times audited';
end $$;

-- UO-08 Metering accepts the three features (and keeps those of Stufe 2 and 3).
do $$
declare f text;
begin
  foreach f in array array['agent.promotions', 'agent.loyalty', 'agent.delivery', 'agent.hours', 'agent.stats', 'agent.staff', 'agent.haccp', 'agent.belege'] loop
    perform public.record_ai_usage_v1(uo.tenant('a'), f, 'anthropic:claude-haiku-5-5', 100, 10);
  end loop;
  assert (select count(*) from public.ai_usage_events where tenant_id = uo.tenant('a') and feature like 'agent.%') = 8, 'eight features recorded';
  raise notice 'PASS UO-08 metering: agent.promotions, agent.loyalty, agent.delivery (Stufe 2 and 3 features kept)';
end $$;

-- UO-09 Area off again: the cards are refused (agent_off), nothing written.
select null from public.set_usta_area_v1(uo.tenant('a'), 'promotions', false, null, 'Betreiber, Test');
do $$
declare a uuid := uo.tenant('a'); owner uuid := 'c5d00000-0000-4000-8001-000000000001'; v text; snap jsonb := public.promotion_snapshot(uo.id(4, 1));
begin
  v := uo.run(owner, format('select public.usta_save_promotion_v1(%L, %L, %L)::text', a, snap || jsonb_build_object('id', uo.id(4, 1), 'percent', 20), snap));
  assert v = 'ERR:42501:agent_off' and (select percent from public.promotions where id = uo.id(4, 1)) = 12, 'off again: ' || v;
  raise notice 'PASS UO-09 area off again: cards refused, nothing written';
end $$;
