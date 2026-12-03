-- Usta in Belege, Stufe 2 (Briefe und Dokumente) checks: who may store Usta's reading of a letter; what it does to the
-- document (a letter or document, empty fields filled, never a Beleg for the bookkeeping, never a sensitive one); the
-- person's changes; a sent reply mail closes the letter; the feed's signals carry no content; the Vorführ-Modus hides
-- the content and refuses reading; the owner app's events take the kind letter_due.
\set ON_ERROR_STOP on

-- UL-01 The gate: owner and admin of A with Belege on; not the kitchen, not anon, not B's owner; B has Belege off.
do $$
declare reply jsonb := '{"kind":"reply","summary":"Das Gewerbeamt will einen Lageplan.","replyChannel":"letter","replyBody":"Sehr geehrte Damen und Herren"}'; v text;
begin
  v := ul.record(ul.kitchen(), 1, reply);
  assert v = 'ERR:42501:role_not_released', 'kitchen: '||v;
  v := ul.record(null, 1, reply);
  assert v like 'ERR:42501:%', 'anon: '||v;
  v := ul.record(ul.other(), 1, reply);
  assert v = 'ERR:42501:role_not_released', 'B''s owner on A: '||v;
  v := ul.record(ul.other(), 11, reply, 'b');
  assert v = 'ERR:42501:agent_off', 'B has Belege off: '||v;
  v := ul.run(ul.owner(), format($q$ insert into public.usta_letters(document_id, tenant_id, kind, summary) values (%L, %L, 'file', 'x') returning 1 $q$, ul.doc(1), ul.tenant('a')));
  assert v like 'ERR:42501:%', 'no direct write: '||v;
  assert (select count(*) from public.usta_letters) = 0, 'nothing stored';
  raise notice 'PASS UL-01 owner and admin with Belege on only; no direct writes';
end $$;

-- UL-02 A reading: the open Beleg becomes a letter with sender, date and category; the row holds the briefing; audited
-- without content; a second reading replaces it.
do $$
declare r jsonb; d record; a record;
begin
  r := ul.record(ul.owner(), 1, '{"kind":"reply","summary":"Das Gewerbeamt will bis 15.12. einen Lageplan.","proposal":"Lageplan schicken.",
    "deadline":"2026-12-15","letterDate":"2026-11-28","sender":"Gewerbeamt Beispielstadt","category":"Behörde","replyChannel":"letter",
    "replyTo":"Lageplan@Gewerbeamt.example","replySubject":"Aktenzeichen 32-1/2026","replyBody":"Sehr geehrte Damen und Herren,\n\nanbei der Lageplan."}')::jsonb;
  assert r->>'kind' = 'reply' and r->>'deadline' = '2026-12-15' and r->>'status' = 'open' and r->>'replyChannel' = 'letter', r::text;
  assert r->>'summary' like 'Das Gewerbeamt%' and r->>'replyTo' = 'lageplan@gewerbeamt.example' and r->>'masked' = 'false', r::text;
  select document_type, supplier_name, document_date, category, status into d from public.accounting_documents where id = ul.doc(1);
  assert d.document_type = 'letter' and d.supplier_name = 'Gewerbeamt Beispielstadt' and d.document_date = '2026-11-28' and d.category = 'Behörde'
    and d.status = 'review', 'the document: '||row_to_json(d)::text;
  select * into a from public.tenant_admin_audit_events where target = ul.doc(1)::text and action = 'document.letter_read';
  assert a.source = 'ai' and a.actor_user_id = ul.owner(), 'audited as the person with source ai';
  assert a.next::text not like '%Gewerbeamt%' and a.next::text not like '%Lageplan%', 'no content in the audit: '||a.next::text;
  assert (select read_by from public.usta_letters where document_id = ul.doc(1)) = ul.owner(), 'read by';
  -- Read again by the admin: replaced (still one row), fields the person set stay.
  update public.accounting_documents set category = 'Gewerbeamt' where id = ul.doc(1);
  r := ul.record(ul.admin(), 1, '{"kind":"file","summary":"Nur zur Kenntnis.","category":"Behörde","deadline":"2026-12-20"}')::jsonb;
  assert r->>'kind' = 'file' and r->>'replyBody' is null and r->>'replyChannel' is null and r->>'deadline' = '2026-12-20', r::text;
  assert (select count(*) from public.usta_letters where document_id = ul.doc(1)) = 1, 'one row';
  assert (select category from public.accounting_documents where id = ul.doc(1)) = 'Gewerbeamt', 'the person''s category stays';
  assert (select document_type from public.accounting_documents where id = ul.doc(1)) = 'letter', 'a letter stays a letter';
  -- The reading called it a document: filed as a document.
  r := ul.record(ul.owner(), 6, '{"kind":"file","summary":"Mietvertrag, Nachtrag 2027."}')::jsonb;
  assert (select document_type from public.accounting_documents where id = ul.doc(6)) = 'document', 'a document';
  raise notice 'PASS UL-02 a reading makes it a letter or document with empty fields filled; audited without content; replaced on a second reading';
