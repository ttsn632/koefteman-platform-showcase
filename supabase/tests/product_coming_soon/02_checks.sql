-- "Bald verfügbar" (202611032001): shown in the shop, orderable nowhere before its day, orderable on and after it without
-- anyone switching; the till gets it as inactive; Usta proposes it and "Annehmen" applies it.
\set ON_ERROR_STOP on
set client_min_messages = notice;

do $$ begin
  assert has_column_privilege('anon', 'public.products', 'coming_soon', 'select')
     and has_column_privilege('anon', 'public.products', 'available_from', 'select')
     and has_column_privilege('authenticated', 'public.products', 'available_from', 'select'), 'the shop reads the switch and the day';
  assert not has_function_privilege('anon', 'public.product_is_coming_soon(uuid,boolean,date)', 'execute')
     and not has_function_privilege('authenticated', 'public.product_is_coming_soon(uuid,boolean,date)', 'execute'), 'the rule is internal';
  assert not has_function_privilege('authenticated', 'public.guard_order_item_coming_soon()', 'execute')
     and not has_function_privilege('authenticated', 'public.audit_product_coming_soon()', 'execute'), 'trigger functions are internal';
  assert has_function_privilege('authenticated', 'public.accept_agent_proposal_v1(uuid,uuid,numeric,jsonb,jsonb,boolean)', 'execute')
     and not has_function_privilege('anon', 'public.accept_agent_proposal_v1(uuid,uuid,numeric,jsonb,jsonb,boolean)', 'execute'), 'accept: authenticated only';
  assert not has_function_privilege('authenticated', 'public.agent_proposal_checked(uuid,jsonb,text[],text[],uuid[],uuid[])', 'execute')
     and not has_function_privilege('authenticated', 'public.agent_proposal_choice_checked(uuid,jsonb,text[],text[],uuid[],uuid[])', 'execute'), 'checks are internal';
  raise notice 'PASS CS-01 grants: switch and day readable by the shop; the rule, the guard and the checks are internal; accept authenticated only';
end $$;

do $$ declare t uuid := cs.t('a'); begin
  assert not public.product_is_coming_soon(t, false, null) and not public.product_is_coming_soon(t, false, cs.today() + 5)
     and not public.product_is_coming_soon(t, null, null), 'off: orderable';
  assert public.product_is_coming_soon(t, true, null), 'on without a day: coming soon';
  assert public.product_is_coming_soon(t, true, cs.today() + 1), 'before the day: coming soon';
  assert not public.product_is_coming_soon(t, true, cs.today()) and not public.product_is_coming_soon(t, true, cs.today() - 1),
    'on and after the day: orderable';
  begin
    update public.products set available_from = cs.today() + 3 where id = cs.p('01');
    raise exception 'a day without the switch was stored';
  exception when check_violation then null;
  end;
  raise notice 'PASS CS-02 rule: coming soon = switched on and without a day or before it (restaurant time zone); a day needs the switch';
end $$;

do $$ declare v text; begin
  v := cs.anon(format($q$ select jsonb_agg(jsonb_build_array(name, coming_soon, available_from) order by sort_order)::text
    from public.products where tenant_id = %L $q$, cs.t('a')));
  assert v::jsonb = jsonb_build_array(jsonb_build_array('Köfte', false, null), jsonb_build_array('Spießbraten', true, cs.today() + 1),
    jsonb_build_array('Lahmacun', true, null), jsonb_build_array('Ayran', true, cs.today()), jsonb_build_array('Gestern', true, cs.today() - 1)),
    'the shop sees the coming-soon products with switch and day, a product not in the shop stays hidden: ' || v;
  raise notice 'PASS CS-03 storefront: coming-soon products stay readable (greyed out in the shop), a product not listed stays hidden as before';
end $$;

