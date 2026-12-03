-- D2 kitchen alert SQL fixtures. Synthetic data only; run in a disposable, networkless database.
insert into public.tenants(id,name,slug) values
 ('d2000000-0000-4000-8000-000000000001','D2 Test One','d2-test-one'),
 ('d2000000-0000-4000-8000-000000000002','D2 Test Two','d2-test-two');
insert into auth.users(id,email) values
 ('d2000000-0000-4000-8000-0000000000a1','d2-admin@example.invalid'),
 ('d2000000-0000-4000-8000-0000000000a2','d2-kitchen@example.invalid'),
 ('d2000000-0000-4000-8000-0000000000a3','d2-driver@example.invalid'),
 ('d2000000-0000-4000-8000-0000000000a4','d2-kitchen-two@example.invalid'),
 ('d2000000-0000-4000-8000-0000000000b1','d2-other-admin@example.invalid');
insert into public.tenant_users(tenant_id,user_id,role) values
 ('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000a1','admin'),
 ('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000a2','kitchen'),
 ('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000a3','driver'),
 ('d2000000-0000-4000-8000-000000000001','d2000000-0000-4000-8000-0000000000a4','kitchen'),
 ('d2000000-0000-4000-8000-000000000002','d2000000-0000-4000-8000-0000000000b1','admin');
-- Acts as a user the way PostgREST does: role authenticated plus the JWT subject.
create function public.d2_test_as(p_user uuid) returns void language sql as $$
 select set_config('role','authenticated',false),set_config('request.jwt.claim.sub',p_user::text,false),
  set_config('request.jwt.claims',json_build_object('sub',p_user,'role','authenticated')::text,false) $$;
grant execute on function public.d2_test_as(uuid) to authenticated;
-- Runs p_sql as the current role and asserts it fails with p_state.
create function public.d2_test_fails(p_sql text, p_state text) returns void language plpgsql as $$
begin
 execute p_sql;
 raise exception 'expected % from: %', p_state, p_sql;
exception when others then
 if sqlstate<>p_state then raise exception 'expected % but got % (%) from: %', p_state, sqlstate, sqlerrm, p_sql; end if;
end $$;
grant execute on function public.d2_test_fails(text,text) to anon, authenticated;
