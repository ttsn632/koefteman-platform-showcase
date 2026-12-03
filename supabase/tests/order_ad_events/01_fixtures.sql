-- Server purchase events fixtures (Werbe-Tracking step 3). Synthetic data only; run in a disposable, networkless
-- database after all migrations.
-- Tenant A: open all week, Stripe connected, products Köfte 7.50 and Cola 2.50 (declared), Meta and TikTok on with
-- server events. Members: owner and staff of A. Tenant B: open, Meta on (for a consent ID of another restaurant).
\set ON_ERROR_STOP on
create schema oe;
grant usage on schema oe to anon, authenticated, service_role;
create function oe.t(text) returns uuid language sql immutable as $$ select ('ad000000-0000-4000-8000-00000000000' || $1)::uuid $$;
create function oe.p(text) returns uuid language sql immutable as $$ select ('ad000000-0000-4000-8001-0000000000' || $1)::uuid $$;
create function oe.u(text) returns uuid language sql immutable as $$ select ('ad000000-0000-4000-8005-0000000000' || $1)::uuid $$;
create function oe.k(text) returns uuid language sql immutable as $$ select ('ad000000-0000-4000-8009-0000000000' || $1)::uuid $$;

insert into public.tenants(id,name,slug,domain,is_active,currency) values
 (oe.t('a'),'Werbe A','werbe-a','bestellen.werbe-a.example',true,'EUR'),(oe.t('b'),'Werbe B','werbe-b',null,true,'EUR');
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select t,d,false,time '00:00',time '23:59:59' from generate_series(1,7) d, unnest(array[oe.t('a'),oe.t('b')]) t
on conflict (tenant_id,weekday) do update set is_closed=false,opens_at=excluded.opens_at,closes_at=excluded.closes_at;
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id,connected_at) values
 (oe.t('a'),'stripe','connected','acct_werbe_a',now());
insert into public.categories(id,tenant_id,name,slug,parent_id) values
 ('ad000000-0000-4000-8002-000000000001',oe.t('a'),'Hauptgerichte','hauptgerichte',null),
 ('ad000000-0000-4000-8002-000000000051',oe.t('b'),'Getränke B','getraenke-b',null);
insert into public.products(id,tenant_id,category_id,name,slug,price_cents,selling_price_gross_cents,tax_rate,is_available,is_sold_out,sort_order) values
 (oe.p('01'),oe.t('a'),'ad000000-0000-4000-8002-000000000001','Köfte','koefte',750,null,7,true,false,1),
 (oe.p('02'),oe.t('a'),'ad000000-0000-4000-8002-000000000001','Cola','cola',250,null,19,true,false,2),
 (oe.p('51'),oe.t('b'),'ad000000-0000-4000-8002-000000000051','B Cola','b-cola',250,null,19,true,false,1);
