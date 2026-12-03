-- Usta im Sortiment: allergens from the restaurant's list (product.allergens), recorded by the Worker (service role)
-- and accepted by the person's click through set_product_food_info_v1 with source ai. Owners and admins only, own
-- restaurant only, letters only from the quoted line, uncertain letters only after the person's decision, stale against
-- the declaration; afterwards the product can be ordered.
\set ON_ERROR_STOP on
set client_min_messages = notice;

do $$
begin
  perform public.set_kitchen_agent_v1('a1e00000-0000-4000-8000-00000000000a', true, '{kitchen}', 'Betreiber, Test');
  perform public.set_usta_sortiment_v1('a1e00000-0000-4000-8000-00000000000a', '{owner,admin}', 'Betreiber, Test');
  perform public.set_kitchen_agent_v1('a1e00000-0000-4000-8000-00000000000b', true, '{kitchen}', 'Betreiber, Test');
  perform public.set_usta_sortiment_v1('a1e00000-0000-4000-8000-00000000000b', '{owner}', 'Betreiber, Test');
end $$;

-- The line check on its own: the letters outside brackets, the bracketed ones, "keine", tables, unknown letters.
do $$
declare ok text[] := '{}'; v text;
begin
  perform public.agent_allergen_line_checked('Köfte Classic: A, C, I, J + Soße nach Wahl', '{A,C,I,J}', '{}', false, '{A,B,C,D,E,F,G,H,I,J,K,L,M,N}');
  perform public.agent_allergen_line_checked('Falafel Orient: A, K (G, falls mit Joghurt)', '{A,K}', '{G}', false, '{A,B,C,D,E,F,G,H,I,J,K,L,M,N}');
  perform public.agent_allergen_line_checked('Pommes: keine', '{}', '{}', true, '{A,B,C,D,E,F,G,H,I,J,K,L,M,N}');
  perform public.agent_allergen_line_checked('Falafel im Brot | Falafel Chili | A | K', '{A,K}', '{}', false, '{A,B,C,D,E,F,G,H,I,J,K,L,M,N}');
  perform public.agent_allergen_line_checked(E'Spießbraten Classic\tA, I, J', '{A,I,J}', '{}', false, '{A,B,C,D,E,F,G,H,I,J,K,L,M,N}');
  perform public.agent_allergen_line_checked('- Ayran – G', '{G}', '{}', false, '{A,B,C,D,E,F,G,H,I,J,K,L,M,N}');
  perform public.agent_allergen_line_checked('Menü A: A1, A2, G', '{A,G}', '{}', false, '{A,B,C,D,E,F,G,H,I,J,K,L,M,N}');
  foreach v in array array[
    $q$ select public.agent_allergen_line_checked('Köfte: A, C', '{A,C,G}', '{}', false, '{A,B,C,D,E,F,G,H,I,J,K,L,M,N}') $q$,
    $q$ select public.agent_allergen_line_checked('Köfte: A, C', '{A}', '{}', false, '{A,B,C,D,E,F,G,H,I,J,K,L,M,N}') $q$,
    $q$ select public.agent_allergen_line_checked('Köfte: A, (C möglich)', '{A,C}', '{}', false, '{A,B,C,D,E,F,G,H,I,J,K,L,M,N}') $q$,
    $q$ select public.agent_allergen_line_checked('Köfte: A, O', '{A,O}', '{}', false, '{A,B,C,D,E,F,G,H,I,J,K,L,M,N}') $q$,
    $q$ select public.agent_allergen_line_checked('Köfte A C', '{A,C}', '{}', false, '{A,B,C,D,E,F,G,H,I,J,K,L,M,N}') $q$,
    $q$ select public.agent_allergen_line_checked('Krautsalat: frisch', '{}', '{}', true, '{A,B,C,D,E,F,G,H,I,J,K,L,M,N}') $q$,
    $q$ select public.agent_allergen_line_checked('Pommes: keine', '{A}', '{}', true, '{A,B,C,D,E,F,G,H,I,J,K,L,M,N}') $q$,
    $q$ select public.agent_allergen_line_checked('Döner: A, R', '{A,R}', '{}', false, '{A,L}') $q$] loop
    begin
      execute v;
      raise exception 'accepted: %', v;
    exception when sqlstate '22023' then ok := ok || sqlerrm;
    end;
  end loop;
  perform public.agent_allergen_line_checked('Döner: A, R', '{A,R}', '{}', false, '{A,R}');
  assert cardinality(ok) = 8, 'every wrong line refused: '||ok::text;
  raise notice 'PASS UA-01 the line check: letters outside brackets exactly, bracketed ones uncertain, "keine", tables and tabs; invented, left-out, unknown letters and lines without separator refused; a letter only when the legend names it';
