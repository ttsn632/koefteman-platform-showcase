-- Abuse protection (docs/MISSBRAUCHSSCHUTZ.md): rate limits for the public order RPC, the checkout start and the
-- invitation endpoints, and expiry of unpaid online orders that never finished their payment.
-- * One Postgres limiter for every path. create_public_order_secure_v1 is called by the browser through PostgREST,
--   so its limit runs inside the RPC where no client can skip it. The Workers (checkout start, invitations) call
--   consume_rate_limit_v1 with the client address Cloudflare gives them.
-- * Fixed windows per rule. A rule is (action, subject, max_hits, window_seconds); subject 'ip' counts per client
--   network (IPv4 address, IPv6 /64). Platform defaults have tenant_id null; a tenant's own rules for an
--   (action, subject) replace the defaults for that pair. Tenant-scoped actions
--   (order_create) are tenant data, editable by owners and admins through the audited RPCs below; the other
--   actions are platform-wide and set by the platform operator (SQL).
-- * No personal data is stored: counters hold an HMAC of the value with a key that never leaves the database,
--   denials are counted per tenant, action, subject and hour without the address.
-- * Only API requests are limited. PostgREST sets request.headers on every request; a direct database session
--   (migrations, SQL editor, tests) has none and is never counted.

-- Marks an online order the expiry below cancelled (no personal data).
alter table public.orders add column payment_expired_at timestamptz;
comment on column public.orders.payment_expired_at is
  'Set when expire_unpaid_online_orders_v1 cancelled this online order because its payment was never completed.';

-- ---------------------------------------------------------------------------------------------
-- Rules, counters, denials
-- ---------------------------------------------------------------------------------------------
create table public.rate_limit_rules (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid references public.tenants(id) on delete cascade,
  action text not null check (action in ('order_create','checkout_start','invitation_preview','invitation_accept')),
  subject text not null check (subject = 'ip'),
  max_hits integer not null check (max_hits between 1 and 100000),
  window_seconds integer not null check (window_seconds between 60 and 86400),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  -- Tenant rules exist only for tenant-scoped actions.
  check (tenant_id is null or action = 'order_create'),
  unique nulls not distinct (tenant_id, action, subject, window_seconds)
);
alter table public.rate_limit_rules enable row level security;
revoke all on public.rate_limit_rules from public, anon, authenticated;
comment on table public.rate_limit_rules is
  'Rate limits per action and subject. tenant_id null: platform default; tenant rows replace the default for that action and subject.';

-- Defaults: several orders from one household, office or mobile network stay possible, bulk ordering does not.
insert into public.rate_limit_rules(tenant_id, action, subject, max_hits, window_seconds) values
  (null, 'order_create', 'ip', 15, 600),
  (null, 'order_create', 'ip', 60, 86400),
  (null, 'checkout_start', 'ip', 30, 600),
  (null, 'invitation_preview', 'ip', 30, 600),
  (null, 'invitation_accept', 'ip', 10, 600);

create table public.rate_limit_counters (
  bucket bytea not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  expires_at timestamptz not null,
  primary key (bucket, window_start)
);
create index rate_limit_counters_expires_idx on public.rate_limit_counters(expires_at);
alter table public.rate_limit_counters enable row level security;
revoke all on public.rate_limit_counters from public, anon, authenticated;
comment on table public.rate_limit_counters is
  'Hits per rate-limit bucket and window. bucket is an HMAC of action, tenant, subject, window and value; no address is stored.';

create table public.rate_limit_denials (
  tenant_id uuid references public.tenants(id) on delete cascade,
  action text not null,
  subject text not null,
  hour timestamptz not null,
  denied integer not null default 0,
  unique nulls not distinct (tenant_id, action, subject, hour)
);
create index rate_limit_denials_hour_idx on public.rate_limit_denials(hour);
alter table public.rate_limit_denials enable row level security;
revoke all on public.rate_limit_denials from public, anon, authenticated;
comment on table public.rate_limit_denials is
  'Refused requests per tenant (null: platform-wide action), action, subject and hour. No personal data.';

