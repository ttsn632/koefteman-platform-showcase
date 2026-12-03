-- Referrals (docs/EMPFEHLUNGEN.md, plan C1): every customer account has its own referral code; a friend registers with
-- it and orders; once that order is completed the referrer gets a reward as a personal coupon code (B2 machinery,
-- 202610231501). Server core only: the admin page and the customer account page come with C2.
-- * referral_settings: per tenant: on/off, minimum order (goods value before discounts, as min_order_cents of B2), the
--   referrer's reward (a coupon promotion used as template: each reward is a new single-use code of it, so its type,
--   value, filters and rules are the owner's choice, e.g. a free product), an optional invitee reward (default off),
--   the brake (at most N rewards per referrer within D days) and "every reward needs approval".
-- * referral_codes: one per customer account, backfilled from customers.referral_code (the legacy column stays as it is
--   and is no longer read); new accounts get theirs from a trigger.
-- * referrals: who invited whom (one per invitee), the claim's hold reasons and the qualifying order.
-- * referral_reward_grants: the rewards. held (waits for the admin), active (has its code), revoked (the qualifying
--   order was cancelled or refunded before the code was used), rejected (by the admin). At most one held or active
--   grant per referral and recipient: never a double reward.
-- * referral_claim_refusals: why a claim was refused (last answer per account and code), for owners and admins only;
--   the shop gets one neutral reason.
-- * referral_signals: HMAC of the devices and connections a customer used with the referral RPCs, 90 days, kept after
--   the account is deleted (customer_id becomes null), for the fraud rules below.
-- Fraud rules (owner 24.10.): the claim is refused when referrer and invitee share the account, the e-mail (aliases
-- normalised: case, +tags, gmail dots), the phone number or a device, when the invitee already ordered or was already
-- referred (also with the same e-mail, phone or device on another account). Suspicious cases are held for manual
-- approval instead of being granted: same connection as the referrer, a device another account used, the delivery
-- address or the order's e-mail (as mailbox) or phone of the referrer or of an earlier order of someone else.
-- referral_extra_hold_reasons is the hook for the shared eligibility check (E1: disposable e-mail domains, payment-card
-- fingerprint, connection clusters) and for a verified mobile number (customer_phone_verified); until those land it
-- adds nothing.
-- Personal codes: a reward code is refused at order time (coupon_not_available) for anyone but its customer account;
-- the quote does not check the owner (as B2's per-customer limits: the order is the authority).
-- The B3 coupon admin no longer lists, edits or counts reward codes (coupon_codes.is_referral_reward, also after the
-- reward is deleted with an account), and a promotion the referral program uses cannot be deleted.

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
alter table public.coupon_codes add column is_referral_reward boolean not null default false;
comment on column public.coupon_codes.is_referral_reward is 'A personal referral reward code: owned by the referral program, never by the coupon admin.';

create table public.referral_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  is_enabled boolean not null default false,
  min_order_cents integer not null default 0 check (min_order_cents between 0 and 10000000),
  referrer_promotion_id uuid,
  invitee_promotion_id uuid,
  -- Always 'coupon': with the foreign keys below a reward can only be a coupon promotion of the tenant.
  promotion_trigger text not null default 'coupon' check (promotion_trigger = 'coupon'),
  max_rewards_per_period integer default 5 check (max_rewards_per_period between 1 and 1000),
  reward_period_days integer not null default 30 check (reward_period_days between 1 and 365),
  requires_approval boolean not null default false,
  updated_at timestamptz not null default now(),
  constraint referral_settings_reward_check check (not is_enabled or referrer_promotion_id is not null),
  foreign key (tenant_id, referrer_promotion_id, promotion_trigger) references public.promotions(tenant_id, id, trigger),
  foreign key (tenant_id, invitee_promotion_id, promotion_trigger) references public.promotions(tenant_id, id, trigger)
);
comment on table public.referral_settings is
  'Referral program per tenant: on/off, minimum qualifying order (goods before discounts), reward templates (coupon promotions), brake, approval.';
comment on column public.referral_settings.max_rewards_per_period is 'Brake: at most this many held or active referrer rewards per referrer within reward_period_days; null = no brake.';
comment on column public.referral_settings.invitee_promotion_id is 'Optional reward for the invited customer at the claim; null = none (default).';

create table public.referral_codes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  customer_id uuid not null unique,
  code text not null check (code ~ '^[A-Z0-9]{4,20}$'),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, code),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete cascade
);
comment on table public.referral_codes is 'The referral code of a customer account (one per account); the shop link carries it.';

create table public.referrals (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  referral_code_id uuid not null,
  referrer_customer_id uuid not null,
  invitee_customer_id uuid not null unique,
  status text not null default 'pending' check (status in ('pending', 'held', 'rewarded', 'limit_reached', 'rejected')),
  -- HMAC (referral_hash) of the invitee's e-mail (alias normalised), phone and device at the claim: one referral per person.
  invitee_email_hash bytea,
  invitee_phone_hash bytea,
  invitee_device_hash bytea,
  hold_reasons text[] not null default '{}',
  qualifying_order_id uuid,
  claimed_at timestamptz not null default now(),
  qualified_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  constraint referrals_self_check check (referrer_customer_id <> invitee_customer_id),
  foreign key (tenant_id, referral_code_id) references public.referral_codes(tenant_id, id) on delete cascade,
  foreign key (tenant_id, referrer_customer_id) references public.customers(tenant_id, id) on delete cascade,
  foreign key (tenant_id, invitee_customer_id) references public.customers(tenant_id, id) on delete cascade,
  foreign key (tenant_id, qualifying_order_id) references public.orders(tenant_id, id) on delete set null (qualifying_order_id)
);
create unique index referrals_invitee_email_uidx on public.referrals(tenant_id, invitee_email_hash) where invitee_email_hash is not null;
create unique index referrals_invitee_phone_uidx on public.referrals(tenant_id, invitee_phone_hash) where invitee_phone_hash is not null;
create unique index referrals_invitee_device_uidx on public.referrals(tenant_id, invitee_device_hash) where invitee_device_hash is not null;
create index referrals_referrer_idx on public.referrals(tenant_id, referrer_customer_id);
create index referrals_qualifying_order_idx on public.referrals(tenant_id, qualifying_order_id) where qualifying_order_id is not null;
comment on table public.referrals is
  'Who invited whom (one referral per invitee), hold reasons and the qualifying order. pending: waits for the first completed order at or above the minimum.';

create table public.referral_reward_grants (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  referral_id uuid not null,
  recipient text not null check (recipient in ('referrer', 'invitee')),
  customer_id uuid not null,
  promotion_id uuid not null,
  promotion_trigger text not null default 'coupon' check (promotion_trigger = 'coupon'),
  coupon_code_id uuid unique,
  order_id uuid,
  status text not null check (status in ('held', 'active', 'revoked', 'rejected')),
  hold_reasons text[] not null default '{}',
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  revoked_at timestamptz,
  unique (tenant_id, id),
  constraint referral_reward_grants_code_check check ((status = 'active') <= (coupon_code_id is not null)),
  foreign key (tenant_id, referral_id) references public.referrals(tenant_id, id) on delete cascade,
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete cascade,
  foreign key (tenant_id, promotion_id, promotion_trigger) references public.promotions(tenant_id, id, trigger),
  foreign key (tenant_id, coupon_code_id) references public.coupon_codes(tenant_id, id),
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id) on delete set null (order_id)
);
-- Never a double reward: one held or active grant per referral and recipient.
create unique index referral_reward_grants_once_uidx on public.referral_reward_grants(referral_id, recipient) where status in ('held', 'active');
create index referral_reward_grants_customer_idx on public.referral_reward_grants(tenant_id, customer_id, created_at);
comment on table public.referral_reward_grants is
  'Referral rewards: held (waits for approval), active (personal single-use coupon code), revoked (qualifying order cancelled before the code was used), rejected.';

