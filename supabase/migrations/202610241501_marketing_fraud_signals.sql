-- Fraud signals and reward eligibility (plan E1, decision F3, docs/BETRUGSSIGNALE.md): one person should get a
-- new-customer benefit or a referral reward once, not again with a second e-mail address.
-- * marketing_fraud_signals: per registration, order, payment and referral claim an HMAC of the connection (IPv4
--   address or IPv6 /64, as the rate limits count it), the normalised e-mail (lower case, "+tag" removed, Gmail dots
--   removed), the normalised phone number, the normalised delivery address and the payment fingerprint (Stripe card
--   fingerprint, PayPal payer). The key is generated here and never leaves the database; the tenant id is part of
--   every HMAC, so signals of two restaurants never match. Nothing in clear text is stored.
-- * Retention (F3): 90 days, kept beyond account deletion. Fixed, like the connection window (7 days) and the
--   registration cluster (3 in 24 hours); owners and admins can only switch the connection check off
--   (marketing_fraud_settings, audited RPC below), against shared-WLAN and CGNAT false alarms.
-- * reward_eligibility_v1(tenant, customer, context): eligible, held (manual approval) or ineligible. The price run
--   (cart_promotions) asks it for promotions for new customers; the referral rewards (C1) call it too.
-- * marketing_fraud_reviews: the admin's Prüfliste (Marketing -> Prüfliste). An account that matches another identity
--   on registration, whose quote is held, or orders while a new-customer promotion runs without being eligible, waits
--   there for "Freigeben" or "Sperren". A decision is audited and governs the account's eligibility from then on; orders
--   placed while the entry was open (held_order_ids) do not count as earlier orders while the review is open or approved
--   (not when rejected).
-- * Hooks: customers (registration = first customer row of a shop account), orders (every order), payments
--   (record_payment_fingerprint_v1 from the ordering Worker), referral claims (record_marketing_fraud_signal from C1).
--   A failing hook never blocks a registration, an order or a payment.

-- ---------------------------------------------------------------------------------------------
-- Key, settings, disposable domains
-- ---------------------------------------------------------------------------------------------
-- The HMAC key. Generated here and never returned by any function: whoever knew it could test whether an e-mail
-- address, phone number or address appears in the signals.
create table public.marketing_fraud_secret (
  id boolean primary key default true check (id),
  hmac_key bytea not null
);
alter table public.marketing_fraud_secret enable row level security;
revoke all on table public.marketing_fraud_secret from public, anon, authenticated, service_role;
insert into public.marketing_fraud_secret(hmac_key) values (extensions.gen_random_bytes(32));

-- A tenant without a row checks the connection.
create table public.marketing_fraud_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  connection_check boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
alter table public.marketing_fraud_settings enable row level security;
revoke all on table public.marketing_fraud_settings from public, anon, authenticated;
grant select, insert, update, delete on table public.marketing_fraud_settings to service_role;
comment on table public.marketing_fraud_settings is
  'Fraud signal settings per tenant: whether a shared connection holds a reward. No row: it does.';

-- Throwaway mail services: an address there never earns a reward. Platform data, maintained by the operator (SQL); a
-- domain also covers its subdomains.
create table public.disposable_email_domains (
  domain text primary key check (domain = lower(domain) and domain ~ '^[a-z0-9.-]+\.[a-z]{2,}$')
);
alter table public.disposable_email_domains enable row level security;
revoke all on table public.disposable_email_domains from public, anon, authenticated;
grant select, insert, update, delete on table public.disposable_email_domains to service_role;
insert into public.disposable_email_domains(domain) values
  ('10minutemail.com'),('10minutemail.de'),('20minutemail.com'),('33mail.com'),('anonbox.net'),('byom.de'),('discard.email'),
  ('dispostable.com'),('einrot.com'),('emailondeck.com'),('fakeinbox.com'),('getairmail.com'),('getnada.com'),('guerrillamail.biz'),
  ('guerrillamail.com'),('guerrillamail.de'),('guerrillamail.info'),('guerrillamail.net'),('guerrillamail.org'),('guerrillamailblock.com'),
  ('harakirimail.com'),('incognitomail.org'),('jetable.org'),('mail-temp.com'),('mailcatch.com'),('maildrop.cc'),('mailinator.com'),
  ('mailinator.net'),('mailnesia.com'),('mailnull.com'),('mailtemp.info'),('mintemail.com'),('mohmal.com'),('muellmail.com'),('mvrht.net'),
  ('my10minutemail.com'),('mytemp.email'),('mytrashmail.com'),('nada.email'),('nospam.ze.tc'),('sharklasers.com'),('spam4.me'),
  ('spambog.com'),('spambog.de'),('spamgourmet.com'),('spoofmail.de'),('temp-mail.io'),('temp-mail.org'),('tempail.com'),('tempinbox.com'),
  ('tempmail.com'),('tempmail.de'),('tempmail.net'),('tempmailo.com'),('tempr.email'),('throwawaymail.com'),('trash-mail.com'),
  ('trashmail.com'),('trashmail.de'),('trashmail.net'),('trashmail.ws'),('wegwerfadresse.de'),('wegwerfemail.de'),('wegwerfmail.de'),
  ('wegwerfmail.net'),('wegwerfmail.org'),('yopmail.com'),('yopmail.fr'),('yopmail.net'),('zehnminutenmail.de');

-- ---------------------------------------------------------------------------------------------
-- Signals and reviews
-- ---------------------------------------------------------------------------------------------
create table public.marketing_fraud_signals (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  kind text not null check (kind in ('registration', 'order', 'payment', 'referral_claim')),
  customer_id uuid,
  order_id uuid,
  -- What the signal belongs to besides account and order, e.g. the referral of a referral claim.
  reference_id uuid,
  connection_hash bytea,
  email_hash bytea,
  phone_hash bytea,
  address_hash bytea,
  payment_hash bytea,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  -- Set when the account was deleted; the signal stays until expires_at (F3).
  account_deleted_at timestamptz,
  check (num_nonnulls(connection_hash, email_hash, phone_hash, address_hash, payment_hash) > 0),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete set null (customer_id),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id) on delete cascade
);
create index marketing_fraud_signals_email_idx on public.marketing_fraud_signals(tenant_id, email_hash) where email_hash is not null;
create index marketing_fraud_signals_phone_idx on public.marketing_fraud_signals(tenant_id, phone_hash) where phone_hash is not null;
create index marketing_fraud_signals_address_idx on public.marketing_fraud_signals(tenant_id, address_hash) where address_hash is not null;
create index marketing_fraud_signals_payment_idx on public.marketing_fraud_signals(tenant_id, payment_hash) where payment_hash is not null;
create index marketing_fraud_signals_connection_idx on public.marketing_fraud_signals(tenant_id, connection_hash, created_at) where connection_hash is not null;
create index marketing_fraud_signals_customer_idx on public.marketing_fraud_signals(tenant_id, customer_id) where customer_id is not null;
create index marketing_fraud_signals_order_idx on public.marketing_fraud_signals(tenant_id, order_id) where order_id is not null;
create index marketing_fraud_signals_expires_idx on public.marketing_fraud_signals(expires_at);
alter table public.marketing_fraud_signals enable row level security;
revoke all on table public.marketing_fraud_signals from public, anon, authenticated;
grant select, insert, update, delete on table public.marketing_fraud_signals to service_role;
comment on table public.marketing_fraud_signals is
  'HMACs of connection, normalised e-mail, phone, delivery address and payment fingerprint per registration, order, payment and referral claim. Never clear text; removed at expires_at.';

create table public.marketing_fraud_reviews (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  customer_id uuid,
  order_id uuid,
  -- registration_cluster: several accounts from one connection in a short time; account_match: a new account matches
  -- another identity; order_match: an account ordered while a new-customer promotion runs and is not eligible;
  -- payment_match: the payment of an order with a new-customer discount matches another identity; referral_match: a
  -- referral claim (C1) that is not eligible; reward_hold: the shop's quote held a new-customer promotion.
  reason text not null check (reason in ('registration_cluster', 'account_match', 'order_match', 'payment_match', 'referral_match', 'reward_hold')),
  -- reward_eligibility_v1 reasons at the time, e.g. {phone_match,connection_match}.
  signals text[] not null default '{}',
  -- registration_cluster: {"registrations": n, "windowHours": h}.
  details jsonb not null default '{}'::jsonb,
  status text not null default 'open' check (status in ('open', 'approved', 'rejected')),
  -- The account's orders placed while the entry was open (marketing_fraud_on_order): they went without the
  -- new-customer benefit and do not count as earlier orders while status is open or approved (cart_promotions;
  -- rejected: they do count).
  held_order_ids uuid[] not null default '{}',
  note text check (length(note) <= 500),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references auth.users(id) on delete set null,
  account_deleted_at timestamptz,
  -- Null while a decided review belongs to an existing account (the decision lasts as long as the account).
  expires_at timestamptz,
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete set null (customer_id),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id) on delete set null (order_id)
);
create unique index marketing_fraud_reviews_open_customer_idx on public.marketing_fraud_reviews(tenant_id, customer_id)
  where status = 'open' and customer_id is not null;
