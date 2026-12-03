-- Zutaten SQL checks (202611052001, docs/ZUTATEN.md). Each block raises on failure and prints PASS on success. Users of
-- business one: owner, admin, staff, cashier, kitchen, driver; owner2 of business two; suspended of business three (zt.u).
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- I-01 table, RLS and grants: members only read (owners and admins, by policy), only the RPCs write; guests reach
-- nothing; the helpers are closed. No link to products or any other table but tenants and auth.users.
do $$ declare f text; begin
  assert (select relrowsecurity from pg_class where oid = 'public.ingredients'::regclass), 'RLS off';
  assert has_table_privilege('authenticated', 'public.ingredients', 'select'), 'members cannot read';
  assert not has_table_privilege('authenticated', 'public.ingredients', 'insert') and not has_table_privilege('authenticated', 'public.ingredients', 'update')
    and not has_table_privilege('authenticated', 'public.ingredients', 'delete') and not has_table_privilege('authenticated', 'public.ingredients', 'truncate'), 'members may write';
  assert not has_table_privilege('anon', 'public.ingredients', 'select') and not has_table_privilege('anon', 'public.ingredients', 'insert')
    and not has_table_privilege('anon', 'public.ingredients', 'update') and not has_table_privilege('anon', 'public.ingredients', 'delete'), 'guests reach the table';
  assert has_table_privilege('service_role', 'public.ingredients', 'select'), 'service role cannot read';
  assert not has_table_privilege('service_role', 'public.ingredients', 'insert') and not has_table_privilege('service_role', 'public.ingredients', 'update')
    and not has_table_privilege('service_role', 'public.ingredients', 'delete'), 'service role writes around the RPCs';
  foreach f in array array['public.save_ingredient_v1(uuid,uuid,jsonb,text)', 'public.delete_ingredient_v1(uuid,uuid,text)'] loop
    assert has_function_privilege('authenticated', f, 'execute'), f || ' closed to members';
    assert not has_function_privilege('anon', f, 'execute'), f || ' open to guests';
  end loop;
  foreach f in array array['public.ingredient_json(public.ingredients)', 'public.ingredient_audit_json(public.ingredients)',
      'public.ingredient_writer_role(uuid,text)'] loop
    assert not has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute'), f || ' open';
  end loop;
  assert (select array_agg(confrelid::regclass::text order by confrelid::regclass::text) from pg_constraint
          where conrelid = 'public.ingredients'::regclass and contype = 'f') = array['auth.users', 'auth.users', 'tenants'],
    'unexpected foreign keys';
  assert not exists (select 1 from pg_constraint where confrelid = 'public.ingredients'::regclass), 'another table references ingredients';
  raise notice 'PASS I-01 ingredients: RLS on, members read only, written only by save/delete_ingredient_v1, no link to products';
end $$;