create table public.referral_claim_refusals (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  referral_code_id uuid not null,
  invitee_customer_id uuid not null,
  reason text not null check (reason in ('self_referral', 'already_referred', 'not_new_customer')),
  created_at timestamptz not null default now(),
  unique (invitee_customer_id, referral_code_id),
  foreign key (tenant_id, referral_code_id) references public.referral_codes(tenant_id, id) on delete cascade,
  foreign key (tenant_id, invitee_customer_id) references public.customers(tenant_id, id) on delete cascade
);
create index referral_claim_refusals_tenant_idx on public.referral_claim_refusals(tenant_id, created_at);
comment on table public.referral_claim_refusals is
  'The specific reason of the last refused claim per account and code; the shop answers referral_not_available. Owners and admins only.';

create table public.referral_signals (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  customer_id uuid,
  kind text not null check (kind in ('device', 'connection')),
  hash bytea not null,
  last_seen_at timestamptz not null default now(),
  unique (customer_id, kind, hash),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete set null (customer_id)
);
create index referral_signals_hash_idx on public.referral_signals(tenant_id, kind, hash);
create index referral_signals_seen_idx on public.referral_signals(tenant_id, last_seen_at);
comment on table public.referral_signals is
  'HMAC of devices and connections used with the referral RPCs, kept 90 days (also after the account is deleted) for the referral fraud rules.';

alter table public.referral_settings enable row level security;
alter table public.referral_codes enable row level security;
alter table public.referrals enable row level security;
alter table public.referral_reward_grants enable row level security;
alter table public.referral_claim_refusals enable row level security;
alter table public.referral_signals enable row level security;
revoke all on public.referral_settings, public.referral_codes, public.referrals, public.referral_reward_grants, public.referral_claim_refusals,
  public.referral_signals from public, anon, authenticated;
grant select on public.referral_settings, public.referral_codes, public.referrals, public.referral_reward_grants, public.referral_claim_refusals
  to authenticated;
grant select, insert, update, delete on public.referral_settings, public.referral_codes, public.referrals, public.referral_reward_grants,
  public.referral_claim_refusals, public.referral_signals to service_role;
create policy referral_settings_manager_select on public.referral_settings for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
create policy referral_codes_manager_select on public.referral_codes for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
create policy referrals_manager_select on public.referrals for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
create policy referral_reward_grants_manager_select on public.referral_reward_grants for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
create policy referral_claim_refusals_manager_select on public.referral_claim_refusals for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------
-- p_length random characters without look-alikes (no 0/O, 1/I/L): 31 symbols, ~4.9 bits each.
create function public.referral_random_code(p_length integer) returns text
language sql volatile set search_path = public, pg_temp as $$
  select string_agg(substr('ABCDEFGHJKMNPQRSTUVWXYZ23456789', (get_byte(b, i) % 31) + 1, 1), '' order by i)
  from (select extensions.gen_random_bytes(p_length) b) x, generate_series(0, p_length - 1) i
$$;
revoke all on function public.referral_random_code(integer) from public, anon, authenticated;

