-- Plan values of the cost preview (202610300531) sequential SQL checks in tenant C, after 03_cards_v2.sql. Each block
-- raises on failure and prints PASS on success.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- V-11 the card plan: saved through the audited RPC, kept by a payload without it, cleared with null, refused out of
-- bounds; never in the shop's card status.
set role authenticated;
do $$ declare v jsonb; c jsonb; v_base jsonb; v_tenant uuid := 'a1700000-0000-4000-8000-00000000000c';
  v_id uuid := (select id from lt.ids where name = 'latte11'); v_latte uuid := 'a1700000-0000-4000-8001-000000000021'; begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000121');
 v_base := jsonb_build_object('id',v_id,'name','Latte vor 11 Uhr','stampsRequired',5,'rewardProductId',v_latte,
  'qualifyingProductIds',jsonb_build_array(v_latte),'isActive',true);
 c := (select x from jsonb_array_elements(public.get_loyalty_cards_v1(v_tenant) -> 'cards') x where x ->> 'id' = v_id::text);
 assert c ? 'plannedUnitsPerMonth' and c -> 'plannedUnitsPerMonth' = 'null'::jsonb,'no plan yet '||c::text;
 v := public.save_loyalty_card_v1(v_tenant, v_base || '{"plannedUnitsPerMonth": 900}', 'admin_ui');
 c := (select x from jsonb_array_elements(v -> 'cards') x where x ->> 'id' = v_id::text);
 assert (c ->> 'plannedUnitsPerMonth')::int = 900 and c ->> 'timeUntil' = '11:00','plan saved, rules kept '||c::text;
 v := public.save_loyalty_card_v1(v_tenant, v_base, 'api');
 assert (select (x ->> 'plannedUnitsPerMonth')::int from jsonb_array_elements(v -> 'cards') x where x ->> 'id' = v_id::text) = 900,'older client keeps the plan';
 foreach c in array array['{"plannedUnitsPerMonth": -1}'::jsonb, '{"plannedUnitsPerMonth": 1000001}', '{"plannedUnitsPerMonth": 1.5}',
   '{"plannedUnitsPerMonth": "900"}', '{"plannedUnitsPerMonth": 12345678}'] loop
  begin perform public.save_loyalty_card_v1(v_tenant, v_base || c, 'admin_ui'); raise exception 'accepted %', c;
  exception when sqlstate '22023' then null; end;
 end loop;
 v := public.save_loyalty_card_v1(v_tenant, v_base || '{"plannedUnitsPerMonth": 0}', 'admin_ui');
 assert (select (x ->> 'plannedUnitsPerMonth')::int from jsonb_array_elements(v -> 'cards') x where x ->> 'id' = v_id::text) = 0,'zero is a plan';
 v := public.save_loyalty_card_v1(v_tenant, v_base || '{"plannedUnitsPerMonth": null}', 'admin_ui');
 assert (select x -> 'plannedUnitsPerMonth' from jsonb_array_elements(v -> 'cards') x where x ->> 'id' = v_id::text) = 'null'::jsonb,'null clears the plan';
 v := public.save_loyalty_card_v1(v_tenant, v_base || '{"plannedUnitsPerMonth": 900}', 'admin_ui');
 perform lt.as_user('a1700000-0000-4000-8000-000000000215');
 assert not exists (select 1 from jsonb_array_elements(public.get_loyalty_status_v1(v_tenant) -> 'cards') x where x ? 'plannedUnitsPerMonth'),'shop sees the plan';
end $$;
reset role;
do $$ begin
 assert (select string_agg(x, ',' order by x collate "C") from (select coalesce(previous ->> 'plannedUnitsPerMonth', '-') || '>' || coalesce(next ->> 'plannedUnitsPerMonth', '-') x
  from public.tenant_admin_audit_events where action = 'loyalty_card.updated' and (previous ->> 'plannedUnitsPerMonth') is distinct from (next ->> 'plannedUnitsPerMonth')) e) = '->900,->900,0>-,900>0','card plan audit (sorted)';
 raise notice 'PASS V-11 card plan saved (audited), kept by older clients, cleared with null, refused out of bounds, never in the shop';
end $$;

-- V-12 the planned net sales: optional key of the settings (missing keeps it, null clears it), audited, bounded.
set role authenticated;
do $$ declare v jsonb; s jsonb; v_tenant uuid := 'a1700000-0000-4000-8000-00000000000c'; begin
 perform lt.as_user('a1700000-0000-4000-8000-000000000121');
 assert public.get_loyalty_cards_v1(v_tenant) -> 'settings' -> 'plannedNetRevenueCents' = 'null'::jsonb,'no plan yet';
 v := public.save_loyalty_settings_v1(v_tenant, '{"plannedRedemptionRate": 0.8, "costBudgetPercent": 2, "termsText": "Teilnahme ab 16 Jahren.", "plannedNetRevenueCents": 5219665}', 'admin_ui');
 s := v -> 'settings';
 assert (s ->> 'plannedNetRevenueCents')::int = 5219665 and (s ->> 'plannedRedemptionRate')::numeric = 0.80,'saved '||s::text;
 v := public.save_loyalty_settings_v1(v_tenant, '{"plannedRedemptionRate": 0.8, "costBudgetPercent": 1, "termsText": "Teilnahme ab 16 Jahren."}', 'api');
 assert (v -> 'settings' ->> 'plannedNetRevenueCents')::int = 5219665 and (v -> 'settings' ->> 'costBudgetPercent')::numeric = 1,'older client keeps the plan';
 foreach s in array array['{"plannedNetRevenueCents": -1}'::jsonb, '{"plannedNetRevenueCents": 1000000001}', '{"plannedNetRevenueCents": 12345678901}',
   '{"plannedNetRevenueCents": 1.5}', '{"plannedNetRevenueCents": "1"}'] loop
  begin perform public.save_loyalty_settings_v1(v_tenant, '{"plannedRedemptionRate": 0.8, "costBudgetPercent": 1, "termsText": null}'::jsonb || s, 'admin_ui');
   raise exception 'accepted %', s;
  exception when sqlstate '22023' then null; end;
 end loop;
 v := public.save_loyalty_settings_v1(v_tenant, '{"plannedRedemptionRate": 0.8, "costBudgetPercent": 1, "termsText": "Teilnahme ab 16 Jahren.", "plannedNetRevenueCents": null}', 'admin_ui');
 assert v -> 'settings' -> 'plannedNetRevenueCents' = 'null'::jsonb,'null clears the plan';
 perform lt.as_user('a1700000-0000-4000-8000-000000000103');
 begin perform public.save_loyalty_settings_v1(v_tenant, '{"plannedRedemptionRate": 0.8, "costBudgetPercent": 1, "termsText": null, "plannedNetRevenueCents": 1}', 'admin_ui');
  raise exception 'another tenant saved the plan';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
 assert (select string_agg(x, ',' order by x collate "C") from (select coalesce(previous ->> 'plannedNetRevenueCents', '-') || '>' || coalesce(next ->> 'plannedNetRevenueCents', '-') x
  from public.tenant_admin_audit_events where action = 'loyalty_settings.updated' and (previous ->> 'plannedNetRevenueCents') is distinct from (next ->> 'plannedNetRevenueCents')) e) = '->5219665,5219665>-','settings plan audit (sorted)';
 raise notice 'PASS V-12 planned net sales saved (audited), kept by older clients, cleared with null, refused out of bounds and for other tenants';
end $$;
