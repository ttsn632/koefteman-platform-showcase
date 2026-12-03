-- TV-Speisekarte fixtures (202612021601_menu_board.sql, docs/TV_SPEISEKARTE.md). Synthetic data only; run in a
-- disposable, networkless database. Restaurant A (active, shop domain, an uploaded logo) has one account per role and an
-- order with a customer (which the TV must never see); B is another restaurant (logo by address); S is suspended.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active,domain) values
 ('f6000000-0000-4000-8000-00000000000a','MB Restaurant A','mb-a',true,'mb-a.example'),
 ('f6000000-0000-4000-8000-00000000000b','MB Restaurant B','mb-b',true,null),
 ('f6000000-0000-4000-8000-000000000005','MB Restaurant S','mb-s',true,'mb-s.example');
update public.tenants set logo_path = 'f6000000-0000-4000-8000-00000000000a/logo-1700000000.png' where id = 'f6000000-0000-4000-8000-00000000000a';
update public.tenants set logo_url = 'https://cdn.example/mb-b.png' where id = 'f6000000-0000-4000-8000-00000000000b';
insert into auth.users(id,email,created_at) values
 ('f6000000-0000-4000-8000-000000000201','owner-a@example.invalid',now()),
 ('f6000000-0000-4000-8000-000000000202','admin-a@example.invalid',now()),
 ('f6000000-0000-4000-8000-000000000203','staff-a@example.invalid',now()),
 ('f6000000-0000-4000-8000-000000000204','kitchen-a@example.invalid',now()),
 ('f6000000-0000-4000-8000-000000000205','driver-a@example.invalid',now()),
 ('f6000000-0000-4000-8000-000000000206','cashier-a@example.invalid',now()),
 ('f6000000-0000-4000-8000-000000000211','owner-b@example.invalid',now()),
 ('f6000000-0000-4000-8000-000000000251','owner-s@example.invalid',now()),
 ('f6000000-0000-4000-8000-000000000299','nobody@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('f6000000-0000-4000-8000-00000000000a','f6000000-0000-4000-8000-000000000201','owner'),
 ('f6000000-0000-4000-8000-00000000000a','f6000000-0000-4000-8000-000000000202','admin'),
 ('f6000000-0000-4000-8000-00000000000a','f6000000-0000-4000-8000-000000000203','staff'),
 ('f6000000-0000-4000-8000-00000000000a','f6000000-0000-4000-8000-000000000204','kitchen'),
 ('f6000000-0000-4000-8000-00000000000a','f6000000-0000-4000-8000-000000000205','driver'),
 ('f6000000-0000-4000-8000-00000000000a','f6000000-0000-4000-8000-000000000206','cashier'),
 ('f6000000-0000-4000-8000-00000000000b','f6000000-0000-4000-8000-000000000211','owner'),
 ('f6000000-0000-4000-8000-000000000005','f6000000-0000-4000-8000-000000000251','owner');

-- Catalogue of A: Köfte, Extras and Getränke (slug getraenke); a sold-out product. B has its own category.
insert into public.categories(id,tenant_id,name,slug,is_active,sort_order) values
 ('f6000000-0000-4000-8002-000000000001','f6000000-0000-4000-8000-00000000000a','Köfte','koefte',true,1),
 ('f6000000-0000-4000-8002-000000000002','f6000000-0000-4000-8000-00000000000a','Extras','extras',true,2),
 ('f6000000-0000-4000-8002-000000000003','f6000000-0000-4000-8000-00000000000a','Getränke','getraenke',true,3),
 ('f6000000-0000-4000-8002-000000000011','f6000000-0000-4000-8000-00000000000b','Pizza','pizza',true,1);
insert into public.products(id,tenant_id,category_id,name,slug,price_cents,tax_rate,is_available,is_sold_out,sort_order) values
 ('f6000000-0000-4000-8003-000000000001','f6000000-0000-4000-8000-00000000000a','f6000000-0000-4000-8002-000000000001','Köfte im Brot','koefte-im-brot',950,7,true,false,1),
 ('f6000000-0000-4000-8003-000000000002','f6000000-0000-4000-8000-00000000000a','f6000000-0000-4000-8002-000000000002','Knoblauchsoße','knoblauchsosse',50,7,true,false,2),
 ('f6000000-0000-4000-8003-000000000003','f6000000-0000-4000-8000-00000000000a','f6000000-0000-4000-8002-000000000003','Ayran','ayran',200,19,true,false,3),
 ('f6000000-0000-4000-8003-000000000004','f6000000-0000-4000-8000-00000000000a','f6000000-0000-4000-8002-000000000001','Ausverkauft','ausverkauft',700,7,true,true,4),
 ('f6000000-0000-4000-8003-000000000011','f6000000-0000-4000-8000-00000000000b','f6000000-0000-4000-8002-000000000011','Pizza','pizza',990,7,true,false,1);

-- A customer of A with an order: personal data the TV must never return.
insert into public.customers(id,tenant_id,name,email,phone)
 values ('f6000000-0000-4000-8005-000000000001','f6000000-0000-4000-8000-00000000000a','Erika Geheim','erika.geheim@example.invalid','+4915100000000');

update public.tenants set is_active = false where id = 'f6000000-0000-4000-8000-000000000005';

-- ---------------------------------------------------------------------------------------------
-- Harness (as supabase/tests/kiosk). mb.as(actor, sql) runs one statement as a signed-in user (PostgREST with that user's
-- JWT), as anon or as the service role, with the client address PostgREST passes on (request.headers cf-connecting-ip),
-- and keeps its effects. Result: the statement's single value, or ERR:<sqlstate>:<hint or message>.
-- ---------------------------------------------------------------------------------------------
create schema mb;
grant usage on schema mb to public;
create table mb.actors(name text primary key, user_id uuid not null);
insert into mb.actors values
 ('owner_a','f6000000-0000-4000-8000-000000000201'),('admin_a','f6000000-0000-4000-8000-000000000202'),
 ('staff_a','f6000000-0000-4000-8000-000000000203'),('kitchen_a','f6000000-0000-4000-8000-000000000204'),
 ('driver_a','f6000000-0000-4000-8000-000000000205'),('cashier_a','f6000000-0000-4000-8000-000000000206'),
 ('owner_b','f6000000-0000-4000-8000-000000000211'),('owner_s','f6000000-0000-4000-8000-000000000251'),
 ('nobody','f6000000-0000-4000-8000-000000000299');
grant select on mb.actors to public;
create table mb.client(ip text);
insert into mb.client values ('198.51.100.7');
grant select on mb.client to public;
create table mb.vals(name text primary key, value text);
grant select on mb.vals to public;

create function mb.run(p_role text, p_uid uuid, p_sql text) returns text language plpgsql as $$
declare v text; v_state text; v_hint text; v_msg text; begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
    perform set_config('request.headers', json_build_object('cf-connecting-ip', (select ip from mb.client))::text, true);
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
create function mb.as(p_actor text, p_sql text) returns text language plpgsql as $$
begin
  if p_actor = 'anon' then return mb.run('anon', null, p_sql); end if;
  if p_actor = 'service_role' then return mb.run('service_role', null, p_sql); end if;
  if (select user_id from mb.actors where name = p_actor) is null then raise exception 'unknown actor %', p_actor; end if;
  return mb.run('authenticated', (select user_id from mb.actors where name = p_actor), p_sql);
end $$;
create function mb.val(p_name text) returns text language sql stable as $$ select value from mb.vals where name = p_name $$;

create function mb.pair(p_actor text, p_tenant text, p_name text default 'TV Innenraum') returns text language sql as $$
  select mb.as(p_actor, format('select public.create_menu_board_pairing_v1(%L,%L)::text', p_tenant, p_name));
$$;
create function mb.claim(p_code text) returns jsonb language sql as $$
  select mb.as('anon', format('select public.claim_menu_board_v1(%L)::text', p_code))::jsonb;
$$;
-- A fresh client network for the next attempts (the limiter counts per network).
create function mb.new_client() returns void language sql as $$
  update mb.client set ip = '198.51.100.' || (1 + floor(random() * 250))::int;
$$;
-- A paired TV (a fresh network for the pairing attempt): its token.
create function mb.new_board(p_name text default 'TV Innenraum', p_tenant text default 'f6000000-0000-4000-8000-00000000000a',
  p_actor text default 'owner_a') returns text language plpgsql as $$
declare c text; begin
  perform mb.new_client();
  c := mb.pair(p_actor, p_tenant, p_name)::jsonb ->> 'code';
  return mb.claim(c) ->> 'token';
end $$;
create function mb.board_id(p_token text) returns uuid language sql stable as $$
  select id from public.menu_boards where token_hash = extensions.digest(p_token, 'sha256');
$$;
create function mb.read(p_token text) returns jsonb language sql as $$
  select mb.as('anon', format('select coalesce(public.get_menu_board_v1(%L)::text, ''null'')', p_token))::jsonb;
$$;
