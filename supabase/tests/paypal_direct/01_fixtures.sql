-- PayPal direct-mode fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant one: owner, admin and staff. Tenant two: its own owner. Nobody has PayPal yet.
insert into public.tenants(id,name,slug) values
 ('d8000000-0000-4000-8000-000000000001','Direct Test One','direct-test-one'),
 ('d8000000-0000-4000-8000-000000000002','Direct Test Two','direct-test-two');
insert into auth.users(id,email,created_at) values
 ('d8000000-0000-4000-8001-000000000001','owner-one@example.invalid',now()),
 ('d8000000-0000-4000-8001-000000000002','admin-one@example.invalid',now()),
 ('d8000000-0000-4000-8001-000000000003','staff-one@example.invalid',now()),
 ('d8000000-0000-4000-8001-000000000004','owner-two@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('d8000000-0000-4000-8000-000000000001','d8000000-0000-4000-8001-000000000001','owner'),
 ('d8000000-0000-4000-8000-000000000001','d8000000-0000-4000-8001-000000000002','admin'),
 ('d8000000-0000-4000-8000-000000000001','d8000000-0000-4000-8001-000000000003','staff'),
 ('d8000000-0000-4000-8000-000000000002','d8000000-0000-4000-8001-000000000004','owner');

create schema pd;
grant usage on schema pd to anon, authenticated, service_role;
-- Runs p_sql as p_role (anon, authenticated with user p_user, or service_role) and rolls its effects back
-- unless p_keep; returns the value or ERR:<sqlstate>.
create function pd.run(p_role text, p_user uuid, p_sql text, p_keep boolean default false) returns text language plpgsql as $$
declare v text; begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
    execute format('set local role %I', p_role);
    begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate; end;
    reset role;
    if not p_keep then raise exception using errcode = 'PD000', message = coalesce(v, '<null>'); end if;
  exception when sqlstate 'PD000' then v := sqlerrm;
  end;
  reset role;
  return v;
end $$;
grant execute on function pd.run(text, uuid, text, boolean) to anon, authenticated, service_role;
-- The admin Worker's save call (service role) for p_actor on p_tenant.
create function pd.save(p_actor uuid, p_tenant uuid, p_client text, p_secret text, p_keep boolean default true, p_source text default 'admin_ui') returns text language sql as $$
 select pd.run('service_role', null, format('select public.save_paypal_direct_credentials_v1(%L,%L,%L,%L,%L,%L,%L)::text',
  p_actor, p_tenant, p_client, p_secret, 'WH00000000000000TESTFAKE', 'live', p_source), p_keep) $$;
