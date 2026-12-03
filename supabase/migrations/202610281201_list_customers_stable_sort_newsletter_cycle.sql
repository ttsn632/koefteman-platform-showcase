-- Follow-up to 202610281002 (docs/KUNDEN_NEWSLETTER.md): (1) list_customers_v1 numbers and returns its page with an
-- explicit ORDER BY and a unique tiebreaker (customer id / e-mail), so pagination stays stable; (2) after a
-- re-subscribe cycle, request and confirm clear unsubscribed_at so the AI/API subscriber JSON matches status.
-- CREATE OR REPLACE only. Never apply to production from this lane.

-- request: pending again after unsubscribe clears unsubscribed_at (confirmed_at kept for purge of never-confirmed).
create or replace function public.request_newsletter_subscription_v1(p_tenant_id uuid, p_email text, p_source text,
  p_consent_version text, p_client_ip text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_email text := lower(btrim(coalesce(p_email, ''))); v_tenant public.tenants; v_wait integer; v_token text;
  s public.newsletter_subscribers; begin
  if p_source is null or p_source not in ('checkout', 'shop_form') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if length(v_email) > 254 or v_email !~ '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$' then return jsonb_build_object('status', 'invalid_email'); end if;
  select t.* into v_tenant from public.tenants t join public.newsletter_settings n on n.tenant_id = t.id and n.is_enabled
  where t.id = p_tenant_id and t.is_active;
  if v_tenant.id is null then return jsonb_build_object('status', 'disabled'); end if;
  if p_consent_version is distinct from public.newsletter_consent_version() then return jsonb_build_object('status', 'outdated_consent'); end if;
  v_wait := greatest(public.rate_limit_hit(null, 'newsletter_subscribe', 'ip', public.rate_limit_network(p_client_ip)),
    public.rate_limit_hit(null, 'newsletter_subscribe', 'email', v_email));
  if v_wait > 0 then return jsonb_build_object('status', 'rate_limited', 'retryAfterSeconds', v_wait); end if;
  insert into public.newsletter_subscribers(tenant_id, email) values (p_tenant_id, v_email) on conflict (tenant_id, email) do nothing;
  select * into s from public.newsletter_subscribers where tenant_id = p_tenant_id and email = v_email for update;
  if s.status = 'confirmed' then
    return jsonb_build_object('status', 'skip');
  end if;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  update public.newsletter_subscribers set status = 'pending', token_hash = extensions.digest(v_token, 'sha256'),
    token_expires_at = now() + interval '48 hours', requested_at = now(), request_count = request_count + 1,
    unsubscribed_at = null, updated_at = now()
  where id = s.id returning * into s;
  insert into public.newsletter_consent_events(tenant_id, subscriber_id, event, source, consent_version, consent_text, network_hash)
  values (p_tenant_id, s.id, 'requested', p_source, public.newsletter_consent_version(), public.newsletter_consent_text(v_tenant.name),
    public.newsletter_network_hash(p_tenant_id, p_client_ip));
  return jsonb_build_object('status', 'send', 'subscriberId', s.id, 'email', s.email, 'token', v_token,
    'unsubscribeToken', public.newsletter_unsubscribe_token(s.id), 'expiresAt', s.token_expires_at, 'requestCount', s.request_count,
    'tenantName', v_tenant.name, 'timezone', v_tenant.timezone,
    'sender', (select jsonb_build_object('name', coalesce(e.sender_name, e.brand_name, v_tenant.name),
        'email', case when e.domain_status = 'verified' and lower(split_part(e.sender_email, '@', 2)) = lower(e.email_domain) then e.sender_email end,
        'replyTo', coalesce(e.reply_to_email, v_tenant.email))
      from (select 1) one left join public.tenant_email_settings e on e.tenant_id = p_tenant_id));
end $$;
revoke all on function public.request_newsletter_subscription_v1(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.request_newsletter_subscription_v1(uuid, text, text, text, text) to service_role;

-- confirm: clears unsubscribed_at so list/API timestamps match status=confirmed after a re-subscribe cycle.
create or replace function public.confirm_newsletter_subscription_v1(p_token text, p_client_ip text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.newsletter_subscribers; v_name text; v_request public.newsletter_consent_events; begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return jsonb_build_object('status', 'invalid'); end if;
  select * into s from public.newsletter_subscribers where token_hash = extensions.digest(p_token, 'sha256') for update;
  if s.id is null then return jsonb_build_object('status', 'invalid'); end if;
  select name into v_name from public.tenants where id = s.tenant_id and is_active;
  if v_name is null then return jsonb_build_object('status', 'invalid'); end if;
  if s.status = 'confirmed' then return jsonb_build_object('status', 'already_confirmed', 'tenantName', v_name); end if;
  if s.token_expires_at <= now() then return jsonb_build_object('status', 'expired', 'tenantName', v_name); end if;
  select * into v_request from public.newsletter_consent_events where subscriber_id = s.id and event = 'requested'
  order by created_at desc, id limit 1;
  update public.newsletter_subscribers set status = 'confirmed', confirmed_at = now(), unsubscribed_at = null, updated_at = now()
  where id = s.id;
  insert into public.newsletter_consent_events(tenant_id, subscriber_id, event, source, consent_version, consent_text, network_hash)
  values (s.tenant_id, s.id, 'confirmed', 'confirm_link', v_request.consent_version, v_request.consent_text,
    public.newsletter_network_hash(s.tenant_id, p_client_ip));
  return jsonb_build_object('status', 'confirmed', 'tenantName', v_name);
end $$;
revoke all on function public.confirm_newsletter_subscription_v1(text, text) from public, anon, authenticated;
grant execute on function public.confirm_newsletter_subscription_v1(text, text) to service_role;

-- list_customers_v1: same page as 202610281002, with row_number() and the inner LIMIT/OFFSET sharing one ORDER BY
-- (sort key, then e-mail and customer id as unique tiebreaker) so AI/API/admin paging is deterministic.
create or replace function public.list_customers_v1(p_tenant_id uuid, p_search text default null, p_kind text default 'all',
  p_newsletter text default 'all', p_sort text default 'last_order', p_limit integer default 50, p_offset integer default 0,
  p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_search text := nullif(lower(btrim(coalesce(p_search, ''))), ''); v_counts jsonb; v_rows jsonb; v_has_more boolean; begin
  if p_limit is null or p_limit not between 1 and 200 or p_offset is null or p_offset not between 0 and 1000000
     or p_kind is null or p_kind not in ('all', 'account', 'guest')
     or p_newsletter is null or p_newsletter not in ('all', 'confirmed', 'pending', 'unsubscribed', 'none')
     or p_sort is null or p_sort not in ('last_order', 'revenue', 'orders', 'name') or length(v_search) > 200 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  perform public.tenant_data_access(p_tenant_id, p_source, 'customers.listed', jsonb_build_object('search', v_search is not null,
    'kind', p_kind, 'newsletter', p_newsletter, 'sort', p_sort, 'limit', p_limit, 'offset', p_offset));
  with accounts as (
    select c.id, c.name, nullif(lower(btrim(c.email)), '') email, coalesce(c.verified_phone, nullif(btrim(c.phone), '')) phone, c.created_at
    from public.customers c where c.tenant_id = p_tenant_id
  ), counted as (
    select o.id, o.customer_id, nullif(lower(btrim(o.customer_email)), '') email, o.customer_name, nullif(btrim(o.customer_phone), '') phone,
      o.total_cents, o.created_at
    from public.orders o
    where o.tenant_id = p_tenant_id and o.status <> 'cancelled' and o.payment_status not in ('refunded', 'failed')
      and (o.customer_id is not null or nullif(btrim(o.customer_email), '') is not null)
  ), by_email as (
    select distinct on (a.email) a.email, a.id from accounts a where a.email is not null order by a.email, a.created_at, a.id
  ), attributed as (
    select o.*, coalesce(o.customer_id, m.id) account_id
    from counted o left join by_email m on o.customer_id is null and m.email = o.email
  ), people as (
    select 'account' kind, a.id customer_id, a.name, a.email, a.phone, a.created_at registered_at,
      count(o.id) orders, coalesce(sum(o.total_cents), 0) revenue, min(o.created_at) first_at, max(o.created_at) last_at
    from accounts a left join attributed o on o.account_id = a.id
    group by a.id, a.name, a.email, a.phone, a.created_at
    union all
    select 'guest', null, (array_agg(o.customer_name order by o.created_at desc, o.id))[1], o.email,
      (array_agg(o.phone order by o.created_at desc, o.id) filter (where o.phone is not null))[1], null,
      count(*), sum(o.total_cents), min(o.created_at), max(o.created_at)
    from attributed o where o.account_id is null
    group by o.email
  ), listed as (
    select p.*, ns.status newsletter from people p
    left join public.newsletter_subscribers ns on ns.tenant_id = p_tenant_id and ns.email = p.email
  ), counts as (
    select jsonb_build_object('customers', count(*), 'accounts', count(*) filter (where kind = 'account'),
      'guests', count(*) filter (where kind = 'guest'), 'subscribed', count(*) filter (where newsletter = 'confirmed')) c
    from listed
  ), page as (
    select row_number() over (order by case p_sort when 'revenue' then -revenue when 'orders' then -orders else 0 end,
        case when p_sort = 'name' then lower(coalesce(name, email, '')) end,
        last_at desc nulls last, lower(coalesce(name, email, '')), email, customer_id) n,
      jsonb_build_object('kind', kind, 'customerId', customer_id, 'name', name, 'email', email, 'phone', phone,
        'orders', orders, 'revenueCents', revenue, 'firstOrderAt', first_at, 'lastOrderAt', last_at, 'registeredAt', registered_at,
        'newsletter', newsletter) row
    from (
      select * from listed
      where (p_kind = 'all' or kind = p_kind)
        and (p_newsletter = 'all' or (p_newsletter = 'none' and newsletter is null) or newsletter = p_newsletter)
        and (v_search is null or strpos(lower(concat_ws(' ', name, email, phone)), v_search) > 0)
      order by case p_sort when 'revenue' then -revenue when 'orders' then -orders else 0 end,
        case when p_sort = 'name' then lower(coalesce(name, email, '')) end,
        last_at desc nulls last, lower(coalesce(name, email, '')), email, customer_id
      limit p_limit + 1 offset p_offset
    ) ordered_page
  )
  select (select c from counts),
    coalesce((select jsonb_agg(row order by n) from page where n <= p_limit), '[]'::jsonb),
    coalesce((select count(*) > p_limit from page), false)
  into v_counts, v_rows, v_has_more;
  return jsonb_build_object('currency', (select currency from public.tenants where id = p_tenant_id), 'counts', v_counts,
    'customers', v_rows, 'hasMore', v_has_more);
end $$;
revoke all on function public.list_customers_v1(uuid, text, text, text, text, integer, integer, text) from public, anon;
grant execute on function public.list_customers_v1(uuid, text, text, text, text, integer, integer, text) to authenticated;
