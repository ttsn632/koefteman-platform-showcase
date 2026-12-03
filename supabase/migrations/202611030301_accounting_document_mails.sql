-- Belege: an e-mail is kept as its own record, linked to its attachments (docs/BELEGE.md "E-Mails"). Until now an
-- inbound mail left only its attachments as documents and its text was dropped; an Outlook file (.msg) was refused.
-- * accounting_document_mails: one row per mail of a tenant (Message-ID, or a hash when it has none, so a redelivered or
--   re-uploaded mail is stored once): subject, sender, date, the mail's text (plain, else its HTML as text; the Worker
--   cleans it) and whether it is sensitive. Source 'email' (the inbound address) or 'upload' (an Outlook .msg uploaded
--   in the admin). A mail is no Beleg: it has no status, is never approved, sent or read by the AI, and creates no
--   booking. Only its attachments become documents, as before.
-- * accounting_documents.mail_id: the mail an attachment came with (same tenant, enforced by the foreign key).
-- * Sensitive mails (Art. 9/10 GDPR) keep no text (constraint, as for documents): the Worker's rule (subject, file names),
--   the uploader's mark or a sensitive attachment makes the mail sensitive; marking an attachment sensitive later, or
--   the mail itself, deletes the mail's text. Lifting the mark does not bring it back (the raw mail is not kept).
-- * The mail's text does not go into the knowledge store (Wissenskern): knowledge_subject_v1 and the document.indexable
--   event know only accounting_document, and docs/WISSENSKERN.md keeps "Briefe und E-Mails als Quelle" for later. The
--   attachments stay in or out of it exactly as before.
-- * Owners and admins read mails through RLS and the member RPCs below (admin UI, API and AI alike) and can mark one
--   sensitive; the admin Worker records a mail with the service-role RPC. No mail content is logged or audited: the
--   audit holds counts and flags only.
-- Changes: one table, one column, a trigger, create or replace of accounting_document_json and
-- list_accounting_documents_v1 (same signatures, same grants; they add mailId, the mail of a document's detail and the
-- mail count), new functions with explicit grants.

-- ---------------------------------------------------------------------------------------------
-- Table and link
-- ---------------------------------------------------------------------------------------------
create table public.accounting_document_mails (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  source text not null check (source in ('upload','email')),
  -- The mail's Message-ID, or <no-id-<sha256>> from the Worker when it has none: one row per mail and tenant.
  message_id text not null check (length(message_id) between 1 and 300),
  subject text check (subject is null or length(subject) <= 300),
  from_address text check (from_address is null or length(from_address) <= 254),
  from_name text check (from_name is null or length(from_name) <= 200),
  -- When the sender sent it (Date header, Outlook's send time); null when the mail did not say.
  sent_at timestamptz,
  -- The mail's text, lines separated by a line feed; the text of a mail attached to it follows after a header line.
  text_content text check (text_content is null or length(text_content) <= 200000),
  sensitive boolean not null default false,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, message_id),
  unique (tenant_id, id),
  constraint accounting_document_mails_sensitive_no_text check (not sensitive or text_content is null)
);
create index accounting_document_mails_tenant_idx on public.accounting_document_mails(tenant_id, created_at desc, id);
alter table public.accounting_document_mails enable row level security;
create policy accounting_document_mails_select_manager on public.accounting_document_mails for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
-- Owners and admins read through RLS; every write goes through the functions below.
revoke all on public.accounting_document_mails from public, anon, authenticated, service_role;
grant select on public.accounting_document_mails to authenticated;
comment on table public.accounting_document_mails is
  'Belege: e-mails of a tenant (inbound address or uploaded Outlook file) with their text, linked to their attachment documents. Written by the accounting document mail RPCs only.';

alter table public.accounting_documents add column mail_id uuid;
alter table public.accounting_documents add constraint accounting_documents_mail_fk foreign key (tenant_id, mail_id)
  references public.accounting_document_mails(tenant_id, id) on delete set null (mail_id);
create index accounting_documents_mail_idx on public.accounting_documents(mail_id) where mail_id is not null;

-- ---------------------------------------------------------------------------------------------
-- Helpers (not callable through the API)
-- ---------------------------------------------------------------------------------------------
create function public.accounting_document_mail_audit(m public.accounting_document_mails, p_actor uuid, p_role public.user_role, p_source text,
  p_action text, p_next jsonb) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (m.tenant_id, p_actor, p_role, p_source, p_action, m.id::text, null, p_next);
$$;
revoke all on function public.accounting_document_mail_audit(public.accounting_document_mails, uuid, public.user_role, text, text, jsonb) from public, anon, authenticated;