-- I-02 the owner creates an ingredient: stored trimmed with single spaces, audited ingredient.created; the admin changes
-- the price (ingredient.updated with before and after); the same values again change nothing and are not audited.
do $$ declare r text; i public.ingredients; n int; begin
  r := zt.save(zt.u('owner'), zt.ing(jsonb_build_object('name', '  Tomaten   frisch ', 'supplier', ' Metro ')));
  assert r not like 'ERR%', r;
  i := zt.row('Tomaten frisch');
  assert i.name = 'Tomaten frisch' and i.purchase_unit = 'kg' and i.purchase_quantity = 5 and i.gross_price_cents = 1290 and i.supplier = 'Metro'
    and i.created_by = zt.u('owner') and i.updated_by = zt.u('owner'), row_to_json(i)::text;
  assert (r::jsonb ->> 'id')::uuid = i.id and r::jsonb ->> 'name' = 'Tomaten frisch' and (r::jsonb ->> 'purchaseQuantity')::numeric = 5
    and (r::jsonb ->> 'grossPriceCents')::int = 1290 and r::jsonb ->> 'purchaseUnit' = 'kg' and r::jsonb ->> 'supplier' = 'Metro', r;
  assert (select count(*) from public.tenant_admin_audit_events where action = 'ingredient.created' and target = i.id::text
    and actor_user_id = zt.u('owner') and actor_role = 'owner' and source = 'admin_ui' and previous is null
    and next = jsonb_build_object('name', 'Tomaten frisch', 'purchaseUnit', 'kg', 'purchaseQuantity', 5.000, 'grossPriceCents', 1290, 'supplier', 'Metro')) = 1, 'audit created';
  r := zt.save(zt.u('admin'), zt.ing(jsonb_build_object('name', 'Tomaten frisch', 'grossPriceCents', 1350, 'supplier', null)), i.id);
  assert r not like 'ERR%', r;
  assert (zt.row('Tomaten frisch')).gross_price_cents = 1350 and (zt.row('Tomaten frisch')).supplier is null
    and (zt.row('Tomaten frisch')).updated_by = zt.u('admin') and (zt.row('Tomaten frisch')).created_by = zt.u('owner'), 'update';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'ingredient.updated' and target = i.id::text and actor_role = 'admin'
    and previous ->> 'grossPriceCents' = '1290' and next ->> 'grossPriceCents' = '1350' and previous ->> 'supplier' = 'Metro' and next -> 'supplier' = 'null'::jsonb), 'audit updated';
  select count(*) into n from public.tenant_admin_audit_events where action like 'ingredient.%';
  r := zt.save(zt.u('owner'), zt.ing(jsonb_build_object('name', 'Tomaten frisch', 'grossPriceCents', 1350, 'supplier', null, 'purchaseQuantity', 5.000)), i.id);
  assert r not like 'ERR%' and (r::jsonb ->> 'updatedAt')::timestamptz = (zt.row('Tomaten frisch')).updated_at, 'same again: ' || r;
  assert (select count(*) from public.tenant_admin_audit_events where action like 'ingredient.%') = n, 'audited again';
  -- No price yet is allowed: the list is created first, the owner enters the prices.
  r := zt.save(zt.u('owner'), zt.ing(jsonb_build_object('name', 'Sumak', 'purchaseUnit', 'pack', 'purchaseQuantity', 1, 'grossPriceCents', null, 'supplier', null)));
  assert r not like 'ERR%' and (zt.row('Sumak')).gross_price_cents is null and (zt.row('Sumak')).purchase_unit = 'pack', r;
  raise notice 'PASS I-02 owners and admins create and change ingredients (audited); the same values again change nothing; a price may be missing';
end $$;

-- I-03 the values are checked: all five keys, a known unit, a quantity above 0 (at most 100000, three decimals), whole
-- cents from 0 to 100000 €, a name and supplier of at most 120 characters; a blank supplier is none.
do $$ declare bad jsonb; r text; begin
  foreach bad in array array[
      zt.ing() - 'supplier', zt.ing(jsonb_build_object('extra', 1)), zt.ing(jsonb_build_object('name', '   ')),
      zt.ing(jsonb_build_object('name', repeat('x', 121))), zt.ing(jsonb_build_object('name', 5)),
      zt.ing(jsonb_build_object('purchaseUnit', 'tonne')), zt.ing(jsonb_build_object('purchaseUnit', null)),
      zt.ing(jsonb_build_object('purchaseQuantity', 0)), zt.ing(jsonb_build_object('purchaseQuantity', -1)),
      zt.ing(jsonb_build_object('purchaseQuantity', 100000.5)), zt.ing(jsonb_build_object('purchaseQuantity', 1.2345)),
      zt.ing(jsonb_build_object('purchaseQuantity', '5')), zt.ing(jsonb_build_object('grossPriceCents', 12.5)),
      zt.ing(jsonb_build_object('grossPriceCents', -1)), zt.ing(jsonb_build_object('grossPriceCents', 10000001)),
      zt.ing(jsonb_build_object('grossPriceCents', '1290')), zt.ing(jsonb_build_object('supplier', repeat('y', 121))),
      zt.ing(jsonb_build_object('supplier', 3)), '[]'::jsonb] loop
    r := zt.save(zt.u('owner'), bad);
    assert r = 'ERR:22023:invalid_ingredient', bad::text || ': ' || r;
  end loop;
  assert zt.save(zt.u('owner'), 'null'::jsonb) = 'ERR:22023:invalid_ingredient', 'null ingredient';
  r := zt.save(zt.u('owner'), zt.ing(jsonb_build_object('name', 'Petersilie', 'purchaseUnit', 'piece', 'purchaseQuantity', 0.125, 'supplier', '   ', 'grossPriceCents', 0)));
  assert r not like 'ERR%' and (zt.row('Petersilie')).supplier is null and (zt.row('Petersilie')).purchase_quantity = 0.125
    and (zt.row('Petersilie')).gross_price_cents = 0, r;
  assert (select count(*) from public.ingredients where tenant_id = zt.t(1)) = 3, 'a refused ingredient was stored';
  raise notice 'PASS I-03 unit, quantity, gross price, name and supplier are checked (invalid_ingredient)';
