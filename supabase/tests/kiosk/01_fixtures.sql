-- Kiosk fixtures (202611301802_kiosk.sql, docs/KIOSK.md). Synthetic data only; run in a disposable, networkless database.
-- Restaurant A (active, shop domain, HelloCash receipts in test mode, a kitchen network printer, SumUp connected) has one
-- account per role; B is another restaurant; S is suspended.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active,domain) values
 ('f4000000-0000-4000-8000-00000000000a','KI Restaurant A','ki-a',true,'ki-a.example'),
 ('f4000000-0000-4000-8000-00000000000b','KI Restaurant B','ki-b',true,'ki-b.example'),
 ('f4000000-0000-4000-8000-000000000005','KI Restaurant S','ki-s',true,null);
insert into auth.users(id,email,created_at) values
 ('f4000000-0000-4000-8000-000000000201','owner-a@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000202','admin-a@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000203','staff-a@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000204','kitchen-a@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000205','driver-a@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000206','cashier-a@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000211','owner-b@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000251','owner-s@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000299','nobody@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8000-000000000201','owner'),
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8000-000000000202','admin'),
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8000-000000000203','staff'),
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8000-000000000204','kitchen'),
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8000-000000000205','driver'),
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8000-000000000206','cashier'),
 ('f4000000-0000-4000-8000-00000000000b','f4000000-0000-4000-8000-000000000211','owner'),
 ('f4000000-0000-4000-8000-000000000005','f4000000-0000-4000-8000-000000000251','owner');

-- Catalogue of A: a food category and a drinks category (slug getraenke); Köfte (allergens declared), Ayran (a drink with
-- Pfand), Mystery (no allergen information), Bald (coming soon). B has its own product.
insert into public.categories(id,tenant_id,name,slug,is_active,sort_order) values
 ('f4000000-0000-4000-8002-000000000001','f4000000-0000-4000-8000-00000000000a','Köfte','koefte',true,1),
 ('f4000000-0000-4000-8002-000000000002','f4000000-0000-4000-8000-00000000000a','Getränke','getraenke',true,2),
 ('f4000000-0000-4000-8002-000000000011','f4000000-0000-4000-8000-00000000000b','Pizza','pizza',true,1);
insert into public.products(id,tenant_id,category_id,name,slug,price_cents,tax_rate,is_available,is_sold_out,sort_order) values
 ('f4000000-0000-4000-8003-000000000001','f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8002-000000000001','Köfte im Brot','koefte-im-brot',890,7,true,false,1),
 ('f4000000-0000-4000-8003-000000000002','f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8002-000000000002','Ayran','ayran',250,19,true,false,2),
 ('f4000000-0000-4000-8003-000000000003','f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8002-000000000001','Mystery','mystery',500,7,true,false,3),
 ('f4000000-0000-4000-8003-000000000004','f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8002-000000000001','Bald','bald',700,7,true,false,4),
 ('f4000000-0000-4000-8003-000000000011','f4000000-0000-4000-8000-00000000000b','f4000000-0000-4000-8002-000000000011','Pizza','pizza',990,7,true,false,1);
update public.products set deposit_cents = 25 where id = 'f4000000-0000-4000-8003-000000000002';
update public.products set coming_soon = true, available_from = null where id = 'f4000000-0000-4000-8003-000000000004';
insert into public.food_declarations(tenant_id,product_id) values
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8003-000000000001'),
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8003-000000000002'),
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8003-000000000004'),
 ('f4000000-0000-4000-8000-00000000000b','f4000000-0000-4000-8003-000000000011');

-- HelloCash receipts on (test mode) behind the platform gate 'test'; a kitchen network printer for the kitchen ticket.
insert into public.tenant_integrations(tenant_id,provider,status,configuration) values
 ('f4000000-0000-4000-8000-00000000000a','hellocash','connected','{"receipts_enabled":true,"test_mode":true}');
