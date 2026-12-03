-- Receipts of orders in an external cash register (docs/BELEGE_KASSE.md). Industry-neutral core on the integration
-- outbox (202610201401_integration_outbox.sql); HelloCash is the first module (docs/HELLOCASH.md "Belege"). A register
-- signs the receipt with its TSE; the platform only decides when a receipt is due and records what came back.
-- * order_receipts: one row per order, provider and kind ('sale', 'cancellation'), never a second one. The row is the
--   truth about the receipt: 'pending' (due, nothing sent), 'parked' (cash order set aside at the register when it was
--   accepted, waiting for the money), 'sending' (a request is out), 'unknown' (sent, outcome unclear: reconciled
--   against the register before anything is sent again), 'issued', 'failed' (nothing was booked, e.g. the register has
--   no TSE), 'skipped' (not needed any more or done by hand) and 'discarded' (a parked sale given up on cancellation).
--   test_mode and the payment method are frozen when the row is created.
-- * When: a trigger on orders. Online payments (Stripe, PayPal) when paid; cash orders are parked when accepted (live
--   mode only: parking is a fiscal event without a test mode) and booked as cash when the payment is confirmed; a
--   cancelled order or a refunded payment cancels an issued receipt (or discards a parked one). Only while the
--   tenant switched receipts on for that provider ("Belege an HelloCash", off by default) and the platform gate lets
--   the receipt through (platform_receipt_settings, set by the operator: 'off' by default, 'test' for test receipts
--   only, 'live'). A receipt the gate does not let through is never created, so nothing is booked afterwards when the
--   gate opens; receipts that exist (a parked or pending sale, the cancellation of a booked one) are still processed.
--   The Worker has its own gate (HELLOCASH_RECEIPTS) as a second guard. The jobs are not repeatable (retry_safe
--   false): a register has no idempotency key, so a second request is a second signed receipt.
-- * The order flow never waits: the trigger only writes the row and the job, and a failure there is recorded in the
--   sync history instead of stopping the order update.
-- * Owners and admins read the rows (RLS) and decide what the runner cannot (resolve_order_receipt_v1, audited);
--   staff and drivers read the receipt of one order (order_receipt_v1) to hand it over; the guest sees the link on
--   the confirmation page. Explicit grants on every new object (Supabase stops default grants on 2026-10-30).

-- ---------------------------------------------------------------------------------------------
-- Table
-- ---------------------------------------------------------------------------------------------
create table public.order_receipts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  order_id uuid not null,
  provider text not null check (provider ~ '^[a-z][a-z0-9_]{1,31}$'),
  kind text not null check (kind in ('sale','cancellation')),
  status text not null default 'pending'
    check (status in ('pending','parked','sending','unknown','issued','failed','skipped','discarded')),
  test_mode boolean not null,
  payment_method public.payment_method not null,
  -- What the register answered. Ids and numbers as text (registers differ); no provider body is stored.
  external_id text check (length(external_id) between 1 and 64),
  external_number text check (length(external_number) between 1 and 64),
  parked_id text check (length(parked_id) between 1 and 64),
  -- The register account (HelloCash company) the receipt is bound to, stamped when a request first goes out (a
  -- cancellation takes its sale's). Nothing of it is ever sent to another account.
  company_id text check (length(company_id) between 1 and 64),
  -- The digital receipt the customer opens (https link) and the same link as an SVG QR code (data URI).
  receipt_url text check (receipt_url ~ '^https://' and length(receipt_url) <= 2000),
  receipt_qr text check (receipt_qr ~ '^data:image/svg\+xml;base64,[A-Za-z0-9+/=]+$' and length(receipt_qr) <= 200000),
  -- TSE data as the register prints it: {qrCodeData, text, lines: [{label, value}]}.
  signature jsonb check (signature is null or jsonb_typeof(signature) = 'object'),
  gross_cents integer,
  -- Per rate as booked by the register: [{rate, grossCents, netCents, vatCents}].
  taxes jsonb check (taxes is null or jsonb_typeof(taxes) = 'array'),
  -- The lines that were sent, for support and the tax adviser: [{name, quantity, unitCents, taxRate, ...}].
  lines jsonb check (lines is null or jsonb_typeof(lines) = 'array'),
  -- The last request that went out (park, invoice, checkout, cancel), when (reconciliation looks for receipts from
  -- then on) and how often the register was searched for an unclear one.
  request text check (request in ('park','invoice','checkout','cancel')),
  attempted_at timestamptz,
  reconcile_count integer not null default 0 check (reconcile_count >= 0),
  issued_at timestamptz,
  error_code text,
  error_message text check (length(error_message) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, order_id, provider, kind),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id) on delete cascade
);
create index order_receipts_tenant_idx on public.order_receipts(tenant_id, provider, updated_at desc);
create index order_receipts_attention_idx on public.order_receipts(tenant_id, provider, status)
  where status in ('pending','parked','sending','unknown','failed');
alter table public.order_receipts enable row level security;
create policy order_receipts_select_manager on public.order_receipts for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
-- Explicit grants: owners and admins read through RLS, nobody writes through the API; the runner and the member
-- RPCs below are the only writers.
revoke all on public.order_receipts from public, anon, authenticated, service_role;
grant select on public.order_receipts to authenticated;
comment on table public.order_receipts is
  'Receipts of orders in an external cash register (one per order, provider and kind). Written by the receipt trigger and RPCs only.';

-- The register account the tenant is connected to now (null when never connected).
create function public.receipt_company(p_tenant_id uuid, p_provider text) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select external_account_id from public.tenant_integrations where tenant_id = p_tenant_id and provider = p_provider $$;
revoke all on function public.receipt_company(uuid, text) from public, anon, authenticated;

-- Providers that can book receipts. A module adds itself here when it can.
create function public.receipt_provider_supported(p_provider text) returns boolean
language sql immutable set search_path = public, pg_temp as $$ select p_provider in ('hellocash') $$;
revoke all on function public.receipt_provider_supported(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Platform gate (operator)
-- ---------------------------------------------------------------------------------------------
-- Which receipts the platform lets through to a register: 'off' (default, none), 'test' (test receipts only) or
-- 'live' (test and live; only after the register's TSE and the tax adviser). One row; nobody but the operator changes
-- it: set_platform_receipt_gate_v1 (service role or SQL), audited in platform_audit_events. The trigger below creates
-- no receipt the gate does not let through.
create table public.platform_receipt_settings (
  id boolean primary key default true check (id),
  gate text not null default 'off' check (gate in ('off','test','live')),
  updated_at timestamptz not null default now(),
  updated_by text
);
insert into public.platform_receipt_settings(id) values (true);
alter table public.platform_receipt_settings enable row level security;
revoke all on public.platform_receipt_settings from public, anon, authenticated, service_role;
comment on table public.platform_receipt_settings is
  'Platform gate for cash-register receipts (off/test/live). Operator only, through set_platform_receipt_gate_v1.';

-- The current gate. Service role only (the admin Worker shows it).
create function public.get_platform_receipt_gate_v1() returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select gate from public.platform_receipt_settings where id), 'off');
$$;
revoke all on function public.get_platform_receipt_gate_v1() from public, anon, authenticated;
grant execute on function public.get_platform_receipt_gate_v1() to service_role;

