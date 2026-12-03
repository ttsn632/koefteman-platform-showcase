-- Network printers, part 2 of 2 (docs/EPSON_NETZDRUCK.md): the Theke and Bestellungen send their receipts to the Epson
-- printer assigned to the receipt type and fall back to PassPRNT (docs/THEKE.md) when none is assigned or the printer has
-- not printed within 15 seconds. The tablets that print are run by staff, cashiers and the kitchen too, who may not manage
-- printers, so they get two RPCs of their own on the same queue:
-- * request_order_print_v1 queues the receipt of an order where PassPRNT opened before: 'fiscal' (the till receipt,
--   theke_fiscal for a Theke/phone order, online_fiscal for an online order) or 'kitchen'. At most one open job per order
--   and type, as with enqueue_print_job_v1. An automatic request (p_reprint false) never prints an order twice: when the
--   receipt already printed, or a tablet took it over to PassPRNT, or a job ended in any other way, that job is returned
--   and nothing is queued. "Erneut drucken" (p_reprint true) queues a new job unless one is still open.
-- * order_print_job_v1 reads such a job; with p_fallback it hands the receipt over to PassPRNT, once: a job still waiting
--   is cancelled (the printer can no longer fetch it) and only the first caller gets fallback true. A job the printer
--   holds (leased), printed or whose outcome is unknown is never handed over, so no receipt prints on both.
-- Who may print: the till receipt like order_receipt_v1 (owners, admins, staff and cashiers every order, the kitchen
-- pickup orders only), the kitchen ticket everyone on Bestellungen (owners, admins, staff, cashiers, kitchen).

alter table public.print_jobs add column fallback_at timestamptz;
comment on column public.print_jobs.fallback_at is
  'When a tablet took the receipt over to PassPRNT because the network printer had not printed it in time. Set once.';

-- Same as 202610281501, with fallbackAt.
create or replace function public.print_job_json(j public.print_jobs) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('id', j.id, 'printerId', j.printer_id, 'receiptType', j.receipt_type, 'orderId', j.order_id,
    'orderNumber', (select o.order_number from public.orders o where o.id = j.order_id), 'status', j.status, 'attempts', j.attempts,
    'lastErrorCode', j.last_error_code, 'lastError', j.last_error, 'createdAt', j.created_at, 'printedAt', j.printed_at,
    'fallbackAt', j.fallback_at)
$$;
revoke all on function public.print_job_json(public.print_jobs) from public, anon, authenticated;

-- The caller's role for printing an order's receipt of p_kind, or an insufficient_privilege error. Also validates the
-- declared channel (admin_ui, api, ai).
create function public.order_print_role(p_tenant_id uuid, p_order public.orders, p_kind text, p_source text) returns public.user_role
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; begin
  if p_source is null or p_source not in ('admin_ui','api','ai') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  select tu.role into v_role from public.tenant_users tu join public.tenants t on t.id = tu.tenant_id and t.is_active
    where tu.tenant_id = p_tenant_id and tu.user_id = auth.uid();
  if v_role is null or not (v_role in ('owner','admin','staff','cashier')
     or (v_role = 'kitchen' and (p_kind = 'kitchen' or p_order.order_type = 'pickup'))) then
    raise exception 'Not allowed to print this receipt' using errcode = '42501';
  end if;
  return v_role;
end $$;
revoke all on function public.order_print_role(uuid, public.orders, text, text) from public, anon, authenticated;

