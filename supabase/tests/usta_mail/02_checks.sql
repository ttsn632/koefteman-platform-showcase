-- Usta E-Mails checks (202612030231_usta_mail.sql, docs/USTA_MAIL.md). Synthetic data only.
\set ON_ERROR_STOP on

-- M-01 Default off, and the Data API: the four tables read-only (owners and admins of their own business), the service
-- RPCs and the operator's settings closed to every client.
do $$
declare a uuid := 'f4000000-0000-4000-8000-00000000000a'; v text; t text; f text;
begin
  assert (select count(*) from public.tenant_usta_areas where area = 'mail' and enabled) = 0, 'mail off everywhere';
  assert (select count(*) from public.tenant_usta_areas where area = 'mail') = (select count(*) from public.tenants), 'a row per business';
  assert (select label = 'E-Mails' and sort_order = 11 from public.usta_areas where area = 'mail'), 'area';
  assert (select string_agg(role::text || ':' || access, ',' order by role::text) from public.usta_role_matrix where area = 'mail') = 'admin:propose,owner:propose', 'matrix';
  foreach t in array array['usta_mail_addresses','tenant_mail_settings','usta_mail_messages','usta_mail_drafts'] loop
    assert has_table_privilege('authenticated', 'public.' || t, 'select') and not has_table_privilege('authenticated', 'public.' || t, 'insert')
      and not has_table_privilege('authenticated', 'public.' || t, 'update') and not has_table_privilege('authenticated', 'public.' || t, 'delete'), t || ' read-only';
    assert not has_table_privilege('anon', 'public.' || t, 'select'), t || ' anon';
  end loop;
  foreach f in array array['public.record_usta_mail_v1(uuid, jsonb, jsonb, jsonb)', 'public.usta_mail_route_v1(text)', 'public.purge_usta_mail_v1()',
    'public.finish_usta_mail_send_v1(uuid, uuid, boolean, text, text)', 'public.set_usta_mail_settings_v1(uuid, text[], text, text, text, text)',
    'public.usta_mail_draft_json(public.usta_mail_drafts)', 'public.usta_mail_demo_guard(uuid)'] loop
    assert not has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute'), f || ' closed to clients';
  end loop;
  foreach f in array array['public.usta_mail_overview_v1(uuid)', 'public.usta_mail_text_v1(uuid, uuid)', 'public.save_usta_mail_draft_v1(uuid, uuid, uuid, text[], text[], text, text, uuid[], text)',
    'public.discard_usta_mail_draft_v1(uuid, uuid, text)', 'public.claim_usta_mail_send_v1(uuid, uuid, text)', 'public.set_usta_mail_status_v1(uuid, uuid, boolean, text)'] loop
    assert has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute'), f || ' for signed-in people';
  end loop;
  v := um.as('owner_a', format($q$ select public.save_usta_mail_draft_v1(%L, null, null, '{x@kunde.example}', '{}', 'Hallo', 'Text', '{}', 'admin_ui')::text $q$, a));
  assert v = 'ERR:42501:agent_off', 'area off: no draft: ' || v;
  raise notice 'PASS M-01 area E-Mails off for every business; tables read-only for clients; service RPCs and settings closed';
end $$;

-- Switching on (operator): Usta and the area for A and C, Usta only for B; senders for A and B.
select public.set_kitchen_agent_v1(t, true, '{kitchen}', 'Betreiber, Test') from unnest(array['f4000000-0000-4000-8000-00000000000a',
  'f4000000-0000-4000-8000-00000000000b','f4000000-0000-4000-8000-00000000000c']::uuid[]) t;
select public.set_usta_area_v1(t, 'mail', true, null, 'Betreiber, Test') from unnest(array['f4000000-0000-4000-8000-00000000000a',
  'f4000000-0000-4000-8000-00000000000c']::uuid[]) t;

-- M-02 Settings (operator, audited; an address of another business refused) and the route of an address.
do $$
declare a uuid := 'f4000000-0000-4000-8000-00000000000a'; b uuid := 'f4000000-0000-4000-8000-00000000000b'; n int := (select count(*) from public.platform_audit_events);
  r jsonb; v text;