end $$;

-- UL-03 Refused: a Beleg for the bookkeeping, a sensitive or rejected document, a malformed reading; a filed document
-- keeps its fields.
do $$
declare ok jsonb := '{"kind":"file","summary":"Kurz."}'; v text;
begin
  assert ul.record(ul.owner(), 2, ok) = 'ERR:22023:not_a_letter', 'an invoice';
  assert ul.record(ul.owner(), 3, ok) = 'ERR:55000:sensitive', 'sensitive';
  assert ul.record(ul.owner(), 5, ok) = 'ERR:22023:not_a_letter', 'rejected';
  assert ul.record(ul.owner(), 1, '{"kind":"file"}') = 'ERR:22023:invalid_letter', 'no summary';
  assert ul.record(ul.owner(), 1, '{"kind":"maybe","summary":"x"}') = 'ERR:22023:invalid_letter', 'kind';
  assert ul.record(ul.owner(), 1, '{"kind":"reply","summary":"x"}') = 'ERR:22023:invalid_letter', 'a reply needs a channel';
  assert ul.record(ul.owner(), 1, '{"kind":"file","summary":"x","deadline":"2026-02-30"}') = 'ERR:22023:invalid_letter', 'no such day';
  assert ul.record(ul.owner(), 1, '{"kind":"file","summary":"x","deadline":"2099-01-01"}') = 'ERR:22023:invalid_letter', 'years away';
  assert ul.record(ul.owner(), 1, '{"kind":"reply","summary":"x","replyChannel":"mail","replyTo":"kein mail"}') = 'ERR:22023:invalid_letter', 'address';
  assert ul.record(ul.owner(), 99, ok) = 'ERR:P0002:document_not_found', 'unknown document';
  v := ul.record(ul.owner(), 4, '{"kind":"file","summary":"Police 2027.","sender":"Andere AG","category":"Sonstiges","letterDate":"2026-11-01","deadline":"2026-12-31"}');
  assert (v::jsonb)->>'deadline' = '2026-12-31', v;
  assert (select row(supplier_name, document_date, category, document_type, status)::text from public.accounting_documents where id = ul.doc(4))
    = row('Versicherung Fiktiv AG', date '2026-10-01', 'Versicherung', 'document', 'approved')::text, 'a filed document keeps its fields';
  raise notice 'PASS UL-03 no Beleg, sensitive or rejected document, no malformed reading; a filed document keeps its fields';
end $$;