-- The HMAC key. Generated here, never returned by any function; a key known outside would let someone test
-- whether a given address appears in the counters.
create table public.rate_limit_secret (
  id boolean primary key default true check (id),
  hmac_key bytea not null
);
alter table public.rate_limit_secret enable row level security;
revoke all on public.rate_limit_secret from public, anon, authenticated;
insert into public.rate_limit_secret(hmac_key) values (extensions.gen_random_bytes(32));

-- ---------------------------------------------------------------------------------------------
-- Request context
-- ---------------------------------------------------------------------------------------------
-- The PostgREST request headers, or null outside an API request.
create function public.rate_limit_request_headers() returns jsonb
language plpgsql stable set search_path = public, pg_temp as $$
declare v text; begin
  v := nullif(current_setting('request.headers', true), '');
  if v is null then return null; end if;
  return v::jsonb;
exception when others then return null;
end $$;
revoke all on function public.rate_limit_request_headers() from public, anon, authenticated;

-- The client network a rate limit counts: the IPv4 address or the IPv6 /64 (one connection usually holds a whole
-- /64). Null for anything that is not an address.
create function public.rate_limit_network(p_value text) returns text
language plpgsql immutable set search_path = public, pg_temp as $$
declare v inet; begin
  if p_value is null or length(p_value) > 64 then return null; end if;
  v := btrim(p_value)::inet;
  return case when family(v) = 6 then network(set_masklen(v, 64))::text else host(v) end;
exception when others then return null;
end $$;
revoke all on function public.rate_limit_network(text) from public, anon, authenticated;

-- The browser's address as Cloudflare saw it. Supabase's API sits behind Cloudflare, which sets cf-connecting-ip
-- itself; x-forwarded-for is not used because a client can put any value at its front. Without the header the
-- address rule is skipped (fails open) rather than putting every customer into one shared bucket.
create function public.rate_limit_client_ip() returns text
language sql stable set search_path = public, pg_temp as $$
  select public.rate_limit_network(public.rate_limit_request_headers() ->> 'cf-connecting-ip')
$$;
revoke all on function public.rate_limit_client_ip() from public, anon, authenticated;

-- For the operator's check after a deploy (docs/MISSBRAUCHSSCHUTZ.md): whether this API request carries a usable
-- client address. Booleans only; the address itself is never returned.
create function public.rate_limit_diagnostics_v1() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('apiRequest', public.rate_limit_request_headers() is not null,
    'clientAddressSeen', public.rate_limit_client_ip() is not null)
$$;
revoke all on function public.rate_limit_diagnostics_v1() from public;
grant execute on function public.rate_limit_diagnostics_v1() to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Limiter
-- ---------------------------------------------------------------------------------------------
-- The rules that apply: the tenant's own rules for this action and subject, otherwise the platform defaults.
create function public.rate_limit_effective_rules(p_tenant_id uuid, p_action text, p_subject text)
returns setof public.rate_limit_rules
language sql stable set search_path = public, pg_temp as $$
  select r.* from public.rate_limit_rules r
  where r.action = p_action and r.subject = p_subject
    and r.tenant_id is not distinct from (
      case when p_tenant_id is not null and exists(select 1 from public.rate_limit_rules t
        where t.tenant_id = p_tenant_id and t.action = p_action and t.subject = p_subject) then p_tenant_id end)
$$;
revoke all on function public.rate_limit_effective_rules(uuid, text, text) from public, anon, authenticated;