-- An e-mail as one mailbox: normalize_contact_email, without a +tag, googlemail as gmail and gmail without dots.
create function public.referral_email_key(p_email text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when l <> '' then l || '@' || d end from (
    select case when d = 'gmail.com' then replace(split_part(l, '+', 1), '.', '') else split_part(l, '+', 1) end l, d
    from (select regexp_replace(e, '@[^@]*$', '') l,
        case when substring(e from '@([^@]*)$') = 'googlemail.com' then 'gmail.com' else substring(e from '@([^@]*)$') end d
      from (select public.normalize_contact_email(p_email) e) x where e is not null) y) z
$$;
revoke all on function public.referral_email_key(text) from public, anon, authenticated;

-- A street address as one place: postal code and the first line in lower case, ß as ss, without spaces and
-- punctuation, "strasse" as "str". null without both.
create function public.referral_address_key(p_line1 text, p_postal_code text) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when nullif(btrim(coalesce(p_line1, '')), '') is not null and nullif(btrim(coalesce(p_postal_code, '')), '') is not null then
    public.normalize_postal_code(p_postal_code) || '|'
      || replace(regexp_replace(replace(lower(p_line1), 'ß', 'ss'), '[^a-z0-9äöü]', '', 'g'), 'strasse', 'str') end
$$;
revoke all on function public.referral_address_key(text, text) from public, anon, authenticated;

-- HMAC of a signal with the platform secret of the abuse protection (rate_limit_secret), scoped to tenant and kind.
create function public.referral_hash(p_tenant_id uuid, p_kind text, p_value text) returns bytea
language sql stable set search_path = public, pg_temp as $$
  select case when p_value is not null then extensions.hmac(convert_to(p_kind || '|' || p_tenant_id::text || '|' || p_value, 'UTF8'),
    (select hmac_key from public.rate_limit_secret), 'sha256') end
$$;
revoke all on function public.referral_hash(uuid, text, text) from public, anon, authenticated;

-- The device id the shop sends (a random id kept on the device): 16 to 200 characters, else ignored.
create function public.referral_device_hash(p_tenant_id uuid, p_device_id text) returns bytea
language sql stable set search_path = public, pg_temp as $$
  select case when length(btrim(coalesce(p_device_id, ''))) between 16 and 200 then public.referral_hash(p_tenant_id, 'device', btrim(p_device_id)) end
$$;
revoke all on function public.referral_device_hash(uuid, text) from public, anon, authenticated;

-- Records the device and the connection (IPv4 address or IPv6 /64 of the API request) of a customer and forgets the
-- tenant's signals older than 90 days.
create function public.referral_note_signals(p_tenant_id uuid, p_customer_id uuid, p_device_id text) returns void
language plpgsql volatile set search_path = public, pg_temp as $$
declare v_device bytea := public.referral_device_hash(p_tenant_id, p_device_id);
  v_connection bytea := public.referral_hash(p_tenant_id, 'connection', public.rate_limit_client_ip()); begin
  delete from public.referral_signals where tenant_id = p_tenant_id and last_seen_at < now() - interval '90 days';
  insert into public.referral_signals(tenant_id, customer_id, kind, hash)
  select p_tenant_id, p_customer_id, k, h from (values ('device', v_device), ('connection', v_connection)) s(k, h) where h is not null
  on conflict (customer_id, kind, hash) do update set last_seen_at = now();
end $$;
revoke all on function public.referral_note_signals(uuid, uuid, text) from public, anon, authenticated;

-- The customer's referral code, created when missing: p_preferred (the legacy customers.referral_code) when it is free
-- and fits, else 8 random characters.
create function public.ensure_referral_code(p_tenant_id uuid, p_customer_id uuid, p_preferred text default null) returns public.referral_codes
language plpgsql volatile set search_path = public, pg_temp as $$
declare v public.referral_codes; v_code text := upper(btrim(coalesce(p_preferred, ''))); begin
  select * into v from public.referral_codes where customer_id = p_customer_id;
  if v.id is not null then return v; end if;
  if v_code !~ '^[A-Z0-9]{4,20}$' then v_code := public.referral_random_code(8); end if;
  for i in 1..5 loop
    begin
      insert into public.referral_codes(tenant_id, customer_id, code) values (p_tenant_id, p_customer_id, v_code)
      on conflict (customer_id) do nothing returning * into v;
      if v.id is null then select * into v from public.referral_codes where customer_id = p_customer_id; end if;
      return v;
    exception when unique_violation then
      v_code := public.referral_random_code(8);
    end;
  end loop;
  raise exception 'could not create a referral code' using errcode = '23505';
end $$;
revoke all on function public.ensure_referral_code(uuid, uuid, text) from public, anon, authenticated;

create function public.customers_referral_code() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.ensure_referral_code(new.tenant_id, new.id, new.referral_code);
  return null;
end $$;
revoke all on function public.customers_referral_code() from public, anon, authenticated;
create trigger customers_referral_code after insert on public.customers
  for each row when (new.auth_user_id is not null) execute function public.customers_referral_code();

-- Backfill: every existing customer account, oldest first, keeps its legacy code where it fits.
do $$ declare c record; begin
  for c in select id, tenant_id, referral_code from public.customers where auth_user_id is not null order by created_at, id loop
    perform public.ensure_referral_code(c.tenant_id, c.id, c.referral_code);
  end loop;
end $$;

-- A new personal single-use code of the reward promotion ('REF-' and 10 random characters).
create function public.referral_issue_code(p_tenant_id uuid, p_promotion_id uuid) returns uuid
language plpgsql volatile set search_path = public, pg_temp as $$
declare v_id uuid; begin
  for i in 1..5 loop
    begin
      insert into public.coupon_codes(tenant_id, promotion_id, code, max_uses, is_referral_reward)
      values (p_tenant_id, p_promotion_id, 'REF-' || public.referral_random_code(10), 1, true) returning id into v_id;
      return v_id;
    exception when unique_violation then null;
    end;
  end loop;
  raise exception 'could not create a reward code' using errcode = '23505';
end $$;
revoke all on function public.referral_issue_code(uuid, uuid) from public, anon, authenticated;

-- Whether an order counts as a use (B2): neither cancelled nor refunded, payment not failed.
create function public.referral_code_redeemed(p_tenant_id uuid, p_coupon_code_id uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select exists (select 1 from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
    where r.tenant_id = p_tenant_id and r.coupon_code_id = p_coupon_code_id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed'))
$$;
revoke all on function public.referral_code_redeemed(uuid, uuid) from public, anon, authenticated;

-- A grant: active with a new code, or held (code at approval) when there are hold reasons.
create function public.referral_grant(p_referral public.referrals, p_recipient text, p_customer_id uuid, p_promotion_id uuid,
  p_order_id uuid, p_hold_reasons text[]) returns uuid
language plpgsql volatile set search_path = public, pg_temp as $$
declare v_id uuid; v_held boolean := cardinality(p_hold_reasons) > 0; begin
  insert into public.referral_reward_grants(tenant_id, referral_id, recipient, customer_id, promotion_id, coupon_code_id, order_id, status, hold_reasons,
    decided_at)
  values (p_referral.tenant_id, p_referral.id, p_recipient, p_customer_id, p_promotion_id,
    case when not v_held then public.referral_issue_code(p_referral.tenant_id, p_promotion_id) end,
    p_order_id, case when v_held then 'held' else 'active' end, p_hold_reasons, case when not v_held then now() end)
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.referral_grant(public.referrals, text, uuid, uuid, uuid, text[]) from public, anon, authenticated;

-- The hook for checks that live elsewhere: the shared eligibility check (E1: disposable e-mail domains, payment-card
-- fingerprints, connection clusters) and a verified mobile number (customer_phone_verified). Returns further hold
-- reasons for the reward of p_referral; p_order_id is the qualifying order, null at the claim. Nothing yet.
create function public.referral_extra_hold_reasons(p_referral public.referrals, p_order_id uuid) returns text[]
language sql stable set search_path = public, pg_temp as $$ select '{}'::text[] $$;
revoke all on function public.referral_extra_hold_reasons(public.referrals, uuid) from public, anon, authenticated;

-- A refused claim: the specific reason for the admin (referral_claim_refusals), one neutral answer for the shop.
create function public.referral_refuse_claim(p_tenant_id uuid, p_code_id uuid, p_invitee_id uuid, p_reason text) returns jsonb
language plpgsql volatile set search_path = public, pg_temp as $$
begin
  insert into public.referral_claim_refusals(tenant_id, referral_code_id, invitee_customer_id, reason)
  values (p_tenant_id, p_code_id, p_invitee_id, p_reason)
  on conflict (invitee_customer_id, referral_code_id) do update set reason = excluded.reason, created_at = now();
  return jsonb_build_object('claimed', false, 'reason', 'referral_not_available');
end $$;
revoke all on function public.referral_refuse_claim(uuid, uuid, uuid, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- claim_referral_v1(tenant, code, device): the signed-in customer registers as invited by the owner of the code.
-- Answer: {"claimed": true, "status", "minOrderCents"} or {"claimed": false, "reason"}: disabled (program off or
-- restaurant inactive), unknown_code, or referral_not_available for every refusal that compares contact data (as B2's
-- coupon_not_available, so the answer does not tell whether a phone or e-mail ordered or was referred). The specific
-- reason goes to referral_claim_refusals: self_referral (same account, e-mail, phone or device as the referrer),
-- already_referred (this account, or its e-mail, phone or device, was already referred; the same code again answers
-- claimed), not_new_customer (an order of this account, e-mail or phone that is not cancelled, refunded or failed).
-- Signed-out: 42501. The invitee reward, if configured, is granted here (held when the claim is suspicious).
-- ---------------------------------------------------------------------------------------------
create function public.claim_referral_v1(p_tenant_id uuid, p_code text, p_device_id text default null) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare s public.referral_settings; v_invitee public.customers; v_referrer public.customers; v_code public.referral_codes;
  v_ref public.referrals; v_email text; v_emails text[]; v_contact_emails text[]; v_referrer_emails text[]; v_phone text; v_referrer_phone text;
  v_device bytea; v_connection bytea; v_holds text[] := '{}'; begin
  if auth.uid() is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  select rs.* into s from public.referral_settings rs join public.tenants t on t.id = rs.tenant_id and t.is_active
  where rs.tenant_id = p_tenant_id and rs.is_enabled;
  if s.tenant_id is null then return jsonb_build_object('claimed', false, 'reason', 'disabled'); end if;
  v_invitee := public.ensure_customer_account(p_tenant_id);
  -- Claims of one account run one after the other.
  perform 1 from public.customers where id = v_invitee.id for update;
  select * into v_code from public.referral_codes where tenant_id = p_tenant_id and code = upper(btrim(coalesce(p_code, ''))) and is_active;
  if v_code.id is null then return jsonb_build_object('claimed', false, 'reason', 'unknown_code'); end if;
  select * into v_referrer from public.customers where id = v_code.customer_id;
  select * into v_ref from public.referrals where invitee_customer_id = v_invitee.id;
  if v_ref.id is not null then
    if v_ref.referrer_customer_id = v_referrer.id then
      return jsonb_build_object('claimed', true, 'status', v_ref.status, 'minOrderCents', s.min_order_cents);
    end if;
    return public.referral_refuse_claim(p_tenant_id, v_code.id, v_invitee.id, 'already_referred');
  end if;

  -- E-mails as mailboxes (referral_email_key) for the person checks, as stored on orders (contact_email_key) for "new".
  select public.referral_email_key(u.email), array_remove(array[public.normalize_contact_email(u.email), public.normalize_contact_email(v_invitee.email)], null)
  into v_email, v_contact_emails from auth.users u where u.id = v_invitee.auth_user_id;
  v_emails := array_remove(array[v_email, public.referral_email_key(v_invitee.email)], null);
  v_referrer_emails := array_remove(array[(select public.referral_email_key(u.email) from auth.users u where u.id = v_referrer.auth_user_id),
    public.referral_email_key(v_referrer.email)], null);
  v_phone := public.normalize_contact_phone(v_invitee.phone);
  v_referrer_phone := public.normalize_contact_phone(v_referrer.phone);
  v_device := public.referral_device_hash(p_tenant_id, p_device_id);
  v_connection := public.referral_hash(p_tenant_id, 'connection', public.rate_limit_client_ip());
  if v_referrer.id = v_invitee.id or v_referrer.auth_user_id = v_invitee.auth_user_id
     or v_emails && v_referrer_emails or v_phone = v_referrer_phone
     or exists (select 1 from public.referral_signals g where g.customer_id = v_referrer.id and g.kind = 'device' and g.hash = v_device) then
    return public.referral_refuse_claim(p_tenant_id, v_code.id, v_invitee.id, 'self_referral');
  end if;
  if exists (select 1 from public.referrals r where r.tenant_id = p_tenant_id
      and (r.invitee_email_hash = public.referral_hash(p_tenant_id, 'email', v_email)
        or r.invitee_phone_hash = public.referral_hash(p_tenant_id, 'phone', v_phone) or r.invitee_device_hash = v_device)) then
    return public.referral_refuse_claim(p_tenant_id, v_code.id, v_invitee.id, 'already_referred');
  end if;
  if exists (select 1 from public.orders o where o.tenant_id = p_tenant_id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')
      and (o.customer_id = v_invitee.id or o.contact_email_key = any(v_contact_emails || v_emails) or o.contact_phone_key = v_phone
        or public.referral_email_key(o.contact_email_key) = any(v_emails))) then
    return public.referral_refuse_claim(p_tenant_id, v_code.id, v_invitee.id, 'not_new_customer');
  end if;

  if exists (select 1 from public.referral_signals g where g.customer_id = v_referrer.id and g.kind = 'connection' and g.hash = v_connection) then
    v_holds := v_holds || 'same_connection'::text;
  end if;
  if exists (select 1 from public.referral_signals g where g.tenant_id = p_tenant_id and g.kind = 'device' and g.hash = v_device
      and g.customer_id is distinct from v_invitee.id) then
    v_holds := v_holds || 'device_seen'::text;
  end if;
  begin
    insert into public.referrals(tenant_id, referral_code_id, referrer_customer_id, invitee_customer_id, invitee_email_hash, invitee_phone_hash,
      invitee_device_hash, hold_reasons)
    values (p_tenant_id, v_code.id, v_referrer.id, v_invitee.id, public.referral_hash(p_tenant_id, 'email', v_email),
      public.referral_hash(p_tenant_id, 'phone', v_phone), v_device, v_holds)
    returning * into v_ref;
  exception when unique_violation then
    return public.referral_refuse_claim(p_tenant_id, v_code.id, v_invitee.id, 'already_referred');
  end;
  update public.customers set referred_by_customer_id = v_referrer.id where id = v_invitee.id and referred_by_customer_id is null;
  perform public.referral_note_signals(p_tenant_id, v_invitee.id, p_device_id);
  if s.invitee_promotion_id is not null then
    perform public.referral_grant(v_ref, 'invitee', v_invitee.id, s.invitee_promotion_id, null,
      v_holds || public.referral_extra_hold_reasons(v_ref, null) || case when s.requires_approval then array['manual_review'] else '{}' end);
  end if;
  return jsonb_build_object('claimed', true, 'status', v_ref.status, 'minOrderCents', s.min_order_cents);
end $$;
revoke all on function public.claim_referral_v1(uuid, text, text) from public, anon;
grant execute on function public.claim_referral_v1(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Order status: the invitee's first order created after the claim that is completed (pickup picked up, delivery
-- delivered, payment neither refunded nor failed) with goods of at least the minimum qualifies once. The referrer gets
-- the reward (held with hold reasons or when every reward needs approval; limit_reached when the brake applies; nothing
-- while the program is off or the referrer's code is switched off). A cancelled, refunded or failed qualifying order
-- revokes a held reward or an active one whose code no order uses, and the referral waits for the next qualifying
-- order; a used reward stays, but its code is switched off so that a use given back by a cancelled order is not
-- redeemable again.
-- ---------------------------------------------------------------------------------------------
create function public.referral_order_completed(p_order public.orders) returns void
language plpgsql volatile set search_path = public, pg_temp as $$
declare v_ref public.referrals; s public.referral_settings; v_holds text[]; v_address text; v_email text := public.referral_email_key(p_order.contact_email_key);
  v_phone text := p_order.contact_phone_key; begin
  select * into v_ref from public.referrals where tenant_id = p_order.tenant_id and invitee_customer_id = p_order.customer_id and status = 'pending' for update;
  if v_ref.id is null or p_order.created_at < v_ref.claimed_at then return; end if;
  select * into s from public.referral_settings where tenant_id = p_order.tenant_id and is_enabled;
  if s.tenant_id is null or p_order.subtotal_cents < s.min_order_cents then return; end if;
  -- The referrer's rewards are decided one after the other (brake).
  perform 1 from public.referral_codes where id = v_ref.referral_code_id and is_active for update;
  if not found then return; end if;
  if s.max_rewards_per_period is not null and (select count(*) from public.referral_reward_grants g
      where g.tenant_id = p_order.tenant_id and g.customer_id = v_ref.referrer_customer_id and g.recipient = 'referrer'
        and g.status in ('held', 'active') and g.created_at > now() - make_interval(days => s.reward_period_days)) >= s.max_rewards_per_period then
    update public.referrals set status = 'limit_reached', qualifying_order_id = p_order.id, qualified_at = now(), updated_at = now() where id = v_ref.id;
    return;
  end if;
  v_holds := v_ref.hold_reasons;
  if p_order.order_type = 'delivery' then
    v_address := public.referral_address_key(p_order.delivery_address ->> 'address_line1', p_order.delivery_address ->> 'postal_code');
  end if;
  if v_address is not null then
    if exists (select 1 from public.customer_addresses a where a.tenant_id = p_order.tenant_id and a.customer_id = v_ref.referrer_customer_id
          and public.referral_address_key(a.address_line1, a.postal_code) = v_address)
       or exists (select 1 from public.orders o where o.tenant_id = p_order.tenant_id and o.customer_id = v_ref.referrer_customer_id
          and o.order_type = 'delivery' and public.referral_address_key(o.delivery_address ->> 'address_line1', o.delivery_address ->> 'postal_code') = v_address) then
      v_holds := v_holds || 'same_address'::text;
    elsif exists (select 1 from public.orders o where o.tenant_id = p_order.tenant_id and o.order_type = 'delivery' and o.created_at < v_ref.claimed_at
          and o.customer_id is distinct from p_order.customer_id
          and public.referral_address_key(o.delivery_address ->> 'address_line1', o.delivery_address ->> 'postal_code') = v_address) then
      v_holds := v_holds || 'address_seen'::text;
    end if;
  end if;
  if v_email is not null or v_phone is not null then
    if exists (select 1 from public.customers c left join auth.users u on u.id = c.auth_user_id where c.id = v_ref.referrer_customer_id
          and (public.normalize_contact_phone(c.phone) = v_phone or public.referral_email_key(c.email) = v_email or public.referral_email_key(u.email) = v_email))
       or exists (select 1 from public.orders o where o.tenant_id = p_order.tenant_id and o.customer_id = v_ref.referrer_customer_id
          and (o.contact_phone_key = v_phone or public.referral_email_key(o.contact_email_key) = v_email)) then
      v_holds := v_holds || 'same_contact'::text;
    elsif exists (select 1 from public.orders o where o.tenant_id = p_order.tenant_id and o.created_at < v_ref.claimed_at
          and o.customer_id is distinct from p_order.customer_id
          and (o.contact_phone_key = v_phone or public.referral_email_key(o.contact_email_key) = v_email)) then
      v_holds := v_holds || 'contact_seen'::text;
    end if;
  end if;
  v_holds := v_holds || public.referral_extra_hold_reasons(v_ref, p_order.id);
  if s.requires_approval then v_holds := v_holds || 'manual_review'::text; end if;
  perform public.referral_grant(v_ref, 'referrer', v_ref.referrer_customer_id, s.referrer_promotion_id, p_order.id, v_holds);
  update public.referrals set status = case when cardinality(v_holds) > 0 then 'held' else 'rewarded' end, qualifying_order_id = p_order.id,
    qualified_at = now(), updated_at = now() where id = v_ref.id;
end $$;
revoke all on function public.referral_order_completed(public.orders) from public, anon, authenticated;

create function public.referral_order_voided(p_order public.orders) returns void
language plpgsql volatile set search_path = public, pg_temp as $$
declare v_ref public.referrals; g public.referral_reward_grants; begin
  select * into v_ref from public.referrals where tenant_id = p_order.tenant_id and qualifying_order_id = p_order.id
    and status in ('held', 'rewarded', 'limit_reached') for update;
  if v_ref.id is null then return; end if;
  select * into g from public.referral_reward_grants where referral_id = v_ref.id and recipient = 'referrer' and status in ('held', 'active') for update;
  if g.id is not null and g.coupon_code_id is not null then
    -- An order that redeems the code waits here (the order RPC locks a code with max_uses), or is seen below.
    perform 1 from public.coupon_codes where id = g.coupon_code_id for update;
    update public.coupon_codes set is_active = false where id = g.coupon_code_id;
    if public.referral_code_redeemed(g.tenant_id, g.coupon_code_id) then return; end if;
  end if;
  if g.id is not null then
    update public.referral_reward_grants set status = 'revoked', revoked_at = now() where id = g.id;
  end if;
  update public.referrals set status = 'pending', qualifying_order_id = null, qualified_at = null, updated_at = now() where id = v_ref.id;
end $$;
revoke all on function public.referral_order_voided(public.orders) from public, anon, authenticated;

create function public.referral_order_status_changed() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_done_old boolean; v_done_new boolean; begin
  v_done_old := (old.status = 'delivered' or (old.order_type = 'pickup' and old.status = 'picked_up')) and old.payment_status not in ('refunded', 'failed');
  v_done_new := (new.status = 'delivered' or (new.order_type = 'pickup' and new.status = 'picked_up')) and new.payment_status not in ('refunded', 'failed');
  if v_done_new and not v_done_old then
    perform public.referral_order_completed(new);
  elsif (new.status = 'cancelled' or new.payment_status in ('refunded', 'failed'))
        and not (old.status = 'cancelled' or old.payment_status in ('refunded', 'failed')) then
    perform public.referral_order_voided(new);
  end if;
  return null;
end $$;
revoke all on function public.referral_order_status_changed() from public, anon, authenticated;
create trigger orders_referral_status after update of status, payment_status on public.orders
  for each row when (new.customer_id is not null) execute function public.referral_order_status_changed();

-- ---------------------------------------------------------------------------------------------
-- A reward code is personal: only its customer account can redeem it. The order RPC writes the redemption with the
-- order's account, so another account or a guest gets the order refused like any coupon that does not apply.
-- ---------------------------------------------------------------------------------------------
create function public.guard_referral_code_redemption() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if exists (select 1 from public.referral_reward_grants g where g.coupon_code_id = new.coupon_code_id
      and g.customer_id is distinct from new.customer_id) then
    raise exception 'Coupon code does not apply' using errcode = '22023', hint = 'coupon_not_available';
  end if;
  return new;
end $$;
revoke all on function public.guard_referral_code_redemption() from public, anon, authenticated;
create trigger promotion_redemptions_referral_code before insert on public.promotion_redemptions
  for each row when (new.coupon_code_id is not null) execute function public.guard_referral_code_redemption();

-- A deleted reward (with the account of the referrer or the invitee) takes its code along: deleted when no order used
-- it, else switched off, so it never becomes a code anyone can redeem.
create function public.referral_reward_grant_deleted() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  delete from public.coupon_codes c where c.id = old.coupon_code_id
    and not exists (select 1 from public.promotion_redemptions r where r.tenant_id = c.tenant_id and r.coupon_code_id = c.id);
  update public.coupon_codes set is_active = false where id = old.coupon_code_id and is_active;
  return null;
end $$;
revoke all on function public.referral_reward_grant_deleted() from public, anon, authenticated;
create trigger referral_reward_grants_code after delete on public.referral_reward_grants
  for each row when (old.coupon_code_id is not null) execute function public.referral_reward_grant_deleted();

-- ---------------------------------------------------------------------------------------------
-- Shop: get_my_referral_v1(tenant, device). Guests and customers. {"enabled", "signedIn", "minOrderCents",
-- "referrerReward", "inviteeReward" ({"label", "type", "percent", "amountCents"} or null)}; signed in and enabled also
-- {"code", "codeActive", "stats": {"invited", "pending", "rewarded", "held"}, "rewards": [{"id", "recipient", "code"
-- (null while held), "label", "status" (held | available | redeemed | unavailable | revoked | rejected), "createdAt"}],
-- "referredBy": {"status", "claimedAt"} or null}. Creates the customer account and its code when missing and records
-- the device and connection (fraud rules). No names or contact data of other customers. The link is built by the shop.
-- ---------------------------------------------------------------------------------------------
create function public.referral_reward_info(p_promotion_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('label', p.public_label, 'type', p.type, 'percent', p.percent, 'amountCents', p.amount_cents)
  from public.promotions p where p.id = p_promotion_id
$$;
revoke all on function public.referral_reward_info(uuid) from public, anon, authenticated;

create function public.get_my_referral_v1(p_tenant_id uuid, p_device_id text default null) returns jsonb
language plpgsql volatile security definer set search_path = public, pg_temp as $$
declare s public.referral_settings; v_customer public.customers; v_code public.referral_codes; v_base jsonb; begin
  select rs.* into s from public.referral_settings rs join public.tenants t on t.id = rs.tenant_id and t.is_active
  where rs.tenant_id = p_tenant_id and rs.is_enabled;
  v_base := jsonb_build_object('enabled', s.tenant_id is not null, 'signedIn', auth.uid() is not null, 'minOrderCents', s.min_order_cents,
    'referrerReward', public.referral_reward_info(s.referrer_promotion_id), 'inviteeReward', public.referral_reward_info(s.invitee_promotion_id));
  if s.tenant_id is null or auth.uid() is null then return v_base; end if;
  v_customer := public.ensure_customer_account(p_tenant_id);
  v_code := public.ensure_referral_code(p_tenant_id, v_customer.id, v_customer.referral_code);
  perform public.referral_note_signals(p_tenant_id, v_customer.id, p_device_id);
  return v_base || jsonb_build_object('code', v_code.code, 'codeActive', v_code.is_active,
    'stats', (select jsonb_build_object('invited', count(*), 'pending', count(*) filter (where r.status = 'pending'),
        'rewarded', count(*) filter (where r.status = 'rewarded'), 'held', count(*) filter (where r.status = 'held'))
      from public.referrals r where r.referrer_customer_id = v_customer.id),
    'rewards', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'recipient', g.recipient,
        'code', case when g.status = 'active' then c.code end, 'label', p.public_label,
        'status', case when g.status <> 'active' then g.status when public.referral_code_redeemed(g.tenant_id, g.coupon_code_id) then 'redeemed'
          when c.is_active and p.is_active and (p.ends_at is null or p.ends_at > now()) then 'available' else 'unavailable' end,
        'createdAt', g.created_at) order by g.created_at desc, g.id)
      from public.referral_reward_grants g join public.promotions p on p.id = g.promotion_id
      left join public.coupon_codes c on c.id = g.coupon_code_id
      where g.customer_id = v_customer.id), '[]'::jsonb),
    'referredBy', (select jsonb_build_object('status', r.status, 'claimedAt', r.claimed_at) from public.referrals r where r.invitee_customer_id = v_customer.id));
end $$;
revoke all on function public.get_my_referral_v1(uuid, text) from public;
grant execute on function public.get_my_referral_v1(uuid, text) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Admin (owners and admins; admin UI, API and AI use the same audited calls)
-- ---------------------------------------------------------------------------------------------
create function public.referral_settings_snapshot(p_tenant_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('isEnabled', coalesce(s.is_enabled, false), 'minOrderCents', coalesce(s.min_order_cents, 0),
    'referrerPromotionId', s.referrer_promotion_id, 'inviteePromotionId', s.invitee_promotion_id,
    'maxRewardsPerPeriod', case when s.tenant_id is null then 5 else s.max_rewards_per_period end,
    'rewardPeriodDays', coalesce(s.reward_period_days, 30), 'requiresApproval', coalesce(s.requires_approval, false))
  from (select 1) x left join public.referral_settings s on s.tenant_id = p_tenant_id
$$;
revoke all on function public.referral_settings_snapshot(uuid) from public, anon, authenticated;

-- get_referral_program_v1(tenant): {"canEdit", "settings" (snapshot, defaults without a row), "stats": {"codes",
-- "referrals", "pending", "held", "rewarded", "limitReached", "rejected", "rewardsActive", "rewardsRedeemed",
-- "rewardsHeld", "rewardsRevoked"}}.
create function public.get_referral_program_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return jsonb_build_object('canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'),
    'settings', public.referral_settings_snapshot(p_tenant_id),
    'stats', (select jsonb_build_object('codes', (select count(*) from public.referral_codes where tenant_id = p_tenant_id),
        'referrals', count(*), 'pending', count(*) filter (where r.status = 'pending'), 'held', count(*) filter (where r.status = 'held'),
        'rewarded', count(*) filter (where r.status = 'rewarded'), 'limitReached', count(*) filter (where r.status = 'limit_reached'),
        'rejected', count(*) filter (where r.status = 'rejected')) from public.referrals r where r.tenant_id = p_tenant_id)
      || (select jsonb_build_object('rewardsActive', count(*) filter (where g.status = 'active' and not public.referral_code_redeemed(g.tenant_id, g.coupon_code_id)),
        'rewardsRedeemed', count(*) filter (where g.status = 'active' and public.referral_code_redeemed(g.tenant_id, g.coupon_code_id)),
        'rewardsHeld', count(*) filter (where g.status = 'held'), 'rewardsRevoked', count(*) filter (where g.status = 'revoked'))
        from public.referral_reward_grants g where g.tenant_id = p_tenant_id));
end $$;
revoke all on function public.get_referral_program_v1(uuid) from public, anon;
grant execute on function public.get_referral_program_v1(uuid) to authenticated;

-- save_referral_settings_v1(tenant, settings, source): {"isEnabled", "minOrderCents", "referrerPromotionId",
-- "inviteePromotionId" (null = no invitee reward), "maxRewardsPerPeriod" (null = no brake), "rewardPeriodDays",
-- "requiresApproval"}, all keys required. Rewards are coupon promotions of the tenant; on needs a referrer reward.
-- Refusals: 'invalid referral settings', 'unknown promotion', 'not a coupon promotion' (22023), role 42501. Audited as
-- referral_settings.updated when something changed. Returns get_referral_program_v1.
create function public.save_referral_settings_v1(p_tenant_id uuid, p_settings jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; j jsonb := p_settings; v_referrer uuid; v_invitee uuid; v_min numeric; v_max numeric; v_days numeric;
  v_before jsonb; v_after jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if j is null or jsonb_typeof(j) <> 'object'
     or (select count(*) from jsonb_object_keys(j) k where k in ('isEnabled','minOrderCents','referrerPromotionId','inviteePromotionId',
       'maxRewardsPerPeriod','rewardPeriodDays','requiresApproval')) <> 7
     or exists (select 1 from jsonb_object_keys(j) k where k not in ('isEnabled','minOrderCents','referrerPromotionId','inviteePromotionId',
       'maxRewardsPerPeriod','rewardPeriodDays','requiresApproval'))
     or jsonb_typeof(j -> 'isEnabled') <> 'boolean' or jsonb_typeof(j -> 'requiresApproval') <> 'boolean'
     or jsonb_typeof(j -> 'minOrderCents') <> 'number' or jsonb_typeof(j -> 'rewardPeriodDays') <> 'number'
     or jsonb_typeof(j -> 'maxRewardsPerPeriod') not in ('number', 'null')
     or jsonb_typeof(j -> 'referrerPromotionId') not in ('string', 'null') or jsonb_typeof(j -> 'inviteePromotionId') not in ('string', 'null') then
    raise exception 'invalid referral settings' using errcode = '22023';
  end if;
  begin
    v_referrer := (j ->> 'referrerPromotionId')::uuid;
    v_invitee := (j ->> 'inviteePromotionId')::uuid;
  exception when invalid_text_representation then
    raise exception 'invalid referral settings' using errcode = '22023';
  end;
  v_min := (j ->> 'minOrderCents')::numeric; v_max := (j ->> 'maxRewardsPerPeriod')::numeric; v_days := (j ->> 'rewardPeriodDays')::numeric;
  if v_min <> trunc(v_min) or v_min not between 0 and 10000000 or v_days <> trunc(v_days) or v_days not between 1 and 365
     or (v_max is not null and (v_max <> trunc(v_max) or v_max not between 1 and 1000))
     or ((j ->> 'isEnabled')::boolean and v_referrer is null) then
    raise exception 'invalid referral settings' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(array[v_referrer, v_invitee]) x(id) where id is not null
      and not exists (select 1 from public.promotions p where p.tenant_id = p_tenant_id and p.id = x.id)) then
    raise exception 'unknown promotion' using errcode = '22023';
  end if;
  if exists (select 1 from public.promotions p where p.tenant_id = p_tenant_id and p.id in (v_referrer, v_invitee) and p.trigger <> 'coupon') then
    raise exception 'not a coupon promotion' using errcode = '22023';
  end if;
  perform 1 from public.tenants where id = p_tenant_id for update;
  v_before := public.referral_settings_snapshot(p_tenant_id);
  insert into public.referral_settings(tenant_id, is_enabled, min_order_cents, referrer_promotion_id, invitee_promotion_id, max_rewards_per_period,
    reward_period_days, requires_approval, updated_at)
  values (p_tenant_id, (j ->> 'isEnabled')::boolean, v_min, v_referrer, v_invitee, v_max, v_days, (j ->> 'requiresApproval')::boolean, now())
  on conflict (tenant_id) do update set is_enabled = excluded.is_enabled, min_order_cents = excluded.min_order_cents,
    referrer_promotion_id = excluded.referrer_promotion_id, invitee_promotion_id = excluded.invitee_promotion_id,
    max_rewards_per_period = excluded.max_rewards_per_period, reward_period_days = excluded.reward_period_days,
    requires_approval = excluded.requires_approval, updated_at = now();
  v_after := public.referral_settings_snapshot(p_tenant_id);
  if v_after is distinct from v_before then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'referral_settings.updated', p_tenant_id::text, v_before, v_after);
  end if;
  return public.get_referral_program_v1(p_tenant_id);
end $$;
revoke all on function public.save_referral_settings_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.save_referral_settings_v1(uuid, jsonb, text) to authenticated;

-- list_referrals_v1(tenant, status or null, limit 1..200, offset): newest first: {"referrals": [{"id", "claimedAt",
-- "status", "holdReasons", "qualifiedAt", "referrer": {"customerId", "name", "code"}, "invitee": {"customerId", "name"},
-- "qualifyingOrder": {"id", "orderNumber", "status", "paymentStatus", "subtotalCents"} or null, "rewards": [{"id",
-- "recipient", "status", "holdReasons", "code", "label", "redeemed", "createdAt", "decidedAt", "revokedAt"}]}],
-- "hasMore"}. Names only, no contact data.
create function public.list_referrals_v1(p_tenant_id uuid, p_status text default null, p_limit integer default 50, p_offset integer default 0)
returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_rows jsonb; begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 200 or p_offset is null or p_offset not between 0 and 1000000
     or (p_status is not null and p_status not in ('pending', 'held', 'rewarded', 'limit_reached', 'rejected')) then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(x.row order by x.n), '[]'::jsonb) into v_rows from (
    select row_number() over (order by r.claimed_at desc, r.id) n, jsonb_build_object('id', r.id, 'claimedAt', r.claimed_at, 'status', r.status,
      'holdReasons', to_jsonb(r.hold_reasons), 'qualifiedAt', r.qualified_at,
      'referrer', jsonb_build_object('customerId', rc.customer_id, 'name', ref.name, 'code', rc.code),
      'invitee', jsonb_build_object('customerId', inv.id, 'name', inv.name),
      'qualifyingOrder', case when o.id is not null then jsonb_build_object('id', o.id, 'orderNumber', o.order_number, 'status', o.status,
        'paymentStatus', o.payment_status, 'subtotalCents', o.subtotal_cents) end,
      'rewards', coalesce((select jsonb_agg(jsonb_build_object('id', g.id, 'recipient', g.recipient, 'status', g.status,
          'holdReasons', to_jsonb(g.hold_reasons), 'code', c.code, 'label', p.public_label,
          'redeemed', g.coupon_code_id is not null and public.referral_code_redeemed(g.tenant_id, g.coupon_code_id),
          'createdAt', g.created_at, 'decidedAt', g.decided_at, 'revokedAt', g.revoked_at) order by g.created_at, g.id)
        from public.referral_reward_grants g join public.promotions p on p.id = g.promotion_id
        left join public.coupon_codes c on c.id = g.coupon_code_id where g.referral_id = r.id), '[]'::jsonb)) row
    from public.referrals r
    join public.referral_codes rc on rc.id = r.referral_code_id
    join public.customers ref on ref.id = r.referrer_customer_id
    join public.customers inv on inv.id = r.invitee_customer_id
    left join public.orders o on o.id = r.qualifying_order_id
    where r.tenant_id = p_tenant_id and (p_status is null or r.status = p_status)
    order by r.claimed_at desc, r.id limit p_limit + 1 offset p_offset) x;
  return jsonb_build_object('referrals', coalesce((select jsonb_agg(value order by n) from jsonb_array_elements(v_rows) with ordinality e(value, n)
      where n <= p_limit), '[]'::jsonb), 'hasMore', jsonb_array_length(v_rows) > p_limit);
