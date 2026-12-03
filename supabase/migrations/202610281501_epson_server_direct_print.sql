-- Network printers (docs/EPSON_NETZDRUCK.md), part 1 of 2: Epson TM-m30II-H with Server Direct Print (SDP). The printer
-- polls the admin Worker over HTTPS (POST /api/print/sdp, HTTP Digest per printer) and gets the oldest due print job
-- as ePOS-Print XML; it reports the outcome with SetResponse. Nothing here changes how the Theke and Bestellungen print
-- today (PassPRNT); part 2 switches the receipts over and keeps PassPRNT as the fallback.
-- * tenant_printers: one row per printer of a tenant. sdp_id is the printer's public login (Digest user name, also the
--   "ID" in the printer's SDP settings); the password lives in Vault only (tenant_printer_secrets, closed to every API
--   role). It is generated here, returned once by upsert_tenant_printer_v1 and never again; the Worker reads it with
--   sdp_printer_credentials_v1 (service role only).
-- * tenant_printer_assignments: which printer prints which receipt type (Theke-Beleg, Online-Kassenbeleg, Küchenbon);
--   at most one printer per type, one printer may serve all three.
-- * print_jobs: the queue. pending -> leased (handed to the printer, waits for its SetResponse) -> printed | failed;
--   pending -> cancelled. At most one open job (pending or leased) per tenant, receipt type and order, and one open
--   test print per printer, so a second request returns the open job instead of printing twice. A lease that runs out
--   without an answer ends as failed 'outcome_unknown' (the paper may be out of the printer); a human prints again.
-- * Owners and admins manage everything through the member RPCs below (admin UI, API and AI alike); every change is
--   written to tenant_admin_audit_events (printer.*, print_job.*), never a password. The Worker uses the service-role
--   RPCs sdp_printer_credentials_v1, claim_print_job_v1 and finish_print_job_v1.

create table public.tenant_printers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  label text not null check (length(btrim(label)) between 1 and 60),
  -- Only the TM-m30II-H is supported so far; other models are added once they are identified and tested.
  model text not null default 'tm_m30ii_h' check (model in ('tm_m30ii_h')),
  paper_width_mm integer not null default 80 check (paper_width_mm in (58, 80)),
  transport text not null default 'sdp' check (transport = 'sdp'),
  sdp_id text not null unique check (sdp_id ~ '^kp[0-9a-f]{12}$'),
  enabled boolean not null default true,
  last_seen_at timestamptz,
  -- The printer's answer to its last job: the ePOS code ('' when it printed) and when it came.
  last_response_code text,
  last_response_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id)
);
alter table public.tenant_printers enable row level security;
create policy tenant_printers_select_manager on public.tenant_printers for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
revoke all on public.tenant_printers from public, anon, authenticated, service_role;
grant select on public.tenant_printers to authenticated;
comment on table public.tenant_printers is
  'Network printers of a tenant (Epson Server Direct Print). Written by the printer RPCs only; the password is in Vault.';

create table public.tenant_printer_secrets (
  printer_id uuid primary key references public.tenant_printers(id) on delete cascade,
  vault_secret_id uuid not null unique,
  updated_at timestamptz not null default now()
);
alter table public.tenant_printer_secrets enable row level security;
revoke all on public.tenant_printer_secrets from public, anon, authenticated, service_role;
comment on table public.tenant_printer_secrets is
  'Vault references of the printers'' SDP passwords. No API role may read it.';

create table public.tenant_printer_assignments (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  receipt_type text not null check (receipt_type in ('theke_fiscal','online_fiscal','kitchen')),
  printer_id uuid not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  primary key (tenant_id, receipt_type),
  foreign key (tenant_id, printer_id) references public.tenant_printers(tenant_id, id) on delete cascade
);
alter table public.tenant_printer_assignments enable row level security;
create policy tenant_printer_assignments_select_manager on public.tenant_printer_assignments for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
revoke all on public.tenant_printer_assignments from public, anon, authenticated, service_role;
grant select on public.tenant_printer_assignments to authenticated;
comment on table public.tenant_printer_assignments is
  'Which printer prints which receipt type. Written by assign_printer_receipt_type_v1 only.';