-- Counts one hit for every rule of (tenant, action, subject) and returns how many seconds the caller has to wait:
-- 0 when every rule still allows it. A refused hit is counted as a denial (per hour, without the value).
create function public.rate_limit_hit(p_tenant_id uuid, p_action text, p_subject text, p_value text) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.rate_limit_rules%rowtype; v_key bytea; v_start timestamptz; v_hits integer; v_wait integer := 0; begin
  if p_value is null or p_value = '' then return 0; end if;
  select hmac_key into v_key from public.rate_limit_secret;
  for r in select * from public.rate_limit_effective_rules(p_tenant_id, p_action, p_subject) loop
    v_start := to_timestamp(floor(extract(epoch from now()) / r.window_seconds) * r.window_seconds);
    insert into public.rate_limit_counters(bucket, window_start, hits, expires_at)
    values (extensions.hmac(convert_to(concat_ws('|', p_action, coalesce(p_tenant_id::text, '-'), p_subject,
        r.window_seconds::text, p_value), 'UTF8'), v_key, 'sha256'),
      v_start, 1, v_start + make_interval(secs => r.window_seconds))
    on conflict (bucket, window_start) do update set hits = public.rate_limit_counters.hits + 1
    returning hits into v_hits;
    if v_hits > r.max_hits then
      v_wait := greatest(v_wait, ceil(extract(epoch from (v_start + make_interval(secs => r.window_seconds) - now())))::integer, 1);
    end if;
  end loop;
  if v_wait > 0 then
    insert into public.rate_limit_denials(tenant_id, action, subject, hour, denied)
    values (p_tenant_id, p_action, p_subject, date_trunc('hour', now()), 1)
    on conflict (tenant_id, action, subject, hour) do update set denied = public.rate_limit_denials.denied + 1;
  end if;
  -- Old windows are removed now and then, a bounded batch at a time.
  if random() < 0.02 then
    delete from public.rate_limit_counters c using (
      select bucket, window_start from public.rate_limit_counters where expires_at < now() limit 500) old
    where c.bucket = old.bucket and c.window_start = old.window_start;
    delete from public.rate_limit_denials where hour < now() - interval '90 days';
  end if;
  return v_wait;
end $$;
revoke all on function public.rate_limit_hit(uuid, text, text, text) from public, anon, authenticated;

