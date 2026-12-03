-- Usta in Belege, Stufe 2 (Briefe und Dokumente) fixtures. Synthetic data only (example.invalid / *.example); run in a
-- disposable, networkless database. Ids: tenants c5c00000-…-00000000000{a,b}, users …-8001-…, documents …-8003-….
-- A: owner, admin, kitchen; Usta on, the area Belege on. B: another restaurant (its owner; Belege off).
-- Documents of A (kind, status, extraction):
--  1 receipt_unspecified review, read as a letter by the receipt AI, no fields yet
--  2 invoice             review   (a Beleg for the bookkeeping: never a letter)
--  3 letter              review   sensitive
--  4 document            approved (filed already: supplier, date, category set)
--  5 receipt_unspecified rejected
--  6 receipt_unspecified review, read as a document
-- 11 of B: receipt_unspecified review
\set ON_ERROR_STOP on
insert into public.tenants(id, name, slug, is_active) values
  ('c5c00000-0000-4000-8000-00000000000a', 'Briefe A', 'briefe-a', true),
  ('c5c00000-0000-4000-8000-00000000000b', 'Briefe B', 'briefe-b', true);
insert into auth.users(id, email, created_at) values
  ('c5c00000-0000-4000-8001-000000000001', 'owner-a@example.invalid', now()),
  ('c5c00000-0000-4000-8001-000000000002', 'admin-a@example.invalid', now()),
  ('c5c00000-0000-4000-8001-000000000003', 'kitchen-a@example.invalid', now()),
  ('c5c00000-0000-4000-8001-000000000011', 'owner-b@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('c5c00000-0000-4000-8000-00000000000a', 'c5c00000-0000-4000-8001-000000000001', 'owner'),
  ('c5c00000-0000-4000-8000-00000000000a', 'c5c00000-0000-4000-8001-000000000002', 'admin'),
  ('c5c00000-0000-4000-8000-00000000000a', 'c5c00000-0000-4000-8001-000000000003', 'kitchen'),
  ('c5c00000-0000-4000-8000-00000000000b', 'c5c00000-0000-4000-8001-000000000011', 'owner');

create schema ul;
create function ul.doc(n int) returns uuid language sql immutable as $$ select ('c5c00000-0000-4000-8003-' || lpad(n::text, 12, '0'))::uuid $$;
create function ul.tenant(t text default 'a') returns uuid language sql immutable as $$ select ('c5c00000-0000-4000-8000-00000000000' || t)::uuid $$;
create function ul.add(n int, t text, kind text, status text, read_as text, sensitive boolean default false, supplier text default null,
  day date default null, category text default null) returns void language sql as $$
  insert into public.accounting_documents(id, tenant_id, source, status, file_path, file_name, mime_type, size_bytes, sha256, supplier_name, document_date,
    category, document_type, sensitive, extraction, extraction_status)
  values (ul.doc(n), ul.tenant(t), 'upload', status, ul.tenant(t) || '/' || ul.doc(n) || '.pdf', 'brief-' || n || '.pdf', 'application/pdf', 2048,
    lpad(to_hex(n), 64, '0'), supplier, day, category, kind, sensitive,
    case when read_as is null then null else jsonb_build_object('documentType', read_as) end, case when read_as is null then 'none' else 'done' end) $$;
select ul.add(1, 'a', 'receipt_unspecified', 'review', 'letter');
select ul.add(2, 'a', 'invoice', 'review', 'invoice');
select ul.add(3, 'a', 'letter', 'review', 'letter', true);
select ul.add(4, 'a', 'document', 'approved', 'document', false, 'Versicherung Fiktiv AG', '2026-10-01', 'Versicherung');
select ul.add(5, 'a', 'receipt_unspecified', 'rejected', 'letter');
select ul.add(6, 'a', 'receipt_unspecified', 'review', 'document');
select ul.add(11, 'b', 'receipt_unspecified', 'review', 'letter');

-- Runs p_sql as an authenticated member p_user, as anon (null) or as the service role ('service'); an error comes back
-- as 'ERR:<sqlstate>:<hint>'.
create function ul.run(p_user uuid, p_sql text, p_role text default null) returns text language plpgsql as $$
declare v text; h text; s text; r text := coalesce(p_role, case when p_user is null then 'anon' else 'authenticated' end); begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object('sub', p_user, 'role', r))::text, true);
  execute format('set local role %I', r);
  begin execute p_sql into v; exception when others then get stacked diagnostics h = pg_exception_hint, s = returned_sqlstate; v := 'ERR:' || s || ':' || coalesce(h, ''); end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
create function ul.owner() returns uuid language sql immutable as $$ select 'c5c00000-0000-4000-8001-000000000001'::uuid $$;
create function ul.admin() returns uuid language sql immutable as $$ select 'c5c00000-0000-4000-8001-000000000002'::uuid $$;
create function ul.kitchen() returns uuid language sql immutable as $$ select 'c5c00000-0000-4000-8001-000000000003'::uuid $$;
create function ul.other() returns uuid language sql immutable as $$ select 'c5c00000-0000-4000-8001-000000000011'::uuid $$;
-- record_usta_letter_v1 as p_user for document n of A.
create function ul.record(p_user uuid, n int, p_letter jsonb, t text default 'a') returns text language sql as $$
  select ul.run(p_user, format($q$ select public.record_usta_letter_v1(%L, %L, %L::jsonb, 'ai')::text $q$, ul.tenant(t), ul.doc(n), p_letter)) $$;
create function ul.set(p_user uuid, n int, p_fields jsonb) returns text language sql as $$
  select ul.run(p_user, format($q$ select public.set_usta_letter_v1(%L, %L, %L::jsonb, 'ai')::text $q$, ul.tenant('a'), ul.doc(n), p_fields)) $$;
grant usage on schema ul to authenticated, anon, service_role;
grant execute on all functions in schema ul to authenticated, anon, service_role;

-- Usta on for A (the kitchen in the orders), the area Belege on; B has Usta on, Belege off.
select public.set_kitchen_agent_v1(t, true, '{kitchen}', 'Betreiber, Test') from unnest(array[ul.tenant('a'), ul.tenant('b')]) t;
select public.set_usta_area_v1(ul.tenant('a'), 'documents', true, null, 'Betreiber, Test');