do $$ declare v text; n integer := (select count(*) from public.orders where tenant_id = cs.t('a')); begin
  v := cs.shop(cs.line(cs.p('02')));
  assert v = 'ERR:P0001:product_coming_soon', 'Spießbraten before its day: ' || v;
  v := cs.shop(cs.line(cs.p('03')));
  assert v = 'ERR:P0001:product_coming_soon', 'Lahmacun without a day: ' || v;
  v := cs.shop(cs.line(cs.p('01')) || cs.line(cs.p('02')));
  assert v = 'ERR:P0001:product_coming_soon', 'a cart with one coming-soon line: ' || v;
  assert (select count(*) from public.orders where tenant_id = cs.t('a')) = n, 'no order left behind';
  assert cs.shop(cs.line(cs.p('04'))) = 'OK', 'Ayran on its day';
  assert cs.shop(cs.line(cs.p('05'))) = 'OK', 'Gestern after its day';
  assert cs.shop(cs.line(cs.p('01'))) = 'OK', 'Köfte as before';
  raise notice 'PASS CS-04 shop checkout refuses a coming-soon product before its day (also without a day) and leaves no order; on and after the day it is ordered as usual';
end $$;

do $$ declare v text; begin
  v := cs.counter(cs.line(cs.p('02')));
  assert v = 'ERR:P0001:product_coming_soon', 'counter before the day: ' || v;
  v := cs.counter(cs.line(cs.p('04')));
  assert v = 'OK', 'counter on the day: ' || v;
  v := cs.run('postgres', null, format($q$ insert into public.order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity, options, line_total_cents, tax_rate)
    select tenant_id, id, %L, 'Spießbraten', 1290, 1, '[]', 1290, 7 from public.orders where tenant_id = %L limit 1 returning 'inserted' $q$, cs.p('02'), cs.t('a')));
  assert v = 'ERR:P0001:product_coming_soon', 'any other path that writes an order line: ' || v;
  raise notice 'PASS CS-05 counter order and any direct order line refuse a coming-soon product before its day; on the day the counter sells it';
end $$;

do $$ declare v text; begin
  v := cs.anon(format($q$ select public.get_product_options_v1(%L, %L)::text $q$, cs.t('a'), cs.p('01')));
  assert (select jsonb_agg(i->>'name' order by i->>'name') from jsonb_array_elements(v::jsonb->'items') i) = '["Knoblauch"]'::jsonb,
    'the coming-soon option is not offered: ' || v;
  v := cs.shop(cs.line(cs.p('01'), jsonb_build_array(cs.i('02'))));
  assert v = 'ERR:22023:option_unknown' or v like 'ERR:%option_unknown%', 'ordering the coming-soon option: ' || v;
  assert cs.shop(cs.line(cs.p('01'), jsonb_build_array(cs.i('01')))) = 'OK', 'the other option as before';
  update public.products set available_from = cs.today() where id = cs.p('08');
  v := cs.anon(format($q$ select public.get_product_options_v1(%L, %L)::text $q$, cs.t('a'), cs.p('01')));
  assert (select jsonb_agg(i->>'name' order by i->>'name') from jsonb_array_elements(v::jsonb->'items') i) = '["Knoblauch", "Scharf"]'::jsonb,
    'on its day the option is offered again: ' || v;
  assert cs.shop(cs.line(cs.p('01'), jsonb_build_array(cs.i('02')))) = 'OK', 'and orderable';
  raise notice 'PASS CS-06 options: an option whose product is coming soon is not offered and refused as unknown; on its day it is back without a change';
end $$;