end $$;

-- Recording: every proposal checked again by the database, refusals named with their hint.
do $$
declare
  t uuid := 'a1e00000-0000-4000-8000-00000000000a';
  owner uuid := 'a1e00000-0000-4000-8001-000000000001';
  r jsonb; p jsonb;
begin
  r := ua.record(t, owner, jsonb_build_array(
    ua.prop('a1e00000-0000-4000-8003-000000000001', 'Köfte Classic: A, C, I, J + Soße nach Wahl', '{A,C,I,J}', '[]', '{"choice": "Soße nach Wahl"}'),
    ua.prop('a1e00000-0000-4000-8003-000000000007', 'Falafel Orient: A, K (G, falls mit Joghurt)', '{A,K}', '[{"letters": ["G"], "text": "(G, falls mit Joghurt)"}]'),
    ua.prop('a1e00000-0000-4000-8003-000000000029', 'Pommes: keine', '{}', '[]', '{"none": true}'),
    ua.prop('a1e00000-0000-4000-8003-000000000032', 'Knoblauchsoße: C, G, J', '{C,G,J}'),
    ua.prop('a1e00000-0000-4000-8003-000000000002', 'Köfte Röstzwiebel: A, C, I, J', '{A,C,G,I,J}'),
    ua.prop('a1e00000-0000-4000-8003-000000000003', 'Köfte Chili Cheese: A, C, G, I, J', '{A,C}'),
    ua.prop('a1e00000-0000-4000-8003-000000000004', 'Köfte Crunch: A, O', '{A,O}'),
    ua.prop('a1e00000-0000-4000-8003-000000000016', 'Chicken Classic: A, C, F (G möglich)', '{A,C,F}', '[{"letters": ["G"], "text": "(G, möglich)"}]'),
    ua.prop('a1e00000-0000-4000-8003-000000000101', 'Köfte Menü: A', '{A}'),
    ua.prop('a1e00000-0000-4000-8003-000000000102', 'Alte Pide: A', '{A}'),
    ua.prop('a1e00000-0000-4000-8003-000000000109', 'Fremdes Produkt: A', '{A}'),
    ua.prop('a1e00000-0000-4000-8003-000000000103', 'Ayran: G', '{G}'),
    ua.prop('a1e00000-0000-4000-8003-000000000001', 'Köfte Classic: A, C, I, J', '{A,C,I,J}'),
    ua.prop('a1e00000-0000-4000-8003-000000000031', 'Krautsalat: frisch', '{}', '[]', '{"none": true}'),
    ua.prop('a1e00000-0000-4000-8003-000000000005', 'Köfte Spezial A C', '{A,C}'),
    ua.prop('a1e00000-0000-4000-8003-000000000006', 'Falafel Classic: A, G, K', '{A,G,K}', '[]', '{"allergens": ["gluten"]}'),
    ua.prop('a1e00000-0000-4000-8003-000000000009', 'Falafel Crunch: A, K (K möglich)', '{A,K}', '[{"letters": ["K"], "text": "(K möglich)"}]'),
    ua.prop('a1e00000-0000-4000-8003-000000000008', 'Falafel im Brot | Falafel Chili | A | K', '{A,K}'),
    ua.prop('a1e00000-0000-4000-8003-000000000011', E'Spießbraten Classic\tA, I, J', '{A,I,J}'),
    ua.prop('a1e00000-0000-4000-8003-000000000103', 'Ayran: G, L', '{G,L}'),
    -- The person's own legend (the shop's letters): L is Sellerie there, R Weichtiere.
    ua.prop('a1e00000-0000-4000-8003-000000000013', 'Spießbraten BBQ: A, L, R', '{A,L,R}', '[]',
      '{"legend": {"A": "gluten", "L": "celery", "R": "molluscs"}, "legendSource": "Legende: A Gluten, L Sellerie, R Weichtiere"}'),
    -- Another meaning without the person's legend, a letter its legend does not name, a legend for other letters.
    ua.prop('a1e00000-0000-4000-8003-000000000014', 'Spießbraten Cheese: A, I', '{A,I}', '[]', '{"legend": {"A": "gluten", "I": "mustard"}}'),
    ua.prop('a1e00000-0000-4000-8003-000000000015', 'Spießbraten Spezial: A, K', '{A,K}', '[]',
      '{"legend": {"A": "gluten", "K": "sesame"}, "legendSource": "Legende: A Gluten"}'),
    ua.prop('a1e00000-0000-4000-8003-000000000017', 'Chicken Chili Cheese: A', '{A}', '[]', '{"legend": {"A": "gluten", "C": "eggs"}}')),
    array['classic', 'orient', 'pommes', 'knoblauch', 'chili', 'spiess', 'ayran', 'bbq']);
  assert jsonb_array_length(r->'proposals') = 8, 'eight kept: '||r::text;
  assert r->'dropped' = '[{"hint": "letters_not_in_line", "index": 5}, {"hint": "letters_not_in_line", "index": 6}, {"hint": "unknown_letter", "index": 7},
    {"hint": "letters_not_in_line", "index": 8}, {"hint": "menu_product", "index": 9}, {"hint": "product_archived", "index": 10},
    {"hint": "unknown_product", "index": 11}, {"hint": "no_change", "index": 12}, {"hint": "duplicate", "index": 13},
    {"hint": "letters_not_in_line", "index": 14}, {"hint": "invalid_allergen_line", "index": 15}, {"hint": "invalid_proposal", "index": 16},
    {"hint": "letters_not_in_line", "index": 17}, {"hint": "invalid_legend", "index": 22}, {"hint": "invalid_legend", "index": 23},
    {"hint": "invalid_legend", "index": 24}]'::jsonb, 'dropped with hints: '||(r->'dropped')::text;
  p := r->'proposals'->0;
  assert p->>'kind' = 'product.allergens' and p->>'targetId' = 'a1e00000-0000-4000-8003-000000000001'
    and p->'payload'->>'choice' = 'Soße nach Wahl' and p->'payload'->'letters' = '["A", "C", "I", "J"]'::jsonb
    and p->'payload'->'legend' = '{"A": "gluten", "C": "eggs", "I": "celery", "J": "mustard"}'::jsonb
    and p->'before' = '{"name": "Köfte Classic", "declaration": null}'::jsonb, 'before: no declaration yet: '||p::text;
  p := r->'proposals'->6;
  assert p->'before'->'declaration' = '{"allergens": ["milk"], "additives": ["1"]}'::jsonb, 'before: the declaration with its additives: '||p::text;
  assert ua.run('service_role', null, format($q$ select public.record_agent_proposals_v1(%L, %L, 'sortiment', %L)::text $q$, t,
    'a1e00000-0000-4000-8001-000000000003', jsonb_build_array(ua.prop('a1e00000-0000-4000-8003-000000000012', 'Spießbraten Röstzwiebel: A, I, J, L', '{A,I,J,L}'))))
    = 'ERR:42501:role_not_released', 'staff cannot ask for proposals';
  raise notice 'PASS UA-02 recorded: the legend owner''s A–N or the person''s own (every letter named in it), letters only as in the quoted line (invented, left out, unknown, bracket not in the line refused), no menu, no archived or foreign product, no change, one per product; the declaration as before';