begin
  perform public.set_usta_mail_settings_v1(a, '{Info@UM-A.example, bestellung@um-a.example, @um-a.example}', 'Info@UM-A.example', 'UM A', 'Inhaber@Mail.example', 'Betreiber, Test');
  perform public.set_usta_mail_settings_v1(b, '{info@um-b.example}', 'info@um-b.example', null, null, 'Betreiber, Test');
  assert (select count(*) from public.platform_audit_events where action = 'usta.mail_settings_set') - 0 >= 2
     and (select count(*) from public.platform_audit_events) - n = 2, 'audited';
  assert (select from_address = 'info@um-a.example' and sent_copy_to = 'inhaber@mail.example' from public.tenant_mail_settings where tenant_id = a), 'lower case';
  begin
    perform public.set_usta_mail_settings_v1(b, '{info@um-a.example}', 'info@um-b.example', null, null, 'Betreiber, Test');
    assert false, 'taken address accepted';
  exception when unique_violation then null; end;
  begin
    perform public.set_usta_mail_settings_v1(b, '{info@um-b.example}', 'kein-absender', null, null, 'Betreiber, Test');
    assert false, 'invalid sender accepted';
  exception when invalid_parameter_value then null; end;
  assert (select array_agg(address order by address) from public.usta_mail_addresses where tenant_id = b) = '{info@um-b.example}', 'B unchanged';
  r := (um.as('service_role', $q$ select public.usta_mail_route_v1('BESTELLUNG@um-a.example ')::text $q$))::jsonb;
  assert r->>'tenantId' = a::text and (r->>'enabled')::boolean and r->>'fromAddress' = 'info@um-a.example' and r->>'businessName' = 'UM Restaurant A'
     and r->'ownAddresses' @> '["@um-a.example","info@um-a.example"]', 'exact address: ' || r::text;
  r := (um.as('service_role', $q$ select public.usta_mail_route_v1('jobs@um-a.example')::text $q$))::jsonb;
  assert r->>'tenantId' = a::text, 'catch-all: ' || r::text;
  r := (um.as('service_role', $q$ select public.usta_mail_route_v1('info@um-b.example')::text $q$))::jsonb;
  assert r->>'tenantId' = b::text and not (r->>'enabled')::boolean, 'B: area off: ' || r::text;
  v := um.as('service_role', $q$ select coalesce(public.usta_mail_route_v1('info@unbekannt.example')::text, 'none') $q$);
  assert v = 'none', 'unknown: ' || v;
  v := um.as('owner_a', $q$ select public.usta_mail_route_v1('info@um-a.example')::text $q$);
  assert v = 'ERR:42501', 'route closed to clients: ' || v;
  raise notice 'PASS M-02 settings operator-only and audited (taken address, bad sender refused); route exact before catch-all, off area, unknown';
end $$;