do $$ declare n integer; v text; begin
  -- From the day on, without anyone switching: the same product, the day moved to today (as the calendar would).
  update public.products set available_from = cs.today() where id = cs.p('02');
  assert cs.shop(cs.line(cs.p('02'))) = 'OK', 'Spießbraten from its day on';
  assert cs.counter(cs.line(cs.p('02'))) = 'OK', 'also at the counter';
  update public.products set available_from = cs.today() + 1 where id = cs.p('02');
  -- Staff keep only the switches of 202610221202.
  v := cs.member(cs.u('2'), format($q$ update public.products set coming_soon = false, available_from = null where id = %L returning 'changed' $q$, cs.p('02')));
  assert v like 'ERR:42501:%', 'staff cannot change it: ' || coalesce(v, 'null');
  -- Owners and admins write it as the other product fields; audited.
  v := cs.member(cs.u('5'), format($q$ update public.products set available_from = %L where id = %L returning 'changed' $q$, cs.today() + 27, cs.p('02')));
  assert v = 'changed', 'admin sets the day: ' || coalesce(v, 'null');
  select count(*) into n from public.tenant_admin_audit_events where action = 'product.coming_soon_changed' and target = cs.p('02')::text
    and source = 'admin_ui' and actor_user_id = cs.u('5') and previous->>'available_from' = (cs.today() + 1)::text
    and next->>'available_from' = (cs.today() + 27)::text and next->>'coming_soon' = 'true';
  assert n = 1, 'audited as product.coming_soon_changed: ' || n;
  raise notice 'PASS CS-07 from its day on the product is ordered without a switch; staff cannot change it, owners and admins can (audited product.coming_soon_changed)';
end $$;

do $$ declare v jsonb; begin
  v := public.hellocash_article_job_context_v1(cs.t('a'), cs.p('02'));
  assert (v->'product'->>'comingSoon')::boolean, 'runner context: coming soon ' || v::text;
  v := public.hellocash_article_job_context_v1(cs.t('a'), cs.p('04'));
  assert not (v->'product'->>'comingSoon')::boolean, 'on its day it is not: ' || v::text;
  v := public.hellocash_reconcile_state_v1(cs.t('a'));
  assert (v->0->'product'->>'comingSoon')::boolean and v->0->>'productId' = cs.p('02')::text, 'reconcile state: ' || v::text;
  delete from public.integration_jobs where tenant_id = cs.t('a');
  update public.products set coming_soon = false, available_from = null where id = cs.p('02');
  assert (select count(*) from public.integration_jobs where tenant_id = cs.t('a') and provider = 'hellocash' and kind = 'article.push'
    and subject_id = cs.p('02') and status = 'pending') = 1, 'a change of the switch queues a push';
  assert (select sync_status from public.product_external_mappings where product_id = cs.p('02')) = 'pending', 'the link waits for it';
  update public.integration_jobs set status = 'succeeded', completed_at = now() where tenant_id = cs.t('a');
  update public.products set coming_soon = true, available_from = cs.today() + 27 where id = cs.p('02');
  assert (select count(*) from public.integration_jobs where tenant_id = cs.t('a') and kind = 'article.push' and status = 'pending') = 1,
    'switching it on again queues the next push';
  raise notice 'PASS CS-08 HelloCash: runner context and reconcile state carry comingSoon (today); switching it or moving the day queues a push';
end $$;