-- UL-04 The person's changes: deadline, done and open again, the reply text (a reply only), the mail draft of this
-- restaurant only; unknown fields refused; audited with the keys only.
do $$
declare v text; r jsonb; draft uuid; foreign_draft uuid;
begin
  perform ul.record(ul.owner(), 6, '{"kind":"reply","summary":"Der Vermieter fragt nach dem Termin.","replyChannel":"letter","replyBody":"Guten Tag"}');
  r := ul.set(ul.admin(), 6, '{"deadline":"2026-12-24"}')::jsonb;
  assert r->>'deadline' = '2026-12-24', r::text;
  r := ul.set(ul.owner(), 6, '{"deadline":null}')::jsonb;
  assert r->>'deadline' is null, r::text;
  assert ul.set(ul.owner(), 6, '{"deadline":"24.12.2026"}') = 'ERR:22023:invalid_fields', 'a date';
  r := ul.set(ul.owner(), 6, '{"status":"done"}')::jsonb;
  assert r->>'status' = 'done' and r->>'decidedAt' is not null, r::text;
  r := ul.set(ul.owner(), 6, '{"status":"open"}')::jsonb;
  assert r->>'status' = 'open' and r->>'decidedAt' is null, r::text;
  assert ul.set(ul.owner(), 6, '{"status":"answered"}') = 'ERR:22023:invalid_fields', 'answered only by a sent mail';
  r := ul.set(ul.owner(), 6, '{"replyBody":"Guten Tag,\n\nder Termin passt.","replySubject":"Ihr Schreiben"}')::jsonb;
  assert r->>'replyBody' like 'Guten Tag,%' and r->>'replySubject' = 'Ihr Schreiben', r::text;
  assert ul.set(ul.owner(), 1, '{"replyBody":"x"}') = 'ERR:22023:invalid_fields', 'a letter to file has no reply';
  assert ul.set(ul.owner(), 6, '{"summary":"x"}') = 'ERR:22023:invalid_fields', 'unknown field';
  assert ul.set(ul.kitchen(), 6, '{"status":"done"}') = 'ERR:42501:role_not_released', 'kitchen';
  assert ul.set(ul.owner(), 2, '{"status":"done"}') = 'ERR:P0002:not_found', 'no letter';
  insert into public.usta_mail_drafts(tenant_id, from_address, to_addresses, subject, body_text, source)
    values (ul.tenant('a'), 'info@briefe-a.example', '{vermieter@example.invalid}', 'Ihr Schreiben', 'Guten Tag', 'ai') returning id into draft;
  insert into public.usta_mail_drafts(tenant_id, from_address, to_addresses, subject, body_text, source)
    values (ul.tenant('b'), 'info@briefe-b.example', '{x@example.invalid}', 'Fremd', 'x', 'ai') returning id into foreign_draft;
  assert ul.set(ul.owner(), 6, jsonb_build_object('mailDraftId', foreign_draft)) = 'ERR:22023:invalid_fields', 'another restaurant''s draft';
  r := ul.set(ul.owner(), 6, jsonb_build_object('mailDraftId', draft))::jsonb;
  assert r->>'mailDraftId' = draft::text and r->>'replyChannel' = 'mail' and r->>'mailDraftStatus' = 'draft', r::text;
  assert (select next::text from public.tenant_admin_audit_events where action = 'usta_letter.update' order by created_at desc, id desc limit 1) not like '%Termin%',
    'the audit has no text';
  raise notice 'PASS UL-04 deadline, Erledigt, reply text and the restaurant''s own mail draft; nothing else';
end $$;

-- UL-05 The reply mail sent: the letter is answered; a draft discarded changes nothing.
do $$
declare draft uuid := (select mail_draft_id from public.usta_letters where document_id = ul.doc(6));
begin
  update public.usta_mail_drafts set status = 'discarded', discarded_at = now() where id = draft;
  assert (select status from public.usta_letters where document_id = ul.doc(6)) = 'open', 'discarded: still open';
  update public.usta_mail_drafts set status = 'sent', sent_at = now(), sent_by = ul.owner() where id = draft;
  assert (select status = 'answered' and decided_by = ul.owner() from public.usta_letters where document_id = ul.doc(6)), 'sent: answered';
  raise notice 'PASS UL-05 a sent reply mail answers its letter';
end $$;

-- UL-06 The feed's signals: service role only; open letters with an answer due or a deadline; no sender, no content.
do $$
declare v text; s jsonb;
begin
  v := ul.run(ul.owner(), format($q$ select public.usta_letter_signals_v1(%L)::text $q$, ul.tenant('a')));
  assert v like 'ERR:42501:%', 'not for the person: '||v;
  s := ul.run(null, format($q$ select public.usta_letter_signals_v1(%L)::text $q$, ul.tenant('a')), 'service_role')::jsonb;
  -- 1: file with a deadline (open); 4: file with a deadline; 6: answered (out).
  assert jsonb_array_length(s) = 2, s::text;
  assert (select string_agg(x->>'id', ',' order by x->>'deadline') from jsonb_array_elements(s) x) = ul.doc(1) || ',' || ul.doc(4), s::text;
  assert s::text not like '%Kenntnis%' and s::text not like '%Gewerbeamt Beispielstadt%' and s::text not like '%Versicherung Fiktiv%', 'no content: '||s::text;
  assert (s->0) ?& array['id','kind','category','deadline','readAt'] and not (s->0) ? 'summary', s::text;
  perform ul.set(ul.owner(), 4, '{"status":"done"}');
  update public.accounting_documents set status = 'rejected' where id = ul.doc(1);
  s := ul.run(null, format($q$ select public.usta_letter_signals_v1(%L)::text $q$, ul.tenant('a')), 'service_role')::jsonb;
  assert s = '[]'::jsonb, 'done and rejected are out: '||s::text;
  update public.accounting_documents set status = 'review' where id = ul.doc(1);
  raise notice 'PASS UL-06 signals for the feed: service role only, open letters with an answer or deadline, no content';