-- A mail as the admin shows it: header fields, whether it is sensitive or has text, and its attachments (the documents
-- that came with it); the detail adds the text and the history.
create function public.accounting_document_mail_json(m public.accounting_document_mails, p_detail boolean default false) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', m.id, 'source', m.source, 'subject', m.subject, 'fromAddress', m.from_address, 'fromName', m.from_name, 'sentAt', m.sent_at,
    'sensitive', m.sensitive, 'hasText', m.text_content is not null, 'createdAt', m.created_at, 'updatedAt', m.updated_at,
    'createdBy', (select email from auth.users where id = m.created_by),
    'attachments', (select coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'fileName', d.file_name, 'mimeType', d.mime_type, 'status', d.status,
        'sendState', d.send_state, 'documentType', d.document_type, 'supplierName', d.supplier_name, 'sensitive', d.sensitive)
        order by d.created_at, d.id), '[]'::jsonb)
      from public.accounting_documents d where d.mail_id = m.id and d.tenant_id = m.tenant_id))
  || case when not p_detail then '{}'::jsonb else jsonb_build_object(
    'text', m.text_content, 'messageId', m.message_id,
    'history', (select coalesce(jsonb_agg(h.e order by h.at desc), '[]'::jsonb) from (
      select a.created_at as at, jsonb_build_object('at', a.created_at, 'kind', 'action', 'action', a.action, 'source', a.source,
        'actor', (select email from auth.users where id = a.actor_user_id), 'detail', a.next) as e
      from public.tenant_admin_audit_events a where a.tenant_id = m.tenant_id and a.target = m.id::text
      order by a.created_at desc limit 50) h)) end;
$$;
revoke all on function public.accounting_document_mail_json(public.accounting_document_mails, boolean) from public, anon, authenticated;

create function public.accounting_document_mail_for_update(p_tenant_id uuid, p_mail_id uuid) returns public.accounting_document_mails
language plpgsql security definer set search_path = public, pg_temp as $$
declare m public.accounting_document_mails%rowtype; begin
  select * into m from public.accounting_document_mails where id = p_mail_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'Mail not found' using errcode = 'P0002', hint = 'mail_not_found'; end if;
  return m;
end $$;
revoke all on function public.accounting_document_mail_for_update(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Documents carry their mail
-- ---------------------------------------------------------------------------------------------
-- As in 202610221101; in addition the id of the mail a document came with, and in the detail that mail (header fields
-- and its attachments, no text).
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
    'hints', public.accounting_document_hints(d))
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

-- As in 202610211001; the counts add the tenant's mails.
create or replace function public.list_accounting_documents_v1(p_tenant_id uuid, p_status text default null, p_limit integer default 100,
  p_before timestamptz default null, p_before_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.accounting_document_reader(p_tenant_id);
  if p_status is not null and p_status not in ('review','approved','sent','rejected') or p_limit is null or p_limit not between 1 and 200 then
    raise exception 'Invalid filter' using errcode = '22023';
  end if;
  return jsonb_build_object(
    'documents', (select coalesce(jsonb_agg(public.accounting_document_json(d) order by d.created_at desc, d.id), '[]'::jsonb) from (
      select * from public.accounting_documents where tenant_id = p_tenant_id and (p_status is null or status = p_status)
        and (p_before is null or created_at < p_before or (created_at = p_before and p_before_id is not null and id > p_before_id))
        order by created_at desc, id limit p_limit) d),
    'counts', (select jsonb_build_object(
      'review', count(*) filter (where status = 'review'), 'approved', count(*) filter (where status = 'approved'),
      'sent', count(*) filter (where status = 'sent'), 'rejected', count(*) filter (where status = 'rejected'),
      'queued', count(*) filter (where send_state = 'queued'), 'failed', count(*) filter (where send_state = 'failed'), 'all', count(*),
      'mails', (select count(*) from public.accounting_document_mails m where m.tenant_id = p_tenant_id))
      from public.accounting_documents where tenant_id = p_tenant_id));
end $$;
revoke all on function public.list_accounting_documents_v1(uuid, text, integer, timestamptz, uuid) from public, anon;
grant execute on function public.list_accounting_documents_v1(uuid, text, integer, timestamptz, uuid) to authenticated;

-- An attachment marked sensitive takes its mail's text with it: the mail may say the same (a sick note's cover mail).
create function public.accounting_documents_mail_sensitive() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare m public.accounting_document_mails%rowtype; begin
  update public.accounting_document_mails set sensitive = true, text_content = null, updated_at = now()
  where id = new.mail_id and tenant_id = new.tenant_id and not sensitive returning * into m;
  if found then
    perform public.accounting_document_mail_audit(m, null, null, 'api', 'mail.sensitive', jsonb_build_object('reason', 'attachment_sensitive', 'document', new.id));
  end if;
  return null;
