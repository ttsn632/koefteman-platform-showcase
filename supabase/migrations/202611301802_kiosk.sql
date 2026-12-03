-- Self-service kiosk (docs/KIOSK.md). Builds on the Kundendisplay (202611281301 pairing by short code, device token,
-- revocation), the digital receipt (202611291431) and its flyers (202611301201), the counter's order path
-- (create_counter_order_v1, 202611281601) and the SumUp Solo Cloud API (202611011601).
-- Owner 30.11.2026: "Die iPad bleibt Kundendisplay. Das Windows-Tablet wird Kiosk 'wie am anfang': der Kunde bestellt
-- selbst und zahlt per Karte am eigenen (zweiten) SumUp Solo des Kiosks." "fertig bestätigen lassen und wenn der kunde
-- nichts macht direkt auf default springen … etwa 1 minute". Bon als QR-Code.
--
--   kiosk_pairings    a 6-digit code (10 minutes, single use) an owner/admin creates in the admin (Betrieb → Kiosk).
--   kiosk_devices     a paired kiosk: one business, a name, the hash of its token only, the SumUp Solo assigned to it
--                     (reader id; pairing and assignment only in the admin, through the admin Worker). "Kiosk trennen"
--                     revokes the token at once. No staff identity, no personal data.
--   kiosk_checkouts   a card payment of a kiosk: the cart priced by the server when the payment starts (the amount on the
--                     Solo), and the order booked from exactly these lines once SumUp confirms the payment.
--   sumup_reader_checkouts.kiosk_id   which kiosk a Solo checkout belongs to (null: the Theke's).
--
-- The kiosk may only order: it reads the public shop catalogue and calls these RPCs with its token. It cannot read
-- orders, customers or anything of another business, cannot refund or cancel, and cannot mark anything paid.
--   * Card (the kiosk's Solo): the admin Worker prices the cart (kiosk_claim_checkout_v1), puts that amount on the
--     kiosk's Solo and books the order only after SumUp confirmed the payment (kiosk_complete_checkout_v1): channel
--     kiosk, paid by card, confirmed, straight to the kitchen board, kitchen ticket and HelloCash receipt like every paid
--     order. The receipt QR code (digital receipt, 202611291431) goes back to the kiosk.
--   * "An der Kasse bezahlen" (place_kiosk_order_v1): the order is stored open (status new, payment pending). It stays
--     out of the kitchen and HelloCash (the kitchen board shows a new order only once it is actionable; a card order only
--     once paid) until the counter takes the payment (settle_kiosk_order_v1, "Bar kassiert"/"Karte kassiert"); then it
--     is confirmed and goes to the kitchen and HelloCash. A kiosk order cannot be accepted while unpaid (any path).
-- Rate limits: pairing per network and platform-wide (like the Kundendisplay), orders per kiosk and per network, the
-- Worker's Solo routes per network.

-- ---------------------------------------------------------------------------------------------
-- Rate limits
-- ---------------------------------------------------------------------------------------------
alter table public.rate_limit_rules drop constraint rate_limit_rules_action_check;
alter table public.rate_limit_rules add constraint rate_limit_rules_action_check
  check (action in ('order_create','checkout_start','invitation_preview','invitation_accept','address_lookup','cart_quote','coupon_attempt',
    'phone_code_send','newsletter_subscribe','print_poll','tracking_consent','kitchen_login','kitchen_sumup_start','kitchen_sumup_poll',
    'customer_display_pair','digital_receipt_view','kiosk_pair','kiosk_order','kiosk_sumup_start','kiosk_sumup_poll'));
-- 'device': one paired kiosk (its id), so one kiosk cannot flood the counter or the kitchen with orders.
alter table public.rate_limit_rules drop constraint rate_limit_rules_subject_check;
alter table public.rate_limit_rules add constraint rate_limit_rules_subject_check
  check (subject in ('ip', 'account', 'phone', 'platform', 'email', 'device'));
insert into public.rate_limit_rules(tenant_id, action, subject, max_hits, window_seconds) values
  -- A kiosk is paired once; a few typos are fine, guessing a 6-digit code is not.
  (null, 'kiosk_pair', 'ip', 10, 600),
  (null, 'kiosk_pair', 'ip', 40, 86400),
  (null, 'kiosk_pair', 'platform', 300, 600),
  -- An order (or a card payment started) every 30 seconds per kiosk at most, on average; a busy lunch hour stays below.
  (null, 'kiosk_order', 'device', 20, 600),
  (null, 'kiosk_order', 'device', 300, 86400),
  (null, 'kiosk_order', 'ip', 60, 600),
  -- The Worker's Solo routes of the kiosk (consume_rate_limit_v1): starting a payment and polling/cancelling it.
  (null, 'kiosk_sumup_start', 'ip', 60, 600),
  (null, 'kiosk_sumup_poll', 'ip', 1200, 600);

-- Same body as 202611271401, with kiosk_sumup_start and kiosk_sumup_poll accepted.
create or replace function public.consume_rate_limit_v1(p_action text, p_client_ip text, p_tenant_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_wait integer; begin
  if p_action is null or p_action not in ('checkout_start','invitation_preview','invitation_accept','address_lookup','print_poll',
    'kitchen_sumup_start','kitchen_sumup_poll','kiosk_sumup_start','kiosk_sumup_poll') then
    raise exception 'unknown rate limit action' using errcode = '22023';
  end if;
  -- These actions are platform-wide; p_tenant_id is accepted for later tenant-scoped Worker actions.
  v_wait := public.rate_limit_hit(null, p_action, 'ip', public.rate_limit_network(p_client_ip));
  return jsonb_build_object('allowed', v_wait = 0, 'retryAfterSeconds', v_wait);
end $$;
revoke all on function public.consume_rate_limit_v1(text, text, uuid) from public, anon, authenticated;
grant execute on function public.consume_rate_limit_v1(text, text, uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Tables (closed to the Data API roles; only the RPCs below use them)
-- ---------------------------------------------------------------------------------------------
create table public.kiosk_pairings (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  code_hash bytea not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  claimed_at timestamptz
);
-- An open code is unique platform-wide (the kiosk does not name the business).
create unique index kiosk_pairings_open_code on public.kiosk_pairings(code_hash) where claimed_at is null;
create index kiosk_pairings_tenant on public.kiosk_pairings(tenant_id);
alter table public.kiosk_pairings enable row level security;
revoke all on table public.kiosk_pairings from public, anon, authenticated;
grant select, insert, update, delete on table public.kiosk_pairings to service_role;

create table public.kiosk_devices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  token_hash bytea not null unique,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id) on delete set null,
  -- The kiosk's own SumUp Solo (Cloud API reader of the business's SumUp account), paired in the admin.
  reader_id text check (reader_id is null or reader_id ~ '^rdr_[A-Za-z0-9]{20,40}$'),
  reader_name text check (reader_name is null or char_length(reader_name) <= 200),
  reader_model text check (reader_model is null or char_length(reader_model) <= 40),
  reader_paired_at timestamptz
);
create index kiosk_devices_tenant on public.kiosk_devices(tenant_id) where revoked_at is null;
-- One Solo serves one kiosk.
create unique index kiosk_devices_reader on public.kiosk_devices(reader_id) where reader_id is not null and revoked_at is null;
alter table public.kiosk_devices enable row level security;
revoke all on table public.kiosk_devices from public, anon, authenticated;
grant select, insert, update, delete on table public.kiosk_devices to service_role;

create table public.kiosk_checkouts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  kiosk_id uuid not null references public.kiosk_devices(id) on delete cascade,
  idempotency_key text not null check (idempotency_key ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
  -- The priced lines (price_cart, the desk's rule: no automatic shop promotions) and the totals of the payment.
  lines jsonb not null check (jsonb_typeof(lines) = 'array'),
  subtotal_cents integer not null check (subtotal_cents >= 0),
  deposit_cents integer not null check (deposit_cents >= 0),
  total_cents integer not null check (total_cents > 0 and total_cents <= 100000000),
  order_id uuid references public.orders(id) on delete set null,
  -- "Erledigt" at the Theke: staff dealt with a paid-but-unbooked or unclear payment by hand (list_kiosk_checkout_issues_v1).
  handled_at timestamptz,
  -- SumUp answered "not found" when the Theke asked again (/api/kiosk/checkout/resolve): it can no longer be queried.
  sumup_gone_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, idempotency_key)
);
create index kiosk_checkouts_kiosk on public.kiosk_checkouts(kiosk_id, created_at);
alter table public.kiosk_checkouts enable row level security;
revoke all on table public.kiosk_checkouts from public, anon, authenticated;
grant select, insert, update, delete on table public.kiosk_checkouts to service_role;

alter table public.sumup_reader_checkouts add column kiosk_id uuid references public.kiosk_devices(id) on delete set null;
comment on column public.sumup_reader_checkouts.kiosk_id is 'The kiosk whose Solo takes this payment (docs/KIOSK.md); null: the Theke.';

comment on table public.kiosk_devices is
  'Self-service kiosks (docs/KIOSK.md): paired by code, token hash only, the assigned SumUp Solo; no staff identity, no personal data.';
comment on table public.kiosk_checkouts is
  'Card payments of a kiosk: the server-priced cart and the order booked after SumUp confirmed it (docs/KIOSK.md).';

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------
-- The active kiosk of a token (business active), or no row. p_payment: a running payment may still finish on a kiosk
-- that was disconnected in the last 15 minutes (the card was already on the Solo); nothing new starts there.
create function public.kiosk_by_token(p_token text, p_payment boolean default false) returns public.kiosk_devices
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v public.kiosk_devices%rowtype; begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
  select k.* into v from public.kiosk_devices k join public.tenants t on t.id = k.tenant_id and t.is_active
   where k.token_hash = extensions.digest(p_token, 'sha256')
     and (k.revoked_at is null or (p_payment and k.revoked_at > now() - interval '15 minutes'));
  if not found then return null; end if;
  return v;
end $$;
revoke all on function public.kiosk_by_token(text, boolean) from public, anon, authenticated, service_role;

-- Whether the kiosk can take a card on its Solo now: a Solo assigned, the business's SumUp account connected with its keys.
create function public.kiosk_card_ready(p_kiosk public.kiosk_devices) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_kiosk.reader_id is not null and p_kiosk.revoked_at is null and exists (
    select 1 from public.tenant_integrations i
      join public.tenant_integration_secrets s on s.tenant_id = i.tenant_id and s.provider = i.provider
     where i.tenant_id = p_kiosk.tenant_id and i.provider = 'sumup' and i.status = 'connected' and i.external_account_id is not null)
$$;
revoke all on function public.kiosk_card_ready(public.kiosk_devices) from public, anon, authenticated, service_role;

-- A drink category as the boards count it (apps/admin/src/orderModel.ts isDrinkCategory): slug getraenke,
-- heissgetraenke or kaltgetraenke, the umlaut spelled ae, a or ä, ß as ss.
create function public.is_drink_category_slug(p_slug text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select replace(replace(replace(replace(replace(replace(replace(coalesce(p_slug, ''), 'ä', 'a'), 'ae', 'a'), 'ö', 'o'), 'oe', 'o'),
    'ü', 'u'), 'ue', 'u'), 'ß', 'ss') in ('getranke', 'heissgetranke', 'kaltgetranke')
$$;
revoke all on function public.is_drink_category_slug(text) from public, anon, authenticated, service_role;

-- Only drinks: at least one line and every line a product of a drink category (orderModel.ts isDrinksOnlyLines).
create function public.order_is_drinks_only(p_order_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.order_items i where i.order_id = p_order_id)
     and not exists (select 1 from public.order_items i
       left join public.products p on p.id = i.product_id and p.tenant_id = i.tenant_id
       left join public.categories c on c.id = p.category_id and c.tenant_id = p.tenant_id
      where i.order_id = p_order_id and not coalesce(public.is_drink_category_slug(c.slug), false))
$$;
revoke all on function public.order_is_drinks_only(uuid) from public, anon, authenticated, service_role;

-- The kiosk's cart priced as the Theke prices it (create_counter_order_v1): price_cart with the shop's products,
-- options and menus, pickup, no automatic shop promotions (the price on the screen is the price), plus Pfand. Every
-- check that would refuse the order later runs here, before any money moves: coming-soon products, allergen
-- information, the total the kiosk showed (higher: price_changed). Only these keys of a line are read: product_id,
-- quantity, option_ids, component_options, preparation_note. Returns {lines, subtotalCents, depositCents, totalCents}.
create function public.kiosk_price_cart(p_tenant_id uuid, p_items jsonb, p_expected_total_cents integer) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_items jsonb; v_price jsonb; v_error jsonb; v_lines jsonb; v_missing text; v_total integer; begin
  perform public.assert_tenant_writable(p_tenant_id);
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'Cart is empty' using errcode = '22023';
  end if;
  if jsonb_array_length(p_items) > 60 then raise exception 'Too many lines' using errcode = '22023', hint = 'cart_too_large'; end if;
  if octet_length(p_items::text) > 65536 then raise exception 'Cart too large' using errcode = '22023', hint = 'cart_too_large'; end if;
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'product_id', e -> 'product_id', 'quantity', e -> 'quantity', 'option_ids', e -> 'option_ids',
      'component_options', e -> 'component_options',
      'preparation_note', case when jsonb_typeof(e -> 'preparation_note') = 'string'
        then to_jsonb(left(btrim(e ->> 'preparation_note'), 200)) end)) order by n), '[]'::jsonb)
    into v_items from jsonb_array_elements(p_items) with ordinality x(e, n);
  if exists (select 1 from jsonb_array_elements(v_items) e where jsonb_typeof(e) <> 'object'
      or coalesce(e ->> 'product_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
    raise exception 'Invalid cart line' using errcode = '22023';
  end if;
  v_price := public.price_cart(p_tenant_id, null, jsonb_build_object('orderType', 'pickup'), v_items,
    jsonb_build_object('email', null, 'phone', null, 'orderId', null));
  v_error := v_price -> 'error';
  if not (v_price ->> 'ok')::boolean then
    if v_error ->> 'hint' is null then
      raise exception using message = v_error ->> 'message', errcode = v_error ->> 'errcode';
    end if;
    raise exception using message = v_error ->> 'message', errcode = v_error ->> 'errcode', hint = v_error ->> 'hint';
  end if;
  -- The desk's price (create_counter_order_v1): automatic shop promotions are dropped.
  select coalesce(jsonb_agg((l - 'discountCents') || jsonb_build_object('discountCents', 0) order by n), '[]'::jsonb)
    into v_lines from jsonb_array_elements(v_price -> 'lines') with ordinality x(l, n);
  -- A product that is not sold yet ("Bald verfügbar"): the order line trigger would refuse it after the payment.
  if exists (select 1 from jsonb_array_elements(v_lines) l join public.products p on p.id = (l ->> 'productId')::uuid and p.tenant_id = p_tenant_id
      where public.product_is_coming_soon(p.tenant_id, p.coming_soon, p.available_from)) then
    raise exception 'A product is no longer available' using hint = 'product_coming_soon';
  end if;
  -- Allergen information (as create_counter_order_v1 checks it on the stored lines).
  select string_agg(distinct m.name, ', ' order by m.name) into v_missing from (
    select l ->> 'productName' as name from jsonb_array_elements(v_lines) l
     where not exists (select 1 from public.food_declarations d where d.tenant_id = p_tenant_id and d.product_id = (l ->> 'productId')::uuid)
       and not exists (select 1 from public.product_bundles b where b.tenant_id = p_tenant_id and b.product_id = (l ->> 'productId')::uuid)
    union all
    select o ->> 'name' from jsonb_array_elements(v_lines) l
      cross join lateral jsonb_array_elements(case when jsonb_typeof(l -> 'options') = 'array' then l -> 'options' else '[]'::jsonb end) o
     where public.food_option_item_declaration_id((o ->> 'id')::uuid) is null) m;
  if v_missing is not null then
    raise exception 'allergen information missing: %', v_missing using errcode = '22023';
  end if;
  v_total := coalesce((v_price ->> 'subtotalCents')::integer, 0) + coalesce((v_price ->> 'depositCents')::integer, 0);
  if v_total < 1 then raise exception 'Cart is empty' using errcode = '22023'; end if;
  if p_expected_total_cents is not null and v_total > p_expected_total_cents then
    raise exception 'The order total is higher than shown' using errcode = '22023', hint = 'price_changed', detail = v_total::text;
  end if;
  return jsonb_build_object('lines', v_lines, 'subtotalCents', coalesce((v_price ->> 'subtotalCents')::integer, 0),
    'depositCents', coalesce((v_price ->> 'depositCents')::integer, 0), 'totalCents', v_total);
end $$;
revoke all on function public.kiosk_price_cart(uuid, jsonb, integer) from public, anon, authenticated, service_role;

-- The order of a kiosk from priced lines (kiosk_price_cart): channel kiosk, pickup, name "Kiosk", no contact data.
-- p_paid: the kiosk's Solo took the card (confirmed, paid by card: the kitchen board, the kitchen ticket and the HelloCash
-- receipt follow as for every paid order; drinks only go straight to ready, as at the Theke). Otherwise the order waits
-- for the counter (status new, payment open, method card until the counter says how it was paid): nothing in the
-- kitchen, no receipt.
create function public.kiosk_insert_order(p_kiosk public.kiosk_devices, p_priced jsonb, p_paid boolean) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_order_id uuid; v_pickup integer; v_line jsonb; v_number bigint; v_status public.order_status; begin
  v_pickup := public.next_pickup_number(p_kiosk.tenant_id);
  insert into public.orders(tenant_id, customer_id, customer_name, customer_email, customer_phone, delivery_address,
    order_type, channel, pickup_number, status, payment_method, payment_status,
    subtotal_cents, delivery_fee_cents, discount_cents, total_cents, notes)
  values (p_kiosk.tenant_id, null, 'Kiosk', null, null, null,
    'pickup', 'kiosk', v_pickup, (case when p_paid then 'confirmed' else 'new' end)::public.order_status, 'card',
    (case when p_paid then 'paid' else 'pending' end)::public.payment_status, 0, 0, 0, 0, null)
  returning id into v_order_id;
  for v_line in select value from jsonb_array_elements(p_priced -> 'lines') loop
    insert into public.order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity,
      options, line_total_cents, preparation_note, tax_rate, discount_cents, deposit_cents)
    values (p_kiosk.tenant_id, v_order_id, (v_line ->> 'productId')::uuid, v_line ->> 'productName',
      (v_line ->> 'unitPriceCents')::integer, (v_line ->> 'quantity')::integer, v_line -> 'options',
      (v_line ->> 'lineTotalCents')::integer, v_line ->> 'preparationNote',
      (v_line ->> 'taxRate')::numeric, 0, coalesce((v_line ->> 'depositCents')::integer, 0));
  end loop;
  update public.orders set subtotal_cents = (p_priced ->> 'subtotalCents')::integer, deposit_cents = (p_priced ->> 'depositCents')::integer,
      total_cents = (p_priced ->> 'totalCents')::integer, updated_at = now()
   where id = v_order_id;
  if p_paid and public.order_is_drinks_only(v_order_id) then
    update public.orders set status = 'ready', updated_at = now() where id = v_order_id;
  end if;
  select order_number, status into v_number, v_status from public.orders where id = v_order_id;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_kiosk.tenant_id, null, null, 'api', 'order.kiosk_created', v_order_id::text, null,
    jsonb_build_object('kioskId', p_kiosk.id, 'kioskName', p_kiosk.name, 'channel', 'kiosk', 'orderNumber', v_number,
      'paymentStatus', case when p_paid then 'paid' else 'pending' end, 'totalCents', (p_priced ->> 'totalCents')::integer));
  return jsonb_build_object('orderId', v_order_id, 'orderNumber', v_number, 'status', v_status,
    'totalCents', (p_priced ->> 'totalCents')::integer);