end $$;

-- What the Worker reads: the declaration per product and the products the option groups offer; owners and admins only.
do $$
declare v text; r jsonb;
begin
  v := ua.member('a1e00000-0000-4000-8001-000000000001', $q$ select public.usta_allergen_read_v1('a1e00000-0000-4000-8000-00000000000a')::text $q$);
  r := (select e from jsonb_array_elements(v::jsonb->'products') e where e->>'id' = 'a1e00000-0000-4000-8003-000000000001');
  assert r->'declaration' = 'null'::jsonb and jsonb_array_length(r->'options') = 6, 'Köfte Classic offers the six sauces: '||r::text;
  assert not exists (select 1 from jsonb_array_elements(v::jsonb->'products') e where e->>'id' = 'a1e00000-0000-4000-8003-000000000102'), 'archived left out';
  assert ua.member('a1e00000-0000-4000-8001-000000000003', $q$ select public.usta_allergen_read_v1('a1e00000-0000-4000-8000-00000000000a')::text $q$)
    = 'ERR:42501:role_not_released', 'staff refused';
  assert ua.member('a1e00000-0000-4000-8001-000000000005', $q$ select public.usta_allergen_read_v1('a1e00000-0000-4000-8000-00000000000a')::text $q$)
    = 'ERR:42501:role_not_released', 'another restaurant refused';
  raise notice 'PASS UA-03 the read: declaration per product and the sauces of "Soße nach Wahl"; staff and other restaurants refused';
end $$;

-- Before the accept, Pommes cannot be ordered.
delete from public.tenant_opening_hours where tenant_id = 'a1e00000-0000-4000-8000-00000000000a';
insert into public.tenant_opening_hours(tenant_id, weekday, is_closed, opens_at, closes_at)
  select 'a1e00000-0000-4000-8000-00000000000a', d, false, time '00:00', time '23:59:59' from generate_series(1, 7) d;