-- The operator sets the gate. Opening it never books receipts of orders from before: only orders from then on get
-- receipts. Audited when it changes. Service role only.
create function public.set_platform_receipt_gate_v1(p_gate text, p_source text default 'sql', p_actor text default null)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_prev text; begin
  if p_gate is null or p_gate not in ('off','test','live') or p_source is null or p_source not in ('sql','api','ai') then
    raise exception 'Invalid receipt gate' using errcode = '22023';
  end if;
  select gate into v_prev from public.platform_receipt_settings where id for update;
  if v_prev is distinct from p_gate then
    update public.platform_receipt_settings set gate = p_gate, updated_at = now(), updated_by = left(nullif(btrim(p_actor), ''), 80) where id;
    insert into public.platform_audit_events(actor, source, action, previous, next)
    values (left(nullif(btrim(p_actor), ''), 80), p_source, 'platform_receipt_gate.updated', jsonb_build_object('gate', v_prev), jsonb_build_object('gate', p_gate));
  end if;
  return p_gate;
end $$;
revoke all on function public.set_platform_receipt_gate_v1(text, text, text) from public, anon, authenticated;
grant execute on function public.set_platform_receipt_gate_v1(text, text, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- When a receipt is due (trigger on orders)
-- ---------------------------------------------------------------------------------------------
-- For every provider the tenant switched receipts on for, and every provider that already has a receipt of this order
-- (switching receipts off stops new receipts, never the cancellation or checkout of one that exists):
-- * sale due (switched on and let through by the platform gate only): an online payment is paid, a cash payment is
--   confirmed (paid), or a cash order is accepted while the provider is live (park it now, book it when the money
--   comes). Only at that moment: an order paid or accepted while receipts were off or the gate was closed gets none
--   later. One row, created once; a payment that arrives for a parked or still pending sale queues the job again (it
--   folds into an open one).
-- * cancelled order or refunded payment: a cancellation row and job when a sale row exists that is not done
--   without a receipt; the handler decides (cancel the receipt, discard the parked one, or nothing was booked).
-- The order update never fails because of this: an error is written to the sync history.
create function public.queue_order_receipts() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare i record; v_sale public.order_receipts%rowtype; v_test boolean; v_cancel boolean; v_newly_paid boolean;
  v_newly_accepted boolean; v_gate text; begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status and new.payment_status is not distinct from old.payment_status then
    return null;
  end if;
  v_cancel := new.status = 'cancelled' or new.payment_status = 'refunded';
  v_newly_paid := new.payment_status = 'paid' and (tg_op = 'INSERT' or old.payment_status is distinct from 'paid');
  v_newly_accepted := new.status in ('confirmed','in_preparation','ready','picked_up','delivered')
    and (tg_op = 'INSERT' or old.status not in ('confirmed','in_preparation','ready','picked_up','delivered'));
  v_gate := coalesce((select gate from public.platform_receipt_settings where id), 'off');
  for i in select t.provider, t.configuration, t.configuration ->> 'receipts_enabled' = 'true' as enabled from public.tenant_integrations t
    where t.tenant_id = new.tenant_id and public.receipt_provider_supported(t.provider)
      and (t.configuration ->> 'receipts_enabled' = 'true'
        or exists (select 1 from public.order_receipts r where r.tenant_id = new.tenant_id and r.order_id = new.id and r.provider = t.provider)) loop
    begin
      v_test := coalesce((i.configuration ->> 'test_mode')::boolean, true);
      select * into v_sale from public.order_receipts
      where tenant_id = new.tenant_id and order_id = new.id and provider = i.provider and kind = 'sale' for update;
      if not v_cancel then
        if v_sale.id is null and i.enabled and (v_gate = 'live' or (v_gate = 'test' and v_test))
           and (v_newly_paid or (new.payment_method = 'cash' and v_newly_accepted and not v_test)) then
          insert into public.order_receipts(tenant_id, order_id, provider, kind, test_mode, payment_method)
          values (new.tenant_id, new.id, i.provider, 'sale', v_test, new.payment_method);
          perform public.enqueue_integration_job(new.tenant_id, i.provider, 'receipt.sale', 'order', new.id, '{}'::jsonb, false);
        elsif v_sale.id is not null and v_newly_paid and v_sale.status in ('pending','parked','sending','unknown') then
          perform public.enqueue_integration_job(new.tenant_id, i.provider, 'receipt.sale', 'order', new.id, '{}'::jsonb, false);
        end if;
      elsif v_sale.id is not null and v_sale.status not in ('skipped','discarded') then
        insert into public.order_receipts(tenant_id, order_id, provider, kind, test_mode, payment_method, company_id)
        values (new.tenant_id, new.id, i.provider, 'cancellation', v_sale.test_mode, v_sale.payment_method, v_sale.company_id)
        on conflict (tenant_id, order_id, provider, kind) do nothing;
        if found then
          perform public.enqueue_integration_job(new.tenant_id, i.provider, 'receipt.cancel', 'order', new.id, '{}'::jsonb, false);
        end if;
      end if;
    exception when others then
      perform public.log_integration_event(new.tenant_id, i.provider, 'receipt.queue', 'failed', 'order', new.id, 'queue_failed',
        'Der Beleg dieser Bestellung konnte nicht vorgemerkt werden. Bitte die Bestellung prüfen.', jsonb_build_object('sqlstate', sqlstate));
    end;
  end loop;
  return null;
end $$;
revoke all on function public.queue_order_receipts() from public, anon, authenticated;
create trigger orders_queue_receipts after insert or update of status, payment_status on public.orders
  for each row execute function public.queue_order_receipts();

-- ---------------------------------------------------------------------------------------------
-- Runner (service role)
-- ---------------------------------------------------------------------------------------------
-- A receipt row as the runner and the member RPCs return it.
create function public.order_receipt_json(r public.order_receipts) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select case when r.id is null then null else jsonb_build_object('id', r.id, 'provider', r.provider, 'kind', r.kind, 'status', r.status,
    'testMode', r.test_mode, 'paymentMethod', r.payment_method, 'externalId', r.external_id, 'externalNumber', r.external_number,
    'parkedId', r.parked_id, 'companyId', r.company_id, 'request', r.request, 'receiptUrl', r.receipt_url, 'receiptQr', r.receipt_qr, 'signature', r.signature, 'grossCents', r.gross_cents,
    'taxes', r.taxes, 'attemptedAt', r.attempted_at, 'reconcileCount', r.reconcile_count, 'issuedAt', r.issued_at,
    'errorCode', r.error_code, 'errorMessage', r.error_message, 'createdAt', r.created_at, 'updatedAt', r.updated_at) end;
$$;
revoke all on function public.order_receipt_json(public.order_receipts) from public, anon, authenticated;

-- Everything a receipt job needs, read at the time it runs: the order with its lines (options as recorded at
-- ordering, whether a line is a menu or a loyalty reward), the VAT breakdown the customer saw, the provider's article
-- ids of the products involved, both receipt rows and the provider's current test mode. Service role only.
create function public.order_receipt_job_context_v1(p_tenant_id uuid, p_provider text, p_order_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare o public.orders%rowtype; v_sale public.order_receipts%rowtype; v_cancel public.order_receipts%rowtype; v_items jsonb; v_articles jsonb; begin
  select * into o from public.orders where id = p_order_id and tenant_id = p_tenant_id;
  if not found then return jsonb_build_object('order', null); end if;
  select * into v_sale from public.order_receipts where tenant_id = p_tenant_id and order_id = o.id and provider = p_provider and kind = 'sale';
  select * into v_cancel from public.order_receipts where tenant_id = p_tenant_id and order_id = o.id and provider = p_provider and kind = 'cancellation';
  select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'productId', i.product_id, 'name', i.product_name, 'quantity', i.quantity,
      'unitPriceCents', i.unit_price_cents, 'lineTotalCents', i.line_total_cents, 'taxRate', i.tax_rate,
      'options', case when jsonb_typeof(i.options) = 'array' then i.options else '[]'::jsonb end,
      'isMenu', exists (select 1 from public.product_bundles b where b.tenant_id = i.tenant_id and b.product_id = i.product_id)
        or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(i.options) = 'array' then i.options else '[]'::jsonb end) x where x ? 'included_cents'),
      'isReward', exists (select 1 from public.loyalty_stamp_redemptions r where r.order_item_id = i.id))
    order by i.created_at, i.id), '[]'::jsonb)
  into v_items from public.order_items i where i.order_id = o.id and i.tenant_id = o.tenant_id;
  select coalesce(jsonb_object_agg(m.product_id::text, m.external_id), '{}'::jsonb) into v_articles
  from public.product_external_mappings m
  where m.tenant_id = p_tenant_id and m.provider = p_provider and m.external_id is not null and m.product_id in (
    select i.product_id from public.order_items i where i.order_id = o.id and i.tenant_id = o.tenant_id and i.product_id is not null
    union
    select (x ->> 'product_id')::uuid from public.order_items i
      cross join lateral jsonb_array_elements(case when jsonb_typeof(i.options) = 'array' then i.options else '[]'::jsonb end) x
    where i.order_id = o.id and i.tenant_id = o.tenant_id and (x ->> 'product_id') ~* '^[0-9a-f-]{36}$');
  return jsonb_build_object(
    'order', jsonb_build_object('id', o.id, 'orderNumber', o.order_number::text, 'status', o.status, 'paymentMethod', o.payment_method,
      'paymentStatus', o.payment_status, 'orderType', o.order_type, 'totalCents', o.total_cents, 'deliveryFeeCents', o.delivery_fee_cents,
      'discountCents', o.discount_cents, 'createdAt', o.created_at),
    'items', v_items, 'vat', public.order_vat_breakdown(o.id), 'articles', v_articles,
    'sale', public.order_receipt_json(v_sale), 'cancellation', public.order_receipt_json(v_cancel),
    'companyId', public.receipt_company(p_tenant_id, p_provider),
    'testMode', (select coalesce((t.configuration ->> 'test_mode')::boolean, true) from public.tenant_integrations t
      where t.tenant_id = p_tenant_id and t.provider = p_provider));