insert into public.food_declarations(tenant_id,product_id) select tenant_id,id from public.products where id::text like 'ad000000-%';
insert into auth.users(id,email,created_at) values
 (oe.u('91'),'owner-a@example.invalid',now()),(oe.u('92'),'staff-a@example.invalid',now()),(oe.u('94'),'owner-b@example.invalid',now()),
 (oe.u('95'),'kunde-a@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 (oe.t('a'),oe.u('91'),'owner'),(oe.t('a'),oe.u('92'),'staff'),(oe.t('b'),oe.u('94'),'owner');

-- oe.run(role, user, sql, keep): runs sql as that role (rolled back unless keep); the value or ERR:<sqlstate>.
create function oe.run(p_role text, p_user uuid, p_sql text, p_keep boolean default false) returns text language plpgsql as $$
declare v text; begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
    execute format('set local role %I', p_role);
    begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate; end;
    reset role;
    if not p_keep then raise exception using errcode = 'OE000', message = coalesce(v, '<null>'); end if;
  exception when sqlstate 'OE000' then v := sqlerrm;
  end;
  reset role;
  return v;
end $$;
grant execute on function oe.run(text, uuid, text, boolean) to anon, authenticated, service_role;
-- The owner sets a channel up through the step-1 RPC (kept).
create function oe.channel(p_tenant uuid, p_owner uuid, p_args text) returns text language sql as $$
 select oe.run('authenticated', p_owner, format('select public.set_ad_channel_v1(%L%s,p_source=>''admin_ui'')::text', p_tenant, p_args), true) $$;
-- A decision in the consent log (as the ordering Worker writes it), p_age before now.
create function oe.decide(p_consent uuid, p_marketing jsonb, p_version text default 'tc-2026-11-04', p_tenant uuid default oe.t('a'),
  p_age interval default interval '1 minute', p_action text default 'grant') returns void language sql as $$
 insert into public.tracking_consent_events(tenant_id,consent_id,action,marketing,text_version,source,created_at)
 values (p_tenant,p_consent,p_action,p_marketing,p_version,'shop_banner',now() - p_age) $$;
-- An order of the shop (pickup, 2 Köfte and 1 Cola) with p_context.consent = p_consent, under the request headers
-- p_headers (null: no API request), placed by the signed-in shop customer p_user (null: a guest; guests may not pay
-- cash since 202611091001). Returns the order ID.
create function oe.place(p_consent jsonb default null, p_method text default 'cash', p_headers jsonb default null, p_tenant uuid default oe.t('a'),
  p_user uuid default oe.u('95'))
returns uuid language plpgsql as $$
declare v jsonb; begin
  perform set_config('request.headers', coalesce(p_headers::text, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', case when p_user is null then '' else json_build_object('sub', p_user, 'role', 'authenticated')::text end, true);
  v := public.create_public_order_secure_v2(p_tenant, '{"name":"Werbe Kunde","email":" Gast@Example.invalid ","phone":"0151 5550000"}',
    'pickup', p_method::public.payment_method, null, null,
    case when p_tenant = oe.t('a') then jsonb_build_array(jsonb_build_object('product_id', oe.p('01'), 'quantity', 2, 'option_ids', '[]'::jsonb),
      jsonb_build_object('product_id', oe.p('02'), 'quantity', 1, 'option_ids', '[]'::jsonb))
    else jsonb_build_array(jsonb_build_object('product_id', oe.p('51'), 'quantity', 1, 'option_ids', '[]'::jsonb)) end,
    case when p_consent is null then '{}'::jsonb else jsonb_build_object('consent', p_consent) end);
  perform set_config('request.headers', '', true);
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  if not v ? 'orderId' then raise exception 'order refused: %', v; end if;
  return (v ->> 'orderId')::uuid;
end $$;
create function oe.consent(p_consent uuid, p_match jsonb default '{}', p_version text default 'tc-2026-11-04') returns jsonb language sql immutable as $$
 select jsonb_build_object('consentId', p_consent, 'textVersion', p_version, 'match', p_match) $$;
create function oe.events(p_order uuid) returns text language sql as $$
 select coalesce(string_agg(provider || ':' || status || coalesce(':' || error_code, ''), ',' order by provider), '') from public.order_ad_events where order_id = p_order $$;
create function oe.jobs(p_order uuid) returns text language sql as $$
 select coalesce(string_agg(provider || ':' || kind || ':' || status || ':' || retry_safe, ',' order by provider), '') from public.integration_jobs where subject_id = p_order $$;

select oe.channel(oe.t('a'),oe.u('91'),',''meta'',p_pixel_id=>''123456789012345'',p_enabled=>true');
select oe.channel(oe.t('a'),oe.u('91'),',''tiktok'',p_pixel_id=>''CABCDEF1234567890'',p_enabled=>true');
select oe.channel(oe.t('b'),oe.u('94'),',''meta'',p_pixel_id=>''987654321098765'',p_enabled=>true');