-- Ordered with cash by a signed-in shop customer (no restaurant role): guests may not pay cash (202611091001).
insert into auth.users(id, email, created_at) values ('a1e00000-0000-4000-8001-000000000009', 'kunde@example.invalid', now());
create function ua.order(p_items jsonb) returns text language plpgsql as $$
declare v text; begin
  v := ua.run('authenticated', 'a1e00000-0000-4000-8001-000000000009', format($q$ select public.create_public_order_secure_v1('a1e00000-0000-4000-8000-00000000000a',
    '{"name":"Test Gast","email":"gast@example.invalid","phone":"0"}', 'pickup', 'cash', null, null, %L)->>'orderId' $q$, p_items));
  return v;
end $$;
do $$
begin
  assert ua.order('[{"product_id":"a1e00000-0000-4000-8003-000000000029"}]') = 'ERR:22023:allergen information missing: Pommes',
    'Pommes is not orderable before: '||ua.order('[{"product_id":"a1e00000-0000-4000-8003-000000000029"}]');
  raise notice 'PASS UA-04 without allergen information Pommes cannot be ordered';
end $$;

-- Accept: owners and admins of the restaurant only; as set_product_food_info_v1 with source ai, audited.
do $$
declare t uuid := 'a1e00000-0000-4000-8000-00000000000a'; owner uuid := 'a1e00000-0000-4000-8001-000000000001'; v text; a public.tenant_admin_audit_events;
begin
  assert ua.member('a1e00000-0000-4000-8001-000000000003', format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, ua.id('classic')))
    = 'ERR:42501:role_not_released', 'staff cannot accept';
  assert ua.member('a1e00000-0000-4000-8001-000000000005', format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, ua.id('classic')))
    = 'ERR:42501:role_not_released', 'another restaurant cannot accept';
  assert ua.member('a1e00000-0000-4000-8001-000000000005', format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$,
    'a1e00000-0000-4000-8000-00000000000b', ua.id('classic'))) like 'ERR:P0002:%', 'not found in another restaurant';
  assert ua.codes('a1e00000-0000-4000-8003-000000000001') is null, 'nothing declared by a refused accept';
  v := ua.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, ua.id('classic')));
  assert v::jsonb->>'status' = 'accepted' and (v::jsonb->>'changed')::boolean, 'accepted: '||v;
  assert ua.codes('a1e00000-0000-4000-8003-000000000001') = '{gluten,eggs,celery,mustard}', 'A, C, I, J: '||ua.codes('a1e00000-0000-4000-8003-000000000001')::text;
  -- By meaning: the list's I (Sellerie) is the shop's L, the list's J (Senf) the shop's M.
  assert (select string_agg(fa.label, ',' order by fa.sort_order) from public.food_allergens fa where fa.code = any(ua.codes('a1e00000-0000-4000-8003-000000000001')))
    = 'A,C,L,M', 'the shop shows A, C, L, M';
  select * into a from public.tenant_admin_audit_events where tenant_id = t and action = 'food_info.product_declared'
    and target = 'a1e00000-0000-4000-8003-000000000001';
  assert a.source = 'ai' and a.actor_user_id = owner and a.previous is null
    and a.next = '{"allergens": ["gluten", "eggs", "celery", "mustard"], "additives": []}'::jsonb, 'declared, source ai: '||row_to_json(a)::text;
  select * into a from public.tenant_admin_audit_events where tenant_id = t and action = 'agent_proposal.accepted'
    and target = 'a1e00000-0000-4000-8003-000000000001';
  assert a.source = 'ai' and a.actor_role = 'owner' and a.next->>'kind' = 'product.allergens'
    and a.next->>'sourceLine' = 'Köfte Classic: A, C, I, J + Soße nach Wahl' and a.next->>'proposalId' = ua.id('classic')::text, 'proposal audited: '||row_to_json(a)::text;
  v := ua.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, ua.id('classic')));
  assert v::jsonb->>'status' = 'accepted' and not (v::jsonb->>'changed')::boolean, 'a second accept changes nothing: '||v;
  -- The admin accepts "keine": an empty declaration.
  v := ua.member('a1e00000-0000-4000-8001-000000000002', format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, ua.id('pommes')));
  assert v::jsonb->>'status' = 'accepted' and ua.codes('a1e00000-0000-4000-8003-000000000029') = '{}', 'Pommes: keine: '||v;
  raise notice 'PASS UA-05 accept by owner or admin only (staff, other restaurant refused): set_product_food_info_v1 with source ai, the proposal audited with its line; "keine" is an empty declaration';