end $$;
revoke all on function public.kiosk_insert_order(public.kiosk_devices, jsonb, boolean) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- The digital receipt link (202611291431) for a sale of the Theke or a kiosk. customer_display_receipt_url keeps its
-- rules (counter only) and now calls this with channel counter.
-- ---------------------------------------------------------------------------------------------
create function public.order_digital_receipt_url(p_tenant_id uuid, p_order_id uuid, p_order_number bigint, p_channel public.order_channel)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_domain text; v_days integer; v_on boolean; v_token text; begin
  select coalesce(s.receipt_qr, true), coalesce(s.receipt_days, 90) into v_on, v_days
    from public.tenants t left join public.customer_display_settings s on s.tenant_id = t.id
   where t.id = p_tenant_id and t.is_active;
  if not found or not v_on then return null; end if;
  select t.domain into v_domain from public.tenants t where t.id = p_tenant_id;
  v_domain := lower(btrim(coalesce(v_domain, '')));
  if v_domain !~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' then return null; end if;
  if not exists (select 1 from public.orders o
     where o.id = p_order_id and o.tenant_id = p_tenant_id and o.channel = p_channel and o.payment_status = 'paid'
       and o.status <> 'cancelled' and o.created_at > now() - interval '15 minutes'
       and p_order_number is not null and o.order_number = p_order_number) then
    return null;
  end if;
  if (select count(*) from public.order_digital_receipts r where r.order_id = p_order_id) >= 5 then return null; end if;
  -- Expired receipts go, a bounded batch at a time.
  delete from public.order_digital_receipts where id in (
    select id from public.order_digital_receipts where expires_at < now() limit 200);
  v_token := translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/', '-_');
  insert into public.order_digital_receipts(tenant_id, order_id, token_hash, expires_at)
  values (p_tenant_id, p_order_id, extensions.digest(v_token, 'sha256'), now() + make_interval(days => v_days));
  return 'https://' || v_domain || '/beleg#' || v_token;