end $$;
revoke all on function public.list_referrals_v1(uuid, text, integer, integer) from public, anon;
grant execute on function public.list_referrals_v1(uuid, text, integer, integer) to authenticated;

-- list_referral_refusals_v1(tenant, limit 1..200, offset): refused claims, newest first: {"refusals": [{"id",
-- "createdAt", "reason" (self_referral | already_referred | not_new_customer), "referrer": {"customerId", "name",
-- "code"}, "invitee": {"customerId", "name"}}], "hasMore"}. Names only, no contact data.
create function public.list_referral_refusals_v1(p_tenant_id uuid, p_limit integer default 50, p_offset integer default 0) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_rows jsonb; begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  if p_limit is null or p_limit not between 1 and 200 or p_offset is null or p_offset not between 0 and 1000000 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  select coalesce(jsonb_agg(x.row order by x.n), '[]'::jsonb) into v_rows from (
    select row_number() over (order by f.created_at desc, f.id) n, jsonb_build_object('id', f.id, 'createdAt', f.created_at, 'reason', f.reason,
      'referrer', jsonb_build_object('customerId', rc.customer_id, 'name', ref.name, 'code', rc.code),
      'invitee', jsonb_build_object('customerId', inv.id, 'name', inv.name)) row
    from public.referral_claim_refusals f
    join public.referral_codes rc on rc.id = f.referral_code_id
    join public.customers ref on ref.id = rc.customer_id
    join public.customers inv on inv.id = f.invitee_customer_id
    where f.tenant_id = p_tenant_id
    order by f.created_at desc, f.id limit p_limit + 1 offset p_offset) x;
  return jsonb_build_object('refusals', coalesce((select jsonb_agg(value order by n) from jsonb_array_elements(v_rows) with ordinality e(value, n)
      where n <= p_limit), '[]'::jsonb), 'hasMore', jsonb_array_length(v_rows) > p_limit);
