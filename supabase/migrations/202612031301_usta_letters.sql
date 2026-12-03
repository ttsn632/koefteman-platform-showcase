-- Usta in Belege, Stufe 2: Briefe und Dokumente im Chat (docs/USTA_BELEGE.md "Briefe und Dokumente"). Owner's decision
-- of 03.12.2026: "ich will sie im usta chat fotografieren, danach muss usta sie auslesen wie geplant und in belege
-- richtig ordnen und an lexware schicken oder abheften wenn es dokumente sind oder muss es beantworten und davor mich
-- briefen was er machen will."
--
-- A photo (or several pages) attached in Usta's chat is filed and read as before (202612022101: the upload path of
-- Belege, the receipt AI behind DOCUMENT_AI_PROVIDER). When the reading says it is a letter or another document (or the
-- person says so on the card), the Worker gives its recognized text, pseudonymised, to Usta's model, which briefs the
-- owner: what it says, the deadline, what Usta proposes, and, when it needs an answer, a reply draft. Nothing is sent
-- and nothing is filed by Usta alone: filing is the person's "Ablegen" (approve_accounting_document_v1 as before), a
-- reply by mail is a draft of Usta's mail (save_usta_mail_draft_v1, sent only by the person's "Senden"), a reply by post
-- is a text and a PDF the owner sends.
--
-- 1. usta_letters: Usta's reading of one letter or document (one row per document): file it or answer it, the short
--    summary, the deadline, Usta's proposal and the reply (channel, address, subject, text, the mail draft). Owners and
--    admins read it (RLS); it is written only through the RPCs below, under the person's own login.
-- 2. record_usta_letter_v1: what Usta read, stored by the Worker under the person's login (area documents, propose).
--    The document becomes a letter or document (the kind Usta found) and gets the sender, date and category where
--    nobody filled them in yet; a sensitive document, a receipt kind, an e-invoice or a rejected one is refused.
-- 3. set_usta_letter_v1: the person's changes (deadline, "Erledigt" / open again, the reply text, the linked mail draft).
-- 4. A reply mail that is sent closes its letter (trigger on usta_mail_drafts: status answered).
-- 5. usta_letter_signals_v1 (service role): open letters that need an answer or have a deadline, for the owner app's
--    feed (apps/admin/src/ustaEvents.ts, kind letter_due: no sender, no text). usta_owner_events gets the kind.
-- 6. accounting_document_json (same signature and rights) carries the letter, so Belege and the chat's card show the
--    deadline and Usta's summary; in the Vorführ-Modus the summary, proposal, address and reply are hidden.
-- AI usage stays the feature agent.belege (202612022101): record_ai_usage_v1 and its feature check are not touched.
-- Explicit grants on every new or replaced object (docs/DATA_API_GRANTS.md).