-- M-03 A received mail: once per Message-ID, its event (not for silent ones) and Usta's reply draft in the thread; an
-- event or draft that does not fit never costs the mail.
do $$
declare a uuid := 'f4000000-0000-4000-8000-00000000000a'; r jsonb; v text; m uuid;
begin
  r := (um.as('service_role', format($q$ select public.record_usta_mail_v1(%L, %L::jsonb, %L::jsonb, %L::jsonb)::text $q$, a,
    um.mail('m1')::text, '{"title":"Neue E-Mail: Lieferant","reason":"Fragt nach dem Liefertag.","severity":"info"}', '{"subject":"Re: Lieferung Freitag","body":"Freitag passt."}')))::jsonb;
  m := (r->>'id')::uuid;
  assert not (r->>'duplicate')::boolean and r->'skipped' = '[]'::jsonb, 'recorded: ' || r::text;
  assert (select kind = 'mail_new' and admin_view = 'mail' and status = 'open' and title = 'Neue E-Mail: Lieferant' from public.usta_owner_events
    where tenant_id = a and event_key = 'mail_new:' || m), 'event';
  assert (select source = 'ai' and status = 'draft' and to_addresses = '{bestellung@lieferant.example}' and from_address = 'info@um-a.example'
      and in_reply_to = '<m1@lieferant.example>' and references_header = '<alt@lieferant.example> <m1@lieferant.example>' and subject = 'Re: Lieferung Freitag'
    from public.usta_mail_drafts where mail_id = m), 'reply draft in the thread';
  r := (um.as('service_role', format($q$ select public.record_usta_mail_v1(%L, %L::jsonb, '{"title":"x","reason":"y"}'::jsonb, '{"subject":"Re","body":"b"}'::jsonb)::text $q$, a, um.mail('m1')::text)))::jsonb;
  assert (r->>'duplicate')::boolean and (r->>'id')::uuid = m, 'redelivery: ' || r::text;
  assert (select count(*) from public.usta_mail_drafts where mail_id = m) = 1 and (select count(*) from public.usta_owner_events where tenant_id = a and kind = 'mail_new') = 1, 'nothing added';
  -- A newsletter: stored silently, no event.
  r := (um.as('service_role', format($q$ select public.record_usta_mail_v1(%L, %L::jsonb, '{"title":"Neue E-Mail","reason":"Werbung"}'::jsonb, null)::text $q$, a,
    um.mail('n1', '{"category":"newsletter","analysis":"bulk","silent":true,"text":null,"summary":null}')::text)))::jsonb;
  assert (select silent and category = 'newsletter' from public.usta_mail_messages where id = (r->>'id')::uuid), 'silent stored';
  assert not exists (select 1 from public.usta_owner_events where event_key = 'mail_new:' || (r->>'id')), 'no event for a newsletter';
  -- A reply to an address that is not one, and an event too long: the mail stays.
  r := (um.as('service_role', format($q$ select public.record_usta_mail_v1(%L, %L::jsonb, %L::jsonb, '{"subject":"Re: x","body":"y"}'::jsonb)::text $q$, a,
    um.mail('b1', '{"from":"kein adressat","replyTo":null}')::text, jsonb_build_object('title', null, 'reason', 'r')::text)))::jsonb;
  assert r->'skipped' = '["event", "reply"]'::jsonb and exists (select 1 from public.usta_mail_messages where id = (r->>'id')::uuid), 'extras skipped, mail kept: ' || r::text;
  v := um.as('service_role', format($q$ select public.record_usta_mail_v1(%L, %L::jsonb)::text $q$, a, um.mail('x1', '{"category":"werbung"}')::text));
  assert v = 'ERR:22023:invalid_input', 'unknown category: ' || v;
  v := um.as('service_role', format($q$ select public.record_usta_mail_v1(%L, %L::jsonb)::text $q$, a, um.mail('x2', '{"date":"gestern"}')::text));
  assert v = 'ERR:22023:invalid_input', 'bad date: ' || v;
  v := um.as('owner_a', format($q$ select public.record_usta_mail_v1(%L, %L::jsonb)::text $q$, a, um.mail('x3')::text));
  assert v = 'ERR:42501', 'record closed to clients: ' || v;
  raise notice 'PASS M-03 mail recorded once with event and reply draft in the thread; newsletter silent; extras never cost the mail; bad input refused';
end $$;

-- M-04 Drafts: owners and admins with the area on; recipients, subject, text, Belege of the business only (at most 5,
-- 10 MB together); a reply in the thread of its mail; a sender is needed; audited.
do $$
declare a uuid := 'f4000000-0000-4000-8000-00000000000a'; b uuid := 'f4000000-0000-4000-8000-00000000000b'; c uuid := 'f4000000-0000-4000-8000-00000000000c';
  m uuid := (select id from public.usta_mail_messages where message_id = '<m1@lieferant.example>'); v text; d jsonb; n int := (select count(*) from public.tenant_admin_audit_events);
  call text;
