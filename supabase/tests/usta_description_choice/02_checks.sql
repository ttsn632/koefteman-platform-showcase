-- Usta im Sortiment: a description the person wrote that seems to carry allergen information keeps its full text; the
-- shortened alternative (allergenHint.short) is stored only as the full text with one contiguous part cut, and becomes
-- the description only with the person's choice (accept_agent_proposal_v1 p_short_description), in the same accept.
\set ON_ERROR_STOP on
set client_min_messages = notice;

do $$
begin
  perform public.set_kitchen_agent_v1('d1e00000-0000-4000-8000-00000000000a', true, '{kitchen}', 'Betreiber, Test');
  perform public.set_usta_sortiment_v1('d1e00000-0000-4000-8000-00000000000a', '{owner,admin}', 'Betreiber, Test');
  perform public.set_kitchen_agent_v1('d1e00000-0000-4000-8000-00000000000b', true, '{kitchen}', 'Betreiber, Test');
  perform public.set_usta_sortiment_v1('d1e00000-0000-4000-8000-00000000000b', '{owner}', 'Betreiber, Test');
end $$;

-- Recording: the full text stays; a clean cut is kept as short, anything else is dropped from the hint (never the proposal).
do $$
declare t uuid := 'd1e00000-0000-4000-8000-00000000000a'; owner uuid := 'd1e00000-0000-4000-8001-000000000001'; r jsonb;
begin
  r := ud.record(t, owner, jsonb_build_array(
    ud.create('Döner', 'Döner mit Soße. Enthält Sesam.', '{"short": "Döner mit Soße."}'),
    ud.create('Pide', 'Pide mit Käse. Enthält Sesam. Dazu Salat.', '{"short": "Pide mit Käse. Dazu Salat."}'),
    ud.create('Börek', 'Börek mit Spinat. Enthält Sesam.', '{"short": "Börek mit Käse."}'),
    ud.create('Simit', 'Simit, enthält Sesam.', '{"short": "Simit, enthält Sesam."}'),
    ud.create('Gözleme', 'Gözleme. Enthält Ei.', '{"short": "Gözleme. vegan"}'),
    ud.create('Kumpir', 'Enthält Senf', '{}'),
    jsonb_build_object('kind', 'product.update', 'payload', jsonb_build_object('productId', 'd1e00000-0000-4000-8003-000000000001',
      'changes', jsonb_build_object('description', 'Dünner Teig. Enthält Sesam.'), 'allergenHint', jsonb_build_object('short', 'Dünner Teig.')))));
  assert jsonb_array_length(r->'proposals') = 7 and jsonb_array_length(r->'dropped') = 0, 'every proposal stored: '||r::text;
  assert (select jsonb_agg(jsonb_build_array(p->'payload'->>'name', p->'payload'->>'description', p->'payload'->'allergenHint') order by o)
    from jsonb_array_elements(r->'proposals') with ordinality x(p, o) where p->>'kind' = 'product.create') = jsonb_build_array(
      jsonb_build_array('Döner', 'Döner mit Soße. Enthält Sesam.', jsonb_build_object('short', 'Döner mit Soße.')),
      jsonb_build_array('Pide', 'Pide mit Käse. Enthält Sesam. Dazu Salat.', jsonb_build_object('short', 'Pide mit Käse. Dazu Salat.')),
      jsonb_build_array('Börek', 'Börek mit Spinat. Enthält Sesam.', '{}'::jsonb),
      jsonb_build_array('Simit', 'Simit, enthält Sesam.', '{}'::jsonb),
      jsonb_build_array('Gözleme', 'Gözleme. Enthält Ei.', '{}'::jsonb),
      jsonb_build_array('Kumpir', 'Enthält Senf', '{}'::jsonb)), 'short only as a clean cut: '||r::text;
  assert (select p->'payload'->'allergenHint' from jsonb_array_elements(r->'proposals') p where p->>'kind' = 'product.update')
    = jsonb_build_object('short', 'Dünner Teig.'), 'a changed description carries it too';
  raise notice 'PASS UD-01 recording: the full description stays; short is kept only as the description with one contiguous part cut (no other change, no claim word, not the whole text), else the hint stays without it and the proposal is stored';
end $$;

-- Accept: as it is by default; with p_short_description the shortened text, in the same accept; only where short exists.
do $$
declare t uuid := 'd1e00000-0000-4000-8000-00000000000a'; owner uuid := 'd1e00000-0000-4000-8001-000000000001';
  staff uuid := 'd1e00000-0000-4000-8001-000000000003'; owner_b uuid := 'd1e00000-0000-4000-8001-000000000005';
  doner uuid; pide uuid; kumpir uuid; upd uuid; v text;