create table public.print_jobs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  printer_id uuid not null,
  receipt_type text not null check (receipt_type in ('theke_fiscal','online_fiscal','kitchen','test')),
  order_id uuid references public.orders(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending','leased','printed','failed','cancelled')),
  attempts integer not null default 0 check (attempts >= 0),
  max_attempts integer not null default 5 check (max_attempts between 1 and 20),
  next_attempt_at timestamptz not null default now(),
  -- The id of the current hand-over (ePOS printjobid, at most 30 characters); the SetResponse names it.
  printjobid text unique check (printjobid ~ '^kp[0-9a-f]{20}$'),
  leased_until timestamptz,
  last_error_code text,
  last_error text,
  requested_by uuid references auth.users(id) on delete set null,
  -- When the job was last asked for (created or printed again); a job waits at most 30 minutes from then.
  queued_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  printed_at timestamptz,
  completed_at timestamptz,
  check ((receipt_type = 'test') = (order_id is null)),
  foreign key (tenant_id, printer_id) references public.tenant_printers(tenant_id, id) on delete cascade
);
create unique index print_jobs_open_order_uidx on public.print_jobs(tenant_id, receipt_type, order_id)
  where status in ('pending','leased') and order_id is not null;
create unique index print_jobs_open_test_uidx on public.print_jobs(printer_id)
  where status in ('pending','leased') and receipt_type = 'test';
create index print_jobs_due_idx on public.print_jobs(printer_id, next_attempt_at) where status = 'pending';
create index print_jobs_leased_idx on public.print_jobs(printer_id, leased_until) where status = 'leased';
create index print_jobs_tenant_idx on public.print_jobs(tenant_id, created_at desc);
alter table public.print_jobs enable row level security;
create policy print_jobs_select_manager on public.print_jobs for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
revoke all on public.print_jobs from public, anon, authenticated, service_role;
grant select on public.print_jobs to authenticated;
comment on table public.print_jobs is
  'Print queue of the network printers. Written by enqueue/retry/cancel_print_job_v1 and the Worker RPCs only.';

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------
create function public.tenant_printer_json(p public.tenant_printers) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('id', p.id, 'label', p.label, 'model', p.model, 'paperWidthMm', p.paper_width_mm, 'transport', p.transport,
    'sdpId', p.sdp_id, 'enabled', p.enabled, 'lastSeenAt', p.last_seen_at, 'lastResponseCode', p.last_response_code,
    'lastResponseAt', p.last_response_at, 'createdAt', p.created_at)
$$;
revoke all on function public.tenant_printer_json(public.tenant_printers) from public, anon, authenticated;

create function public.print_job_json(j public.print_jobs) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('id', j.id, 'printerId', j.printer_id, 'receiptType', j.receipt_type, 'orderId', j.order_id,
    'orderNumber', (select o.order_number from public.orders o where o.id = j.order_id), 'status', j.status, 'attempts', j.attempts,
    'lastErrorCode', j.last_error_code, 'lastError', j.last_error, 'createdAt', j.created_at, 'printedAt', j.printed_at)
$$;
revoke all on function public.print_job_json(public.print_jobs) from public, anon, authenticated;

-- The printer's SDP password: 24 hex digits (96 bits), short enough for the printer's form (at most 30 characters).
create function public.new_printer_password() returns text
language sql volatile set search_path = public, pg_temp as $$ select encode(extensions.gen_random_bytes(12), 'hex') $$;
revoke all on function public.new_printer_password() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Member RPCs (owners and admins; admin UI, API and AI)
-- ---------------------------------------------------------------------------------------------
-- The tenant's printers (never a password), the assignment per receipt type and the latest 20 jobs.
create function public.list_tenant_printers_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'Only owners and admins may see the printers' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'printers', coalesce((select jsonb_agg(public.tenant_printer_json(p) order by p.created_at, p.id)
      from public.tenant_printers p where p.tenant_id = p_tenant_id), '[]'::jsonb),
    'assignments', coalesce((select jsonb_object_agg(a.receipt_type, a.printer_id)
      from public.tenant_printer_assignments a where a.tenant_id = p_tenant_id), '{}'::jsonb),
    'jobs', coalesce((select jsonb_agg(public.print_job_json(j) order by j.created_at desc, j.id)
      from (select * from public.print_jobs where tenant_id = p_tenant_id order by created_at desc, id limit 20) j), '[]'::jsonb));
end $$;
revoke all on function public.list_tenant_printers_v1(uuid) from public, anon;
grant execute on function public.list_tenant_printers_v1(uuid) to authenticated;