begin
  call := format($q$ select public.save_usta_mail_draft_v1(%L, null, null, '{Events@Firma.example, events@firma.example}', '{chef@firma.example, events@firma.example}', ' Catering 12.12. ', 'Guten Tag, …', '{f4000000-0000-4000-8000-000000000501}', 'admin_ui')::text $q$, a);
  d := (um.as('owner_a', call))::jsonb;
  assert d->'to' = '["events@firma.example"]' and d->'cc' = '["chef@firma.example"]' and d->>'subject' = 'Catering 12.12.' and d->>'status' = 'draft'
     and d->>'from' = 'info@um-a.example' and d->>'fromName' = 'UM A' and d->>'sentCopyTo' = 'inhaber@mail.example' and not (d->>'inReplyTo')::boolean
     and d->'attachments' = '[{"fileName": "Angebot Catering.pdf", "mimeType": "application/pdf", "sizeBytes": 2097152, "documentId": "f4000000-0000-4000-8000-000000000501"}]', 'new draft: ' || d::text;
  assert (select count(*) from public.tenant_admin_audit_events where action = 'usta_mail.draft') = 1 and (select count(*) from public.tenant_admin_audit_events) - n = 1, 'audited';
  assert um.as('admin_a', call) not like 'ERR:%', 'admin drafts';
  foreach v in array array['staff_a','kitchen_a','cashier_a'] loop
    assert um.as(v, call) = 'ERR:42501:role_not_released', v || ' drafts no mail';
  end loop;
  assert um.as('owner_b', call) = 'ERR:42501:role_not_released', 'another business';
  assert um.as('owner_b', format($q$ select public.save_usta_mail_draft_v1(%L, null, null, '{x@kunde.example}', '{}', 'a', 'b', '{}', 'admin_ui')::text $q$, b)) = 'ERR:42501:agent_off', 'B: area off';
  assert um.as('owner_c', format($q$ select public.save_usta_mail_draft_v1(%L, null, null, '{x@kunde.example}', '{}', 'a', 'b', '{}', 'admin_ui')::text $q$, c)) = 'ERR:55000:mail_not_configured', 'C: no sender';
  assert um.as('anon', call) like 'ERR:42501%', 'anon';
  -- Input.
  assert um.as('owner_a', format($q$ select public.save_usta_mail_draft_v1(%L, null, null, '{"Max <max@kunde.example>"}', '{}', 'a', 'b', '{}', 'admin_ui')::text $q$, a)) = 'ERR:22023:invalid_recipients', 'name in address';
  assert um.as('owner_a', format($q$ select public.save_usta_mail_draft_v1(%L, null, null, '{}', '{}', 'a', 'b', '{}', 'admin_ui')::text $q$, a)) = 'ERR:22023:invalid_recipients', 'no recipient';
  assert um.as('owner_a', format($q$ select public.save_usta_mail_draft_v1(%L, null, null, %L, '{}', 'a', 'b', '{}', 'admin_ui')::text $q$, a,
    (select array_agg('k' || i || '@kunde.example') from generate_series(1, 11) i))) = 'ERR:22023:invalid_recipients', '11 recipients';
  assert um.as('owner_a', format($q$ select public.save_usta_mail_draft_v1(%L, null, null, '{x@kunde.example}', '{}', E'a\nBcc: y@evil.example', 'b', '{}', 'admin_ui')::text $q$, a)) = 'ERR:22023:invalid_subject', 'header injection';
  assert um.as('owner_a', format($q$ select public.save_usta_mail_draft_v1(%L, null, null, '{x@kunde.example}', '{}', 'a', '  ', '{}', 'admin_ui')::text $q$, a)) = 'ERR:22023:invalid_body', 'empty text';
  assert um.as('owner_a', format($q$ select public.save_usta_mail_draft_v1(%L, null, null, '{x@kunde.example}', '{}', 'a', 'b', '{f4000000-0000-4000-8000-000000000511}', 'admin_ui')::text $q$, a)) = 'ERR:22023:invalid_attachment', 'Beleg of another business';
  assert um.as('owner_a', format($q$ select public.save_usta_mail_draft_v1(%L, null, null, '{x@kunde.example}', '{}', 'a', 'b', '{f4000000-0000-4000-8000-000000000501,f4000000-0000-4000-8000-000000000502}', 'admin_ui')::text $q$, a)) = 'ERR:22023:attachments_too_large', '11 MB';
  assert um.as('owner_a', format($q$ select public.save_usta_mail_draft_v1(%L, null, null, '{x@kunde.example}', '{}', 'a', 'b', '{}', 'kasse')::text $q$, a)) = 'ERR:22023:invalid_source', 'source';
  -- A reply by the person: in the mail's thread.
  d := (um.as('owner_a', format($q$ select public.save_usta_mail_draft_v1(%L, null, %L, '{bestellung@lieferant.example}', '{}', 'Re: Lieferung Freitag', 'Passt.', '{}', 'admin_ui')::text $q$, a, m)))::jsonb;
  assert (d->>'inReplyTo')::boolean and (select in_reply_to = '<m1@lieferant.example>' from public.usta_mail_drafts where id = (d->>'id')::uuid), 'reply: ' || d::text;
  assert um.as('owner_a', format($q$ select public.save_usta_mail_draft_v1(%L, null, %L, '{x@kunde.example}', '{}', 'a', 'b', '{}', 'admin_ui')::text $q$, a, gen_random_uuid())) = 'ERR:P0002:not_found', 'unknown mail';
  -- Changing Usta's draft ("Bearbeiten").
  d := (um.as('admin_a', format($q$ select public.save_usta_mail_draft_v1(%L, %L, null, '{bestellung@lieferant.example}', '{}', 'Re: Lieferung Freitag', 'Freitag ab 10 Uhr passt.', '{}', 'admin_ui')::text $q$,
    a, (select id from public.usta_mail_drafts where mail_id = m and source = 'ai'))))::jsonb;
  assert d->>'body' = 'Freitag ab 10 Uhr passt.' and d->>'source' = 'ai' and (d->>'inReplyTo')::boolean, 'edited, still the reply: ' || d::text;
  assert not exists (select 1 from public.usta_mail_drafts where tenant_id <> a), 'only A has drafts';
  raise notice 'PASS M-04 drafts by owners and admins with the area on only; recipients, subject, text, attachments checked; replies in the thread; audited';
