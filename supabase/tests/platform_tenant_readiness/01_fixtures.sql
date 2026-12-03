-- Platform tenant readiness fixtures. Synthetic data only; run in a disposable, networkless database.
-- R is ready (owner, logo, icon, domain, legal texts, opening hours, Stripe, HelloCash, verified sender, Usta and the kitchen agent
-- on for the test); N is brand new with no settings rows at all and an open owner invitation; E has an expired owner invitation,
-- every day closed, legal provider 'none', SumUp as its only payment, a HelloCash error and a pending sender domain.
-- Users: super (platform admin, member of no business), owner_r (owner of R), plain (no membership, no platform admin).
-- Ids: tenants f6000000-…-00000000000{a,b,e}, users …-0000000006xx.
\set ON_ERROR_STOP on
insert into auth.users(id,email,created_at) values
 ('f6000000-0000-4000-8000-000000000601','super@example.invalid',now()),
 ('f6000000-0000-4000-8000-000000000611','owner-r@example.invalid',now()),
 ('f6000000-0000-4000-8000-000000000621','plain@example.invalid',now());
insert into public.tenants(id,name,slug,domain,is_active,logo_path,logo_url,icon_path) values
 ('f6000000-0000-4000-8000-00000000000a','RD Ready','rd-ready','bestellen.rd-ready.example',true,
   'f6000000-0000-4000-8000-00000000000a/f6000000-0000-4000-8000-0000000000f1.png',null,
   'f6000000-0000-4000-8000-00000000000a/f6000000-0000-4000-8000-0000000000f2'),
 ('f6000000-0000-4000-8000-00000000000b','RD New','rd-new',null,true,null,null,null),
 ('f6000000-0000-4000-8000-00000000000e','RD Expired','rd-expired',null,false,null,'https://example.invalid/logo.png',null);
insert into public.platform_admins(user_id, note) values ('f6000000-0000-4000-8000-000000000601','Test');
insert into public.tenant_users(tenant_id,user_id,role) values
 ('f6000000-0000-4000-8000-00000000000a','f6000000-0000-4000-8000-000000000611','owner');

-- R: everything connected (with secrets-shaped columns filled, which the checklist must never return).
insert into public.tenant_legal_settings(tenant_id,provider,itrk_token_hint) values ('f6000000-0000-4000-8000-00000000000a','manual','abcd');
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select 'f6000000-0000-4000-8000-00000000000a', d, d > 5, case when d <= 5 then time '11:00' end, case when d <= 5 then time '22:00' end
from generate_series(1,7) d;
insert into public.tenant_integrations(tenant_id,provider,status,external_account_id,last_error) values
 ('f6000000-0000-4000-8000-00000000000a','stripe','connected','acct_SECRET_ACCOUNT_R',null),
 ('f6000000-0000-4000-8000-00000000000a','paypal','not_connected',null,null),
 ('f6000000-0000-4000-8000-00000000000a','hellocash','connected','HC_SECRET_ACCOUNT_R',null);
insert into public.tenant_email_settings(tenant_id,primary_email,email_domain,domain_status,provider_domain_id,verified_at) values
 ('f6000000-0000-4000-8000-00000000000a','info@rd-ready.example','rd-ready.example','verified','PROVIDER_SECRET_DOMAIN_R',now());
update public.tenant_agents set enabled = true where tenant_id = 'f6000000-0000-4000-8000-00000000000a';
update public.tenant_agent_workers set enabled = true where tenant_id = 'f6000000-0000-4000-8000-00000000000a' and area in ('it','marketing');
update public.tenant_superagent_grants set granted = true where tenant_id = 'f6000000-0000-4000-8000-00000000000a' and area = 'operations';
insert into public.tenant_kitchen_agent_settings(tenant_id,enabled,updated_by) values ('f6000000-0000-4000-8000-00000000000a',true,'rd-test');

-- N: only the owner invitation (open for 7 days).
insert into public.tenant_invitations(tenant_id,email,role,token_hash,invited_by,expires_at) values
 ('f6000000-0000-4000-8000-00000000000b','owner-n@example.invalid','owner',extensions.digest('rd-token-n','sha256'),
  'f6000000-0000-4000-8000-000000000601',now() + interval '7 days');

-- E: an expired owner invitation and settings rows that say "not yet".
insert into public.tenant_invitations(tenant_id,email,role,token_hash,invited_by,expires_at,sent_at,created_at) values
 ('f6000000-0000-4000-8000-00000000000e','owner-e@example.invalid','owner',extensions.digest('rd-token-e','sha256'),
  'f6000000-0000-4000-8000-000000000601',now() - interval '1 day',now() - interval '8 days',now() - interval '8 days');
insert into public.tenant_legal_settings(tenant_id,provider) values ('f6000000-0000-4000-8000-00000000000e','none');
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed) select 'f6000000-0000-4000-8000-00000000000e', d, true from generate_series(1,7) d;
insert into public.tenant_integrations(tenant_id,provider,status,last_error) values
 ('f6000000-0000-4000-8000-00000000000e','stripe','not_connected',null),
 ('f6000000-0000-4000-8000-00000000000e','sumup','connected',null),
 ('f6000000-0000-4000-8000-00000000000e','hellocash','error','token_invalid');
insert into public.tenant_email_settings(tenant_id,email_domain,domain_status) values ('f6000000-0000-4000-8000-00000000000e','rd-expired.example','pending');

-- ---------------------------------------------------------------------------------------------
-- Harness: rd.step(actor, aal, sql) runs one statement as a PostgREST caller with that session level and keeps its
-- effects. Result: the statement's single value, or ERR:<sqlstate>. 'anon' and 'service' map to those roles; every
-- other actor is an authenticated user from rd.actors.
-- ---------------------------------------------------------------------------------------------
create schema rd;
create table rd.actors(name text primary key, user_id uuid not null);
insert into rd.actors values
 ('super','f6000000-0000-4000-8000-000000000601'),('owner_r','f6000000-0000-4000-8000-000000000611'),
 ('plain','f6000000-0000-4000-8000-000000000621');
create function rd.uid(p_actor text) returns uuid language sql stable as $$ select user_id from rd.actors where name = p_actor $$;

create function rd.become(p_actor text, p_aal text) returns void language plpgsql as $$
declare v_uid uuid := rd.uid(p_actor); v_role text; begin
  v_role := case p_actor when 'anon' then 'anon' when 'service' then 'service_role' else 'authenticated' end;
  if v_role = 'authenticated' and v_uid is null then raise exception 'unknown actor %', p_actor; end if;
  perform set_config('request.jwt.claim.sub', coalesce(v_uid::text, ''), true);
  perform set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object('sub', v_uid, 'role', v_role, 'aal', p_aal))::text, true);
  execute format('set local role %I', v_role);
end $$;

create function rd.step(p_actor text, p_aal text, p_sql text) returns text language plpgsql as $$
declare v text; begin
  begin
    perform rd.become(p_actor, p_aal);
    execute p_sql into v;
  exception when others then
    v := 'ERR:' || sqlstate;
  end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
-- The readiness of a business as the platform admin at aal2.
create function rd.ready(p_tenant uuid) returns jsonb language plpgsql as $$
begin return rd.step('super','aal2',format('select public.platform_tenant_readiness_v1(%L)::text', p_tenant))::jsonb; end $$;
create function rd.item(p_ready jsonb, p_id text) returns jsonb language sql immutable as $$
  select i from jsonb_array_elements(p_ready->'items') i where i->>'id' = p_id $$;