begin
  select id into doner from public.agent_proposals where tenant_id = t and payload->>'name' = 'Döner';
  select id into pide from public.agent_proposals where tenant_id = t and payload->>'name' = 'Pide';
  select id into kumpir from public.agent_proposals where tenant_id = t and payload->>'name' = 'Kumpir';
  select id into upd from public.agent_proposals where tenant_id = t and kind = 'product.update';
  v := ud.member(owner, format($q$ select public.agent_proposal_take_short_description(%L, %L)::text $q$, t, doner));
  assert v like 'ERR:42501:%', 'only inside accept_agent_proposal_v1: '||v;
  v := ud.member(staff, format($q$ select public.accept_agent_proposal_v1(%L, %L, p_short_description => true)::text $q$, t, doner));
  assert v like 'ERR:42501:%', 'staff is not released: '||v;
  v := ud.member(owner_b, format($q$ select public.accept_agent_proposal_v1(%L, %L, p_short_description => true)::text $q$, t, doner));
  assert v like 'ERR:42501:%', 'another restaurant: '||v;
  assert (select payload->>'description' from public.agent_proposals where id = doner) = 'Döner mit Soße. Enthält Sesam.', 'a refused accept changes nothing';
  v := ud.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L, p_short_description => true)::text $q$, t, kumpir));
  assert v = 'ERR:22023:invalid_description_choice', 'no shortened text, no choice: '||v;
  v := ud.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L, p_short_description => true)::text $q$, t, doner));
  assert v::jsonb->>'status' = 'accepted', v;
  v := ud.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L)::text $q$, t, pide));
  assert v::jsonb->>'status' = 'accepted', v;
  v := ud.member(owner, format($q$ select public.accept_agent_proposal_v1(%L, %L, null, null, null, true)::text $q$, t, upd));
  assert v::jsonb->>'status' = 'accepted', v;
  assert (select description from public.products where tenant_id = t and name = 'Döner') = 'Döner mit Soße.', 'shortened as chosen';
  assert (select description from public.products where tenant_id = t and name = 'Pide') = 'Pide mit Käse. Enthält Sesam. Dazu Salat.', 'as it is by default';
  assert (select description from public.products where id = 'd1e00000-0000-4000-8003-000000000001') = 'Dünner Teig.', 'a change shortened as chosen';
  raise notice 'PASS UD-02 accept: the full description by default, the shortened one only with p_short_description and only where it exists, in the same accept, owners/admins of the restaurant only';
end $$;

-- The description check: only "vegetarisch"/"vegan" is refused; everything else the person wrote is stored as written.
do $$
declare t uuid := 'd1e00000-0000-4000-8000-00000000000a'; owner uuid := 'd1e00000-0000-4000-8001-000000000001'; r jsonb;
begin
  r := ud.record(t, owner, jsonb_build_array(
    ud.create('Kebab', 'Kebab mit Soße. Enthält: Gluten, Laktose.', '{"short": "Kebab mit Soße."}'),
    ud.create('Hot Dog', 'Hot Dog ohne Senf', '{}'),
    ud.create('Kaffee', 'Kaffee ohne Milch', '{}'),
    ud.create('Thunfischsalat', 'Salat mit Thunfisch ohne Ei und Zwiebeln', '{}'),
    ud.create('Burger', 'Burger ohne Senf und Gurken', '{}'),
    ud.create('Teig', 'Teig ohne Gluten und Zucker', '{}'),
    ud.create('Salat', 'Salat, glutenfrei', '{}'),
    ud.create('Wrap', 'Wrap, vegan', '{}'),
    ud.create('Teller', 'Vegetarischer Teller', '{}')));
  assert (select jsonb_agg(p->'payload'->>'description') from jsonb_array_elements(r->'proposals') p) = jsonb_build_array(
      'Kebab mit Soße. Enthält: Gluten, Laktose.', 'Hot Dog ohne Senf', 'Kaffee ohne Milch', 'Salat mit Thunfisch ohne Ei und Zwiebeln',
      'Burger ohne Senf und Gurken', 'Teig ohne Gluten und Zucker', 'Salat, glutenfrei'), 'stored as written: '||r::text;
  assert r->'dropped' = '[{"hint": "invalid_description", "index": 8}, {"hint": "invalid_description", "index": 9}]'::jsonb,
    'vegan / vegetarisch refused: '||(r->'dropped')::text;
  raise notice 'PASS UD-03 the description check: the person''s text is stored as written (ohne Senf, ohne Milch, glutenfrei, allergen words); only vegetarisch/vegan is refused';
end $$;