end $$;
revoke all on function public.order_digital_receipt_url(uuid, uuid, bigint, public.order_channel) from public, anon, authenticated, service_role;

create or replace function public.customer_display_receipt_url(p_tenant_id uuid, p_order_id uuid, p_order_number bigint) returns text
language sql security definer set search_path = public, pg_temp as $$
  select public.order_digital_receipt_url(p_tenant_id, p_order_id, p_order_number, 'counter')
$$;
revoke all on function public.customer_display_receipt_url(uuid, uuid, bigint) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The flyers of the Kundendisplay (202611301201) for a business, shared by the display and the kiosk's start screen.
-- get_customer_display_slides_v1 keeps its answer and now reads them here.
-- ---------------------------------------------------------------------------------------------
create function public.display_slides_of_tenant(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_today date; v_flyers jsonb; v_menus jsonb; v_raffle jsonb; v_settings public.customer_display_settings%rowtype; begin
  select (now() at time zone coalesce(nullif(t.timezone, ''), 'Europe/Berlin'))::date into v_today
    from public.tenants t where t.id = p_tenant_id and t.is_active;
  if v_today is null then return null; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'path', f.path, 'width', f.width, 'height', f.height, 'title', f.title)
      order by f.sort_order, f.created_at, f.id), '[]'::jsonb) into v_flyers
    from public.customer_display_flyers f
   where f.tenant_id = p_tenant_id and f.is_active
     and (f.active_from is null or f.active_from <= v_today) and (f.active_until is null or f.active_until >= v_today);
  if jsonb_array_length(v_flyers) > 0 then
    return jsonb_build_object('flyers', v_flyers, 'menus', '[]'::jsonb, 'raffle', null);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'priceCents', (m.e -> 'offer' ->> 'priceCents')::integer,
      'image', case when p.image_wide_path is not null then jsonb_build_object('bucket', 'product-images', 'path', p.image_wide_path)
                    when m.e -> 'banner' ->> 'card' is not null then jsonb_build_object('bucket', 'menu-banners', 'path', m.e -> 'banner' ->> 'card') end)
      order by m.n), '[]'::jsonb) into v_menus
    from jsonb_array_elements(public.get_storefront_menus_v1(p_tenant_id)) with ordinality m(e, n)
    join public.products p on p.id = (m.e ->> 'productId')::uuid and p.tenant_id = p_tenant_id
   where m.n <= 12 and jsonb_typeof(m.e -> 'offer' -> 'priceCents') = 'number';
  if exists (select 1 from public.raffle_auto_entry_tenants r where r.tenant_id = p_tenant_id) and now() < public.student_raffle_closes_at() then
    select s.* into v_settings from public.customer_display_settings s where s.tenant_id = p_tenant_id;
    v_raffle := jsonb_build_object('closesAt', public.student_raffle_closes_at(), 'url', null, 'label', null);
    if v_settings.signup_url is not null and v_settings.signup_label is not null
       and (v_settings.signup_until is null or v_settings.signup_until > now()) then
      v_raffle := v_raffle || jsonb_build_object('url', v_settings.signup_url, 'label', btrim(v_settings.signup_label));
    end if;
  end if;
  return jsonb_build_object('flyers', '[]'::jsonb, 'menus', v_menus, 'raffle', v_raffle);