end $$;

-- M-05 "Senden": never for the source ai; claimed once; the outcome by the service role only; a sent reply closes its
-- mail and event; a failed one may be corrected and sent again; an unconfirmed or stale one keeps its attempt.
do $$
declare a uuid := 'f4000000-0000-4000-8000-00000000000a'; m uuid := (select id from public.usta_mail_messages where message_id = '<m1@lieferant.example>');
  d uuid := (select id from public.usta_mail_drafts where mail_id = m and source = 'ai'); n uuid := (select id from public.usta_mail_drafts where subject = 'Catering 12.12.' order by created_at limit 1);
  r jsonb; v text;
begin
  assert um.as('owner_a', format($q$ select public.claim_usta_mail_send_v1(%L, %L, 'ai')::text $q$, a, d)) = 'ERR:42501:confirm_required', 'Usta never sends';
  assert um.as('service_role', format($q$ select public.claim_usta_mail_send_v1(%L, %L, 'ai')::text $q$, a, d)) = 'ERR:42501:confirm_required', 'not the service role with ai';
  assert um.as('staff_a', format($q$ select public.claim_usta_mail_send_v1(%L, %L, 'admin_ui')::text $q$, a, d)) = 'ERR:42501:role_not_released', 'staff';
  r := (um.as('owner_a', format($q$ select public.claim_usta_mail_send_v1(%L, %L, 'admin_ui')::text $q$, a, d)))::jsonb;
  assert r->>'status' = 'sending' and (r->>'attempt')::int = 1 and r->>'bcc' = 'inhaber@mail.example' and r->>'inReplyTo' = '<m1@lieferant.example>'
     and r->>'references' = '<alt@lieferant.example> <m1@lieferant.example>' and r->'files' = '[]'::jsonb, 'claimed: ' || r::text;
  assert um.as('admin_a', format($q$ select public.claim_usta_mail_send_v1(%L, %L, 'admin_ui')::text $q$, a, d)) = 'ERR:55000:send_pending', 'no double send';
  assert um.as('owner_a', format($q$ select public.save_usta_mail_draft_v1(%L, %L, null, '{x@kunde.example}', '{}', 'a', 'b', '{}', 'admin_ui')::text $q$, a, d)) = 'ERR:55000:invalid_status', 'no change while sending';
  assert um.as('owner_a', format($q$ select public.finish_usta_mail_send_v1(%L, %L, true, 're_1', null)::text $q$, a, d)) = 'ERR:42501', 'outcome by the service role only';
  r := (um.as('service_role', format($q$ select public.finish_usta_mail_send_v1(%L, %L, true, 're_1', null)::text $q$, a, d)))::jsonb;
  assert r->>'status' = 'sent' and r->>'sentAt' is not null, 'sent: ' || r::text;
  assert (select status = 'done' from public.usta_mail_messages where id = m) and (select status = 'done' from public.usta_owner_events where event_key = 'mail_new:' || m), 'reply closes mail and event';
  assert um.as('owner_a', format($q$ select public.claim_usta_mail_send_v1(%L, %L, 'admin_ui')::text $q$, a, d)) = 'ERR:55000:already_sent', 'once';
  assert um.as('owner_a', format($q$ select public.discard_usta_mail_draft_v1(%L, %L)::text $q$, a, d)) = 'ERR:55000:invalid_status', 'a sent mail is not discarded';
  assert um.as('service_role', format($q$ select public.finish_usta_mail_send_v1(%L, %L, false, null, 'x')::text $q$, a, d)) = 'ERR:55000:invalid_status', 'a sent mail stays sent';
  -- Refused by the mail service: corrected and sent again (a new attempt).
  r := (um.as('owner_a', format($q$ select public.claim_usta_mail_send_v1(%L, %L, 'admin_ui')::text $q$, a, n)))::jsonb;
  assert r->'files' = '[{"path": "f4000000-0000-4000-8000-00000000000a/f4000000-0000-4000-8000-000000000501.pdf", "fileName": "Angebot Catering.pdf", "mimeType": "application/pdf", "documentId": "f4000000-0000-4000-8000-000000000501"}]', 'files: ' || r::text;
  r := (um.as('service_role', format($q$ select public.finish_usta_mail_send_v1(%L, %L, false, null, 'provider_rejected')::text $q$, a, n)))::jsonb;
  assert r->>'status' = 'failed' and r->>'errorCode' = 'provider_rejected', 'failed: ' || r::text;
  r := (um.as('owner_a', format($q$ select public.claim_usta_mail_send_v1(%L, %L, 'admin_ui')::text $q$, a, n)))::jsonb;
  assert (r->>'attempt')::int = 2, 'new attempt after a refusal: ' || r::text;
  -- Not confirmed (timeout): the same attempt, so the same idempotency key.
  perform um.as('service_role', format($q$ select public.finish_usta_mail_send_v1(%L, %L, false, null, 'send_unconfirmed')::text $q$, a, n));
  -- It may have left: no change (a changed mail would get a new attempt and could be sent twice).
  assert um.as('owner_a', format($q$ select public.save_usta_mail_draft_v1(%L, %L, null, '{x@kunde.example}', '{}', 'a', 'b', '{}', 'admin_ui')::text $q$, a, n)) = 'ERR:55000:send_unconfirmed', 'no change while unconfirmed';
  assert (select status = 'failed' and error_code = 'send_unconfirmed' and attempt = 2 from public.usta_mail_drafts where id = n), 'unchanged';
  r :=(um.as('owner_a', format($q$ select public.claim_usta_mail_send_v1(%L, %L, 'admin_ui')::text $q$, a, n)))::jsonb;
  assert (r->>'attempt')::int = 2, 'same attempt after an unconfirmed send: ' || r::text;
  -- Stuck in sending for 10 minutes (the Worker stopped): claimed again with the same attempt.
  update public.usta_mail_drafts set sending_at = now() - interval '11 minutes' where id = n;
  r := (um.as('admin_a', format($q$ select public.claim_usta_mail_send_v1(%L, %L, 'admin_ui')::text $q$, a, n)))::jsonb;
  assert (r->>'attempt')::int = 2 and r->>'status' = 'sending', 'stale claimed again: ' || r::text;
  perform um.as('service_role', format($q$ select public.finish_usta_mail_send_v1(%L, %L, true, 're_2', null)::text $q$, a, n));
  assert (select count(*) from public.tenant_admin_audit_events where action = 'usta_mail.send') = 5, 'each claim audited';
  raise notice 'PASS M-05 Senden never for ai; claimed once; outcome by the service role; reply closes mail and event; retries keep or advance the attempt';
