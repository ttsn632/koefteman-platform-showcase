-- SumUp Cloud API fixtures. Synthetic data only; run in a disposable, networkless database.
insert into public.tenants(id,name,slug) values
 ('e8000000-0000-4000-8000-000000000001','SumUp Test One','sumup-test-one'),
 ('e8000000-0000-4000-8000-000000000002','SumUp Test Two','sumup-test-two');
insert into auth.users(id,email,created_at) values
 ('e8000000-0000-4000-8001-000000000001','owner-one@example.invalid',now()),
 ('e8000000-0000-4000-8001-000000000002','admin-one@example.invalid',now()),
 ('e8000000-0000-4000-8001-000000000003','staff-one@example.invalid',now()),
 ('e8000000-0000-4000-8001-000000000004','owner-two@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('e8000000-0000-4000-8000-000000000001','e8000000-0000-4000-8001-000000000001','owner'),
 ('e8000000-0000-4000-8000-000000000001','e8000000-0000-4000-8001-000000000002','admin'),
 ('e8000000-0000-4000-8000-000000000001','e8000000-0000-4000-8001-000000000003','staff'),
 ('e8000000-0000-4000-8000-000000000002','e8000000-0000-4000-8001-000000000004','owner');

create schema su;
grant usage on schema su to anon, authenticated, service_role;
create function su.run(p_role text, p_user uuid, p_sql text, p_keep boolean default false) returns text language plpgsql as $$
declare v text; begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
    execute format('set local role %I', p_role);
    begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate; end;
    reset role;
    if not p_keep then raise exception using errcode = 'SU000', message = coalesce(v, '<null>'); end if;
  exception when sqlstate 'SU000' then v := sqlerrm;
  end;
  reset role;
  return v;
end $$;
grant execute on function su.run(text, uuid, text, boolean) to anon, authenticated, service_role;
create function su.save(p_actor uuid, p_tenant uuid, p_keep boolean default true, p_source text default 'admin_ui') returns text language sql as $$
 select su.run('service_role', null, format('select public.save_sumup_credentials_v1(%L,%L,%L,%L,%L,%L,%L,%L)::text',
  p_actor, p_tenant, 'MTEST00A', 'sup_sk_test_secret_value_abcdef12', '00000000-0000-4000-8000-00000000a0f1',
  'de.koefteman.admin', null, p_source), p_keep) $$;