end $$;

-- I-04 a name is unique per business ignoring case, on create and on rename (duplicate_name); an ingredient keeps its
-- own name in another case; another business may use the same name.
do $$ declare r text; id uuid := (zt.row('Sumak')).id; begin
  assert zt.save(zt.u('owner'), zt.ing(jsonb_build_object('name', 'tomaten FRISCH'))) = 'ERR:23505:duplicate_name', 'duplicate created';
  assert zt.save(zt.u('owner'), zt.ing(jsonb_build_object('name', 'Petersilie')), id) = 'ERR:23505:duplicate_name', 'renamed onto another';
  r := zt.save(zt.u('owner'), zt.ing(jsonb_build_object('name', 'SUMAK', 'purchaseUnit', 'pack', 'purchaseQuantity', 1, 'grossPriceCents', null, 'supplier', null)), id);
  assert r not like 'ERR%' and (zt.row('sumak')).name = 'SUMAK', 'own name in another case: ' || r;
  r := zt.save(zt.u('owner2'), zt.ing(jsonb_build_object('name', 'Tomaten frisch')), p_tenant => zt.t(2));
  assert r not like 'ERR%', 'another business: ' || r;
  raise notice 'PASS I-04 names are unique per business ignoring case (duplicate_name)';
end $$;

-- I-05 only owners and admins of the business read and write: staff, cashier, kitchen, driver, the owner of another
-- business, a guest and the owner of a suspended business are refused (and read no rows); the owner of business two
-- cannot reach an ingredient of business one through its own business either; direct writes on the table are refused.
do $$ declare r text; w text; id uuid := (zt.row('Petersilie')).id; snapshot text := (select string_agg(row_to_json(i)::text, ',' order by i.id) from public.ingredients i); begin
  assert zt.visible(zt.u('owner'), zt.t(1)) = 3 and zt.visible(zt.u('admin'), zt.t(1)) = 3, 'owners and admins read';
  assert zt.visible(zt.u('owner')) = 3, 'the owner reads another business''s rows';
  foreach w in array array['staff', 'cashier', 'kitchen', 'driver', 'owner2'] loop
    assert zt.visible(zt.u(w), zt.t(1)) = 0, w || ' reads';
    assert zt.save(zt.u(w), zt.ing(jsonb_build_object('name', 'Salz'))) = 'ERR:42501', w || ' creates';
    assert zt.save(zt.u(w), zt.ing(jsonb_build_object('name', 'Petersilie', 'grossPriceCents', 1)), id) = 'ERR:42501', w || ' changes';
    assert zt.del(zt.u(w), id) = 'ERR:42501', w || ' deletes';
  end loop;
  r := zt.call(null, 'select count(*) from public.ingredients');
  assert r like 'ERR:42501%', 'guest reads: ' || coalesce(r, '<null>');
  assert zt.save(null, zt.ing(jsonb_build_object('name', 'Salz'))) like 'ERR:42501%', 'guest creates';
  assert zt.del(null, id) like 'ERR:42501%', 'guest deletes';
  insert into public.ingredients(tenant_id, name, purchase_unit, purchase_quantity) values (zt.t(3), 'Mehl', 'kg', 25);
  assert zt.visible(zt.u('suspended'), zt.t(3)) = 1, 'fixture: the suspended owner still reads (RLS of the role)';
  assert zt.save(zt.u('suspended'), zt.ing(jsonb_build_object('name', 'Salz')), p_tenant => zt.t(3)) = 'ERR:42501', 'suspended creates';
  assert zt.del(zt.u('suspended'), (select i.id from public.ingredients i where tenant_id = zt.t(3)), p_tenant => zt.t(3)) = 'ERR:42501', 'suspended deletes';
  delete from public.ingredients where tenant_id = zt.t(3);
  assert zt.save(zt.u('owner2'), zt.ing(jsonb_build_object('name', 'Petersilie', 'grossPriceCents', 1)), id, p_tenant => zt.t(2)) = 'ERR:P0002:not_found', 'other business by id';
  assert zt.del(zt.u('owner2'), id, p_tenant => zt.t(2)) = 'ERR:P0002:not_found', 'other business deletes by id';
  assert zt.call(zt.u('owner'), format('insert into public.ingredients(tenant_id, name, purchase_unit, purchase_quantity) values (%L, %L, %L, 1) returning 1', zt.t(1), 'Salz', 'kg')) like 'ERR:42501%', 'direct insert';
  assert zt.call(zt.u('owner'), format('update public.ingredients set gross_price_cents = 1 where id = %L returning 1', id)) like 'ERR:42501%', 'direct update';
  assert zt.call(zt.u('owner'), format('delete from public.ingredients where id = %L returning 1', id)) like 'ERR:42501%', 'direct delete';
  assert (select string_agg(row_to_json(i)::text, ',' order by i.id) from public.ingredients i) = snapshot, 'a refused call changed the ingredients';
  raise notice 'PASS I-05 only owners and admins of an active business read and write; other roles, businesses and guests are refused';
