-- Belege (accounting documents): an industry-neutral core for invoices, receipts, letters and other documents
-- (docs/BELEGE.md). A restaurant (or any other tenant) collects them in the admin (upload, phone camera, scanned letters,
-- forwarded mail), a human checks and approves each one, and approved bookkeeping documents (invoice, receipt, credit
-- note) are mailed, one mail per document with the original attached, to the receipt address of the tenant's
-- bookkeeping system. Letters and other documents are only filed (approved = abgelegt), never sent. Lexware Office is the first target module: it is configured only as that receipt
-- e-mail address. Nothing is ever sent without a human approval, and a sent document is never sent again unless a
-- human explicitly asks for it.
-- * accounting_documents: one row per document. Source 'upload' (admin, phone camera, API) or 'email' (the tenant's
--   inbound receipt address, Cloudflare Email Routing to the admin Worker). The original file lives in the private
--   Storage bucket accounting-documents under <tenant_id>/<document id>.<ext>; it is written by the admin Worker
--   (service role) only, after the Worker checked type, size and content, and it is never overwritten or deleted.
--   status review (zu prüfen) -> approved (freigegeben) -> sent (gesendet); review -> rejected (abgelehnt);
--   approved/rejected -> review (reopened). send_state: queued while a mail job is open, failed when it stopped.
--   Fields (supplier, number, date, amounts, category) are the human's; AI suggestions are kept in extraction and only
--   fill empty fields of a document nobody has edited yet. sha256 finds the same file twice.
-- * accounting_document_settings: the tenant's inbound address (random local part), whether it is on and which
--   senders may use it. Switched off until an owner enables it with at least one allowed sender.
-- * tenant_integrations: provider 'lexware_office' holds the receipt address (configuration.receipt_email; connected
--   while one is set), provider 'document_ai' is the tenant's opt-in to AI extraction (connected while on). Both run
--   on the integration outbox (202610201401_integration_outbox.sql): kind 'document.mail' and 'document.extract'.
-- * Owners and admins read and act through the member RPCs below (admin UI, API and AI alike); the admin Worker uses
--   the service-role RPCs for uploads, inbound mail, sending and extraction. Every human action is audited in
--   tenant_admin_audit_events; every attempt is in integration_sync_events. No document content is logged.
-- * Explicit GRANT/REVOKE on every table and function (Supabase stops default grants on 2026-10-30).

-- ---------------------------------------------------------------------------------------------
-- Integrations: the receipt-address target and the AI opt-in
-- ---------------------------------------------------------------------------------------------
alter table public.tenant_integrations drop constraint tenant_integrations_provider_check;
alter table public.tenant_integrations add constraint tenant_integrations_provider_check
  check (provider in ('stripe','paypal','hellocash','lexware_office','document_ai'));

-- Unchanged except for the two new providers.
create or replace function public.save_tenant_integration_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_provider text, p_external_account_id text, p_status text,
  p_configuration jsonb default null, p_last_error text default null, p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.tenant_integrations%rowtype; v_row public.tenant_integrations%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  if p_provider not in ('stripe','paypal','hellocash','lexware_office','document_ai') then raise exception 'Unsupported provider' using errcode = '22023'; end if;
  insert into public.tenant_integrations(tenant_id, provider) values (p_tenant_id, p_provider) on conflict (tenant_id, provider) do nothing;
  select * into v_prev from public.tenant_integrations where tenant_id = p_tenant_id and provider = p_provider for update;
  update public.tenant_integrations set
    external_account_id = coalesce(p_external_account_id, external_account_id),
    status = p_status,
    connected_at = case when p_status <> 'connected' then null
                        when v_prev.status = 'connected' and v_prev.external_account_id is not distinct from coalesce(p_external_account_id, v_prev.external_account_id)
                          then coalesce(v_prev.connected_at, now())
                        else now() end,
    configuration = coalesce(p_configuration, configuration),
    last_sync_at = now(), last_error = p_last_error, updated_at = now()
  where id = v_prev.id returning * into v_row;
  if (v_row.external_account_id, v_row.status) is distinct from (v_prev.external_account_id, v_prev.status) then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, p_actor_user_id, v_role, p_source,
      case when v_row.external_account_id is distinct from v_prev.external_account_id then 'integration.account_bound' else 'integration.status_changed' end,
      p_provider,
      jsonb_build_object('external_account_id', v_prev.external_account_id, 'status', v_prev.status),
      jsonb_build_object('external_account_id', v_row.external_account_id, 'status', v_row.status));
  end if;
  return jsonb_build_object('provider', v_row.provider, 'status', v_row.status,
    'externalAccountId', v_row.external_account_id, 'connected', v_row.status = 'connected');
end $$;
revoke all on function public.save_tenant_integration_v1(uuid, uuid, text, text, text, jsonb, text, text) from public, anon, authenticated;
grant execute on function public.save_tenant_integration_v1(uuid, uuid, text, text, text, jsonb, text, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
create table public.accounting_documents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  source text not null check (source in ('upload','email')),
  status text not null default 'review' check (status in ('review','approved','sent','rejected')),
  -- The original in Storage (bucket accounting-documents): <tenant_id>/<id>.<ext>.
  file_path text not null unique,
  file_name text not null check (length(file_name) between 1 and 200 and file_name !~ '[[:cntrl:]/\\]'),
  mime_type text not null check (mime_type in ('application/pdf','image/jpeg','image/png','image/webp','application/xml')),
  size_bytes integer not null check (size_bytes between 1 and 10485760),
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  -- Inbound mail only: who sent it, its subject and Message-ID (redelivery of the same mail adds nothing).
  email_from text check (email_from is null or length(email_from) <= 254),
  email_subject text check (email_subject is null or length(email_subject) <= 300),
  email_message_id text check (email_message_id is null or length(email_message_id) <= 300),
  received_at timestamptz,
  -- The human's fields (prefilled from suggestions while nobody edited the document).
  supplier_name text check (supplier_name is null or length(supplier_name) between 1 and 200),
  invoice_number text check (invoice_number is null or length(invoice_number) between 1 and 100),
  document_date date,
  total_cents bigint check (total_cents is null or total_cents between -100000000000 and 100000000000),
  vat_cents bigint check (vat_cents is null or vat_cents between -100000000000 and 100000000000),
  currency text not null default 'EUR' check (currency ~ '^[A-Z]{3}$'),
  category text check (category is null or length(category) between 1 and 60),
  -- invoice, receipt, credit_note: bookkeeping documents, may be sent; letter, document: filed only. Null: not decided
  -- yet (a human, the AI suggestion or a later filing assistant sets it through update_accounting_document_v1).
  document_type text check (document_type is null or document_type in ('invoice','receipt','credit_note','letter','document')),
  note text check (note is null or length(note) <= 1000),
  -- A sensitive letter (health, religion, union membership, criminal matters; Art. 9 and 10 GDPR): never read by the AI.
  -- Set by a human on upload or in the review, or by the Worker's rule for inbound mail (subject and file name); a
  -- later classifier uses the same RPCs.
  sensitive boolean not null default false,
  -- Suggestions of the extraction (AI or e-invoice XML); never overwrite a human's value.
  extraction jsonb check (extraction is null or jsonb_typeof(extraction) = 'object'),
  extraction_status text not null default 'none' check (extraction_status in ('none','pending','done','failed','unavailable')),
  edited_at timestamptz,
  edited_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id) on delete set null,
  reject_reason text check (reject_reason is null or length(reject_reason) <= 500),
  approved_at timestamptz,
  -- Sending: send_no counts the sends a human asked for, sent_no is the last one delivered. The mail job of send n
  -- uses the idempotency key accounting-document/<id>/<n>, so a retried request never becomes a second mail.
  send_no integer not null default 0 check (send_no >= 0),
  sent_no integer not null default 0 check (sent_no >= 0 and sent_no <= send_no),
  send_state text check (send_state is null or send_state in ('queued','failed')),
  send_error text check (send_error is null or length(send_error) <= 500),
  sent_at timestamptz,
  sent_to text check (sent_to is null or length(sent_to) <= 254),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (split_part(file_path, '/', 1) = tenant_id::text and split_part(split_part(file_path, '/', 2), '.', 1) = id::text),
  check (status <> 'sent' or sent_no > 0)
);
create index accounting_documents_tenant_idx on public.accounting_documents(tenant_id, created_at desc);
create index accounting_documents_status_idx on public.accounting_documents(tenant_id, status, created_at desc);
create index accounting_documents_sha_idx on public.accounting_documents(tenant_id, sha256);
create index accounting_documents_number_idx on public.accounting_documents(tenant_id, lower(invoice_number)) where invoice_number is not null;
create index accounting_documents_amount_idx on public.accounting_documents(tenant_id, document_date, total_cents);
create unique index accounting_documents_message_uidx on public.accounting_documents(tenant_id, email_message_id, sha256) where email_message_id is not null;
alter table public.accounting_documents enable row level security;
create policy accounting_documents_select_manager on public.accounting_documents for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
-- Owners and admins read through RLS; every write goes through the functions below.
revoke all on public.accounting_documents from public, anon, authenticated, service_role;
grant select on public.accounting_documents to authenticated;
comment on table public.accounting_documents is
  'Belege: receipts and supplier invoices of a tenant, checked and approved by a human before they are mailed to the bookkeeping system. Written by the accounting document RPCs only.';