-- Adds a printer (p_printer_id null) or changes one. A new printer gets its SDP login and password; p_reset_password
-- gives an existing one a new password. Only then does the answer carry 'credentials' {sdpId, password}: shown once,
-- never stored outside Vault, never in the audit trail. p_enabled null keeps the state (a new printer is enabled).
create function public.upsert_tenant_printer_v1(
  p_tenant_id uuid, p_printer_id uuid default null, p_label text default null, p_paper_width_mm integer default 80,
  p_model text default 'tm_m30ii_h', p_reset_password boolean default false, p_enabled boolean default null, p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.tenant_printers%rowtype; v_row public.tenant_printers%rowtype;
  v_password text; v_secret uuid; v_label text := btrim(coalesce(p_label, '')); begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if length(v_label) not between 1 and 60 or p_paper_width_mm is null or p_paper_width_mm not in (58, 80)
     or p_model is null or p_model not in ('tm_m30ii_h') then
    raise exception 'Invalid printer' using errcode = '22023';
  end if;
  if p_printer_id is null then
    insert into public.tenant_printers(tenant_id, label, model, paper_width_mm, sdp_id, enabled)
    values (p_tenant_id, v_label, p_model, p_paper_width_mm, 'kp' || encode(extensions.gen_random_bytes(6), 'hex'), coalesce(p_enabled, true))
    returning * into v_row;
  else
    select * into v_prev from public.tenant_printers where id = p_printer_id and tenant_id = p_tenant_id for update;
    if not found then raise exception 'Printer not found' using errcode = 'P0002'; end if;
    update public.tenant_printers set label = v_label, model = p_model, paper_width_mm = p_paper_width_mm,
      enabled = coalesce(p_enabled, enabled), updated_at = now()
    where id = v_prev.id returning * into v_row;
  end if;
  if p_printer_id is null or coalesce(p_reset_password, false) then
    v_password := public.new_printer_password();
    select vault_secret_id into v_secret from public.tenant_printer_secrets where printer_id = v_row.id for update;
    if v_secret is null then
      v_secret := vault.create_secret(v_password, 'print_sdp_password:' || v_row.id::text, 'SDP password of a network printer');
      insert into public.tenant_printer_secrets(printer_id, vault_secret_id) values (v_row.id, v_secret);
    else
      perform vault.update_secret(v_secret, v_password);
      update public.tenant_printer_secrets set updated_at = now() where printer_id = v_row.id;
    end if;
  end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source,
    case when p_printer_id is null then 'printer.created' else 'printer.updated' end, v_row.id::text,
    case when p_printer_id is null then null else jsonb_build_object('label', v_prev.label, 'model', v_prev.model,
      'paperWidthMm', v_prev.paper_width_mm, 'enabled', v_prev.enabled) end,
    jsonb_build_object('label', v_row.label, 'model', v_row.model, 'paperWidthMm', v_row.paper_width_mm, 'enabled', v_row.enabled,
      'sdpId', v_row.sdp_id, 'passwordChanged', v_password is not null));
  -- Disabling through an edit leaves the receipt types and the queue as disable_tenant_printer_v1 does.
  if not v_row.enabled and coalesce(v_prev.enabled, true) then
    perform public.release_printer(v_row, v_role, p_source);
  end if;
  return public.tenant_printer_json(v_row) || case when v_password is null then '{}'::jsonb
    else jsonb_build_object('credentials', jsonb_build_object('sdpId', v_row.sdp_id, 'password', v_password)) end;
end $$;

-- A printer going out of service gives up its receipt types (the Theke falls back to PassPRNT) and its open jobs.
-- Pending jobs are cancelled; leased ones end as failed outcome_unknown (no SetResponse after disable) so the open-job
-- indexes free and retry_print_job_v1 can run once the printer is enabled again.
create function public.release_printer(p public.tenant_printers, p_role public.user_role, p_source text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_types jsonb; begin
  with gone as (delete from public.tenant_printer_assignments where tenant_id = p.tenant_id and printer_id = p.id returning receipt_type)
  select coalesce(jsonb_agg(receipt_type order by receipt_type), '[]'::jsonb) into v_types from gone;
  update public.print_jobs set status = 'cancelled', last_error_code = 'printer_disabled', last_error = 'Drucker deaktiviert.',
    completed_at = now(), updated_at = now(), leased_until = null
  where printer_id = p.id and status = 'pending';
  update public.print_jobs set status = 'failed', last_error_code = 'outcome_unknown',
    last_error = 'Der Drucker wurde deaktiviert, während der Auftrag beim Drucker lag. Bitte am Drucker prüfen, ob gedruckt wurde.',
    completed_at = now(), updated_at = now(), leased_until = null
  where printer_id = p.id and status = 'leased';
  if jsonb_array_length(v_types) > 0 then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p.tenant_id, auth.uid(), p_role, p_source, 'printer.unassigned', p.id::text, jsonb_build_object('receiptTypes', v_types),
      jsonb_build_object('receiptTypes', '[]'::jsonb));
  end if;