end $$;

-- I-06 Usta (source ai) may not write, not even with the owner's session (ai_not_allowed); an unknown or missing
-- channel is refused.
do $$ declare id uuid := (zt.row('Petersilie')).id; n int := (select count(*) from public.ingredients); begin
  assert zt.save(zt.u('owner'), zt.ing(jsonb_build_object('name', 'Salz')), p_source => 'ai') = 'ERR:42501:ai_not_allowed', 'Usta creates';
  assert zt.save(zt.u('admin'), zt.ing(jsonb_build_object('name', 'Petersilie', 'grossPriceCents', 99)), id, p_source => 'ai') = 'ERR:42501:ai_not_allowed', 'Usta changes';
  assert zt.del(zt.u('owner'), id, p_source => 'ai') = 'ERR:42501:ai_not_allowed', 'Usta deletes';
  assert zt.save(zt.u('owner'), zt.ing(jsonb_build_object('name', 'Salz')), p_source => 'x') like 'ERR:22023%', 'unknown source';
  assert zt.save(zt.u('owner'), zt.ing(jsonb_build_object('name', 'Salz')), p_source => null) like 'ERR:22023%', 'no source';
  assert (select count(*) from public.ingredients) = n and (zt.row('Petersilie')).gross_price_cents = 0, 'a refused call changed something';
  assert zt.save(zt.u('owner'), zt.ing(jsonb_build_object('name', 'Salz')), p_source => 'api') not like 'ERR%', 'the API may write';
  raise notice 'PASS I-06 Usta may not create, change or delete ingredients (ai_not_allowed); unknown channels refused';
end $$;

-- I-07 deleting: the admin deletes an ingredient (audited ingredient.deleted with the values before); an unknown id is
-- not found.
do $$ declare r text; i public.ingredients := zt.row('Salz'); begin
  r := zt.del(zt.u('admin'), i.id);
  assert r::jsonb = jsonb_build_object('id', i.id, 'deleted', true), r;
  assert zt.row('Salz') is null or (zt.row('Salz')).id is null, 'still there';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'ingredient.deleted' and target = i.id::text and actor_role = 'admin'
    and previous ->> 'name' = 'Salz' and next is null), 'audit deleted';
  assert zt.del(zt.u('admin'), i.id) = 'ERR:P0002:not_found', 'deleted twice';
  assert zt.save(zt.u('admin'), zt.ing(jsonb_build_object('name', 'Salz')), i.id) = 'ERR:P0002:not_found', 'changed after delete';
  raise notice 'PASS I-07 owners and admins delete ingredients (audited); unknown ids are not found';
end $$;

-- I-08 tabs and newlines around or inside the name and supplier are trimmed and collapsed like spaces; a name of only
-- such whitespace is invalid_ingredient, a supplier of only such whitespace is none (never a raw check violation).
do $$ declare r text; ws text := chr(9) || chr(10) || chr(13) || ' '; begin
  r := zt.save(zt.u('owner'), zt.ing(jsonb_build_object('name', chr(10) || 'Zwiebeln' || chr(9) || chr(9) || 'rot' || chr(10),
    'supplier', chr(9) || 'Metro' || chr(10) || 'Köln' || chr(13) || chr(10))));
  assert r not like 'ERR%', r;
  assert (zt.row('Zwiebeln rot')).name = 'Zwiebeln rot' and (zt.row('Zwiebeln rot')).supplier = 'Metro Köln', r;
  r := zt.save(zt.u('owner'), zt.ing(jsonb_build_object('name', 'Knoblauch', 'supplier', ws)));
  assert r not like 'ERR%' and (zt.row('Knoblauch')).supplier is null, r;
  assert zt.save(zt.u('owner'), zt.ing(jsonb_build_object('name', ws))) = 'ERR:22023:invalid_ingredient', 'whitespace name';
  raise notice 'PASS I-08 tabs and newlines in name and supplier are trimmed and collapsed; only whitespace is invalid or none';
end $$;