create function public.request_order_print_v1(
  p_tenant_id uuid, p_order_id uuid, p_kind text, p_reprint boolean default false, p_source text default 'admin_ui'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_order public.orders%rowtype; v_type text; v_printer uuid; v_job public.print_jobs%rowtype; begin
  if p_kind is null or p_kind not in ('fiscal','kitchen') then raise exception 'Invalid print kind' using errcode = '22023'; end if;
  if not public.has_tenant_role(p_tenant_id, '{owner,admin,staff,cashier,kitchen}') then
    raise exception 'Not allowed to print this receipt' using errcode = '42501';
  end if;
  select * into v_order from public.orders where id = p_order_id and tenant_id = p_tenant_id;
  if not found then raise exception 'Order not found' using errcode = 'P0002'; end if;
  v_role := public.order_print_role(p_tenant_id, v_order, p_kind, p_source);
  if p_kind = 'kitchen' and v_order.status = 'cancelled' then
    raise exception 'This receipt type does not fit the order' using errcode = '22023';
  end if;
  v_type := case when p_kind = 'kitchen' then 'kitchen' when v_order.channel = 'online' then 'online_fiscal' else 'theke_fiscal' end;
  select a.printer_id into v_printer from public.tenant_printer_assignments a
    join public.tenant_printers p on p.id = a.printer_id and p.enabled
   where a.tenant_id = p_tenant_id and a.receipt_type = v_type;
  if v_printer is null then
    return jsonb_build_object('status', 'no_printer', 'queued', false, 'job', null);
  end if;
  -- The open job prints, also for "Erneut drucken"; an automatic request takes the receipt's earlier job (a printed one
  -- first) as its answer.
  select * into v_job from public.print_jobs where tenant_id = p_tenant_id and receipt_type = v_type and order_id = p_order_id
    and status in ('pending','leased');
  if v_job.id is null and not coalesce(p_reprint, false) then
    select * into v_job from public.print_jobs where tenant_id = p_tenant_id and receipt_type = v_type and order_id = p_order_id
    order by (status = 'printed') desc, created_at desc, id desc limit 1;
  end if;
  if v_job.id is not null then
    return jsonb_build_object('status', v_job.status, 'queued', false, 'job', public.print_job_json(v_job));
  end if;
  begin
    insert into public.print_jobs(tenant_id, printer_id, receipt_type, order_id, requested_by)
    values (p_tenant_id, v_printer, v_type, p_order_id, auth.uid()) returning * into v_job;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'print_job.enqueued', v_job.id::text, null,
      jsonb_build_object('receiptType', v_type, 'orderId', p_order_id, 'printerId', v_printer, 'reprint', coalesce(p_reprint, false)));
    return jsonb_build_object('status', v_job.status, 'queued', true, 'job', public.print_job_json(v_job));
  exception when unique_violation then
    select * into v_job from public.print_jobs where tenant_id = p_tenant_id and receipt_type = v_type and order_id = p_order_id
      and status in ('pending','leased');
    return jsonb_build_object('status', v_job.status, 'queued', false, 'job', public.print_job_json(v_job));
  end;
end $$;
revoke all on function public.request_order_print_v1(uuid, uuid, text, boolean, text) from public, anon;
grant execute on function public.request_order_print_v1(uuid, uuid, text, boolean, text) to authenticated;

create function public.order_print_job_v1(p_tenant_id uuid, p_job_id uuid, p_fallback boolean default false, p_source text default 'admin_ui')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_order public.orders%rowtype; v_job public.print_jobs%rowtype; v_prev text; begin
  if not public.has_tenant_role(p_tenant_id, '{owner,admin,staff,cashier,kitchen}') then
    raise exception 'Not allowed to print this receipt' using errcode = '42501';
  end if;
  select * into v_job from public.print_jobs where id = p_job_id and tenant_id = p_tenant_id and order_id is not null;
  if not found then raise exception 'Print job not found' using errcode = 'P0002'; end if;
  select * into v_order from public.orders where id = v_job.order_id;
  v_role := public.order_print_role(p_tenant_id, v_order, case when v_job.receipt_type = 'kitchen' then 'kitchen' else 'fiscal' end, p_source);
  -- Only the handover locks the job: a plain read must not make the printer's claim (skip locked) pass it over.
  if coalesce(p_fallback, false) then
    select * into v_job from public.print_jobs where id = v_job.id for update;
  end if;
  if coalesce(p_fallback, false) and v_job.fallback_at is null
     and (v_job.status in ('pending','cancelled') or (v_job.status = 'failed' and v_job.last_error_code is distinct from 'outcome_unknown')) then
    v_prev := v_job.status;
    update public.print_jobs set fallback_at = now(), updated_at = now(),
      status = case when status = 'pending' then 'cancelled' else status end,
      last_error_code = case when status = 'pending' then 'passprnt_fallback' else last_error_code end,
      last_error = case when status = 'pending' then 'Nicht rechtzeitig am Netzwerkdrucker gedruckt, über PassPRNT gedruckt.' else last_error end,
      completed_at = coalesce(completed_at, now())
    where id = v_job.id returning * into v_job;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'print_job.fallback', v_job.id::text,
      jsonb_build_object('status', v_prev), jsonb_build_object('status', v_job.status, 'printedWith', 'passprnt'));
    return jsonb_build_object('status', v_job.status, 'fallback', true, 'job', public.print_job_json(v_job));
  end if;
  return jsonb_build_object('status', v_job.status, 'fallback', false, 'job', public.print_job_json(v_job));
end $$;
revoke all on function public.order_print_job_v1(uuid, uuid, boolean, text) from public, anon;
grant execute on function public.order_print_job_v1(uuid, uuid, boolean, text) to authenticated;

-- Same as 202610281501, and a job printed again is no longer one a tablet took over to PassPRNT.
create or replace function public.retry_print_job_v1(p_tenant_id uuid, p_job_id uuid, p_source text default 'api')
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
      last_error_code = null, last_error = null, completed_at = null, printed_at = null, fallback_at = null, queued_at = now(),
      updated_at = now(), requested_by = auth.uid()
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