do $$ declare m jsonb; v text; st text := '{"name":"Spießbraten","takeAwayGrossCents":900,"takeAwayTaxRate":7,"categoryId":null,"status":"inactive"}'; begin
  perform public.record_hellocash_article_sync_v1(cs.t('a'), cs.p('02'), '4711', 'synced', st::jsonb, '2026-11-04T09:00:00Z', null, null, null, true);
  select metadata into m from public.product_external_mappings where product_id = cs.p('02');
  assert m->'comingSoonInactive'->'baseline' = st::jsonb and (m->'comingSoonInactive'->>'remoteUpdatedAt')::timestamptz = '2026-11-04T09:00:00Z',
    'the push that set it inactive for coming soon leaves its marker: ' || m::text;
  perform public.record_hellocash_article_sync_v1(cs.t('a'), cs.p('02'), '4711', 'checked', st::jsonb, '2026-11-04T09:30:00Z');
  select metadata into m from public.product_external_mappings where product_id = cs.p('02');
  assert (m->'comingSoonInactive'->>'remoteUpdatedAt')::timestamptz = '2026-11-04T09:00:00Z', 'the periodic check keeps the marker as recorded: ' || m::text;
  perform public.record_hellocash_article_sync_v1(cs.t('a'), cs.p('02'), '4711', 'synced', st::jsonb, '2026-11-04T10:00:00Z');
  assert not (select metadata ? 'comingSoonInactive' from public.product_external_mappings where product_id = cs.p('02')), 'a push without the flag removes it';
  perform public.record_hellocash_article_sync_v1(cs.t('a'), cs.p('02'), '4711', 'synced', st::jsonb, '2026-11-04T11:00:00Z', null, null, null, true);
  perform public.record_hellocash_article_sync_v1(cs.t('a'), cs.p('02'), '4711', 'deviation', null, null,
    jsonb_build_object('detectedAt', now(), 'remoteUpdatedAt', '2026-11-04T12:00:00Z', 'remote', st::jsonb, 'fields', '["name"]'::jsonb));
  assert not (select metadata ? 'comingSoonInactive' from public.product_external_mappings where product_id = cs.p('02')), 'a deviation removes it';
  begin
    perform public.record_hellocash_article_sync_v1(cs.t('a'), cs.p('02'), '4711', 'synced', jsonb_set(st::jsonb, '{status}', '"active"'), now(), null, null, null, true);
    v := 'accepted';
  exception when sqlstate '22023' then v := 'refused'; end;
  assert v = 'refused', 'the marker only goes with an inactive state: ' || v;
  assert not has_function_privilege('authenticated', 'public.record_hellocash_article_sync_v1(uuid,uuid,text,text,jsonb,timestamptz,jsonb,text,jsonb,boolean)', 'execute')
    and has_function_privilege('service_role', 'public.record_hellocash_article_sync_v1(uuid,uuid,text,text,jsonb,timestamptz,jsonb,text,jsonb,boolean)', 'execute'),
    'service role only';
  raise notice 'PASS CS-08b HelloCash: the coming-soon marker is recorded with the push that set the article inactive, kept by the check, removed by another push or a deviation';
end $$;

-- Usta in Sortiment: product.coming_soon.
do $$ begin
  perform public.set_kitchen_agent_v1(cs.t('a'), true, '{kitchen}', 'Betreiber, Test');
  perform public.set_usta_sortiment_v1(cs.t('a'), '{owner,admin}', 'Betreiber, Test');
  perform public.set_kitchen_agent_v1(cs.t('b'), true, '{kitchen}', 'Betreiber, Test');
  perform public.set_usta_sortiment_v1(cs.t('b'), '{owner}', 'Betreiber, Test');
end $$;