end $$;
revoke all on function public.list_referral_refusals_v1(uuid, integer, integer) from public, anon;
grant execute on function public.list_referral_refusals_v1(uuid, integer, integer) to authenticated;

-- review_referral_reward_v1(tenant, grant, approve, source): decides a held reward. Approved: it gets its code
-- (active) and a referrer's referral is rewarded. Rejected: the reward is rejected, a referrer's referral too (no later
-- reward). Refusals: 'reward not held' (22023), 'reward not found' (P0002), role 42501. Audited as
-- referral_reward.approved / referral_reward.rejected. Returns {"rewardId", "status"}.
create function public.review_referral_reward_v1(p_tenant_id uuid, p_grant_id uuid, p_approve boolean, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; g public.referral_reward_grants; v_status text; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_approve is null then raise exception 'invalid review' using errcode = '22023'; end if;
  select * into g from public.referral_reward_grants where id = p_grant_id and tenant_id = p_tenant_id;
  if g.id is null then raise exception 'reward not found' using errcode = 'P0002'; end if;
  -- Same lock order as the order trigger: referral, then grant.
  perform 1 from public.referrals where id = g.referral_id for update;
  select * into g from public.referral_reward_grants where id = p_grant_id for update;
  if g.status <> 'held' then raise exception 'reward not held' using errcode = '22023'; end if;
  if p_approve then
    update public.referral_reward_grants set status = 'active', coupon_code_id = public.referral_issue_code(g.tenant_id, g.promotion_id),
      decided_at = now() where id = g.id;
    if g.recipient = 'referrer' then
      update public.referrals set status = 'rewarded', updated_at = now() where id = g.referral_id;
    end if;
  else
    update public.referral_reward_grants set status = 'rejected', decided_at = now() where id = g.id;
    if g.recipient = 'referrer' then
      update public.referrals set status = 'rejected', updated_at = now() where id = g.referral_id;
    end if;
  end if;
  v_status := case when p_approve then 'active' else 'rejected' end;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, case when p_approve then 'referral_reward.approved' else 'referral_reward.rejected' end,
    g.id::text, jsonb_build_object('status', 'held', 'holdReasons', to_jsonb(g.hold_reasons)), jsonb_build_object('status', v_status));
  return jsonb_build_object('rewardId', g.id, 'status', v_status);
