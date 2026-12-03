-- Werbe-Tracking, step 3 (docs/WERBE_TRACKING.md): the purchase as server event, Meta Conversions API and TikTok Events
-- API, only for a visitor who consented to that vendor, deduplicated with the browser pixel of step 2
-- (202610281601_tracking_consent.sql) through the same event ID: the order ID.
-- * New banner text tc-2026-10-29: it names the server events and the hashed e-mail address and phone number
--   (advanced matching), so every visitor is asked again and only a consent to this wording counts for server events.
-- * create_public_order_secure_v2 takes p_context.consent = {consentId, textVersion, match: {fbp, fbc, ttp, ttclid}}
--   from the shop (only while the visitor's decision allows a vendor) and hands the rest of the context on unchanged.
--   record_order_ad_consent checks it against the consent log: the latest decision of this consent ID at this
--   restaurant is on the current text version, at most 12 months old and allows the vendor. Only then, and only for a
--   channel that is on with server events, it writes an order_ad_events row with the consent snapshot and the match
--   data of that vendor (its click/browser IDs, the client's IP address and user agent from the request headers).
--   Anything else (no consent, a denied vendor, an unknown ID, a malformed context) writes nothing and never fails
--   the order.
-- * The purchase moment (owner, 28.10.2026): an online payment (Stripe, PayPal) when it is paid, a cash order when the
--   restaurant accepts it. The trigger on orders then queues the outbox job ads.purchase (provider meta or tiktok,
--   subject the order, repeatable: both providers deduplicate by event ID). A cancelled or refunded order that was not
--   due yet sends nothing. A cancellation after sending is not reported (the providers offer no such call).
-- * The admin Worker sends the job when ADS_EVENTS_ENABLED is "true" (order_ad_event_context_v1, ad_channel_token_v1,
--   finish_order_ad_event_v1). The value is the amount paid after all discounts, vouchers and credit, delivery fee
--   included (orders.total_cents). With advanced matching on, the context carries the SHA-256 hashes of the e-mail
--   address, the phone number and the customer ID, never the values.
-- * Match data is cleared when the event is finished and at the latest after 7 days (purge_tracking_consent_v1, which
--   also ends events that never became due within 7 days).
-- * get_tracking_consent_stats_v1: aggregates for Marketing -> Statistiken (decisions, share allowed, purchase events
--   per channel). Owners and admins; nothing per person.

-- ---------------------------------------------------------------------------------------------
-- Banner text naming the server events and advanced matching
-- ---------------------------------------------------------------------------------------------
update public.tracking_consent_texts set is_current = false where is_current;
insert into public.tracking_consent_texts(version, text, vendors, is_current) values ('tc-2026-10-29',
  '{name} möchte mit deiner Einwilligung die Werbe-Pixel der unten genannten Anbieter einsetzen. Sie speichern Cookies '
  || 'auf deinem Gerät und übermitteln Angaben zu deinem Besuch an den jeweiligen Anbieter: aufgerufene Seiten, angesehene '
  || 'und in den Warenkorb gelegte Produkte, Bestellwert und Bestellnummer, dazu technische Angaben wie IP-Adresse und '
  || 'Browser. Nach einer Bestellung meldet zusätzlich unser Server den Kauf an diese Anbieter, mit deiner E-Mail-Adresse '
  || 'und Telefonnummer nur als verschlüsselter Prüfwert (Hash), damit der Kauf deiner Werbung zugeordnet werden kann. So '
  || 'können wir messen, welche Bestellungen über unsere Werbung entstehen, und dir passende Werbung zeigen. Die Anbieter '
  || 'verarbeiten diese Daten auch außerhalb der EU, insbesondere in den USA. Ohne deine Einwilligung wird nichts davon '
  || 'geladen oder gesendet. Du kannst deine Entscheidung jederzeit unter „Cookie-Einstellungen“ ändern oder widerrufen. '
  || 'Details in der Datenschutzerklärung.',
  jsonb_build_object(
    'meta', jsonb_build_object('name', 'Meta (Facebook, Instagram)', 'company', 'Meta Platforms Ireland Ltd., Dublin, Irland',
      'purpose', 'Meta-Pixel und Conversions API: Erfolgsmessung und Zielgruppen für Werbung auf Facebook und Instagram.'),
    'tiktok', jsonb_build_object('name', 'TikTok', 'company', 'TikTok Technology Limited, Dublin, Irland',
      'purpose', 'TikTok-Pixel und Events API: Erfolgsmessung und Zielgruppen für Werbung auf TikTok.'),
    'google_ads', jsonb_build_object('name', 'Google Ads', 'company', 'Google Ireland Limited, Dublin, Irland',
      'purpose', 'Google-Ads-Conversion-Tracking: Erfolgsmessung für Werbung bei Google.')),
  true);

-- ---------------------------------------------------------------------------------------------
-- Order <-> server purchase event
-- ---------------------------------------------------------------------------------------------
create table public.order_ad_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  order_id uuid not null references public.orders(id) on delete cascade,
  provider text not null check (provider in ('meta', 'tiktok')),
  -- The event ID both the browser pixel and the server event carry: the order ID (deduplication).
  event_id uuid not null,
  consent_id uuid not null,
  -- The decision the event rests on: {"textVersion", "action", "decidedAt", "marketing"}.
  consent_snapshot jsonb not null check (jsonb_typeof(consent_snapshot) = 'object'),
  -- Short-lived, only with consent: {"fbp", "fbc"} or {"ttp", "ttclid"}, "ip", "userAgent". Cleared when finished,
  -- at the latest after 7 days.
  match jsonb check (match is null or jsonb_typeof(match) = 'object'),
  -- pending: waits for the purchase moment; queued: in the outbox; sent, skipped (error_code says why), failed.
  status text not null default 'pending' check (status in ('pending', 'queued', 'sent', 'skipped', 'failed')),
  error_code text,
  -- Sent with the channel's test event code (shows only under "Ereignisse testen").
  test_event boolean not null default false,
  queued_at timestamptz,
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (order_id, provider)
);
create index order_ad_events_tenant_idx on public.order_ad_events(tenant_id, created_at desc);
create index order_ad_events_match_idx on public.order_ad_events(created_at) where match is not null or status in ('pending', 'queued');
alter table public.order_ad_events enable row level security;
revoke all on table public.order_ad_events from anon, authenticated, service_role;
comment on table public.order_ad_events is
  'Server purchase events of the ad channels (Meta, TikTok) per order, only with recorded consent. Match data is cleared after sending, at the latest after 7 days.';

-- A click/browser ID of the shop as the vendor formats it, or null.
create function public.order_ad_match_value(p_value text, p_pattern text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when length(p_value) between 1 and 600 and p_value ~ p_pattern then p_value end
$$;
revoke all on function public.order_ad_match_value(text, text) from public, anon, authenticated, service_role;

-- The purchase moment has come for this order: an online payment is paid, any other order (cash) is accepted.
create function public.order_ad_purchase_due(p_order public.orders) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select case when p_order.payment_method in ('stripe', 'paypal') then p_order.payment_status = 'paid'
    else p_order.status in ('confirmed', 'in_preparation', 'ready', 'picked_up', 'delivered') end
$$;
revoke all on function public.order_ad_purchase_due(public.orders) from public, anon, authenticated, service_role;

-- Moves the waiting events of an order on: cancelled or refunded before the purchase moment -> skipped; due -> queued
-- (outbox job ads.purchase) when the channel is still on with server events, otherwise skipped.
create function public.queue_order_ad_purchase(p_order public.orders) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare e record; begin
  if p_order.status = 'cancelled' or p_order.payment_status in ('refunded', 'failed') then
    update public.order_ad_events set status = 'skipped', error_code = 'cancelled', match = null, updated_at = now()
    where order_id = p_order.id and status = 'pending';
    return;
  end if;
  if not public.order_ad_purchase_due(p_order) then return; end if;
  for e in select a.id, a.provider, i.status = 'connected' and coalesce((i.configuration ->> 'server_events')::boolean, true) as active
    from public.order_ad_events a
    left join public.tenant_integrations i on i.tenant_id = a.tenant_id and i.provider = a.provider
    where a.order_id = p_order.id and a.status = 'pending' for update of a loop
    if coalesce(e.active, false) then
      update public.order_ad_events set status = 'queued', queued_at = now(), updated_at = now() where id = e.id;
      perform public.enqueue_integration_job(p_order.tenant_id, e.provider, 'ads.purchase', 'order', p_order.id, '{}'::jsonb, true);
    else
      update public.order_ad_events set status = 'skipped', error_code = 'channel_off', match = null, updated_at = now() where id = e.id;
    end if;
  end loop;
end $$;
revoke all on function public.queue_order_ad_purchase(public.orders) from public, anon, authenticated, service_role;

-- The shop's consent snapshot of an order (p_context.consent): writes one event per vendor the latest decision of
-- that consent ID allows (current text version, at most 12 months old) whose channel is on with server events. The
-- match data comes from the shop (that vendor's IDs only) and the request headers (IP address, user agent). Returns
-- the number of events written. Called by create_public_order_secure_v2 only.
create function public.record_order_ad_consent(p_tenant_id uuid, p_order_id uuid, p_consent jsonb) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_consent uuid; v_last public.tracking_consent_events; v_headers jsonb; v_ip text; v_ua text; v_in jsonb; c record;
  v_match jsonb; v_order public.orders; v_count integer := 0; begin
  if p_consent is null or jsonb_typeof(p_consent) <> 'object'
    or coalesce(p_consent ->> 'consentId', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return 0;
  end if;
  v_consent := (p_consent ->> 'consentId')::uuid;
  select * into v_last from public.tracking_consent_events where tenant_id = p_tenant_id and consent_id = v_consent
  order by created_at desc, id desc limit 1;
  if v_last.id is null or v_last.created_at < now() - interval '12 months'
    or v_last.text_version is distinct from p_consent ->> 'textVersion'
    or v_last.text_version is distinct from (select version from public.tracking_consent_texts where is_current) then
    return 0;
  end if;
  v_headers := public.rate_limit_request_headers();
  begin v_ip := host(btrim(v_headers ->> 'cf-connecting-ip')::inet); exception when others then v_ip := null; end;
  v_ua := nullif(left(btrim(v_headers ->> 'user-agent'), 512), '');
  v_in := case when jsonb_typeof(p_consent -> 'match') = 'object' then p_consent -> 'match' else '{}'::jsonb end;
  for c in select i.provider from public.tenant_integrations i join public.tenants t on t.id = i.tenant_id and t.is_active
    where i.tenant_id = p_tenant_id and i.provider in ('meta', 'tiktok') and i.status = 'connected'
      and coalesce((i.configuration ->> 'server_events')::boolean, true) and nullif(i.configuration ->> 'pixel_id', '') is not null
      and v_last.marketing -> i.provider = 'true'::jsonb loop
    v_match := jsonb_strip_nulls(jsonb_build_object('ip', v_ip, 'userAgent', v_ua) || case c.provider
      when 'meta' then jsonb_build_object(
        'fbp', public.order_ad_match_value(v_in ->> 'fbp', '^fb\.[0-9]+\.[0-9]+\.[0-9]+$'),
        'fbc', public.order_ad_match_value(v_in ->> 'fbc', '^fb\.[0-9]+\.[0-9]+\.[A-Za-z0-9_-]+$'))
      else jsonb_build_object(
        'ttp', public.order_ad_match_value(v_in ->> 'ttp', '^[A-Za-z0-9_.-]+$'),
        'ttclid', public.order_ad_match_value(v_in ->> 'ttclid', '^[A-Za-z0-9_.-]+$')) end);
    insert into public.order_ad_events(tenant_id, order_id, provider, event_id, consent_id, consent_snapshot, match)
    values (p_tenant_id, p_order_id, c.provider, p_order_id, v_consent,
      jsonb_build_object('textVersion', v_last.text_version, 'action', v_last.action, 'decidedAt', v_last.created_at, 'marketing', v_last.marketing),
      nullif(v_match, '{}'::jsonb))
    on conflict (order_id, provider) do nothing;
    if found then v_count := v_count + 1; end if;
  end loop;
  -- An order that is due the moment it exists (already accepted or paid) is queued right away.
  if v_count > 0 then
    select * into v_order from public.orders where id = p_order_id and tenant_id = p_tenant_id;
    if v_order.id is not null then perform public.queue_order_ad_purchase(v_order); end if;
  end if;
  return v_count;
end $$;
revoke all on function public.record_order_ad_consent(uuid, uuid, jsonb) from public, anon, authenticated, service_role;

-- The purchase moment of an order with waiting events (trigger on orders). The order update never fails because of
-- this: an error is written to the sync history.
create function public.queue_order_ad_events() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'UPDATE' and new.status is not distinct from old.status and new.payment_status is not distinct from old.payment_status then
    return null;
  end if;
  if not exists (select 1 from public.order_ad_events where order_id = new.id and status = 'pending') then return null; end if;
  begin
    perform public.queue_order_ad_purchase(new);
  exception when others then
    perform public.log_integration_event(new.tenant_id, 'meta', 'ads.queue', 'failed', 'order', new.id, 'queue_failed',
      'Das Kauf-Ereignis dieser Bestellung konnte nicht vorgemerkt werden.', jsonb_build_object('sqlstate', sqlstate));
  end;
  return null;
end $$;
revoke all on function public.queue_order_ad_events() from public, anon, authenticated, service_role;
create trigger orders_queue_ad_events after insert or update of status, payment_status on public.orders
  for each row execute function public.queue_order_ad_events();

-- ---------------------------------------------------------------------------------------------
-- Public order RPC (202610231501) with the consent snapshot: p_context.consent is taken out before the cart context
-- is checked (cart_context knows no such key) and recorded after the order exists. A broken snapshot never fails the
-- order. Otherwise unchanged.
-- ---------------------------------------------------------------------------------------------
create or replace function public.create_public_order_secure_v2(
  p_tenant_id uuid, p_customer jsonb, p_order_type text,
  p_payment_method public.payment_method, p_notes text,
  p_delivery_address jsonb, p_items jsonb, p_context jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_token text; v_missing text; v_number text; v_total integer; v_fee integer; v_discount integer; v_wait integer; v_code text;
  v_consent jsonb; v_context jsonb; begin
  v_consent := case when jsonb_typeof(p_context) = 'object' then p_context -> 'consent' end;
  v_context := case when jsonb_typeof(p_context) = 'object' then p_context - 'consent' else p_context end;
  if public.rate_limit_request_headers() is not null then
    v_wait := public.rate_limit_hit(p_tenant_id, 'order_create', 'ip', public.rate_limit_client_ip());
    if v_wait > 0 then
      perform set_config('response.status', '429', true);
      perform set_config('response.headers', jsonb_build_array(jsonb_build_object('Retry-After', v_wait::text))::text, true);
      return jsonb_build_object('code', 'rate_limited', 'message', 'too many orders', 'hint', 'rate_limited',
        'details', null, 'retryAfterSeconds', v_wait);
    end if;
    v_code := public.normalize_coupon_code(public.cart_context(v_context) ->> 'couponCode');
    if v_code is not null then
      v_wait := public.rate_limit_wait(p_tenant_id, 'coupon_attempt', 'ip', public.rate_limit_client_ip());
      if v_wait > 0 then
        perform set_config('response.status', '429', true);
        perform set_config('response.headers', jsonb_build_array(jsonb_build_object('Retry-After', v_wait::text))::text, true);
        return jsonb_build_object('code', 'rate_limited', 'message', 'too many coupon codes', 'hint', 'rate_limited',
          'details', null, 'retryAfterSeconds', v_wait);
      end if;
      if not public.coupon_code_exists(p_tenant_id, v_code) then
        perform public.rate_limit_hit(p_tenant_id, 'coupon_attempt', 'ip', public.rate_limit_client_ip());
        perform set_config('response.status', '400', true);
        return jsonb_build_object('code', '22023', 'message', 'Coupon code does not apply', 'hint', 'coupon_unknown', 'details', null);
      end if;
    end if;
  end if;
  if p_payment_method in ('stripe','paypal') and not public.tenant_accepts_payment_method(p_tenant_id, p_payment_method) then
    raise exception 'payment method not available: %', p_payment_method using errcode = '22023';
  end if;
  v_id := public.create_public_order_v2(p_tenant_id,p_customer,p_order_type,p_payment_method,p_notes,p_delivery_address,p_items,v_context);
  select string_agg(distinct m.name, ', ' order by m.name) into v_missing from (
    select oi.product_name as name from public.order_items oi
      where oi.order_id = v_id
        and not exists (select 1 from public.food_declarations d where d.tenant_id = p_tenant_id and d.product_id = oi.product_id)
        and not exists (select 1 from public.product_bundles b where b.tenant_id = p_tenant_id and b.product_id = oi.product_id)
    union all
    select o ->> 'name' from public.order_items oi cross join lateral jsonb_array_elements(oi.options) o
      where oi.order_id = v_id and public.food_option_item_declaration_id((o ->> 'id')::uuid) is null) m;
  if v_missing is not null then
    raise exception 'allergen information missing: %', v_missing using errcode = '22023';
  end if;
  if p_payment_method in ('stripe','paypal') then
    v_token := encode(extensions.gen_random_bytes(32),'hex');
    insert into public.checkout_capabilities(order_id,tenant_id,token_hash,expires_at)
    values(v_id,p_tenant_id,extensions.digest(v_token,'sha256'),now()+interval '15 minutes');
  end if;
  if v_consent is not null then
    begin
      perform public.record_order_ad_consent(p_tenant_id, v_id, v_consent);
    exception when others then
      perform public.log_integration_event(p_tenant_id, 'meta', 'ads.consent', 'failed', 'order', v_id, 'consent_failed',
        'Die Einwilligung dieser Bestellung konnte nicht übernommen werden; es wird kein Kauf-Ereignis gesendet.', jsonb_build_object('sqlstate', sqlstate));
    end;
  end if;
  select public.customer_order_number(o), o.total_cents, o.delivery_fee_cents, o.discount_cents into v_number, v_total, v_fee, v_discount
  from public.orders o where o.id = v_id and o.tenant_id = p_tenant_id;
  return jsonb_build_object('orderId',v_id,'orderNumber',v_number,'checkoutToken',v_token,
    'totalCents',v_total,'deliveryFeeCents',v_fee,'discountCents',v_discount,'vatBreakdown',public.order_vat_breakdown(v_id));
end $$;

-- ---------------------------------------------------------------------------------------------
-- Admin Worker (service role): context and result of one ads.purchase job
-- ---------------------------------------------------------------------------------------------
-- order_ad_event_context_v1(tenant, provider, order): {"event": null} without an event, otherwise
-- {"event": {"status", "eventId", "queuedAt", "match", "consentGranted"}, "order": {"id", "status", "paymentStatus",
-- "totalCents", "currency", "contents": [{"id", "quantity", "priceCents"}]}, "user": {...}, "channel": {"enabled",
-- "serverEvents", "advancedMatching"}, "shopUrl"}. consentGranted: the latest decision of the consent ID still allows
-- the vendor (a withdrawal before sending stops the event). user only with advanced matching: SHA-256 hex of the
-- normalized e-mail address (emailHash), of the phone number as digits with country code (phoneHash, Meta) and with a
-- leading + (phoneE164Hash, TikTok), and of tenant and customer ID (externalIdHash); never the values. Product IDs and
-- quantities only, no names. The token comes separately from ad_channel_token_v1.
create function public.order_ad_event_context_v1(p_tenant_id uuid, p_provider text, p_order_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((
    select jsonb_build_object(
      'event', jsonb_build_object('status', e.status, 'eventId', e.event_id, 'queuedAt', e.queued_at, 'match', coalesce(e.match, '{}'::jsonb),
        'consentGranted', coalesce((select l.marketing -> e.provider = 'true'::jsonb from public.tracking_consent_events l
          where l.tenant_id = e.tenant_id and l.consent_id = e.consent_id order by l.created_at desc, l.id desc limit 1), false)),
      'order', jsonb_build_object('id', o.id, 'status', o.status, 'paymentStatus', o.payment_status, 'totalCents', o.total_cents,
        'currency', t.currency,
        'contents', coalesce((select jsonb_agg(jsonb_build_object('id', x.product_id, 'quantity', x.quantity, 'priceCents', x.price_cents) order by x.product_id)
          from (select oi.product_id, sum(oi.quantity)::integer quantity, round(sum(oi.line_total_cents)::numeric / nullif(sum(oi.quantity), 0))::integer price_cents
            from public.order_items oi where oi.order_id = o.id and oi.tenant_id = o.tenant_id and oi.product_id is not null
            group by oi.product_id) x), '[]'::jsonb)),
      'user', case when coalesce((i.configuration ->> 'advanced_matching')::boolean, true) then jsonb_strip_nulls(jsonb_build_object(
        'emailHash', encode(extensions.digest(o.contact_email_key, 'sha256'), 'hex'),
        'phoneHash', encode(extensions.digest(o.contact_phone_key, 'sha256'), 'hex'),
        'phoneE164Hash', encode(extensions.digest('+' || o.contact_phone_key, 'sha256'), 'hex'),
        'externalIdHash', encode(extensions.digest(o.tenant_id::text || ':' || o.customer_id::text, 'sha256'), 'hex')))
        else '{}'::jsonb end,
      'channel', jsonb_build_object('enabled', coalesce(i.status = 'connected', false),
        'serverEvents', coalesce((i.configuration ->> 'server_events')::boolean, true),
        'advancedMatching', coalesce((i.configuration ->> 'advanced_matching')::boolean, true)),
      'shopUrl', case when t.domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' then 'https://' || t.domain || '/' end)
    from public.order_ad_events e
    join public.orders o on o.id = e.order_id and o.tenant_id = e.tenant_id
    join public.tenants t on t.id = e.tenant_id
    left join public.tenant_integrations i on i.tenant_id = e.tenant_id and i.provider = e.provider
    where e.tenant_id = p_tenant_id and e.provider = p_provider and e.order_id = p_order_id), jsonb_build_object('event', null))
$$;
revoke all on function public.order_ad_event_context_v1(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.order_ad_event_context_v1(uuid, text, uuid) to service_role;

-- finish_order_ad_event_v1(tenant, provider, order, status sent|skipped|failed, error code, test): the result of a
-- queued event; clears its match data. A rejected token or an unknown pixel shows on the channel card (last_error, as
-- after a failed test event; token_invalid also drops the token verification); a sent event clears such an error.
-- Returns whether a queued event was finished.
create function public.finish_order_ad_event_v1(p_tenant_id uuid, p_provider text, p_order_id uuid, p_status text,
  p_error_code text default null, p_test boolean default false) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_status is null or p_status not in ('sent', 'skipped', 'failed') then raise exception 'Invalid status' using errcode = '22023'; end if;
  update public.order_ad_events set status = p_status, error_code = case when p_status <> 'sent' then public.integration_code(p_error_code) end,
    test_event = p_status = 'sent' and coalesce(p_test, false), sent_at = case when p_status = 'sent' then now() end, match = null, updated_at = now()
  where tenant_id = p_tenant_id and provider = p_provider and order_id = p_order_id and status = 'queued';
  if not found then return false; end if;
  if p_error_code in ('token_invalid', 'pixel_unknown') then
    update public.tenant_integrations set last_error = p_error_code, updated_at = now(),
      configuration = case when p_error_code = 'token_invalid' then configuration - 'token_verified_at' else configuration end
    where tenant_id = p_tenant_id and provider = p_provider;
  elsif p_status = 'sent' then
    update public.tenant_integrations set last_error = null, updated_at = now()
    where tenant_id = p_tenant_id and provider = p_provider and last_error in ('token_invalid', 'pixel_unknown');
  end if;
  return true;
end $$;
revoke all on function public.finish_order_ad_event_v1(uuid, text, uuid, text, text, boolean) from public, anon, authenticated;
grant execute on function public.finish_order_ad_event_v1(uuid, text, uuid, text, text, boolean) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Retention (ordering Worker cron, every 5 minutes): the consent log 3 years after the last decision of a consent ID
-- (202610281601), and now also the match data of purchase events after 7 days; an event that did not become due or
-- was not sent within 7 days is skipped as expired (the providers take no older events). Answer {"events", "matches"}.
-- ---------------------------------------------------------------------------------------------
create or replace function public.purge_tracking_consent_v1() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_events integer; v_matches integer; begin
  delete from public.tracking_consent_events e using (
    select o.tenant_id, o.consent_id from (select distinct tenant_id, consent_id from public.tracking_consent_events
      where created_at < now() - interval '3 years') o
    where not exists (select 1 from public.tracking_consent_events n where n.tenant_id = o.tenant_id and n.consent_id = o.consent_id
      and n.created_at >= now() - interval '3 years')
    limit 1000) old
  where e.tenant_id = old.tenant_id and e.consent_id = old.consent_id;
  get diagnostics v_events = row_count;
  update public.order_ad_events set match = null,
    status = case when status in ('pending', 'queued') then 'skipped' else status end,
    error_code = case when status in ('pending', 'queued') then 'expired' else error_code end, updated_at = now()
  where id in (select id from public.order_ad_events where created_at < now() - interval '7 days'
    and (match is not null or status in ('pending', 'queued')) limit 1000);
  get diagnostics v_matches = row_count;
  return jsonb_build_object('events', v_events, 'matches', v_matches);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Marketing -> Statistiken: consent and purchase events in a date range (owners and admins, aggregates only)
-- ---------------------------------------------------------------------------------------------
-- get_tracking_consent_stats_v1(tenant, from, to, source): whole days in the restaurant's time zone, like
-- get_marketing_stats_v1. {"active": a channel is on, "decisions": {"grant", "deny", "change", "withdraw"},
-- "visitors": consent IDs that decided in the range, "allowed": {"any", "meta", "tiktok"} of them by their latest
-- decision in the range, "purchases": [{"provider", "sent", "test", "waiting", "skipped", "failed"}]} (events by their
-- purchase moment, waiting ones by their order). Readable while the restaurant is suspended.
create function public.get_tracking_consent_stats_v1(p_tenant_id uuid, p_from date, p_to date, p_source text default 'api')
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tz text; v_start timestamptz; v_end timestamptz; v_result jsonb; begin
  if p_source is null or p_source not in ('admin_ui','api','ai') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'Only owners and admins may view the tracking statistics' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_from > p_to or p_to - p_from > 365 then
    raise exception 'invalid range' using errcode = '22023';
  end if;
  select coalesce(nullif(t.timezone, ''), 'Europe/Berlin') into v_tz from public.tenants t where t.id = p_tenant_id;
  v_start := p_from::timestamp at time zone v_tz;
  v_end := (p_to + 1)::timestamp at time zone v_tz;
  with ev as (
    select * from public.tracking_consent_events where tenant_id = p_tenant_id and created_at >= v_start and created_at < v_end
  ), latest as (
    select distinct on (consent_id) consent_id, marketing from ev order by consent_id, created_at desc, id desc
  ), purchases as (
    select a.provider, count(*) filter (where a.status = 'sent' and not a.test_event) sent, count(*) filter (where a.status = 'sent' and a.test_event) test,
      count(*) filter (where a.status in ('pending', 'queued')) waiting, count(*) filter (where a.status = 'skipped') skipped,
      count(*) filter (where a.status = 'failed') failed
    from public.order_ad_events a
    where a.tenant_id = p_tenant_id and coalesce(a.queued_at, a.created_at) >= v_start and coalesce(a.queued_at, a.created_at) < v_end
    group by a.provider
  )
  select jsonb_build_object(
    'active', exists (select 1 from public.tenant_integrations i where i.tenant_id = p_tenant_id and i.provider in ('meta', 'tiktok', 'google_ads') and i.status = 'connected'),
    'decisions', (select jsonb_build_object('grant', count(*) filter (where action = 'grant'), 'deny', count(*) filter (where action = 'deny'),
      'change', count(*) filter (where action = 'change'), 'withdraw', count(*) filter (where action = 'withdraw')) from ev),
    'visitors', (select count(*) from latest),
    'allowed', (select jsonb_build_object(
      'any', count(*) filter (where exists (select 1 from jsonb_each(l.marketing) m where m.value = 'true'::jsonb)),
      'meta', count(*) filter (where l.marketing -> 'meta' = 'true'::jsonb), 'tiktok', count(*) filter (where l.marketing -> 'tiktok' = 'true'::jsonb)) from latest l),
    'purchases', coalesce((select jsonb_agg(jsonb_build_object('provider', p.provider, 'sent', p.sent, 'test', p.test, 'waiting', p.waiting,
      'skipped', p.skipped, 'failed', p.failed) order by case p.provider when 'meta' then 1 else 2 end) from purchases p), '[]'::jsonb))
  into v_result;
  return v_result;
end $$;
revoke all on function public.get_tracking_consent_stats_v1(uuid, date, date, text) from public, anon;
grant execute on function public.get_tracking_consent_stats_v1(uuid, date, date, text) to authenticated;
