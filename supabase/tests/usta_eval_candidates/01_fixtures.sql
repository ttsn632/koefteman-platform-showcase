-- Usta-Testküche: eval candidates fixtures. Synthetic data only; disposable networkless DB.
-- A: Usta on (collecting by default); B: Usta on, collection switched off later; C: Usta off. A platform admin and a
-- normal owner.
insert into public.tenants(id, name, slug, is_active) values
  ('ec000000-0000-4000-8000-00000000000a', 'Kandidaten A', 'kandidaten-a', true),
  ('ec000000-0000-4000-8000-00000000000b', 'Kandidaten B', 'kandidaten-b', true),
  ('ec000000-0000-4000-8000-00000000000c', 'Kandidaten C', 'kandidaten-c', true);
insert into public.tenant_kitchen_agent_settings(tenant_id, enabled, released_roles, sortiment_released_roles, updated_by) values
  ('ec000000-0000-4000-8000-00000000000a', true, '{owner}', '{owner}', 'test'),
  ('ec000000-0000-4000-8000-00000000000b', true, '{owner}', '{owner}', 'test'),
  ('ec000000-0000-4000-8000-00000000000c', false, '{owner}', '{owner}', 'test');
insert into auth.users(id, email, created_at) values
  ('ec000000-0000-4000-8001-000000000001', 'platform@example.invalid', now()),
  ('ec000000-0000-4000-8001-000000000002', 'owner@example.invalid', now());
insert into public.platform_admins(user_id, note) values ('ec000000-0000-4000-8001-000000000001', 'test');
insert into public.tenant_users(tenant_id, user_id, role) values ('ec000000-0000-4000-8000-00000000000a', 'ec000000-0000-4000-8001-000000000002', 'owner');

create schema ec;
-- Runs p_sql as p_role with the JWT subject p_user at p_aal; an error comes back as 'ERR:<sqlstate>'.
create function ec.run(p_role text, p_user uuid, p_sql text, p_aal text default 'aal2') returns text language plpgsql as $$
declare v text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', p_role, 'aal', p_aal)::text, true);
  execute format('set local role %I', p_role);
  begin execute p_sql into v; exception when others then v := 'ERR:' || sqlstate || ':' || sqlerrm; end;
  reset role;
  return v;
end $$;
-- Records one candidate for a tenant as the Worker does (service role).
create function ec.record(p_tenant uuid, p_outcome text default 'model_refused', p_text text default 'Leg Ayran an')
returns jsonb language plpgsql as $$
declare v text; begin
  v := ec.run('service_role', null, format($q$select public.record_usta_eval_candidate_v1(%L, 'sortiment', %L, 'anthropic:claude-haiku-5-5',
    100, 20, 5, 7, %L, '[{"role":"user","content":"Hallo"}]'::jsonb, '{"code":"x"}'::jsonb)::text$q$, p_tenant, p_outcome, p_text));
  if v like 'ERR:%' then return jsonb_build_object('error', v); end if;
  return v::jsonb;
end $$;