end $$;
revoke all on function public.review_referral_reward_v1(uuid, uuid, boolean, text) from public, anon;
grant execute on function public.review_referral_reward_v1(uuid, uuid, boolean, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Coupon admin (202610231801) and reward codes: the referral program owns them. get_promotions_v1 lists only the
-- other codes (same answer shape) and a promotion the program uses is not deletable; save_coupon_code_v1 and
-- delete_coupon_code_v1 do not find a reward code, and the 1000-code limit counts the other codes only;
-- delete_promotion_v1 refuses a promotion the referral settings or a reward use ('promotion in use'). Otherwise as in
-- 202610231801.
-- ---------------------------------------------------------------------------------------------
create function public.is_referral_reward_code(p_code_id uuid) returns boolean
language sql stable set search_path = public, pg_temp as $$
  select exists (select 1 from public.coupon_codes c where c.id = p_code_id and c.is_referral_reward)
$$;
revoke all on function public.is_referral_reward_code(uuid) from public, anon, authenticated;

create or replace function public.get_promotions_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return jsonb_build_object('canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'),
    'promotions', coalesce((
      select jsonb_agg(public.promotion_snapshot(p.id) || jsonb_build_object('id', p.id, 'createdAt', p.created_at,
          'updatedAt', p.updated_at, 'uses', u.uses, 'discountCents', u.discount_cents,
          'deletable', not exists (select 1 from public.promotion_redemptions r where r.tenant_id = p.tenant_id and r.promotion_id = p.id)
            and not exists (select 1 from public.referral_settings s where s.tenant_id = p.tenant_id and p.id in (s.referrer_promotion_id, s.invitee_promotion_id))
            and not exists (select 1 from public.referral_reward_grants g where g.tenant_id = p.tenant_id and g.promotion_id = p.id),
          'codes', coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'code', c.code, 'maxUses', c.max_uses,
              'isActive', c.is_active, 'createdAt', c.created_at,
              'deletable', not exists (select 1 from public.promotion_redemptions r where r.tenant_id = c.tenant_id and r.coupon_code_id = c.id),
              'uses', (select count(*) from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
                where r.tenant_id = c.tenant_id and r.coupon_code_id = c.id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')))
            order by c.created_at, c.code) from public.coupon_codes c where c.tenant_id = p.tenant_id and c.promotion_id = p.id
              and not public.is_referral_reward_code(c.id)), '[]'::jsonb))
        order by p.created_at desc, p.id)
      from public.promotions p
      cross join lateral (select count(*) uses, coalesce(sum(r.discount_cents + r.delivery_discount_cents), 0) discount_cents
        from public.promotion_redemptions r join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
        where r.tenant_id = p.tenant_id and r.promotion_id = p.id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')) u
      where p.tenant_id = p_tenant_id), '[]'::jsonb));
