-- Kundendisplay: digitaler Bon als QR-Code (docs/KUNDENDISPLAY.md "Digitaler Bon"). Builds on 202611281301_customer_display.sql.
-- Owner 29.11.2026: "können wir beim kundendisplay auch direkt qr code scannen lassen, nachdem er bestellt hat",
-- "bon … als qr code", "fertig bestätigen lassen und wenn der kunde nichts macht direkt auf default springen … etwa 1 minute".
--
-- After a Theke sale the display shows "Danke! Deine Nr. …" with a QR code. It links to the digital receipt of that order on
-- the restaurant's own shop host: https://<tenants.domain>/beleg#<token>. The page shows line items, totals, the VAT
-- breakdown, the payment method, order number, date and the HelloCash receipt number when there is one. It never shows
-- the customer's name, phone, address, e-mail, notes, line notes or account. The paper receipt stays as it is; the QR
-- code is an extra.
--
--   order_digital_receipts  one row per token: business, order, SHA-256 of the token (never the token), expiry. Closed
--                           to the Data API roles; read only through get_digital_receipt_v1.
--   token                   24 random bytes (192 bit), base64url, 32 characters. Not the order id, not derived from it.
--                           Minted by the database only, for a paid counter sale of this Theke's business within
--                           15 minutes of the sale, whose number the display shows. At most 5 per order.
--   expiry                  customer_display_settings.receipt_days (default 90 days from the sale). After that the page
--                           says "abgelaufen"; expired rows are deleted (bounded batches on each new receipt).
--   lookup                  anon, rate-limited per network (cf-connecting-ip, as order_create) and platform-wide
--                           (rate_limit_rules, action digital_receipt_view).
--
-- The Theke sends the order id with "Danke" (publish_customer_display_v1); the display never gets it. What the display
-- gets is the receipt link, added here after cleaning, so no client can put another link on the display.
-- A second QR code on "Danke" (optional, per business): customer_display_settings.signup_url / signup_label / signup_until.
-- Köfteman: "Konto anlegen & Gewinnspiel-Lose sichern" → https://<domain>/gewinnspiel, until the raffle closes.

-- ---------------------------------------------------------------------------------------------
-- Receipt lookups: per client network and a platform-wide cap. A token cannot be guessed (192 bit); the limit only
-- protects the database. A customer opens a receipt a few times; many customers can share one mobile network address.
-- ---------------------------------------------------------------------------------------------
alter table public.rate_limit_rules drop constraint rate_limit_rules_action_check;
alter table public.rate_limit_rules add constraint rate_limit_rules_action_check
  check (action in ('order_create','checkout_start','invitation_preview','invitation_accept','address_lookup','cart_quote','coupon_attempt',
    'phone_code_send','newsletter_subscribe','print_poll','tracking_consent','kitchen_login','kitchen_sumup_start','kitchen_sumup_poll',
    'customer_display_pair','digital_receipt_view'));
insert into public.rate_limit_rules(tenant_id, action, subject, max_hits, window_seconds) values
  (null, 'digital_receipt_view', 'ip', 60, 600),
  (null, 'digital_receipt_view', 'ip', 400, 86400),
  (null, 'digital_receipt_view', 'platform', 5000, 600);

-- ---------------------------------------------------------------------------------------------
-- Settings per business: the receipt QR code (on by default, 90 days) and the optional sign-up QR code.
-- ---------------------------------------------------------------------------------------------
alter table public.customer_display_settings
  add column receipt_qr boolean not null default true,
  add column receipt_days integer not null default 90 check (receipt_days between 1 and 365),
  add column signup_url text check (signup_url is null or (signup_url ~ '^https://[^[:space:]"<>]+$' and char_length(signup_url) <= 300)),
  add column signup_label text check (signup_label is null or char_length(btrim(signup_label)) between 1 and 80),
  add column signup_until timestamptz;

update public.customer_display_settings s
   set signup_url = 'https://' || t.domain || '/gewinnspiel',
       signup_label = 'Konto anlegen & Gewinnspiel-Lose sichern',
       -- Teilnahmeschluss of the raffle (docs/GEWINNSPIEL.md); afterwards the second QR code is not shown.
       signup_until = timestamptz '2026-12-05 17:00:00 Europe/Berlin',
       updated_at = now()
  from public.tenants t
 where t.id = s.tenant_id and t.slug = 'koefteman' and t.domain ~ '^[a-z0-9.-]+$';

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
create table public.order_digital_receipts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  token_hash bytea not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index order_digital_receipts_order on public.order_digital_receipts(order_id);
create index order_digital_receipts_expires on public.order_digital_receipts(expires_at);
alter table public.order_digital_receipts enable row level security;
revoke all on table public.order_digital_receipts from public, anon, authenticated;
grant select, insert, update, delete on table public.order_digital_receipts to service_role;
comment on table public.order_digital_receipts is
  'Digitaler Bon (docs/KUNDENDISPLAY.md): token hash, order and expiry per QR code on the Kundendisplay; no personal data.';