end $$;
revoke all on function public.release_printer(public.tenant_printers, public.user_role, text) from public, anon, authenticated, service_role;
revoke all on function public.upsert_tenant_printer_v1(uuid, uuid, text, integer, text, boolean, boolean, text) from public, anon;
grant execute on function public.upsert_tenant_printer_v1(uuid, uuid, text, integer, text, boolean, boolean, text) to authenticated;

-- Takes a printer out of service: it may no longer log in, its receipt types are unassigned, pending jobs are
-- cancelled and leased jobs end as failed outcome_unknown. Enable again with upsert_tenant_printer_v1.
create function public.disable_tenant_printer_v1(p_tenant_id uuid, p_printer_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_row public.tenant_printers%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select * into v_row from public.tenant_printers where id = p_printer_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'Printer not found' using errcode = 'P0002'; end if;
  if v_row.enabled then
    update public.tenant_printers set enabled = false, updated_at = now() where id = v_row.id returning * into v_row;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'printer.disabled', v_row.id::text,
      jsonb_build_object('enabled', true), jsonb_build_object('enabled', false));
    perform public.release_printer(v_row, v_role, p_source);
  end if;
  return public.tenant_printer_json(v_row);
end $$;
revoke all on function public.disable_tenant_printer_v1(uuid, uuid, text) from public, anon;
grant execute on function public.disable_tenant_printer_v1(uuid, uuid, text) to authenticated;

-- Which printer prints p_receipt_type; p_printer_id null removes the assignment (the receipt prints as before).
create function public.assign_printer_receipt_type_v1(p_tenant_id uuid, p_receipt_type text, p_printer_id uuid default null, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev uuid; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_receipt_type is null or p_receipt_type not in ('theke_fiscal','online_fiscal','kitchen') then
    raise exception 'Invalid receipt type' using errcode = '22023';
  end if;
  if p_printer_id is not null and not exists (select 1 from public.tenant_printers where id = p_printer_id and tenant_id = p_tenant_id and enabled) then
    raise exception 'Printer not found or disabled' using errcode = 'P0002';
  end if;
  select printer_id into v_prev from public.tenant_printer_assignments where tenant_id = p_tenant_id and receipt_type = p_receipt_type for update;
  if p_printer_id is null then
    delete from public.tenant_printer_assignments where tenant_id = p_tenant_id and receipt_type = p_receipt_type;
  else
    insert into public.tenant_printer_assignments(tenant_id, receipt_type, printer_id, updated_by)
    values (p_tenant_id, p_receipt_type, p_printer_id, auth.uid())
    on conflict (tenant_id, receipt_type) do update set printer_id = excluded.printer_id, updated_at = now(), updated_by = excluded.updated_by;
  end if;
  if v_prev is distinct from p_printer_id then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'printer.assignment_changed', p_receipt_type,
      jsonb_build_object('printerId', v_prev), jsonb_build_object('printerId', p_printer_id));
  end if;
  return jsonb_build_object('receiptType', p_receipt_type, 'printerId', p_printer_id);
end $$;
revoke all on function public.assign_printer_receipt_type_v1(uuid, text, uuid, text) from public, anon;
grant execute on function public.assign_printer_receipt_type_v1(uuid, text, uuid, text) to authenticated;