create index marketing_fraud_reviews_tenant_idx on public.marketing_fraud_reviews(tenant_id, status, created_at desc);
create index marketing_fraud_reviews_customer_idx on public.marketing_fraud_reviews(tenant_id, customer_id) where customer_id is not null;
create index marketing_fraud_reviews_expires_idx on public.marketing_fraud_reviews(expires_at) where expires_at is not null;
alter table public.marketing_fraud_reviews enable row level security;
revoke all on table public.marketing_fraud_reviews from public, anon, authenticated;
grant select, insert, update, delete on table public.marketing_fraud_reviews to service_role;
comment on table public.marketing_fraud_reviews is
  'Prüfliste: accounts held for a manual decision. open or approved: held_order_ids are no earlier orders; rejected: they count, account never eligible. Written by the hooks, the quote and decide_marketing_fraud_review_v1.';

-- ---------------------------------------------------------------------------------------------
-- Normalising and hashing
-- ---------------------------------------------------------------------------------------------
-- One mailbox, one key: lower case, "+tag" removed, and for Gmail the dots removed and googlemail.com as gmail.com.
create function public.fraud_email_key(p_email text) returns text
language plpgsql immutable set search_path = public, pg_temp as $$
declare v text := lower(btrim(coalesce(p_email, ''))); v_local text; v_domain text; begin
  if v !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then return null; end if;
  v_local := split_part(split_part(v, '@', 1), '+', 1);
  v_domain := split_part(v, '@', 2);
  if v_domain in ('gmail.com', 'googlemail.com') then
    v_local := replace(v_local, '.', ''); v_domain := 'gmail.com';
  end if;
  return case when v_local <> '' then v_local || '@' || v_domain end;
end $$;
revoke all on function public.fraud_email_key(text) from public, anon, authenticated;

-- "Hauptstraße 5, 10115" and "hauptstr. 5, 10115" are one address: postal code and street line, lower case,
-- umlauts and ß spelled out, "strasse" as "str", only letters and digits. The second line (floor, c/o) is left out.
create function public.fraud_address_key(p_address jsonb) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when street <> '' and postal <> '' then postal || ':' || street end
  from (select regexp_replace(regexp_replace(replace(replace(replace(replace(lower(coalesce(p_address ->> 'address_line1', '')),
      'ä', 'ae'), 'ö', 'oe'), 'ü', 'ue'), 'ß', 'ss'), 'strasse', 'str', 'g'), '[^a-z0-9]', '', 'g') street,
    regexp_replace(coalesce(p_address ->> 'postal_code', ''), '\D', '', 'g') postal
    where jsonb_typeof(p_address) = 'object') x
$$;
revoke all on function public.fraud_address_key(jsonb) from public, anon, authenticated;

-- Whether the domain of an e-mail address (or a parent domain) is a throwaway mail service.
create function public.is_disposable_email(p_email text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.disposable_email_domains d, lateral (select lower(split_part(btrim(coalesce(p_email, '')), '@', 2)) domain) e
    where e.domain <> '' and (e.domain = d.domain or e.domain like '%.' || d.domain))
$$;
revoke all on function public.is_disposable_email(text) from public, anon, authenticated;

create function public.marketing_fraud_hash(p_tenant_id uuid, p_field text, p_value text) returns bytea
language sql stable security definer set search_path = public, pg_temp as $$
  select case when nullif(p_value, '') is not null then extensions.hmac(convert_to(concat_ws('|', 'v1', p_tenant_id::text, p_field, p_value), 'UTF8'),
    (select hmac_key from public.marketing_fraud_secret), 'sha256') end
$$;
revoke all on function public.marketing_fraud_hash(uuid, text, text) from public, anon, authenticated;

