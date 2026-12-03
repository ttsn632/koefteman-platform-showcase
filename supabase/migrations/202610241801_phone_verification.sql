-- Mobile number verification by SMS code (docs/HANDYNUMMER_BESTAETIGUNG.md): one person, one customer account per
-- restaurant for everything that is free. A customer account confirms its mobile number with a code sent by SMS; while
-- the operator's switch is on, new-customer promotions (and referral rewards, via referral_extra_hold_reasons) need a
-- confirmed number, and a number confirmed for one account is refused for every other account of the restaurant.
-- * customers.verified_phone: the confirmed number in E.164 (+49151...), unique per tenant. Only this migration's
--   functions write it; no client role (customer or member) can set, change or clear it.
-- * Only German mobile numbers (+49 15x/16x/17x): every code is a paid SMS, and premium or foreign ranges are the
--   classic SMS-pumping target.
-- * start_phone_verification_v1 (service role, the ordering Worker that holds the SMS key): counts the send against
--   rate limits per client network, per account and per number, and only a send that goes out platform-wide
--   (rate_limit_hit, action phone_code_send), then stores an HMAC of a fresh 6-digit code (10 minutes, 5 tries) and hands the code to the
--   Worker, which sends the SMS. verify_phone_code_v1 (the signed-in customer) checks the code and stores the number.
-- * phone_verification_config.required: the operator's switch (SQL), off until the SMS provider is set up, so the
--   requirement never locks customers out of offers before a code can be sent.
-- * cart_promotions: new reason needs_verified_phone for new-customer promotions; the confirmed number also counts
--   when earlier orders and uses are looked up (it is proven, unlike the phone of the customer row).
-- * For other features (fraud signals): customer_phone_verified(tenant, customer) and customer_reward_phone_ok(tenant,
--   customer) (switch off, or a confirmed number). Referral rewards (202610241401): referral_extra_hold_reasons holds a
--   reward while the switch is on and the invitee (or, for the referrer's reward, the referrer) has no confirmed number.
-- * No personal data in counters or logs: the number is hashed in rate_limit_counters like an address; a pending code
--   row keeps the number while the code is valid (10 minutes) and is removed on success or by the Worker's cron
--   (purge_phone_verification_codes_v1, every 5 minutes) once expired, so at most about 15 minutes.

-- ---------------------------------------------------------------------------------------------
-- The confirmed number on the customer
-- ---------------------------------------------------------------------------------------------
alter table public.customers add column verified_phone text, add column phone_verified_at timestamptz;
alter table public.customers add constraint customers_verified_phone_check
  check (verified_phone is null or verified_phone ~ '^\+[1-9][0-9]{6,14}$');
alter table public.customers add constraint customers_verified_phone_pair_check
  check ((verified_phone is null) = (phone_verified_at is null));
create unique index customers_tenant_verified_phone_key on public.customers(tenant_id, verified_phone) where verified_phone is not null;
comment on column public.customers.verified_phone is
  'Mobile number confirmed by SMS code (E.164), unique per tenant. Written only by verify_phone_code_v1.';
comment on column public.customers.phone_verified_at is 'When verified_phone was confirmed.';

-- Customers and members edit their rows through the Data API; the confirmed number stays with the verification.
create function public.guard_customer_verified_phone() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user in ('anon', 'authenticated') and (
       (tg_op = 'INSERT' and (new.verified_phone is not null or new.phone_verified_at is not null))
       or (tg_op = 'UPDATE' and (new.verified_phone, new.phone_verified_at) is distinct from (old.verified_phone, old.phone_verified_at))) then
    raise exception 'the confirmed mobile number is set by the SMS verification only' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.guard_customer_verified_phone() from public, anon, authenticated;
create trigger customers_verified_phone_guard before insert or update on public.customers
  for each row execute function public.guard_customer_verified_phone();

-- A German mobile number in E.164 (+4915..., +4916..., +4917...), or null. Accepts 0151..., 0049151..., +49 151...,
-- +49 (0)151 ... with spaces, dashes, slashes, dots and brackets.
create function public.normalize_mobile_e164(p_phone text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when n ~ '^\+491[5-7][0-9]{8,9}$' then n end from (
    select regexp_replace(case when s like '+%' then s when s like '00%' then '+' || substr(s, 3)
      when s like '0%' then '+49' || substr(s, 2) end, '^\+490', '+49') n
    from (select case when length(p_phone) <= 40 then regexp_replace(p_phone, '[\s()./-]', '', 'g') end s) x) y
$$;
revoke all on function public.normalize_mobile_e164(text) from public, anon, authenticated;
grant execute on function public.normalize_mobile_e164(text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Switch, code key and pending codes
-- ---------------------------------------------------------------------------------------------
create table public.phone_verification_config (
  id boolean primary key default true check (id),
  required boolean not null default false,
  hmac_key bytea not null,
  updated_at timestamptz not null default now()
);
alter table public.phone_verification_config enable row level security;
revoke all on table public.phone_verification_config from anon, authenticated, service_role;
comment on table public.phone_verification_config is
  'required: new-customer promotions and referral rewards need a confirmed mobile number (operator switch, SQL). hmac_key: key of the code hashes, never returned.';
insert into public.phone_verification_config(hmac_key) values (extensions.gen_random_bytes(32));

create table public.phone_verification_codes (
  customer_id uuid primary key,
  tenant_id uuid not null,
  phone text not null check (phone ~ '^\+[1-9][0-9]{6,14}$'),
  code_hash bytea not null,
  attempts integer not null default 0 check (attempts between 0 and 5),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete cascade
);
create index phone_verification_codes_expires_idx on public.phone_verification_codes(expires_at);
alter table public.phone_verification_codes enable row level security;
revoke all on table public.phone_verification_codes from anon, authenticated, service_role;
comment on table public.phone_verification_codes is
  'The one open SMS code per customer: HMAC of the code, the number it was sent to, tries, expiry (10 minutes).';

create function public.phone_code_hash(p_customer_id uuid, p_code text) returns bytea
language sql stable security definer set search_path = public, pg_temp as $$
  select extensions.hmac(convert_to(p_customer_id::text || '|' || p_code, 'UTF8'), c.hmac_key, 'sha256') from public.phone_verification_config c
$$;
revoke all on function public.phone_code_hash(uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Rate limits: action phone_code_send, counted per client network, account, number and once platform-wide
-- ---------------------------------------------------------------------------------------------
alter table public.rate_limit_rules drop constraint rate_limit_rules_action_check;
alter table public.rate_limit_rules add constraint rate_limit_rules_action_check
  check (action in ('order_create','checkout_start','invitation_preview','invitation_accept','address_lookup','cart_quote','coupon_attempt',
    'phone_code_send'));
alter table public.rate_limit_rules drop constraint rate_limit_rules_subject_check;
alter table public.rate_limit_rules add constraint rate_limit_rules_subject_check
  check (subject in ('ip', 'account', 'phone', 'platform'));
-- One customer needs one code, a typo or a slow SMS a second; a household with several accounts stays below the network
-- rule. The platform rule caps the SMS bill of one day (500 SMS) even when many networks and accounts send at once.
insert into public.rate_limit_rules(tenant_id, action, subject, max_hits, window_seconds) values
  (null, 'phone_code_send', 'phone', 3, 900),
  (null, 'phone_code_send', 'phone', 5, 86400),
  (null, 'phone_code_send', 'account', 3, 900),
  (null, 'phone_code_send', 'account', 5, 86400),
  (null, 'phone_code_send', 'ip', 6, 900),
  (null, 'phone_code_send', 'ip', 20, 86400),
  (null, 'phone_code_send', 'platform', 500, 86400);

-- ---------------------------------------------------------------------------------------------
-- Send a code (ordering Worker, service role)
-- ---------------------------------------------------------------------------------------------
-- p_auth_user_id: the signed-in user the Worker read from the access token; p_client_ip: cf-connecting-ip (null in
-- local development: the network rule is then skipped). Answer {"status", ...}:
--   invalid_phone (no German mobile number), no_customer (no customer row of this user at this active tenant),
--   already_verified ({"phone"}), rate_limited ({"retryAfterSeconds"}), phone_taken (confirmed for another account of
--   the tenant), ok ({"code", "phone", "tenantName", "expiresInSeconds"}).
-- Every send that passes the number and account checks is counted before the number is compared with other accounts,
-- so nobody can test many numbers for an account at the restaurant. The platform rule counts only a send that goes
-- out, so refused requests never use up the SMS budget of all restaurants.
create function public.start_phone_verification_v1(p_tenant_id uuid, p_auth_user_id uuid, p_phone text, p_client_ip text default null)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_phone text := public.normalize_mobile_e164(p_phone); v_customer public.customers; v_tenant public.tenants; v_wait integer; v_code text;
begin
  if v_phone is null then return jsonb_build_object('status', 'invalid_phone'); end if;
  select * into v_tenant from public.tenants where id = p_tenant_id and is_active;
  if v_tenant.id is not null and p_auth_user_id is not null then
    select * into v_customer from public.customers where tenant_id = p_tenant_id and auth_user_id = p_auth_user_id;
  end if;
  if v_customer.id is null then return jsonb_build_object('status', 'no_customer'); end if;
  if v_customer.verified_phone is not null then return jsonb_build_object('status', 'already_verified', 'phone', v_customer.verified_phone); end if;
  v_wait := greatest(
    public.rate_limit_hit(null, 'phone_code_send', 'ip', public.rate_limit_network(p_client_ip)),
    public.rate_limit_hit(null, 'phone_code_send', 'account', v_customer.id::text),
    public.rate_limit_hit(null, 'phone_code_send', 'phone', v_phone));
  if v_wait > 0 then return jsonb_build_object('status', 'rate_limited', 'retryAfterSeconds', v_wait); end if;
  if exists (select 1 from public.customers c where c.tenant_id = p_tenant_id and c.verified_phone = v_phone and c.id <> v_customer.id) then
    return jsonb_build_object('status', 'phone_taken');
  end if;
  v_wait := public.rate_limit_hit(null, 'phone_code_send', 'platform', 'all');
  if v_wait > 0 then return jsonb_build_object('status', 'rate_limited', 'retryAfterSeconds', v_wait); end if;
  v_code := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
  insert into public.phone_verification_codes(customer_id, tenant_id, phone, code_hash, attempts, created_at, expires_at)
  values (v_customer.id, p_tenant_id, v_phone, public.phone_code_hash(v_customer.id, v_code), 0, now(), now() + interval '10 minutes')
  on conflict (customer_id) do update set phone = excluded.phone, code_hash = excluded.code_hash, attempts = 0,
    created_at = excluded.created_at, expires_at = excluded.expires_at;
  delete from public.phone_verification_codes where expires_at < now();
  return jsonb_build_object('status', 'ok', 'code', v_code, 'phone', v_phone, 'tenantName', v_tenant.name, 'expiresInSeconds', 600);
end $$;
revoke all on function public.start_phone_verification_v1(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.start_phone_verification_v1(uuid, uuid, text, text) to service_role;

-- Expired codes with their numbers are removed by the ordering Worker's cron (every 5 minutes). Answer {"deleted"}.
create function public.purge_phone_verification_codes_v1() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_deleted integer;
begin
  delete from public.phone_verification_codes where expires_at < now();
  get diagnostics v_deleted = row_count;
  return jsonb_build_object('deleted', v_deleted);
end $$;
revoke all on function public.purge_phone_verification_codes_v1() from public, anon, authenticated;
grant execute on function public.purge_phone_verification_codes_v1() to service_role;

-- ---------------------------------------------------------------------------------------------
-- Check a code (the signed-in customer, from the shop)
-- ---------------------------------------------------------------------------------------------
-- Answer {"status", ...}: verified ({"phone"}; also when the account was confirmed before), invalid_code (not 6
-- digits; not counted), no_code (none sent, or it expired), wrong_code ({"attemptsLeft"}), too_many_attempts (the
-- fifth wrong try ends the code), phone_taken (another account confirmed the number meanwhile), no_customer.
-- Returns instead of raising, so a counted try is kept.
create function public.verify_phone_code_v1(p_tenant_id uuid, p_code text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_customer public.customers; v_pending public.phone_verification_codes; v_code text := btrim(coalesce(p_code, ''));
begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  select * into v_customer from public.customers where tenant_id = p_tenant_id and auth_user_id = auth.uid();
  if v_customer.id is null then return jsonb_build_object('status', 'no_customer'); end if;
  if v_customer.verified_phone is not null then return jsonb_build_object('status', 'verified', 'phone', v_customer.verified_phone); end if;
  if v_code !~ '^[0-9]{6}$' then return jsonb_build_object('status', 'invalid_code'); end if;
  select * into v_pending from public.phone_verification_codes where customer_id = v_customer.id and tenant_id = p_tenant_id for update;
  if v_pending.customer_id is null or v_pending.expires_at <= now() then return jsonb_build_object('status', 'no_code'); end if;
  if v_pending.code_hash <> public.phone_code_hash(v_customer.id, v_code) then
    if v_pending.attempts + 1 >= 5 then
      delete from public.phone_verification_codes where customer_id = v_customer.id;
      return jsonb_build_object('status', 'too_many_attempts');
    end if;
    update public.phone_verification_codes set attempts = attempts + 1 where customer_id = v_customer.id;
    return jsonb_build_object('status', 'wrong_code', 'attemptsLeft', 4 - v_pending.attempts);
  end if;
  delete from public.phone_verification_codes where customer_id = v_customer.id;
  begin
    update public.customers set verified_phone = v_pending.phone, phone_verified_at = now(), phone = v_pending.phone, updated_at = now()
    where id = v_customer.id;
  exception when unique_violation then
    return jsonb_build_object('status', 'phone_taken');
  end;
  return jsonb_build_object('status', 'verified', 'phone', v_pending.phone);
end $$;
revoke all on function public.verify_phone_code_v1(uuid, text) from public, anon;
grant execute on function public.verify_phone_code_v1(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- What the shop shows
-- ---------------------------------------------------------------------------------------------
create function public.phone_verification_required() returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select required from public.phone_verification_config), false)
$$;
revoke all on function public.phone_verification_required() from public, anon, authenticated;
grant execute on function public.phone_verification_required() to service_role;

-- {"required", "verified", "phone" (the confirmed number), "pendingPhone", "pendingExpiresAt" (an open code)}; a guest
-- or a user without a customer row at this tenant gets verified false.
create function public.get_phone_verification_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('required', public.phone_verification_required(), 'verified', c.verified_phone is not null,
    'phone', c.verified_phone, 'pendingPhone', p.phone, 'pendingExpiresAt', p.expires_at)
  from (select 1) one
  left join public.customers c on auth.uid() is not null and c.tenant_id = p_tenant_id and c.auth_user_id = auth.uid()
  left join public.phone_verification_codes p on p.customer_id = c.id and p.expires_at > now()
$$;
revoke all on function public.get_phone_verification_v1(uuid) from public;
grant execute on function public.get_phone_verification_v1(uuid) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Checks for other features (referral rewards, fraud signals); not callable by clients
-- ---------------------------------------------------------------------------------------------
create function public.customer_phone_verified(p_tenant_id uuid, p_customer_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.customers where tenant_id = p_tenant_id and id = p_customer_id and verified_phone is not null)
$$;
comment on function public.customer_phone_verified(uuid, uuid) is 'Whether the customer of this tenant has a mobile number confirmed by SMS code.';
revoke all on function public.customer_phone_verified(uuid, uuid) from public, anon, authenticated;
grant execute on function public.customer_phone_verified(uuid, uuid) to service_role;

create function public.customer_reward_phone_ok(p_tenant_id uuid, p_customer_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select not public.phone_verification_required() or public.customer_phone_verified(p_tenant_id, p_customer_id)
$$;
comment on function public.customer_reward_phone_ok(uuid, uuid) is
  'Whether the customer may get a new-customer offer or referral reward as far as the mobile number goes: the requirement is off, or the number is confirmed.';
revoke all on function public.customer_reward_phone_ok(uuid, uuid) from public, anon, authenticated;
grant execute on function public.customer_reward_phone_ok(uuid, uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- cart_promotions: same body as 202610241301 (p_reward_choices) with the confirmed mobile number. New reason needs_verified_phone (a
-- new-customer promotion while phone_verification_required() and the account has no confirmed number), checked after
-- needs_account and before not_new_customer. The confirmed number joins the account and the contact data when earlier
-- orders and uses are looked up, in the quote too: it is proven, unlike the phone of the customer row. The order RPC
-- raises a coupon refused for it as coupon_needs_verified_phone.
-- Reasons, checked in this order: unknown, not_started, expired, order_type, needs_account, needs_verified_phone,
--   not_new_customer, usage_limit, usage_limit_customer, no_eligible_items, min_order, no_delivery_fee, needs_more_items,
--   reward_missing, not_combinable, no_discount.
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
  v_options jsonb := '[]'::jsonb; v_set jsonb; v_best jsonb; v_result jsonb; i integer; v_line_discounts jsonb;
  v_verified text; v_phone_required boolean := public.phone_verification_required();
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
  v_verified := public.normalize_contact_phone(v_customer.verified_phone);
  if p_buyer is null then
    select public.normalize_contact_email(u.email) into v_email from auth.users u where u.id = v_customer.auth_user_id;
  else
    v_email := public.normalize_contact_email(p_buyer ->> 'email');
    v_phone := public.normalize_contact_phone(p_buyer ->> 'phone');
  end if;
  v_order_id := nullif(p_buyer ->> 'orderId', '')::uuid;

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
    elsif p.audience = 'new_customers' and v_phone_required and v_customer.verified_phone is null then v_reason := 'needs_verified_phone';
    elsif p.audience = 'new_customers' and ((p.new_customer_days is not null and v_customer.created_at < now() - make_interval(days => p.new_customer_days))
        or exists (select 1 from public.orders o where o.tenant_id = p_tenant_id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')
          and o.id is distinct from v_order_id
          and (o.customer_id = p_customer_id or o.contact_email_key = v_email or o.contact_phone_key = v_phone or o.contact_phone_key = v_verified))) then v_reason := 'not_new_customer';
    elsif (p.usage_limit_total is not null and (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.promotion_id = p.id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')) >= p.usage_limit_total)
        or (v_code_id is not null and v_code_row.max_uses is not null and (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.coupon_code_id = v_code_id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')) >= v_code_row.max_uses) then
      v_reason := 'usage_limit';
    elsif p.usage_limit_per_customer is not null and (p_customer_id is not null or v_email is not null or v_phone is not null or v_verified is not null)
        and (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
          where r.tenant_id = p_tenant_id and r.promotion_id = p.id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')
            and (o.customer_id = p_customer_id or o.contact_email_key = v_email or o.contact_phone_key = v_phone or o.contact_phone_key = v_verified)) >= p.usage_limit_per_customer then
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
revoke all on function public.cart_promotions(uuid, uuid, jsonb, text, text, jsonb, integer, integer, jsonb) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Referral rewards (202610241401, docs/EMPFEHLUNGEN.md): the hook referral_extra_hold_reasons, which returned nothing
-- until now. While phone_verification_required(), a reward is held for the owner's approval instead of being granted:
-- invitee_phone_unverified when the invited account has no confirmed number (at the claim for the invitee's reward, at
-- the qualifying order for the referrer's: a referrer could otherwise invite accounts it made up), and, at the order,
-- referrer_phone_unverified when the referrer itself has none. Called only from the security-definer referral
-- functions. The shared eligibility check (E1) adds its reasons here as well when it lands.
-- ---------------------------------------------------------------------------------------------
create or replace function public.referral_extra_hold_reasons(p_referral public.referrals, p_order_id uuid) returns text[]
language sql stable set search_path = public, pg_temp as $$
  select case when not public.phone_verification_required() then '{}'::text[] else
    case when public.customer_phone_verified(p_referral.tenant_id, p_referral.invitee_customer_id) then '{}'::text[] else array['invitee_phone_unverified'] end
    || case when p_order_id is not null and not public.customer_phone_verified(p_referral.tenant_id, p_referral.referrer_customer_id)
         then array['referrer_phone_unverified'] else '{}'::text[] end end
$$;
revoke all on function public.referral_extra_hold_reasons(public.referrals, uuid) from public, anon, authenticated;
