-- DEV-014 legal texts SQL fixtures. Synthetic data only; run in a disposable, networkless database.
insert into public.tenants(id,name,slug) values
 ('d1400000-0000-4000-8000-000000000001','Legal Test One','legal-test-one'),
 ('d1400000-0000-4000-8000-000000000002','Legal Test Two','legal-test-two');
insert into auth.users(id,email) values
 ('d1400000-0000-4000-8000-0000000000a1','legal-owner@example.invalid'),
 ('d1400000-0000-4000-8000-0000000000a2','legal-staff@example.invalid'),
 ('d1400000-0000-4000-8000-0000000000a3','legal-kitchen@example.invalid'),
 ('d1400000-0000-4000-8000-0000000000b1','legal-other-admin@example.invalid');
insert into public.tenant_users(tenant_id,user_id,role) values
 ('d1400000-0000-4000-8000-000000000001','d1400000-0000-4000-8000-0000000000a1','owner'),
 ('d1400000-0000-4000-8000-000000000001','d1400000-0000-4000-8000-0000000000a2','staff'),
 ('d1400000-0000-4000-8000-000000000001','d1400000-0000-4000-8000-0000000000a3','kitchen'),
 ('d1400000-0000-4000-8000-000000000002','d1400000-0000-4000-8000-0000000000b1','admin');
-- Acts as a user the way PostgREST does: role authenticated plus the JWT subject.
create function public.dev014_test_as(p_user uuid) returns void language sql as $$
 select set_config('role','authenticated',false),set_config('request.jwt.claim.sub',p_user::text,false),
  set_config('request.jwt.claims',json_build_object('sub',p_user,'role','authenticated')::text,false) $$;
grant execute on function public.dev014_test_as(uuid) to authenticated;
-- Runs p_sql as the current role and asserts it fails with p_state.
create function public.dev014_test_fails(p_sql text, p_state text) returns void language plpgsql as $$
begin
 execute p_sql;
 raise exception 'expected % from: %', p_state, p_sql;
exception when others then
 if sqlstate<>p_state then raise exception 'expected % but got % (%) from: %', p_state, sqlstate, sqlerrm, p_sql; end if;
end $$;
grant execute on function public.dev014_test_fails(text,text) to anon, authenticated, service_role;