end $$;

-- M-06 Overview and text for owners and admins (enabled only with the area on); "Erledigt" and "Verwerfen" audited.
do $$
declare a uuid := 'f4000000-0000-4000-8000-00000000000a'; b uuid := 'f4000000-0000-4000-8000-00000000000b';
  m uuid := (select id from public.usta_mail_messages where message_id = '<m1@lieferant.example>'); r jsonb; v text; d uuid;
begin
  r := (um.as('admin_a', format($q$ select public.usta_mail_overview_v1(%L)::text $q$, a)))::jsonb;
  assert (r->>'enabled')::boolean and r->'settings'->>'fromAddress' = 'info@um-a.example' and jsonb_array_length(r->'mails') = 3
     and jsonb_array_length(r->'log') = 2 and not (r->'log'->0 ? 'body') and r->'mails'->0 ? 'summary' and not (r->'mails'->0 ? 'text'), 'overview: ' || r::text;
  assert um.as('staff_a', format($q$ select public.usta_mail_overview_v1(%L)::text $q$, a)) = 'ERR:42501', 'staff';
  r := (um.as('owner_b', format($q$ select public.usta_mail_overview_v1(%L)::text $q$, b)))::jsonb;
  assert not (r->>'enabled')::boolean, 'B off';
  r := (um.as('owner_a', format($q$ select public.usta_mail_text_v1(%L, %L)::text $q$, a, m)))::jsonb;
  assert r->>'text' = 'Wann dürfen wir liefern?', 'text';
  assert um.as('owner_b', format($q$ select public.usta_mail_text_v1(%L, %L)::text $q$, a, m)) = 'ERR:42501:role_not_released', 'other business';
  assert um.as('owner_b', format($q$ select count(*)::text from public.usta_mail_messages $q$)) = '0', 'RLS: B sees none of A';
  assert um.as('staff_a', format($q$ select count(*)::text from public.usta_mail_drafts $q$)) = '0', 'RLS: staff sees no drafts';
  assert um.as('owner_a', format($q$ select count(*)::text from public.usta_mail_messages $q$)) = '3', 'RLS: owner reads';
  v := um.as('owner_a', format($q$ select public.set_usta_mail_status_v1(%L, %L, false) $q$, a, m));
  assert v = 'open' and (select status = 'open' from public.usta_owner_events where event_key = 'mail_new:' || m), 'reopened with its event';
  v := um.as('admin_a', format($q$ select public.set_usta_mail_status_v1(%L, %L, true) $q$, a, m));
  assert v = 'done' and (select status = 'done' from public.usta_owner_events where event_key = 'mail_new:' || m), 'done with its event';
  assert (select count(*) from public.tenant_admin_audit_events where action in ('usta_mail.done','usta_mail.reopen')) = 2, 'audited';
  d := (select id from public.usta_mail_drafts where subject = 'Catering 12.12.' and status = 'draft' limit 1);
  r := (um.as('owner_a', format($q$ select public.discard_usta_mail_draft_v1(%L, %L)::text $q$, a, d)))::jsonb;
  assert r->>'status' = 'discarded' and (select count(*) from public.tenant_admin_audit_events where action = 'usta_mail.discard') = 1, 'discarded';
  assert um.as('owner_a', format($q$ select public.claim_usta_mail_send_v1(%L, %L, 'admin_ui')::text $q$, a, d)) = 'ERR:55000:invalid_status', 'discarded is never sent';
  raise notice 'PASS M-06 overview and text for owners and admins only (RLS per business); Erledigt with its event and Verwerfen audited';