end $$;

create or replace function public.delete_promotion_v1(p_tenant_id uuid, p_promotion_id uuid, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_before jsonb;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  perform 1 from public.promotions where id = p_promotion_id and tenant_id = p_tenant_id for update;
  if not found then raise exception 'promotion not found' using errcode = 'P0002'; end if;
  if exists (select 1 from public.promotion_redemptions where tenant_id = p_tenant_id and promotion_id = p_promotion_id)
     or exists (select 1 from public.referral_settings s where s.tenant_id = p_tenant_id and p_promotion_id in (s.referrer_promotion_id, s.invitee_promotion_id))
     or exists (select 1 from public.referral_reward_grants g where g.tenant_id = p_tenant_id and g.promotion_id = p_promotion_id) then
    raise exception 'promotion in use' using errcode = '23503';
  end if;
  v_before := public.promotion_snapshot(p_promotion_id) || jsonb_build_object('codes', coalesce((select jsonb_agg(code order by code)
    from public.coupon_codes where tenant_id = p_tenant_id and promotion_id = p_promotion_id), '[]'::jsonb));
  delete from public.promotions where id = p_promotion_id;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'promotion.deleted', p_promotion_id::text, v_before, null);
  return public.get_promotions_v1(p_tenant_id);
end $$;

create or replace function public.save_coupon_code_v1(p_tenant_id uuid, p_code jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_id uuid; v_promotion uuid; v_code text; v_max numeric; v_before jsonb; v_after jsonb; v_row public.coupon_codes;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_code is null or jsonb_typeof(p_code) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_code) k where k not in ('id','promotionId','code','maxUses','isActive'))
     or coalesce(jsonb_typeof(p_code -> 'id'), 'null') not in ('null','string')
     or coalesce(jsonb_typeof(p_code -> 'promotionId'), 'null') not in ('null','string')
     or jsonb_typeof(p_code -> 'code') is distinct from 'string'
     or coalesce(jsonb_typeof(p_code -> 'maxUses'), 'null') not in ('null','number')
     or jsonb_typeof(p_code -> 'isActive') is distinct from 'boolean' then
    raise exception 'invalid coupon code' using errcode = '22023';
  end if;
  begin
    v_id := (p_code ->> 'id')::uuid;
    v_promotion := (p_code ->> 'promotionId')::uuid;
  exception when invalid_text_representation then
    raise exception 'invalid coupon code' using errcode = '22023';
  end;
  v_code := public.normalize_coupon_code(p_code ->> 'code');
  v_max := (p_code ->> 'maxUses')::numeric;
  if v_code is null or v_code !~ '^[A-Z0-9][A-Z0-9_-]{2,39}$'
     or (v_max is not null and (v_max <> trunc(v_max) or v_max not between 1 and 10000000))
     or (v_id is null and v_promotion is null) then
    raise exception 'invalid coupon code' using errcode = '22023';
  end if;
  -- Serializes the code writes of a tenant (code limit, unique codes).
  perform 1 from public.tenants where id = p_tenant_id for update;
  if v_id is not null then
    select * into v_row from public.coupon_codes where id = v_id and tenant_id = p_tenant_id for update;
    if v_row.id is null or (v_promotion is not null and v_promotion <> v_row.promotion_id) or public.is_referral_reward_code(v_id) then
      raise exception 'coupon code not found' using errcode = 'P0002';
    end if;
    v_promotion := v_row.promotion_id;
  end if;
  perform 1 from public.promotions where id = v_promotion and tenant_id = p_tenant_id;
  if not found then raise exception 'promotion not found' using errcode = 'P0002'; end if;
  if not exists (select 1 from public.promotions where id = v_promotion and tenant_id = p_tenant_id and trigger = 'coupon') then
    raise exception 'not a coupon promotion' using errcode = '22023';
  end if;
  if exists (select 1 from public.coupon_codes where tenant_id = p_tenant_id and code = v_code and id is distinct from v_id) then
    raise exception 'coupon code taken' using errcode = '23505';
  end if;
  if v_id is not null then
    if v_code <> v_row.code and exists (select 1 from public.promotion_redemptions where tenant_id = p_tenant_id and coupon_code_id = v_id) then
      raise exception 'coupon code in use' using errcode = '23503';
    end if;
    v_before := public.coupon_code_snapshot(v_id);
    update public.coupon_codes set code = v_code, max_uses = v_max, is_active = (p_code ->> 'isActive')::boolean where id = v_id;
  else
    if (select count(*) from public.coupon_codes c where c.tenant_id = p_tenant_id and not public.is_referral_reward_code(c.id)) >= 1000 then
      raise exception 'too many coupon codes' using errcode = '23514';
    end if;
    insert into public.coupon_codes(tenant_id, promotion_id, code, max_uses, is_active)
    values (p_tenant_id, v_promotion, v_code, v_max, (p_code ->> 'isActive')::boolean)
    returning id into v_id;
  end if;
  v_after := public.coupon_code_snapshot(v_id);
  if v_after is distinct from v_before then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source,
      case when v_before is null then 'coupon_code.created' else 'coupon_code.updated' end, v_id::text, v_before, v_after);
  end if;
  return public.get_promotions_v1(p_tenant_id) || jsonb_build_object('savedId', v_id);
end $$;

create or replace function public.delete_coupon_code_v1(p_tenant_id uuid, p_code_id uuid, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_before jsonb;
begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  perform 1 from public.coupon_codes where id = p_code_id and tenant_id = p_tenant_id for update;
  if not found or public.is_referral_reward_code(p_code_id) then raise exception 'coupon code not found' using errcode = 'P0002'; end if;
  if exists (select 1 from public.promotion_redemptions where tenant_id = p_tenant_id and coupon_code_id = p_code_id) then
    raise exception 'coupon code in use' using errcode = '23503';
  end if;
  v_before := public.coupon_code_snapshot(p_code_id);
  delete from public.coupon_codes where id = p_code_id;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'coupon_code.deleted', p_code_id::text, v_before, null);
  return public.get_promotions_v1(p_tenant_id);
end $$;
