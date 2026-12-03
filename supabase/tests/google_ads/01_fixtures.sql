-- Google Ads conversion and consent mode fixtures (Werbe-Tracking step 4). Synthetic data only; run in a disposable,
-- networkless database after all migrations.
-- Tenant A: open all week, product Köfte 7.50 (declared), Meta on with server events, Google Ads on with browser events.
-- Members: owner and staff of A. Tenant B: open, Google Ads with conversion ID but switched off.
\set ON_ERROR_STOP on
create schema ga;
grant usage on schema ga to anon, authenticated, service_role;
create function ga.t(text) returns uuid language sql immutable as $$ select ('ae000000-0000-4000-8000-00000000000' || $1)::uuid $$;
create function ga.u(text) returns uuid language sql immutable as $$ select ('ae000000-0000-4000-8005-0000000000' || $1)::uuid $$;
create function ga.k(text) returns uuid language sql immutable as $$ select ('ae000000-0000-4000-8009-0000000000' || $1)::uuid $$;

insert into public.tenants(id,name,slug,is_active,currency) values
 (ga.t('a'),'Google A','google-a',true,'EUR'),(ga.t('b'),'Google B','google-b',true,'EUR');
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select ga.t('a'),d,false,time '00:00',time '23:59:59' from generate_series(1,7) d
on conflict (tenant_id,weekday) do update set is_closed=false,opens_at=excluded.opens_at,closes_at=excluded.closes_at;
insert into public.categories(id,tenant_id,name,slug,parent_id) values
 ('ae000000-0000-4000-8002-000000000001',ga.t('a'),'Hauptgerichte','hauptgerichte',null);
insert into public.products(id,tenant_id,category_id,name,slug,price_cents,selling_price_gross_cents,tax_rate,is_available,is_sold_out,sort_order) values
 ('ae000000-0000-4000-8001-000000000001',ga.t('a'),'ae000000-0000-4000-8002-000000000001','Köfte','koefte',750,null,7,true,false,1);
insert into public.food_declarations(tenant_id,product_id) select tenant_id,id from public.products where id::text like 'ae000000-%';
insert into auth.users(id,email,created_at) values
 (ga.u('91'),'owner-ga@example.invalid',now()),(ga.u('92'),'staff-ga@example.invalid',now()),(ga.u('94'),'owner-gb@example.invalid',now()),
 (ga.u('95'),'kunde-ga@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 (ga.t('a'),ga.u('91'),'owner'),(ga.t('a'),ga.u('92'),'staff'),(ga.t('b'),ga.u('94'),'owner');

-- ga.run(role, user, sql, keep): runs sql as that role (rolled back unless keep); the value or ERR:<sqlstate>.
create function ga.run(p_role text, p_user uuid, p_sql text, p_keep boolean default false) returns text language plpgsql as $$
declare v text; begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
    execute format('set local role %I', p_role);
    begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate; end;
    reset role;
    if not p_keep then raise exception using errcode = 'GA000', message = coalesce(v, '<null>'); end if;
  exception when sqlstate 'GA000' then v := sqlerrm;
  end;
  reset role;
  return v;
end $$;
grant execute on function ga.run(text, uuid, text, boolean) to anon, authenticated, service_role;
-- The owner sets a channel up through the step-1 RPC (kept).
create function ga.channel(p_tenant uuid, p_owner uuid, p_args text) returns text language sql as $$
 select ga.run('authenticated', p_owner, format('select public.set_ad_channel_v1(%L%s,p_source=>''admin_ui'')::text', p_tenant, p_args), true) $$;
create function ga.config(p_tenant uuid, p_role text default 'anon') returns jsonb language sql as $$
 select ga.run(p_role, null, format('select public.get_shop_tracking_config_v1(%L)::text', p_tenant))::jsonb $$;
-- The ordering Worker's record call (service role), kept.
create function ga.record(p_consent uuid, p_marketing text, p_version text default 'tc-2026-11-04', p_tenant uuid default ga.t('a')) returns jsonb language sql as $$
 select ga.run('service_role', null, format('select public.record_tracking_consent_v1(%L,%L,%L::jsonb,%L,''shop_banner'',''198.51.100.40'')::text',
  p_tenant, p_consent, p_marketing, p_version), true)::jsonb $$;
-- A cash order of the shop (signed-in customer ga.u('95'), pickup, 1 Köfte) with p_context.consent for p_consent; guests
-- may not pay cash (202611091001). Returns the order ID.
create function ga.place(p_consent uuid) returns uuid language plpgsql as $$
declare v jsonb; begin
  perform set_config('request.jwt.claim.sub', ga.u('95')::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', ga.u('95'), 'role', 'authenticated')::text, true);
  v := public.create_public_order_secure_v2(ga.t('a'), '{"name":"Google Kunde","email":"kunde@example.invalid","phone":"0151 5550000"}',
    'pickup', 'cash'::public.payment_method, null, null,
    jsonb_build_array(jsonb_build_object('product_id', 'ae000000-0000-4000-8001-000000000001', 'quantity', 1, 'option_ids', '[]'::jsonb)),
    jsonb_build_object('consent', jsonb_build_object('consentId', p_consent, 'textVersion', 'tc-2026-11-04', 'match', '{}'::jsonb)));
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  if not v ? 'orderId' then raise exception 'order refused: %', v; end if;
  return (v ->> 'orderId')::uuid;
end $$;

select ga.channel(ga.t('a'),ga.u('91'),',''meta'',p_pixel_id=>''123456789012345'',p_enabled=>true');
select ga.channel(ga.t('a'),ga.u('91'),',''google_ads'',p_pixel_id=>''AW-123456789'',p_conversion_label=>''AbC-dEf_12'',p_enabled=>true');
select ga.channel(ga.t('b'),ga.u('94'),',''google_ads'',p_pixel_id=>''AW-987654321'',p_conversion_label=>''XyZ12345''');