end $$;

-- M-07 Retention: texts after 30 days, discarded drafts after 30 days, received mails after 180 days; open drafts keep
-- their text.
do $$
declare a uuid := 'f4000000-0000-4000-8000-00000000000a'; m uuid := (select id from public.usta_mail_messages where message_id = '<m1@lieferant.example>'); r jsonb;
begin
  update public.usta_mail_messages set received_at = now() - interval '31 days' where id = m;
  update public.usta_mail_drafts set sent_at = now() - interval '31 days' where mail_id = m and status = 'sent';
  update public.usta_mail_drafts set discarded_at = now() - interval '31 days' where status = 'discarded';
  update public.usta_mail_messages set received_at = now() - interval '181 days' where message_id = '<n1@lieferant.example>';
  r := (um.as('service_role', $q$ select public.purge_usta_mail_v1()::text $q$))::jsonb;
  assert (select body_text is null and body_purged_at is not null from public.usta_mail_messages where id = m), 'text purged';
  assert (select body_text is null from public.usta_mail_drafts where mail_id = m and status = 'sent'), 'sent text purged';
  assert not exists (select 1 from public.usta_mail_drafts where status = 'discarded'), 'discarded gone';
  assert not exists (select 1 from public.usta_mail_messages where message_id = '<n1@lieferant.example>'), 'old mail gone';
  assert (select count(*) from public.usta_mail_drafts where status = 'draft' and body_text is not null) >= 1, 'open drafts keep their text';
  assert (r->>'mails')::int = 1 and (r->>'drafts')::int >= 1, 'counts: ' || r::text;
  assert um.as('owner_a', $q$ select public.purge_usta_mail_v1()::text $q$) = 'ERR:42501', 'purge closed to clients';
  raise notice 'PASS M-07 purge: texts after 30 days, discarded drafts after 30 days, mails after 180 days; open drafts kept';
end $$;

-- M-08 Vorführ-Modus: the overview and every draft card masked (addresses, names, subjects, summaries, texts, file
-- names); the text of a mail, drafting, changing, discarding and sending refused (demo_mode); nothing stored changes;
-- switched off, everything is visible again.
do $$
declare a uuid := 'f4000000-0000-4000-8000-00000000000a'; m uuid; d uuid; r jsonb; t text; n bigint;
  overview text := format($q$ select public.usta_mail_overview_v1(%L)::text $q$, 'f4000000-0000-4000-8000-00000000000a');