create table public.accounting_document_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  -- Local part of the inbound address <local part>@<DOCUMENT_INBOUND_DOMAIN>; random so it cannot be guessed.
  inbound_local_part text not null unique check (inbound_local_part ~ '^[a-z0-9][a-z0-9-]{0,40}-[0-9a-f]{12}$'),
  inbound_enabled boolean not null default false,
  -- Exact addresses (name@example.de) or whole domains (@example.de) that may send documents to the inbound address.
  inbound_senders text[] not null default '{}' check (cardinality(inbound_senders) <= 20),
  updated_at timestamptz not null default now(),
  check (not inbound_enabled or cardinality(inbound_senders) > 0)
);
alter table public.accounting_document_settings enable row level security;
create policy accounting_document_settings_select_manager on public.accounting_document_settings for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
revoke all on public.accounting_document_settings from public, anon, authenticated, service_role;
grant select on public.accounting_document_settings to authenticated;
comment on table public.accounting_document_settings is
  'Inbound receipt address of a tenant (Cloudflare Email Routing to the admin Worker) and its allowed senders. Written by set_accounting_document_settings_v1 only.';

-- ---------------------------------------------------------------------------------------------
-- Storage: private bucket, read by owners and admins, written by the admin Worker (service role) only
-- ---------------------------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('accounting-documents', 'accounting-documents', false, 10485760,
  array['application/pdf','image/jpeg','image/png','image/webp','application/xml'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- The tenant a document object belongs to, or null for any other bucket or name.
create function public.accounting_document_object_tenant(p_bucket_id text, p_name text) returns uuid
language sql immutable set search_path = public, pg_temp as $$
  select case when p_bucket_id = 'accounting-documents'
    and p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|jpg|png|webp|xml)$'
    then split_part(p_name, '/', 1)::uuid end;
$$;
revoke all on function public.accounting_document_object_tenant(text, text) from public, anon;
grant execute on function public.accounting_document_object_tenant(text, text) to authenticated;

-- No insert, update or delete policy: members cannot write the bucket, so every original passed the Worker's checks
-- and none is ever replaced or removed through the API.
create policy accounting_documents_manager_select on storage.objects for select to authenticated
  using (public.has_tenant_role(public.accounting_document_object_tenant(bucket_id, name), '{owner,admin}'));

-- ---------------------------------------------------------------------------------------------
-- Helpers (not callable through the API)
-- ---------------------------------------------------------------------------------------------
-- Supplier names compared without case, spaces and punctuation ("Metro AG" = "METRO-AG").
create function public.accounting_supplier_key(p_name text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select nullif(lower(regexp_replace(coalesce(p_name, ''), '[^[:alnum:]]', '', 'g')), '');
$$;
revoke all on function public.accounting_supplier_key(text) from public, anon, authenticated;

-- Whether a document of this kind goes to the bookkeeping system (invoice, receipt, credit note). Letters and other
-- documents are only filed; a document without a kind is not sent until a human (or the AI suggestion) sets one.
create function public.accounting_document_sendable(p_type text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select coalesce(p_type in ('invoice','receipt','credit_note'), false);
$$;
revoke all on function public.accounting_document_sendable(text) from public, anon;
grant execute on function public.accounting_document_sendable(text) to authenticated;

-- Other documents of the tenant that look like the same one: same file, same supplier and number, or same supplier,
-- date and total. Rejected documents do not count.
create function public.accounting_document_duplicates(d public.accounting_documents) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', o.id, 'reason', o.reason, 'status', o.status, 'fileName', o.file_name,
    'supplierName', o.supplier_name, 'documentDate', o.document_date, 'totalCents', o.total_cents, 'createdAt', o.created_at)
    order by o.created_at), '[]'::jsonb)
  from (
    select x.*, case
      when x.sha256 = d.sha256 then 'same_file'
      when d.invoice_number is not null and lower(x.invoice_number) = lower(d.invoice_number)
        and public.accounting_supplier_key(x.supplier_name) = public.accounting_supplier_key(d.supplier_name) then 'same_number'
      else 'same_amount' end as reason
    from public.accounting_documents x
    where x.tenant_id = d.tenant_id and x.id <> d.id and x.status <> 'rejected'
      and (x.sha256 = d.sha256
        or (d.invoice_number is not null and lower(x.invoice_number) = lower(d.invoice_number)
            and public.accounting_supplier_key(x.supplier_name) = public.accounting_supplier_key(d.supplier_name))
        or (d.document_date is not null and d.total_cents is not null and x.document_date = d.document_date and x.total_cents = d.total_cents
            and public.accounting_supplier_key(x.supplier_name) = public.accounting_supplier_key(d.supplier_name)))
    order by x.created_at limit 10
  ) o;
$$;
revoke all on function public.accounting_document_duplicates(public.accounting_documents) from public, anon, authenticated;

