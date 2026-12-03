-- Z-Bericht from HelloCash as a Beleg (docs/BELEGE.md "Z-Berichte aus HelloCash", docs/HELLOCASH.md "Z-Bericht"). Owner,
-- 13.11.2026: the daily closing (Z-Bon) goes to Lexware automatically, without a review click, so the owner sees what
-- came in. Every morning (first cron tick from 06:00 Berlin time) the admin Worker reads the closings the tenant's
-- HelloCash register finalized since the last one it processed, renders each as a one-page PDF without per-employee
-- figures, stores it as a Beleg (source 'hellocash', kind receipt, category Tageseinnahmen), approves it on its own and
-- queues the mail to the tenant's Lexware receipt address through the existing send path (outbox job document.mail:
-- retries, idempotency key per send, history). Without a receipt address the Beleg is stored and approved but not
-- sent; the admin shows that, and "An Lexware senden" sends it once an address is set.
-- * hellocash_z_reports: one row per HelloCash closing a tenant stored; primary key (tenant, HelloCash closing id), so
--   each Z-Bon becomes at most one Beleg however often a run is repeated. The closing id is HelloCash's stable identity
--   of a Z-Bon; its number counts per register and can repeat after a number-sequence reset.
-- * hellocash_z_report_settings: per tenant the Berlin day of the last claimed run (at most one run per tenant and day)
--   and the outcome of the last run. A row appears with the first run. Always on while HelloCash is connected.
-- * claim_hellocash_z_reports_v1, record_hellocash_z_report_v1, record_hellocash_z_report_run_v1: service role (the
--   Worker). accounting_document_settings_json gains zReports. accounting_documents.source allows 'hellocash'.
-- Explicit GRANT/REVOKE on every new table and function. Replaced functions keep their signature and grants.

alter table public.accounting_documents drop constraint accounting_documents_source_check;
alter table public.accounting_documents add constraint accounting_documents_source_check check (source in ('upload','email','hellocash'));

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
create table public.hellocash_z_report_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  -- The Berlin day of the last claimed run (claim_hellocash_z_reports_v1 claims each tenant at most once a day).
  run_date date,
  -- Outcome of the last run: when it ended, and why it failed (null: it went through).
  checked_at timestamptz,
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z0-9_.:-]{1,64}$'),
  last_error text check (last_error is null or length(last_error) <= 500),
  updated_at timestamptz not null default now()
);
alter table public.hellocash_z_report_settings enable row level security;
create policy hellocash_z_report_settings_select_manager on public.hellocash_z_report_settings for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
revoke all on public.hellocash_z_report_settings from public, anon, authenticated, service_role;
grant select on public.hellocash_z_report_settings to authenticated;
comment on table public.hellocash_z_report_settings is
  'Z-Berichte aus HelloCash: last daily run and its outcome per tenant. Written by the Z-Bericht RPCs only.';