end $$;
revoke all on function public.display_slides_of_tenant(uuid) from public, anon, authenticated, service_role;

create or replace function public.get_customer_display_slides_v1(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tenant uuid; begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
  select d.tenant_id into v_tenant
    from public.customer_displays d join public.tenants t on t.id = d.tenant_id and t.is_active
   where d.token_hash = extensions.digest(p_token, 'sha256') and d.revoked_at is null;
  if v_tenant is null then return null; end if;
  return public.display_slides_of_tenant(v_tenant);
end $$;
revoke all on function public.get_customer_display_slides_v1(text) from public;
grant execute on function public.get_customer_display_slides_v1(text) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Admin (owners and admins of an active business): pair, list, disconnect. The Solo is assigned through the admin
-- Worker (it pairs the reader at SumUp first): kiosk_set_reader_v1 below.
-- ---------------------------------------------------------------------------------------------
create function public.create_kiosk_pairing_v1(p_tenant_id uuid, p_name text, p_source text default 'admin_ui') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_name text := btrim(coalesce(p_name, '')); v_code text; v_try integer := 0;
  v_expires timestamptz := now() + interval '10 minutes'; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if char_length(v_name) not between 1 and 60 then raise exception 'Invalid kiosk name' using errcode = '22023'; end if;
  -- Expired codes go (a bounded batch platform-wide); a business has at most 5 open codes.
  delete from public.kiosk_pairings where id in (select id from public.kiosk_pairings where expires_at < now() - interval '1 day' limit 200);
  delete from public.kiosk_pairings where id in (select id from public.kiosk_pairings
    where tenant_id = p_tenant_id and claimed_at is null order by created_at desc offset 4);
  loop
    v_try := v_try + 1;
    v_code := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
    begin
      update public.kiosk_pairings set claimed_at = expires_at
       where code_hash = extensions.digest(v_code, 'sha256') and claimed_at is null and expires_at < now();
      insert into public.kiosk_pairings(tenant_id, name, code_hash, created_by, expires_at)
      values (p_tenant_id, v_name, extensions.digest(v_code, 'sha256'), auth.uid(), v_expires);
      exit;
    exception when unique_violation then
      if v_try >= 20 then raise; end if;
    end;
  end loop;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'kiosk.pairing_created', v_name, null, jsonb_build_object('expiresAt', v_expires));
  return jsonb_build_object('code', v_code, 'expiresAt', v_expires, 'name', v_name);
end $$;
revoke all on function public.create_kiosk_pairing_v1(uuid, text, text) from public, anon;
grant execute on function public.create_kiosk_pairing_v1(uuid, text, text) to authenticated;

-- The connected kiosks of the business (owners/admins). online: seen in the last 2 minutes.
create function public.list_kiosks_v1(p_tenant_id uuid, p_source text default 'admin_ui') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  return coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'name', k.name, 'createdAt', k.created_at,
      'lastSeenAt', k.last_seen_at, 'online', k.last_seen_at > now() - interval '2 minutes',
      'readerId', k.reader_id, 'readerName', k.reader_name, 'readerModel', k.reader_model, 'readerPairedAt', k.reader_paired_at,
      'cardReady', public.kiosk_card_ready(k)) order by k.created_at, k.id)
    from public.kiosk_devices k where k.tenant_id = p_tenant_id and k.revoked_at is null), '[]'::jsonb);
end $$;
revoke all on function public.list_kiosks_v1(uuid, text) from public, anon;
grant execute on function public.list_kiosks_v1(uuid, text) to authenticated;

-- "Kiosk trennen": the token stops at once (the kiosk asks for a new code); a payment already on its Solo may still
-- finish for 15 minutes (kiosk_by_token). The Solo stays paired at SumUp until it is unpaired in the admin first.
create function public.revoke_kiosk_v1(p_tenant_id uuid, p_kiosk_id uuid, p_source text default 'admin_ui') returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v public.kiosk_devices%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  update public.kiosk_devices set revoked_at = now(), revoked_by = auth.uid()
   where id = p_kiosk_id and tenant_id = p_tenant_id and revoked_at is null returning * into v;
  if not found then return false; end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'kiosk.revoked', v.id::text,
    jsonb_build_object('name', v.name, 'readerId', v.reader_id), null);
  return true;
