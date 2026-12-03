-- Usta in Belege (Stufe 1) fixtures. Synthetic data only; disposable networkless DB. Ids: c5b00000-….
-- A: owner, admin, kitchen; Usta on (orders for the kitchen) and Belege switched on by the operator in the checks.
-- B: another restaurant with its own owner and a receipt of the same supplier (never counted for A).
-- Receipts of A (document date, supplier, kind, status, gross/VAT cents, category):
--  1 2026-11-05 Le Patron        invoice   approved 11900/1900 Lebensmittel
--  2 2026-11-20 Le Patron GmbH   invoice   review    5950/950  Lebensmittel
--  3 2026-11-10 Metro            receipt   sent      2140/140  Getränke
--  4 2026-10-15 Le Patron        invoice   approved 10000/1000 Lebensmittel
--  5 2026-11-07 Le Patron        invoice   rejected 99900/0     (never counted)
--  6 2026-11-08 Finanzamt        letter    review               (never counted)
--  7 2026-11-09 Arztpraxis       receipt   review    5000/0  sensitive (never counted)
--  8 2026-11-09 Fundament A      Z-Bericht from HelloCash 80000/9000 (income, never counted)
--  9 (no date, uploaded 2026-11-25) open kind, nothing read yet
-- 10 2026-11-12 100% Bio         receipt   review    1070/70   Lebensmittel
insert into public.tenants(id, name, slug, is_active) values
  ('c5b00000-0000-4000-8000-00000000000a', 'Belege A', 'belege-a', true),
  ('c5b00000-0000-4000-8000-00000000000b', 'Belege B', 'belege-b', true);
insert into auth.users(id, email, created_at) values
  ('c5b00000-0000-4000-8001-000000000001', 'owner-a@example.invalid', now()),
  ('c5b00000-0000-4000-8001-000000000002', 'admin-a@example.invalid', now()),
  ('c5b00000-0000-4000-8001-000000000003', 'kitchen-a@example.invalid', now()),
  ('c5b00000-0000-4000-8001-000000000011', 'owner-b@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('c5b00000-0000-4000-8000-00000000000a', 'c5b00000-0000-4000-8001-000000000001', 'owner'),
  ('c5b00000-0000-4000-8000-00000000000a', 'c5b00000-0000-4000-8001-000000000002', 'admin'),
  ('c5b00000-0000-4000-8000-00000000000a', 'c5b00000-0000-4000-8001-000000000003', 'kitchen'),
  ('c5b00000-0000-4000-8000-00000000000b', 'c5b00000-0000-4000-8001-000000000011', 'owner');

create schema ub;
create function ub.doc(n int) returns uuid language sql immutable as $$ select ('c5b00000-0000-4000-8003-' || lpad(n::text, 12, '0'))::uuid $$;
create function ub.tenant(t text default 'a') returns uuid language sql immutable as $$ select ('c5b00000-0000-4000-8000-00000000000' || t)::uuid $$;
create function ub.add(n int, t text, day date, created timestamptz, supplier text, kind text, status text, total bigint, vat bigint, category text,
  source text default 'upload', sensitive boolean default false) returns void language sql as $$
  insert into public.accounting_documents(id, tenant_id, source, status, file_path, file_name, mime_type, size_bytes, sha256, supplier_name, document_date,
    total_cents, vat_cents, category, document_type, sensitive, send_no, sent_no, created_at)
  values (ub.doc(n), ub.tenant(t), source, status, ub.tenant(t) || '/' || ub.doc(n) || '.pdf', 'beleg-' || n || '.pdf', 'application/pdf', 2048,
    lpad(to_hex(n), 64, '0'), supplier, day, total, vat, category, kind, sensitive,
    case when status = 'sent' then 1 else 0 end, case when status = 'sent' then 1 else 0 end, created) $$;
select ub.add(1, 'a', '2026-11-05', '2026-11-05 10:00+01', 'Le Patron', 'invoice', 'approved', 11900, 1900, 'Lebensmittel');
select ub.add(2, 'a', '2026-11-20', '2026-11-20 10:00+01', 'Le Patron GmbH', 'invoice', 'review', 5950, 950, 'Lebensmittel');
select ub.add(3, 'a', '2026-11-10', '2026-11-10 10:00+01', 'Metro', 'receipt', 'sent', 2140, 140, 'Getränke');
select ub.add(4, 'a', '2026-10-15', '2026-10-15 10:00+01', 'Le Patron', 'invoice', 'approved', 10000, 1000, 'Lebensmittel');
select ub.add(5, 'a', '2026-11-07', '2026-11-07 10:00+01', 'Le Patron', 'invoice', 'rejected', 99900, 0, 'Lebensmittel');
select ub.add(6, 'a', '2026-11-08', '2026-11-08 10:00+01', 'Finanzamt', 'letter', 'review', null, null, null);
select ub.add(7, 'a', '2026-11-09', '2026-11-09 10:00+01', 'Arztpraxis', 'receipt', 'review', 5000, 0, null, 'upload', true);
select ub.add(8, 'a', '2026-11-09', '2026-11-09 23:00+01', 'Belege A', 'receipt', 'approved', 80000, 9000, 'Tageseinnahmen', 'hellocash');
select ub.add(9, 'a', null, '2026-11-25 10:00+01', null, 'receipt_unspecified', 'review', null, null, null);
select ub.add(10, 'a', '2026-11-12', '2026-11-12 10:00+01', '100% Bio', 'receipt', 'review', 1070, 70, 'Lebensmittel');
select ub.add(11, 'b', '2026-11-05', '2026-11-05 10:00+01', 'Le Patron', 'invoice', 'approved', 77700, 7700, 'Lebensmittel');

-- Runs p_sql as an authenticated member p_user (or anon without one); an error comes back as 'ERR:<sqlstate>:<hint>'.
create function ub.run(p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; h text; s text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object('sub', p_user, 'role', case when p_user is null then 'anon' else 'authenticated' end))::text, true);
  if p_user is null then set local role anon; else set local role authenticated; end if;
  begin execute p_sql into v; exception when others then get stacked diagnostics h = pg_exception_hint, s = returned_sqlstate; v := 'ERR:' || s || ':' || coalesce(h, ''); end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
grant usage on schema ub to authenticated, anon;
grant execute on all functions in schema ub to authenticated, anon;