-- The browser's connection for a request from the shop. A Worker's request (service role) carries the Worker's own
-- address, which would put every payment into one cluster, so it has none. The role comes from the JWT claims
-- PostgREST sets (request.jwt.claims, older versions request.jwt.claim.role).
create function public.marketing_fraud_client_connection() returns text
language plpgsql stable set search_path = public, pg_temp as $$
declare v_role text; begin
  begin
    v_role := coalesce(nullif(current_setting('request.jwt.claim.role', true), ''),
      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role');
  exception when others then v_role := null;
  end;
  return case when v_role is distinct from 'service_role' then public.rate_limit_client_ip() end;
end $$;
revoke all on function public.marketing_fraud_client_connection() from public, anon, authenticated;

-- Phone verification hook (kp-sms-verify, one verified mobile number = one account): true or false once a tenant
-- requires a verified number for rewards, null while nothing is required. reward_eligibility_v1 refuses false as
-- phone_unverified. The verification work replaces this function.
create function public.reward_phone_verified(p_tenant_id uuid, p_customer_id uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select null::boolean
$$;
revoke all on function public.reward_phone_verified(uuid, uuid) from public, anon, authenticated;

-- Removes expired signals and reviews, a bounded batch at a time. Called now and then by the hooks; the reads ignore
-- expired rows anyway.
create function public.purge_marketing_fraud_v1() returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_signals integer; v_reviews integer; begin
  delete from public.marketing_fraud_signals s using (select id from public.marketing_fraud_signals where expires_at <= now() limit 1000) old
  where s.id = old.id;
  get diagnostics v_signals = row_count;
  delete from public.marketing_fraud_reviews r using (select id from public.marketing_fraud_reviews where expires_at <= now() limit 1000) old
  where r.id = old.id;
  get diagnostics v_reviews = row_count;
  return v_signals + v_reviews;
end $$;
revoke all on function public.purge_marketing_fraud_v1() from public, anon, authenticated;
grant execute on function public.purge_marketing_fraud_v1() to service_role;

-- Stores one signal (only HMACs) and returns its id, or null when there is nothing to store. Values in clear text;
-- e-mail, phone and address are normalised here, p_connection is the network (rate_limit_network), p_payment
-- '<provider>:<fingerprint>'. For referral claims (C1): kind 'referral_claim', the referral as p_reference_id.
create function public.record_marketing_fraud_signal(p_tenant_id uuid, p_kind text, p_customer_id uuid default null,
  p_order_id uuid default null, p_reference_id uuid default null, p_email text default null, p_phone text default null,
  p_address jsonb default null, p_connection text default null, p_payment text default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; begin
  insert into public.marketing_fraud_signals(tenant_id, kind, customer_id, order_id, reference_id, connection_hash, email_hash, phone_hash,
    address_hash, payment_hash, expires_at)
  select p_tenant_id, p_kind, p_customer_id, p_order_id, p_reference_id, c, e, ph, a, pay, now() + interval '90 days'
  from (select public.marketing_fraud_hash(p_tenant_id, 'connection', public.rate_limit_network(p_connection)) c,
      public.marketing_fraud_hash(p_tenant_id, 'email', public.fraud_email_key(p_email)) e,
      public.marketing_fraud_hash(p_tenant_id, 'phone', public.normalize_contact_phone(p_phone)) ph,
      public.marketing_fraud_hash(p_tenant_id, 'address', public.fraud_address_key(p_address)) a,
      public.marketing_fraud_hash(p_tenant_id, 'payment', nullif(btrim(coalesce(p_payment, '')), '')) pay) h
  where num_nonnulls(c, e, ph, a, pay) > 0
  returning id into v_id;
  if random() < 0.02 then perform public.purge_marketing_fraud_v1(); end if;
  return v_id;
end $$;
revoke all on function public.record_marketing_fraud_signal(uuid, text, uuid, uuid, uuid, text, text, jsonb, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Eligibility
-- ---------------------------------------------------------------------------------------------
-- reward_eligibility_v1(tenant, customer, context): may this account (or guest, customer null) get a reward meant for
-- one person once? p_context: {"email", "phone", "address" (delivery address object), "orderId", "connection",
-- "useRequestConnection" (default true; false when the request is not the customer's, e.g. staff completing an order),
-- "relatedCustomerId" (C1: the referrer), "purpose"}; missing values come from the order (orderId: its e-mail, phone,
-- address and the connection it was placed from), the account's login e-mail and the current request. Answer {"status": "eligible" | "held" | "ineligible", "reasons": [...]}:
-- * approved / rejected: the latest decision in the Prüfliste wins over everything else.
-- * ineligible: phone_unverified (reward_phone_verified false), disposable_email, email_match, phone_match,
--   address_match, payment_match (a live signal of another identity: another or a deleted account, or another order
--   that is neither cancelled nor refunded and whose payment has not failed), referrer_match (any signal of the
--   related customer, the connection included).
-- * held: connection_match (another identity used the same connection within 7 days, unless the tenant switched the
--   connection check off),
--   review_open (the account waits in the Prüfliste).
-- The order itself (orderId), the account's own signals and orders with exactly the same e-mail address (the person's
-- own guest orders; the price run counts those as earlier orders anyway) never count. Internal: it reveals matches, so only the
-- price run, the hooks and other database functions call it.
create function public.reward_eligibility_v1(p_tenant_id uuid, p_customer_id uuid, p_context jsonb default '{}'::jsonb) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  j jsonb := coalesce(p_context, '{}'::jsonb);
  v_decision text; v_order public.orders; v_order_id uuid; v_related uuid; v_email text; v_phone text; v_address jsonb; v_connection text;
  v_email_key text; h_email bytea; h_phone bytea; h_address bytea; h_connection bytea; h_payments bytea[]; v_out text[] := '{}'; v_hold text[] := '{}';
begin
  begin
    v_order_id := nullif(j ->> 'orderId', '')::uuid;
    v_related := nullif(j ->> 'relatedCustomerId', '')::uuid;
  exception when invalid_text_representation then
    raise exception 'invalid eligibility context' using errcode = '22023';
  end;
  if p_customer_id is not null then
    select r.status into v_decision from public.marketing_fraud_reviews r
    where r.tenant_id = p_tenant_id and r.customer_id = p_customer_id and r.status <> 'open' and (r.expires_at is null or r.expires_at > now())
    order by r.decided_at desc nulls last, r.created_at desc limit 1;
    if v_decision = 'approved' then return jsonb_build_object('status', 'eligible', 'reasons', jsonb_build_array('approved')); end if;
    if v_decision = 'rejected' then return jsonb_build_object('status', 'ineligible', 'reasons', jsonb_build_array('rejected')); end if;
  end if;
  if v_order_id is not null then
    select * into v_order from public.orders where id = v_order_id and tenant_id = p_tenant_id;
  end if;
  v_email := coalesce(nullif(j ->> 'email', ''), v_order.customer_email,
    (select u.email from public.customers c join auth.users u on u.id = c.auth_user_id where c.id = p_customer_id and c.tenant_id = p_tenant_id));
  v_phone := coalesce(nullif(j ->> 'phone', ''), v_order.customer_phone);
  v_address := coalesce(case when jsonb_typeof(j -> 'address') = 'object' then j -> 'address' end, v_order.delivery_address);
  v_connection := coalesce(nullif(j ->> 'connection', ''),
    case when coalesce(j ->> 'useRequestConnection', 'true') <> 'false' then public.marketing_fraud_client_connection() end);

  v_email_key := public.normalize_contact_email(v_email);
  if public.reward_phone_verified(p_tenant_id, p_customer_id) is false then v_out := v_out || 'phone_unverified'::text; end if;
  if public.is_disposable_email(v_email) then v_out := v_out || 'disposable_email'::text; end if;
  h_email := public.marketing_fraud_hash(p_tenant_id, 'email', public.fraud_email_key(v_email));
  h_phone := public.marketing_fraud_hash(p_tenant_id, 'phone', public.normalize_contact_phone(v_phone));
  h_address := public.marketing_fraud_hash(p_tenant_id, 'address', public.fraud_address_key(v_address));
  h_connection := public.marketing_fraud_hash(p_tenant_id, 'connection', public.rate_limit_network(v_connection));
  if h_connection is null and v_order_id is not null then
    select g.connection_hash into h_connection from public.marketing_fraud_signals g
    where g.tenant_id = p_tenant_id and g.order_id = v_order_id and g.kind = 'order' and g.connection_hash is not null and g.expires_at > now() limit 1;
  end if;
  select coalesce(array_agg(payment_hash), '{}') into h_payments from public.marketing_fraud_signals
  where tenant_id = p_tenant_id and v_order_id is not null and order_id = v_order_id and payment_hash is not null and expires_at > now();

  -- Live signals of other identities: not this account, not this order, and an order signal only while its order
  -- counts (as the promotion limits count it).
  if exists (select 1 from public.marketing_fraud_signals g left join public.orders o on o.id = g.order_id and o.tenant_id = g.tenant_id
      where g.tenant_id = p_tenant_id and g.expires_at > now() and g.customer_id is distinct from p_customer_id
        and (v_order_id is null or g.order_id is distinct from v_order_id)
        and (g.order_id is null or (o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')))
        and (p_customer_id is null or o.customer_id is distinct from p_customer_id)
        and (o.id is null or v_email_key is null or o.contact_email_key is distinct from v_email_key)
        and g.email_hash = h_email) then v_out := v_out || 'email_match'::text; end if;
  if exists (select 1 from public.marketing_fraud_signals g left join public.orders o on o.id = g.order_id and o.tenant_id = g.tenant_id
      where g.tenant_id = p_tenant_id and g.expires_at > now() and g.customer_id is distinct from p_customer_id
        and (v_order_id is null or g.order_id is distinct from v_order_id)
        and (g.order_id is null or (o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')))
        and (p_customer_id is null or o.customer_id is distinct from p_customer_id)
        and (o.id is null or v_email_key is null or o.contact_email_key is distinct from v_email_key)
        and g.phone_hash = h_phone) then v_out := v_out || 'phone_match'::text; end if;
  if exists (select 1 from public.marketing_fraud_signals g left join public.orders o on o.id = g.order_id and o.tenant_id = g.tenant_id
      where g.tenant_id = p_tenant_id and g.expires_at > now() and g.customer_id is distinct from p_customer_id
        and (v_order_id is null or g.order_id is distinct from v_order_id)
        and (g.order_id is null or (o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')))
        and (p_customer_id is null or o.customer_id is distinct from p_customer_id)
        and (o.id is null or v_email_key is null or o.contact_email_key is distinct from v_email_key)
        and g.address_hash = h_address) then v_out := v_out || 'address_match'::text; end if;
  if cardinality(h_payments) > 0 and exists (select 1 from public.marketing_fraud_signals g left join public.orders o on o.id = g.order_id and o.tenant_id = g.tenant_id
      where g.tenant_id = p_tenant_id and g.expires_at > now() and g.customer_id is distinct from p_customer_id
        and g.order_id is distinct from v_order_id
        and (g.order_id is null or (o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')))
        and (p_customer_id is null or o.customer_id is distinct from p_customer_id)
        and (o.id is null or v_email_key is null or o.contact_email_key is distinct from v_email_key)
        and g.payment_hash = any(h_payments)) then v_out := v_out || 'payment_match'::text; end if;
  if v_related is not null and v_related is distinct from p_customer_id and exists (select 1 from public.marketing_fraud_signals g
      where g.tenant_id = p_tenant_id and g.expires_at > now() and g.customer_id = v_related
        and (g.email_hash = h_email or g.phone_hash = h_phone or g.address_hash = h_address or g.connection_hash = h_connection
          or g.payment_hash = any(h_payments))) then v_out := v_out || 'referrer_match'::text; end if;
  if h_connection is not null and coalesce((select connection_check from public.marketing_fraud_settings where tenant_id = p_tenant_id), true) and exists (select 1 from public.marketing_fraud_signals g
      left join public.orders o on o.id = g.order_id and o.tenant_id = g.tenant_id
      where g.tenant_id = p_tenant_id and g.expires_at > now() and g.customer_id is distinct from p_customer_id
        and (v_order_id is null or g.order_id is distinct from v_order_id)
        and (p_customer_id is null or o.customer_id is distinct from p_customer_id)
        and (o.id is null or v_email_key is null or o.contact_email_key is distinct from v_email_key)
        and g.connection_hash = h_connection and g.created_at > now() - interval '7 days') then
    v_hold := v_hold || 'connection_match'::text;
  end if;
  if p_customer_id is not null and exists (select 1 from public.marketing_fraud_reviews r
      where r.tenant_id = p_tenant_id and r.customer_id = p_customer_id and r.status = 'open') then
    v_hold := v_hold || 'review_open'::text;
  end if;
  return jsonb_build_object('status', case when cardinality(v_out) > 0 then 'ineligible' when cardinality(v_hold) > 0 then 'held' else 'eligible' end,
    'reasons', to_jsonb(v_out || v_hold));
end $$;
revoke all on function public.reward_eligibility_v1(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.reward_eligibility_v1(uuid, uuid, jsonb) to service_role;

-- The price run's question for a promotion for new customers (cart_promotions): null when the account may have it,
-- else the reason: not_new_customer (ineligible: the person is known under another identity) or reward_review (held
-- for the Prüfliste). The quote (p_buyer null) checks the account's login e-mail and the connection; the order also
-- its e-mail, phone and delivery address.
create function public.cart_reward_reason(p_tenant_id uuid, p_customer_id uuid, p_buyer jsonb) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case e ->> 'status' when 'ineligible' then 'not_new_customer' when 'held' then 'reward_review' end
  from (select public.reward_eligibility_v1(p_tenant_id, p_customer_id, jsonb_strip_nulls(jsonb_build_object('email', p_buyer ->> 'email',
    'phone', p_buyer ->> 'phone', 'orderId', p_buyer ->> 'orderId', 'purpose', 'new_customer'))) e) x
$$;
revoke all on function public.cart_reward_reason(uuid, uuid, jsonb) from public, anon, authenticated;

-- Opens a review for an account unless it already has one (open, or decided and still valid). Returns its id or null.
create function public.open_marketing_fraud_review(p_tenant_id uuid, p_customer_id uuid, p_order_id uuid, p_reason text,
  p_signals jsonb, p_details jsonb default '{}'::jsonb) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; begin
  if p_customer_id is null or exists (select 1 from public.marketing_fraud_reviews where tenant_id = p_tenant_id and customer_id = p_customer_id
      and (status = 'open' or expires_at is null or expires_at > now())) then
    return null;
  end if;
  insert into public.marketing_fraud_reviews(tenant_id, customer_id, order_id, reason, signals, details, expires_at)
  values (p_tenant_id, p_customer_id, p_order_id, p_reason,
    coalesce((select array_agg(value) from jsonb_array_elements_text(p_signals) where value not in ('review_open')), '{}'), coalesce(p_details, '{}'::jsonb),
    now() + interval '90 days')
  on conflict (tenant_id, customer_id) where status = 'open' and customer_id is not null do nothing
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.open_marketing_fraud_review(uuid, uuid, uuid, text, jsonb, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Hooks
-- ---------------------------------------------------------------------------------------------
-- Registration: the first customer row of a shop account in this tenant (ensure_customer_account, called by the shop
-- right after sign-up or the first social sign-in). A match with another identity or a burst of registrations from one
-- connection puts the account into the Prüfliste.
create function public.marketing_fraud_on_registration() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_email text; v_connection text := public.marketing_fraud_client_connection(); v_eligibility jsonb; v_count integer := 0; begin
  if new.auth_user_id is null then return null; end if;
  begin
    v_email := coalesce((select email from auth.users where id = new.auth_user_id), new.email);
    v_eligibility := public.reward_eligibility_v1(new.tenant_id, new.id,
      jsonb_strip_nulls(jsonb_build_object('email', v_email, 'phone', nullif(new.phone, ''), 'connection', v_connection, 'purpose', 'registration')));
    perform public.record_marketing_fraud_signal(new.tenant_id, 'registration', new.id, null, null, v_email, nullif(new.phone, ''), null, v_connection, null);
    if v_connection is not null then
      select count(*) into v_count from public.marketing_fraud_signals
      where tenant_id = new.tenant_id and kind = 'registration' and expires_at > now()
        and connection_hash = public.marketing_fraud_hash(new.tenant_id, 'connection', public.rate_limit_network(v_connection))
        and created_at > now() - interval '24 hours';
    end if;
    if v_count >= 3 then
      perform public.open_marketing_fraud_review(new.tenant_id, new.id, null, 'registration_cluster', v_eligibility -> 'reasons',
        jsonb_build_object('registrations', v_count, 'windowHours', 24));
    elsif v_eligibility ->> 'status' <> 'eligible' then
      perform public.open_marketing_fraud_review(new.tenant_id, new.id, null, 'account_match', v_eligibility -> 'reasons');
    end if;
  exception when others then
    raise warning 'marketing fraud signal skipped (registration): %', sqlerrm;
  end;
  return null;
end $$;
revoke all on function public.marketing_fraud_on_registration() from public, anon, authenticated;
create trigger customers_marketing_fraud_registration after insert on public.customers
  for each row execute function public.marketing_fraud_on_registration();

-- Every order: its e-mail, phone, delivery address and connection. The first order of an account while a promotion for
-- new customers runs, from an account that is not eligible and has no review yet, opens one, so the admin can release it.
-- An order placed while the account's review is open (that one included) is held: no earlier order while open or approved.
create function public.marketing_fraud_on_order() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_connection text := public.marketing_fraud_client_connection(); v_eligibility jsonb; begin
  begin
    perform public.record_marketing_fraud_signal(new.tenant_id, 'order', new.customer_id, new.id, null, new.customer_email, new.customer_phone,
      new.delivery_address, v_connection, null);
    if new.customer_id is not null and exists (select 1 from public.promotions p where p.tenant_id = new.tenant_id and p.is_active
        and p.audience = 'new_customers' and (p.starts_at is null or p.starts_at <= now()) and (p.ends_at is null or p.ends_at > now()))
       and not exists (select 1 from public.marketing_fraud_reviews r where r.tenant_id = new.tenant_id and r.customer_id = new.customer_id)
       and not exists (select 1 from public.orders o where o.tenant_id = new.tenant_id and o.customer_id = new.customer_id and o.id <> new.id
         and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')) then
      v_eligibility := public.reward_eligibility_v1(new.tenant_id, new.customer_id,
        jsonb_strip_nulls(jsonb_build_object('orderId', new.id, 'connection', v_connection, 'purpose', 'new_customer')));
      if v_eligibility ->> 'status' <> 'eligible' then
        perform public.open_marketing_fraud_review(new.tenant_id, new.customer_id, new.id, 'order_match', v_eligibility -> 'reasons');
      end if;
    end if;
    if new.customer_id is not null then
      update public.marketing_fraud_reviews set held_order_ids = held_order_ids || new.id
      where tenant_id = new.tenant_id and customer_id = new.customer_id and status = 'open';
    end if;
  exception when others then
    raise warning 'marketing fraud signal skipped (order): %', sqlerrm;
  end;
  return null;
end $$;
revoke all on function public.marketing_fraud_on_order() from public, anon, authenticated;
create trigger orders_marketing_fraud_signal after insert on public.orders
  for each row execute function public.marketing_fraud_on_order();

-- Payment fingerprint, from the ordering Worker after a confirmed payment: the Stripe card fingerprint
-- (payment_method_details.card.fingerprint) or the PayPal payer id, for the checkout attempt with this provider
-- reference (Stripe Checkout Session, PayPal order). Idempotent per order. When the order got a promotion for new
-- customers and the payment matches another identity, the account goes into the Prüfliste (the discount of this order
-- is already granted; the next one is not). Returns whether the attempt was found.
create function public.record_payment_fingerprint_v1(p_provider text, p_reference text, p_fingerprint text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_order public.orders; v_eligibility jsonb; begin
  if p_provider not in ('stripe', 'paypal') or p_fingerprint is null or btrim(p_fingerprint) !~ '^[A-Za-z0-9_-]{1,128}$' then
    raise exception 'invalid fingerprint' using errcode = '22023';
  end if;
  select o.* into v_order from public.checkout_attempts a join public.orders o on o.id = a.order_id
  where a.provider = p_provider and a.provider_reference = p_reference;
  if v_order.id is null then return false; end if;
  if exists (select 1 from public.marketing_fraud_signals where tenant_id = v_order.tenant_id and order_id = v_order.id and kind = 'payment') then
    return true;
  end if;
  perform public.record_marketing_fraud_signal(v_order.tenant_id, 'payment', v_order.customer_id, v_order.id, null, null, null, null, null,
    p_provider || ':' || btrim(p_fingerprint));
  if v_order.customer_id is not null and exists (select 1 from public.promotion_redemptions r join public.promotions p on p.id = r.promotion_id
      and p.tenant_id = r.tenant_id where r.tenant_id = v_order.tenant_id and r.order_id = v_order.id and p.audience = 'new_customers') then
    v_eligibility := public.reward_eligibility_v1(v_order.tenant_id, v_order.customer_id, jsonb_build_object('orderId', v_order.id, 'purpose', 'new_customer'));
    if v_eligibility -> 'reasons' ? 'payment_match' then
      perform public.open_marketing_fraud_review(v_order.tenant_id, v_order.customer_id, v_order.id, 'payment_match', v_eligibility -> 'reasons');
    end if;
  end if;
  return true;
end $$;
revoke all on function public.record_payment_fingerprint_v1(text, text, text) from public, anon, authenticated;
grant execute on function public.record_payment_fingerprint_v1(text, text, text) to service_role;

-- Account deletion: the customer row deleted, or its shop account (auth user) removed. The account's signals and
-- reviews stay until they expire (F3; decided reviews from then on expire within 90 days too), marked with
-- account_deleted_at.
create function public.marketing_fraud_on_account_deleted() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.marketing_fraud_signals set account_deleted_at = coalesce(account_deleted_at, now())
  where tenant_id = old.tenant_id and customer_id = old.id;
  update public.marketing_fraud_reviews set account_deleted_at = coalesce(account_deleted_at, now()),
    expires_at = least(coalesce(expires_at, 'infinity'), now() + interval '90 days')
  where tenant_id = old.tenant_id and customer_id = old.id;
  -- old: a BEFORE DELETE trigger that returns null would cancel the deletion.
  return old;
end $$;
revoke all on function public.marketing_fraud_on_account_deleted() from public, anon, authenticated;
create trigger customers_marketing_fraud_deleted before delete on public.customers
  for each row execute function public.marketing_fraud_on_account_deleted();
create trigger customers_marketing_fraud_account_removed after update of auth_user_id on public.customers
  for each row when (old.auth_user_id is not null and new.auth_user_id is null)
  execute function public.marketing_fraud_on_account_deleted();

-- Orders of the last 90 days, without connection (not known afterwards), so a delivery address or normalised e-mail
-- matches from the first day.
insert into public.marketing_fraud_signals(tenant_id, kind, customer_id, order_id, email_hash, phone_hash, address_hash, created_at, expires_at)
select tenant_id, 'order', customer_id, id, e, ph, a, created_at, created_at + interval '90 days'
from (select o.*, public.marketing_fraud_hash(o.tenant_id, 'email', public.fraud_email_key(o.customer_email)) e,
    public.marketing_fraud_hash(o.tenant_id, 'phone', public.normalize_contact_phone(o.customer_phone)) ph,
    public.marketing_fraud_hash(o.tenant_id, 'address', public.fraud_address_key(o.delivery_address)) a
  from public.orders o where o.created_at > now() - interval '90 days') x
where num_nonnulls(e, ph, a) > 0;

-- ---------------------------------------------------------------------------------------------
-- Referrals (C1, 202610241401, docs/EMPFEHLUNGEN.md): the shared check fills C1's hook. A referral reward is held for the
-- referral admin (review_referral_reward_v1) with one hold reason per eligibility reason, prefixed fraud_ (e.g.
-- fraud_disposable_email, fraud_payment_match, fraud_connection_match, fraud_referrer_match), whenever the invitee is not
-- eligible; "Freigeben" in the Prüfliste makes the invitee eligible again. At the claim the request is the invitee's
-- own; at the qualifying order it is whoever completes the order (staff), so the order's own connection counts instead.
-- Every claim is stored as a referral_claim signal.
-- ---------------------------------------------------------------------------------------------
create or replace function public.referral_extra_hold_reasons(p_referral public.referrals, p_order_id uuid) returns text[]
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v jsonb; begin
  v := public.reward_eligibility_v1(p_referral.tenant_id, p_referral.invitee_customer_id, jsonb_strip_nulls(jsonb_build_object(
    'orderId', p_order_id, 'relatedCustomerId', p_referral.referrer_customer_id, 'useRequestConnection', p_order_id is null, 'purpose', 'referral')));
  if v ->> 'status' = 'eligible' then return '{}'; end if;
  return coalesce((select array_agg('fraud_' || r order by n) from jsonb_array_elements_text(v -> 'reasons') with ordinality x(r, n)), '{}');
end $$;
revoke all on function public.referral_extra_hold_reasons(public.referrals, uuid) from public, anon, authenticated;

create function public.marketing_fraud_on_referral() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  begin
    perform public.record_marketing_fraud_signal(new.tenant_id, 'referral_claim', new.invitee_customer_id, null, new.id,
      (select u.email from public.customers c join auth.users u on u.id = c.auth_user_id where c.id = new.invitee_customer_id),
      (select nullif(c.phone, '') from public.customers c where c.id = new.invitee_customer_id), null, public.marketing_fraud_client_connection(), null);
  exception when others then
    raise warning 'marketing fraud signal skipped (referral): %', sqlerrm;
  end;
  return null;
end $$;
revoke all on function public.marketing_fraud_on_referral() from public, anon, authenticated;
create trigger referrals_marketing_fraud_signal after insert on public.referrals
  for each row execute function public.marketing_fraud_on_referral();

-- ---------------------------------------------------------------------------------------------
-- Price run: promotions for new customers also ask reward_eligibility_v1. Same body as 202610241301 (B5, with reward
-- types), plus v_reward_reason (computed once, only when the account could get a promotion for new customers), its
-- branch after not_new_customer, and in not_new_customer the account's orders held by an open or approved review left out.
-- ---------------------------------------------------------------------------------------------
create or replace function public.cart_promotions(p_tenant_id uuid, p_customer_id uuid, p_buyer jsonb, p_order_type text,
  p_coupon_code text, p_lines jsonb, p_subtotal_cents integer, p_delivery_fee_cents integer, p_reward_choices jsonb default null) returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare
  v_customer public.customers; v_email text; v_phone text; v_order_id uuid; v_code text := public.normalize_coupon_code(p_coupon_code);
  v_code_row public.coupon_codes; v_coupon jsonb; p public.promotions; v_promotion_id uuid; v_source text; v_code_id uuid; v_created_at timestamptz;
  v_n integer := jsonb_array_length(coalesce(p_lines, '[]'::jsonb)); v_totals integer[]; v_menu boolean[]; v_reward boolean[]; v_products uuid[];
  v_quantities integer[]; v_prices integer[]; v_reward_lines integer[]; v_choice uuid; v_units jsonb; v_rewards jsonb := '[]'::jsonb;
  v_candidates jsonb := '[]'::jsonb; v_not_applied jsonb := '[]'::jsonb; v_c jsonb; v_reason text; v_missing integer; v_lines integer[];
  v_options jsonb := '[]'::jsonb; v_set jsonb; v_best jsonb; v_result jsonb; i integer; v_line_discounts jsonb; v_reward_reason text;
begin
  select coalesce(array_agg((l ->> 'lineTotalCents')::integer order by n), '{}'), coalesce(array_agg(coalesce((l ->> 'isMenu')::boolean, false) order by n), '{}'),
    coalesce(array_agg(coalesce((l ->> 'isReward')::boolean, false) order by n), '{}'), coalesce(array_agg((l ->> 'productId')::uuid order by n), '{}'),
    coalesce(array_agg(greatest(coalesce((l ->> 'quantity')::integer, 1), 1) order by n), '{}')
  into v_totals, v_menu, v_reward, v_products, v_quantities
  from jsonb_array_elements(coalesce(p_lines, '[]'::jsonb)) with ordinality x(l, n);
  select coalesce(array_agg(v_totals[k] / v_quantities[k] order by k), '{}') into v_prices from generate_series(1, v_n) k;
  if p_customer_id is not null then
    select * into v_customer from public.customers where id = p_customer_id and tenant_id = p_tenant_id;
  end if;
  if p_buyer is null then
    select public.normalize_contact_email(u.email) into v_email from auth.users u where u.id = v_customer.auth_user_id;
  else
    v_email := public.normalize_contact_email(p_buyer ->> 'email');
    v_phone := public.normalize_contact_phone(p_buyer ->> 'phone');
  end if;
  v_order_id := nullif(p_buyer ->> 'orderId', '')::uuid;
  -- One person, one new-customer benefit (docs/BETRUGSSIGNALE.md).
  if p_customer_id is not null and exists (select 1 from public.promotions a where a.tenant_id = p_tenant_id and a.is_active and a.audience = 'new_customers') then
    v_reward_reason := public.cart_reward_reason(p_tenant_id, p_customer_id, p_buyer);
  end if;

  -- The coupon: an active code of an active coupon promotion of this tenant, else unknown.
  if v_code is not null then
    select c.* into v_code_row from public.coupon_codes c
    join public.promotions cp on cp.tenant_id = c.tenant_id and cp.id = c.promotion_id and cp.is_active
    where c.tenant_id = p_tenant_id and c.code = v_code and c.is_active;
    v_coupon := jsonb_build_object('code', v_code, 'applied', false, 'reason', case when v_code_row.id is null then 'unknown' end,
      'missingCents', null, 'label', null);
  end if;

  -- Every candidate checked in reason order: active automatic promotions in their time window, then the coupon.
  for v_promotion_id, v_source, v_code_id, v_created_at in
    select a.id, 'automatic', null::uuid, a.created_at from public.promotions a
    where a.tenant_id = p_tenant_id and a.is_active and a.trigger = 'automatic'
      and (a.starts_at is null or a.starts_at <= now()) and (a.ends_at is null or a.ends_at > now())
    union all
    select v_code_row.promotion_id, 'coupon', v_code_row.id, null where v_code_row.id is not null
    order by 2, 4, 1
  loop
    select * into p from public.promotions where id = v_promotion_id and tenant_id = p_tenant_id;
    v_reason := null; v_missing := null; v_lines := '{}'; v_units := null; v_choice := null; v_reward_lines := '{}';
    if p.starts_at is not null and p.starts_at > now() then v_reason := 'not_started';
    elsif p.ends_at is not null and p.ends_at <= now() then v_reason := 'expired';
    elsif not (p_order_type = any(p.order_types)) then v_reason := 'order_type';
    elsif p.audience = 'new_customers' and p_customer_id is null then v_reason := 'needs_account';
    elsif p.audience = 'new_customers' and ((p.new_customer_days is not null and v_customer.created_at < now() - make_interval(days => p.new_customer_days))
        or exists (select 1 from public.orders o where o.tenant_id = p_tenant_id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')
          and o.id is distinct from v_order_id
          and (o.customer_id = p_customer_id or o.contact_email_key = v_email or o.contact_phone_key = v_phone)
          and not exists (select 1 from public.marketing_fraud_reviews r where r.tenant_id = p_tenant_id and r.customer_id = p_customer_id
            and r.status in ('open', 'approved') and o.id = any(r.held_order_ids)))) then v_reason := 'not_new_customer';
    elsif p.audience = 'new_customers' and v_reward_reason is not null then v_reason := v_reward_reason;
    elsif (p.usage_limit_total is not null and (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.promotion_id = p.id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')) >= p.usage_limit_total)
        or (v_code_id is not null and v_code_row.max_uses is not null and (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.coupon_code_id = v_code_id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')) >= v_code_row.max_uses) then
      v_reason := 'usage_limit';
    elsif p.usage_limit_per_customer is not null and (p_customer_id is not null or v_email is not null or v_phone is not null)
        and (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.promotion_id = p.id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')
            and (o.customer_id = p_customer_id or o.contact_email_key = v_email or o.contact_phone_key = v_phone)) >= p.usage_limit_per_customer then
      v_reason := 'usage_limit_customer';
    else
      if p.type <> 'free_delivery' then
        select coalesce(array_agg(k - 1 order by k), '{}') into v_lines from generate_series(1, v_n) k
        where not v_reward[k] and v_totals[k] > 0 and public.promotion_covers(p, v_products[k], v_menu[k]);
      end if;
      if p.type <> 'free_delivery' and cardinality(v_lines) = 0 then v_reason := 'no_eligible_items';
      elsif p_subtotal_cents < p.min_order_cents then v_reason := 'min_order'; v_missing := p.min_order_cents - p_subtotal_cents;
      elsif p.type = 'free_delivery' and p_delivery_fee_cents <= 0 then v_reason := 'no_delivery_fee';
      elsif p.type in ('buy_x_get_y', 'free_product') then
        -- The reward pieces: lines of the reward targets (no loyalty reward, not free already); the customer's choice
        -- counts for free_product only, and only when it is a reward product in the cart.
        select coalesce(array_agg(k - 1 order by k), '{}') into v_reward_lines from generate_series(1, v_n) k
        where not v_reward[k] and v_totals[k] > 0 and public.promotion_targets_cover(p, v_products[k], v_menu[k], 'reward');
        if p.type = 'free_product' and jsonb_typeof(p_reward_choices -> p.id::text) = 'string' then
          select x.id into v_choice from public.products x
          where x.tenant_id = p_tenant_id and x.id = (p_reward_choices ->> p.id::text)::uuid
            and exists (select 1 from unnest(v_reward_lines) r where v_products[r + 1] = x.id);
        end if;
        v_units := public.promotion_reward_units(p.type, p.buy_quantity, p.get_quantity, p.repeatable, v_lines, v_reward_lines,
          v_prices, v_quantities, v_products, v_choice);
        v_reason := v_units ->> 'reason';
        -- listed: what rewards shows when the offer is not in the winning choice; in it, the hand-out decides (below).
        if v_reason is null or v_reason = 'reward_missing' then
          v_rewards := v_rewards || jsonb_build_array(jsonb_build_object('promotionId', p.id, 'source', v_source, 'label', p.public_label,
            'code', case when v_code_id is not null then v_code end, 'type', p.type, 'percent', p.reward_percent, 'quantity', p.get_quantity,
            'missingQuantity', (v_units ->> 'missingQuantity')::integer, 'chosenProductId', v_choice, 'applied', false,
            'products', public.promotion_reward_products(p), 'listed', p.type = 'free_product' or v_reason = 'reward_missing'));
        end if;
      end if;
    end if;
    v_c := jsonb_build_object('promotionId', p.id, 'source', v_source, 'label', p.public_label, 'code', case when v_code_id is not null then v_code end,
      'codeId', v_code_id, 'type', p.type, 'percent', coalesce(p.percent, p.reward_percent), 'amountCents', p.amount_cents, 'combinable', p.is_combinable,
      'lines', to_jsonb(v_lines), 'rewardUnits', coalesce((v_units ->> 'units')::integer, 0), 'rewardLines', coalesce(v_units -> 'lines', '[]'::jsonb),
      'buyQuantity', p.buy_quantity, 'getQuantity', p.get_quantity, 'repeatable', p.repeatable, 'rewardIndexes', to_jsonb(v_reward_lines), 'choice', v_choice);
    if v_reason is null then
      v_candidates := v_candidates || jsonb_build_array(v_c);
    else
      v_not_applied := v_not_applied || jsonb_build_array(jsonb_build_object('promotionId', p.id, 'source', v_source, 'label', p.public_label,
        'code', v_c -> 'code', 'reason', v_reason, 'missingCents', v_missing));
    end if;
    if v_code_id is not null then
      v_coupon := v_coupon || jsonb_build_object('reason', v_reason, 'missingCents', v_missing, 'label', p.public_label);
    end if;
  end loop;

  -- The choices: each non-combinable promotion alone, all combinable ones together (automatic ones first, then the
  -- coupon, as in the pipeline), and, when one of them is not combinable, all buy_x_get_y and free_product offers
  -- together: each offer is self-contained and applies whenever its own condition is met (promotion_hand_out). The one
  -- with the largest discount wins; on a tie the one with the coupon, then the earlier choice (the non-combinable
  -- buy_x_get_y and free_product offers alone come last, so on a tie the offers together win).
  for v_c in select value from jsonb_array_elements(v_candidates) loop
    if not (v_c ->> 'combinable')::boolean and v_c ->> 'type' not in ('buy_x_get_y', 'free_product') then
      v_options := v_options || jsonb_build_array(jsonb_build_array(v_c));
    end if;
  end loop;
  select jsonb_agg(value order by value ->> 'source' = 'coupon', n) into v_set
  from jsonb_array_elements(v_candidates) with ordinality x(value, n) where (value ->> 'combinable')::boolean;
  if v_set is not null then v_options := v_options || jsonb_build_array(v_set); end if;
  select jsonb_agg(value order by value ->> 'source' = 'coupon', n) into v_set
  from jsonb_array_elements(v_candidates) with ordinality x(value, n) where value ->> 'type' in ('buy_x_get_y', 'free_product');
  if v_set is not null and exists (select 1 from jsonb_array_elements(v_set) c where not (c ->> 'combinable')::boolean) then
    v_options := v_options || jsonb_build_array(v_set);
  end if;
  for v_c in select value from jsonb_array_elements(v_candidates) loop
    if not (v_c ->> 'combinable')::boolean and v_c ->> 'type' in ('buy_x_get_y', 'free_product') then
      v_options := v_options || jsonb_build_array(jsonb_build_array(v_c));
    end if;
  end loop;
  for v_set in select value from jsonb_array_elements(v_options) loop
    v_set := public.promotion_hand_out(v_set, v_prices, v_quantities, v_products);
    v_result := public.cart_promotions_apply(v_set, v_totals, p_delivery_fee_cents) || jsonb_build_object('set', v_set);
    if v_best is null or (v_result ->> 'valueCents')::integer > (v_best ->> 'valueCents')::integer
       or ((v_result ->> 'valueCents')::integer = (v_best ->> 'valueCents')::integer
           and (v_result ->> 'hasCoupon')::boolean and not (v_best ->> 'hasCoupon')::boolean) then
      v_best := v_result;
    end if;
  end loop;
  v_best := coalesce(v_best, public.cart_promotions_apply('[]'::jsonb, v_totals, p_delivery_fee_cents));

  -- Candidates outside the winning choice (not_combinable) or without effect in it (no_discount).
  for v_c in select value from jsonb_array_elements(v_candidates) loop
    v_reason := case
      when not exists (select 1 from jsonb_array_elements(v_best -> 'members') m where m = v_c -> 'promotionId') then 'not_combinable'
      when not exists (select 1 from jsonb_array_elements(v_best -> 'discounts') d where d -> 'promotionId' = v_c -> 'promotionId') then 'no_discount' end;
    if v_reason is not null then
      v_not_applied := v_not_applied || jsonb_build_array(jsonb_build_object('promotionId', v_c -> 'promotionId', 'source', v_c -> 'source',
        'label', v_c -> 'label', 'code', v_c -> 'code', 'reason', v_reason, 'missingCents', null));
    end if;
    if v_c ->> 'source' = 'coupon' then
      v_coupon := v_coupon || jsonb_build_object('applied', v_reason is null, 'reason', v_reason);
    end if;
  end loop;
  -- The rewards: an offer of the winning choice as the hand-out left it (a buy_x_get_y that lost its reward piece to
  -- another offer asks for one more; a free product says how many are still missing); any other as on its own.
  select coalesce(jsonb_agg((r - 'listed') || jsonb_build_object('applied', exists (select 1 from jsonb_array_elements(v_best -> 'discounts') d
      where d -> 'promotionId' = r -> 'promotionId'), 'missingQuantity', coalesce((h ->> 'missingQuantity')::integer, (r ->> 'missingQuantity')::integer))
    order by n) filter (where case when h is null then (r ->> 'listed')::boolean else r ->> 'type' = 'free_product' or h ->> 'reason' = 'reward_missing' end), '[]'::jsonb)
  into v_rewards from jsonb_array_elements(v_rewards) with ordinality x(r, n)
  left join lateral (select m -> 'handOut' h from jsonb_array_elements(coalesce(v_best -> 'set', '[]'::jsonb)) m
    where m -> 'promotionId' = r -> 'promotionId') y on true;

  select coalesce(jsonb_agg(to_jsonb(coalesce((v_best -> 'lineDiscounts' ->> (k - 1))::integer, 0)) order by k), '[]'::jsonb) into v_line_discounts
  from generate_series(1, v_n) k;
  return jsonb_build_object('discounts', v_best -> 'discounts', 'lineDiscounts', v_line_discounts,
    'discountCents', (select coalesce(sum(value::integer), 0) from jsonb_array_elements_text(v_line_discounts)),
    'deliveryDiscountCents', (v_best ->> 'deliveryDiscountCents')::integer, 'coupon', v_coupon, 'notApplied', v_not_applied,
    'rewards', v_rewards);
end $$;

-- ---------------------------------------------------------------------------------------------
-- The shop's quote: same body as 202610231501, plus the Prüfliste entry. When the quote holds a promotion for new
-- customers (reward_review) for a signed-in account, the account gets an open entry (reward_hold; none when it has one
-- already), so the restaurant has something to approve. Like the hooks, a failure there never fails the quote.
-- ---------------------------------------------------------------------------------------------
create or replace function public.quote_cart_v1(p_tenant_id uuid, p_context jsonb, p_items jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_wait integer; v_context jsonb; v_customer_id uuid; v_code text; v_api boolean := public.rate_limit_request_headers() is not null; v_result jsonb; begin
  if v_api then
    v_wait := public.rate_limit_hit(p_tenant_id, 'cart_quote', 'ip', public.rate_limit_client_ip());
    if v_wait > 0 then
      perform set_config('response.status', '429', true);
      perform set_config('response.headers', jsonb_build_array(jsonb_build_object('Retry-After', v_wait::text))::text, true);
      return jsonb_build_object('code', 'rate_limited', 'message', 'too many quotes', 'hint', 'rate_limited',
        'details', null, 'retryAfterSeconds', v_wait);
    end if;
  end if;
  v_context := public.cart_context(p_context);
  v_code := public.normalize_coupon_code(v_context ->> 'couponCode');
  if v_api and v_code is not null then
    v_wait := public.rate_limit_wait(p_tenant_id, 'coupon_attempt', 'ip', public.rate_limit_client_ip());
    if v_wait > 0 then
      perform set_config('response.status', '429', true);
      perform set_config('response.headers', jsonb_build_array(jsonb_build_object('Retry-After', v_wait::text))::text, true);
      return jsonb_build_object('code', 'rate_limited', 'message', 'too many coupon codes', 'hint', 'rate_limited',
        'details', null, 'retryAfterSeconds', v_wait);
    end if;
  end if;
  if jsonb_typeof(p_items) = 'array' and jsonb_array_length(p_items) > 100 then
    raise exception 'Cart is too large' using errcode = '22023', hint = 'cart_too_large';
  end if;
  if not exists (select 1 from public.tenants where id = p_tenant_id and is_active) then
    return jsonb_build_object('ok', false, 'error', jsonb_build_object('code', 'tenant_unavailable',
      'message', 'Restaurant is not available', 'errcode', 'P0001'), 'lines', '[]'::jsonb, 'subtotalCents', 0);
  end if;
  if auth.uid() is not null then
    select id into v_customer_id from public.customers where tenant_id = p_tenant_id and auth_user_id = auth.uid();
  end if;
  v_result := public.price_cart(p_tenant_id, v_customer_id, v_context, p_items);
  if v_api and v_code is not null and v_result -> 'coupon' ->> 'reason' = 'unknown' then
    perform public.rate_limit_hit(p_tenant_id, 'coupon_attempt', 'ip', public.rate_limit_client_ip());
  end if;
  if v_customer_id is not null and jsonb_typeof(v_result -> 'notApplied') = 'array'
     and exists (select 1 from jsonb_array_elements(v_result -> 'notApplied') n where n ->> 'reason' = 'reward_review')
     and not exists (select 1 from public.marketing_fraud_reviews where tenant_id = p_tenant_id and customer_id = v_customer_id
       and (status = 'open' or expires_at is null or expires_at > now())) then
    begin
      perform public.open_marketing_fraud_review(p_tenant_id, v_customer_id, null, 'reward_hold',
        public.reward_eligibility_v1(p_tenant_id, v_customer_id, '{"purpose": "new_customer"}'::jsonb) -> 'reasons');
    exception when others then
      raise warning 'marketing fraud review skipped (quote): %', sqlerrm;
    end;
  end if;
  return v_result;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Admin: Marketing -> Prüfliste (owners and admins; the admin, an API client and an AI use the same calls)
-- ---------------------------------------------------------------------------------------------
create function public.marketing_fraud_settings_json(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('connectionCheck', coalesce((select connection_check from public.marketing_fraud_settings where tenant_id = p_tenant_id), true))
$$;
revoke all on function public.marketing_fraud_settings_json(uuid) from public, anon, authenticated;

-- Who else a review's account (and order) matches: other accounts (also deleted ones) and other orders sharing a live
-- signal, at most 10, newest first. Never a hash or a raw value, only which kind of value matched.
create function public.marketing_fraud_review_matches(p_review public.marketing_fraud_reviews) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  with mine as (
    select * from public.marketing_fraud_signals g where g.tenant_id = p_review.tenant_id and g.expires_at > now()
      and ((p_review.customer_id is not null and g.customer_id = p_review.customer_id) or (p_review.order_id is not null and g.order_id = p_review.order_id))),
  hits as (
    select o.customer_id, o.order_id, o.kind, o.account_deleted_at, o.created_at,
      array_remove(array[case when o.email_hash = m.email_hash then 'email' end, case when o.phone_hash = m.phone_hash then 'phone' end,
        case when o.address_hash = m.address_hash then 'address' end, case when o.payment_hash = m.payment_hash then 'payment' end,
        case when o.connection_hash = m.connection_hash then 'connection' end], null) kinds
    from public.marketing_fraud_signals o join mine m on o.tenant_id = m.tenant_id and o.id <> m.id
      and (o.email_hash = m.email_hash or o.phone_hash = m.phone_hash or o.address_hash = m.address_hash or o.payment_hash = m.payment_hash
        or o.connection_hash = m.connection_hash)
    where o.expires_at > now() and o.customer_id is distinct from p_review.customer_id
      and (p_review.order_id is null or o.order_id is distinct from p_review.order_id)),
  grouped as (
    select h.customer_id, h.group_order_id order_id, max(h.created_at) last_at, bool_or(h.customer_id is null and h.order_id is null) deleted_account,
      array_agg(distinct k order by k) kinds
    from (select hits.*, case when hits.customer_id is null then hits.order_id end group_order_id from hits) h, unnest(h.kinds) k
    group by h.customer_id, h.group_order_id)
  select coalesce(jsonb_agg(jsonb_build_object('customerId', g.customer_id, 'customerName', c.name, 'customerEmail', c.email,
      'orderId', g.order_id, 'orderNumber', o.order_number, 'orderName', o.customer_name, 'deletedAccount', g.deleted_account,
      'kinds', to_jsonb(g.kinds), 'lastAt', g.last_at) order by g.last_at desc), '[]'::jsonb)
  from (select * from grouped order by last_at desc limit 10) g
  left join public.customers c on c.tenant_id = p_review.tenant_id and c.id = g.customer_id
  left join public.orders o on o.tenant_id = p_review.tenant_id and o.id = g.order_id
$$;
revoke all on function public.marketing_fraud_review_matches(public.marketing_fraud_reviews) from public, anon, authenticated;

-- get_marketing_fraud_v1(tenant, status, limit, offset): {"canEdit", "settings": {"connectionCheck"}, "counts": {"open", "approved",
-- "rejected"}, "reviews": [{"id", "reason", "signals", "details", "status", "note", "createdAt", "decidedAt",
-- "expiresAt", "accountDeleted", "customer": {"id", "name", "email", "createdAt"} | null, "order": {"id", "number"} |
-- null, "matches": [...]}], "hasMore"}. status: open (default), approved, rejected or all; newest first, limit 1 to 100.
create function public.get_marketing_fraud_v1(p_tenant_id uuid, p_status text default 'open', p_limit integer default 50,
  p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_rows jsonb; v_more boolean; begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('open', 'approved', 'rejected', 'all') or p_limit is null or p_limit not between 1 and 100
     or p_offset is null or p_offset < 0 then
    raise exception 'invalid filter' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(x.j order by x.n) filter (where x.n <= p_limit), '[]'::jsonb), count(*) > p_limit into v_rows, v_more
  from (select a.j, row_number() over (order by a.created_at desc, a.id) n from (
    select r.id, r.created_at,
      jsonb_build_object('id', r.id, 'reason', r.reason, 'signals', to_jsonb(r.signals), 'details', r.details, 'status', r.status, 'note', r.note,
        'createdAt', r.created_at, 'decidedAt', r.decided_at, 'expiresAt', r.expires_at, 'accountDeleted', r.account_deleted_at is not null,
        'customer', case when c.id is not null then jsonb_build_object('id', c.id, 'name', c.name, 'email', c.email, 'createdAt', c.created_at) end,
        'order', case when o.id is not null then jsonb_build_object('id', o.id, 'number', o.order_number) end,
        'matches', public.marketing_fraud_review_matches(r)) j
    from public.marketing_fraud_reviews r
    left join public.customers c on c.tenant_id = r.tenant_id and c.id = r.customer_id
    left join public.orders o on o.tenant_id = r.tenant_id and o.id = r.order_id
    where r.tenant_id = p_tenant_id and (r.expires_at is null or r.expires_at > now()) and (p_status = 'all' or r.status = p_status)
    order by r.created_at desc, r.id offset p_offset limit p_limit + 1) a) x;
  return jsonb_build_object('canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'),
    'settings', public.marketing_fraud_settings_json(p_tenant_id),
    'counts', (select jsonb_build_object('open', count(*) filter (where status = 'open'), 'approved', count(*) filter (where status = 'approved'),
      'rejected', count(*) filter (where status = 'rejected')) from public.marketing_fraud_reviews
      where tenant_id = p_tenant_id and (expires_at is null or expires_at > now())),
    'reviews', v_rows, 'hasMore', v_more);
end $$;
revoke all on function public.get_marketing_fraud_v1(uuid, text, integer, integer) from public, anon;
grant execute on function public.get_marketing_fraud_v1(uuid, text, integer, integer) to authenticated;

-- decide_marketing_fraud_review_v1(tenant, review, status, note, source): approved (eligible from now on; the orders
-- held while it was open are no earlier orders, so the next order gets the new-customer benefit unless an order before
-- the review or one with that benefit exists), rejected (never) or open again. A decision on an existing account lasts as
-- long as the account; otherwise the review expires after 90 days. Audited as fraud_review.decided. Returns get_marketing_fraud_v1 for status 'all'.
create function public.decide_marketing_fraud_review_v1(p_tenant_id uuid, p_review_id uuid, p_status text, p_note text default null,
  p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; r public.marketing_fraud_reviews; v_note text := nullif(btrim(coalesce(p_note, '')), ''); begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_status is null or p_status not in ('approved', 'rejected', 'open') or length(v_note) > 500 then
    raise exception 'invalid decision' using errcode = '22023';
  end if;
  select * into r from public.marketing_fraud_reviews where id = p_review_id and tenant_id = p_tenant_id
    and (expires_at is null or expires_at > now()) for update;
  if not found then raise exception 'review not found' using errcode = 'P0002'; end if;
  if p_status = 'open' and r.status <> 'open' and r.customer_id is not null
     and exists (select 1 from public.marketing_fraud_reviews where tenant_id = p_tenant_id and customer_id = r.customer_id and status = 'open') then
    raise exception 'review already open' using errcode = '23505';
  end if;
  if r.status is distinct from p_status or r.note is distinct from v_note then
    update public.marketing_fraud_reviews set status = p_status, note = v_note,
      decided_at = case when p_status = 'open' then null else now() end, decided_by = case when p_status = 'open' then null else auth.uid() end,
      expires_at = case when p_status <> 'open' and customer_id is not null then null
        else now() + interval '90 days' end
    where id = r.id;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'fraud_review.decided', r.id::text,
      jsonb_build_object('status', r.status, 'note', r.note, 'customerId', r.customer_id),
      jsonb_build_object('status', p_status, 'note', v_note, 'customerId', r.customer_id));
  end if;
  return public.get_marketing_fraud_v1(p_tenant_id, 'all');
end $$;
revoke all on function public.decide_marketing_fraud_review_v1(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.decide_marketing_fraud_review_v1(uuid, uuid, text, text, text) to authenticated;

-- set_marketing_fraud_settings_v1(tenant, settings, source): {"connectionCheck": boolean}, the only setting (retention,
-- connection window and registration cluster are fixed, F3). Audited as fraud_settings.updated when it changes.
-- Returns get_marketing_fraud_v1.
create function public.set_marketing_fraud_settings_v1(p_tenant_id uuid, p_settings jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_before jsonb; v_after jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if jsonb_typeof(p_settings) is distinct from 'object' or exists (select 1 from jsonb_object_keys(p_settings) k where k <> 'connectionCheck')
     or jsonb_typeof(p_settings -> 'connectionCheck') is distinct from 'boolean' then
    raise exception 'invalid settings' using errcode = '22023';
  end if;
  v_before := public.marketing_fraud_settings_json(p_tenant_id);
  insert into public.marketing_fraud_settings(tenant_id, connection_check, updated_at, updated_by)
  values (p_tenant_id, (p_settings ->> 'connectionCheck')::boolean, now(), auth.uid())
  on conflict (tenant_id) do update set connection_check = excluded.connection_check, updated_at = now(), updated_by = auth.uid()
  where marketing_fraud_settings.connection_check is distinct from excluded.connection_check;
  v_after := public.marketing_fraud_settings_json(p_tenant_id);
  if v_after is distinct from v_before then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'fraud_settings.updated', p_tenant_id::text, v_before, v_after);
  end if;
  return public.get_marketing_fraud_v1(p_tenant_id);
end $$;
revoke all on function public.set_marketing_fraud_settings_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.set_marketing_fraud_settings_v1(uuid, jsonb, text) to authenticated;