do $$ declare r jsonb; begin
  r := cs.record(cs.t('a'), cs.u('1'), jsonb_build_array(
    cs.soon(cs.p('01'), true, (cs.today() + 27)::text),
    cs.soon(cs.p('03'), false),
    cs.soon(cs.p('05'), true),
    cs.soon(cs.p('02'), true, (cs.today() + 27)::text),
    cs.soon(cs.p('01'), true, cs.today()::text),
    cs.soon(cs.p('01'), true, '2026-02-30'),
    cs.soon(cs.p('01'), true, '1.12.2026'),
    cs.soon(cs.p('01'), false, (cs.today() + 5)::text),
    cs.soon(cs.p('09'), true),
    cs.soon('c5000000-0000-4000-8003-0000000000ff', true),
    jsonb_build_object('kind', 'product.coming_soon', 'payload', jsonb_build_object('productId', cs.p('01'), 'comingSoon', 'ja')),
    jsonb_build_object('kind', 'product.coming_soon', 'payload', jsonb_build_object('productId', cs.p('01'), 'comingSoon', true, 'priceCents', 1)),
    cs.soon(cs.p('05'), false)));
  assert (select jsonb_agg(jsonb_build_array(p->>'kind', p->'payload', p->'before') order by o) from jsonb_array_elements(r->'proposals') with ordinality x(p, o))
    = jsonb_build_array(
      jsonb_build_array('product.coming_soon', jsonb_build_object('productId', cs.p('01'), 'comingSoon', true, 'availableFrom', cs.today() + 27),
        jsonb_build_object('name', 'Köfte', 'comingSoon', false, 'availableFrom', null)),
      jsonb_build_array('product.coming_soon', jsonb_build_object('productId', cs.p('03'), 'comingSoon', false, 'availableFrom', null),
        jsonb_build_object('name', 'Lahmacun', 'comingSoon', true, 'availableFrom', null)),
      jsonb_build_array('product.coming_soon', jsonb_build_object('productId', cs.p('05'), 'comingSoon', true, 'availableFrom', null),
        jsonb_build_object('name', 'Gestern', 'comingSoon', true, 'availableFrom', cs.today() - 1))),
    'three proposals stored with their before-values: ' || r::text;
  assert (select jsonb_agg(jsonb_build_array((d->>'index')::int, d->>'hint') order by (d->>'index')::int) from jsonb_array_elements(r->'dropped') d)
    = '[[4, "no_change"], [5, "invalid_date"], [6, "invalid_date"], [7, "invalid_date"], [8, "invalid_date"], [9, "product_archived"], [10, "unknown_product"], [11, "invalid_proposal"], [12, "invalid_proposal"], [13, "duplicate"]]'::jsonb,
    'refused with their hints: ' || (r->'dropped')::text;
  raise notice 'PASS CS-09 Usta records product.coming_soon with the before-value; refuses no change, a day that is malformed, not after today or without the switch, an archived or unknown product, other fields, and a second one for the same product';
end $$;

do $$ declare t uuid := cs.t('a'); koefte uuid; lahmacun uuid; gestern uuid; v text; begin
  select id into koefte from public.agent_proposals where tenant_id = t and kind = 'product.coming_soon' and target_id = cs.p('01');
  select id into lahmacun from public.agent_proposals where tenant_id = t and kind = 'product.coming_soon' and target_id = cs.p('03');
  select id into gestern from public.agent_proposals where tenant_id = t and kind = 'product.coming_soon' and target_id = cs.p('05');
  v := cs.member(cs.u('1'), format($q$ select public.agent_proposal_open(%L, %L)::text $q$, t, koefte));
  assert v like 'ERR:42501:%', 'opened only through accept_agent_proposal_v1: ' || v;
  v := cs.member(cs.u('2'), format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, koefte));
  assert v like 'ERR:42501:%', 'staff is not released: ' || v;
  v := cs.member(cs.u('4'), format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, koefte));
  assert v like 'ERR:42501:%', 'another restaurant: ' || v;
  assert not (select coming_soon from public.products where id = cs.p('01')), 'a refused accept changes nothing';
  v := cs.member(cs.u('1'), format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, koefte));
  assert v::jsonb->>'status' = 'accepted', 'owner accepts: ' || v;
  assert (select coming_soon and available_from = cs.today() + 27 from public.products where id = cs.p('01')), 'Köfte is coming soon';
  assert cs.shop(cs.line(cs.p('01'))) = 'ERR:P0001:product_coming_soon', 'and no longer orderable';
  assert (select count(*) from public.tenant_admin_audit_events where tenant_id = t and source = 'ai' and action = 'agent_proposal.accepted'
    and target = cs.p('01')::text and next->>'kind' = 'product.coming_soon' and next->>'proposalId' = koefte::text) = 1, 'proposal audited';
  assert (select count(*) from public.tenant_admin_audit_events where tenant_id = t and source = 'ai' and action = 'product.coming_soon_changed'
    and target = cs.p('01')::text) = 1, 'the product change audited with source ai';
  v := cs.member(cs.u('1'), format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, koefte));
  assert v::jsonb->>'status' = 'accepted' and not (v::jsonb->>'changed')::boolean, 'a second accept changes nothing: ' || v;
  -- Changed by hand meanwhile: stale.
  update public.products set available_from = cs.today() + 2 where id = cs.p('05');
  v := cs.member(cs.u('5'), format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, gestern));
  assert v::jsonb->>'status' = 'stale' and v::jsonb->'result'->>'reason' = 'changed_since', 'stale: ' || v;
  assert (select available_from = cs.today() + 2 from public.products where id = cs.p('05')), 'a stale proposal changes nothing';
  -- Back to normal: the admin accepts "wieder normal bestellbar".
  v := cs.member(cs.u('5'), format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, lahmacun));
  assert v::jsonb->>'status' = 'accepted', 'admin accepts: ' || v;
  assert (select not coming_soon and available_from is null from public.products where id = cs.p('03')), 'Lahmacun orderable';
  assert cs.shop(cs.line(cs.p('03'))) = 'OK', 'and ordered';
  raise notice 'PASS CS-10 "Annehmen" of product.coming_soon: only through accept_agent_proposal_v1, only released roles of the restaurant; sets switch and day as the caller (audited, source ai), once; stale when changed meanwhile';