end $$;

do $$
begin
  assert ua.order('[{"product_id":"a1e00000-0000-4000-8003-000000000029"}]') !~ '^ERR', 'Pommes is orderable now: '||ua.order('[{"product_id":"a1e00000-0000-4000-8003-000000000029"}]');
  raise notice 'PASS UA-06 with the information from the list, Pommes can be ordered';
end $$;

-- Uncertain letters: nothing runs until the person decides; only bracketed letters can be added.
do $$
declare t uuid := 'a1e00000-0000-4000-8000-00000000000a'; admin uuid := 'a1e00000-0000-4000-8001-000000000002'; v text;
begin
  assert ua.member(admin, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, ua.id('orient'))) = 'ERR:22023:allergens_open', 'open without a decision';
  assert ua.member(admin, format($q$ select public.accept_agent_proposal_v1(%L, %L, p_allergen_choice => '{"include": ["H"]}')::text $q$, t, ua.id('orient')))
    = 'ERR:22023:invalid_allergen_choice', 'only bracketed letters';
  assert ua.member(admin, format($q$ select public.accept_agent_proposal_v1(%L, %L, p_allergen_choice => '{"include": "G"}')::text $q$, t, ua.id('orient')))
    = 'ERR:22023:invalid_allergen_choice', 'include is a list';
  assert ua.codes('a1e00000-0000-4000-8003-000000000007') is null, 'nothing declared yet';
  v := ua.member(admin, format($q$ select public.accept_agent_proposal_v1(%L, %L, p_allergen_choice => '{"include": ["G"]}')::text $q$, t, ua.id('orient')));
  assert v::jsonb->>'status' = 'accepted' and ua.codes('a1e00000-0000-4000-8003-000000000007') = '{gluten,milk,sesame}', 'with G: '||v;
  assert (select next->'includedUncertain' from public.tenant_admin_audit_events where tenant_id = t and action = 'agent_proposal.accepted'
    and target = 'a1e00000-0000-4000-8003-000000000007') = '["G"]'::jsonb, 'the decision is audited';
  raise notice 'PASS UA-07 uncertain letters: refused until decided (allergens_open), only bracketed letters, the decision audited';
end $$;

-- Stale: changed by hand meanwhile; the additives a product has stay; reject changes nothing.
do $$
declare t uuid := 'a1e00000-0000-4000-8000-00000000000a'; owner uuid := 'a1e00000-0000-4000-8001-000000000001'; v text;
begin
  v := ua.member(owner, $q$ select public.set_product_food_info_v1('a1e00000-0000-4000-8000-00000000000a', 'a1e00000-0000-4000-8003-000000000011',
    '{"allergens": ["gluten"], "additives": []}', 'admin_ui')::text $q$);
  v := ua.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, ua.id('spiess')));
  assert v::jsonb->>'status' = 'stale' and v::jsonb->'result'->>'reason' = 'changed_since' and ua.codes('a1e00000-0000-4000-8003-000000000011') = '{gluten}',
    'changed by hand: stale, nothing written: '||v;
  v := ua.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, ua.id('ayran')));
  assert v::jsonb->>'status' = 'accepted' and ua.codes('a1e00000-0000-4000-8003-000000000103') = '{milk,sulphites}'
    and (select a.code from public.food_declaration_additives x join public.food_declarations d on d.id = x.declaration_id
      join public.tenant_additives a on a.id = x.additive_id where d.product_id = 'a1e00000-0000-4000-8003-000000000103') = '1', 'additives kept: '||v;
  v := ua.member(owner, format($q$ select public.reject_agent_proposal_v1(%L, %L)::text $q$, t, ua.id('chili')));
  assert ua.codes('a1e00000-0000-4000-8003-000000000008') is null, 'rejected: nothing declared';
  -- Knoblauchsoße (no bracket) needs no decision.
  v := ua.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, ua.id('knoblauch')));
  assert ua.codes('a1e00000-0000-4000-8003-000000000032') = '{eggs,milk,mustard}', 'Knoblauchsoße: '||v;
  -- The person's own legend: L = Sellerie, R = Weichtiere.
  v := ua.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, ua.id('bbq')));
  assert ua.codes('a1e00000-0000-4000-8003-000000000013') = '{gluten,celery,molluscs}', 'read with the person''s legend: '||v;
  raise notice 'PASS UA-08 stale when changed by hand, the product''s additives stay, reject changes nothing; the person''s own legend is applied by meaning';
end $$;