-- Queues a print. Receipt types theke_fiscal (Theke/phone order), online_fiscal (online order) and kitchen go to the
-- printer assigned to the type and need the order; 'test' prints a test page on p_printer_id. A fiscal receipt waits in
-- the queue until its sale is booked at the register. When a job for the same order and type (or a test print of the
-- same printer) is still open, that job is returned and nothing is queued twice ('queued' false). Without an assigned
-- printer nothing is queued: status 'no_printer' (the caller prints the old way).
create function public.enqueue_print_job_v1(
  p_tenant_id uuid, p_receipt_type text, p_order_id uuid default null, p_printer_id uuid default null, p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_printer uuid; v_order public.orders%rowtype; v_job public.print_jobs%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_receipt_type is null or p_receipt_type not in ('theke_fiscal','online_fiscal','kitchen','test')
     or (p_receipt_type = 'test') <> (p_order_id is null) or (p_receipt_type = 'test') <> (p_printer_id is not null) then
    raise exception 'Invalid print job' using errcode = '22023';
  end if;
  if p_receipt_type = 'test' then
    select id into v_printer from public.tenant_printers where id = p_printer_id and tenant_id = p_tenant_id and enabled;
    if v_printer is null then raise exception 'Printer not found or disabled' using errcode = 'P0002'; end if;
    select * into v_job from public.print_jobs where printer_id = v_printer and receipt_type = 'test' and status in ('pending','leased');
  else
    select * into v_order from public.orders where id = p_order_id and tenant_id = p_tenant_id;
    if not found then raise exception 'Order not found' using errcode = 'P0002'; end if;
    if (p_receipt_type = 'theke_fiscal' and v_order.channel not in ('counter','phone'))
       or (p_receipt_type = 'online_fiscal' and v_order.channel <> 'online')
       or (p_receipt_type = 'kitchen' and v_order.status = 'cancelled') then
      raise exception 'This receipt type does not fit the order' using errcode = '22023';
    end if;
    select a.printer_id into v_printer from public.tenant_printer_assignments a
      join public.tenant_printers p on p.id = a.printer_id and p.enabled
     where a.tenant_id = p_tenant_id and a.receipt_type = p_receipt_type;
    if v_printer is null then
      return jsonb_build_object('status', 'no_printer', 'queued', false, 'job', null);
    end if;
    select * into v_job from public.print_jobs where tenant_id = p_tenant_id and receipt_type = p_receipt_type and order_id = p_order_id
      and status in ('pending','leased');
  end if;
  if v_job.id is not null then
    return jsonb_build_object('status', v_job.status, 'queued', false, 'job', public.print_job_json(v_job));
  end if;
  begin
    insert into public.print_jobs(tenant_id, printer_id, receipt_type, order_id, requested_by)
    values (p_tenant_id, v_printer, p_receipt_type, p_order_id, auth.uid()) returning * into v_job;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'print_job.enqueued', v_job.id::text, null,
      jsonb_build_object('receiptType', p_receipt_type, 'orderId', p_order_id, 'printerId', v_printer));
    return jsonb_build_object('status', v_job.status, 'queued', true, 'job', public.print_job_json(v_job));
  exception when unique_violation then
    if p_receipt_type = 'test' then
      select * into v_job from public.print_jobs where printer_id = v_printer and receipt_type = 'test' and status in ('pending','leased');
    else
      select * into v_job from public.print_jobs where tenant_id = p_tenant_id and receipt_type = p_receipt_type and order_id = p_order_id
        and status in ('pending','leased');
    end if;
    return jsonb_build_object('status', v_job.status, 'queued', false, 'job', public.print_job_json(v_job));
  end;
end $$;
revoke all on function public.enqueue_print_job_v1(uuid, text, uuid, uuid, text) from public, anon;
grant execute on function public.enqueue_print_job_v1(uuid, text, uuid, uuid, text) to authenticated;