end $$;
revoke all on function public.revoke_kiosk_v1(uuid, uuid, text) from public, anon;
grant execute on function public.revoke_kiosk_v1(uuid, uuid, text) to authenticated;

-- The admin Worker (service role) after it paired (or before it unpairs) the reader at SumUp. p_reader_id '' clears it.
-- The Solo of the Theke (tenant_integrations sumup reader_id) and of another kiosk cannot be assigned. Returns the kiosk.
create function public.kiosk_set_reader_v1(p_actor_user_id uuid, p_tenant_id uuid, p_kiosk_id uuid, p_reader_id text,
  p_reader_name text default null, p_reader_model text default null, p_source text default 'admin_ui') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v public.kiosk_devices%rowtype; v_prev text; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  select * into v from public.kiosk_devices where id = p_kiosk_id and tenant_id = p_tenant_id and revoked_at is null for update;
  if not found then raise exception 'kiosk not found' using errcode = 'P0002'; end if;
  v_prev := v.reader_id;
  if coalesce(p_reader_id, '') = '' then
    update public.kiosk_devices set reader_id = null, reader_name = null, reader_model = null, reader_paired_at = null
     where id = v.id returning * into v;
  else
    if p_reader_id !~ '^rdr_[A-Za-z0-9]{20,40}$' then raise exception 'Invalid reader id' using errcode = '22023'; end if;
    if exists (select 1 from public.tenant_integrations i where i.tenant_id = p_tenant_id and i.provider = 'sumup'
        and i.configuration ->> 'reader_id' = p_reader_id) then
      raise exception 'This Solo belongs to the Theke' using errcode = '22023', hint = 'reader_of_theke';
    end if;
    if exists (select 1 from public.kiosk_devices k where k.reader_id = p_reader_id and k.revoked_at is null and k.id <> v.id) then
      raise exception 'This Solo belongs to another kiosk' using errcode = '22023', hint = 'reader_of_other_kiosk';
    end if;
    update public.kiosk_devices set reader_id = p_reader_id, reader_name = nullif(left(btrim(coalesce(p_reader_name, '')), 200), ''),
        reader_model = nullif(left(btrim(coalesce(p_reader_model, '')), 40), ''), reader_paired_at = now()
     where id = v.id returning * into v;
  end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, p_actor_user_id, v_role, p_source, 'kiosk.reader_updated', v.id::text,
    jsonb_build_object('readerId', v_prev), jsonb_build_object('readerId', v.reader_id));
  return jsonb_build_object('id', v.id, 'name', v.name, 'readerId', v.reader_id, 'readerName', v.reader_name,
    'readerModel', v.reader_model, 'cardReady', public.kiosk_card_ready(v));
