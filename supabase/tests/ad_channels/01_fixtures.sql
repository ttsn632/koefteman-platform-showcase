-- Ad channel fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant one: owner, admin, staff and kitchen. Tenant two: its own owner. Tenant three: suspended, with an owner.
insert into public.tenants(id,name,slug,is_active) values
 ('ad000000-0000-4000-8000-000000000001','Ads Test One','ads-test-one',true),
 ('ad000000-0000-4000-8000-000000000002','Ads Test Two','ads-test-two',true),
 ('ad000000-0000-4000-8000-000000000003','Ads Test Suspended','ads-test-suspended',false);
insert into auth.users(id,email,created_at) values
 ('ad000000-0000-4000-8001-000000000001','owner-one@example.invalid',now()),
 ('ad000000-0000-4000-8001-000000000002','admin-one@example.invalid',now()),
 ('ad000000-0000-4000-8001-000000000003','staff-one@example.invalid',now()),
 ('ad000000-0000-4000-8001-000000000004','kitchen-one@example.invalid',now()),
 ('ad000000-0000-4000-8001-000000000005','owner-two@example.invalid',now()),
 ('ad000000-0000-4000-8001-000000000006','owner-suspended@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('ad000000-0000-4000-8000-000000000001','ad000000-0000-4000-8001-000000000001','owner'),
 ('ad000000-0000-4000-8000-000000000001','ad000000-0000-4000-8001-000000000002','admin'),
 ('ad000000-0000-4000-8000-000000000001','ad000000-0000-4000-8001-000000000003','staff'),
 ('ad000000-0000-4000-8000-000000000001','ad000000-0000-4000-8001-000000000004','kitchen'),
 ('ad000000-0000-4000-8000-000000000002','ad000000-0000-4000-8001-000000000005','owner'),
 ('ad000000-0000-4000-8000-000000000003','ad000000-0000-4000-8001-000000000006','owner');

create schema ad;
grant usage on schema ad to anon, authenticated, service_role;
-- Runs p_sql as p_role (anon, authenticated with user p_user, or service_role) and rolls its effects back
-- unless p_keep; returns the value or ERR:<sqlstate>.
create function ad.run(p_role text, p_user uuid, p_sql text, p_keep boolean default false) returns text language plpgsql as $$
declare v text; begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
    execute format('set local role %I', p_role);
    begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate; end;
    reset role;
    if not p_keep then raise exception using errcode = 'AD000', message = coalesce(v, '<null>'); end if;
  exception when sqlstate 'AD000' then v := sqlerrm;
  end;
  reset role;
  return v;
end $$;
grant execute on function ad.run(text, uuid, text, boolean) to anon, authenticated, service_role;
-- A member call (admin UI, API or AI) of user p_user; p_args is the argument list after p_tenant_id.
create function ad.member(p_user uuid, p_function text, p_args text, p_keep boolean default true) returns text language sql as $$
 select ad.run('authenticated', p_user, format('select public.%s(''ad000000-0000-4000-8000-000000000001''%s)::text', p_function, p_args), p_keep) $$;
-- The admin Worker's token save (service role) for p_actor on tenant one.
create function ad.save_token(p_actor uuid, p_provider text, p_token text, p_source text default 'admin_ui', p_keep boolean default true) returns text language sql as $$
 select ad.run('service_role', null, format('select public.save_ad_channel_token_v1(%L,''ad000000-0000-4000-8000-000000000001'',%L,%L,true,%L)::text',
  p_actor, p_provider, p_token, p_source), p_keep) $$;