create table public.hellocash_z_reports (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  -- HelloCash's id of the closing (stable, also across number resets): each Z-Bon is stored at most once.
  report_id bigint not null check (report_id > 0),
  report_number integer not null check (report_number > 0),
  closed_at timestamptz not null,
  document_id uuid not null unique references public.accounting_documents(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (tenant_id, report_id)
);
create index hellocash_z_reports_closed_idx on public.hellocash_z_reports(tenant_id, closed_at desc);
alter table public.hellocash_z_reports enable row level security;
create policy hellocash_z_reports_select_manager on public.hellocash_z_reports for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
revoke all on public.hellocash_z_reports from public, anon, authenticated, service_role;
grant select on public.hellocash_z_reports to authenticated;
comment on table public.hellocash_z_reports is
  'HelloCash daily closings (Z-Bon) stored as Belege, one row per closing. Written by record_hellocash_z_report_v1 only.';

-- ---------------------------------------------------------------------------------------------
-- Worker RPCs (service role)
-- ---------------------------------------------------------------------------------------------
-- Claims the day's run for up to p_limit tenants: HelloCash connected, tenant active, not yet run on
-- p_run_date (the Berlin day the Worker's cron tick belongs to, today or, around midnight, yesterday). A tenant is
-- claimed at most once per day, also when ticks overlap; only a run that failed for a passing reason (HelloCash not
-- reachable) is given back by record_hellocash_z_report_run_v1 and claimed again an hour later. Answers
-- [{tenantId, tenantName, alertEmail, lastClosedAt, knownReportIds}]: where its run starts (the newest stored closing),
-- which closings of the last 40 days are stored already, and the tenant's alert address (tenant_alert_settings) for the
-- e-mail when a closing had to be skipped.
create function public.claim_hellocash_z_reports_v1(p_run_date date, p_limit integer default 10) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_today date := (now() at time zone 'Europe/Berlin')::date; v_claimed uuid[]; begin
  if p_run_date is null or p_run_date > v_today or p_run_date < v_today - 1 then
    raise exception 'The run date is the Berlin day of the cron tick' using errcode = '22023', hint = 'invalid_input';
  end if;
  insert into public.hellocash_z_report_settings(tenant_id)
  select i.tenant_id from public.tenant_integrations i join public.tenants t on t.id = i.tenant_id and t.is_active
  where i.provider = 'hellocash' and i.status = 'connected' and i.external_account_id is not null
  on conflict (tenant_id) do nothing;
  with due as (
    select s.tenant_id from public.hellocash_z_report_settings s
    join public.tenant_integrations i on i.tenant_id = s.tenant_id and i.provider = 'hellocash' and i.status = 'connected' and i.external_account_id is not null
    join public.tenants t on t.id = s.tenant_id and t.is_active
    where (s.run_date is null or s.run_date < p_run_date)
      and (s.last_error_code is null or s.checked_at is null or s.checked_at < now() - interval '1 hour')
    order by s.run_date nulls first, s.tenant_id
    limit greatest(1, least(coalesce(p_limit, 10), 50))
    for update of s skip locked
  ), claimed as (
    update public.hellocash_z_report_settings s set run_date = p_run_date, updated_at = now()
    from due where s.tenant_id = due.tenant_id
    returning s.tenant_id
  )
  select coalesce(array_agg(tenant_id), '{}') into v_claimed from claimed;
  return coalesce((select jsonb_agg(jsonb_build_object(
      'tenantId', c.tenant_id,
      'tenantName', (select t.name from public.tenants t where t.id = c.tenant_id),
      'alertEmail', (select a.alert_email from public.tenant_alert_settings a where a.tenant_id = c.tenant_id),
      'lastClosedAt', (select max(z.closed_at) from public.hellocash_z_reports z where z.tenant_id = c.tenant_id),
      'knownReportIds', coalesce((select jsonb_agg(z.report_id order by z.closed_at) from public.hellocash_z_reports z
        where z.tenant_id = c.tenant_id and z.closed_at > now() - interval '40 days'), '[]'::jsonb))
    order by c.tenant_id) from unnest(v_claimed) c(tenant_id)), '[]'::jsonb);
end $$;
revoke all on function public.claim_hellocash_z_reports_v1(date, integer) from public, anon, authenticated;
grant execute on function public.claim_hellocash_z_reports_v1(date, integer) to service_role;

-- Stores one closing as a Beleg: the PDF the Worker put into Storage (<tenant>/<document id>.pdf), registered with
-- source 'hellocash', kind receipt, category Tageseinnahmen, its fields (own business as supplier, number Z-<n>, the
-- closing's Berlin date, gross total and VAT in cents) and its text, approved without a review click, and queued for
-- Lexware when a receipt address is set (accounting_document_queue_send: the existing send path). p_report:
-- {id, number, closedAt, totalCents, vatCents}. A closing stored before answers {duplicate: true, documentId} and
-- changes nothing; the Worker then removes the PDF it just stored.
create function public.record_hellocash_z_report_v1(p_tenant_id uuid, p_report jsonb, p_document_id uuid, p_path text, p_file_name text,
  p_size_bytes integer, p_sha256 text, p_text text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare d public.accounting_documents%rowtype; v_id bigint; v_number integer; v_closed timestamptz; v_total bigint; v_vat bigint;
  v_existing uuid; v_name text; v_queued boolean := false; begin
  begin
    v_id := (p_report ->> 'id')::bigint; v_number := (p_report ->> 'number')::integer; v_closed := (p_report ->> 'closedAt')::timestamptz;
    v_total := (p_report ->> 'totalCents')::bigint; v_vat := (p_report ->> 'vatCents')::bigint;
  exception when others then v_id := null;
  end;
  if p_report is null or jsonb_typeof(p_report) <> 'object' or v_id is null or v_id < 1 or v_number is null or v_number < 1 or v_closed is null
     or v_total is null or v_vat is null or p_document_id is null then
    raise exception 'A closing needs id, number, closedAt, totalCents and vatCents' using errcode = '22023', hint = 'invalid_input';
  end if;
  select name into v_name from public.tenants where id = p_tenant_id and is_active;
  if not found then raise exception 'Tenant not active' using errcode = '55000', hint = 'tenant_inactive'; end if;
  -- One closing of a tenant at a time: a second Worker storing the same closing waits here and then finds it.
  insert into public.hellocash_z_report_settings(tenant_id) values (p_tenant_id) on conflict (tenant_id) do nothing;
  perform 1 from public.hellocash_z_report_settings where tenant_id = p_tenant_id for update;
  select document_id into v_existing from public.hellocash_z_reports where tenant_id = p_tenant_id and report_id = v_id;
  if found then return jsonb_build_object('duplicate', true, 'documentId', v_existing); end if;

  d := public.accounting_document_insert(p_tenant_id, p_document_id, 'hellocash', p_path, p_file_name, 'application/pdf', p_size_bytes, p_sha256,
    null, null, null, false, false, 'receipt');
  update public.accounting_documents set supplier_name = left(btrim(v_name), 200), invoice_number = 'Z-' || v_number,
    document_date = (v_closed at time zone 'Europe/Berlin')::date, total_cents = v_total, vat_cents = v_vat, category = 'Tageseinnahmen',
    text_content = public.accounting_clean_text(p_text), text_status = 'done', text_source = 'pdf_text', text_pages = 1, text_at = now(),
    text_language = 'de', text_engine = 'hellocash',
    status = 'approved', approved_at = now(), reviewed_at = now(), updated_at = now()
  where id = d.id returning * into d;
  insert into public.hellocash_z_reports(tenant_id, report_id, report_number, closed_at, document_id) values (p_tenant_id, v_id, v_number, v_closed, d.id);
  perform public.accounting_document_audit(d, null, null, 'sync', 'document.received', null,
    jsonb_build_object('file_name', d.file_name, 'origin', 'hellocash_z_report', 'report_number', v_number, 'closed_at', v_closed));
  perform public.accounting_document_audit(d, null, null, 'sync', 'document.approved', jsonb_build_object('status', 'review'),
    jsonb_build_object('status', 'approved', 'automatic', true));
  if public.accounting_receipt_email(p_tenant_id) is not null then
    d := public.accounting_document_queue_send(d, null, 'sync', false);
    v_queued := true;
  end if;
  return jsonb_build_object('duplicate', false, 'documentId', d.id, 'queued', v_queued);
end $$;
revoke all on function public.record_hellocash_z_report_v1(uuid, jsonb, uuid, text, text, integer, text, text) from public, anon, authenticated;
grant execute on function public.record_hellocash_z_report_v1(uuid, jsonb, uuid, text, text, integer, text, text) to service_role;

-- The outcome of a tenant's run: p_error_code null when it went through, otherwise a code and the German sentence for
-- the admin (never content of HelloCash's answer). p_retry gives a failed day back (HelloCash or Storage not reachable):
-- the run is claimed again an hour later, not only the next morning. Closings already stored stay stored.
create function public.record_hellocash_z_report_run_v1(p_tenant_id uuid, p_error_code text default null, p_error text default null,
  p_retry boolean default false) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_error_code is not null and p_error_code !~ '^[a-z0-9_.:-]{1,64}$' then
    raise exception 'Invalid error code' using errcode = '22023', hint = 'invalid_input';
  end if;
  update public.hellocash_z_report_settings set checked_at = now(), last_error_code = p_error_code,
    last_error = case when p_error_code is null then null else left(coalesce(p_error, p_error_code), 500) end,
    run_date = case when p_error_code is not null and coalesce(p_retry, false) then null else run_date end, updated_at = now()
  where tenant_id = p_tenant_id;
end $$;
revoke all on function public.record_hellocash_z_report_run_v1(uuid, text, text, boolean) from public, anon, authenticated;
grant execute on function public.record_hellocash_z_report_run_v1(uuid, text, text, boolean) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Settings: zReports in the JSON
-- ---------------------------------------------------------------------------------------------
-- As in 202610211001, plus zReports: whether HelloCash is connected (available), the last run and its error, the newest stored Z-Bericht and how many stored ones are approved but not sent
-- (no receipt address at the time).
create or replace function public.accounting_document_settings_json(p_tenant_id uuid) returns jsonb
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
    'zReports', jsonb_build_object(
      'available', exists (select 1 from public.tenant_integrations i where i.tenant_id = p_tenant_id and i.provider = 'hellocash'
        and i.status = 'connected' and i.external_account_id is not null),
      'runDate', (select z.run_date from public.hellocash_z_report_settings z where z.tenant_id = p_tenant_id),
      'checkedAt', (select z.checked_at from public.hellocash_z_report_settings z where z.tenant_id = p_tenant_id),
      'errorCode', (select z.last_error_code from public.hellocash_z_report_settings z where z.tenant_id = p_tenant_id),
      'error', (select z.last_error from public.hellocash_z_report_settings z where z.tenant_id = p_tenant_id),
      'last', (select jsonb_build_object('number', r.report_number, 'closedAt', r.closed_at, 'documentId', r.document_id, 'status', d.status,
          'sendState', d.send_state, 'totalCents', d.total_cents)
        from public.hellocash_z_reports r join public.accounting_documents d on d.id = r.document_id
        where r.tenant_id = p_tenant_id order by r.closed_at desc, r.report_id desc limit 1),
      'unsent', (select count(*) from public.hellocash_z_reports r join public.accounting_documents d on d.id = r.document_id
        where r.tenant_id = p_tenant_id and d.status = 'approved' and d.send_state is null)),
    'canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'));
$$;
revoke all on function public.accounting_document_settings_json(uuid) from public, anon, authenticated;