begin
  perform um.as('service_role', format($q$ select public.record_usta_mail_v1(%L, %L::jsonb)::text $q$, a,
    um.mail('demo1', '{"attachmentNames": ["Angebot Fiktiv.pdf"]}')::text));
  m := (select id from public.usta_mail_messages where message_id = '<demo1@lieferant.example>');
  d := (select id from public.usta_mail_drafts where tenant_id = a and status = 'draft' and body_text is not null order by updated_at desc limit 1);
  update public.usta_mail_drafts set attachments = '[{"documentId": "f4000000-0000-4000-8000-000000000501", "fileName": "Angebot Catering.pdf", "mimeType": "application/pdf", "sizeBytes": 2097152}]' where id = d;
  n := (select count(*) from public.usta_mail_drafts);
  insert into public.tenant_demo_mode(tenant_id, is_enabled) values (a, true) on conflict (tenant_id) do update set is_enabled = true;
  r := (um.as('owner_a', overview))::jsonb;
  t := r::text;
  assert (r->>'masked')::boolean and (r->>'enabled')::boolean, 'masked: ' || t;
  assert t not like '%lieferant.example%' and t not like '%kunde.example%' and t not like '%firma.example%' and t not like '%Lieferant Fiktiv%'
     and t not like '%Lieferung Freitag%' and t not like '%Catering%' and t not like '%Fragt nach%' and t not like '%Angebot Fiktiv%', 'nothing real: ' || t;
  assert (select bool_and(x->>'from' = '***@***' and x->>'subject' = 'Betreff ausgeblendet' and x->'attachmentNames' = '[]'::jsonb
      and coalesce(x->>'fromName', 'L***') ~ '^.\*\*\*$' and coalesce(x->>'summary', 'Zusammenfassung ausgeblendet') = 'Zusammenfassung ausgeblendet')
    from jsonb_array_elements(r->'mails') x), 'mails masked: ' || t;
  assert (select bool_and(x->'body' = 'null'::jsonb and x->>'subject' = 'Betreff ausgeblendet' and (x->>'masked')::boolean
      and not exists (select 1 from jsonb_array_elements_text(x->'to') y where y <> '***@***'))
    from jsonb_array_elements(r->'drafts') x), 'drafts masked: ' || t;
  assert (select x->'attachments'->0->>'fileName' = 'Anhang ausgeblendet' from jsonb_array_elements(r->'drafts') x where x->>'id' = d::text), 'file name hidden';
  assert um.as('owner_a', format($q$ select public.usta_mail_text_v1(%L, %L)::text $q$, a, m)) = 'ERR:42501:demo_mode', 'no text';
  assert um.as('owner_a', format($q$ select public.save_usta_mail_draft_v1(%L, null, null, '{x@kunde.example}', '{}', 'a', 'b', '{}', 'ai')::text $q$, a)) = 'ERR:42501:demo_mode', 'no new draft';
  assert um.as('admin_a', format($q$ select public.save_usta_mail_draft_v1(%L, %L, null, '{***@***}', '{}', 'Betreff ausgeblendet', 'b', '{}', 'admin_ui')::text $q$, a, d)) = 'ERR:42501:demo_mode', 'masked values never saved';
  assert um.as('owner_a', format($q$ select public.discard_usta_mail_draft_v1(%L, %L)::text $q$, a, d)) = 'ERR:42501:demo_mode', 'no discard';
  assert um.as('owner_a', format($q$ select public.claim_usta_mail_send_v1(%L, %L, 'admin_ui')::text $q$, a, d)) = 'ERR:42501:demo_mode', 'nothing sent';
  assert (select count(*) from public.usta_mail_drafts) = n and (select status = 'draft' and body_text is not null and to_addresses[1] <> '***@***' from public.usta_mail_drafts where id = d), 'nothing changed';
  assert (select (public.usta_mail_draft_json(x)->>'masked')::boolean from public.usta_mail_drafts x where x.id = d), 'the card itself masked';
  update public.tenant_demo_mode set is_enabled = false where tenant_id = a;
  r := (um.as('owner_a', overview))::jsonb;
  assert not (r->>'masked')::boolean and r::text like '%lieferant.example%' and r::text like '%Angebot Fiktiv%', 'visible again';
  assert (um.as('owner_a', format($q$ select public.usta_mail_text_v1(%L, %L)::text $q$, a, m)))::jsonb->>'text' = 'Wann dürfen wir liefern?', 'text again';
  raise notice 'PASS M-08 Vorführ-Modus: overview and draft cards masked; text, drafting, changing, discarding and sending refused; off: visible again';
end $$;
