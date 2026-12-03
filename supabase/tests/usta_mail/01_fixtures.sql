-- Usta E-Mails fixtures. Synthetic data only (example.invalid / *.example); run in a disposable, networkless database.
-- Restaurant A (active, Usta and its area E-Mails on) has one account per role; B is another restaurant (Usta on, the
-- area off); C has Usta on and the area on but no sender set up.
-- Ids: tenants f4000000-…-00000000000{a,b,c}, users …-0000000002xx, Belege …-0000000005xx.
\set ON_ERROR_STOP on
insert into public.tenants(id,name,slug,is_active) values
 ('f4000000-0000-4000-8000-00000000000a','UM Restaurant A','um-a',true),
 ('f4000000-0000-4000-8000-00000000000b','UM Restaurant B','um-b',true),
 ('f4000000-0000-4000-8000-00000000000c','UM Restaurant C','um-c',true);
insert into auth.users(id,email,created_at) values
 ('f4000000-0000-4000-8000-000000000201','owner-a@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000202','admin-a@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000203','staff-a@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000204','kitchen-a@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000206','cashier-a@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000211','owner-b@example.invalid',now()),
 ('f4000000-0000-4000-8000-000000000221','owner-c@example.invalid',now());
insert into public.tenant_users(tenant_id,user_id,role) values
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8000-000000000201','owner'),
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8000-000000000202','admin'),
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8000-000000000203','staff'),
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8000-000000000204','kitchen'),
 ('f4000000-0000-4000-8000-00000000000a','f4000000-0000-4000-8000-000000000206','cashier'),
 ('f4000000-0000-4000-8000-00000000000b','f4000000-0000-4000-8000-000000000211','owner'),
 ('f4000000-0000-4000-8000-00000000000c','f4000000-0000-4000-8000-000000000221','owner');

-- Belege: A has a 2 MB and a 9 MB PDF, B one PDF.
insert into public.accounting_documents(id,tenant_id,source,status,file_path,file_name,mime_type,size_bytes,sha256) values
 ('f4000000-0000-4000-8000-000000000501','f4000000-0000-4000-8000-00000000000a','upload','review','f4000000-0000-4000-8000-00000000000a/f4000000-0000-4000-8000-000000000501.pdf','Angebot Catering.pdf','application/pdf',2097152,repeat('a',64)),
 ('f4000000-0000-4000-8000-000000000502','f4000000-0000-4000-8000-00000000000a','upload','review','f4000000-0000-4000-8000-00000000000a/f4000000-0000-4000-8000-000000000502.pdf','Speisekarte groß.pdf','application/pdf',9437184,repeat('b',64)),
 ('f4000000-0000-4000-8000-000000000511','f4000000-0000-4000-8000-00000000000b','upload','review','f4000000-0000-4000-8000-00000000000b/f4000000-0000-4000-8000-000000000511.pdf','Fremd.pdf','application/pdf',1000,repeat('c',64));

-- ---------------------------------------------------------------------------------------------
-- Harness. um.as(actor, sql) runs one statement as a signed-in user (PostgREST with that user's JWT), as anon or as the
-- service role and keeps its effects. Result: the statement's single value, or ERR:<sqlstate>[:<hint>].
-- ---------------------------------------------------------------------------------------------
create schema um;
grant usage on schema um to public;
create table um.actors(name text primary key, user_id uuid not null);
insert into um.actors values
 ('owner_a','f4000000-0000-4000-8000-000000000201'),('admin_a','f4000000-0000-4000-8000-000000000202'),
 ('staff_a','f4000000-0000-4000-8000-000000000203'),('kitchen_a','f4000000-0000-4000-8000-000000000204'),
 ('cashier_a','f4000000-0000-4000-8000-000000000206'),('owner_b','f4000000-0000-4000-8000-000000000211'),
 ('owner_c','f4000000-0000-4000-8000-000000000221');
grant select on um.actors to public;
create function um.uid(p_actor text) returns uuid language sql stable as $$ select user_id from um.actors where name = p_actor $$;
create function um.run(p_role text, p_uid uuid, p_sql text) returns text language plpgsql as $$
declare v text; v_hint text; begin
  begin
    perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
    perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
    execute format('set local role %I', p_role);
    execute p_sql into v;
  exception when others then
    get stacked diagnostics v_hint = pg_exception_hint;
    v := 'ERR:' || sqlstate || case when v_hint ~ '^[a-z_]+$' then ':' || v_hint else '' end;
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
create function um.as(p_actor text, p_sql text) returns text language plpgsql as $$
begin
  if p_actor = 'anon' then return um.run('anon', null, p_sql); end if;
  if p_actor = 'service_role' then return um.run('service_role', null, p_sql); end if;
  if um.uid(p_actor) is null then raise exception 'unknown actor %', p_actor; end if;
  return um.run('authenticated', um.uid(p_actor), p_sql);
end $$;
-- A received mail as the Worker hands it to record_usta_mail_v1.
create function um.mail(p_id text, p_extra jsonb default '{}') returns jsonb language sql immutable as $$
  select jsonb_build_object('messageId', '<' || p_id || '@lieferant.example>', 'to', 'info@um-a.example', 'from', 'bestellung@lieferant.example',
    'fromName', 'Lieferant Fiktiv', 'subject', 'Lieferung Freitag', 'date', '2026-12-02T08:00:00Z', 'references', '<alt@lieferant.example>',
    'category', 'supplier', 'analysis', 'model', 'summary', 'Fragt nach dem Liefertag.', 'text', 'Wann dürfen wir liefern?', 'silent', false) || p_extra $$;