-- Plausibility hints for the human who checks the document: [{code, severity, message}], most serious first.
-- Severity danger blocks the approval until the human confirms it (duplicates), warn and info only inform.
create function public.accounting_document_hints(d public.accounting_documents) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  with dup as (select coalesce(jsonb_agg(distinct e ->> 'reason'), '[]'::jsonb) reasons from jsonb_array_elements(public.accounting_document_duplicates(d)) e),
  rate as (select case when d.vat_cents > 0 and d.total_cents > d.vat_cents
    then round(d.vat_cents::numeric * 100 / (d.total_cents - d.vat_cents), 1) end as pct),
  missing as (select array_remove(array[
    case when d.supplier_name is null then 'Lieferant' end, case when d.document_date is null then 'Datum' end,
    case when d.total_cents is null then 'Betrag' end], null) as labels)
  select coalesce(jsonb_agg(h order by ord), '[]'::jsonb) from (
    select 1 ord, jsonb_build_object('code', 'duplicate_file', 'severity', 'danger',
      'message', 'Diese Datei gibt es schon als Beleg. Doppelt gesendet wäre sie doppelt gebucht.') h
      from dup where dup.reasons ? 'same_file'
    union all select 2, jsonb_build_object('code', 'duplicate_invoice', 'severity', 'danger',
      'message', 'Von diesem Lieferanten gibt es schon einen Beleg mit derselben Rechnungsnummer.')
      from dup where dup.reasons ? 'same_number'
    union all select 3, jsonb_build_object('code', 'possible_duplicate', 'severity', 'warn',
      'message', 'Ein anderer Beleg hat denselben Lieferanten, dasselbe Datum und denselben Betrag.')
      from dup where dup.reasons ? 'same_amount'
    union all select 4, jsonb_build_object('code', 'vat_exceeds_total', 'severity', 'warn',
      'message', 'Die Umsatzsteuer ist höher als der Gesamtbetrag.')
      where d.vat_cents is not null and d.total_cents is not null and abs(d.vat_cents) > abs(d.total_cents)
    union all select 5, jsonb_build_object('code', 'vat_rate_unusual', 'severity', 'warn',
      'message', format('Die Umsatzsteuer entspricht %s %% vom Nettobetrag, weder 7 %% noch 19 %%.', replace(rate.pct::text, '.', ',')))
      from rate where rate.pct is not null and (rate.pct < 6.5 or rate.pct > 19.5)
    union all select 6, jsonb_build_object('code', 'vat_rate_mixed', 'severity', 'info',
      'message', 'Die Umsatzsteuer liegt zwischen 7 % und 19 %: gemischte Steuersätze? Bitte prüfen.')
      from rate where rate.pct is not null and rate.pct between 7.6 and 18.4
    union all select 7, jsonb_build_object('code', 'date_future', 'severity', 'warn', 'message', 'Das Belegdatum liegt in der Zukunft.')
      where d.document_date > current_date + 1
    union all select 8, jsonb_build_object('code', 'date_old', 'severity', 'warn', 'message', 'Der Beleg ist älter als ein Jahr.')
      where d.document_date < current_date - 365
    union all select 9, jsonb_build_object('code', 'amount_zero', 'severity', 'warn', 'message', 'Der Gesamtbetrag ist 0.')
      where d.total_cents = 0
    union all select 10, jsonb_build_object('code', 'credit_note', 'severity', 'info', 'message', 'Negativer Betrag: eine Gutschrift?')
      where d.total_cents < 0 and coalesce(d.document_type, '') <> 'credit_note'
    union all select 11, jsonb_build_object('code', 'foreign_currency', 'severity', 'info', 'message', format('Der Beleg ist in %s, nicht in Euro.', d.currency))
      where d.currency <> 'EUR'
    union all select 12, jsonb_build_object('code', 'low_confidence', 'severity', 'info',
      'message', 'Die KI war sich beim Auslesen unsicher. Bitte die Felder besonders genau prüfen.')
      where d.status = 'review' and d.extraction ? 'confidence' and jsonb_typeof(d.extraction -> 'confidence') = 'number'
        and (d.extraction ->> 'confidence')::numeric < 0.6
    union all select 13, jsonb_build_object('code', 'type_missing', 'severity', 'info',
      'message', 'Art noch offen: Rechnungen, Kassenbons und Gutschriften gehen an Lexware, Briefe und Dokumente werden nur abgelegt.')
      where d.status = 'review' and d.document_type is null
    union all select 14, jsonb_build_object('code', 'missing_fields', 'severity', 'info',
      'message', 'Noch leer: ' || array_to_string(missing.labels, ', ') || '. Lexware liest den Beleg selbst aus; die Felder helfen beim Prüfen.')
      from missing where d.status = 'review' and cardinality(missing.labels) > 0
        and (d.document_type is null or public.accounting_document_sendable(d.document_type))
  ) x;
$$;
revoke all on function public.accounting_document_hints(public.accounting_documents) from public, anon, authenticated;