-- Prints a failed or cancelled job again (fresh attempts, same printer, which must be enabled). When another job for
-- the same order and type is already open, that one is returned and nothing changes.
create function public.retry_print_job_v1(p_tenant_id uuid, p_job_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_job public.print_jobs%rowtype; v_open public.print_jobs%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select * into v_job from public.print_jobs where id = p_job_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'Print job not found' using errcode = 'P0002'; end if;
  if v_job.status not in ('failed','cancelled') then
    raise exception 'Only a failed or cancelled print job can be printed again' using errcode = '22023';
  end if;
  if not exists (select 1 from public.tenant_printers where id = v_job.printer_id and enabled) then
    raise exception 'Printer not found or disabled' using errcode = 'P0002';
  end if;
  select * into v_open from public.print_jobs o where o.id <> v_job.id and o.status in ('pending','leased')
    and ((v_job.order_id is not null and o.tenant_id = v_job.tenant_id and o.receipt_type = v_job.receipt_type and o.order_id = v_job.order_id)
      or (v_job.receipt_type = 'test' and o.receipt_type = 'test' and o.printer_id = v_job.printer_id));
  if v_open.id is not null then
    return jsonb_build_object('status', v_open.status, 'queued', false, 'job', public.print_job_json(v_open));
  end if;
  begin
    update public.print_jobs set status = 'pending', attempts = 0, next_attempt_at = now(), printjobid = null, leased_until = null,
      last_error_code = null, last_error = null, completed_at = null, printed_at = null, queued_at = now(), updated_at = now(),
      requested_by = auth.uid()
    where id = v_job.id returning * into v_job;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'print_job.retried', v_job.id::text,
      jsonb_build_object('status', 'failed_or_cancelled'), jsonb_build_object('status', 'pending'));
    return jsonb_build_object('status', v_job.status, 'queued', true, 'job', public.print_job_json(v_job));
  exception when unique_violation then
    select * into v_open from public.print_jobs o where o.id <> v_job.id and o.status in ('pending','leased')
      and ((v_job.order_id is not null and o.tenant_id = v_job.tenant_id and o.receipt_type = v_job.receipt_type and o.order_id = v_job.order_id)
        or (v_job.receipt_type = 'test' and o.receipt_type = 'test' and o.printer_id = v_job.printer_id));
    return jsonb_build_object('status', v_open.status, 'queued', false, 'job', public.print_job_json(v_open));
  end;
end $$;
revoke all on function public.retry_print_job_v1(uuid, uuid, text) from public, anon;
grant execute on function public.retry_print_job_v1(uuid, uuid, text) to authenticated;

-- Removes a job that is still waiting (e.g. the receipt was printed another way). A job already handed to the
-- printer cannot be called back.
create function public.cancel_print_job_v1(p_tenant_id uuid, p_job_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_job public.print_jobs%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select * into v_job from public.print_jobs where id = p_job_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'Print job not found' using errcode = 'P0002'; end if;
  if v_job.status <> 'pending' then raise exception 'Only a waiting print job can be cancelled' using errcode = '22023'; end if;
  update public.print_jobs set status = 'cancelled', last_error_code = 'cancelled_by_user', last_error = 'Verworfen.',
    completed_at = now(), updated_at = now() where id = v_job.id returning * into v_job;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'print_job.cancelled', v_job.id::text,
    jsonb_build_object('status', 'pending'), jsonb_build_object('status', 'cancelled'));
  return jsonb_build_object('status', v_job.status, 'queued', false, 'job', public.print_job_json(v_job));