end $$;
revoke all on function public.accounting_documents_mail_sensitive() from public, anon, authenticated;
create trigger accounting_documents_mail_sensitive after update of sensitive on public.accounting_documents
  for each row when (new.sensitive and not old.sensitive and new.mail_id is not null) execute function public.accounting_documents_mail_sensitive();

-- ---------------------------------------------------------------------------------------------
-- The Worker records a mail (service role)
-- ---------------------------------------------------------------------------------------------
-- A mail and the documents it brought: called by the admin Worker after it stored and registered the attachments, for
-- an inbound mail (p_source 'email') or an uploaded Outlook file (p_source 'upload', p_actor_user_id the uploader,
-- p_actor_source how they uploaded it). p_mail: {messageId, subject, from, fromName, date (ISO 8601), text, sensitive}.
-- The same mail again (redelivery, upload of the same file) keeps the stored mail and its text, links documents that
-- have no mail yet and answers duplicateDelivery. Only documents of this tenant from the same source (for inbound mail:
-- with the same Message-ID) are linked. Sensitive: the Worker's rule or the uploader's mark (p_mail.sensitive), or a
-- linked document that is sensitive; then the mail keeps no text.
create function public.record_accounting_document_mail_v1(p_tenant_id uuid, p_source text, p_mail jsonb, p_document_ids uuid[] default '{}',
  p_actor_user_id uuid default null, p_actor_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare m public.accounting_document_mails%rowtype; v_role public.user_role; v_message_id text; v_sent timestamptz; v_sensitive boolean;
  v_ids uuid[] := coalesce(p_document_ids, '{}'); v_new boolean; v_linked integer; v_from text; begin
  if p_source is null or p_source not in ('email','upload') or p_mail is null or jsonb_typeof(p_mail) <> 'object' or cardinality(v_ids) > 50 then
    raise exception 'Invalid mail' using errcode = '22023', hint = 'invalid_input';
  end if;
  v_message_id := left(btrim(coalesce(p_mail ->> 'messageId', '')), 300);
  if v_message_id = '' then raise exception 'A mail needs a message id' using errcode = '22023', hint = 'invalid_input'; end if;
  if p_source = 'upload' then
    v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_actor_source);
  else
    perform 1 from public.accounting_document_settings s join public.tenants t on t.id = s.tenant_id and t.is_active
    where s.tenant_id = p_tenant_id and s.inbound_enabled;
    if not found then raise exception 'Inbound address is switched off' using errcode = '55000', hint = 'inbound_disabled'; end if;
  end if;
  begin
    v_sent := (p_mail ->> 'date')::timestamptz;
  exception when others then
    v_sent := null;
  end;
  v_from := lower(btrim(p_mail ->> 'from'));
  v_sensitive := coalesce((p_mail -> 'sensitive') = 'true'::jsonb, false)
    or exists (select 1 from public.accounting_documents d where d.tenant_id = p_tenant_id and d.id = any(v_ids) and d.sensitive);
  insert into public.accounting_document_mails(tenant_id, source, message_id, subject, from_address, from_name, sent_at, text_content, sensitive, created_by)
  values (p_tenant_id, p_source, v_message_id,
    nullif(left(btrim(regexp_replace(p_mail ->> 'subject', '[[:cntrl:]]+', ' ', 'g')), 300), ''),
    case when length(v_from) <= 254 and v_from ~ '^[^[:space:]@<>]+@[^[:space:]@<>]+$' then v_from end,
    nullif(left(btrim(regexp_replace(p_mail ->> 'fromName', '[[:cntrl:]]+', ' ', 'g')), 200), ''),
    v_sent, case when not v_sensitive then public.accounting_clean_text(p_mail ->> 'text') end, v_sensitive,
    case when p_source = 'upload' then p_actor_user_id end)
  on conflict (tenant_id, message_id) do nothing
  returning * into m;
  v_new := found;
  if not v_new then
    select * into m from public.accounting_document_mails where tenant_id = p_tenant_id and message_id = v_message_id for update;
  end if;
  update public.accounting_documents d set mail_id = m.id
  where d.tenant_id = p_tenant_id and d.id = any(v_ids) and d.mail_id is null and d.source = p_source
    and (p_source <> 'email' or d.email_message_id = v_message_id);
  get diagnostics v_linked = row_count;
  -- A known mail that comes again with a sensitive mark or attachment loses its text now.
  if not v_new and v_sensitive and not m.sensitive then
    update public.accounting_document_mails set sensitive = true, text_content = null, updated_at = now() where id = m.id returning * into m;
    perform public.accounting_document_mail_audit(m, null, null, 'api', 'mail.sensitive', jsonb_build_object('reason', 'delivered_sensitive'));
  end if;
  if v_new then
    perform public.accounting_document_mail_audit(m, case when p_source = 'upload' then p_actor_user_id end, v_role,
      case when p_source = 'upload' then p_actor_source else 'api' end, case when p_source = 'upload' then 'mail.uploaded' else 'mail.received' end,
      jsonb_build_object('attachments', v_linked, 'sensitive', m.sensitive, 'characters', coalesce(length(m.text_content), 0)));
  end if;
  return public.accounting_document_mail_json(m) || jsonb_build_object('duplicateDelivery', not v_new, 'linked', v_linked);