-- One document as the admin UI and API clients see it. p_detail adds duplicates and the history.
create function public.accounting_document_json(d public.accounting_documents, p_detail boolean default false) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', d.id, 'source', d.source, 'status', d.status, 'sendState', d.send_state, 'sendError', d.send_error,
    'fileName', d.file_name, 'mimeType', d.mime_type, 'sizeBytes', d.size_bytes, 'path', d.file_path,
    'supplierName', d.supplier_name, 'invoiceNumber', d.invoice_number, 'documentDate', d.document_date,
    'totalCents', d.total_cents, 'vatCents', d.vat_cents, 'currency', d.currency, 'category', d.category,
    'documentType', d.document_type, 'note', d.note, 'sensitive', d.sensitive, 'extraction', d.extraction, 'extractionStatus', d.extraction_status,
    'emailFrom', d.email_from, 'emailSubject', d.email_subject, 'receivedAt', d.received_at,
    'createdAt', d.created_at, 'updatedAt', d.updated_at, 'editedAt', d.edited_at,
    'createdBy', (select email from auth.users where id = d.created_by),
    'reviewedAt', d.reviewed_at, 'reviewedBy', (select email from auth.users where id = d.reviewed_by), 'rejectReason', d.reject_reason,
    'approvedAt', d.approved_at, 'sentAt', d.sent_at, 'sentTo', d.sent_to, 'sendNo', d.send_no, 'sentNo', d.sent_no,
    'hints', public.accounting_document_hints(d))
  || case when not p_detail then '{}'::jsonb else jsonb_build_object(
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

create function public.accounting_document_audit(d public.accounting_documents, p_actor uuid, p_role public.user_role, p_source text,
  p_action text, p_previous jsonb, p_next jsonb) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (d.tenant_id, p_actor, p_role, p_source, p_action, d.id::text, p_previous, p_next);
$$;
revoke all on function public.accounting_document_audit(public.accounting_documents, uuid, public.user_role, text, text, jsonb, jsonb) from public, anon, authenticated;

-- The document of the tenant, locked for a change, or the not-found error.
create function public.accounting_document_for_update(p_tenant_id uuid, p_document_id uuid) returns public.accounting_documents
language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; begin
  select * into d from public.accounting_documents where id = p_document_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'Document not found' using errcode = 'P0002', hint = 'document_not_found'; end if;
  return d;
end $$;
revoke all on function public.accounting_document_for_update(uuid, uuid) from public, anon, authenticated;

create function public.accounting_document_refuse(p_hint text, p_message text) returns void
language plpgsql set search_path = public, pg_temp as $$
begin raise exception '%', p_message using errcode = case when p_hint in ('target_missing','send_pending','already_sent','invalid_status','duplicate','ai_disabled','not_sendable','sensitive')
  then '55000' else '22023' end, hint = p_hint; end $$;
revoke all on function public.accounting_document_refuse(text, text) from public, anon, authenticated;

-- The configured receipt address of the bookkeeping system (Lexware Office), or null.
create function public.accounting_receipt_email(p_tenant_id uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select nullif(configuration ->> 'receipt_email', '') from public.tenant_integrations
  where tenant_id = p_tenant_id and provider = 'lexware_office' and status = 'connected';
$$;
revoke all on function public.accounting_receipt_email(uuid) from public, anon, authenticated;

-- Whether the tenant switched AI extraction on.
create function public.accounting_ai_enabled(p_tenant_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'document_ai' and status = 'connected');
$$;
revoke all on function public.accounting_ai_enabled(uuid) from public, anon, authenticated;

-- Normalized suggestions (from the Worker's extraction adapters): only known keys with values of the right shape.
create function public.accounting_clean_extraction(p jsonb) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select case when p is null or jsonb_typeof(p) <> 'object' then null else jsonb_strip_nulls(jsonb_build_object(
    'supplierName', case when jsonb_typeof(p -> 'supplierName') = 'string' and length(btrim(p ->> 'supplierName')) between 1 and 200 then btrim(p ->> 'supplierName') end,
    'invoiceNumber', case when jsonb_typeof(p -> 'invoiceNumber') = 'string' and length(btrim(p ->> 'invoiceNumber')) between 1 and 100 then btrim(p ->> 'invoiceNumber') end,
    'documentDate', case when jsonb_typeof(p -> 'documentDate') = 'string' and p ->> 'documentDate' ~ '^\d{4}-\d{2}-\d{2}$'
      and pg_input_is_valid(p ->> 'documentDate', 'date') then p ->> 'documentDate' end,
    'totalCents', case when jsonb_typeof(p -> 'totalCents') = 'number' and (p ->> 'totalCents') ~ '^-?\d{1,11}$' then p -> 'totalCents' end,
    'netCents', case when jsonb_typeof(p -> 'netCents') = 'number' and (p ->> 'netCents') ~ '^-?\d{1,11}$' then p -> 'netCents' end,
    'vatCents', case when jsonb_typeof(p -> 'vatCents') = 'number' and (p ->> 'vatCents') ~ '^-?\d{1,11}$' then p -> 'vatCents' end,
    'vatRates', case when jsonb_typeof(p -> 'vatRates') = 'array' and jsonb_array_length(p -> 'vatRates') <= 5
      and not exists (select 1 from jsonb_array_elements(p -> 'vatRates') r where jsonb_typeof(r) <> 'number') then p -> 'vatRates' end,
    'currency', case when jsonb_typeof(p -> 'currency') = 'string' and p ->> 'currency' ~ '^[A-Z]{3}$' then p ->> 'currency' end,
    'category', case when jsonb_typeof(p -> 'category') = 'string' and length(btrim(p ->> 'category')) between 1 and 60 then btrim(p ->> 'category') end,
    'documentType', case when p ->> 'documentType' in ('invoice','receipt','credit_note','letter','document') then p ->> 'documentType' end,
    'confidence', case when jsonb_typeof(p -> 'confidence') = 'number' and (p ->> 'confidence')::numeric between 0 and 1 then p -> 'confidence' end,
    'provider', case when jsonb_typeof(p -> 'provider') = 'string' and p ->> 'provider' ~ '^[a-z0-9_.-]{1,40}$' then p ->> 'provider' end,
    'model', case when jsonb_typeof(p -> 'model') = 'string' and p ->> 'model' ~ '^[A-Za-z0-9_.:-]{1,80}$' then p ->> 'model' end,
    'extractedAt', to_jsonb(now()))) end;
$$;
revoke all on function public.accounting_clean_extraction(jsonb) from public, anon, authenticated;

-- Fills the empty fields of a document nobody has edited from its suggestions.
create function public.accounting_apply_suggestions(p_document_id uuid) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.accounting_documents d set
    supplier_name = coalesce(d.supplier_name, d.extraction ->> 'supplierName'),
    invoice_number = coalesce(d.invoice_number, d.extraction ->> 'invoiceNumber'),
    document_date = coalesce(d.document_date, (d.extraction ->> 'documentDate')::date),
    total_cents = coalesce(d.total_cents, (d.extraction ->> 'totalCents')::bigint),
    vat_cents = coalesce(d.vat_cents, (d.extraction ->> 'vatCents')::bigint),
    currency = coalesce(d.extraction ->> 'currency', d.currency),
    category = coalesce(d.category, d.extraction ->> 'category'),
    document_type = coalesce(d.document_type, d.extraction ->> 'documentType'),
    updated_at = now()
  where d.id = p_document_id and d.status = 'review' and d.edited_at is null and d.extraction is not null;
$$;
revoke all on function public.accounting_apply_suggestions(uuid) from public, anon, authenticated;

-- Creates a document for an original the Worker stored at p_path, after checking that the object is there with the
-- declared type and size. Queues the AI extraction when the tenant switched it on, the platform's AI is set up
-- (p_ai_ready, from the Worker), no suggestions came along and the document is not marked sensitive. Otherwise the
-- fields are filled in by hand.
create function public.accounting_document_insert(
  p_tenant_id uuid, p_document_id uuid, p_source text, p_path text, p_file_name text, p_mime_type text, p_size_bytes integer,
  p_sha256 text, p_extraction jsonb, p_actor uuid, p_email jsonb, p_sensitive boolean, p_ai_ready boolean
) returns public.accounting_documents language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; v_meta jsonb; v_extraction jsonb := public.accounting_clean_extraction(p_extraction); v_ai boolean; begin
  if p_document_id is null or public.accounting_document_object_tenant('accounting-documents', p_path) is distinct from p_tenant_id
     or split_part(split_part(p_path, '/', 2), '.', 1) <> p_document_id::text then
    raise exception 'Path must be <tenant id>/<document id>.<ext>' using errcode = '22023', hint = 'invalid_file';
  end if;
  select o.metadata into v_meta from storage.objects o where o.bucket_id = 'accounting-documents' and o.name = p_path;
  if not found or coalesce(v_meta ->> 'mimetype', '') <> p_mime_type or coalesce((v_meta ->> 'size')::bigint, -1) <> p_size_bytes then
    raise exception 'Store the original in Storage first' using errcode = '22023', hint = 'invalid_file';
  end if;
  v_ai := v_extraction is null and p_mime_type <> 'application/xml' and not coalesce(p_sensitive, false) and coalesce(p_ai_ready, false)
    and public.accounting_ai_enabled(p_tenant_id);
  insert into public.accounting_documents(id, tenant_id, source, file_path, file_name, mime_type, size_bytes, sha256, extraction, extraction_status,
    email_from, email_subject, email_message_id, received_at, created_by, sensitive)
  values (p_document_id, p_tenant_id, p_source, p_path, left(btrim(regexp_replace(p_file_name, '[[:cntrl:]/\\]', '_', 'g')), 200), p_mime_type,
    p_size_bytes, p_sha256, v_extraction, case when v_extraction is not null then 'done' when v_ai then 'pending' else 'none' end,
    left(p_email ->> 'from', 254), left(p_email ->> 'subject', 300), left(p_email ->> 'messageId', 300), case when p_email is not null then now() end, p_actor,
    coalesce(p_sensitive, false))
  returning * into d;
  if v_extraction is not null then
    perform public.accounting_apply_suggestions(d.id);
    select * into d from public.accounting_documents where id = d.id;
  elsif v_ai then
    perform public.enqueue_integration_job(p_tenant_id, 'document_ai', 'document.extract', 'accounting_document', d.id, '{}'::jsonb, true);
  end if;
  return d;
end $$;
revoke all on function public.accounting_document_insert(uuid, uuid, text, text, text, text, integer, text, jsonb, uuid, jsonb, boolean, boolean) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Service role (admin Worker): upload, inbound mail, the outbox handlers
-- ---------------------------------------------------------------------------------------------
-- An upload by an owner or admin (admin UI, API or AI through POST /api/documents/upload). The Worker checked type,
-- size and content and stored the original; p_extraction carries the fields of an e-invoice XML. p_sensitive keeps a
-- sensitive letter away from the AI from the start; p_ai_ready says whether the platform's AI is set up at all.
create function public.register_accounting_document_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_document_id uuid, p_path text, p_file_name text, p_mime_type text, p_size_bytes integer,
  p_sha256 text, p_extraction jsonb default null, p_source text default 'api', p_sensitive boolean default false, p_ai_ready boolean default false
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; d public.accounting_documents%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  d := public.accounting_document_insert(p_tenant_id, p_document_id, 'upload', p_path, p_file_name, p_mime_type, p_size_bytes, p_sha256,
    p_extraction, p_actor_user_id, null, p_sensitive, p_ai_ready);
  perform public.accounting_document_audit(d, p_actor_user_id, v_role, p_source, 'document.uploaded', null,
    jsonb_build_object('file_name', d.file_name, 'mime_type', d.mime_type, 'size_bytes', d.size_bytes, 'sensitive', d.sensitive));
  return public.accounting_document_json(d, true);
end $$;
revoke all on function public.register_accounting_document_v1(uuid, uuid, uuid, text, text, text, integer, text, jsonb, text, boolean, boolean) from public, anon, authenticated;
grant execute on function public.register_accounting_document_v1(uuid, uuid, uuid, text, text, text, integer, text, jsonb, text, boolean, boolean) to service_role;

-- Where an inbound mail goes: the tenant behind a local part, whether its address is on and who may send. Null for an
-- unknown address.
create function public.accounting_inbound_route_v1(p_local_part text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('tenantId', s.tenant_id, 'tenantActive', t.is_active, 'enabled', s.inbound_enabled, 'senders', to_jsonb(s.inbound_senders))
  from public.accounting_document_settings s join public.tenants t on t.id = s.tenant_id
  where s.inbound_local_part = lower(p_local_part);
$$;
revoke all on function public.accounting_inbound_route_v1(text) from public, anon, authenticated;
grant execute on function public.accounting_inbound_route_v1(text) to service_role;

-- One attachment of an inbound mail that passed the Worker's sender and file checks. The same attachment of the same
-- mail (a redelivery) returns the existing document. At most 100 inbound documents per tenant and day. p_sensitive: the
-- Worker's rule (subject, file name) or a later classifier found a sensitive letter; it is not read by the AI.
-- p_ai_ready: whether the platform's AI is set up.
create function public.receive_accounting_document_v1(
  p_tenant_id uuid, p_document_id uuid, p_path text, p_file_name text, p_mime_type text, p_size_bytes integer, p_sha256 text,
  p_email jsonb, p_extraction jsonb default null, p_sensitive boolean default false, p_ai_ready boolean default false
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; v_settings public.accounting_document_settings%rowtype; begin
  if p_email is null or jsonb_typeof(p_email) <> 'object' or coalesce(p_email ->> 'messageId', '') = '' then
    raise exception 'Inbound mail needs a message id' using errcode = '22023', hint = 'invalid_input';
  end if;
  select s.* into v_settings from public.accounting_document_settings s join public.tenants t on t.id = s.tenant_id and t.is_active
  where s.tenant_id = p_tenant_id for update of s;
  if not found or not v_settings.inbound_enabled then
    raise exception 'Inbound address is switched off' using errcode = '55000', hint = 'inbound_disabled';
  end if;
  select * into d from public.accounting_documents where tenant_id = p_tenant_id and email_message_id = left(p_email ->> 'messageId', 300) and sha256 = p_sha256;
  if found then return public.accounting_document_json(d) || jsonb_build_object('duplicateDelivery', true); end if;
  if (select count(*) from public.accounting_documents where tenant_id = p_tenant_id and source = 'email' and created_at > now() - interval '1 day') >= 100 then
    raise exception 'Too many inbound documents today' using errcode = '54000', hint = 'daily_limit';
  end if;
  d := public.accounting_document_insert(p_tenant_id, p_document_id, 'email', p_path, p_file_name, p_mime_type, p_size_bytes, p_sha256,
    p_extraction, null, p_email, p_sensitive, p_ai_ready);
  perform public.accounting_document_audit(d, null, null, 'api', 'document.received', null,
    jsonb_build_object('file_name', d.file_name, 'email_from', d.email_from, 'sensitive', d.sensitive));
  return public.accounting_document_json(d) || jsonb_build_object('duplicateDelivery', false);
end $$;
revoke all on function public.receive_accounting_document_v1(uuid, uuid, text, text, text, integer, text, jsonb, jsonb, boolean, boolean) from public, anon, authenticated;
grant execute on function public.receive_accounting_document_v1(uuid, uuid, text, text, text, integer, text, jsonb, jsonb, boolean, boolean) to service_role;

-- What a handler needs for one job: the document, the receipt address, the sender and the tenant's name.
create function public.accounting_document_job_context_v1(p_tenant_id uuid, p_document_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'document', (select public.accounting_document_json(d) from public.accounting_documents d where d.id = p_document_id and d.tenant_id = p_tenant_id),
    'receiptEmail', public.accounting_receipt_email(p_tenant_id),
    'tenantName', t.name,
    'sender', jsonb_build_object('name', coalesce(s.sender_name, s.brand_name, t.name),
      'email', case when s.domain_status = 'verified' and lower(split_part(s.sender_email, '@', 2)) = lower(s.email_domain) then s.sender_email end,
      'replyTo', s.reply_to_email))
  from public.tenants t left join public.tenant_email_settings s on s.tenant_id = t.id where t.id = p_tenant_id;
$$;
revoke all on function public.accounting_document_job_context_v1(uuid, uuid) from public, anon, authenticated;
grant execute on function public.accounting_document_job_context_v1(uuid, uuid) to service_role;

-- The mail of send p_send_no was accepted by the mail provider: the document is sent.
create function public.record_accounting_document_sent_v1(p_tenant_id uuid, p_document_id uuid, p_send_no integer, p_to text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; begin
  d := public.accounting_document_for_update(p_tenant_id, p_document_id);
  if p_send_no is null or p_send_no < 1 or p_send_no > d.send_no then raise exception 'Unknown send' using errcode = '22023'; end if;
  update public.accounting_documents set status = 'sent', sent_no = greatest(sent_no, p_send_no), sent_at = now(), sent_to = left(p_to, 254),
    send_state = case when send_no > p_send_no then 'queued' end, send_error = null, updated_at = now()
  where id = d.id returning * into d;
  return public.accounting_document_json(d);
end $$;
revoke all on function public.record_accounting_document_sent_v1(uuid, uuid, integer, text) from public, anon, authenticated;
grant execute on function public.record_accounting_document_sent_v1(uuid, uuid, integer, text) to service_role;

-- A send attempt failed: p_final marks the send as stopped (a human sends again), otherwise the outbox retries.
-- A send that was stopped meanwhile (e.g. the receipt address was removed) stays stopped.
create function public.record_accounting_document_send_failed_v1(p_tenant_id uuid, p_document_id uuid, p_send_no integer, p_message text, p_final boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; begin
  d := public.accounting_document_for_update(p_tenant_id, p_document_id);
  if p_send_no is distinct from d.send_no or d.sent_no >= p_send_no or (not p_final and d.send_state is distinct from 'queued') then
    return public.accounting_document_json(d);
  end if;
  update public.accounting_documents set send_error = left(p_message, 500), send_state = case when p_final then 'failed' else 'queued' end, updated_at = now()
  where id = d.id returning * into d;
  return public.accounting_document_json(d);
end $$;
revoke all on function public.record_accounting_document_send_failed_v1(uuid, uuid, integer, text, boolean) from public, anon, authenticated;
grant execute on function public.record_accounting_document_send_failed_v1(uuid, uuid, integer, text, boolean) to service_role;

-- Result of an extraction: suggestions (status done) or why there are none (failed, unavailable). Fills empty fields
-- of a document nobody has edited yet.
create function public.record_accounting_document_extraction_v1(p_tenant_id uuid, p_document_id uuid, p_status text, p_result jsonb default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; begin
  if p_status is null or p_status not in ('done','failed','unavailable') then raise exception 'Invalid status' using errcode = '22023'; end if;
  d := public.accounting_document_for_update(p_tenant_id, p_document_id);
  -- Marked sensitive while the AI was reading: its answer is dropped.
  update public.accounting_documents set extraction_status = case when d.sensitive then 'none' else p_status end, updated_at = now(),
    extraction = case when p_status = 'done' and not d.sensitive then public.accounting_clean_extraction(p_result) else extraction end
  where id = d.id;
  if p_status = 'done' and not d.sensitive then perform public.accounting_apply_suggestions(d.id); end if;
  select * into d from public.accounting_documents where id = d.id;
  return public.accounting_document_json(d);
end $$;
revoke all on function public.record_accounting_document_extraction_v1(uuid, uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.record_accounting_document_extraction_v1(uuid, uuid, text, jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Members (owners and admins): admin UI, API and AI with the member's token
-- ---------------------------------------------------------------------------------------------
create function public.accounting_document_reader(p_tenant_id uuid) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'Only owners and admins may read documents' using errcode = '42501';
  end if;
end $$;
revoke all on function public.accounting_document_reader(uuid) from public, anon, authenticated;

-- The list (newest first, optionally one status) and the counts per status. Paged by the last row shown: p_before is
-- its created_at, p_before_id its id. Readable while the tenant is suspended.
create function public.list_accounting_documents_v1(p_tenant_id uuid, p_status text default null, p_limit integer default 100,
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
      'queued', count(*) filter (where send_state = 'queued'), 'failed', count(*) filter (where send_state = 'failed'), 'all', count(*))
      from public.accounting_documents where tenant_id = p_tenant_id));
end $$;
revoke all on function public.list_accounting_documents_v1(uuid, text, integer, timestamptz, uuid) from public, anon;
grant execute on function public.list_accounting_documents_v1(uuid, text, integer, timestamptz, uuid) to authenticated;

create function public.get_accounting_document_v1(p_tenant_id uuid, p_document_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; begin
  perform public.accounting_document_reader(p_tenant_id);
  select * into d from public.accounting_documents where id = p_document_id and tenant_id = p_tenant_id;
  if not found then raise exception 'Document not found' using errcode = 'P0002', hint = 'document_not_found'; end if;
  return public.accounting_document_json(d, true);
end $$;
revoke all on function public.get_accounting_document_v1(uuid, uuid) from public, anon;
grant execute on function public.get_accounting_document_v1(uuid, uuid) to authenticated;

-- What needs a human, for the overview: documents to check and sends that stopped.
create function public.accounting_documents_attention_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.accounting_document_reader(p_tenant_id);
  return (select jsonb_build_object('review', count(*) filter (where status = 'review'), 'failed', count(*) filter (where send_state = 'failed'))
    from public.accounting_documents where tenant_id = p_tenant_id);
end $$;
revoke all on function public.accounting_documents_attention_v1(uuid) from public, anon;
grant execute on function public.accounting_documents_attention_v1(uuid) to authenticated;

-- Corrects the fields of a document that is still to be checked. Keys of p_fields: supplierName, invoiceNumber,
-- documentDate (YYYY-MM-DD), totalCents, vatCents, currency, category, documentType, note; null clears a field; sensitive
-- (true/false) marks a sensitive letter that the AI never reads.
create function public.update_accounting_document_v1(p_tenant_id uuid, p_document_id uuid, p_fields jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; d public.accounting_documents%rowtype; v_next public.accounting_documents%rowtype; v_key text; v_text text;
  v_job public.integration_jobs%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  d := public.accounting_document_for_update(p_tenant_id, p_document_id);
  if d.status <> 'review' then perform public.accounting_document_refuse('invalid_status', 'Only a document to be checked can be changed; reopen it first'); end if;
  if p_fields is null or jsonb_typeof(p_fields) <> 'object' then perform public.accounting_document_refuse('invalid_fields', 'fields must be an object'); end if;
  v_next := d;
  for v_key in select jsonb_object_keys(p_fields) loop
    v_text := nullif(btrim(p_fields ->> v_key), '');
    case v_key
      when 'supplierName' then v_next.supplier_name := v_text;
      when 'invoiceNumber' then v_next.invoice_number := v_text;
      when 'category' then v_next.category := v_text;
      when 'note' then v_next.note := v_text;
      when 'documentDate' then
        begin
          v_next.document_date := case when v_text is null then null when v_text ~ '^\d{4}-\d{2}-\d{2}$' then v_text::date end;
        exception when others then v_next.document_date := null;
        end;
        if v_text is not null and (v_next.document_date is null or v_next.document_date not between date '2000-01-01' and current_date + 366) then
          perform public.accounting_document_refuse('invalid_fields', 'documentDate must be a date (YYYY-MM-DD)');
        end if;
      when 'totalCents', 'vatCents' then
        if v_text is not null and (jsonb_typeof(p_fields -> v_key) <> 'number' or v_text !~ '^-?\d{1,11}$') then
          perform public.accounting_document_refuse('invalid_fields', v_key || ' must be a whole number of cents');
        end if;
        if v_key = 'totalCents' then v_next.total_cents := v_text::bigint; else v_next.vat_cents := v_text::bigint; end if;
      when 'currency' then
        if coalesce(v_text, '') !~ '^[A-Z]{3}$' then perform public.accounting_document_refuse('invalid_fields', 'currency must be an ISO code such as EUR'); end if;
        v_next.currency := v_text;
      when 'documentType' then
        if v_text is not null and v_text not in ('invoice','receipt','credit_note','letter','document') then perform public.accounting_document_refuse('invalid_fields', 'unknown documentType'); end if;
        v_next.document_type := v_text;
      when 'sensitive' then
        if jsonb_typeof(p_fields -> v_key) <> 'boolean' then perform public.accounting_document_refuse('invalid_fields', 'sensitive must be true or false'); end if;
        v_next.sensitive := (p_fields ->> v_key)::boolean;
      else perform public.accounting_document_refuse('invalid_fields', 'unknown field ' || v_key);
    end case;
  end loop;
  if (length(v_next.supplier_name) > 200 or length(v_next.invoice_number) > 100 or length(v_next.category) > 60 or length(v_next.note) > 1000) then
    perform public.accounting_document_refuse('invalid_fields', 'a field is too long');
  end if;
  update public.accounting_documents set supplier_name = v_next.supplier_name, invoice_number = v_next.invoice_number, document_date = v_next.document_date,
    total_cents = v_next.total_cents, vat_cents = v_next.vat_cents, currency = v_next.currency, category = v_next.category,
    document_type = v_next.document_type, note = v_next.note, sensitive = v_next.sensitive,
    extraction_status = case when v_next.sensitive and extraction_status = 'pending' then 'none' else extraction_status end,
    edited_at = now(), edited_by = auth.uid(), updated_at = now()
  where id = d.id returning * into v_next;
  -- Marked sensitive: an extraction that has not started yet is cancelled (one that is running drops its answer).
  if v_next.sensitive and not d.sensitive then
    for v_job in update public.integration_jobs set status = 'cancelled', last_error_code = 'sensitive', completed_at = now(), updated_at = now()
        where tenant_id = p_tenant_id and provider = 'document_ai' and kind = 'document.extract' and subject_id = d.id and status in ('pending','held') returning * loop
      perform public.log_integration_event(v_job.tenant_id, v_job.provider, v_job.kind, 'cancelled', v_job.subject_type, v_job.subject_id,
        'sensitive', 'Als sensibel markiert: nicht mit KI auslesen.', jsonb_build_object('source', p_source), v_job.id, auth.uid());
    end loop;
  end if;
  perform public.accounting_document_audit(v_next, auth.uid(), v_role, p_source, 'document.updated',
    jsonb_strip_nulls(jsonb_build_object('supplier_name', d.supplier_name, 'invoice_number', d.invoice_number, 'document_date', d.document_date,
      'total_cents', d.total_cents, 'vat_cents', d.vat_cents, 'category', d.category, 'sensitive', d.sensitive)),
    jsonb_strip_nulls(jsonb_build_object('supplier_name', v_next.supplier_name, 'invoice_number', v_next.invoice_number, 'document_date', v_next.document_date,
      'total_cents', v_next.total_cents, 'vat_cents', v_next.vat_cents, 'category', v_next.category, 'sensitive', v_next.sensitive)));
  return public.accounting_document_json(v_next, true);
end $$;
revoke all on function public.update_accounting_document_v1(uuid, uuid, jsonb, text) from public, anon;
grant execute on function public.update_accounting_document_v1(uuid, uuid, jsonb, text) to authenticated;

-- Queues the mail of a document (send n+1). Refused while a send is still open, for a sent document unless p_resend
-- (the human's explicit "Erneut senden"), and while no receipt address is configured.
create function public.accounting_document_queue_send(d public.accounting_documents, p_role public.user_role, p_source text, p_resend boolean)
returns public.accounting_documents language plpgsql security definer set search_path = public, pg_temp as $$
declare v_next public.accounting_documents%rowtype; v_to text := public.accounting_receipt_email(d.tenant_id); begin
  if d.status not in ('approved','sent') then perform public.accounting_document_refuse('invalid_status', 'Only an approved document can be sent'); end if;
  if not public.accounting_document_sendable(d.document_type) then
    perform public.accounting_document_refuse('not_sendable', 'Only an invoice, receipt or credit note is sent; set the kind of document first');
  end if;
  if d.send_state = 'queued' then perform public.accounting_document_refuse('send_pending', 'This document is already being sent'); end if;
  if d.status = 'sent' and not coalesce(p_resend, false) then perform public.accounting_document_refuse('already_sent', 'This document was sent already; ask explicitly to send it again'); end if;
  if v_to is null then perform public.accounting_document_refuse('target_missing', 'No receipt e-mail address of the bookkeeping system is configured'); end if;
  update public.accounting_documents set send_no = send_no + 1, send_state = 'queued', send_error = null, updated_at = now()
  where id = d.id returning * into v_next;
  perform public.enqueue_integration_job(d.tenant_id, 'lexware_office', 'document.mail', 'accounting_document', d.id,
    jsonb_build_object('sendNo', v_next.send_no), true);
  perform public.accounting_document_audit(v_next, auth.uid(), p_role, p_source,
    case when d.status = 'sent' then 'document.resend_requested' else 'document.send_requested' end,
    jsonb_build_object('status', d.status, 'sent_no', d.sent_no), jsonb_build_object('send_no', v_next.send_no, 'to', v_to));
  return v_next;
end $$;
revoke all on function public.accounting_document_queue_send(public.accounting_documents, public.user_role, text, boolean) from public, anon, authenticated;

-- Approves a checked document (for a letter or other document: files it); with p_send also queues the mail of a
-- bookkeeping document. A document that looks like a duplicate (same file,
-- or same supplier and invoice number) is approved only with p_ignore_duplicate.
create function public.approve_accounting_document_v1(p_tenant_id uuid, p_document_id uuid, p_send boolean default false,
  p_ignore_duplicate boolean default false, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; d public.accounting_documents%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  d := public.accounting_document_for_update(p_tenant_id, p_document_id);
  if d.status <> 'review' then perform public.accounting_document_refuse('invalid_status', 'Only a document to be checked can be approved'); end if;
  if coalesce(p_send, false) and not public.accounting_document_sendable(d.document_type) then
    perform public.accounting_document_refuse('not_sendable', 'Only an invoice, receipt or credit note is sent; set the kind of document first');
  end if;
  if coalesce(p_send, false) and public.accounting_receipt_email(p_tenant_id) is null then
    perform public.accounting_document_refuse('target_missing', 'No receipt e-mail address of the bookkeeping system is configured');
  end if;
  if not coalesce(p_ignore_duplicate, false) and exists (select 1 from jsonb_array_elements(public.accounting_document_hints(d)) h
      where h ->> 'code' in ('duplicate_file','duplicate_invoice')) then
    perform public.accounting_document_refuse('duplicate', 'This document looks like a duplicate; confirm to approve it anyway');
  end if;
  update public.accounting_documents set status = 'approved', approved_at = now(), reviewed_at = now(), reviewed_by = auth.uid(),
    reject_reason = null, extraction_status = case when extraction_status = 'pending' then 'none' else extraction_status end, updated_at = now()
  where id = d.id returning * into d;
  perform public.accounting_document_audit(d, auth.uid(), v_role, p_source, 'document.approved', jsonb_build_object('status', 'review'),
    jsonb_build_object('status', 'approved', 'ignored_duplicate', coalesce(p_ignore_duplicate, false)));
  if coalesce(p_send, false) then d := public.accounting_document_queue_send(d, v_role, p_source, false); end if;
  return public.accounting_document_json(d, true);
end $$;
revoke all on function public.approve_accounting_document_v1(uuid, uuid, boolean, boolean, text) from public, anon;
grant execute on function public.approve_accounting_document_v1(uuid, uuid, boolean, boolean, text) to authenticated;

create function public.reject_accounting_document_v1(p_tenant_id uuid, p_document_id uuid, p_reason text default null, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; d public.accounting_documents%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  d := public.accounting_document_for_update(p_tenant_id, p_document_id);
  if d.status <> 'review' then perform public.accounting_document_refuse('invalid_status', 'Only a document to be checked can be rejected'); end if;
  if length(btrim(coalesce(p_reason, ''))) > 500 then perform public.accounting_document_refuse('invalid_fields', 'reason is too long'); end if;
  update public.accounting_documents set status = 'rejected', reviewed_at = now(), reviewed_by = auth.uid(), reject_reason = nullif(btrim(p_reason), ''),
    extraction_status = case when extraction_status = 'pending' then 'none' else extraction_status end, updated_at = now()
  where id = d.id returning * into d;
  perform public.accounting_document_audit(d, auth.uid(), v_role, p_source, 'document.rejected', jsonb_build_object('status', 'review'),
    jsonb_strip_nulls(jsonb_build_object('status', 'rejected', 'reason', d.reject_reason)));
  return public.accounting_document_json(d, true);
end $$;
revoke all on function public.reject_accounting_document_v1(uuid, uuid, text, text) from public, anon;
grant execute on function public.reject_accounting_document_v1(uuid, uuid, text, text) to authenticated;

-- Back to "zu prüfen": an approved document that is not being sent and was never sent, or a rejected one.
create function public.reopen_accounting_document_v1(p_tenant_id uuid, p_document_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; d public.accounting_documents%rowtype; v_prev text; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  d := public.accounting_document_for_update(p_tenant_id, p_document_id);
  if d.status not in ('approved','rejected') then perform public.accounting_document_refuse('invalid_status', 'Only an approved or rejected document can be reopened'); end if;
  if d.send_state = 'queued' then perform public.accounting_document_refuse('send_pending', 'This document is being sent'); end if;
  v_prev := d.status;
  update public.accounting_documents set status = 'review', approved_at = null, reviewed_at = null, reviewed_by = null, reject_reason = null,
    send_state = null, send_error = null, updated_at = now() where id = d.id returning * into d;
  perform public.accounting_document_audit(d, auth.uid(), v_role, p_source, 'document.reopened', jsonb_build_object('status', v_prev),
    jsonb_build_object('status', 'review'));
  return public.accounting_document_json(d, true);
end $$;
revoke all on function public.reopen_accounting_document_v1(uuid, uuid, text) from public, anon;
grant execute on function public.reopen_accounting_document_v1(uuid, uuid, text) to authenticated;

-- Sends an approved document, again after a stopped send, or (p_resend) a sent document once more.
create function public.send_accounting_document_v1(p_tenant_id uuid, p_document_id uuid, p_resend boolean default false, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; d public.accounting_documents%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  d := public.accounting_document_for_update(p_tenant_id, p_document_id);
  d := public.accounting_document_queue_send(d, v_role, p_source, p_resend);
  return public.accounting_document_json(d, true);
end $$;
revoke all on function public.send_accounting_document_v1(uuid, uuid, boolean, text) from public, anon;
grant execute on function public.send_accounting_document_v1(uuid, uuid, boolean, text) to authenticated;

-- Reads a document again with the AI (e.g. after switching AI extraction on). The human's fields stay.
create function public.request_accounting_document_extraction_v1(p_tenant_id uuid, p_document_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; d public.accounting_documents%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  d := public.accounting_document_for_update(p_tenant_id, p_document_id);
  if not public.accounting_ai_enabled(p_tenant_id) then perform public.accounting_document_refuse('ai_disabled', 'AI extraction is switched off for this tenant'); end if;
  if d.sensitive then perform public.accounting_document_refuse('sensitive', 'A sensitive document is not read by the AI; lift the mark first'); end if;
  if d.mime_type = 'application/xml' or d.status <> 'review' then perform public.accounting_document_refuse('invalid_status', 'Only a document to be checked (PDF or image) can be read again'); end if;
  update public.accounting_documents set extraction_status = 'pending', updated_at = now() where id = d.id returning * into d;
  perform public.enqueue_integration_job(p_tenant_id, 'document_ai', 'document.extract', 'accounting_document', d.id, '{}'::jsonb, true);
  perform public.accounting_document_audit(d, auth.uid(), v_role, p_source, 'document.extraction_requested', null, null);
  return public.accounting_document_json(d, true);
end $$;
revoke all on function public.request_accounting_document_extraction_v1(uuid, uuid, text) from public, anon;
grant execute on function public.request_accounting_document_extraction_v1(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------------------------
-- A fresh, unguessable local part for the inbound address: the tenant's slug (shortened) and 12 random hex digits.
create function public.accounting_new_local_part(p_tenant_id uuid) returns text
language sql volatile security definer set search_path = public, pg_temp as $$
  select coalesce(nullif(left(trim(both '-' from regexp_replace(lower(t.slug), '[^a-z0-9]+', '-', 'g')), 24), ''), 'belege')
    || '-' || encode(extensions.gen_random_bytes(6), 'hex')
  from public.tenants t where t.id = p_tenant_id;
$$;
revoke all on function public.accounting_new_local_part(uuid) from public, anon, authenticated;

create function public.accounting_document_settings_json(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'receiptEmail', (select nullif(configuration ->> 'receipt_email', '') from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'lexware_office'),
    'sendingEnabled', public.accounting_receipt_email(p_tenant_id) is not null,
    'aiExtraction', public.accounting_ai_enabled(p_tenant_id),
    -- The tenant's own verified sender, if any: Lexware accepts mail only from sender addresses released there.
    'tenantSenderEmail', (select case when s.domain_status = 'verified' and lower(split_part(s.sender_email, '@', 2)) = lower(s.email_domain) then s.sender_email end
      from public.tenant_email_settings s where s.tenant_id = p_tenant_id),
    'inbound', (select jsonb_build_object('localPart', s.inbound_local_part, 'enabled', s.inbound_enabled, 'senders', to_jsonb(s.inbound_senders))
      from public.accounting_document_settings s where s.tenant_id = p_tenant_id),
    'canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'));
$$;
revoke all on function public.accounting_document_settings_json(uuid) from public, anon, authenticated;

create function public.get_accounting_document_settings_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.accounting_document_reader(p_tenant_id);
  return public.accounting_document_settings_json(p_tenant_id);
end $$;
revoke all on function public.get_accounting_document_settings_v1(uuid) from public, anon;
grant execute on function public.get_accounting_document_settings_v1(uuid) to authenticated;

-- Changes the settings. Keys of p_settings:
--   receiptEmail         the receipt address of the bookkeeping system (Lexware Office); null or '' switches sending off
--   aiExtraction         true/false: read new PDFs and photos with the AI (suggestions only)
--   inboundEnabled       true/false: accept mail to the inbound address (needs at least one allowed sender)
--   inboundSenders       ["name@example.de", "@example.de"]: who may send to the inbound address
create function public.set_accounting_document_settings_v1(p_tenant_id uuid, p_settings jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_before jsonb; v_after jsonb; v_email text; v_senders text[]; v_job public.integration_jobs%rowtype; v_doc public.accounting_documents%rowtype; v_row public.accounting_document_settings%rowtype;
  v_email_re text := '^[^@\s<>"(),;:\\\[\]]+@[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' or exists (select 1 from jsonb_object_keys(p_settings) k
      where k not in ('receiptEmail','aiExtraction','inboundEnabled','inboundSenders')) then
    perform public.accounting_document_refuse('invalid_settings', 'unknown settings key');
  end if;
  perform 1 from public.tenants where id = p_tenant_id for update;
  v_before := public.accounting_document_settings_json(p_tenant_id) - 'canEdit';

  if p_settings ? 'receiptEmail' then
    v_email := lower(nullif(btrim(p_settings ->> 'receiptEmail'), ''));
    if v_email is not null and (length(v_email) > 254 or v_email !~ v_email_re) then
      perform public.accounting_document_refuse('invalid_email', 'receiptEmail must be an e-mail address');
    end if;
    perform public.save_tenant_integration_v1(auth.uid(), p_tenant_id, 'lexware_office', null,
      case when v_email is null then 'not_connected' else 'connected' end,
      jsonb_build_object('mode', 'receipt_email', 'receipt_email', v_email), null, p_source);
    if v_email is null then
      for v_job in update public.integration_jobs set status = 'cancelled', last_error_code = 'target_missing', completed_at = now(), updated_at = now()
          where tenant_id = p_tenant_id and provider = 'lexware_office' and kind = 'document.mail' and status in ('pending','held') returning * loop
        perform public.log_integration_event(v_job.tenant_id, v_job.provider, v_job.kind, 'cancelled', v_job.subject_type, v_job.subject_id,
          'target_missing', 'Belege-Adresse entfernt.', jsonb_build_object('source', p_source), v_job.id, auth.uid());
      end loop;
      for v_doc in update public.accounting_documents set send_state = 'failed', updated_at = now(),
            send_error = 'Nicht gesendet: die Belege-Adresse von Lexware wurde entfernt. Nach dem Eintragen einer Adresse erneut senden.'
          where tenant_id = p_tenant_id and send_state = 'queued' returning * loop
        perform public.accounting_document_audit(v_doc, auth.uid(), v_role, p_source, 'document.send_stopped', jsonb_build_object('send_state', 'queued'),
          jsonb_build_object('send_state', 'failed', 'send_no', v_doc.send_no, 'reason', 'target_missing'));
      end loop;
    end if;
  end if;
  if p_settings ? 'aiExtraction' then
    if jsonb_typeof(p_settings -> 'aiExtraction') <> 'boolean' then perform public.accounting_document_refuse('invalid_settings', 'aiExtraction must be true or false'); end if;
    perform public.save_tenant_integration_v1(auth.uid(), p_tenant_id, 'document_ai', null,
      case when (p_settings ->> 'aiExtraction')::boolean then 'connected' else 'not_connected' end, null, null, p_source);
    if not (p_settings ->> 'aiExtraction')::boolean then
      update public.accounting_documents set extraction_status = 'none', updated_at = now()
      where tenant_id = p_tenant_id and extraction_status = 'pending';
      for v_job in update public.integration_jobs set status = 'cancelled', last_error_code = 'ai_disabled', completed_at = now(), updated_at = now()
          where tenant_id = p_tenant_id and provider = 'document_ai' and kind = 'document.extract' and status in ('pending','held') returning * loop
        perform public.log_integration_event(v_job.tenant_id, v_job.provider, v_job.kind, 'cancelled', v_job.subject_type, v_job.subject_id,
          'ai_disabled', 'KI-Auslesen ausgeschaltet.', jsonb_build_object('source', p_source), v_job.id, auth.uid());
      end loop;
    end if;
  end if;

  insert into public.accounting_document_settings(tenant_id, inbound_local_part) values (p_tenant_id, public.accounting_new_local_part(p_tenant_id))
  on conflict (tenant_id) do nothing;
  select * into v_row from public.accounting_document_settings where tenant_id = p_tenant_id for update;
  if p_settings ? 'inboundSenders' then
    if jsonb_typeof(p_settings -> 'inboundSenders') <> 'array' or jsonb_array_length(p_settings -> 'inboundSenders') > 20 then
      perform public.accounting_document_refuse('invalid_senders', 'inboundSenders must be a list of at most 20 addresses or domains');
    end if;
    select coalesce(array_agg(distinct lower(btrim(e))), '{}') into v_senders from jsonb_array_elements_text(p_settings -> 'inboundSenders') e where btrim(e) <> '';
    if exists (select 1 from unnest(v_senders) s where length(s) > 254 or not (s ~ v_email_re or ('x' || s) ~ v_email_re)) then
      perform public.accounting_document_refuse('invalid_senders', 'each sender must be name@domain or @domain');
    end if;
    v_row.inbound_senders := v_senders;
  end if;
  if p_settings ? 'inboundEnabled' then
    if jsonb_typeof(p_settings -> 'inboundEnabled') <> 'boolean' then perform public.accounting_document_refuse('invalid_settings', 'inboundEnabled must be true or false'); end if;
    v_row.inbound_enabled := (p_settings ->> 'inboundEnabled')::boolean;
  end if;
  if v_row.inbound_enabled and cardinality(v_row.inbound_senders) = 0 then
    perform public.accounting_document_refuse('senders_required', 'name at least one allowed sender before switching the inbound address on');
  end if;
  update public.accounting_document_settings set inbound_enabled = v_row.inbound_enabled, inbound_senders = v_row.inbound_senders,
    updated_at = now() where tenant_id = p_tenant_id;

  v_after := public.accounting_document_settings_json(p_tenant_id) - 'canEdit';
  if v_after is distinct from v_before then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'document_settings.updated', 'accounting_documents', v_before, v_after);
  end if;
  return public.accounting_document_settings_json(p_tenant_id);
end $$;
revoke all on function public.set_accounting_document_settings_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.set_accounting_document_settings_v1(uuid, jsonb, text) to authenticated;