-- The Workers' limiter (service role): checkout start and invitation preview/accept, counted per client address.
-- The Worker passes the address Cloudflare reports (cf-connecting-ip); it is hashed here and not stored.
create function public.consume_rate_limit_v1(p_action text, p_client_ip text, p_tenant_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_wait integer; begin
  if p_action is null or p_action not in ('checkout_start','invitation_preview','invitation_accept') then
    raise exception 'unknown rate limit action' using errcode = '22023';
  end if;
  -- These actions are platform-wide; p_tenant_id is accepted for later tenant-scoped Worker actions.
  v_wait := public.rate_limit_hit(null, p_action, 'ip', public.rate_limit_network(p_client_ip));
  return jsonb_build_object('allowed', v_wait = 0, 'retryAfterSeconds', v_wait);
end $$;
revoke all on function public.consume_rate_limit_v1(text, text, uuid) from public, anon, authenticated;
grant execute on function public.consume_rate_limit_v1(text, text, uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Public order RPC: same body as 202610171101 (checkout payment methods), the limit first.
-- A refused order answers HTTP 429 with a PostgREST-shaped error body and creates nothing. The function returns
-- instead of raising, so the counted hit and the denial are kept.
-- ---------------------------------------------------------------------------------------------
create or replace function public.create_public_order_secure_v1(
  p_tenant_id uuid, p_customer jsonb, p_order_type text,
  p_payment_method public.payment_method, p_notes text,
  p_delivery_address jsonb, p_items jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_token text; v_missing text; v_number text; v_wait integer; begin
  if public.rate_limit_request_headers() is not null then
    v_wait := public.rate_limit_hit(p_tenant_id, 'order_create', 'ip', public.rate_limit_client_ip());
    if v_wait > 0 then
      perform set_config('response.status', '429', true);
      perform set_config('response.headers', jsonb_build_array(jsonb_build_object('Retry-After', v_wait::text))::text, true);
      return jsonb_build_object('code', 'rate_limited', 'message', 'too many orders', 'hint', 'rate_limited',
        'details', null, 'retryAfterSeconds', v_wait);
    end if;
  end if;
  if p_payment_method in ('stripe','paypal') and not public.tenant_accepts_payment_method(p_tenant_id, p_payment_method) then
    raise exception 'payment method not available: %', p_payment_method using errcode = '22023';
  end if;
  v_id := public.create_public_order_v1(p_tenant_id,p_customer,p_order_type,p_payment_method,p_notes,p_delivery_address,p_items);
  select string_agg(distinct m.name, ', ' order by m.name) into v_missing from (
    select oi.product_name as name from public.order_items oi
      where oi.order_id = v_id
        and not exists (select 1 from public.food_declarations d where d.tenant_id = p_tenant_id and d.product_id = oi.product_id)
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
  select public.customer_order_number(o) into v_number from public.orders o where o.id = v_id and o.tenant_id = p_tenant_id;
  return jsonb_build_object('orderId',v_id,'orderNumber',v_number,'checkoutToken',v_token);
end $$;

-- ---------------------------------------------------------------------------------------------
-- Tenant settings (owners and admins; admin UI, API and AI use the same audited RPCs)
-- ---------------------------------------------------------------------------------------------
create function public.abuse_protection_snapshot(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'orderCreate', (select jsonb_build_object(
      'custom', exists(select 1 from public.rate_limit_rules t where t.tenant_id = p_tenant_id and t.action = 'order_create'),
      'rules', coalesce((select jsonb_agg(jsonb_build_object('subject', e.subject, 'maxHits', e.max_hits,
          'windowSeconds', e.window_seconds, 'source', case when e.tenant_id is null then 'platform' else 'tenant' end)
          order by e.window_seconds)
        from public.rate_limit_effective_rules(p_tenant_id, 'order_create', 'ip') e), '[]'::jsonb),
      'defaults', coalesce((select jsonb_agg(jsonb_build_object('subject', d.subject, 'maxHits', d.max_hits,
          'windowSeconds', d.window_seconds) order by d.window_seconds)
        from public.rate_limit_rules d where d.tenant_id is null and d.action = 'order_create'), '[]'::jsonb))),
    'denied', jsonb_build_object(
      'last24h', (select coalesce(sum(denied), 0)
        from public.rate_limit_denials where tenant_id = p_tenant_id and action = 'order_create' and hour >= date_trunc('hour', now()) - interval '23 hours'),
      'last7d', (select coalesce(sum(denied), 0)
        from public.rate_limit_denials where tenant_id = p_tenant_id and action = 'order_create' and hour >= date_trunc('hour', now()) - interval '167 hours')),
    'expiredUnpaidOrders7d', (select count(*) from public.orders o where o.tenant_id = p_tenant_id
      and o.payment_expired_at >= now() - interval '7 days'))
$$;
revoke all on function public.abuse_protection_snapshot(uuid) from public, anon, authenticated;

create function public.get_abuse_protection_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return public.abuse_protection_snapshot(p_tenant_id) || jsonb_build_object('canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'));
end $$;
revoke all on function public.get_abuse_protection_v1(uuid) from public, anon;
grant execute on function public.get_abuse_protection_v1(uuid) to authenticated;

-- p_settings: {"orderCreate": [{"subject":"ip","maxHits":n,"windowSeconds":s}, ...]} replaces the tenant's own
-- order limits; {"orderCreate": null} or an empty list returns to the platform defaults. Bounds: 1 to 1000 orders,
-- 1 minute to 24 hours, at most 3 rules.
create function public.set_abuse_protection_v1(p_tenant_id uuid, p_settings jsonb, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_before jsonb; v_after jsonb; v_rules jsonb; r jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' or not (p_settings ? 'orderCreate')
     or exists (select 1 from jsonb_object_keys(p_settings) k where k <> 'orderCreate') then
    raise exception 'settings must be an object with orderCreate' using errcode = '22023';
  end if;
  v_rules := p_settings -> 'orderCreate';
  if jsonb_typeof(v_rules) = 'null' then v_rules := '[]'::jsonb; end if;
  if jsonb_typeof(v_rules) <> 'array' then raise exception 'orderCreate must be a list or null' using errcode = '22023'; end if;
  for r in select value from jsonb_array_elements(v_rules) loop
    if jsonb_typeof(r) <> 'object' or exists (select 1 from jsonb_object_keys(r) k where k not in ('subject','maxHits','windowSeconds'))
       or coalesce(r ->> 'subject', '') <> 'ip'
       or jsonb_typeof(r -> 'maxHits') <> 'number' or (r ->> 'maxHits') !~ '^\d+$' or (r ->> 'maxHits')::bigint not between 1 and 1000
       or jsonb_typeof(r -> 'windowSeconds') <> 'number' or (r ->> 'windowSeconds') !~ '^\d+$' or (r ->> 'windowSeconds')::bigint not between 60 and 86400 then
      raise exception 'invalid rate limit rule' using errcode = '22023';
    end if;
  end loop;
  if jsonb_array_length(v_rules) > 3
     or exists (select 1 from jsonb_array_elements(v_rules) x group by x ->> 'windowSeconds' having count(*) > 1) then
    raise exception 'invalid rate limit rule' using errcode = '22023';
  end if;
  perform 1 from public.tenants where id = p_tenant_id for update;
  v_before := public.abuse_protection_snapshot(p_tenant_id) -> 'orderCreate';
  delete from public.rate_limit_rules where tenant_id = p_tenant_id and action = 'order_create';
  insert into public.rate_limit_rules(tenant_id, action, subject, max_hits, window_seconds, updated_by)
  select p_tenant_id, 'order_create', x ->> 'subject', (x ->> 'maxHits')::integer, (x ->> 'windowSeconds')::integer, auth.uid()
  from jsonb_array_elements(v_rules) x;
  v_after := public.abuse_protection_snapshot(p_tenant_id) -> 'orderCreate';
  if v_after is distinct from v_before then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'abuse_protection.updated', 'order_create',
      jsonb_build_object('custom', v_before -> 'custom', 'rules', v_before -> 'rules'),
      jsonb_build_object('custom', v_after -> 'custom', 'rules', v_after -> 'rules'));
  end if;
  return public.get_abuse_protection_v1(p_tenant_id);
end $$;
revoke all on function public.set_abuse_protection_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.set_abuse_protection_v1(uuid, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Expiry of unpaid online orders
-- ---------------------------------------------------------------------------------------------

-- An online order (Stripe, PayPal) that is still new and unpaid long after its checkout could have finished is
-- cancelled, so abandoned and fake orders do not pile up in the order list. Untouched: orders the restaurant
-- accepted, paid or refunded orders, orders with a live guest token, an attempt younger than the window (a PayPal
-- approval stays valid for 3 hours), a PayPal capture that was started, or a checkout the reconciliation still has
-- to settle (reserved attempt, Stripe session without result). A cancelled order cannot be captured any more
-- (reserve_paypal_capture_v2); a provider payment that still arrives is flagged for a refund (DEV-002 F-05).
-- No notification is sent. Service role only (ordering Worker cron).
create function public.expire_unpaid_online_orders_v1(p_limit integer default 100, p_after_minutes integer default 240)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_after interval := make_interval(mins => greatest(coalesce(p_after_minutes, 240), 240)); v_count integer; begin
  with due as (
    select o.id from public.orders o
    where o.payment_method in ('stripe','paypal') and o.status = 'new' and o.payment_status in ('pending','failed')
      and o.created_at < now() - v_after
      and not exists (select 1 from public.checkout_capabilities k where k.order_id = o.id and k.expires_at > now())
      and not exists (select 1 from public.checkout_attempts a where a.order_id = o.id
        and (a.created_at > now() - v_after or a.capture_started_at is not null or a.status in ('reserved','paid')
          or (a.provider = 'stripe' and a.status = 'ready')))
    order by o.created_at
    limit greatest(least(coalesce(p_limit, 100), 500), 1)
    for update of o skip locked)
  update public.orders o set status = 'cancelled', payment_expired_at = now(), updated_at = now()
  from due where o.id = due.id;
  get diagnostics v_count = row_count;
  return jsonb_build_object('expired', v_count);
end $$;
revoke all on function public.expire_unpaid_online_orders_v1(integer, integer) from public, anon, authenticated;
grant execute on function public.expire_unpaid_online_orders_v1(integer, integer) to service_role;