update public.platform_receipt_settings set gate = 'test';
insert into public.platform_receipt_settings(id,gate) select true,'test' where not exists (select 1 from public.platform_receipt_settings);
insert into public.tenant_printers(id,tenant_id,label,sdp_id) values
 ('f4000000-0000-4000-8004-000000000001','f4000000-0000-4000-8000-00000000000a','Küche','kp0000000000a1');
insert into public.tenant_printer_assignments(tenant_id,receipt_type,printer_id) values
 ('f4000000-0000-4000-8000-00000000000a','kitchen','f4000000-0000-4000-8004-000000000001');

-- SumUp of A connected (test values; the Vault holds them), the Theke's Solo paired.
select public.save_sumup_credentials_v1('f4000000-0000-4000-8000-000000000201','f4000000-0000-4000-8000-00000000000a','MK10KI2A',
  'sup_sk_test_secret_value_kiosk_1234','00000000-0000-4000-8000-00000000a0f1','de.koefteman.admin',true,'admin_ui');
select public.save_sumup_reader_v1('f4000000-0000-4000-8000-000000000201','f4000000-0000-4000-8000-00000000000a',
  'rdr_THEKE0000000000000000000001','Theke','solo',true,'admin_ui');

update public.tenants set is_active = false where id = 'f4000000-0000-4000-8000-000000000005';