end $$;

-- UL-07 Belege and the card: the document carries the letter; RLS: owner and admin of A read the rows, nobody else.
do $$
declare r jsonb; v text;
begin
  r := ul.run(ul.owner(), format($q$ select public.get_accounting_document_v1(%L, %L)::text $q$, ul.tenant('a'), ul.doc(1)))::jsonb;
  assert r->'letter'->>'kind' = 'file' and r->'letter'->>'summary' = 'Nur zur Kenntnis.', r->'letter'::text;
  r := ul.run(ul.owner(), format($q$ select public.get_accounting_document_v1(%L, %L)::text $q$, ul.tenant('a'), ul.doc(2)))::jsonb;
  assert r ? 'letter' and r->'letter' = 'null'::jsonb, 'no letter: null';
  assert ul.run(ul.admin(), 'select count(*)::text from public.usta_letters') = '3', 'admin reads A''s';
  assert ul.run(ul.kitchen(), 'select count(*)::text from public.usta_letters') = '0', 'kitchen reads none';
  assert ul.run(ul.other(), 'select count(*)::text from public.usta_letters') = '0', 'B reads none';
  assert ul.run(null, 'select count(*)::text from public.usta_letters') like 'ERR:42501:%', 'anon';
  raise notice 'PASS UL-07 the document carries the letter; rows readable by owner and admin of the restaurant only';
end $$;

-- UL-08 The Vorführ-Modus: no reading stored, no reply text changed; the briefing hidden on the card.
do $$
declare r jsonb;
begin
  insert into public.tenant_demo_mode(tenant_id, is_enabled) values (ul.tenant('a'), true) on conflict (tenant_id) do update set is_enabled = true;
  assert ul.record(ul.owner(), 1, '{"kind":"file","summary":"x"}') = 'ERR:42501:demo_mode', 'no reading';
  assert ul.set(ul.owner(), 6, '{"replyBody":"x"}') = 'ERR:42501:demo_mode', 'no reply text';
  r := ul.run(ul.owner(), format($q$ select public.get_accounting_document_v1(%L, %L)::text $q$, ul.tenant('a'), ul.doc(6)))::jsonb;
  assert r->'letter'->>'masked' = 'true' and r->'letter'->>'summary' is null and r->'letter'->>'replyBody' is null and r->'letter'->>'replyTo' is null, r->'letter'::text;
  assert r->'letter'->>'status' = 'answered', 'kind and status stay';
  update public.tenant_demo_mode set is_enabled = false where tenant_id = ul.tenant('a');
  raise notice 'PASS UL-08 Vorführ-Modus: no reading, no reply text, the briefing hidden';
end $$;

-- UL-09 The owner app's events take letter_due; the kinds before it stay.
do $$
begin
  insert into public.usta_owner_events(tenant_id, kind, event_key, severity, title, reason, admin_view, occurred_at)
    values (ul.tenant('a'), 'letter_due', 'letter_due:' || ul.doc(1), 'warning', 'Frist aus Brief: 20.12.2026', 'Behörde · Frist 20.12.2026', 'documents', now()),
           (ul.tenant('a'), 'mail_new', 'mail_new:' || gen_random_uuid(), 'info', 'Neue E-Mail', 'Lieferant', 'mail', now()),
           (ul.tenant('a'), 'day_summary', 'day_summary:2026-12-03', 'info', 'Tagesabschluss', 'x', 'overview', now());
  begin
    insert into public.usta_owner_events(tenant_id, kind, event_key, severity, title, reason, admin_view, occurred_at)
      values (ul.tenant('a'), 'letter_new', 'letter_new:x', 'info', 'x', 'x', 'documents', now());
    assert false, 'an unknown kind';
  exception when check_violation then null;
  end;
  raise notice 'PASS UL-09 owner events: letter_due next to the earlier kinds';
end $$;

-- UL-10 Deleting the document deletes Usta's reading; deleting the draft unlinks it.
do $$
begin
  delete from public.usta_mail_drafts where id = (select mail_draft_id from public.usta_letters where document_id = ul.doc(6));
  assert (select mail_draft_id is null from public.usta_letters where document_id = ul.doc(6)), 'draft gone: unlinked';
  delete from public.accounting_documents where id = ul.doc(6);
  assert not exists (select 1 from public.usta_letters where document_id = ul.doc(6)), 'document gone: reading gone';
  raise notice 'PASS UL-10 the reading goes with its document';
end $$;