-- The order whose receipt link the state of a Theke holds (so a repeated "Danke" keeps its QR code).
alter table public.customer_display_states add column receipt_order_id uuid references public.orders(id) on delete set null;

-- ---------------------------------------------------------------------------------------------
-- A receipt link for a sale just booked at a Theke: https://<domain>/beleg#<token>, or null (switched off, no shop
-- domain, not a paid counter sale of this business, older than 15 minutes, another number, cancelled, 5 links already).
-- ---------------------------------------------------------------------------------------------
create function public.customer_display_receipt_url(p_tenant_id uuid, p_order_id uuid, p_order_number bigint) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_domain text; v_days integer; v_on boolean; v_token text; begin
  select coalesce(s.receipt_qr, true), coalesce(s.receipt_days, 90) into v_on, v_days
    from public.tenants t left join public.customer_display_settings s on s.tenant_id = t.id
   where t.id = p_tenant_id and t.is_active;
  if not found or not v_on then return null; end if;
  select t.domain into v_domain from public.tenants t where t.id = p_tenant_id;
  v_domain := lower(btrim(coalesce(v_domain, '')));
  if v_domain !~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' then return null; end if;
  if not exists (select 1 from public.orders o
     where o.id = p_order_id and o.tenant_id = p_tenant_id and o.channel = 'counter' and o.payment_status = 'paid'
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
revoke all on function public.customer_display_receipt_url(uuid, uuid, bigint) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The Theke's state, as before; on "Danke" with the sale's order id the display also gets the receipt link.
-- ---------------------------------------------------------------------------------------------
create or replace function public.publish_customer_display_v1(p_tenant_id uuid, p_counter_key text, p_state jsonb, p_source text default 'admin_ui') returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_state jsonb; v_order_id uuid; v_kept_order uuid; v_url text; begin
  perform public.tenant_desk_role(p_tenant_id, auth.uid(), p_source);
  if p_counter_key is null or p_counter_key !~ '^[A-Za-z0-9_-]{8,64}$' then raise exception 'invalid counter key' using errcode = '22023'; end if;
  if octet_length(coalesce(p_state, 'null'::jsonb)::text) > 65536 then raise exception 'state too large' using errcode = '22023'; end if;
  -- Cleaned first: whatever the client sends (an orderId, a receiptUrl, customer data) is dropped here.
  v_state := public.customer_display_clean_state(p_state);
  if v_state ->> 'phase' = 'thanks' and v_state ? 'orderNumber' and jsonb_typeof(p_state -> 'orderId') = 'string'
     and (p_state ->> 'orderId') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    v_order_id := (p_state ->> 'orderId')::uuid;
    -- The same "Danke" again (heartbeat, a re-render): the same link, not a new one.
    select s.receipt_order_id, s.state ->> 'receiptUrl' into v_kept_order, v_url from public.customer_display_states s
     where s.tenant_id = p_tenant_id and s.counter_key = p_counter_key;
    if v_kept_order is distinct from v_order_id then v_url := null; end if;
    if v_url is null then v_url := public.customer_display_receipt_url(p_tenant_id, v_order_id, (v_state ->> 'orderNumber')::bigint); end if;
    if v_url is null then v_order_id := null; else v_state := v_state || jsonb_build_object('receiptUrl', v_url); end if;
  end if;
  insert into public.customer_display_states(tenant_id, counter_key, state, receipt_order_id, updated_at)
  values (p_tenant_id, p_counter_key, v_state, v_order_id, now())
  on conflict (tenant_id, counter_key) do update
    set state = excluded.state, receipt_order_id = excluded.receipt_order_id, updated_at = excluded.updated_at;
  return (select count(*) from public.customer_displays where tenant_id = p_tenant_id and counter_key = p_counter_key and revoked_at is null);
end $$;
revoke all on function public.publish_customer_display_v1(uuid, text, jsonb, text) from public, anon;
grant execute on function public.publish_customer_display_v1(uuid, text, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The display, as before, plus the optional sign-up QR code of the business (null when none or past signup_until).
-- ---------------------------------------------------------------------------------------------
create or replace function public.get_customer_display_v1(p_token text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_display public.customer_displays%rowtype; v_name text; v_state jsonb; v_updated timestamptz;
  v_settings public.customer_display_settings%rowtype; v_signup jsonb; begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
  select d.* into v_display from public.customer_displays d
   where d.token_hash = extensions.digest(p_token, 'sha256') and d.revoked_at is null;
  if not found then return null; end if;
  select t.name into v_name from public.tenants t where t.id = v_display.tenant_id and t.is_active;
  if not found then return null; end if;
  if v_display.last_seen_at is null or v_display.last_seen_at < now() - interval '1 minute' then
    update public.customer_displays set last_seen_at = now() where id = v_display.id;
  end if;
  select s.state, s.updated_at into v_state, v_updated from public.customer_display_states s
   where s.tenant_id = v_display.tenant_id and s.counter_key = v_display.counter_key;
  if v_state is null or v_updated < now() - interval '30 minutes' then v_state := jsonb_build_object('phase', 'idle'); end if;
  select s.* into v_settings from public.customer_display_settings s where s.tenant_id = v_display.tenant_id;
  if v_settings.signup_url is not null and v_settings.signup_label is not null
     and (v_settings.signup_until is null or v_settings.signup_until > now()) then
    v_signup := jsonb_build_object('url', v_settings.signup_url, 'label', btrim(v_settings.signup_label));
  end if;
  return jsonb_build_object('tenantId', v_display.tenant_id, 'tenantName', v_name, 'hints', coalesce(v_settings.hints, '[]'::jsonb),
    'state', v_state, 'ageSeconds', coalesce(floor(extract(epoch from now() - v_updated))::integer, 0), 'signup', v_signup);
end $$;
revoke all on function public.get_customer_display_v1(text) from public;
grant execute on function public.get_customer_display_v1(text) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- The receipt page (anon key, no session): token -> receipt.
-- {ok:true, receipt} | {ok:false, reason:'not_found'} (unknown, malformed or expired token, business suspended)
-- | {ok:false, reason:'rate_limited', retryAfterSeconds}. Every lookup counts.
-- Never: customer name, phone, e-mail, address, order notes, line notes, customer or account ids.
-- ---------------------------------------------------------------------------------------------
create function public.get_digital_receipt_v1(p_token text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_wait integer; r public.order_digital_receipts%rowtype; o public.orders%rowtype; t public.tenants%rowtype;
  v_items jsonb; v_sale jsonb; v_cancelled boolean; begin
  v_wait := greatest(public.rate_limit_hit(null, 'digital_receipt_view', 'ip', public.rate_limit_client_ip()),
                     public.rate_limit_hit(null, 'digital_receipt_view', 'platform', 'all'));
  if v_wait > 0 then return jsonb_build_object('ok', false, 'reason', 'rate_limited', 'retryAfterSeconds', v_wait); end if;
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{32}$' then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  select * into r from public.order_digital_receipts d where d.token_hash = extensions.digest(p_token, 'sha256') and d.expires_at > now();
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  select * into t from public.tenants where id = r.tenant_id and is_active;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  select * into o from public.orders where id = r.order_id and tenant_id = r.tenant_id;
  if not found then return jsonb_build_object('ok', false, 'reason', 'not_found'); end if;
  v_cancelled := o.status = 'cancelled' or o.payment_status = 'refunded';
  -- The lines as the order confirmation shows them (name, quantity, line total, deposit per unit, chosen options);
  -- never the line's preparation note.
  select coalesce(jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity, 'unitCents', i.unit_price_cents,
      'lineTotalCents', i.line_total_cents, 'taxRate', i.tax_rate, 'depositCents', i.deposit_cents,
      'options', case when jsonb_typeof(i.options) = 'array' then i.options else '[]'::jsonb end)
    order by i.created_at, i.id), '[]'::jsonb)
    into v_items from public.order_items i where i.order_id = o.id and i.tenant_id = o.tenant_id;
  -- The cash register's receipt (HelloCash), once booked: number, test or not, its own digital link while the sale
  -- stands, and the TSE data.
  select jsonb_build_object('number', s.external_number, 'testMode', s.test_mode,
      'url', case when not v_cancelled then s.receipt_url end,
      'tse', case when jsonb_typeof(s.signature -> 'lines') = 'array' then s.signature -> 'lines' else '[]'::jsonb end)
    into v_sale from public.order_receipts s
   where s.tenant_id = o.tenant_id and s.order_id = o.id and s.kind = 'sale' and s.status = 'issued'
   order by s.created_at limit 1;
  return jsonb_build_object('ok', true, 'receipt', jsonb_build_object(
    'business', jsonb_build_object('name', t.name, 'addressLine1', t.address_line1, 'addressLine2', t.address_line2,
      'postalCode', t.postal_code, 'city', t.city),
    'orderNumber', o.order_number::text, 'createdAt', o.created_at, 'timezone', t.timezone, 'currency', t.currency,
    'orderType', o.order_type, 'paymentMethod', o.payment_method, 'paymentStatus', o.payment_status, 'cancelled', v_cancelled,
    'items', v_items, 'totalCents', o.total_cents, 'deliveryFeeCents', o.delivery_fee_cents, 'discountCents', o.discount_cents,
    'depositCents', o.deposit_cents, 'vatBreakdown', public.order_vat_breakdown(o.id), 'cashRegister', v_sale,
    'expiresAt', r.expires_at));
end $$;
revoke all on function public.get_digital_receipt_v1(text) from public;
grant execute on function public.get_digital_receipt_v1(text) to anon, authenticated;
comment on function public.get_digital_receipt_v1(text) is
  'Digitaler Bon (docs/KUNDENDISPLAY.md): line items, totals, VAT, payment, number, date, HelloCash number by an unguessable token; never customer data. Rate-limited.';