-- ---------------------------------------------------------------------------------------------
-- Usta's reading of a letter
-- ---------------------------------------------------------------------------------------------
create table public.usta_letters (
  document_id uuid primary key references public.accounting_documents(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  -- file: only to be filed (with its deadline, if any); reply: it needs an answer of the business.
  kind text not null check (kind in ('file','reply')),
  summary text not null check (length(summary) between 1 and 600),
  proposal text check (proposal is null or length(proposal) <= 600),
  deadline date check (deadline is null or deadline between date '2000-01-01' and date '2100-01-01'),
  -- The reply: by mail (a draft of Usta's mail, mail_draft_id) or by post (the text, a PDF for the owner).
  reply_channel text check (reply_channel is null or reply_channel in ('mail','letter')),
  reply_to text check (reply_to is null or length(reply_to) <= 254),
  reply_subject text check (reply_subject is null or length(reply_subject) <= 300),
  reply_body text check (reply_body is null or length(reply_body) <= 20000),
  mail_draft_id uuid references public.usta_mail_drafts(id) on delete set null,
  -- open: to do; answered: the reply mail went out; done: the person said "Erledigt".
  status text not null default 'open' check (status in ('open','answered','done')),
  read_by uuid references auth.users(id) on delete set null,
  read_at timestamptz not null default now(),
  decided_by uuid references auth.users(id) on delete set null,
  decided_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint usta_letters_reply check (kind = 'reply' or (reply_channel is null and reply_body is null and mail_draft_id is null))
);
create index usta_letters_open_idx on public.usta_letters (tenant_id, status, deadline);
create index usta_letters_draft_idx on public.usta_letters (mail_draft_id) where mail_draft_id is not null;
alter table public.usta_letters enable row level security;
revoke all on table public.usta_letters from public, anon, authenticated, service_role;
grant select on table public.usta_letters to authenticated;
grant select, insert, update, delete on table public.usta_letters to service_role;
create policy usta_letters_manager_select on public.usta_letters for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
comment on table public.usta_letters is
  'Usta in Belege, Stufe 2 (docs/USTA_BELEGE.md): Usta''s reading of a letter or document attached in the chat (summary, deadline, proposal, reply). Written only by record_usta_letter_v1 / set_usta_letter_v1.';

-- A letter as the chat's card and Belege show it. In the Vorführ-Modus: what it says, the proposal, the address and the
-- reply are hidden (masked: true); kind, deadline and status stay.
create function public.usta_letter_json(l public.usta_letters) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('kind', l.kind, 'deadline', l.deadline, 'status', l.status, 'replyChannel', l.reply_channel,
    'mailDraftId', l.mail_draft_id, 'mailDraftStatus', (select md.status from public.usta_mail_drafts md where md.id = l.mail_draft_id and md.tenant_id = l.tenant_id),
    'readAt', l.read_at, 'decidedAt', l.decided_at, 'masked', m.masked)
  || case when m.masked then jsonb_build_object('summary', null, 'proposal', null, 'replyTo', null, 'replySubject', null, 'replyBody', null)
    else jsonb_build_object('summary', l.summary, 'proposal', l.proposal, 'replyTo', l.reply_to, 'replySubject', l.reply_subject, 'replyBody', l.reply_body) end
  from (select public.customer_data_masked(l.tenant_id) as masked) m $$;
revoke all on function public.usta_letter_json(public.usta_letters) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- What Usta read (the Worker, under the person's own login)
-- ---------------------------------------------------------------------------------------------
-- p_letter: {kind: file|reply, summary, proposal?, deadline? (YYYY-MM-DD), letterDate?, sender?, category?,
-- replyChannel? (mail|letter, reply only), replyTo?, replySubject?, replyBody?}. Owners and admins with the area
-- Belege on (usta_area_role 'documents', propose). Refused: the Vorführ-Modus (demo_mode), a sensitive document
-- (sensitive), a bookkeeping kind, an e-invoice or a rejected document (not_a_letter), a malformed reading
-- (invalid_letter). While the document is to be checked it becomes a letter (it needs an answer, or the reading called
-- it one) or a document, and gets sender, date and category where they are empty; a document filed already keeps its
-- fields. A second reading replaces the first (open again, without the earlier mail draft). Audited without content.
create function public.record_usta_letter_v1(p_tenant_id uuid, p_document_id uuid, p_letter jsonb, p_source text default 'ai')
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; d public.accounting_documents%rowtype; l public.usta_letters%rowtype;
  v_kind text; v_summary text; v_proposal text; v_deadline date; v_date date; v_sender text; v_category text;
  v_channel text; v_to text; v_subject text; v_body text; v_type text;
begin
  if p_source is null or p_source not in ('ai','admin_ui','api') then
    raise exception 'Invalid source' using errcode = '22023', hint = 'invalid_source';
  end if;
  v_role := public.usta_area_role(p_tenant_id, 'documents', 'propose');
  if public.customer_data_masked(p_tenant_id) then
    raise exception 'Usta reads no letters in the Vorführ-Modus' using errcode = '42501', hint = 'demo_mode';
  end if;
  d := public.accounting_document_for_update(p_tenant_id, p_document_id);
  if d.sensitive then perform public.accounting_document_refuse('sensitive', 'A sensitive letter is not read by Usta'); end if;
  if d.status = 'rejected' or coalesce(d.document_type, '') in ('invoice','receipt','credit_note') or d.mime_type = 'application/xml' then
    perform public.accounting_document_refuse('not_a_letter', 'Only a letter or another document is read as a letter');
  end if;
  if p_letter is null or jsonb_typeof(p_letter) <> 'object' then
    raise exception 'A letter needs a reading' using errcode = '22023', hint = 'invalid_letter';
  end if;
  begin
    v_kind := p_letter->>'kind';
    v_summary := nullif(btrim(p_letter->>'summary'), '');
    v_proposal := nullif(btrim(p_letter->>'proposal'), '');
    v_deadline := case when coalesce(p_letter->>'deadline', '') ~ '^\d{4}-\d{2}-\d{2}$' then (p_letter->>'deadline')::date end;
    v_date := case when coalesce(p_letter->>'letterDate', '') ~ '^\d{4}-\d{2}-\d{2}$' then (p_letter->>'letterDate')::date end;
  exception when invalid_datetime_format or datetime_field_overflow then
    raise exception 'Invalid date in the reading' using errcode = '22023', hint = 'invalid_letter';
  end;
  v_sender := left(nullif(btrim(p_letter->>'sender'), ''), 200);
  v_category := left(nullif(btrim(p_letter->>'category'), ''), 60);
  if v_kind = 'reply' then
    v_channel := p_letter->>'replyChannel';
    v_to := nullif(lower(btrim(p_letter->>'replyTo')), '');
    v_subject := nullif(btrim(p_letter->>'replySubject'), '');
    v_body := nullif(btrim(p_letter->>'replyBody'), '');
  end if;
  if v_kind is null or v_kind not in ('file','reply') or v_summary is null or length(v_summary) > 600 or length(v_proposal) > 600
     or (v_deadline is not null and v_deadline not between date '2000-01-01' and current_date + 1100)
     or (v_date is not null and v_date not between date '2000-01-01' and current_date + 366)
     or (v_kind = 'reply' and (v_channel is null or v_channel not in ('mail','letter')))
     or (v_to is not null and not public.usta_mail_address_ok(v_to))
     or length(v_subject) > 300 or v_subject ~ '[[:cntrl:]]' or length(v_body) > 20000 then
    raise exception 'Invalid reading' using errcode = '22023', hint = 'invalid_letter';
  end if;
  if d.status = 'review' then
    v_type := case when v_kind = 'reply' then 'letter' when d.document_type in ('letter','document') then d.document_type
      when d.extraction->>'documentType' = 'document' then 'document' else 'letter' end;
    update public.accounting_documents set document_type = v_type,
      supplier_name = coalesce(supplier_name, v_sender), document_date = coalesce(document_date, v_date), category = coalesce(category, v_category),
      extraction_status = case when extraction_status = 'pending' then 'none' else extraction_status end, updated_at = now()
    where id = d.id returning * into d;
  end if;
  insert into public.usta_letters as x (document_id, tenant_id, kind, summary, proposal, deadline, reply_channel, reply_to, reply_subject, reply_body,
    mail_draft_id, status, read_by, read_at, decided_by, decided_at, updated_at)
  values (d.id, p_tenant_id, v_kind, v_summary, v_proposal, v_deadline, v_channel, v_to, v_subject, v_body, null, 'open', auth.uid(), now(), null, null, now())
  on conflict (document_id) do update set kind = excluded.kind, summary = excluded.summary, proposal = excluded.proposal, deadline = excluded.deadline,
    reply_channel = excluded.reply_channel, reply_to = excluded.reply_to, reply_subject = excluded.reply_subject, reply_body = excluded.reply_body,
    mail_draft_id = null, status = 'open', read_by = excluded.read_by, read_at = excluded.read_at, decided_by = null, decided_at = null, updated_at = now()
  returning * into l;
  perform public.accounting_document_audit(d, auth.uid(), v_role, p_source, 'document.letter_read', null,
    jsonb_strip_nulls(jsonb_build_object('kind', v_kind, 'deadline', v_deadline is not null, 'channel', v_channel)));
  return public.usta_letter_json(l);
end $$;
revoke all on function public.record_usta_letter_v1(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.record_usta_letter_v1(uuid, uuid, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The person's changes
-- ---------------------------------------------------------------------------------------------
-- p_fields: deadline (YYYY-MM-DD or null), status ('done': "Erledigt"; 'open': open again), replySubject and replyBody
-- (the reply text the person changed; a reply only), mailDraftId (Usta's mail draft of this reply, a draft of this
-- business; null unlinks it). Owners and admins with the area Belege on. The reply text is not changed in the
-- Vorführ-Modus (demo_mode). Audited with the changed keys only.
create function public.set_usta_letter_v1(p_tenant_id uuid, p_document_id uuid, p_fields jsonb, p_source text default 'admin_ui')
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; l public.usta_letters%rowtype; v_key text; v_text text; v_keys text[] := '{}';
begin
  if p_source is null or p_source not in ('ai','admin_ui','api') then
    raise exception 'Invalid source' using errcode = '22023', hint = 'invalid_source';
  end if;
  v_role := public.usta_area_role(p_tenant_id, 'documents', 'propose');
  if p_fields is null or jsonb_typeof(p_fields) <> 'object' then
    raise exception 'fields must be an object' using errcode = '22023', hint = 'invalid_fields';
  end if;
  select * into l from public.usta_letters where document_id = p_document_id and tenant_id = p_tenant_id for update;
  if l.document_id is null then raise exception 'letter not found' using errcode = 'P0002', hint = 'not_found'; end if;
  for v_key in select jsonb_object_keys(p_fields) loop
    v_text := nullif(btrim(p_fields->>v_key), '');
    v_keys := v_keys || v_key;
    case v_key
      when 'deadline' then
        begin
          l.deadline := case when v_text is null then null when v_text ~ '^\d{4}-\d{2}-\d{2}$' then v_text::date end;
        exception when invalid_datetime_format or datetime_field_overflow then l.deadline := null;
        end;
        if v_text is not null and (l.deadline is null or l.deadline not between date '2000-01-01' and current_date + 1100) then
          raise exception 'deadline must be a date (YYYY-MM-DD)' using errcode = '22023', hint = 'invalid_fields';
        end if;
      when 'status' then
        if v_text is null or v_text not in ('open','done') then
          raise exception 'status must be open or done' using errcode = '22023', hint = 'invalid_fields';
        end if;
        l.status := v_text;
        l.decided_at := case when v_text = 'done' then now() end;
        l.decided_by := case when v_text = 'done' then auth.uid() end;
      when 'replySubject', 'replyBody' then
        if l.kind <> 'reply' then raise exception 'only a reply has a text' using errcode = '22023', hint = 'invalid_fields'; end if;
        if public.customer_data_masked(p_tenant_id) then
          raise exception 'The reply is not changed in the Vorführ-Modus' using errcode = '42501', hint = 'demo_mode';
        end if;
        if v_key = 'replySubject' then
          if length(v_text) > 300 or v_text ~ '[[:cntrl:]]' then raise exception 'subject too long' using errcode = '22023', hint = 'invalid_fields'; end if;
          l.reply_subject := v_text;
        else
          if length(v_text) > 20000 then raise exception 'text too long' using errcode = '22023', hint = 'invalid_fields'; end if;
          l.reply_body := v_text;
        end if;
      when 'mailDraftId' then
        if l.kind <> 'reply' then raise exception 'only a reply has a mail' using errcode = '22023', hint = 'invalid_fields'; end if;
        if v_text is not null and (v_text !~ '^[0-9a-fA-F-]{36}$'
            or not exists (select 1 from public.usta_mail_drafts m where m.id = v_text::uuid and m.tenant_id = p_tenant_id)) then
          raise exception 'unknown mail draft' using errcode = '22023', hint = 'invalid_fields';
        end if;
        l.mail_draft_id := v_text::uuid;
        if v_text is not null then l.reply_channel := 'mail'; end if;
      else raise exception 'unknown field %', v_key using errcode = '22023', hint = 'invalid_fields';
    end case;
  end loop;
  update public.usta_letters set deadline = l.deadline, status = l.status, decided_at = l.decided_at, decided_by = l.decided_by,
    reply_subject = l.reply_subject, reply_body = l.reply_body, mail_draft_id = l.mail_draft_id, reply_channel = l.reply_channel, updated_at = now()
  where document_id = l.document_id returning * into l;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'usta_letter.update', l.document_id::text, null,
    jsonb_build_object('fields', to_jsonb(v_keys), 'status', l.status));
  return public.usta_letter_json(l);
end $$;
revoke all on function public.set_usta_letter_v1(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.set_usta_letter_v1(uuid, uuid, jsonb, text) to authenticated;

-- A reply mail that went out answers its letter (the feed's event then ends by itself).
create function public.usta_letters_mail_sent() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.usta_letters set status = 'answered', decided_at = now(), decided_by = new.sent_by, updated_at = now()
   where tenant_id = new.tenant_id and mail_draft_id = new.id and status = 'open';
  return null;
end $$;
revoke all on function public.usta_letters_mail_sent() from public, anon, authenticated;
create trigger usta_letters_mail_sent after update of status on public.usta_mail_drafts
  for each row when (new.status = 'sent' and old.status is distinct from 'sent') execute function public.usta_letters_mail_sent();

-- ---------------------------------------------------------------------------------------------
-- The owner app's feed (service role): open letters with an answer or a deadline, kind letter_due
-- ---------------------------------------------------------------------------------------------
-- No sender, no summary, no text: the id, whether it needs an answer, the category (Usta's or the person's word for the
-- kind of letter, e.g. "Behörde"), the deadline and when Usta read it. At most 20, the nearest deadline first.
create function public.usta_letter_signals_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', x.document_id, 'kind', x.kind, 'category', x.category, 'deadline', x.deadline,
      'readAt', x.read_at) order by x.deadline nulls last, x.read_at), '[]'::jsonb)
  from (select l.document_id, l.kind, left(d.category, 60) as category, l.deadline, l.read_at
          from public.usta_letters l
          join public.accounting_documents d on d.id = l.document_id and d.tenant_id = l.tenant_id
         where l.tenant_id = p_tenant_id and l.status = 'open' and (l.kind = 'reply' or l.deadline is not null)
           and d.status <> 'rejected' and not d.sensitive
         order by l.deadline nulls last, l.read_at limit 20) x $$;
revoke all on function public.usta_letter_signals_v1(uuid) from public, anon, authenticated;
grant execute on function public.usta_letter_signals_v1(uuid) to service_role;

-- As 202612030231, with the kind 'letter_due'.
alter table public.usta_owner_events drop constraint usta_owner_events_kind_check;
alter table public.usta_owner_events add constraint usta_owner_events_kind_check
  check (kind in ('order_unaccepted','order_unpaid','payment_pending','payment_review','payment_alert',
    'sumup_problem','kiosk_payment','document_new','register_problem','haccp_missing','haccp_over_limit','day_summary','mail_new','letter_due'));

-- ---------------------------------------------------------------------------------------------
-- Belege and the chat's card: the document with Usta's reading of it
-- ---------------------------------------------------------------------------------------------
-- As in 202611030301; in addition the letter (usta_letter_json) or null.
create or replace function public.accounting_document_json(d public.accounting_documents, p_detail boolean default false) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', d.id, 'source', d.source, 'status', d.status, 'sendState', d.send_state, 'sendError', d.send_error,
    'fileName', d.file_name, 'mimeType', d.mime_type, 'sizeBytes', d.size_bytes, 'path', d.file_path,
    'supplierName', d.supplier_name, 'invoiceNumber', d.invoice_number, 'documentDate', d.document_date,
    'totalCents', d.total_cents, 'vatCents', d.vat_cents, 'currency', d.currency, 'category', d.category,
    'documentType', d.document_type, 'note', d.note, 'sensitive', d.sensitive, 'extraction', d.extraction, 'extractionStatus', d.extraction_status,
    'textStatus', d.text_status, 'textSource', d.text_source, 'textPages', d.text_pages, 'textAt', d.text_at,
    'emailFrom', d.email_from, 'emailSubject', d.email_subject, 'receivedAt', d.received_at, 'mailId', d.mail_id,
    'createdAt', d.created_at, 'updatedAt', d.updated_at, 'editedAt', d.edited_at,
    'createdBy', (select email from auth.users where id = d.created_by),
    'reviewedAt', d.reviewed_at, 'reviewedBy', (select email from auth.users where id = d.reviewed_by), 'rejectReason', d.reject_reason,
    'approvedAt', d.approved_at, 'sentAt', d.sent_at, 'sentTo', d.sent_to, 'sendNo', d.send_no, 'sentNo', d.sent_no,
    'hints', public.accounting_document_hints(d),
    'letter', (select public.usta_letter_json(l) from public.usta_letters l where l.document_id = d.id and l.tenant_id = d.tenant_id))
  || case when not p_detail then '{}'::jsonb else jsonb_build_object(
    'text', d.text_content,
    'mail', (select public.accounting_document_mail_json(m) from public.accounting_document_mails m where m.id = d.mail_id and m.tenant_id = d.tenant_id),
    'duplicates', public.accounting_document_duplicates(d),
    -- Newest first; within one transaction (same time) a send request comes after the approval it belongs to.
    'history', (select coalesce(jsonb_agg(e order by e ->> 'at' desc, rank desc), '[]'::jsonb) from (select u.e,
        case when u.e ->> 'action' in ('document.send_requested','document.resend_requested') then 1 else 0 end as rank from (
      select jsonb_build_object('at', a.created_at, 'kind', 'action', 'action', a.action, 'source', a.source,
        'actor', (select email from auth.users where id = a.actor_user_id), 'detail', a.next) e
      from public.tenant_admin_audit_events a where a.tenant_id = d.tenant_id and a.target = d.id::text
      union all
      select jsonb_build_object('at', s.created_at, 'kind', 'job', 'action', s.kind, 'outcome', s.outcome, 'message', s.message, 'errorCode', s.error_code)
      from public.integration_sync_events s where s.tenant_id = d.tenant_id and s.subject_id = d.id) u(e)
      order by u.e ->> 'at' desc limit 50) h)) end;
$$;
revoke all on function public.accounting_document_json(public.accounting_documents, boolean) from public, anon, authenticated;
