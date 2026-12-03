-- Belege fixtures. Synthetic data only; run in a disposable, networkless database.
-- Tenant one: owner, admin and staff. Tenant two: its own owner. Tenant three: owner, suspended later in the checks.
insert into public.tenants(id,name,slug,is_active) values
 ('dd000000-0000-4000-8000-000000000001','Belege One','belege-one',true),
 ('dd000000-0000-4000-8000-000000000002','Belege Two','belege-two',true),
 ('dd000000-0000-4000-8000-000000000003','Belege Three','belege-three',true);
insert into auth.users(id,email,created_at) values
 ('dd000000-0000-4000-8001-000000000001','owner-one@example.invalid',now()),
 ('dd000000-0000-4000-8001-000000000002','admin-one@example.invalid',now()),
 ('dd000000-0000-4000-8001-000000000003','staff-one@example.invalid',now()),
 ('dd000000-0000-4000-8001-000000000004','owner-two@example.invalid',now()),
 ('dd000000-0000-4000-8001-000000000005','owner-three@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('dd000000-0000-4000-8000-000000000001','dd000000-0000-4000-8001-000000000001','owner'),
 ('dd000000-0000-4000-8000-000000000001','dd000000-0000-4000-8001-000000000002','admin'),
 ('dd000000-0000-4000-8000-000000000001','dd000000-0000-4000-8001-000000000003','staff'),
 ('dd000000-0000-4000-8000-000000000002','dd000000-0000-4000-8001-000000000004','owner'),
 ('dd000000-0000-4000-8000-000000000003','dd000000-0000-4000-8001-000000000005','owner');

create schema ad;
grant usage on schema ad to anon, authenticated, service_role;
-- Runs p_sql as p_role (anon, authenticated with user p_user, or service_role); keeps its effects. Returns the value,
-- or ERR:<sqlstate>:<hint> when it raised.
create function ad.run(p_role text, p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; v_state text; v_hint text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role)::text, true);
  execute format('set local role %I', p_role);
  begin
    execute p_sql into v;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate, v_hint = pg_exception_hint;
    v := 'ERR:' || v_state || ':' || coalesce(v_hint, '');
  end;
  reset role;
  return v;
end $$;
grant execute on function ad.run(text, uuid, text) to anon, authenticated, service_role;
create function ad.svc(p_sql text) returns text language sql as $$ select ad.run('service_role', null, p_sql) $$;
create function ad.member(p_user uuid, p_sql text) returns text language sql as $$ select ad.run('authenticated', p_user, p_sql) $$;

-- Ids: tenant n, user n, document n.
create function ad.t(n int) returns uuid language sql immutable as $$ select ('dd000000-0000-4000-8000-00000000000' || n)::uuid $$;
create function ad.u(n int) returns uuid language sql immutable as $$ select ('dd000000-0000-4000-8001-00000000000' || n)::uuid $$;
create function ad.d(n int) returns uuid language sql immutable as $$ select ('dd000000-0000-4000-8009-' || lpad(n::text, 12, '0'))::uuid $$;
create function ad.path(p_tenant int, p_doc int, p_ext text default 'pdf') returns text language sql immutable as $$
  select ad.t(p_tenant)::text || '/' || ad.d(p_doc)::text || '.' || p_ext $$;
create function ad.sha(n int) returns text language sql immutable as $$ select encode(sha256(convert_to('file ' || n, 'UTF8')), 'hex') $$;

-- What the Worker does on an upload: store the original (Storage object), then register it as p_actor.
create function ad.store(p_tenant int, p_doc int, p_mime text default 'application/pdf', p_ext text default 'pdf', p_size int default 2048) returns void
language sql as $$
  insert into storage.objects(bucket_id, name, metadata) values ('accounting-documents', ad.path(p_tenant, p_doc, p_ext),
    jsonb_build_object('mimetype', p_mime, 'size', p_size)) $$;
-- p_type: what the uploader chose (receipt_unspecified for a Beleg, letter for a Brief).
create function ad.upload(p_actor int, p_tenant int, p_doc int, p_sha int, p_mime text default 'application/pdf', p_ext text default 'pdf',
  p_extraction jsonb default null, p_type text default 'receipt_unspecified') returns text language plpgsql as $$
begin
  perform ad.store(p_tenant, p_doc, p_mime, p_ext);
  return ad.svc(format('select public.register_accounting_document_v1(%L,%L,%L,%L,%L,%L,2048,%L,%L,%L,false,true,%L)::text',
    ad.u(p_actor), ad.t(p_tenant), ad.d(p_doc), ad.path(p_tenant, p_doc, p_ext), 'Rechnung ' || p_doc || '.' || p_ext, p_mime, ad.sha(p_sha),
    p_extraction, 'admin_ui', p_type));
end $$;
create function ad.doc(n int) returns public.accounting_documents language sql as $$ select * from public.accounting_documents where id = ad.d(n) $$;
-- A member RPC call on tenant one by user p_actor.
create function ad.call(p_actor int, p_sql text) returns text language sql as $$ select ad.member(ad.u(p_actor), p_sql) $$;
create function ad.settings(p_actor int, p_tenant int, p_settings jsonb) returns text language sql as $$
  select ad.member(ad.u(p_actor), format('select public.set_accounting_document_settings_v1(%L,%L,%L)::text', ad.t(p_tenant), p_settings, 'admin_ui')) $$;
create function ad.hints(n int) returns text language sql as $$
  select coalesce(string_agg(h ->> 'code', ',' order by h ->> 'code'), '') from jsonb_array_elements(public.accounting_document_hints(ad.doc(n))) h $$;
create function ad.jobs(n int) returns text language sql as $$
  select coalesce(string_agg(provider || ':' || kind || ':' || status || ':' || coalesce(payload ->> 'sendNo', '-'), ',' order by created_at), '')
  from public.integration_jobs where subject_id = ad.d(n) and provider <> 'knowledge' $$;
-- The open knowledge event of document n (provider knowledge): its payload's indexable flag, or '' when there is none.
create function ad.knowledge(n int) returns text language sql as $$
  select coalesce(string_agg(payload ->> 'indexable', ',' order by created_at), '')
  from public.integration_jobs where subject_id = ad.d(n) and provider = 'knowledge' and status in ('pending','held') $$;