end $$;

-- Every earlier kind still goes through the accept of 202611031901 with all its arguments.
do $$ declare t uuid := cs.t('a'); r jsonb; listing uuid; created uuid; v text; begin
  r := cs.record(t, cs.u('1'), jsonb_build_array(
    jsonb_build_object('kind', 'product.listing', 'payload', jsonb_build_object('productId', cs.p('06'), 'isAvailable', true)),
    jsonb_build_object('kind', 'product.create', 'payload', jsonb_build_object('name', 'Döner', 'priceCents', 750, 'taxRate', 7,
      'categoryId', 'c5000000-0000-4000-8002-000000000001', 'description', 'Döner mit Soße. Enthält Sesam.', 'isAvailable', true,
      'allergenHint', jsonb_build_object('short', 'Döner mit Soße.')))));
  assert jsonb_array_length(r->'proposals') = 2, 'other kinds recorded as before: ' || r::text;
  listing := (r->'proposals'->0->>'id')::uuid; created := (r->'proposals'->1->>'id')::uuid;
  v := cs.member(cs.u('1'), format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, listing));
  assert v::jsonb->>'status' = 'accepted' and (select is_available from public.products where id = cs.p('06')), 'product.listing as before: ' || v;
  v := cs.member(cs.u('1'), format($q$ select public.accept_agent_proposal_v1(%L, %L, p_short_description => true)::text $q$, t, created));
  assert v::jsonb->>'status' = 'accepted', 'product.create with the shortened description: ' || v;
  assert (select description from public.products where tenant_id = t and name = 'Döner') = 'Döner mit Soße.', 'the short description choice still applies';
  raise notice 'PASS CS-11 every earlier kind is handed on unchanged (product.listing, product.create with p_short_description)';
end $$;

do $$ declare v text; begin
  v := cs.member(cs.u('1'), format($q$ select (public.usta_sortiment_read_v1(%L)->'products')::text $q$, cs.t('a')));
  assert (select jsonb_agg(jsonb_build_array(p->>'name', p->'comingSoon', p->'availableFrom') order by p->>'name') from jsonb_array_elements(v::jsonb) p
    where p->>'name' in ('Köfte', 'Ayran', 'Spießbraten')) = jsonb_build_array(
      jsonb_build_array('Ayran', false, cs.today()), jsonb_build_array('Köfte', true, cs.today() + 27), jsonb_build_array('Spießbraten', true, cs.today() + 27)),
    'Usta reads the state of today and the day: ' || v;
  raise notice 'PASS CS-12 Usta''s read model carries comingSoon (today) and availableFrom';
end $$;
