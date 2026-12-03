-- Superadmin ship B: SQL checks. Each block raises on failure and prints PASS on success. Blocks keep their effects and
-- build on each other (a top-level statement is one transaction, like one PostgREST request).
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- B-00 grants: the create and resend RPCs are service role only; the helpers are internal; the
-- worker names (agent_areas, tenant_agent_workers) never reach a member; Usta and the grants are readable (RLS) but not
-- writable through the Data API.
do $$ declare f text; t text; p text; begin
  foreach f in array array['public.platform_create_tenant_v1(uuid,uuid,text,text,text,text,text,uuid,text,text)',
    'public.platform_resend_owner_invitation_v1(uuid,uuid)'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
    assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute '||f;
    assert has_function_privilege('service_role',f,'execute'),'service_role may not execute '||f;
  end loop;
  foreach f in array array['public.platform_admin_check(uuid)','public.platform_owner_invitation(uuid,uuid,text,text)',
    'public.platform_copy_assortment(uuid,uuid)','public.ensure_tenant_agents(uuid)','public.seed_tenant_agents()'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute helper '||f;
    assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute helper '||f;
  end loop;
  foreach t in array array['agent_areas','tenant_agents','tenant_agent_workers','tenant_superagent_grants'] loop
    assert (select relrowsecurity from pg_class where oid = ('public.'||t)::regclass), 'RLS off on '||t;
    foreach p in array array['insert','update','delete','truncate'] loop
      assert not has_table_privilege('anon','public.'||t,p),'anon may '||p||' '||t;
      assert not has_table_privilege('authenticated','public.'||t,p),'authenticated may '||p||' '||t;
      assert not has_table_privilege('service_role','public.'||t,p),'service_role may '||p||' '||t;
    end loop;
    assert not has_table_privilege('anon','public.'||t,'select'),'anon may read '||t;
    assert has_table_privilege('service_role','public.'||t,'select'),'service_role may not read '||t;
  end loop;
  assert not has_table_privilege('authenticated','public.agent_areas','select'),'members read worker names (agent_areas)';
  assert not has_table_privilege('authenticated','public.tenant_agent_workers','select'),'members read the workers';
  assert has_table_privilege('authenticated','public.tenant_agents','select'),'owners cannot see their Usta';
  assert has_table_privilege('authenticated','public.tenant_superagent_grants','select'),'owners cannot see their grants';
  raise notice 'PASS B-00 grants: create/resend service-only, helpers internal, worker names backend-only, no Data API writes';
end $$;

-- B-01 backfill: the businesses that existed before ship B have one Usta, ten workers and the grants, all off; only IT
-- is released to the superagent.
do $$ declare q uuid := 'f6000000-0000-4000-8000-000000000001'; o uuid := 'f6000000-0000-4000-8000-000000000002'; t uuid; begin
  foreach t in array array[q, o] loop
    assert (select count(*) from public.tenant_agents where tenant_id = t and display_name = 'Usta' and not enabled) = 1, 'Usta missing for '||t;
    assert (select count(*) from public.tenant_agent_workers where tenant_id = t and not enabled) = 10, 'workers missing for '||t;
    assert not exists (select 1 from public.tenant_agent_workers where tenant_id = t and enabled), 'a worker is on for '||t;
    assert (select array_agg(area order by area) from public.tenant_superagent_grants where tenant_id = t and granted) = array['it'],
      'grants other than IT for '||t;
    assert (select count(*) from public.tenant_superagent_grants where tenant_id = t) = 10, 'grant rows missing for '||t;
  end loop;
  assert (select array_agg(worker_name order by sort_order) from public.agent_areas) = array['Marketing','Betrieb','Speisekarte & Preise',
    'Einkauf','Rechnungswesen','Controlling','Kunden pseudonymisiert','Personal','IT','Recht'], 'worker names';
  raise notice 'PASS B-01 backfill: existing businesses have Usta + 10 workers (all off) and grants with only IT released';
end $$;

-- B-02 every new business gets them by trigger, also outside the create RPC; IT cannot be withdrawn; Usta is only "Usta".
do $$ declare t uuid := 'f6000000-0000-4000-8000-0000000000a2'; ok boolean; begin
  insert into public.tenants(id,name,slug) values (t,'PCT Trigger','pct-trigger');
  assert (select count(*) from public.tenant_agents where tenant_id = t and not enabled) = 1, 'trigger: no Usta';
  assert (select count(*) from public.tenant_agent_workers where tenant_id = t and not enabled) = 10, 'trigger: no workers';
  assert (select count(*) from public.tenant_superagent_grants where tenant_id = t and granted) = 1, 'trigger: grants';
  perform public.ensure_tenant_agents(t);
  assert (select count(*) from public.tenant_agent_workers where tenant_id = t) = 10, 'ensure_tenant_agents duplicated workers';
  begin update public.tenant_superagent_grants set granted = false where tenant_id = t and area = 'it'; ok := false;
  exception when check_violation then ok := true; end;
  assert ok, 'IT grant was withdrawn';
  begin update public.tenant_agents set display_name = 'Bot' where tenant_id = t; ok := false;
  exception when check_violation then ok := true; end;
  assert ok, 'Usta was renamed';
  delete from public.tenants where id = t;
  assert not exists (select 1 from public.tenant_agent_workers where tenant_id = t), 'workers outlived their business';
  raise notice 'PASS B-02 trigger seeds Usta/workers/grants for every new business; IT always released; Usta keeps its name';
end $$;

-- B-03 RLS: owners see their own business's Usta and grants, never the workers; nobody else sees them.
do $$ declare q text := 'f6000000-0000-4000-8000-000000000001'; begin
  assert pct.step('owner_q','aal1',format('select count(*)::text from public.tenant_agents where tenant_id = %L', q)) = '1', 'owner cannot see Usta';
  assert pct.step('owner_q','aal1','select count(*)::text from public.tenant_agents') = '1', 'owner sees another Usta';
  assert pct.step('owner_q','aal1',format('select string_agg(area, '','') from public.tenant_superagent_grants where tenant_id = %L and granted', q)) = 'it', 'owner grants';
  assert pct.step('owner_q','aal1','select count(*)::text from public.tenant_agent_workers') = 'ERR:42501', 'owner reads workers';
  assert pct.step('owner_q','aal1','select count(*)::text from public.agent_areas') = 'ERR:42501', 'owner reads worker names';
  assert pct.step('plain','aal2','select count(*)::text from public.tenant_agents') = '0', 'stranger sees an Usta';
  assert pct.step('super','aal2','select count(*)::text from public.tenant_superagent_grants') = '0', 'platform admin bypasses tenant RLS';
  assert pct.step('owner_q','aal1',format('update public.tenant_agents set enabled = true where tenant_id = %L returning 1', q)) = 'ERR:42501', 'owner switched Usta on';
  raise notice 'PASS B-03 owners see Usta and the grants of their own business; workers and names stay backend-only; no bypass';
end $$;

-- B-04 the gate: only a platform admin's user id creates; other users, anonymous callers and member JWTs are refused
-- before anything is written. The Worker checks aal2 under the caller's JWT before it calls the RPC.
do $$ declare n bigint := (select count(*) from public.tenants); a bigint := (select count(*) from public.platform_audit_events); begin
  assert pct.create('plain', '{"p_slug":"gate-1"}') = 'ERR:42501', 'non-admin created';
  assert pct.create('owner_q', '{"p_slug":"gate-2"}') = 'ERR:42501', 'tenant owner created';
  assert pct.step('service', null, replace(pct.create_sql('super', '{"p_slug":"gate-3"}'), 'p_actor_user_id => ''f6000000-0000-4000-8000-000000000601''', 'p_actor_user_id => null')) = 'ERR:42501', 'null actor created';
  assert pct.step('super','aal2', pct.create_sql('super', '{"p_slug":"gate-4"}')) = 'ERR:42501', 'platform admin JWT called the service RPC';
  assert pct.step('anon',null, pct.create_sql('super', '{"p_slug":"gate-5"}')) = 'ERR:42501', 'anon called the service RPC';
  assert (select count(*) from public.tenants) = n, 'a refused call created a business';
  assert (select count(*) from public.platform_audit_events) = a, 'a refused call left an audit row';
  raise notice 'PASS B-04 only a platform admin (via the service role) creates; refused calls write nothing';
end $$;

-- B-05 validation: every refusal carries its hint and writes nothing.
do $$ declare n bigint := (select count(*) from public.tenants); begin
  assert pct.create('super', '{"p_name":"  "}') = 'ERR:22023:invalid_name', 'blank name';
  assert pct.create('super', jsonb_build_object('p_name', repeat('x', 121))) = 'ERR:22023:invalid_name', 'long name';
  assert pct.create('super', '{"p_slug":"Mit Leerzeichen"}') = 'ERR:22023:invalid_slug', 'slug with blank';
  assert pct.create('super', '{"p_slug":"-neu"}') = 'ERR:22023:invalid_slug', 'slug with leading dash';
  assert pct.create('super', '{"p_slug":"pct-quelle"}') = 'ERR:23505:slug_taken', 'slug taken';
  assert pct.create('super', '{"p_slug":"PCT-Quelle"}') = 'ERR:23505:slug_taken', 'slug taken (case)';
  assert pct.create('super', '{"p_domain":"https://x.example"}') = 'ERR:22023:invalid_domain', 'domain with scheme';
  assert pct.create('super', '{"p_domain":"localhost"}') = 'ERR:22023:invalid_domain', 'domain without dot';
  assert pct.create('super', '{"p_domain":"Bestellen.PCT-Quelle.example"}') = 'ERR:23505:domain_taken', 'domain taken';
  assert pct.create('super', '{"p_locale":"xx"}') = 'ERR:22023:invalid_locale', 'locale';
  assert pct.create('super', '{"p_owner_email":"keine-adresse"}') = 'ERR:22023:invalid_email', 'email';
  assert pct.create('super', '{"p_design_preset":"neon"}') = 'ERR:22023:invalid_preset', 'unknown preset';
  assert pct.create('super', '{"p_design_preset":"default"}') = 'ERR:22023:invalid_preset', 'placeholder preset';
  assert pct.create('super', '{"p_copy_from":"f6000000-0000-4000-8000-0000000000ff"}') = 'ERR:22023:copy_source_invalid', 'copy source';
  assert pct.create('super', '{"p_tenant_id":"f6000000-0000-4000-8000-000000000001","p_slug":"x-1"}') = 'ERR:23505:tenant_exists', 'existing id';
  assert pct.create('super', '{"p_logo_path":"f6000000-0000-4000-8000-000000000001/0b0b0b0b-0000-4000-8000-000000000001.png"}') = 'ERR:22023:invalid_logo',
    'logo in another business''s folder';
  assert pct.create('super', '{"p_tenant_id":"f6000000-0000-4000-8000-0000000000b1","p_logo_path":"f6000000-0000-4000-8000-0000000000b1/0b0b0b0b-0000-4000-8000-000000000001.png"}')
    = 'ERR:22023:invalid_logo', 'logo not uploaded';
  assert (select count(*) from public.tenants) = n, 'a refused call created a business';
  raise notice 'PASS B-05 validation: name, slug, domain, language, e-mail, preset, copy source, id and logo refused with hints';
end $$;

-- B-06 one transaction: when a late step fails (here: the owner invitation, forced by a test trigger), nothing of the
-- business remains - no tenant row, settings, Usta, copied assortment or audit row.
create function pct.boom() returns trigger language plpgsql as $$
begin if new.email = 'boom@example.invalid' then raise exception 'forced failure' using errcode = 'P0001'; end if; return new; end $$;
create trigger pct_boom before insert on public.tenant_invitations for each row execute function pct.boom();
do $$ declare nid uuid := 'f6000000-0000-4000-8000-0000000000c1'; a bigint := (select count(*) from public.platform_audit_events);
  c bigint := (select count(*) from public.categories); begin
  assert pct.create('super', jsonb_build_object('p_tenant_id', nid, 'p_slug', 'boom', 'p_owner_email', 'boom@example.invalid',
    'p_copy_from', 'f6000000-0000-4000-8000-000000000001')) = 'ERR:P0001', 'forced failure did not fail';
  assert not exists (select 1 from public.tenants where id = nid or slug = 'boom'), 'business remained';
  assert pct.tenant_rows(nid) = 0, 'rows of the failed business remained';
  assert (select count(*) from public.categories) = c, 'copied categories remained';
  assert (select count(*) from public.platform_audit_events) = a, 'audit row of the failed create remained';
end $$;
drop trigger pct_boom on public.tenant_invitations;
do $$ begin raise notice 'PASS B-06 a failing late step rolls back the whole create (business, settings, Usta, copy, audit)'; end $$;

-- B-07 create without copy: the business with its start settings, Usta/workers OFF, the owner invitation (owner role,
-- language, token only as hash), audit in the platform and the business; the platform admin gets no membership.
do $$ declare r jsonb; nid uuid := 'f6000000-0000-4000-8000-0000000000d1'; inv record; tok text; begin
  r := pct.create('super', jsonb_build_object('p_tenant_id', nid, 'p_name', '  Mint Test  ', 'p_slug', 'Mint-Test',
    'p_domain', 'Bestellen.Mint-Test.example', 'p_locale', 'TR', 'p_owner_email', ' Neu@Example.invalid '))::jsonb;
  assert r->'tenant' = jsonb_build_object('id', nid, 'name', 'Mint Test', 'slug', 'mint-test', 'domain', 'bestellen.mint-test.example'), 'tenant ' || (r->'tenant')::text;
  assert r->'copied' = 'null'::jsonb, 'copied without a source';
  tok := r->'invitation'->>'token';
  assert tok ~ '^[0-9a-f]{64}$', 'token';
  assert r->'invitation'->>'email' = 'neu@example.invalid' and r->'invitation'->>'role' = 'owner', 'invitation ' || (r->'invitation')::text;
  assert r->'invitation'->>'tenantName' = 'Mint Test' and r->'invitation'->>'invitedBy' = 'super@example.invalid', 'invitation mail fields';
  select * into inv from public.tenant_invitations where tenant_id = nid;
  assert inv.status = 'pending' and inv.role = 'owner' and inv.locale = 'tr' and inv.invited_by = 'f6000000-0000-4000-8000-000000000601'
    and inv.token_hash = extensions.digest(tok, 'sha256') and inv.expires_at > now() + interval '6 days', 'stored invitation';
  assert (select is_active and logo_path is null and logo_url is null and shop_theme = 'papier' from public.tenants where id = nid), 'tenant flags';
  assert (select count(*) from public.tenant_opening_hours where tenant_id = nid and is_closed) = 7, 'opening hours not closed on 7 days';
  assert (select not is_enabled from public.tenant_delivery_settings where tenant_id = nid), 'delivery on';
  assert (select provider from public.tenant_legal_settings where tenant_id = nid) = 'none', 'legal provider';
  assert not exists (select 1 from public.tenant_legal_texts where tenant_id = nid), 'legal texts created';
  assert (select monthly_budget_eur from public.tenant_ai_budgets where tenant_id = nid) = 30, 'AI budget';
  assert (select array_agg(provider || ':' || status order by provider) from public.tenant_integrations where tenant_id = nid)
    = array['paypal:not_connected','stripe:not_connected'], 'integrations';
  assert exists (select 1 from public.tenant_email_settings where tenant_id = nid and primary_email is null and domain_status = 'not_configured'), 'email settings';
  assert (select count(*) from public.tenant_agents where tenant_id = nid and display_name = 'Usta' and not enabled) = 1, 'Usta';
  assert (select count(*) from public.tenant_agent_workers where tenant_id = nid and not enabled) = 10, 'workers';
  assert (select array_agg(area) from public.tenant_superagent_grants where tenant_id = nid and granted) = array['it'], 'grants';
  assert not exists (select 1 from public.categories where tenant_id = nid) and not exists (select 1 from public.products where tenant_id = nid), 'assortment without copy';
  assert not exists (select 1 from public.tenant_users where tenant_id = nid), 'someone became a member';
  assert exists (select 1 from public.platform_audit_events where action = 'platform.tenant_created' and source = 'admin_ui'
    and actor = 'f6000000-0000-4000-8000-000000000601' and next->>'tenantId' = nid::text and next->>'slug' = 'mint-test'
    and next->>'locale' = 'tr' and next->>'invitationId' = inv.id::text and next->>'shopTheme' = 'papier' and not (next ? 'copied')), 'platform audit';
  assert not exists (select 1 from public.platform_audit_events where next::text like '%neu@example%'), 'owner address in the platform audit';
  assert exists (select 1 from public.tenant_admin_audit_events where tenant_id = nid and action = 'tenant.created' and actor_role is null and source = 'admin_ui'
    and next->>'shopTheme' = 'papier'), 'tenant audit';
  assert exists (select 1 from public.tenant_admin_audit_events where tenant_id = nid and action = 'invitation.created' and next->>'by' = 'platform'), 'invitation audit';
  assert pct.step('super','aal2',format('select count(*)::text from public.tenant_ai_budgets where tenant_id = %L', nid)) = '0', 'platform admin reads the new business';
  perform set_config('pct.mint_token', tok, false);
  raise notice 'PASS B-07 create: start settings (closed, delivery off, legal none, AI 30 EUR), Usta off, owner invitation, audited, no membership';
end $$;

-- B-08 resend: refused within a minute; afterwards a new link (old one dead) and audited; refused once an owner exists.
do $$ declare nid uuid := 'f6000000-0000-4000-8000-0000000000d1'; r jsonb; old text := current_setting('pct.mint_token'); begin
  assert pct.step('service', null, format('select public.platform_resend_owner_invitation_v1(%L, %L)::text', 'f6000000-0000-4000-8000-000000000611', nid)) = 'ERR:42501', 'non-admin resent';
  assert pct.step('service', null, format('select public.platform_resend_owner_invitation_v1(%L, %L)::text', 'f6000000-0000-4000-8000-000000000601', nid)) = 'ERR:55000:invitation_cooldown', 'cooldown';
  assert pct.step('service', null, format('select public.platform_resend_owner_invitation_v1(%L, %L)::text', 'f6000000-0000-4000-8000-000000000601', 'f6000000-0000-4000-8000-0000000000ff')) = 'ERR:P0002:invitation_invalid', 'unknown business';
  update public.tenant_invitations set sent_at = now() - interval '2 minutes' where tenant_id = nid;
  r := pct.step('service', null, format('select public.platform_resend_owner_invitation_v1(%L, %L)::text', 'f6000000-0000-4000-8000-000000000601', nid))::jsonb;
  assert r->'invitation'->>'sendCount' = '2' and r->'invitation'->>'token' <> old and r->'tenant'->>'slug' = 'mint-test', 'resend ' || r::text;
  assert (select token_hash from public.tenant_invitations where tenant_id = nid) = extensions.digest(r->'invitation'->>'token', 'sha256'), 'new token not stored';
  assert exists (select 1 from public.platform_audit_events where action = 'platform.owner_invitation_resent' and next->>'tenantId' = nid::text), 'resend audit';
  assert exists (select 1 from public.tenant_admin_audit_events where tenant_id = nid and action = 'invitation.resent'), 'resend tenant audit';
  perform set_config('pct.mint_token', r->'invitation'->>'token', false);
  raise notice 'PASS B-08 resend: cooldown, new link replaces the old one, audited';
end $$;

-- B-09 the invited owner accepts with the normal flow: becomes owner, gets the chosen language; then resend is refused.
do $$ declare nid uuid := 'f6000000-0000-4000-8000-0000000000d1'; r jsonb; begin
  r := public.accept_tenant_invitation_for_user_v1(current_setting('pct.mint_token'), 'f6000000-0000-4000-8000-000000000631', 'api');
  assert r->>'role' = 'owner' and (r->>'tenantId')::uuid = nid, 'accept ' || r::text;
  assert (select role from public.tenant_users where tenant_id = nid and user_id = 'f6000000-0000-4000-8000-000000000631') = 'owner', 'membership';
  assert (select locale from public.user_message_settings where user_id = 'f6000000-0000-4000-8000-000000000631') = 'tr', 'language';
  assert pct.step('neu','aal1',format('select count(*)::text from public.tenant_agents where tenant_id = %L', nid)) = '1', 'new owner cannot see Usta';
  assert pct.step('service', null, format('select public.platform_resend_owner_invitation_v1(%L, %L)::text', 'f6000000-0000-4000-8000-000000000601', nid)) = 'ERR:55000:owner_exists', 'resend after owner';
  raise notice 'PASS B-09 the owner accepts through the normal invitation flow (owner role, chosen language); resend then refused';
end $$;

-- B-10 copy: only what the source shop shows - active categories under copied parents, available products, active
-- options, active option groups with active items and links, menus of copied products - with new ids that all point
-- to copied rows in the new business; no SKU/EAN, photo, video, banner, stock, declaration, customer or order; the
-- source is named in the platform audit only; the source stays unchanged.
do $$ declare q uuid := 'f6000000-0000-4000-8000-000000000001'; nid uuid := 'f6000000-0000-4000-8000-0000000000e1'; r jsonb; before bigint; begin
  before := pct.tenant_rows(q);
  r := pct.create('super', jsonb_build_object('p_tenant_id', nid, 'p_slug', 'kopie', 'p_owner_email', 'kopie@example.invalid', 'p_copy_from', q, 'p_design_preset', 'mint'))::jsonb;
  assert (select shop_theme from public.tenants where id = nid) = 'mint', 'chosen shop theme not written';
  assert r->'copied' = '{"categories":3,"products":5,"optionGroups":4,"menus":1}'::jsonb, 'copied ' || (r->'copied')::text;
  assert pct.tenant_rows(q) = before, 'the source changed';
  -- Same structure, every reference inside the new business (ids are new: primary keys).
  assert (select parent.slug from public.categories c join public.categories parent on parent.id = c.parent_id
    where c.tenant_id = nid and c.slug = 'beilagen' and parent.tenant_id = nid) = 'hauptgerichte', 'nested category';
  assert not exists (select 1 from public.products p left join public.categories c on c.id = p.category_id
    where p.tenant_id = nid and p.category_id is not null and c.tenant_id is distinct from nid), 'product points outside';
  assert not exists (select 1 from public.categories c left join public.categories parent on parent.id = c.parent_id
    where c.tenant_id = nid and c.parent_id is not null and parent.tenant_id is distinct from nid), 'category parent outside';
  assert not exists (select 1 from public.product_options o left join public.products p on p.id = o.product_id
    where o.tenant_id = nid and p.tenant_id is distinct from nid), 'option points outside';
  assert not exists (select 1 from public.product_option_group_items i left join public.product_option_groups g on g.id = i.group_id
    where i.tenant_id = nid and g.tenant_id is distinct from nid), 'item group outside';
  assert not exists (select 1 from public.product_option_group_products l left join public.products p on p.id = l.product_id
    left join public.product_option_groups g on g.id = l.group_id
    where l.tenant_id = nid and (p.tenant_id is distinct from nid or g.tenant_id is distinct from nid)), 'group link outside';
  assert not exists (select 1 from public.product_bundles b left join public.products p on p.id = b.product_id
    where b.tenant_id = nid and p.tenant_id is distinct from nid), 'menu points outside';
  assert not exists (select 1 from public.product_option_groups g left join public.categories c on c.id = g.source_category_id
    where g.tenant_id = nid and g.source_category_id is not null and c.tenant_id is distinct from nid), 'group source outside';
  -- Only shown rows: no inactive or unavailable row, nothing from the inactive category or the unavailable products.
  assert (select array_agg(slug order by slug) from public.categories where tenant_id = nid) = array['beilagen','getraenke','hauptgerichte'], 'categories';
  assert (select array_agg(slug order by slug) from public.products where tenant_id = nid)
    = array['cola','doener','doener-menue','pommes','tuete'], 'products';
  assert (select category_id is null from public.products where tenant_id = nid and slug = 'tuete'), 'product without category';
  assert not exists (select 1 from public.categories where tenant_id = nid and not is_active)
    and not exists (select 1 from public.products where tenant_id = nid and not is_available)
    and not exists (select 1 from public.product_options where tenant_id = nid and not is_active)
    and not exists (select 1 from public.product_option_groups where tenant_id = nid and not is_active)
    and not exists (select 1 from public.product_option_group_items where tenant_id = nid and not is_active), 'inactive row copied';
  assert not exists (select 1 from public.product_option_groups where tenant_id = nid and name = 'Alt Gruppe')
    and not exists (select 1 from public.product_option_group_items where tenant_id = nid and name in ('Mild alt','Entwurf','Alt Eintrag','Altgericht'))
    and not exists (select 1 from public.product_options where tenant_id = nid and name in ('Alt Option','Entwurf Option')), 'hidden options copied';
  assert not exists (select 1 from public.products where tenant_id = nid and (sku is not null or ean is not null)), 'sku/ean copied';
  assert (select array_agg(p.slug || ':' || c.slug || ':' || p.price_cents || ':' || p.tax_rate order by p.slug) from public.products p
    join public.categories c on c.id = p.category_id where p.tenant_id = nid)
    = (select array_agg(p.slug || ':' || c.slug || ':' || p.price_cents || ':' || p.tax_rate order by p.slug) from public.products p
    join public.categories c on c.id = p.category_id where p.tenant_id = q and p.is_available and c.is_active), 'products differ';
  assert (select food_cost_net_cents is null and purchase_price_net_cents is null and packaging_cost_net_cents is null
    from public.products where tenant_id = nid and slug = 'doener'), 'costs copied';
  -- No photo, video, stock or sold-out state.
  assert not exists (select 1 from public.products where tenant_id = nid and (image_url is not null or image_alt is not null or image_media_id is not null
    or image_square_path is not null or video_media_id is not null or video_path is not null or stock_quantity <> 0 or is_sold_out)), 'photo/video/stock copied';
  assert not exists (select 1 from public.product_media where tenant_id = nid), 'media copied';
  assert (select banner from public.product_bundles where tenant_id = nid) is null, 'banner copied';
  assert (select pricing_mode || ':' || pricing_percent::int from public.product_bundles b join public.products p on p.id = b.product_id and p.tenant_id = nid
    where b.tenant_id = nid) = 'sum_minus_percent:10', 'menu pricing';
  assert (select o.name || ':' || o.price_delta_cents from public.product_options o join public.products p on p.id = o.product_id and p.tenant_id = nid
    where o.tenant_id = nid) = 'Extra Fleisch:200', 'product option';
  -- Option groups: items, links and the category source, all within the new business.
  assert (select array_agg(g.name || ':' || g.kind || ':' || coalesce(sc.slug, '-') order by g.sort_order) from public.product_option_groups g
    left join public.categories sc on sc.id = g.source_category_id and sc.tenant_id = nid where g.tenant_id = nid)
    = array['Sauce:options:-','Getränk wählen:bundle_slot:getraenke','Beilage wählen:bundle_slot:-','Archiv wählen:bundle_slot:-'], 'groups';
  assert (select array_agg(g.name || '/' || i.name || ':' || i.price_delta_cents || ':' || coalesce(i.price_override_cents::text, '-') || ':'
      || i.default_selected || ':' || coalesce(lp.slug, '-') order by g.sort_order, i.sort_order) from public.product_option_group_items i
    join public.product_option_groups g on g.id = i.group_id and g.tenant_id = nid
    left join public.products lp on lp.id = i.linked_product_id and lp.tenant_id = nid where i.tenant_id = nid)
    = (select array_agg(g.name || '/' || i.name || ':' || i.price_delta_cents || ':' || coalesce(i.price_override_cents::text, '-') || ':'
      || i.default_selected || ':' || coalesce(lp.slug, '-') order by g.sort_order, i.sort_order) from public.product_option_group_items i
    join public.product_option_groups g on g.id = i.group_id
    left join public.products lp on lp.id = i.linked_product_id where i.tenant_id = q and i.is_active and g.is_active
      and (lp.id is null or exists (select 1 from public.products np where np.tenant_id = nid and np.slug = lp.slug))), 'items differ';
  assert not exists (select 1 from public.product_option_group_items i left join public.products p on p.id = i.linked_product_id
    where i.tenant_id = nid and i.linked_product_id is not null and p.tenant_id is distinct from nid), 'item links outside';
  assert (select array_agg(p.slug || '>' || g.name || ':' || l.show_in_menus order by l.sort_order) from public.product_option_group_products l
    join public.products p on p.id = l.product_id and p.tenant_id = nid join public.product_option_groups g on g.id = l.group_id and g.tenant_id = nid
    where l.tenant_id = nid) = array['doener>Sauce:false','doener-menue>Getränk wählen:true','doener-menue>Beilage wählen:true'], 'group links';
  -- Not copied.
  assert not exists (select 1 from public.food_declarations where tenant_id = nid), 'declarations copied';
  assert not exists (select 1 from public.customers where tenant_id = nid) and not exists (select 1 from public.orders where tenant_id = nid), 'customers/orders copied';
  assert not exists (select 1 from public.product_external_mappings where tenant_id = nid), 'integration mappings copied';
  assert exists (select 1 from public.platform_audit_events where action = 'platform.tenant_created' and next->>'tenantId' = nid::text
    and next->>'copiedFrom' = q::text and next->'copied'->>'products' = '5' and next->>'shopTheme' = 'mint'), 'copy audit';
  assert exists (select 1 from public.tenant_admin_audit_events where tenant_id = nid and action = 'tenant.created' and next->'copied'->>'products' = '5'
    and next->>'shopTheme' = 'mint'), 'tenant audit without copy counts or shop theme';
  assert not exists (select 1 from public.tenant_admin_audit_events where tenant_id = nid
    and (next ? 'copiedFrom' or next::text like '%' || q::text || '%' or next::text like '%pct-quelle%' or next::text like '%PCT Quelle%')),
    'the source business is named in the new business''s audit';
  raise notice 'PASS B-10 copy: only shown rows (active/available), new ids inside the new business; no SKU/EAN, photos, videos, costs, declarations, customers or orders; source only in the platform audit';
end $$;

-- B-11 logo: an uploaded file in the new business's folder becomes its logo in the same transaction.
do $$ declare nid uuid := 'f6000000-0000-4000-8000-0000000000f1'; path text := 'f6000000-0000-4000-8000-0000000000f1/0c0c0c0c-0000-4000-8000-000000000001.png'; begin
  insert into storage.objects(bucket_id, name, metadata) values ('tenant-logos', path, '{"mimetype":"image/svg+xml","size":100}');
  assert pct.create('super', jsonb_build_object('p_tenant_id', nid, 'p_slug', 'logo', 'p_owner_email', 'logo@example.invalid', 'p_logo_path', path))
    = 'ERR:22023:invalid_logo', 'svg accepted';
  update storage.objects set metadata = '{"mimetype":"image/png","size":2048}' where name = path;
  perform pct.create('super', jsonb_build_object('p_tenant_id', nid, 'p_slug', 'logo', 'p_owner_email', 'logo@example.invalid', 'p_logo_path', path))::jsonb;
  assert (select logo_path = path and logo_updated_at is not null from public.tenants where id = nid), 'logo not set';
  raise notice 'PASS B-11 logo: a valid upload in the new folder becomes the logo; other types refused';
end $$;
