-- Network printers without an open tablet (docs/EPSON_NETZDRUCK.md): when a network printer is assigned to the receipt
-- type, the database queues the online receipts itself instead of waiting for Bestellungen to be open on a tablet.
-- * Online till receipt (online_fiscal): when an online order is paid (Stripe/PayPal paid, or "Bar-/Kartenzahlung
--   bestätigen" for cash/card) and its HelloCash sale exists. The printer takes the job once that sale is booked
--   (claim_print_job_v1), so it prints the booked receipt as soon as it is booked; never booked within 30 minutes, it
--   expires as before. Receipts off (no sale row): nothing is queued.
-- * Kitchen ticket (kitchen): when an online cash/card order comes in (status new, payment still open).
-- Theke and phone orders are unchanged: the Theke queues their receipt at checkout as before.
-- No double print: a server job is only ever the first job of its order and receipt type. When a tablet already queued
-- the receipt (or printed it, or took it over to PassPRNT), nothing is queued; at most one job is open per order and type
-- (print_jobs_open_order_uidx), and a tablet that comes later takes the server's job over through
-- request_order_print_v1 (an automatic request returns the open or earlier job). The PassPRNT fallback after 15 seconds
-- stays with the tablet: without an open tablet the job waits at the printer until it prints or expires.
-- Audited as print_job.enqueued (source 'api', no actor, requestedBy 'server'). A failure here never stops the order or
-- the payment: it is raised as a warning only.

create function public.server_enqueue_order_print(p_order public.orders, p_type text, p_trigger text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_printer uuid; v_job public.print_jobs%rowtype; begin
  select a.printer_id into v_printer from public.tenant_printer_assignments a
    join public.tenant_printers p on p.id = a.printer_id and p.enabled
   where a.tenant_id = p_order.tenant_id and a.receipt_type = p_type;
  if v_printer is null then return; end if;
  -- Automatic like a tablet's request without p_reprint: any earlier job of this receipt (open, printed, handed over to
  -- PassPRNT or ended otherwise) is the answer, never a second print.
  if exists (select 1 from public.print_jobs where tenant_id = p_order.tenant_id and receipt_type = p_type and order_id = p_order.id) then
    return;
  end if;
  begin
    insert into public.print_jobs(tenant_id, printer_id, receipt_type, order_id, requested_by)
    values (p_order.tenant_id, v_printer, p_type, p_order.id, null) returning * into v_job;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_order.tenant_id, null, null, 'api', 'print_job.enqueued', v_job.id::text, null,
      jsonb_build_object('receiptType', p_type, 'orderId', p_order.id, 'printerId', v_printer, 'reprint', false,
        'requestedBy', 'server', 'trigger', p_trigger));
  exception when unique_violation then
    -- A tablet queued it at the same moment: its open job prints.
    null;
  end;
end $$;
revoke all on function public.server_enqueue_order_print(public.orders, text, text) from public, anon, authenticated, service_role;

-- Runs after orders_queue_receipts (triggers fire in name order), so the sale row of a payment is already there.
create function public.queue_order_server_print() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.channel is distinct from 'online' then return null; end if;
  begin
    if tg_op = 'INSERT' and new.status = 'new' and new.payment_method in ('cash','card')
       and new.payment_status not in ('paid','failed','refunded') then
      perform public.server_enqueue_order_print(new, 'kitchen', 'order_received');
    end if;
    if new.payment_status = 'paid' and (tg_op = 'INSERT' or old.payment_status is distinct from 'paid') and new.status <> 'cancelled'
       and exists (select 1 from public.order_receipts r where r.tenant_id = new.tenant_id and r.order_id = new.id
         and r.provider = 'hellocash' and r.kind = 'sale' and r.status in ('pending','parked','sending','unknown','issued')) then
      perform public.server_enqueue_order_print(new, 'online_fiscal', 'order_paid');
    end if;
  exception when others then
    raise warning 'server print of order % not queued (%)', new.id, sqlstate;
  end;
  return null;
end $$;
revoke all on function public.queue_order_server_print() from public, anon, authenticated, service_role;
create trigger orders_queue_server_print after insert or update of payment_status on public.orders
  for each row execute function public.queue_order_server_print();