end $$;
revoke all on function public.order_receipt_job_context_v1(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.order_receipt_job_context_v1(uuid, text, uuid) to service_role;

-- The runner records a step of a receipt, only while the row still has one of p_from (a human decision or another
-- runner meanwhile wins; false then). p_data sets the fields it names (camelCase as in order_receipt_json; null
-- clears); 'attemptedAt': 'now' stamps the database time. A step that reaches the register binds the row to the
-- connected account; a row bound to another account only takes steps that send nothing (pending, failed, skipped)
-- and always keeps error code company_changed, so a late answer never hides it from a human.
-- Returns whether the row was changed. Service role only.
create function public.record_order_receipt_v1(p_receipt_id uuid, p_from text[], p_status text, p_data jsonb default '{}'::jsonb)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare d jsonb := coalesce(p_data, '{}'::jsonb); v_row public.order_receipts%rowtype; v_company text; begin
  if p_status is null or p_status not in ('pending','parked','sending','unknown','issued','failed','skipped','discarded')
     or p_from is null or jsonb_typeof(d) <> 'object'
     or exists (select 1 from jsonb_object_keys(d) k where k not in ('externalId','externalNumber','parkedId','request','receiptUrl','receiptQr','signature',
       'grossCents','taxes','lines','attemptedAt','reconcileCount','issuedAt','errorCode','errorMessage')) then
    raise exception 'Invalid receipt record' using errcode = '22023';
  end if;
  select public.receipt_company(x.tenant_id, x.provider) into v_company from public.order_receipts x where x.id = p_receipt_id;
  update public.order_receipts r set
    status = p_status,
    external_id = case when d ? 'externalId' then d ->> 'externalId' else r.external_id end,
    external_number = case when d ? 'externalNumber' then d ->> 'externalNumber' else r.external_number end,
    parked_id = case when d ? 'parkedId' then d ->> 'parkedId' else r.parked_id end,
    request = case when d ? 'request' then d ->> 'request' else r.request end,
    receipt_url = case when d ? 'receiptUrl' then d ->> 'receiptUrl' else r.receipt_url end,
    receipt_qr = case when d ? 'receiptQr' then d ->> 'receiptQr' else r.receipt_qr end,
    signature = case when d ? 'signature' then nullif(d -> 'signature', 'null'::jsonb) else r.signature end,
    gross_cents = case when d ? 'grossCents' then (d ->> 'grossCents')::integer else r.gross_cents end,
    taxes = case when d ? 'taxes' then nullif(d -> 'taxes', 'null'::jsonb) else r.taxes end,
    lines = case when d ? 'lines' then nullif(d -> 'lines', 'null'::jsonb) else r.lines end,
    attempted_at = case when d ->> 'attemptedAt' = 'now' then now() when d ? 'attemptedAt' then (d ->> 'attemptedAt')::timestamptz else r.attempted_at end,
    reconcile_count = case when d ? 'reconcileCount' then (d ->> 'reconcileCount')::integer else r.reconcile_count end,
    issued_at = case when p_status = 'issued' and r.issued_at is null then coalesce((d ->> 'issuedAt')::timestamptz, now())
      when d ? 'issuedAt' then (d ->> 'issuedAt')::timestamptz else r.issued_at end,
    error_code = case when r.company_id is not null and r.company_id is distinct from v_company then 'company_changed'
      when d ? 'errorCode' then public.integration_code(d ->> 'errorCode') else r.error_code end,
    error_message = case when r.company_id is not null and r.company_id is distinct from v_company then 'Andere HelloCash-Firma verbunden: Dieser Beleg gehört zur bisherigen Firma und wird nicht an die neue geschickt. Bitte in der bisherigen Firma von Hand erledigen.'
      when d ? 'errorMessage' then left(d ->> 'errorMessage', 500) else r.error_message end,
    company_id = case when p_status in ('parked','sending','unknown','issued','discarded') then coalesce(r.company_id, v_company) else r.company_id end,
    updated_at = now()
  where r.id = p_receipt_id and r.status = any(p_from)
    and (r.company_id is null or r.company_id is not distinct from v_company or p_status in ('pending','failed','skipped'))
  returning * into v_row;
  if not found then return false; end if;
  if p_status in ('issued','failed','unknown','discarded') then
    perform public.log_integration_event(v_row.tenant_id, v_row.provider, 'receipt.' || v_row.kind,
      case p_status when 'issued' then 'succeeded' when 'discarded' then 'succeeded' when 'failed' then 'failed' else 'info' end,
      'order', v_row.order_id, v_row.error_code,
      case p_status
        when 'issued' then case v_row.kind when 'sale' then 'Beleg gebucht' else 'Storno gebucht' end
          || coalesce(' (Nr. ' || v_row.external_number || ')', '') || case when v_row.test_mode then ', Testbeleg.' else '.' end
        when 'discarded' then 'Geparkter Beleg verworfen.'
        else v_row.error_message end,
      jsonb_build_object('receiptId', v_row.id, 'status', p_status));
  end if;
  return true;
end $$;
revoke all on function public.record_order_receipt_v1(uuid, text[], text, jsonb) from public, anon, authenticated;
grant execute on function public.record_order_receipt_v1(uuid, text[], text, jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Members
-- ---------------------------------------------------------------------------------------------
-- Owners and admins switch receipts for a provider on or off ("Belege an HelloCash"). Off by default; only for a
-- provider that was connected once. Switching off stops new receipts; receipts already due are still booked or
-- cancelled. Audited; member RPC for the admin UI, API and AI.
create function public.set_order_receipts_enabled_v1(p_tenant_id uuid, p_provider text, p_enabled boolean, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_row public.tenant_integrations%rowtype; v_prev boolean; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_enabled is null or not public.receipt_provider_supported(coalesce(p_provider, '')) then
    raise exception 'Invalid receipt setting' using errcode = '22023';
  end if;
  select * into v_row from public.tenant_integrations where tenant_id = p_tenant_id and provider = p_provider for update;
  if v_row.id is null or v_row.external_account_id is null then raise exception 'Integration is not connected' using errcode = 'P0002'; end if;
  v_prev := coalesce(v_row.configuration ->> 'receipts_enabled' = 'true', false);
  if v_prev is distinct from p_enabled then
    update public.tenant_integrations set configuration = configuration || jsonb_build_object('receipts_enabled', p_enabled), updated_at = now()
    where id = v_row.id;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'integration.receipts_changed', p_provider,
      jsonb_build_object('receipts_enabled', v_prev), jsonb_build_object('receipts_enabled', p_enabled));
    perform public.log_integration_event(p_tenant_id, p_provider, 'receipt.setting', 'info', null, null, null,
      case when p_enabled then 'Belege eingeschaltet.' else 'Belege ausgeschaltet.' end,
      jsonb_build_object('enabled', p_enabled, 'source', p_source), null, auth.uid());
  end if;
  return jsonb_build_object('provider', p_provider, 'receiptsEnabled', p_enabled);
end $$;
revoke all on function public.set_order_receipts_enabled_v1(uuid, text, boolean, text) from public, anon;
grant execute on function public.set_order_receipts_enabled_v1(uuid, text, boolean, text) to authenticated;

-- The receipts of one order for whoever hands it over or answers the customer: owners, admins and staff for every
-- order, drivers for deliveries (they collect cash at the door). Kitchen sees no prices and gets nothing. Includes
-- the TSE data so a receipt can be shown or printed. Member RPC for the admin UI, API and AI.
create function public.order_receipt_v1(p_tenant_id uuid, p_order_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare o public.orders%rowtype; begin
  select * into o from public.orders where id = p_order_id and tenant_id = p_tenant_id;
  if not found then raise exception 'Order not found' using errcode = 'P0002'; end if;
  if not (public.has_tenant_role(p_tenant_id, '{owner,admin,staff}')
     or (public.has_tenant_role(p_tenant_id, '{driver}') and o.order_type = 'delivery')) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'enabled', exists (select 1 from public.tenant_integrations t where t.tenant_id = p_tenant_id and public.receipt_provider_supported(t.provider)
      and t.configuration ->> 'receipts_enabled' = 'true'),
    'receipts', coalesce((select jsonb_agg(public.order_receipt_json(r) order by r.kind desc, r.created_at)
      from public.order_receipts r where r.tenant_id = p_tenant_id and r.order_id = p_order_id), '[]'::jsonb));
end $$;
revoke all on function public.order_receipt_v1(uuid, uuid) from public, anon;
grant execute on function public.order_receipt_v1(uuid, uuid) to authenticated;

-- A human decides what the runner cannot (owners and admins, audited):
--   reconcile  an unclear receipt ('unknown', or 'sending' left by an interrupted run): search the register again
--   reissue    'unknown', 'sending' or 'failed': the person checked the register, there is no receipt; book again
--   dismiss    'pending', 'parked', 'unknown', 'sending' or 'failed': done by hand at the register, nothing more here
--   acknowledge an issued receipt with a warning (e.g. HelloCash booked another amount, or found it twice): the person
--              checked it in the register; the warning goes away
-- Refused while a job of the receipt is running. A sale of a cancelled order is not booked again. A receipt bound to
-- another register account (another HelloCash company) is never searched or booked again here.
create function public.resolve_order_receipt_v1(p_tenant_id uuid, p_receipt_id uuid, p_action text, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; r public.order_receipts%rowtype; o public.orders%rowtype; v_kind text; v_status text; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_action is null or p_action not in ('reconcile','reissue','dismiss','acknowledge') then raise exception 'Invalid action' using errcode = '22023'; end if;
  select * into r from public.order_receipts where id = p_receipt_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'Receipt not found' using errcode = 'P0002'; end if;
  select * into o from public.orders where id = r.order_id and tenant_id = p_tenant_id;
  v_kind := case r.kind when 'sale' then 'receipt.sale' else 'receipt.cancel' end;
  if exists (select 1 from public.integration_jobs j where j.tenant_id = p_tenant_id and j.provider = r.provider and j.subject_id = r.order_id
      and j.kind like 'receipt.%' and j.status = 'running') then
    raise exception 'Receipt is being processed' using errcode = '55000';
  end if;
  if (p_action = 'reconcile' and r.status not in ('unknown','sending'))
     or (p_action = 'reissue' and r.status not in ('unknown','sending','failed'))
     or (p_action = 'dismiss' and r.status not in ('pending','parked','unknown','sending','failed'))
     or (p_action = 'acknowledge' and (r.status <> 'issued' or r.error_code is null)) then
    raise exception 'Not possible in this state' using errcode = '22023';
  end if;
  if p_action in ('reconcile','reissue') and r.company_id is not null and r.company_id is distinct from public.receipt_company(p_tenant_id, r.provider) then
    raise exception 'Receipt belongs to another register account' using errcode = '22023';
  end if;
  if p_action = 'reissue' and r.kind = 'sale' and (o.status = 'cancelled' or o.payment_status = 'refunded') then
    raise exception 'Order is cancelled' using errcode = '22023';
  end if;
  v_status := case p_action when 'reconcile' then 'unknown' when 'reissue' then 'pending' when 'acknowledge' then 'issued' else 'skipped' end;
  update public.order_receipts set status = v_status, reconcile_count = 0, updated_at = now(),
    error_code = case p_action when 'dismiss' then 'dismissed' else null end,
    error_message = case p_action when 'dismiss' then 'Von Hand erledigt.' else null end,
    -- A booking again starts from scratch: a parked invoice that is gone is not checked out.
    parked_id = case when p_action = 'reissue' and r.kind = 'sale' then null else parked_id end
  where id = r.id;
  if p_action = 'acknowledge' then
    null;
  elsif p_action = 'dismiss' then
    update public.integration_jobs set status = 'cancelled', last_error_code = 'cancelled_by_user', completed_at = now(), updated_at = now()
    where tenant_id = p_tenant_id and provider = r.provider and kind = v_kind and subject_id = r.order_id and status in ('pending','held');
  else
    perform public.enqueue_integration_job(p_tenant_id, r.provider, v_kind, 'order', r.order_id, '{}'::jsonb, false);
  end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'integration.receipt_resolved', r.provider,
    jsonb_build_object('receipt_id', r.id, 'order_id', r.order_id, 'kind', r.kind, 'status', r.status),
    jsonb_build_object('receipt_id', r.id, 'action', p_action, 'status', v_status));
  perform public.log_integration_event(p_tenant_id, r.provider, 'receipt.' || r.kind, 'info', 'order', r.order_id, 'resolved_' || p_action,
    case p_action when 'reconcile' then 'Beleg wird erneut in der Kasse gesucht.'
      when 'reissue' then 'Beleg wird erneut gebucht (in der Kasse geprüft: kein Beleg vorhanden).'
      when 'acknowledge' then 'Hinweis zum Beleg geprüft.'
      else 'Beleg von Hand erledigt.' end,
    jsonb_build_object('receiptId', r.id, 'source', p_source), null, auth.uid());
  return jsonb_build_object('id', r.id, 'status', v_status);
end $$;
revoke all on function public.resolve_order_receipt_v1(uuid, uuid, text, text) from public, anon;
grant execute on function public.resolve_order_receipt_v1(uuid, uuid, text, text) to authenticated;

-- Owners and admins book every failed receipt of a provider again, e.g. once the register's TSE is active. Failed
-- means nothing was booked; sales of cancelled orders are closed instead. Audited once.
create function public.retry_failed_order_receipts_v1(p_tenant_id uuid, p_provider text, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; r record; v_count integer := 0; v_closed integer := 0; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if not public.receipt_provider_supported(coalesce(p_provider, '')) then raise exception 'Invalid provider' using errcode = '22023'; end if;
  for r in select x.*, (o.status = 'cancelled' or o.payment_status = 'refunded') cancelled from public.order_receipts x
    join public.orders o on o.id = x.order_id and o.tenant_id = x.tenant_id
    where x.tenant_id = p_tenant_id and x.provider = p_provider and x.status = 'failed'
      and (x.company_id is null or x.company_id is not distinct from public.receipt_company(p_tenant_id, p_provider)) for update of x loop
    if r.kind = 'sale' and r.cancelled then
      update public.order_receipts set status = 'skipped', error_code = 'order_cancelled', error_message = 'Bestellung storniert, kein Beleg nötig.', updated_at = now()
      where id = r.id;
      v_closed := v_closed + 1;
    else
      update public.order_receipts set status = 'pending', reconcile_count = 0, error_code = null, error_message = null, updated_at = now() where id = r.id;
      perform public.enqueue_integration_job(p_tenant_id, p_provider, case r.kind when 'sale' then 'receipt.sale' else 'receipt.cancel' end,
        'order', r.order_id, '{}'::jsonb, false);
      v_count := v_count + 1;
    end if;
  end loop;
  if v_count + v_closed > 0 then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'integration.receipts_retried', p_provider, '{}'::jsonb,
      jsonb_build_object('retried', v_count, 'closed', v_closed));
    perform public.log_integration_event(p_tenant_id, p_provider, 'receipt.retry', 'info', null, null, null,
      'Fehlgeschlagene Belege werden erneut gebucht.', jsonb_build_object('retried', v_count, 'closed', v_closed, 'source', p_source), null, auth.uid());
  end if;
  return jsonb_build_object('retried', v_count, 'closed', v_closed);
end $$;
revoke all on function public.retry_failed_order_receipts_v1(uuid, text, text) from public, anon;
grant execute on function public.retry_failed_order_receipts_v1(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- HelloCash: attention and sync status count receipts on their own
-- ---------------------------------------------------------------------------------------------
-- Unchanged except: receipt jobs no longer count as failed or held transfers (their receipt row says what is wrong),
-- and what needs a human about receipts is counted separately: failed (nothing booked) and unclear (sent with an
-- unknown outcome, a run stopped in the middle, or booked with a warning such as another amount).
create or replace function public.hellocash_attention_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.has_tenant_role(p_tenant_id, '{owner,admin}') then raise exception 'Only owners and admins may do this' using errcode = '42501'; end if;
  return jsonb_build_object(
    'tokenRejected', exists (select 1 from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'hellocash' and status = 'error'),
    'failedJobs', (select count(*) from public.integration_jobs where tenant_id = p_tenant_id and provider = 'hellocash' and status = 'failed' and kind not like 'receipt.%'),
    'heldJobs', (select count(*) from public.integration_jobs where tenant_id = p_tenant_id and provider = 'hellocash' and status = 'held' and kind not like 'receipt.%'),
    'deviations', (select count(*) from public.product_external_mappings where tenant_id = p_tenant_id and provider = 'hellocash' and sync_status = 'deviation'),
    'failedReceipts', (select count(*) from public.order_receipts where tenant_id = p_tenant_id and provider = 'hellocash' and status = 'failed'),
    'unclearReceipts', (select count(*) from public.order_receipts r where r.tenant_id = p_tenant_id and r.provider = 'hellocash'
      and (r.status = 'unknown' or (r.status = 'issued' and r.error_code is not null)
        or (r.status in ('pending','parked') and r.error_code = 'company_changed')
        or (r.status = 'sending' and not exists (select 1 from public.integration_jobs j where j.tenant_id = r.tenant_id
          and j.provider = r.provider and j.subject_id = r.order_id and j.kind like 'receipt.%' and j.status in ('pending','running'))))));
end $$;
revoke all on function public.hellocash_attention_v1(uuid) from public, anon;
grant execute on function public.hellocash_attention_v1(uuid) to authenticated;

-- Unchanged from 202610201801 except that the job counts leave out receipt jobs (this is the article sync status).
create or replace function public.hellocash_sync_status_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_states jsonb; begin
  if not public.has_tenant_role(p_tenant_id, '{owner,admin}') then raise exception 'Only owners and admins may do this' using errcode = '42501'; end if;
  select jsonb_build_object(
      'linked', count(*),
      'deviations', count(*) filter (where s = 'deviation'),
      'failed', count(*) filter (where s = 'failed'),
      'pending', count(*) filter (where s = 'pending'),
      'inSync', count(*) filter (where s = 'synced'))
  into v_states
  from (
    select case
      when m.sync_status = 'deviation' then 'deviation'
      when m.sync_status = 'error' or exists (select 1 from public.integration_jobs j where j.tenant_id = m.tenant_id and j.provider = 'hellocash'
        and j.subject_id = m.product_id and j.status = 'failed') then 'failed'
      when m.sync_status = 'pending' or exists (select 1 from public.integration_jobs j where j.tenant_id = m.tenant_id and j.provider = 'hellocash'
        and j.subject_id = m.product_id and j.status in ('pending','running','held')) then 'pending'
      else 'synced' end as s
    from public.product_external_mappings m
    where m.tenant_id = p_tenant_id and m.provider = 'hellocash' and m.external_id is not null) states;
  return v_states || jsonb_build_object(
    'products', (select count(*) from public.products where tenant_id = p_tenant_id),
    'categories', (select count(*) from public.categories where tenant_id = p_tenant_id),
    'unlinkedProducts', (select count(*) from public.products p where p.tenant_id = p_tenant_id
      and not exists (select 1 from public.product_external_mappings m where m.tenant_id = p_tenant_id and m.product_id = p.id and m.provider = 'hellocash')),
    'unlinkedCategories', (select count(*) from public.categories c where c.tenant_id = p_tenant_id
      and not exists (select 1 from public.category_external_mappings m where m.tenant_id = p_tenant_id and m.category_id = c.id and m.provider = 'hellocash')),
    'openJobs', (select count(*) from public.integration_jobs where tenant_id = p_tenant_id and provider = 'hellocash' and status in ('pending','running') and kind not like 'receipt.%'),
    'failedJobs', (select count(*) from public.integration_jobs where tenant_id = p_tenant_id and provider = 'hellocash' and status = 'failed' and kind not like 'receipt.%'),
    'heldJobs', (select count(*) from public.integration_jobs where tenant_id = p_tenant_id and provider = 'hellocash' and status = 'held' and kind not like 'receipt.%'),
    'lastPushAt', (select max(m.last_synced_at) from public.product_external_mappings m where m.tenant_id = p_tenant_id and m.provider = 'hellocash'),
    'reconcile', (select i.configuration -> 'reconcile' from public.tenant_integrations i where i.tenant_id = p_tenant_id and i.provider = 'hellocash'));
end $$;
revoke all on function public.hellocash_sync_status_v1(uuid) from public, anon;
grant execute on function public.hellocash_sync_status_v1(uuid) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Guest confirmation page
-- ---------------------------------------------------------------------------------------------
-- Unchanged from 202610222341 (storefront menus: items carry their options) except 'receipt': the issued sale receipt the guest may keep (number,
-- the digital receipt link and its QR code, whether it is a test receipt) or {status: 'pending'} while it is due
-- but not booked yet; null when there is none (receipts off, cash order before handover, cancelled).
create or replace function public.get_public_order_confirmation_v1(p_order_id uuid,p_tenant_id uuid,p_token text)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare o public.orders%rowtype; v_currency text; v_items jsonb; v_retry boolean; v_receipt jsonb; begin
 if p_order_id is null or p_tenant_id is null or p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
 if not exists(select 1 from public.checkout_capabilities c
   where c.order_id=p_order_id and c.tenant_id=p_tenant_id
     and c.token_hash=extensions.digest(p_token,'sha256') and c.created_at>now()-interval '24 hours') then
  return null;
 end if;
 select * into o from public.orders where id=p_order_id and tenant_id=p_tenant_id;
 if not found then return null; end if;
 select currency into v_currency from public.tenants where id=o.tenant_id;
 select coalesce(jsonb_agg(jsonb_build_object('name',i.product_name,'quantity',i.quantity,'lineTotalCents',i.line_total_cents,
   'options',case when jsonb_typeof(i.options)='array' then i.options else '[]'::jsonb end)
   order by i.created_at,i.id),'[]'::jsonb)
 into v_items from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id;
 -- The PayPal capture reservation was released without a capture: the guest may approve again.
 v_retry := o.payment_method='paypal' and o.payment_status='pending' and o.status<>'cancelled'
   and exists(select 1 from public.checkout_attempts a where a.order_id=o.id and a.tenant_id=o.tenant_id
     and a.provider='paypal' and a.status='ready' and a.capture_started_at is null and a.capture_released_at is not null);
 select case when r.status='issued' then jsonb_build_object('status','issued','number',r.external_number,'url',r.receipt_url,'qr',r.receipt_qr,'testMode',r.test_mode)
   when r.status in ('pending','parked','sending','unknown') then jsonb_build_object('status','pending') end
 into v_receipt from public.order_receipts r
 where r.tenant_id=o.tenant_id and r.order_id=o.id and r.kind='sale' and o.status<>'cancelled' and o.payment_status<>'refunded'
 order by r.created_at limit 1;
 return jsonb_build_object('orderNumber',public.customer_order_number(o),
  'status',o.status,'paymentStatus',o.payment_status,'paymentMethod',o.payment_method,'orderType',o.order_type,
  'totalCents',o.total_cents,'deliveryFeeCents',o.delivery_fee_cents,'vatBreakdown',public.order_vat_breakdown(o.id),
  'currency',v_currency,'estimatedReadyAt',o.estimated_ready_at,'items',v_items,
  'paymentRetryPossible',v_retry,'paymentOpen',public.customer_payment_open(o),'receipt',v_receipt);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Outbox: claim only some kinds
-- ---------------------------------------------------------------------------------------------
-- Unchanged from 202610201401 except p_kinds: when given, only jobs of these kinds are recovered and leased (the
-- admin Worker's instant receipt run claims receipt jobs only, never article transfers).
drop function public.claim_integration_jobs_v1(text, integer, integer, uuid);
create function public.claim_integration_jobs_v1(
  p_provider text, p_limit integer default 20, p_lease_seconds integer default 120, p_tenant_id uuid default null, p_kinds text[] default null
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_stale record; v_jobs jsonb; begin
  if p_provider is null or p_limit is null or p_limit not between 1 and 100 or p_lease_seconds is null or p_lease_seconds not between 10 and 900 then
    raise exception 'Invalid claim' using errcode = '22023';
  end if;
  for v_stale in
    select * from public.integration_jobs
    where provider = p_provider and status = 'running' and leased_until < now() and (p_tenant_id is null or tenant_id = p_tenant_id)
      and (p_kinds is null or kind = any(p_kinds))
    for update skip locked
  loop
    if v_stale.retry_safe and not exists (select 1 from public.integration_jobs o where o.tenant_id = v_stale.tenant_id
        and o.provider = v_stale.provider and o.kind = v_stale.kind and o.subject_id = v_stale.subject_id and o.status in ('pending','held')) then
      update public.integration_jobs set status = 'pending', lease_token = null, leased_until = null, next_attempt_at = now(),
        last_error_code = 'lease_expired', last_error = 'Der letzte Versuch wurde nicht abgeschlossen und wird wiederholt.', updated_at = now()
      where id = v_stale.id;
      perform public.log_integration_event(v_stale.tenant_id, v_stale.provider, v_stale.kind, 'retry', v_stale.subject_type, v_stale.subject_id,
        'lease_expired', 'Der letzte Versuch wurde nicht abgeschlossen und wird wiederholt.', '{}'::jsonb, v_stale.id);
    elsif v_stale.retry_safe then
      -- A newer job for the same subject carries the current state.
      update public.integration_jobs set status = 'cancelled', lease_token = null, leased_until = null, completed_at = now(),
        last_error_code = 'superseded', updated_at = now() where id = v_stale.id;
    else
      update public.integration_jobs set status = 'failed', lease_token = null, leased_until = null, completed_at = now(),
        last_error_code = 'outcome_unknown',
        last_error = 'Unklar, ob der Auftrag beim Anbieter angekommen ist. Bitte dort prüfen, bevor er wiederholt wird.', updated_at = now()
      where id = v_stale.id;
      perform public.log_integration_event(v_stale.tenant_id, v_stale.provider, v_stale.kind, 'failed', v_stale.subject_type, v_stale.subject_id,
        'outcome_unknown', 'Unklar, ob der Auftrag beim Anbieter angekommen ist. Bitte dort prüfen, bevor er wiederholt wird.', '{}'::jsonb, v_stale.id);
    end if;
  end loop;

  with picked as (
    select j.id from public.integration_jobs j
    join public.tenants t on t.id = j.tenant_id and t.is_active
    join public.tenant_integrations i on i.tenant_id = j.tenant_id and i.provider = j.provider and i.status = 'connected'
    where j.provider = p_provider and j.status = 'pending' and j.next_attempt_at <= now() and (p_tenant_id is null or j.tenant_id = p_tenant_id)
      and (p_kinds is null or j.kind = any(p_kinds))
      and not exists (select 1 from public.integration_jobs r where r.tenant_id = j.tenant_id and r.provider = j.provider
        and r.subject_id = j.subject_id and r.status = 'running')
    order by j.next_attempt_at, j.created_at
    limit p_limit
    for update of j skip locked
  ), leased as (
    update public.integration_jobs j set status = 'running', attempts = j.attempts + 1, lease_token = gen_random_uuid(),
      leased_until = now() + make_interval(secs => p_lease_seconds), updated_at = now()
    from picked where j.id = picked.id
    returning j.*
  )
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'tenantId', tenant_id, 'provider', provider, 'kind', kind,
      'subjectType', subject_type, 'subjectId', subject_id, 'payload', payload, 'attempts', attempts, 'maxAttempts', max_attempts,
      'leaseToken', lease_token) order by next_attempt_at, created_at), '[]'::jsonb)
  into v_jobs from leased;

  delete from public.integration_jobs where provider = p_provider and status in ('succeeded','cancelled') and completed_at < now() - interval '30 days';
  delete from public.integration_sync_events where provider = p_provider and created_at < now() - interval '180 days';
  return v_jobs;
end $$;
revoke all on function public.claim_integration_jobs_v1(text, integer, integer, uuid, text[]) from public, anon, authenticated;
grant execute on function public.claim_integration_jobs_v1(text, integer, integer, uuid, text[]) to service_role;

-- ---------------------------------------------------------------------------------------------
-- HelloCash: saving a token keeps the configuration
-- ---------------------------------------------------------------------------------------------
-- Unchanged from 202610201402 except that the new configuration is merged into the previous one, so the receipt
-- switch (receipts_enabled) and the last catalog reconcile survive a new token; the reconcile of another company is
-- dropped with its links. On another company its receipts are closed or flagged (company_changed) and never sent to
-- the new one.
create or replace function public.save_hellocash_connection_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_token text, p_company_id text, p_company_name text,
  p_test_mode boolean default null, p_missing_scopes text[] default '{}', p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.tenant_integrations%rowtype; v_secret uuid; v_test boolean; v_result jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  if p_token is null or length(p_token) not between 20 and 4096 or p_token !~ '^[A-Za-z0-9._~+/=-]+$' or p_company_id is null or p_company_id !~ '^[0-9]{1,20}$'
     or length(coalesce(p_company_name, '')) > 200
     or exists (select 1 from unnest(coalesce(p_missing_scopes, '{}')) s where s !~ '^[a-z_]{1,40}:(read|write)$') then
    raise exception 'Invalid HelloCash connection' using errcode = '22023';
  end if;
  insert into public.tenant_integrations(tenant_id, provider) values (p_tenant_id, 'hellocash') on conflict (tenant_id, provider) do nothing;
  select * into v_prev from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'hellocash' for update;
  if v_prev.external_account_id is not null and v_prev.external_account_id <> p_company_id then
    delete from public.product_external_mappings where tenant_id = p_tenant_id and provider = 'hellocash';
    delete from public.category_external_mappings where tenant_id = p_tenant_id and provider = 'hellocash';
    delete from public.integration_remote_items where tenant_id = p_tenant_id and provider = 'hellocash';
    update public.integration_jobs set status = 'cancelled', last_error_code = 'company_changed', completed_at = now(), updated_at = now()
    where tenant_id = p_tenant_id and provider = 'hellocash' and status in ('pending','held','failed');
    -- Receipts of the previous company never go to the new one: what is booked or under way there (parked, unclear,
    -- issued and not cancelled, a cancellation of one of those) waits for a human; what was never booked is closed
    -- and never booked later.
    update public.order_receipts r set error_code = 'company_changed', updated_at = now(),
      error_message = 'Andere HelloCash-Firma verbunden: Dieser Beleg gehört zur bisherigen Firma und wird nicht an die neue geschickt. Bitte in der bisherigen Firma von Hand erledigen.'
    where r.tenant_id = p_tenant_id and r.provider = 'hellocash'
      and (r.status in ('parked','sending','unknown')
        or (r.kind = 'sale' and r.status = 'issued' and not exists (select 1 from public.order_receipts c where c.tenant_id = r.tenant_id
          and c.order_id = r.order_id and c.provider = r.provider and c.kind = 'cancellation' and c.status in ('issued','skipped','discarded')))
        or (r.kind = 'cancellation' and r.status in ('pending','failed') and exists (select 1 from public.order_receipts s where s.tenant_id = r.tenant_id
          and s.order_id = r.order_id and s.provider = r.provider and s.kind = 'sale' and s.status in ('issued','parked','sending','unknown'))));
    update public.order_receipts set status = 'skipped', error_code = 'company_changed', updated_at = now(),
      error_message = 'Andere HelloCash-Firma verbunden: Dieser Beleg wird nicht mehr gebucht.'
    where tenant_id = p_tenant_id and provider = 'hellocash' and status in ('pending','failed') and error_code is distinct from 'company_changed';
    perform public.log_integration_event(p_tenant_id, 'hellocash', 'connection.company_changed', 'info', null, null, null,
      'Andere HelloCash-Firma verbunden: Verknüpfungen und offene Aufträge der bisherigen Firma wurden entfernt.',
      jsonb_build_object('previousCompanyId', v_prev.external_account_id, 'companyId', p_company_id), null, p_actor_user_id);
  end if;
  select vault_secret_id into v_secret from public.tenant_integration_secrets where tenant_id = p_tenant_id and provider = 'hellocash' for update;
  if v_secret is null then
    v_secret := vault.create_secret(p_token, 'hellocash_api_token:' || p_tenant_id::text, 'HelloCash API token of the cash register');
    insert into public.tenant_integration_secrets(tenant_id, provider, vault_secret_id) values (p_tenant_id, 'hellocash', v_secret);
  else
    perform vault.update_secret(v_secret, p_token);
    update public.tenant_integration_secrets set updated_at = now() where tenant_id = p_tenant_id and provider = 'hellocash';
  end if;
  -- Test mode stays as it was; a first connection starts in test mode.
  v_test := coalesce(p_test_mode, (v_prev.configuration ->> 'test_mode')::boolean, true);
  v_result := public.save_tenant_integration_v1(p_actor_user_id, p_tenant_id, 'hellocash', p_company_id, 'connected',
    coalesce(v_prev.configuration, '{}'::jsonb)
      - case when v_prev.external_account_id is distinct from p_company_id then 'reconcile' else '' end
      || jsonb_build_object('test_mode', v_test, 'company_name', nullif(trim(coalesce(p_company_name, '')), ''), 'verified_at', now(),
        'missing_scopes', to_jsonb(coalesce(p_missing_scopes, '{}'))),
    null, p_source);
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, p_actor_user_id, v_role, p_source, 'integration.credentials_saved', 'hellocash',
    jsonb_build_object('company_id', v_prev.external_account_id, 'test_mode', v_prev.configuration -> 'test_mode'),
    jsonb_build_object('company_id', p_company_id, 'test_mode', v_test));
  perform public.log_integration_event(p_tenant_id, 'hellocash', 'connection.saved', 'succeeded', null, null, null,
    'HelloCash verbunden.', jsonb_build_object('companyId', p_company_id, 'testMode', v_test, 'missingScopes', to_jsonb(coalesce(p_missing_scopes, '{}'))),
    null, p_actor_user_id);
  return v_result || jsonb_build_object('testMode', v_test);
end $$;
revoke all on function public.save_hellocash_connection_v1(uuid, uuid, text, text, text, boolean, text[], text) from public, anon, authenticated;
grant execute on function public.save_hellocash_connection_v1(uuid, uuid, text, text, text, boolean, text[], text) to service_role;