end $$;
revoke all on function public.record_accounting_document_mail_v1(uuid, text, jsonb, uuid[], uuid, text) from public, anon, authenticated;
grant execute on function public.record_accounting_document_mail_v1(uuid, text, jsonb, uuid[], uuid, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Member RPCs: read and mark (owners and admins; admin UI, API and AI alike)
-- ---------------------------------------------------------------------------------------------
-- The tenant's mails, newest first, with their attachments; paged by the last row shown (p_before its createdAt,
-- p_before_id its id). Readable while the tenant is suspended.
create function public.list_accounting_document_mails_v1(p_tenant_id uuid, p_limit integer default 100, p_before timestamptz default null,
  p_before_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.accounting_document_reader(p_tenant_id);
  if p_limit is null or p_limit not between 1 and 200 then raise exception 'Invalid limit' using errcode = '22023'; end if;
  return jsonb_build_object(
    'mails', (select coalesce(jsonb_agg(public.accounting_document_mail_json(m) order by m.created_at desc, m.id), '[]'::jsonb) from (
      select * from public.accounting_document_mails where tenant_id = p_tenant_id
        and (p_before is null or created_at < p_before or (created_at = p_before and p_before_id is not null and id > p_before_id))
        order by created_at desc, id limit p_limit) m),
    'count', (select count(*) from public.accounting_document_mails where tenant_id = p_tenant_id));
end $$;
revoke all on function public.list_accounting_document_mails_v1(uuid, integer, timestamptz, uuid) from public, anon;
grant execute on function public.list_accounting_document_mails_v1(uuid, integer, timestamptz, uuid) to authenticated;

-- One mail with its text (none when sensitive), attachments and history.
create function public.get_accounting_document_mail_v1(p_tenant_id uuid, p_mail_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare m public.accounting_document_mails%rowtype; begin
  perform public.accounting_document_reader(p_tenant_id);
  select * into m from public.accounting_document_mails where id = p_mail_id and tenant_id = p_tenant_id;
  if not found then raise exception 'Mail not found' using errcode = 'P0002', hint = 'mail_not_found'; end if;
  return public.accounting_document_mail_json(m, true);
end $$;
revoke all on function public.get_accounting_document_mail_v1(uuid, uuid) from public, anon;
grant execute on function public.get_accounting_document_mail_v1(uuid, uuid) to authenticated;

-- Marks a mail sensitive: its text is deleted at once and for good (the raw mail is not kept), so the mark is final.
-- Its attachments keep their own mark; each is marked in its own review.
create function public.set_accounting_document_mail_sensitive_v1(p_tenant_id uuid, p_mail_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; m public.accounting_document_mails%rowtype; v_characters integer; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  m := public.accounting_document_mail_for_update(p_tenant_id, p_mail_id);
  if m.sensitive then return public.accounting_document_mail_json(m, true); end if;
  v_characters := coalesce(length(m.text_content), 0);
  update public.accounting_document_mails set sensitive = true, text_content = null, updated_at = now()
  where id = m.id returning * into m;
  perform public.accounting_document_mail_audit(m, auth.uid(), v_role, p_source, 'mail.sensitive',
    jsonb_build_object('reason', 'marked', 'charactersRemoved', v_characters));
  return public.accounting_document_mail_json(m, true);
end $$;
revoke all on function public.set_accounting_document_mail_sensitive_v1(uuid, uuid, text) from public, anon;
grant execute on function public.set_accounting_document_mail_sensitive_v1(uuid, uuid, text) to authenticated;