end $$;
revoke all on function public.kiosk_set_reader_v1(uuid, uuid, uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.kiosk_set_reader_v1(uuid, uuid, uuid, text, text, text, text) to service_role;

-- The reader of a kiosk of the business, for the admin Worker before it unpairs it at SumUp (service role).
create function public.kiosk_reader_of_v1(p_tenant_id uuid, p_kiosk_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id', k.id, 'readerId', k.reader_id) from public.kiosk_devices k
   where k.id = p_kiosk_id and k.tenant_id = p_tenant_id and k.revoked_at is null
$$;
revoke all on function public.kiosk_reader_of_v1(uuid, uuid) from public, anon, authenticated;
grant execute on function public.kiosk_reader_of_v1(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- The kiosk (anon key, no session)
-- ---------------------------------------------------------------------------------------------
-- Code -> token. {ok:true, token} once; {ok:false, reason:'invalid'} for a wrong, used or expired code;
-- {ok:false, reason:'rate_limited', retryAfterSeconds} after too many attempts (every attempt counts).
create function public.claim_kiosk_v1(p_code text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_wait integer; v_pairing public.kiosk_pairings%rowtype; v_token text; begin
  v_wait := greatest(public.rate_limit_hit(null, 'kiosk_pair', 'ip', public.rate_limit_client_ip()),
                     public.rate_limit_hit(null, 'kiosk_pair', 'platform', 'all'));
  if v_wait > 0 then return jsonb_build_object('ok', false, 'reason', 'rate_limited', 'retryAfterSeconds', v_wait); end if;
  if p_code is null or btrim(p_code) !~ '^\d{6}$' then return jsonb_build_object('ok', false, 'reason', 'invalid'); end if;
  select p.* into v_pairing from public.kiosk_pairings p
    join public.tenants t on t.id = p.tenant_id and t.is_active
   where p.code_hash = extensions.digest(btrim(p_code), 'sha256') and p.claimed_at is null and p.expires_at > now()
   for update of p;
  if not found then return jsonb_build_object('ok', false, 'reason', 'invalid'); end if;
  update public.kiosk_pairings set claimed_at = now() where id = v_pairing.id;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.kiosk_devices(tenant_id, name, token_hash, created_by, last_seen_at)
  values (v_pairing.tenant_id, v_pairing.name, extensions.digest(v_token, 'sha256'), v_pairing.created_by, now());
  return jsonb_build_object('ok', true, 'token', v_token);
end $$;
revoke all on function public.claim_kiosk_v1(text) from public;
grant execute on function public.claim_kiosk_v1(text) to anon, authenticated;

-- Token -> what the kiosk needs: its business (id, name), its own name, whether its Solo takes cards. null: unknown or
-- disconnected token, suspended business (the kiosk asks for a new code).
create function public.get_kiosk_v1(p_token text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.kiosk_devices%rowtype; v_name text; begin
  v := public.kiosk_by_token(p_token);
  if v.id is null then return null; end if;
  select t.name into v_name from public.tenants t where t.id = v.tenant_id;
  if v.last_seen_at is null or v.last_seen_at < now() - interval '1 minute' then
    update public.kiosk_devices set last_seen_at = now() where id = v.id;
  end if;
  return jsonb_build_object('tenantId', v.tenant_id, 'tenantName', v_name, 'kioskName', v.name, 'cardReady', public.kiosk_card_ready(v));
end $$;
revoke all on function public.get_kiosk_v1(text) from public;
grant execute on function public.get_kiosk_v1(text) to anon, authenticated;

-- The start screen's slides: the business's flyers or the fallback, as on the Kundendisplay. null: no valid token.
create function public.get_kiosk_slides_v1(p_token text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v public.kiosk_devices%rowtype; begin
  v := public.kiosk_by_token(p_token);
  if v.id is null then return null; end if;
  return public.display_slides_of_tenant(v.tenant_id);
end $$;
revoke all on function public.get_kiosk_slides_v1(text) from public;
grant execute on function public.get_kiosk_slides_v1(text) to anon, authenticated;

-- "An der Kasse bezahlen": the order waits open at the counter (kiosk_insert_order, not paid). Rate-limited per kiosk and
-- per network. {ok:true, orderNumber, totalCents} | {ok:false, reason:'unpaired'} | {ok:false, reason:'rate_limited',
-- retryAfterSeconds}; a cart the shop would refuse raises its error (e.g. hint price_changed).
create function public.place_kiosk_order_v1(p_token text, p_items jsonb, p_expected_total_cents integer) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.kiosk_devices%rowtype; v_wait integer; v_priced jsonb; v_order jsonb; begin
  v := public.kiosk_by_token(p_token);
  if v.id is null then return jsonb_build_object('ok', false, 'reason', 'unpaired'); end if;
  v_wait := greatest(public.rate_limit_hit(null, 'kiosk_order', 'device', v.id::text),
                     public.rate_limit_hit(null, 'kiosk_order', 'ip', public.rate_limit_client_ip()));
  if v_wait > 0 then return jsonb_build_object('ok', false, 'reason', 'rate_limited', 'retryAfterSeconds', v_wait); end if;
  v_priced := public.kiosk_price_cart(v.tenant_id, p_items, p_expected_total_cents);
  v_order := public.kiosk_insert_order(v, v_priced, false);
  return jsonb_build_object('ok', true, 'orderNumber', v_order -> 'orderNumber', 'totalCents', v_order -> 'totalCents');
end $$;
revoke all on function public.place_kiosk_order_v1(text, jsonb, integer) from public;
grant execute on function public.place_kiosk_order_v1(text, jsonb, integer) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The kiosk's card payment (admin Worker, service role; the Worker holds the SumUp keys)
-- ---------------------------------------------------------------------------------------------
-- Token -> {kioskId, tenantId, readerId}, or null. p_payment: also a kiosk disconnected in the last 15 minutes (a payment
-- already running may finish; kiosk_by_token).
create function public.kiosk_session_v1(p_token text, p_payment boolean default false) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v public.kiosk_devices%rowtype; begin
  v := public.kiosk_by_token(p_token, coalesce(p_payment, false));
  if v.id is null then return null; end if;
  return jsonb_build_object('kioskId', v.id, 'tenantId', v.tenant_id, 'readerId', v.reader_id, 'active', v.revoked_at is null);
end $$;
revoke all on function public.kiosk_session_v1(text, boolean) from public, anon, authenticated;
grant execute on function public.kiosk_session_v1(text, boolean) to service_role;

-- The SumUp checkout row of a kiosk payment, in the shape of sumup_checkout_by_idempotency_v1, or null (unknown key, or
-- another kiosk's). orderNumber once the order is booked.
create function public.kiosk_checkout_row_v1(p_kiosk_id uuid, p_idempotency_key text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'id', c.id, 'idempotencyKey', c.idempotency_key, 'amountCents', c.amount_cents, 'currency', c.currency,
    'readerId', c.reader_id, 'clientTransactionId', c.client_transaction_id, 'checkoutId', c.checkout_id,
    'status', c.status, 'failureReason', c.failure_reason, 'tenantId', c.tenant_id,
    'orderNumber', (select o.order_number from public.orders o where o.id = k.order_id))
  from public.kiosk_checkouts k
  join public.sumup_reader_checkouts c on c.tenant_id = k.tenant_id and c.idempotency_key = k.idempotency_key and c.kiosk_id = k.kiosk_id
  where k.kiosk_id = p_kiosk_id and k.idempotency_key = p_idempotency_key
$$;
revoke all on function public.kiosk_checkout_row_v1(uuid, text) from public, anon, authenticated;
grant execute on function public.kiosk_checkout_row_v1(uuid, text) to service_role;

-- Start of a card payment: the cart priced by the server (kiosk_price_cart), stored with the key, and the SumUp claim on
-- the kiosk's Solo for exactly that amount (as sumup_claim_checkout_v1, without a staff member). The same key again
-- returns the stored claim (created false), never a second one; a key of another kiosk is refused.
-- {rateLimited:true, retryAfterSeconds} when the kiosk ordered too often. Raises reader_not_ready without a Solo.
create function public.kiosk_claim_checkout_v1(p_kiosk_id uuid, p_idempotency_key text, p_items jsonb, p_expected_total_cents integer)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.kiosk_devices%rowtype; v_existing public.kiosk_checkouts%rowtype; v_wait integer; v_priced jsonb;
  c public.sumup_reader_checkouts%rowtype; begin
  if p_idempotency_key is null or p_idempotency_key !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    raise exception 'Invalid kiosk checkout' using errcode = '22023';
  end if;
  select k.* into v from public.kiosk_devices k join public.tenants t on t.id = k.tenant_id and t.is_active
   where k.id = p_kiosk_id and k.revoked_at is null;
  if not found then raise exception 'kiosk not found' using errcode = 'P0002'; end if;
  select * into v_existing from public.kiosk_checkouts where tenant_id = v.tenant_id and idempotency_key = p_idempotency_key;
  if found then
    if v_existing.kiosk_id <> v.id then raise exception 'checkout of another kiosk' using errcode = '22023', hint = 'idempotency_mismatch'; end if;
    return public.kiosk_checkout_row_v1(v.id, p_idempotency_key) || jsonb_build_object('created', false);
  end if;
  if v.reader_id is null or not public.kiosk_card_ready(v) then
    raise exception 'No Solo assigned to this kiosk' using errcode = '22023', hint = 'reader_not_ready';
  end if;
  v_wait := public.rate_limit_hit(null, 'kiosk_order', 'device', v.id::text);
  if v_wait > 0 then return jsonb_build_object('rateLimited', true, 'retryAfterSeconds', v_wait); end if;
  v_priced := public.kiosk_price_cart(v.tenant_id, p_items, p_expected_total_cents);
  insert into public.kiosk_checkouts(tenant_id, kiosk_id, idempotency_key, lines, subtotal_cents, deposit_cents, total_cents)
  values (v.tenant_id, v.id, p_idempotency_key, v_priced -> 'lines', (v_priced ->> 'subtotalCents')::integer,
    (v_priced ->> 'depositCents')::integer, (v_priced ->> 'totalCents')::integer);
  insert into public.sumup_reader_checkouts(tenant_id, idempotency_key, amount_cents, currency, reader_id, actor_user_id, kiosk_id)
  values (v.tenant_id, p_idempotency_key, (v_priced ->> 'totalCents')::integer, 'EUR', v.reader_id, null, v.id)
  returning * into c;
  return jsonb_build_object(
    'id', c.id, 'idempotencyKey', c.idempotency_key, 'amountCents', c.amount_cents, 'currency', c.currency,
    'readerId', c.reader_id, 'clientTransactionId', c.client_transaction_id, 'checkoutId', c.checkout_id,
    'status', c.status, 'failureReason', c.failure_reason, 'tenantId', c.tenant_id, 'created', true);
end $$;
revoke all on function public.kiosk_claim_checkout_v1(uuid, text, jsonb, integer) from public, anon, authenticated;
grant execute on function public.kiosk_claim_checkout_v1(uuid, text, jsonb, integer) to service_role;

-- After SumUp confirmed the payment (the Worker asked SumUp itself): the order from the stored lines, once. Only when the
-- claim is successful and its amount is the stored total. Returns {orderId, orderNumber, receiptUrl} (receiptUrl: the
-- digital receipt's link, a new one per call, at most 5 per order; null when switched off or no shop domain).
create function public.kiosk_complete_checkout_v1(p_kiosk_id uuid, p_idempotency_key text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare k public.kiosk_checkouts%rowtype; c public.sumup_reader_checkouts%rowtype; v public.kiosk_devices%rowtype;
  v_order jsonb; v_number bigint; begin
  select * into k from public.kiosk_checkouts where kiosk_id = p_kiosk_id and idempotency_key = p_idempotency_key for update;
  if not found then raise exception 'checkout not found' using errcode = 'P0002'; end if;
  select * into c from public.sumup_reader_checkouts
   where tenant_id = k.tenant_id and idempotency_key = k.idempotency_key and kiosk_id = k.kiosk_id;
  if not found or c.status <> 'successful' then raise exception 'payment not confirmed' using errcode = '22023', hint = 'payment_open'; end if;
  if c.amount_cents <> k.total_cents then
    raise exception 'paid amount does not match the order' using errcode = '22023', hint = 'amount_mismatch';
  end if;
  if k.order_id is null then
    select * into v from public.kiosk_devices where id = k.kiosk_id;
    v_order := public.kiosk_insert_order(v, jsonb_build_object('lines', k.lines, 'subtotalCents', k.subtotal_cents,
      'depositCents', k.deposit_cents, 'totalCents', k.total_cents), true);
    update public.kiosk_checkouts set order_id = (v_order ->> 'orderId')::uuid, updated_at = now() where id = k.id returning * into k;
  end if;
  select o.order_number into v_number from public.orders o where o.id = k.order_id;
  return jsonb_build_object('orderId', k.order_id, 'orderNumber', v_number,
    'receiptUrl', public.order_digital_receipt_url(k.tenant_id, k.order_id, v_number, 'kiosk'));
end $$;
revoke all on function public.kiosk_complete_checkout_v1(uuid, text) from public, anon, authenticated;
grant execute on function public.kiosk_complete_checkout_v1(uuid, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- The counter: a kiosk order paid at the counter, or cancelled there
-- ---------------------------------------------------------------------------------------------
-- "Bar kassiert" / "Karte kassiert" (Theke and Bestellungen; desk roles of the business): the open kiosk order is paid
-- with that method. It is then confirmed (orders_kiosk_payment) and goes to the kitchen and HelloCash; drinks only go
-- straight to ready.
create function public.settle_kiosk_order_v1(p_tenant_id uuid, p_order_id uuid, p_payment_method public.payment_method,
  p_source text default 'admin_ui') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; o public.orders%rowtype; begin
  v_role := public.tenant_desk_role(p_tenant_id, auth.uid(), p_source);
  perform public.assert_tenant_writable(p_tenant_id);
  if p_payment_method is null or p_payment_method not in ('cash', 'card') then
    raise exception 'counter payment must be cash or card' using errcode = '22023';
  end if;
  select * into o from public.orders where id = p_order_id and tenant_id = p_tenant_id for update;
  if not found or o.channel is distinct from 'kiosk' then raise exception 'order not found' using errcode = 'P0002'; end if;
  if o.status = 'cancelled' then raise exception 'order is cancelled' using errcode = '22023', hint = 'order_cancelled'; end if;
  if o.payment_status = 'paid' then
    return jsonb_build_object('orderId', o.id, 'orderNumber', o.order_number, 'status', o.status, 'paymentMethod', o.payment_method, 'changed', false);
  end if;
  update public.orders set payment_method = p_payment_method, payment_status = 'paid', updated_at = now()
   where id = o.id returning * into o;
  if o.status = 'confirmed' and public.order_is_drinks_only(o.id) then
    update public.orders set status = 'ready', updated_at = now() where id = o.id returning * into o;
  end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'order.kiosk_paid', o.id::text,
    jsonb_build_object('paymentStatus', 'pending'), jsonb_build_object('paymentStatus', 'paid', 'paymentMethod', p_payment_method,
      'orderNumber', o.order_number, 'totalCents', o.total_cents));
  return jsonb_build_object('orderId', o.id, 'orderNumber', o.order_number, 'status', o.status, 'paymentMethod', o.payment_method, 'changed', true);
end $$;
revoke all on function public.settle_kiosk_order_v1(uuid, uuid, public.payment_method, text) from public, anon;
grant execute on function public.settle_kiosk_order_v1(uuid, uuid, public.payment_method, text) to authenticated;

-- Storno of a kiosk order, by the rules of cancel_counter_order_v1: open, any desk role; paid, owners and admins only.
create function public.cancel_kiosk_order_v1(p_order_id uuid, p_source text default 'admin_ui') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.orders%rowtype; v_role public.user_role; v_prev_status public.order_status; begin
  if p_source is null or p_source not in ('admin_ui', 'api', 'ai') then raise exception 'Invalid source' using errcode = '22023'; end if;
  select * into v from public.orders where id = p_order_id for update;
  if not found then raise exception 'order not found' using errcode = 'P0002'; end if;
  select role into v_role from public.tenant_users where tenant_id = v.tenant_id and user_id = auth.uid();
  if v_role is null or v_role not in ('owner', 'admin', 'staff', 'cashier', 'kitchen') then
    raise exception 'order not found' using errcode = 'P0002';
  end if;
  perform public.assert_tenant_writable(v.tenant_id);
  if v.channel is distinct from 'kiosk' then raise exception 'not a kiosk order' using errcode = '22023'; end if;
  if v.status = 'cancelled' then return jsonb_build_object('orderId', v.id, 'status', v.status); end if;
  if v.payment_status = 'paid' and v_role not in ('owner', 'admin') then
    raise exception 'Only owners and admins may cancel a paid kiosk order' using errcode = '42501';
  end if;
  v_prev_status := v.status;
  update public.orders set status = 'cancelled', updated_at = now() where id = v.id returning * into v;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (v.tenant_id, auth.uid(), v_role, p_source, 'order.kiosk_cancelled', v.id::text,
    jsonb_build_object('status', v_prev_status, 'paymentStatus', v.payment_status),
    jsonb_build_object('status', 'cancelled', 'paymentStatus', v.payment_status));
  return jsonb_build_object('orderId', v.id, 'status', v.status);
end $$;
revoke all on function public.cancel_kiosk_order_v1(uuid, text) from public, anon;
grant execute on function public.cancel_kiosk_order_v1(uuid, text) to authenticated;

-- A kiosk checkout still pending at SumUp that can no longer be queried: SumUp answered "not found", the business has no
-- SumUp credentials any more, or the Solo it ran on is no longer the kiosk's. Never "not paid": staff check the SumUp
-- account and may then mark it "Erledigt".
create function public.kiosk_checkout_unqueryable(p_checkout public.kiosk_checkouts, p_sumup public.sumup_reader_checkouts) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_sumup.status = 'pending' and p_sumup.checkout_id is not null and (
    p_checkout.sumup_gone_at is not null
    or not exists (select 1 from public.tenant_integrations i
        join public.tenant_integration_secrets s on s.tenant_id = i.tenant_id and s.provider = i.provider
       where i.tenant_id = p_checkout.tenant_id and i.provider = 'sumup' and i.status = 'connected' and i.external_account_id is not null)
    or (select d.reader_id from public.kiosk_devices d where d.id = p_checkout.kiosk_id) is distinct from p_sumup.reader_id)
$$;
revoke all on function public.kiosk_checkout_unqueryable(public.kiosk_checkouts, public.sumup_reader_checkouts) from public, anon, authenticated, service_role;

-- The Worker's resolve route: SumUp answered "not found" for this kiosk checkout (service role).
create function public.kiosk_checkout_gone_v1(p_kiosk_id uuid, p_idempotency_key text) returns void
language sql security definer set search_path = public, pg_temp as $$
  update public.kiosk_checkouts set sumup_gone_at = now(), updated_at = now()
   where kiosk_id = p_kiosk_id and idempotency_key = p_idempotency_key and order_id is null and sumup_gone_at is null
$$;
revoke all on function public.kiosk_checkout_gone_v1(uuid, text) from public, anon, authenticated;
grant execute on function public.kiosk_checkout_gone_v1(uuid, text) to service_role;

-- Kiosk card payments the Theke has to look at (desk roles): older than the kiosk's 2 minutes, no order booked, not
-- "Erledigt", and either paid at SumUp (paid: the Worker route /api/kiosk/checkout/resolve books it) or still open
-- (open: the same route asks SumUp again and books it once paid). Cancelled or declined payments never show.
create function public.list_kiosk_checkout_issues_v1(p_tenant_id uuid, p_source text default 'admin_ui') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.tenant_desk_role(p_tenant_id, auth.uid(), p_source);
  return coalesce((select jsonb_agg(jsonb_build_object('id', k.id, 'kioskId', k.kiosk_id, 'idempotencyKey', k.idempotency_key,
      'kioskName', d.name, 'createdAt', k.created_at, 'totalCents', k.total_cents,
      'state', case when c.status = 'successful' then 'paid' else 'open' end,
      'unqueryable', public.kiosk_checkout_unqueryable(k, c),
      'canHandle', c.status = 'successful' or c.checkout_id is null or public.kiosk_checkout_unqueryable(k, c),
      'lines', (select coalesce(jsonb_agg(jsonb_build_object('name', l ->> 'productName', 'quantity', (l ->> 'quantity')::integer,
          'options', (select coalesce(jsonb_agg(o ->> 'name'), '[]'::jsonb)
            from jsonb_array_elements(case when jsonb_typeof(l -> 'options') = 'array' then l -> 'options' else '[]'::jsonb end) o))
          order by n), '[]'::jsonb)
        from jsonb_array_elements(k.lines) with ordinality x(l, n))) order by k.created_at, k.id)
    from public.kiosk_checkouts k
    join public.kiosk_devices d on d.id = k.kiosk_id
    join public.sumup_reader_checkouts c on c.tenant_id = k.tenant_id and c.idempotency_key = k.idempotency_key and c.kiosk_id = k.kiosk_id
   where k.tenant_id = p_tenant_id and k.order_id is null and k.handled_at is null
     and k.created_at < now() - interval '2 minutes' and c.status in ('successful', 'pending')), '[]'::jsonb);
end $$;
revoke all on function public.list_kiosk_checkout_issues_v1(uuid, text) from public, anon;
grant execute on function public.list_kiosk_checkout_issues_v1(uuid, text) to authenticated;

-- "Erledigt" (desk roles): staff dealt with such a payment by hand (booked it at the Theke, refunded it in the SumUp app);
-- it leaves the list. Only a payment SumUp confirmed, one that never reached SumUp (no checkout id, it can never
-- resolve), or one that can no longer be queried (kiosk_checkout_unqueryable): a checkout still running at SumUp may still
-- be paid and stays until SumUp ends it (hint payment_open). A
-- payment whose order is booked cannot be marked. Returns whether it was marked now.
create function public.kiosk_checkout_handled_v1(p_tenant_id uuid, p_checkout_id uuid, p_source text default 'admin_ui') returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; k public.kiosk_checkouts%rowtype; begin
  v_role := public.tenant_desk_role(p_tenant_id, auth.uid(), p_source);
  perform public.assert_tenant_writable(p_tenant_id);
  if exists (select 1 from public.kiosk_checkouts x join public.sumup_reader_checkouts c
      on c.tenant_id = x.tenant_id and c.idempotency_key = x.idempotency_key and c.kiosk_id = x.kiosk_id
     where x.id = p_checkout_id and x.tenant_id = p_tenant_id and c.status <> 'successful' and c.checkout_id is not null
       and not public.kiosk_checkout_unqueryable(x, c)) then
    raise exception 'payment still open at SumUp' using errcode = '22023', hint = 'payment_open';
  end if;
  update public.kiosk_checkouts set handled_at = now(), updated_at = now()
   where id = p_checkout_id and tenant_id = p_tenant_id and order_id is null and handled_at is null returning * into k;
  if not found then return false; end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'kiosk.checkout_handled', k.id::text, null,
    jsonb_build_object('kioskId', k.kiosk_id, 'totalCents', k.total_cents, 'status',
      (select c.status from public.sumup_reader_checkouts c where c.tenant_id = k.tenant_id and c.idempotency_key = k.idempotency_key and c.kiosk_id = k.kiosk_id)));
  return true;
end $$;
revoke all on function public.kiosk_checkout_handled_v1(uuid, uuid, text) from public, anon;
grant execute on function public.kiosk_checkout_handled_v1(uuid, uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Orders: a kiosk order reaches the kitchen only once paid
-- ---------------------------------------------------------------------------------------------
-- Paid (by the counter, any path): an open kiosk order is confirmed in the same update, so the kitchen board, the receipt
-- (queue_order_receipts: newly paid and accepted) and the kitchen ticket follow. Unpaid: it leaves `new` only to
-- `cancelled`; accepting it is refused for every caller and path (22023, hint kiosk_payment_open).
create function public.guard_kiosk_order_payment() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.channel is distinct from 'kiosk' then return new; end if;
  if new.payment_status = 'paid' and old.payment_status is distinct from 'paid' and new.status = 'new' then
    new.status := 'confirmed';
  end if;
  if old.status = 'new' and new.status not in ('new', 'cancelled') and new.payment_status <> 'paid' then
    raise exception 'kiosk order is not paid yet' using errcode = '22023', hint = 'kiosk_payment_open';
  end if;
  return new;
end $$;
revoke all on function public.guard_kiosk_order_payment() from public, anon, authenticated, service_role;
create trigger orders_kiosk_payment before update of status, payment_status on public.orders
  for each row execute function public.guard_kiosk_order_payment();

-- The kitchen ticket of the network printer (202611132101, 202610291401): a kiosk order gets it once it is paid (paid on
-- the kiosk's Solo when it is created, or paid later at the counter). Phone and online orders exactly as before; a Theke
-- order still gets none.
create or replace function public.queue_order_server_print() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.channel = 'kiosk' then
    begin
      if new.payment_status = 'paid' and (tg_op = 'INSERT' or old.payment_status is distinct from 'paid') and new.status <> 'cancelled' then
        perform public.server_enqueue_order_print(new, 'kitchen', 'kiosk_order_paid');
      end if;
    exception when others then
      raise warning 'server print of order % not queued (%)', new.id, sqlstate;
    end;
    return null;
  end if;
  if new.channel = 'phone' then
    begin
      if tg_op = 'INSERT' and new.status <> 'cancelled' then
        perform public.server_enqueue_order_print(new, 'kitchen', 'phone_order_received');
      end if;
    exception when others then
      raise warning 'server print of order % not queued (%)', new.id, sqlstate;
    end;
    return null;
  end if;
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

comment on function public.place_kiosk_order_v1(text, jsonb, integer) is
  'Kiosk "An der Kasse bezahlen" (docs/KIOSK.md): an open kiosk order for the counter; nothing in the kitchen or HelloCash until paid.';
comment on function public.kiosk_complete_checkout_v1(uuid, text) is
  'Kiosk card payment (docs/KIOSK.md): books the server-priced order once SumUp confirmed exactly its amount; service role only.';
