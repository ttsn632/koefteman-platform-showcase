-- Tracking consent fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant one: Meta on (browser events), TikTok and Google Ads on without browser events (not offered; Google Ads in the
-- banner: supabase/tests/google_ads).
-- Tenant two: no channel. Tenant three: suspended, Meta on.
insert into public.tenants(id,name,slug,is_active,currency) values
 ('cc000000-0000-4000-8000-000000000001','Consent Test One','consent-test-one',true,'EUR'),
 ('cc000000-0000-4000-8000-000000000002','Consent Test Two','consent-test-two',true,'EUR'),
 ('cc000000-0000-4000-8000-000000000003','Consent Test Suspended','consent-test-suspended',true,'EUR');
insert into auth.users(id,email,created_at) values
 ('cc000000-0000-4000-8001-000000000001','owner-one@example.invalid',now()),
 ('cc000000-0000-4000-8001-000000000003','owner-suspended@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('cc000000-0000-4000-8000-000000000001','cc000000-0000-4000-8001-000000000001','owner'),
 ('cc000000-0000-4000-8000-000000000003','cc000000-0000-4000-8001-000000000003','owner');

create schema tc;
grant usage on schema tc to anon, authenticated, service_role;
-- Runs p_sql as p_role (anon, authenticated with user p_user, or service_role) and rolls its effects back
-- unless p_keep; returns the value or ERR:<sqlstate>.
create function tc.run(p_role text, p_user uuid, p_sql text, p_keep boolean default false) returns text language plpgsql as $$
declare v text; begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
    execute format('set local role %I', p_role);
    begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate; end;
    reset role;
    if not p_keep then raise exception using errcode = 'TC000', message = coalesce(v, '<null>'); end if;
  exception when sqlstate 'TC000' then v := sqlerrm;
  end;
  reset role;
  return v;
end $$;
grant execute on function tc.run(text, uuid, text, boolean) to anon, authenticated, service_role;
-- The owner sets a channel up through the step-1 RPC (kept).
create function tc.channel(p_owner uuid, p_tenant uuid, p_args text) returns text language sql as $$
 select tc.run('authenticated', p_owner, format('select public.set_ad_channel_v1(%L%s,p_source=>''admin_ui'')::text', p_tenant, p_args), true) $$;
-- The ordering Worker's record call (service role) on tenant p_tenant; kept unless p_keep is false.
create function tc.record(p_tenant uuid, p_consent uuid, p_marketing text, p_version text default 'tc-2026-11-04',
  p_source text default 'shop_banner', p_ip text default '198.51.100.7', p_keep boolean default true) returns jsonb language sql as $$
 select tc.run('service_role', null, format('select public.record_tracking_consent_v1(%L,%L,%L::jsonb,%L,%L,%L)::text',
  p_tenant, p_consent, p_marketing, p_version, p_source, p_ip), p_keep)::jsonb $$;
create function tc.config(p_tenant uuid, p_role text default 'anon') returns jsonb language sql as $$
 select tc.run(p_role, null, format('select public.get_shop_tracking_config_v1(%L)::text', p_tenant))::jsonb $$;

select tc.channel('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001',',''meta'',p_pixel_id=>''123456789012345'',p_enabled=>true');
select tc.channel('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001',',''tiktok'',p_pixel_id=>''CABCDEF1234567890'',p_enabled=>true,p_browser=>false');
select tc.channel('cc000000-0000-4000-8001-000000000001','cc000000-0000-4000-8000-000000000001',',''google_ads'',p_pixel_id=>''AW-123456789'',p_conversion_label=>''AbCdEf12'',p_enabled=>true,p_browser=>false');
select tc.channel('cc000000-0000-4000-8001-000000000003','cc000000-0000-4000-8000-000000000003',',''meta'',p_pixel_id=>''987654321098765'',p_enabled=>true');
update public.tenants set is_active=false where id='cc000000-0000-4000-8000-000000000003';