end $$;
revoke all on function public.cancel_print_job_v1(uuid, uuid, text) from public, anon;
grant execute on function public.cancel_print_job_v1(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Worker RPCs (service role only): the SDP endpoint
-- ---------------------------------------------------------------------------------------------
-- The login of an enabled printer of an active tenant, for the Worker's Digest check; null for any other SDP id.
create function public.sdp_printer_credentials_v1(p_sdp_id text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('printerId', p.id, 'tenantId', p.tenant_id, 'paperWidthMm', p.paper_width_mm, 'password', s.decrypted_secret)
  from public.tenant_printers p
  join public.tenants t on t.id = p.tenant_id and t.is_active
  join public.tenant_printer_secrets r on r.printer_id = p.id
  join vault.decrypted_secrets s on s.id = r.vault_secret_id
  where p.sdp_id = p_sdp_id and p.enabled
$$;
revoke all on function public.sdp_printer_credentials_v1(text) from public, anon, authenticated;
grant execute on function public.sdp_printer_credentials_v1(text) to service_role;

-- A printer asks for work (GetRequest): marks it seen, closes what is overdue and hands over the oldest due job with
-- what the Worker needs to render it, or null when there is nothing to print.
-- * A job handed over earlier without an answer within its lease ends as failed 'outcome_unknown'.
-- * A job that could not be printed within 30 minutes ends as failed 'expired' (a late receipt helps nobody).
-- * A fiscal receipt is due only once its sale is booked (HelloCash sale issued, with its invoice id).
-- The context: kitchen {order, items} in the shape the admin reads orders, fiscal {provider, saleExternalId},
-- test {tenantName, printerLabel}. Also prunes finished jobs after 30 days.
create function public.claim_print_job_v1(p_printer_id uuid, p_lease_seconds integer default 60) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_printer public.tenant_printers%rowtype; v_job public.print_jobs%rowtype; v_context jsonb; begin
  if p_lease_seconds is null or p_lease_seconds not between 10 and 300 then raise exception 'Invalid lease' using errcode = '22023'; end if;
  select * into v_printer from public.tenant_printers where id = p_printer_id and enabled;
  if not found then return null; end if;
  update public.tenant_printers set last_seen_at = now()
  where id = v_printer.id and (last_seen_at is null or last_seen_at < now() - interval '15 seconds');

  update public.print_jobs set status = 'failed', leased_until = null, last_error_code = 'outcome_unknown',
    last_error = 'Der Drucker hat nicht gemeldet, ob gedruckt wurde. Bitte am Drucker prüfen und bei Bedarf erneut drucken.',
    completed_at = now(), updated_at = now()
  where printer_id = v_printer.id and status = 'leased' and leased_until < now();
  update public.print_jobs set status = 'failed', last_error_code = 'expired',
    last_error = case when receipt_type in ('theke_fiscal','online_fiscal') and not exists (select 1 from public.order_receipts r
        where r.tenant_id = print_jobs.tenant_id and r.order_id = print_jobs.order_id and r.provider = 'hellocash' and r.kind = 'sale'
          and r.status = 'issued' and r.external_id is not null)
      then 'Der Beleg wurde nicht rechtzeitig an der Kasse gebucht und daher nicht gedruckt.'
      else 'Der Auftrag konnte 30 Minuten lang nicht gedruckt werden und ist verfallen.' end,
    completed_at = now(), updated_at = now()
  where printer_id = v_printer.id and status = 'pending' and queued_at < now() - interval '30 minutes';

  select j.* into v_job from public.print_jobs j
  where j.printer_id = v_printer.id and j.status = 'pending' and j.next_attempt_at <= now()
    and (j.receipt_type not in ('theke_fiscal','online_fiscal') or exists (select 1 from public.order_receipts r
      where r.tenant_id = j.tenant_id and r.order_id = j.order_id and r.provider = 'hellocash' and r.kind = 'sale'
        and r.status = 'issued' and r.external_id is not null))
  order by j.next_attempt_at, j.queued_at
  limit 1
  for update of j skip locked;
  delete from public.print_jobs where printer_id = v_printer.id and status in ('printed','failed','cancelled') and completed_at < now() - interval '30 days';
  if v_job.id is null then return null; end if;

  update public.print_jobs set status = 'leased', attempts = attempts + 1, printjobid = 'kp' || encode(extensions.gen_random_bytes(10), 'hex'),
    leased_until = now() + make_interval(secs => p_lease_seconds), updated_at = now()
  where id = v_job.id returning * into v_job;
  if v_job.receipt_type = 'test' then
    v_context := jsonb_build_object('tenantName', (select name from public.tenants where id = v_job.tenant_id), 'printerLabel', v_printer.label);
  elsif v_job.receipt_type = 'kitchen' then
    select jsonb_build_object('order', jsonb_build_object('order_number', o.order_number, 'order_type', o.order_type, 'channel', o.channel,
        'payment_method', o.payment_method, 'notes', o.notes, 'created_at', o.created_at),
      'items', coalesce((select jsonb_agg(jsonb_build_object('product_name', i.product_name, 'quantity', i.quantity,
          'options', case when jsonb_typeof(i.options) = 'array' then i.options else '[]'::jsonb end, 'preparation_note', i.preparation_note,
          'loyalty_reward', (select jsonb_build_object('card_name', r.card_name) from public.loyalty_stamp_redemptions r where r.order_item_id = i.id limit 1))
        order by i.created_at, i.id) from public.order_items i where i.order_id = o.id and i.tenant_id = o.tenant_id), '[]'::jsonb))
    into v_context from public.orders o where o.id = v_job.order_id;
  else
    select jsonb_build_object('provider', r.provider, 'saleExternalId', r.external_id) into v_context from public.order_receipts r
    where r.tenant_id = v_job.tenant_id and r.order_id = v_job.order_id and r.provider = 'hellocash' and r.kind = 'sale';
  end if;
  return jsonb_build_object('id', v_job.id, 'tenantId', v_job.tenant_id, 'receiptType', v_job.receipt_type, 'orderId', v_job.order_id,
    'attempts', v_job.attempts, 'maxAttempts', v_job.max_attempts, 'printjobid', v_job.printjobid, 'paperWidthMm', v_printer.paper_width_mm,
    'context', coalesce(v_context, '{}'::jsonb));
end $$;
revoke all on function public.claim_print_job_v1(uuid, integer) from public, anon, authenticated;
grant execute on function public.claim_print_job_v1(uuid, integer) to service_role;

-- The outcome of a hand-over, named by its printjobid: 'printed' or 'failed' from the printer's SetResponse (p_error_code
-- is the ePOS code, e.g. EPTR_REC_EMPTY), or 'retry' from the Worker when it could not render the job (again in 30 s,
-- failed once max_attempts is reached). A late 'printed' still closes a job that ran out of its lease. Returns the new
-- status, or 'lease_lost' for an unknown or finished hand-over. Only the printer's answers ('printed', 'failed') update the
-- printer's last response; the Worker reports what it could not render as 'retry'.
create function public.finish_print_job_v1(
  p_printer_id uuid, p_printjobid text, p_outcome text, p_error_code text default null, p_message text default null
) returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_job public.print_jobs%rowtype; v_status text; -- ePOS codes are upper case (EPTR_REC_EMPTY); anything that is not a short code is reduced to 'unknown'.
  v_code text := case when nullif(p_error_code, '') is null then null when p_error_code ~ '^[A-Za-z0-9_.:-]{1,64}$' then p_error_code else 'unknown' end; begin
  if p_outcome is null or p_outcome not in ('printed','failed','retry') then raise exception 'Invalid outcome' using errcode = '22023'; end if;
  select * into v_job from public.print_jobs where printer_id = p_printer_id and printjobid = p_printjobid for update;
  if not found or not (v_job.status = 'leased' or (v_job.status = 'failed' and v_job.last_error_code = 'outcome_unknown' and p_outcome = 'printed')) then
    return 'lease_lost';
  end if;
  v_status := case when p_outcome = 'printed' then 'printed' when p_outcome = 'failed' or v_job.attempts >= v_job.max_attempts then 'failed' else 'pending' end;
  update public.print_jobs set status = v_status, leased_until = null,
    printjobid = case when v_status = 'pending' then null else printjobid end,
    next_attempt_at = case when v_status = 'pending' then now() + interval '30 seconds' else next_attempt_at end,
    last_error_code = case when v_status = 'printed' then null else v_code end,
    last_error = case when v_status = 'printed' then null else left(p_message, 500) end,
    printed_at = case when v_status = 'printed' then now() end,
    completed_at = case when v_status in ('printed','failed') then now() end,
    updated_at = now()
  where id = v_job.id;
  if p_outcome in ('printed','failed') then
    update public.tenant_printers set last_response_code = coalesce(v_code, ''), last_response_at = now() where id = p_printer_id;
  end if;
  return v_status;
end $$;
revoke all on function public.finish_print_job_v1(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.finish_print_job_v1(uuid, text, text, text, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Rate limit of the SDP endpoint (docs/MISSBRAUCHSSCHUTZ.md): the Worker counts every request per client network
-- under the platform-wide action print_poll. A printer polls every 5 seconds and logs in with Digest (two requests per
-- poll), so a shop with a few printers behind one connection stays well below 1200 in 10 minutes.
-- ---------------------------------------------------------------------------------------------
alter table public.rate_limit_rules drop constraint rate_limit_rules_action_check;
alter table public.rate_limit_rules add constraint rate_limit_rules_action_check
  check (action in ('order_create','checkout_start','invitation_preview','invitation_accept','address_lookup','cart_quote','coupon_attempt',
    'phone_code_send','newsletter_subscribe','print_poll'));
insert into public.rate_limit_rules(tenant_id, action, subject, max_hits, window_seconds) values
  (null, 'print_poll', 'ip', 1200, 600);

-- Same body as 202610192201, with print_poll accepted.
create or replace function public.consume_rate_limit_v1(p_action text, p_client_ip text, p_tenant_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_wait integer; begin
  if p_action is null or p_action not in ('checkout_start','invitation_preview','invitation_accept','address_lookup','print_poll') then
    raise exception 'unknown rate limit action' using errcode = '22023';
  end if;
  -- These actions are platform-wide; p_tenant_id is accepted for later tenant-scoped Worker actions.
  v_wait := public.rate_limit_hit(null, p_action, 'ip', public.rate_limit_network(p_client_ip));
  return jsonb_build_object('allowed', v_wait = 0, 'retryAfterSeconds', v_wait);
end $$;
revoke all on function public.consume_rate_limit_v1(text, text, uuid) from public, anon, authenticated;
grant execute on function public.consume_rate_limit_v1(text, text, uuid) to service_role;
