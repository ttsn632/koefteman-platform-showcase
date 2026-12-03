-- Tenant icon fixtures. Synthetic data only; run in a disposable database without internet access.
-- One restaurant with every role, a second restaurant (its admin must not reach the first one's icon) and a
-- suspended restaurant (read-only).
insert into public.tenants(id,name,slug,is_active) values
 ('7e200000-0000-4000-8000-000000000001','Icon Test One','icon-test-one',true),
 ('7e200000-0000-4000-8000-000000000002','Icon Test Two','icon-test-two',true),
 ('7e200000-0000-4000-8000-000000000003','Icon Test Suspended','icon-test-suspended',false);
insert into auth.users(id,email) values
 ('7e200000-0000-4000-8000-0000000000a1','icon-owner@example.invalid'),
 ('7e200000-0000-4000-8000-0000000000a2','icon-admin@example.invalid'),
 ('7e200000-0000-4000-8000-0000000000a3','icon-staff@example.invalid'),
 ('7e200000-0000-4000-8000-0000000000a4','icon-kitchen@example.invalid'),
 ('7e200000-0000-4000-8000-0000000000a5','icon-driver@example.invalid'),
 ('7e200000-0000-4000-8000-0000000000b1','icon-other-admin@example.invalid'),
 ('7e200000-0000-4000-8000-0000000000c1','icon-suspended-owner@example.invalid');
insert into public.tenant_users(tenant_id,user_id,role) values
 ('7e200000-0000-4000-8000-000000000001','7e200000-0000-4000-8000-0000000000a1','owner'),
 ('7e200000-0000-4000-8000-000000000001','7e200000-0000-4000-8000-0000000000a2','admin'),
 ('7e200000-0000-4000-8000-000000000001','7e200000-0000-4000-8000-0000000000a3','staff'),
 ('7e200000-0000-4000-8000-000000000001','7e200000-0000-4000-8000-0000000000a4','kitchen'),
 ('7e200000-0000-4000-8000-000000000001','7e200000-0000-4000-8000-0000000000a5','driver'),
 ('7e200000-0000-4000-8000-000000000002','7e200000-0000-4000-8000-0000000000b1','admin'),
 ('7e200000-0000-4000-8000-000000000003','7e200000-0000-4000-8000-0000000000c1','owner');
-- Acts as a user the way PostgREST and the Storage API do: role authenticated plus the JWT subject.
create function public.icon_test_as(p_user uuid) returns void language sql as $$
 select set_config('role','authenticated',false),set_config('request.jwt.claim.sub',p_user::text,false),
  set_config('request.jwt.claims',json_build_object('sub',p_user,'role','authenticated')::text,false) $$;
grant execute on function public.icon_test_as(uuid) to authenticated;
-- Runs p_sql as the current role and asserts it fails with p_state.
create function public.icon_test_fails(p_sql text, p_state text) returns void language plpgsql as $$
begin
 execute p_sql;
 raise exception 'expected % from: %', p_state, p_sql;
exception when others then
 if sqlstate<>p_state then raise exception 'expected % but got % (%) from: %', p_state, sqlstate, sqlerrm, p_sql; end if;
end $$;
grant execute on function public.icon_test_fails(text,text) to anon, authenticated, service_role;