-- ---------------------------------------------------------------------------------------------
-- Harness. ki.as(actor, sql) runs one statement as a signed-in user (PostgREST with that user's JWT), as anon or as the
-- service role, with the client address PostgREST passes on (request.headers cf-connecting-ip), and keeps its effects.
-- Result: the statement's single value, or ERR:<sqlstate>:<hint or message>.
-- ---------------------------------------------------------------------------------------------
create schema ki;
grant usage on schema ki to public;
create table ki.actors(name text primary key, user_id uuid not null);
insert into ki.actors values
 ('owner_a','f4000000-0000-4000-8000-000000000201'),('admin_a','f4000000-0000-4000-8000-000000000202'),
 ('staff_a','f4000000-0000-4000-8000-000000000203'),('kitchen_a','f4000000-0000-4000-8000-000000000204'),
 ('driver_a','f4000000-0000-4000-8000-000000000205'),('cashier_a','f4000000-0000-4000-8000-000000000206'),
 ('owner_b','f4000000-0000-4000-8000-000000000211'),('owner_s','f4000000-0000-4000-8000-000000000251'),
 ('nobody','f4000000-0000-4000-8000-000000000299');
grant select on ki.actors to public;
create table ki.client(ip text);
insert into ki.client values ('198.51.100.7');
grant select on ki.client to public;
create table ki.vals(name text primary key, value text);
grant select on ki.vals to public;

create function ki.run(p_role text, p_uid uuid, p_sql text) returns text language plpgsql as $$
declare v text; v_state text; v_hint text; v_msg text; begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
    perform set_config('request.headers', json_build_object('cf-connecting-ip', (select ip from ki.client))::text, true);
    execute format('set local role %I', p_role);
    execute p_sql into v;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint, v_msg = message_text;
    v := 'ERR:' || v_state || ':' || coalesce(nullif(v_hint, ''), v_msg);
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  perform set_config('request.headers', '', true);
  return v;
end $$;
create function ki.as(p_actor text, p_sql text) returns text language plpgsql as $$
begin
  if p_actor = 'anon' then return ki.run('anon', null, p_sql); end if;
  if p_actor = 'service_role' then return ki.run('service_role', null, p_sql); end if;
  if (select user_id from ki.actors where name = p_actor) is null then raise exception 'unknown actor %', p_actor; end if;
  return ki.run('authenticated', (select user_id from ki.actors where name = p_actor), p_sql);
end $$;
create function ki.uid(p_actor text) returns uuid language sql stable as $$ select user_id from ki.actors where name = p_actor $$;
create function ki.val(p_name text) returns text language sql stable as $$ select value from ki.vals where name = p_name $$;

create function ki.pair(p_actor text, p_tenant text, p_name text default 'Kiosk 1') returns text language sql as $$
  select ki.as(p_actor, format('select public.create_kiosk_pairing_v1(%L,%L)::text', p_tenant, p_name));
$$;
create function ki.claim(p_code text) returns jsonb language sql as $$
  select ki.as('anon', format('select public.claim_kiosk_v1(%L)::text', p_code))::jsonb;
$$;
-- A paired kiosk of A (a fresh network for the pairing attempt): its token.
create function ki.new_kiosk(p_name text default 'Kiosk 1', p_tenant text default 'f4000000-0000-4000-8000-00000000000a',
  p_actor text default 'owner_a') returns text language plpgsql as $$
declare c text; begin
  perform ki.new_client();
  c := ki.pair(p_actor, p_tenant, p_name)::jsonb ->> 'code';
  return ki.claim(c) ->> 'token';
end $$;
create function ki.kiosk_id(p_token text) returns uuid language sql stable as $$
  select id from public.kiosk_devices where token_hash = extensions.digest(p_token, 'sha256');
$$;
create function ki.read(p_token text) returns jsonb language sql as $$
  select ki.as('anon', format('select coalesce(public.get_kiosk_v1(%L)::text, ''null'')', p_token))::jsonb;
$$;
create function ki.items(p_koefte integer, p_ayran integer default 0) returns jsonb language sql immutable as $$
  select coalesce(jsonb_agg(x), '[]'::jsonb) from (
    select jsonb_build_object('product_id', 'f4000000-0000-4000-8003-000000000001', 'quantity', p_koefte, 'option_ids', '[]'::jsonb,
      'preparation_note', 'ohne Zwiebeln') x where p_koefte > 0
    union all
    select jsonb_build_object('product_id', 'f4000000-0000-4000-8003-000000000002', 'quantity', p_ayran, 'option_ids', '[]'::jsonb) where p_ayran > 0) l;
$$;
-- "An der Kasse bezahlen" from a kiosk (anon with its token).
create function ki.place(p_token text, p_items jsonb, p_expected integer) returns text language sql as $$
  select ki.as('anon', format('select public.place_kiosk_order_v1(%L,%L::jsonb,%s)::text', p_token, p_items, coalesce(p_expected::text, 'null')));
$$;
create function ki.order_of_number(p_number text) returns uuid language sql stable as $$
  select id from public.orders where tenant_id = 'f4000000-0000-4000-8000-00000000000a' and order_number = p_number::bigint;
$$;
create function ki.receipts(p_order uuid) returns text language sql stable as $$
  select coalesce(string_agg(kind || ':' || status, ',' order by kind desc), '') from public.order_receipts where order_id = p_order;
$$;
create function ki.jobs(p_order uuid) returns text language sql stable as $$
  select coalesce(string_agg(receipt_type || ':' || status, ',' order by receipt_type), '') from public.print_jobs where order_id = p_order;
$$;
-- A fresh client network for the next attempts (the limiter counts per network).
create function ki.new_client() returns void language sql as $$
  update ki.client set ip = '198.51.100.' || (1 + floor(random() * 250))::int;
$$;
-- A payment on the Theke's Solo that SumUp confirmed (the Worker's claim and status update), for the counter's "Karte".
create function ki.theke_paid(p_key text, p_amount integer) returns void language plpgsql as $$
begin
  perform ki.as('service_role', format($q$select public.sumup_claim_checkout_v1('f4000000-0000-4000-8000-00000000000a',%L,%L,%s,'EUR','rdr_THEKE0000000000000000000001')::text$q$,
    ki.uid('cashier_a'), p_key, p_amount));
  perform public.sumup_set_checkout_status_v1('f4000000-0000-4000-8000-00000000000a', p_key, 'successful', null);
end $$;
