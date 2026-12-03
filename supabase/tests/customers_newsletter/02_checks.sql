-- Customer list and newsletter: SQL checks. Each block raises on failure and prints PASS on success. Blocks keep their
-- effects and build on each other (a top-level statement is one transaction, like one PostgREST request).
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- N-00 grants: the Worker's calls are service-role only, the admin/API/AI calls need a signed-in member, the sign-up
-- text is public, helpers are internal, and no API role reaches the tables except the read log (owners/admins, RLS).
do $$ declare f text; p text; t text; begin
  foreach f in array array['public.request_newsletter_subscription_v1(uuid,text,text,text,text,uuid)',
    'public.confirm_newsletter_subscription_v1(text,text)','public.unsubscribe_newsletter_v1(text,text,text)','public.purge_newsletter_v1()'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
    assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute '||f;
    assert has_function_privilege('service_role',f,'execute'),'service_role may not execute '||f;
  end loop;
  foreach f in array array['public.list_customers_v1(uuid,text,text,text,text,integer,integer,text,text)',
    'public.list_newsletter_subscribers_v1(uuid,text,text,integer,integer,text)','public.get_newsletter_subscriber_v1(uuid,uuid,text)',
    'public.set_newsletter_settings_v1(uuid,boolean,text)','public.unsubscribe_newsletter_subscriber_v1(uuid,uuid,text)'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute '||f;
    assert has_function_privilege('authenticated',f,'execute'),'authenticated may not execute '||f;
  end loop;
  assert has_function_privilege('anon','public.get_newsletter_signup_v1(uuid)','execute'),'anon may not read the sign-up';
  foreach f in array array['public.newsletter_hmac(text)','public.newsletter_network_hash(uuid,text)','public.newsletter_unsubscribe_token(uuid)',
    'public.newsletter_unsubscribe_subscriber(text)','public.tenant_data_access(uuid,text,text,jsonb)',
    'public.newsletter_subscriber_json(public.newsletter_subscribers)','public.newsletter_consent_text(text)','public.newsletter_consent_version()',
    'public.newsletter_unsubscribe(public.newsletter_subscribers,text,bytea,uuid)'] loop
    assert not has_function_privilege('anon',f,'execute'),'anon may execute helper '||f;
    assert not has_function_privilege('authenticated',f,'execute'),'authenticated may execute helper '||f;
  end loop;
  foreach t in array array['public.newsletter_settings','public.newsletter_secret','public.newsletter_subscribers','public.newsletter_consent_events'] loop
    foreach p in array array['select','insert','update','delete','truncate'] loop
      assert not has_table_privilege('anon',t,p),'anon may '||p||' '||t;
      assert not has_table_privilege('authenticated',t,p),'authenticated may '||p||' '||t;
      assert not has_table_privilege('service_role',t,p),'service_role may '||p||' '||t;
    end loop;
    assert (select relrowsecurity from pg_class where oid = t::regclass), 'RLS off on '||t;
  end loop;
  assert has_table_privilege('authenticated','public.tenant_data_access_events','select')
    and not has_table_privilege('authenticated','public.tenant_data_access_events','insert')
    and not has_table_privilege('anon','public.tenant_data_access_events','select'), 'read log grants';
  raise notice 'PASS N-00 grants: Worker calls service-only, member RPCs for admin/API/AI, public sign-up text, no table access';
end $$;

-- N-01 off by default; only owners and admins of an active restaurant switch it, audited with the channel.
do $$ declare v text; a constant text := 'c4000000-0000-4000-8000-00000000000a'; begin
  assert nl.step('anon', format('select public.get_newsletter_signup_v1(%L)::text', a))::jsonb = '{"enabled": false}', 'enabled by default';
  assert nl.request(a, 'anna@example.invalid') = '{"status": "disabled"}', 'request while off';
  foreach v in array array['staff_a','kitchen_a','driver_a','owner_b'] loop
    assert nl.step(v, format('select public.set_newsletter_settings_v1(%L,true,%L)::text', a, 'admin_ui')) = 'ERR:42501', v || ' switched A';
  end loop;
  assert nl.step('anon', format('select public.set_newsletter_settings_v1(%L,true,%L)::text', a, 'admin_ui')) = 'ERR:42501', 'anon switched A';
  assert nl.step('owner_s', format('select public.set_newsletter_settings_v1(%L,true,%L)::text',
    'c4000000-0000-4000-8000-000000000005', 'admin_ui')) = 'ERR:42501', 'suspended restaurant switched';
  assert nl.step('owner_a', format('select public.set_newsletter_settings_v1(%L,true,%L)::text', a, 'browser')) = 'ERR:22023', 'unknown source';
  assert nl.step('owner_a', format('select public.set_newsletter_settings_v1(%L,false,%L)::text', a, 'admin_ui'))::jsonb = '{"enabled": false}', 'off while off';
  assert nl.step('admin_a', format('select public.set_newsletter_settings_v1(%L,true,%L)::text', a, 'ai'))::jsonb = '{"enabled": true}', 'switch on';
  assert nl.step('owner_a', format('select public.set_newsletter_settings_v1(%L,true,%L)::text', a, 'admin_ui'))::jsonb = '{"enabled": true}', 'switch on again';
  assert (select count(*) from public.tenant_admin_audit_events where tenant_id = a::uuid and action = 'newsletter_settings.updated') = 1, 'unchanged switch audited';
  assert exists (select 1 from public.tenant_admin_audit_events where tenant_id = a::uuid and action = 'newsletter_settings.updated'
    and source = 'ai' and actor_role = 'admin' and previous = '{"isEnabled": false}' and next = '{"isEnabled": true}'), 'audit row';
  v := nl.step('anon', format('select public.get_newsletter_signup_v1(%L)::text', a));
  assert v::jsonb->>'enabled' = 'true' and v::jsonb->>'consentVersion' = 'nl-2026-10-28'
    and v::jsonb->>'consentText' like 'Ja, ich möchte den Newsletter von NL Restaurant A %', 'sign-up ' || v;
  assert nl.step('anon', format('select public.get_newsletter_signup_v1(%L)::text', 'c4000000-0000-4000-8000-00000000000b'))::jsonb->>'enabled' = 'false', 'B on';
  raise notice 'PASS N-01 off by default; owners/admins of an active restaurant switch it, audited once per change with the channel';
end $$;

-- N-02 request: refusals without a row, then one link per request with a hashed token, the restaurant's sender, the
-- consent text and version and a network HMAC in the log; a second pending request issues a fresh token that replaces
-- the previous link.
do $$ declare r jsonb; r2 jsonb; a constant text := 'c4000000-0000-4000-8000-00000000000a'; s public.newsletter_subscribers; e public.newsletter_consent_events; begin
  assert nl.request(a, 'not-an-address') = '{"status": "invalid_email"}', 'invalid address';
  assert nl.request(a, 'anna@example.invalid', 'checkout', 'nl-2020-01-01') = '{"status": "outdated_consent"}', 'old consent version';
  assert nl.step('service', format('select public.request_newsletter_subscription_v1(%L,%L,%L,%L,null)::text', a, 'anna@example.invalid', 'admin_ui', 'nl-2026-10-28')) = 'ERR:22023', 'admin source';
  assert nl.request('c4000000-0000-4000-8000-000000000005', 'anna@example.invalid') = '{"status": "disabled"}', 'suspended';
  assert nl.step('owner_a', format('select public.request_newsletter_subscription_v1(%L,%L,%L,%L,null)::text', a, 'anna@example.invalid', 'checkout', 'nl-2026-10-28')) = 'ERR:42501', 'member requested directly';
  assert not exists (select 1 from public.newsletter_subscribers), 'refused request stored';
  r := nl.request(a, ' Anna@Example.INVALID ', 'checkout', 'nl-2026-10-28', '198.51.100.7');
  assert r->>'status' = 'send' and r->>'email' = 'anna@example.invalid' and r->>'tenantName' = 'NL Restaurant A', 'send ' || r;
  assert r->>'token' ~ '^[0-9a-f]{64}$' and r->>'unsubscribeToken' ~ '^[0-9a-f]{96}$' and (r->>'requestCount')::int = 1, 'tokens ' || r;
  assert r->'sender' = '{"name": "Restaurant A", "email": "news@restaurant-a.example.invalid", "replyTo": "hallo@restaurant-a.example.invalid"}', 'sender ' || r;
  assert (r->>'expiresAt')::timestamptz between now() + interval '48 hours' - interval '1 minute' and now() + interval '48 hours', 'expiry';
  select * into s from public.newsletter_subscribers where id = (r->>'subscriberId')::uuid;
  assert s.status = 'pending' and s.token_hash = extensions.digest(r->>'token', 'sha256') and s.tenant_id = a::uuid, 'row';
  select * into e from public.newsletter_consent_events where subscriber_id = s.id;
  assert e.event = 'requested' and e.source = 'checkout' and e.consent_version = 'nl-2026-10-28'
    and e.consent_text = public.newsletter_consent_text('NL Restaurant A') and e.network_hash is not null and e.actor_user_id is null, 'log';
  assert e.network_hash = public.newsletter_network_hash(a::uuid, '198.51.100.7')
    and e.network_hash <> public.newsletter_network_hash('c4000000-0000-4000-8000-00000000000b', '198.51.100.7'), 'hash keyed per restaurant';
  r2 := nl.request(a, 'anna@example.invalid', 'shop_form');
  assert r2->>'status' = 'send' and r2->>'subscriberId' = r->>'subscriberId' and r2->>'token' <> r->>'token'
    and r2->>'unsubscribeToken' = r->>'unsubscribeToken' and (r2->>'requestCount')::int = 2, 'second pending sends new link ' || r2;
  assert (select count(*) from public.newsletter_consent_events) = 2, 'second request logged';
  -- Another restaurant gets its own row for the same address.
  assert nl.request('c4000000-0000-4000-8000-00000000000b', 'anna@example.invalid')->>'status' = 'disabled', 'B is off';
  assert nl.request(a, 'x-1@example.invalid')->'sender'->>'email' = 'news@restaurant-a.example.invalid', 'sender on verified domain';
  update public.tenant_email_settings set domain_status = 'pending' where tenant_id = a::uuid;
  assert nl.request(a, 'unverified@example.invalid')->'sender'->>'email' is null, 'sender used on an unverified domain';
  update public.tenant_email_settings set domain_status = 'verified' where tenant_id = a::uuid;
  insert into nl.tokens values ('anna_old', r->>'token'), ('anna', r2->>'token'), ('anna_unsub', r->>'unsubscribeToken');
  raise notice 'PASS N-02 request: refusals store nothing, one hashed link per request, sender only on the verified domain, consent text/version and network HMAC logged, pending retry replaces the link';
end $$;

-- N-03 confirm (double opt-in): a replaced or unknown link does nothing; the current one confirms once and logs the
-- confirmation with the request's text; later requests send nothing.
do $$ declare r jsonb; a constant text := 'c4000000-0000-4000-8000-00000000000a'; e public.newsletter_consent_events; begin
  perform nl.unlimit();
  assert nl.confirm('zz') = '{"status": "invalid"}', 'malformed token';
  assert nl.confirm((select token from nl.tokens where name = 'anna_old')) = '{"status": "invalid"}', 'replaced link confirmed';
  assert nl.step('owner_a', format('select public.confirm_newsletter_subscription_v1(%L,null)::text', (select token from nl.tokens where name = 'anna'))) = 'ERR:42501', 'member confirmed';
  assert (select status from public.newsletter_subscribers where email = 'anna@example.invalid') = 'pending', 'confirmed too early';
  r := nl.confirm((select token from nl.tokens where name = 'anna'));
  assert r = '{"status": "confirmed", "tenantName": "NL Restaurant A"}', 'confirm ' || r;
  assert (select status = 'confirmed' and confirmed_at is not null from public.newsletter_subscribers where email = 'anna@example.invalid'), 'row';
  select * into e from public.newsletter_consent_events where event = 'confirmed';
  assert e.source = 'confirm_link' and e.consent_version = 'nl-2026-10-28' and e.consent_text = public.newsletter_consent_text('NL Restaurant A')
    and e.network_hash = public.newsletter_network_hash(a::uuid, '2001:db8:1:2::99'), 'confirmation log (IPv6 /64)';
  assert nl.confirm((select token from nl.tokens where name = 'anna')) = '{"status": "already_confirmed", "tenantName": "NL Restaurant A"}', 'second click';
  assert (select count(*) from public.newsletter_consent_events where event = 'confirmed') = 1, 'second confirmation logged';
  assert nl.request(a, 'anna@example.invalid') = '{"status": "skip"}', 'confirmed address got a new link';
  raise notice 'PASS N-03 double opt-in: only the current link confirms, once, logged with the request text; confirmed addresses get no new link';
end $$;

-- N-04 an expired link does not confirm; a new sign-up sends a new one.
do $$ declare r jsonb; a constant text := 'c4000000-0000-4000-8000-00000000000a'; begin
  perform nl.unlimit();
  r := nl.request(a, 'late@example.invalid');
  update public.newsletter_subscribers set token_expires_at = now() - interval '1 second' where email = 'late@example.invalid';
  assert nl.confirm(r->>'token') = '{"status": "expired", "tenantName": "NL Restaurant A"}', 'expired link';
  assert (select status from public.newsletter_subscribers where email = 'late@example.invalid') = 'pending', 'expired confirmed';
  r := nl.request(a, 'late@example.invalid');
  assert nl.confirm(r->>'token')->>'status' = 'confirmed', 'new link';
  raise notice 'PASS N-04 an expired link does not confirm; a new sign-up sends a working one';
end $$;

-- N-05 unsubscribe link (no login): a forged or tampered token does nothing; the right one ends the subscription and
-- the open confirmation link; a new subscription needs a new confirmation.
do $$ declare r jsonb; v text := (select token from nl.tokens where name = 'anna_unsub'); a constant text := 'c4000000-0000-4000-8000-00000000000a';
  e public.newsletter_consent_events; begin
  perform nl.unlimit();
  assert nl.unsubscribe('nope') = '{"status": "invalid"}', 'malformed';
  assert nl.unsubscribe(left(v, 32) || repeat('0', 64)) = '{"status": "invalid"}', 'forged HMAC';
  assert nl.unsubscribe(replace(gen_random_uuid()::text, '-', '') || right(v, 64)) = '{"status": "invalid"}', 'HMAC of another subscriber';
  assert nl.step('service', format('select public.unsubscribe_newsletter_v1(%L,%L,null)::text', v, 'admin_ui')) = 'ERR:22023', 'admin source on link';
  assert (select status from public.newsletter_subscribers where email = 'anna@example.invalid') = 'confirmed', 'unsubscribed by a bad token';
  assert nl.unsubscribe(v) = '{"status": "unsubscribed", "tenantName": "NL Restaurant A"}', 'unsubscribe';
  assert (select status = 'unsubscribed' and unsubscribed_at is not null and token_hash is null and token_expires_at is null
    from public.newsletter_subscribers where email = 'anna@example.invalid'), 'row';
  select * into e from public.newsletter_consent_events where event = 'unsubscribed';
  assert e.source = 'unsubscribe_link' and e.network_hash is not null and e.actor_user_id is null, 'log';
  assert nl.unsubscribe(v, 'one_click') = '{"status": "already_unsubscribed", "tenantName": "NL Restaurant A"}', 'twice';
  assert nl.confirm((select token from nl.tokens where name = 'anna')) = '{"status": "invalid"}', 'old confirmation link revived the subscription';
  r := nl.request(a, 'anna@example.invalid', 'shop_form');
  assert r->>'status' = 'send' and r->>'unsubscribeToken' = v, 're-subscribe ' || r;
  assert (select status from public.newsletter_subscribers where email = 'anna@example.invalid') = 'pending', 're-subscribe without confirmation';
  assert nl.confirm(r->>'token')->>'status' = 'confirmed', 're-confirm';
  assert (select status = 'confirmed' and unsubscribed_at is null
    from public.newsletter_subscribers where email = 'anna@example.invalid'), 'unsubscribedAt null after re-subscribe+confirm';
  assert (select array_agg(c.event || '/' || c.source order by c.created_at, c.id) from public.newsletter_consent_events c
    join public.newsletter_subscribers n on n.id = c.subscriber_id where n.email = 'anna@example.invalid')
    = array['requested/checkout','requested/shop_form','confirmed/confirm_link','unsubscribed/unsubscribe_link','requested/shop_form','confirmed/confirm_link'],
    'consent history';
  -- A pending address can be withdrawn by its link as well (the confirmation e-mail carries it).
  r := nl.request(a, 'pending-out@example.invalid');
  assert nl.unsubscribe(r->>'unsubscribeToken', 'one_click')->>'status' = 'unsubscribed', 'pending unsubscribe';
  assert nl.confirm(r->>'token') = '{"status": "invalid"}', 'withdrawn pending link confirmed';
  -- The link keeps working when the restaurant is suspended.
  update public.tenants set is_active = false where id = a::uuid;
  r := (select jsonb_build_object('t', public.newsletter_unsubscribe_token(id)) from public.newsletter_subscribers where email = 'late@example.invalid');
  assert nl.unsubscribe(r->>'t')->>'status' = 'unsubscribed', 'suspended restaurant';
  update public.tenants set is_active = true where id = a::uuid;
  raise notice 'PASS N-05 unsubscribe without login: forged tokens refused, ends subscription and open link, re-subscribe needs a new confirmation';
end $$;

-- N-06 admin, API and AI: owners and admins read the list and the proof (logged with the channel, never a value),
-- other roles and restaurants nothing; direct table reads fail.
do $$ declare v text; j jsonb; a constant text := 'c4000000-0000-4000-8000-00000000000a'; anna uuid; begin
  anna := (select id from public.newsletter_subscribers where email = 'anna@example.invalid');
  foreach v in array array['staff_a','kitchen_a','driver_a','owner_b','anon'] loop
    assert nl.step(v, format('select public.list_newsletter_subscribers_v1(%L,null,null,50,0,%L)::text', a, 'admin_ui')) = 'ERR:42501', v || ' listed A';
    assert nl.step(v, format('select public.get_newsletter_subscriber_v1(%L,%L,%L)::text', a, anna, 'admin_ui')) = 'ERR:42501', v || ' read proof';
    assert nl.step(v, 'select count(*)::text from public.newsletter_subscribers') = 'ERR:42501', v || ' read the table';
    assert nl.step(v, 'select count(*)::text from public.newsletter_consent_events') = 'ERR:42501', v || ' read the log';
  end loop;
  assert nl.step('owner_a', format('select public.list_newsletter_subscribers_v1(%L,null,null,50,0,%L)::text', a, 'robot')) = 'ERR:22023', 'unknown source';
  assert nl.step('owner_a', format('select public.list_newsletter_subscribers_v1(%L,%L,null,50,0,%L)::text', a, 'spam', 'ai')) = 'ERR:22023', 'unknown status';
  assert nl.step('owner_a', format('select public.list_newsletter_subscribers_v1(%L,null,null,500,0,%L)::text', a, 'ai')) = 'ERR:22023', 'page too big';
  j := nl.step('owner_a', format('select public.list_newsletter_subscribers_v1(%L,null,null,50,0,%L)::text', a, 'ai'))::jsonb;
  assert j->>'canEdit' = 'true' and j->'settings' = '{"enabled": true}', 'head ' || j;
  assert j->'counts' = '{"pending": 2, "confirmed": 1, "unsubscribed": 2}', 'counts ' || (j->'counts');
  assert jsonb_array_length(j->'subscribers') = 5 and j->>'hasMore' = 'false', 'rows';
  assert not (j::text like '%198.51.100%' or j::text like '%token%' or j::text like '%hash%'), 'leaks ' || j;
  j := nl.step('admin_a', format('select public.list_newsletter_subscribers_v1(%L,%L,%L,1,0,%L)::text', a, 'pending', 'EXAMPLE', 'admin_ui'))::jsonb;
  assert jsonb_array_length(j->'subscribers') = 1 and j->>'hasMore' = 'true' and j->'subscribers'->0->>'status' = 'pending', 'filter ' || j;
  j := nl.step('owner_a', format('select public.list_newsletter_subscribers_v1(%L,null,%L,50,0,%L)::text', a, 'anna', 'api'))::jsonb;
  assert j->'subscribers'->0->>'email' = 'anna@example.invalid' and j->'subscribers'->0->>'source' = 'shop_form'
    and j->'subscribers'->0->>'expired' = 'false' and jsonb_array_length(j->'subscribers') = 1, 'search ' || j;
  j := nl.step('owner_b', format('select public.list_newsletter_subscribers_v1(%L,null,null,50,0,%L)::text', 'c4000000-0000-4000-8000-00000000000b', 'admin_ui'))::jsonb;
  assert j->'subscribers' = '[]' and j->'counts' = '{"pending": 0, "confirmed": 0, "unsubscribed": 0}' and j->>'canEdit' = 'true', 'B sees A';
  assert nl.step('owner_b', format('select public.get_newsletter_subscriber_v1(%L,%L,%L)::text', 'c4000000-0000-4000-8000-00000000000b', anna, 'ai')) = 'ERR:P0002', 'B read A''s proof';
  j := nl.step('owner_a', format('select public.get_newsletter_subscriber_v1(%L,%L,%L)::text', a, anna, 'ai'))::jsonb;
  assert j->'subscriber'->>'status' = 'confirmed' and jsonb_array_length(j->'events') = 6, 'proof ' || j;
  assert j->'events'->0->>'event' = 'requested' and j->'events'->0->>'consentText' like 'Ja, ich möchte%' and j->'events'->0->>'networkRecorded' = 'true', 'event ' || j;
  assert not (j::text like '%networkHash%' or j::text like '%\\x%'), 'hash returned';
  -- Suspended restaurants stay readable for their owners.
  assert nl.step('owner_s', format('select public.list_newsletter_subscribers_v1(%L,null,null,50,0,%L)::text', 'c4000000-0000-4000-8000-000000000005', 'admin_ui'))::jsonb->>'canEdit' = 'false', 'suspended read';
  -- Every read is in the read log with the channel and the filter, never an address.
  assert (select count(*) from public.tenant_data_access_events where tenant_id = a::uuid and action = 'newsletter.subscribers_listed') = 3, 'list reads logged';
  assert exists (select 1 from public.tenant_data_access_events where tenant_id = a::uuid and action = 'newsletter.subscriber_viewed' and source = 'ai'
    and actor_user_id = nl.uid('owner_a') and actor_role = 'owner' and details = jsonb_build_object('subscriberId', anna)), 'proof read logged';
  assert not exists (select 1 from public.tenant_data_access_events where details::text like '%@%' or details::text ilike '%anna%'), 'address in read log';
  assert not exists (select 1 from public.tenant_data_access_events where tenant_id = a::uuid and actor_user_id in (nl.uid('staff_a'), nl.uid('owner_b'))), 'refused read logged';
  assert nl.step('owner_a', format('select count(*)::text from public.tenant_data_access_events where tenant_id <> %L', a)) = '0', 'owner A sees other logs';
  assert nl.step('owner_a', 'select count(*)::text from public.tenant_data_access_events') = '4', 'owner A sees own log';
  assert nl.step('staff_a', 'select count(*)::text from public.tenant_data_access_events') = '0', 'staff sees the read log';
  assert nl.step('owner_a', format('insert into public.tenant_data_access_events(tenant_id,source,action) values (%L,%L,%L) returning 1', a, 'ai', 'x')) = 'ERR:42501', 'log written directly';
  raise notice 'PASS N-06 owners/admins read list and proof (logged per channel, no values); other roles, restaurants and direct table reads refused';
end $$;

-- N-07 unsubscribe by an owner or admin (on the person's request): consent log with the acting member, audited without
-- the address; never a way to confirm by hand.
do $$ declare v text; j jsonb; a constant text := 'c4000000-0000-4000-8000-00000000000a'; anna uuid; begin
  anna := (select id from public.newsletter_subscribers where email = 'anna@example.invalid');
  foreach v in array array['staff_a','kitchen_a','driver_a','owner_b'] loop
    assert nl.step(v, format('select public.unsubscribe_newsletter_subscriber_v1(%L,%L,%L)::text', a, anna, 'admin_ui')) = 'ERR:42501', v || ' unsubscribed';
  end loop;
  assert nl.step('owner_b', format('select public.unsubscribe_newsletter_subscriber_v1(%L,%L,%L)::text', 'c4000000-0000-4000-8000-00000000000b', anna, 'admin_ui')) = 'ERR:P0002', 'B unsubscribed A''s subscriber';
  assert nl.step('owner_a', format('update public.newsletter_subscribers set status = %L returning 1', 'confirmed')) = 'ERR:42501', 'table written directly';
  j := nl.step('admin_a', format('select public.unsubscribe_newsletter_subscriber_v1(%L,%L,%L)::text', a, anna, 'ai'))::jsonb;
  assert j->>'status' = 'unsubscribed' and j->>'email' = 'anna@example.invalid', 'answer ' || j;
  assert exists (select 1 from public.newsletter_consent_events where subscriber_id = anna and event = 'unsubscribed' and source = 'ai'
    and actor_user_id = nl.uid('admin_a') and network_hash is null and created_at >= now()), 'consent log';
  assert exists (select 1 from public.tenant_admin_audit_events where action = 'newsletter.unsubscribed' and target = anna::text and source = 'ai'
    and actor_role = 'admin' and previous = '{"status": "confirmed"}' and next = '{"status": "unsubscribed"}'), 'audit';
  assert not exists (select 1 from public.tenant_admin_audit_events where action like 'newsletter%' and (previous::text like '%@%' or next::text like '%@%')), 'address audited';
  assert nl.step('owner_a', format('select public.unsubscribe_newsletter_subscriber_v1(%L,%L,%L)::text', a, anna, 'admin_ui')) = 'ERR:22023', 'twice';
  assert (select array_agg(p.proname::text order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname ~ 'newsletter' and has_function_privilege('authenticated', p.oid, 'execute'))
    = array['get_my_newsletter_v1','get_newsletter_signup_v1','get_newsletter_subscriber_v1','list_newsletter_subscribers_v1','set_newsletter_settings_v1',
      'unsubscribe_my_newsletter_v1','unsubscribe_newsletter_subscriber_v1'], 'a member RPC confirms or subscribes';
  assert not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
    and p.proname ~ '(send|campaign|mailing|bulk)' and p.proname ~ 'newsletter'), 'a sending RPC exists';
  raise notice 'PASS N-07 owners/admins unsubscribe on request (consent log with actor, audit without address); nobody confirms by hand, nothing sends';
end $$;

-- N-08 rate limits: per address (3 an hour) and per network (10 in 10 minutes), counted before anything is stored.
do $$ declare r jsonb; a constant text := 'c4000000-0000-4000-8000-00000000000a'; i int; begin
  perform nl.unlimit();
  for i in 1..3 loop
    r := nl.request(a, 'flood@example.invalid', 'shop_form', 'nl-2026-10-28', '203.0.113.' || i);
    assert r->>'status' = 'send', 'hit ' || i || ' ' || r;
  end loop;
  r := nl.request(a, 'flood@example.invalid', 'shop_form', 'nl-2026-10-28', '203.0.113.9');
  assert r->>'status' = 'rate_limited' and (r->>'retryAfterSeconds')::int > 0, 'address limit ' || r;
  assert (select request_count from public.newsletter_subscribers where email = 'flood@example.invalid') = 3, 'limited request counted';
  for i in 1..10 loop
    r := nl.request(a, 'net' || i || '@example.invalid', 'shop_form', 'nl-2026-10-28', '192.0.2.50');
    assert r->>'status' = 'send', 'network hit ' || i || ' ' || r;
  end loop;
  r := nl.request(a, 'net11@example.invalid', 'shop_form', 'nl-2026-10-28', '192.0.2.50');
  assert r->>'status' = 'rate_limited', 'network limit ' || r;
  assert not exists (select 1 from public.newsletter_subscribers where email = 'net11@example.invalid'), 'limited address stored';
  raise notice 'PASS N-08 rate limits per address and per network, before anything is stored';
end $$;

-- N-09 purge: never-confirmed addresses 30 days after their link expired (with their log) and read-log entries older
-- than a year; confirmed, unsubscribed and recent rows stay.
do $$ declare r jsonb; a constant text := 'c4000000-0000-4000-8000-00000000000a'; n int := (select count(*) from public.newsletter_subscribers); begin
  update public.newsletter_subscribers set token_expires_at = now() - interval '31 days' where email in ('net1@example.invalid', 'flood@example.invalid');
  update public.newsletter_subscribers set token_expires_at = now() - interval '29 days' where email = 'net2@example.invalid';
  update public.tenant_data_access_events set created_at = now() - interval '366 days'
  where id = (select id from public.tenant_data_access_events order by created_at limit 1);
  assert nl.step('owner_a', 'select public.purge_newsletter_v1()::text') = 'ERR:42501', 'member purged';
  r := nl.step('service', 'select public.purge_newsletter_v1()::text')::jsonb;
  assert r = '{"subscribers": 2, "accessEvents": 1}', 'purge ' || r;
  assert (select count(*) from public.newsletter_subscribers) = n - 2, 'rows';
  assert not exists (select 1 from public.newsletter_consent_events e where not exists (select 1 from public.newsletter_subscribers s where s.id = e.subscriber_id)), 'orphan log';
  assert exists (select 1 from public.newsletter_subscribers where email = 'anna@example.invalid'), 'unsubscribed purged';
  raise notice 'PASS N-09 purge removes never-confirmed addresses after 30 days and read-log entries after a year, nothing else';
end $$;

-- C-01 customer list: accounts and guest addresses of the restaurant only, counted orders and revenue, marketing consent;
-- filters, search, sort, paging; logged per channel; other roles and restaurants nothing.
do $$ declare v text; j jsonb; c jsonb; a constant text := 'c4000000-0000-4000-8000-00000000000a';
  q constant text := 'select public.list_customers_v1(%L,%L,%L,%L,%L,%s,%s,%L)::text'; begin
  foreach v in array array['staff_a','kitchen_a','driver_a','owner_b','anon'] loop
    assert nl.step(v, format(q, a, null, 'all', 'all', 'last_order', 50, 0, 'admin_ui')) = 'ERR:42501', v || ' listed customers of A';
  end loop;
  assert nl.step('owner_a', format(q, a, null, 'all', 'all', 'last_order', 50, 0, 'web')) = 'ERR:22023', 'unknown source';
  assert nl.step('owner_a', format(q, a, null, 'vip', 'all', 'last_order', 50, 0, 'ai')) = 'ERR:22023', 'unknown kind';
  assert nl.step('owner_a', format(q, a, null, 'all', 'all', 'random', 50, 0, 'ai')) = 'ERR:22023', 'unknown sort';
  -- Anna subscribes again and confirms, so her row shows the consent.
  perform nl.unlimit();
  perform nl.confirm(nl.request(a, 'anna@example.invalid')->>'token');
  j := nl.step('admin_a', format(q, a, null, 'all', 'all', 'last_order', 50, 0, 'ai'))::jsonb;
  assert j->>'currency' = 'EUR' and j->'counts' = '{"guests": 1, "accounts": 2, "customers": 3, "students": 0, "raffle": 0, "subscribed": 1}', 'counts ' || (j->'counts');
  assert jsonb_array_length(j->'customers') = 3 and j->>'hasMore' = 'false', 'rows ' || j;
  c := j->'customers'->0;
  assert c->>'kind' = 'account' and c->>'customerId' = 'c4000000-0000-4000-8000-000000000201' and c->>'name' = 'Anna Account'
    and c->>'email' = 'anna@example.invalid' and c->>'phone' = '0151 1111111' and (c->>'orders')::int = 2 and (c->>'revenueCents')::int = 3000
    and c->>'newsletter' = 'confirmed' and c->>'registeredAt' is not null
    and (c->>'firstOrderAt')::timestamptz < (c->>'lastOrderAt')::timestamptz, 'Anna (guest order with her address counts, B''s does not) ' || c;
  c := j->'customers'->1;
  assert c->>'kind' = 'guest' and c->>'customerId' is null and c->>'name' = 'Gast Eins' and c->>'email' = 'gast@example.invalid'
    and c->>'phone' = '0170 2222222' and (c->>'orders')::int = 1 and (c->>'revenueCents')::int = 1500 and c->>'newsletter' is null, 'guest (cancelled order not counted) ' || c;
  c := j->'customers'->2;
  assert c->>'name' = 'Bert Ohnebestellung' and (c->>'orders')::int = 0 and (c->>'revenueCents')::int = 0 and c->>'lastOrderAt' is null, 'Bert ' || c;
  assert not (j::text like '%fail@%' or j::text like '%Theke%' or j::text like '%b-gast%' or j::text like '%Anna in B%'), 'foreign or uncounted rows ' || j;
  j := nl.step('owner_a', format(q, a, null, 'all', 'all', 'revenue', 50, 0, 'admin_ui'))::jsonb;
  assert (select array_agg(x->>'name' order by n) from jsonb_array_elements(j->'customers') with ordinality e(x, n))
    = array['Anna Account','Gast Eins','Bert Ohnebestellung'], 'revenue order';
  j := nl.step('owner_a', format(q, a, null, 'all', 'all', 'name', 50, 0, 'admin_ui'))::jsonb;
  assert (select array_agg(x->>'name' order by n) from jsonb_array_elements(j->'customers') with ordinality e(x, n))
    = array['Anna Account','Bert Ohnebestellung','Gast Eins'], 'name order';
  j := nl.step('owner_a', format(q, a, null, 'guest', 'all', 'last_order', 50, 0, 'admin_ui'))::jsonb;
  assert jsonb_array_length(j->'customers') = 1 and j->'customers'->0->>'kind' = 'guest' and (j->'counts'->>'customers')::int = 3, 'kind filter ' || j;
  j := nl.step('owner_a', format(q, a, null, 'all', 'confirmed', 'last_order', 50, 0, 'admin_ui'))::jsonb;
  assert jsonb_array_length(j->'customers') = 1 and j->'customers'->0->>'name' = 'Anna Account', 'newsletter filter ' || j;
  j := nl.step('owner_a', format(q, a, null, 'all', 'none', 'last_order', 50, 0, 'admin_ui'))::jsonb;
  assert jsonb_array_length(j->'customers') = 2, 'no-consent filter ' || j;
  j := nl.step('owner_a', format(q, a, ' 0170 222', 'all', 'all', 'last_order', 50, 0, 'admin_ui'))::jsonb;
  assert jsonb_array_length(j->'customers') = 1 and j->'customers'->0->>'name' = 'Gast Eins', 'phone search ' || j;
  j := nl.step('owner_a', format(q, a, 'BERT', 'all', 'all', 'last_order', 50, 0, 'admin_ui'))::jsonb;
  assert jsonb_array_length(j->'customers') = 1, 'name search ' || j;
  j := nl.step('owner_a', format(q, a, '%', 'all', 'all', 'last_order', 50, 0, 'admin_ui'))::jsonb;
  assert jsonb_array_length(j->'customers') = 0, 'search is no pattern ' || j;
  j := nl.step('owner_a', format(q, a, null, 'all', 'all', 'last_order', 1, 1, 'admin_ui'))::jsonb;
  assert jsonb_array_length(j->'customers') = 1 and j->'customers'->0->>'name' = 'Gast Eins' and j->>'hasMore' = 'true', 'paging ' || j;
  j := nl.step('owner_b', format(q, 'c4000000-0000-4000-8000-00000000000b', null, 'all', 'all', 'last_order', 50, 0, 'admin_ui'))::jsonb;
  assert j->'counts' = '{"guests": 1, "accounts": 1, "customers": 2, "students": 0, "raffle": 0, "subscribed": 0}'
    and j->'customers'->0->>'name' = 'Anna in B' and (j->'customers'->0->>'revenueCents')::int = 5000 and j->'customers'->0->>'newsletter' is null, 'B ' || j;
  assert nl.step('owner_s', format(q, 'c4000000-0000-4000-8000-000000000005', null, 'all', 'all', 'last_order', 50, 0, 'admin_ui'))::jsonb->'customers' = '[]', 'suspended read';
  assert (select count(*) from public.tenant_data_access_events where tenant_id = a::uuid and action = 'customers.listed') = 10, 'reads logged';
  assert exists (select 1 from public.tenant_data_access_events where action = 'customers.listed' and source = 'ai' and actor_role = 'admin'
    and details = '{"kind": "all", "sort": "last_order", "limit": 50, "offset": 0, "search": false, "student": "all", "newsletter": "all"}'), 'read log details';
  assert not exists (select 1 from public.tenant_data_access_events where details::text ilike '%bert%' or details::text like '%0170%'), 'search term logged';
  raise notice 'PASS C-01 customer list: accounts and guest addresses of the restaurant, counted orders/revenue, consent; filters, search, sort, paging; logged; isolated';
end $$;

-- C-02 stable sort: guests with identical revenue/last_order still page in a fixed order (name / e-mail / id
-- tiebreaker), so offset pages never swap neighbours. Search "gast-" keeps only the three tied rows.
do $$ declare j1 jsonb; j2 jsonb; j3 jsonb; a constant text := 'c4000000-0000-4000-8000-00000000000a';
  q constant text := 'select public.list_customers_v1(%L,%L,%L,%L,%L,%s,%s,%L)::text';
  names text[]; begin
  insert into public.orders(tenant_id,customer_id,customer_name,customer_email,customer_phone,payment_method,payment_status,order_type,status,subtotal_cents,total_cents,created_at) values
   (a::uuid,null,'Gast Zebra','gast-z@example.invalid',null,'cash','paid','pickup','delivered',1100,1100,now()-interval '8 days'),
   (a::uuid,null,'Gast Yak','gast-y@example.invalid',null,'cash','paid','pickup','delivered',1100,1100,now()-interval '8 days'),
   (a::uuid,null,'Gast Xray','gast-x@example.invalid',null,'cash','paid','pickup','delivered',1100,1100,now()-interval '8 days');
  j1 := nl.step('owner_a', format(q, a, 'gast-', 'guest', 'all', 'revenue', 50, 0, 'ai'))::jsonb;
  assert jsonb_array_length(j1->'customers') = 3, 'tied guests ' || j1;
  names := (select array_agg(x->>'email' order by n) from jsonb_array_elements(j1->'customers') with ordinality e(x, n));
  assert names = array['gast-x@example.invalid','gast-y@example.invalid','gast-z@example.invalid'], 'tie order ' || array_to_string(names, ',');
  j2 := nl.step('owner_a', format(q, a, 'gast-', 'guest', 'all', 'revenue', 1, 0, 'ai'))::jsonb;
  j3 := nl.step('owner_a', format(q, a, 'gast-', 'guest', 'all', 'revenue', 1, 1, 'ai'))::jsonb;
  assert j2->'customers'->0->>'email' = names[1] and j3->'customers'->0->>'email' = names[2]
    and j2->>'hasMore' = 'true' and j3->>'hasMore' = 'true', 'stable pages ' || (j2->'customers'->0->>'email') || ' / ' || (j3->'customers'->0->>'email');
  assert (select array_agg(x->>'email' order by n) from jsonb_array_elements(
      (nl.step('owner_a', format(q, a, 'gast-', 'guest', 'all', 'revenue', 50, 0, 'ai'))::jsonb)->'customers') with ordinality e(x, n)) = names,
    'order drifted';
  raise notice 'PASS C-02 customer list stable sort: identical revenue ties break by name/e-mail; paging neighbours stay fixed';
end $$;

-- N-10 cycle timestamps in the AI/API response: after unsubscribe → re-subscribe → confirm, list and proof show
-- status=confirmed with unsubscribedAt null (and confirmedAt set); while pending after re-subscribe, unsubscribedAt
-- is already null so the response never claims a current unsubscribe.
do $$ declare r jsonb; j jsonb; a constant text := 'c4000000-0000-4000-8000-00000000000a'; sid uuid; begin
  perform nl.unlimit();
  r := nl.request(a, 'cycle@example.invalid');
  assert nl.confirm(r->>'token')->>'status' = 'confirmed', 'first confirm';
  assert nl.unsubscribe(r->>'unsubscribeToken')->>'status' = 'unsubscribed', 'unsubscribe';
  sid := (select id from public.newsletter_subscribers where email = 'cycle@example.invalid');
  assert (select unsubscribed_at is not null and status = 'unsubscribed' from public.newsletter_subscribers where id = sid), 'unsubscribed row';
  j := nl.step('owner_a', format('select public.get_newsletter_subscriber_v1(%L,%L,%L)::text', a, sid, 'ai'))::jsonb;
  assert j->'subscriber'->>'status' = 'unsubscribed' and j->'subscriber'->>'unsubscribedAt' is not null, 'AI while unsubscribed ' || j;
  r := nl.request(a, 'cycle@example.invalid', 'shop_form');
  assert r->>'status' = 'send', 're-subscribe ' || r;
  j := nl.step('admin_a', format('select public.list_newsletter_subscribers_v1(%L,%L,%L,50,0,%L)::text', a, 'pending', 'cycle@', 'ai'))::jsonb;
  assert jsonb_array_length(j->'subscribers') = 1 and j->'subscribers'->0->>'status' = 'pending'
    and j->'subscribers'->0->>'unsubscribedAt' is null and j->'subscribers'->0->>'confirmedAt' is not null,
    'AI pending after re-subscribe keeps confirmedAt, clears unsubscribedAt ' || (j->'subscribers'->0);
  assert nl.confirm(r->>'token')->>'status' = 'confirmed', 're-confirm';
  j := nl.step('owner_a', format('select public.list_newsletter_subscribers_v1(%L,%L,%L,50,0,%L)::text', a, 'confirmed', 'cycle@', 'api'))::jsonb;
  assert j->'subscribers'->0->>'status' = 'confirmed' and j->'subscribers'->0->>'unsubscribedAt' is null
    and j->'subscribers'->0->>'confirmedAt' is not null, 'API confirmed after cycle ' || (j->'subscribers'->0);
  j := nl.step('admin_a', format('select public.get_newsletter_subscriber_v1(%L,%L,%L)::text', a, sid, 'ai'))::jsonb;
  assert j->'subscriber'->>'status' = 'confirmed' and j->'subscriber'->>'unsubscribedAt' is null
    and j->'subscriber'->>'confirmedAt' is not null, 'AI proof after cycle ' || (j->'subscriber');
  raise notice 'PASS N-10 cycle timestamps: AI/API list and proof clear unsubscribedAt on re-subscribe and after confirm';
end $$;
