-- Customer list and newsletter with double opt-in (docs/KUNDEN_NEWSLETTER.md).
-- Prepared migration ONLY. Never apply to production without review.
--
-- * Kunden (CRM foundation): list_customers_v1 derives the restaurant's customers from what exists: every customer
--   account (public.customers) and every guest e-mail address of an order without an account. A guest order whose
--   address belongs to an account counts for that account. Orders count like in the marketing statistics: neither
--   cancelled nor refunded and the payment has not failed. Marketing consent is the newsletter status of the address.
-- * Newsletter: a subscription starts in the shop (checkbox at checkout, unchecked by default, or the page
--   /newsletter) and is only valid after the person opened the link of the confirmation e-mail (double opt-in, link
--   valid 48 hours). The ordering Worker mails that link through Resend, the platform's existing transactional mail
--   path; the database hands it the token and drops it (only its SHA-256 is stored). Every e-mail carries an
--   unsubscribe link that works without login (an HMAC of the subscriber with a key that never leaves the database).
--   After an unsubscribe a new subscription needs a new confirmation.
-- * Consent log (newsletter_consent_events): every request, confirmation and unsubscribe with time, source, the
--   consent text shown and its version, and an HMAC of the client network (as the abuse protection and the fraud
--   signals do; never the address itself). Kept while the subscriber exists, as proof of the consent.
-- * Owners and admins only: the customer list, the subscriber list with its proof, the newsletter switch and the
--   unsubscribe of a subscriber (e.g. asked for by phone). Staff, kitchen and driver (and any later role) get nothing.
--   Reads of customer data are written to tenant_data_access_events, changes to tenant_admin_audit_events. Admin UI,
--   API and AI call the same RPCs with p_source admin_ui, api or ai. No RPC sends mail to more than one address;
--   sending campaigns is not part of this.
-- * Off by default: a restaurant switches the sign-up on in the admin after adding the newsletter to its privacy
--   policy.

-- ---------------------------------------------------------------------------------------------
-- Settings, key, subscribers, consent log, read log
-- ---------------------------------------------------------------------------------------------
create table public.newsletter_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  is_enabled boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
alter table public.newsletter_settings enable row level security;
revoke all on table public.newsletter_settings from anon, authenticated, service_role;
comment on table public.newsletter_settings is
  'Newsletter sign-up in the shop per restaurant; off until an owner or admin switches it on (set_newsletter_settings_v1).';

create table public.newsletter_secret (
  id boolean primary key default true check (id),
  hmac_key bytea not null
);
alter table public.newsletter_secret enable row level security;
revoke all on table public.newsletter_secret from anon, authenticated, service_role;
comment on table public.newsletter_secret is
  'Key of the unsubscribe links and of the network HMACs in the consent log. Never returned by any function.';
insert into public.newsletter_secret(hmac_key) values (extensions.gen_random_bytes(32));

create table public.newsletter_subscribers (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  email text not null check (email = lower(btrim(email)) and length(email) <= 254 and email ~ '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$'),
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'unsubscribed')),
  -- The open confirmation link: SHA-256 of its token. Cleared by an unsubscribe; replaced by a new request.
  token_hash bytea unique,
  token_expires_at timestamptz,
  requested_at timestamptz not null default now(),
  request_count integer not null default 0,
  confirmed_at timestamptz,
  unsubscribed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, email),
  unique (tenant_id, id),
  check ((token_hash is null) = (token_expires_at is null)),
  check (status <> 'confirmed' or confirmed_at is not null)
);
create index newsletter_subscribers_tenant_status_idx on public.newsletter_subscribers(tenant_id, status);
create index newsletter_subscribers_pending_idx on public.newsletter_subscribers(token_expires_at) where status = 'pending';
alter table public.newsletter_subscribers enable row level security;
revoke all on table public.newsletter_subscribers from anon, authenticated, service_role;
comment on table public.newsletter_subscribers is
  'Newsletter list per restaurant: one row per e-mail address. confirmed only after the double opt-in link was opened.';

create table public.newsletter_consent_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  subscriber_id uuid not null,
  event text not null check (event in ('requested', 'confirmed', 'unsubscribed')),
  -- requested: checkout, shop_form; confirmed: confirm_link; unsubscribed: unsubscribe_link, one_click (List-Unsubscribe
  -- header), admin_ui, api, ai.
  source text not null check (source in ('checkout', 'shop_form', 'confirm_link', 'unsubscribe_link', 'one_click', 'admin_ui', 'api', 'ai')),
  consent_version text,
  consent_text text,
  -- HMAC of the client network (IPv4 address, IPv6 /64) keyed per restaurant; null without one (e.g. admin).
  network_hash bytea,
  actor_user_id uuid references auth.users(id) on delete set null,
  -- The moment of the event itself, not of its transaction, so the log keeps its order.
  created_at timestamptz not null default clock_timestamp(),
  foreign key (tenant_id, subscriber_id) references public.newsletter_subscribers(tenant_id, id) on delete cascade,
  check (event <> 'requested' or (source in ('checkout', 'shop_form') and consent_version is not null and consent_text is not null)),
  check (event <> 'confirmed' or source = 'confirm_link'),
  check (event <> 'unsubscribed' or source in ('unsubscribe_link', 'one_click', 'admin_ui', 'api', 'ai'))
);
create index newsletter_consent_events_subscriber_idx on public.newsletter_consent_events(subscriber_id, created_at);
alter table public.newsletter_consent_events enable row level security;
revoke all on table public.newsletter_consent_events from anon, authenticated, service_role;
comment on table public.newsletter_consent_events is
  'Proof of newsletter consent: request (with the text shown and its version), confirmation and unsubscribe, with time, source and a network HMAC.';

-- Who read customer data, when, through which channel and with which filter (never the data itself).
create table public.tenant_data_access_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_role public.user_role,
  source text not null check (source in ('admin_ui', 'api', 'ai')),
  action text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index tenant_data_access_events_tenant_created_idx on public.tenant_data_access_events(tenant_id, created_at desc);
alter table public.tenant_data_access_events enable row level security;
revoke all on table public.tenant_data_access_events from anon, service_role;
revoke insert, update, delete, truncate on table public.tenant_data_access_events from authenticated;
grant select on table public.tenant_data_access_events to authenticated;
create policy tenant_data_access_events_select_manager on public.tenant_data_access_events for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
comment on table public.tenant_data_access_events is
  'Reads of customer data (customer list, newsletter subscribers) per actor and channel, with filters and counts only. Kept 365 days.';

-- ---------------------------------------------------------------------------------------------
-- Rate limits: action newsletter_subscribe, counted per client network and per e-mail address
-- ---------------------------------------------------------------------------------------------
alter table public.rate_limit_rules drop constraint rate_limit_rules_action_check;
alter table public.rate_limit_rules add constraint rate_limit_rules_action_check
  check (action in ('order_create','checkout_start','invitation_preview','invitation_accept','address_lookup','cart_quote','coupon_attempt',
    'phone_code_send','newsletter_subscribe'));
alter table public.rate_limit_rules drop constraint rate_limit_rules_subject_check;
alter table public.rate_limit_rules add constraint rate_limit_rules_subject_check
  check (subject in ('ip', 'account', 'phone', 'platform', 'email'));
-- A household signs up a few addresses; nobody can mail-bomb an address with confirmation e-mails.
insert into public.rate_limit_rules(tenant_id, action, subject, max_hits, window_seconds) values
  (null, 'newsletter_subscribe', 'ip', 10, 600),
  (null, 'newsletter_subscribe', 'ip', 30, 86400),
  (null, 'newsletter_subscribe', 'email', 3, 3600),
  (null, 'newsletter_subscribe', 'email', 5, 86400);

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------
-- The consent text the shop shows next to the checkbox and the form, and the one stored with a request. A new
-- wording gets a new version; a request with another version than the current one is refused (the shop reloads it).
create function public.newsletter_consent_version() returns text
language sql immutable set search_path = public, pg_temp as $$ select 'nl-2026-10-28' $$;
create function public.newsletter_consent_text(p_tenant_name text) returns text
language sql stable set search_path = public, pg_temp as $$
  select format('Ja, ich möchte den Newsletter von %s mit Angeboten, Aktionen und Neuigkeiten per E-Mail erhalten. '
    || 'Die Anmeldung gilt erst, wenn ich sie über den Link in der Bestätigungs-E-Mail bestätige. Ich kann sie jederzeit '
    || 'über den Abmeldelink in jeder E-Mail widerrufen. Details in der Datenschutzerklärung.', coalesce(nullif(btrim(p_tenant_name), ''), 'diesem Restaurant'))
$$;
revoke all on function public.newsletter_consent_version() from public, anon, authenticated;
revoke all on function public.newsletter_consent_text(text) from public, anon, authenticated;

create function public.newsletter_hmac(p_value text) returns bytea
language sql stable security definer set search_path = public, pg_temp as $$
  select extensions.hmac(convert_to(p_value, 'UTF8'), (select hmac_key from public.newsletter_secret), 'sha256')
$$;
revoke all on function public.newsletter_hmac(text) from public, anon, authenticated;

-- The client network of a request, keyed per restaurant, so two restaurants' logs never match; null without one.
create function public.newsletter_network_hash(p_tenant_id uuid, p_client_ip text) returns bytea
language sql stable security definer set search_path = public, pg_temp as $$
  select case when public.rate_limit_network(p_client_ip) is not null
    then public.newsletter_hmac(concat_ws('|', 'network', 'v1', p_tenant_id::text, public.rate_limit_network(p_client_ip))) end
$$;
revoke all on function public.newsletter_network_hash(uuid, text) from public, anon, authenticated;

-- Unsubscribe token: the subscriber id (32 hex digits) and its HMAC (64 hex digits). Stable for the subscriber, so
-- every e-mail ever sent keeps a working link; nothing is stored.
create function public.newsletter_unsubscribe_token(p_subscriber_id uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select replace(p_subscriber_id::text, '-', '') || encode(public.newsletter_hmac('unsubscribe|v1|' || p_subscriber_id::text), 'hex')
$$;
revoke all on function public.newsletter_unsubscribe_token(uuid) from public, anon, authenticated;

create function public.newsletter_unsubscribe_subscriber(p_token text) returns uuid
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_id uuid; begin
  if p_token is null or p_token !~ '^[0-9a-f]{96}$' then return null; end if;
  v_id := substr(p_token, 1, 32)::uuid;
  if public.newsletter_unsubscribe_token(v_id) <> p_token then return null; end if;
  return v_id;
end $$;
revoke all on function public.newsletter_unsubscribe_subscriber(text) from public, anon, authenticated;

-- Read gate of the customer-data RPCs: owner or admin (a suspended restaurant stays readable) and a known channel.
-- Writes the read to tenant_data_access_events and returns the caller's role.
create function public.tenant_data_access(p_tenant_id uuid, p_source text, p_action text, p_details jsonb) returns public.user_role
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; begin
  if p_source is null or p_source not in ('admin_ui', 'api', 'ai') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if p_tenant_id is null or auth.uid() is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'Only owners and admins may view customer data' using errcode = '42501';
  end if;
  v_role := public.tenant_member_role(p_tenant_id);
  insert into public.tenant_data_access_events(tenant_id, actor_user_id, actor_role, source, action, details)
  values (p_tenant_id, auth.uid(), v_role, p_source, p_action, coalesce(p_details, '{}'::jsonb));
  return v_role;
end $$;
revoke all on function public.tenant_data_access(uuid, text, text, jsonb) from public, anon, authenticated;

create function public.newsletter_subscriber_json(s public.newsletter_subscribers) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id', s.id, 'email', s.email, 'status', s.status, 'requestedAt', s.requested_at,
    'confirmedAt', s.confirmed_at, 'unsubscribedAt', s.unsubscribed_at,
    'expired', s.status = 'pending' and (s.token_expires_at is null or s.token_expires_at <= now()),
    'source', (select e.source from public.newsletter_consent_events e where e.subscriber_id = s.id and e.event = 'requested'
      order by e.created_at desc, e.id limit 1))
$$;
revoke all on function public.newsletter_subscriber_json(public.newsletter_subscribers) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Shop: sign-up text (anyone), request (ordering Worker), confirm and unsubscribe (ordering Worker, token only)
-- ---------------------------------------------------------------------------------------------
-- get_newsletter_signup_v1(tenant): {"enabled"} and, when enabled, {"consentVersion", "consentText"}. Off for an
-- unknown or suspended restaurant.
create function public.get_newsletter_signup_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((select jsonb_build_object('enabled', true, 'consentVersion', public.newsletter_consent_version(),
      'consentText', public.newsletter_consent_text(t.name))
    from public.tenants t join public.newsletter_settings s on s.tenant_id = t.id and s.is_enabled
    where t.id = p_tenant_id and t.is_active), jsonb_build_object('enabled', false))
$$;
revoke all on function public.get_newsletter_signup_v1(uuid) from public;
grant execute on function public.get_newsletter_signup_v1(uuid) to anon, authenticated, service_role;

-- request_newsletter_subscription_v1(tenant, email, source, consent version, client ip): the ordering Worker asks for a
-- confirmation link. Answer {"status", ...}:
--   invalid_email, disabled (sign-up off or restaurant suspended), outdated_consent (the shop showed another text
--   version), rate_limited ({"retryAfterSeconds"}),
--   skip: nothing to send (already confirmed). The Worker answers the shop exactly as for send, so nobody learns
--     whether an address is on the list.
--   send: {"subscriberId", "email", "token", "unsubscribeToken", "expiresAt", "requestCount", "tenantName",
--     "timezone", "sender": {"name", "email" (only on the restaurant's verified domain), "replyTo"}}.
-- A pending address always gets a fresh token that replaces the previous link. An unsubscribed address becomes
-- pending again (unsubscribed_at cleared; confirmed_at kept so purge can still tell never-confirmed rows) and needs
-- the new link. Each request is logged with the text shown. Per-address rate limits bound how often a new link may
-- go out.
create function public.request_newsletter_subscription_v1(p_tenant_id uuid, p_email text, p_source text,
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

-- confirm_newsletter_subscription_v1(token, client ip): the person confirms with the link of the e-mail. Answer
-- {"status", "tenantName"}: confirmed, already_confirmed, expired (a new sign-up sends a new link), invalid (unknown,
-- replaced or withdrawn link; no tenant name). On confirm, unsubscribed_at is cleared so list/API timestamps match
-- status=confirmed after a re-subscribe cycle.
create function public.confirm_newsletter_subscription_v1(p_token text, p_client_ip text default null) returns jsonb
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

-- Ends a subscription (pending or confirmed): the open confirmation link stops working, a new sign-up needs a new one.
create function public.newsletter_unsubscribe(s public.newsletter_subscribers, p_source text, p_network_hash bytea, p_actor uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update public.newsletter_subscribers set status = 'unsubscribed', unsubscribed_at = now(), token_hash = null, token_expires_at = null,
    updated_at = now() where id = s.id;
  insert into public.newsletter_consent_events(tenant_id, subscriber_id, event, source, network_hash, actor_user_id)
  values (s.tenant_id, s.id, 'unsubscribed', p_source, p_network_hash, p_actor);
end $$;
revoke all on function public.newsletter_unsubscribe(public.newsletter_subscribers, text, bytea, uuid) from public, anon, authenticated;

-- unsubscribe_newsletter_v1(token, source, client ip): the unsubscribe link of an e-mail (source unsubscribe_link) or
-- the mail program's one-click unsubscribe (one_click). Works without login, also for a suspended restaurant. Answer
-- {"status", "tenantName"}: unsubscribed, already_unsubscribed, invalid (no tenant name).
create function public.unsubscribe_newsletter_v1(p_token text, p_source text default 'unsubscribe_link', p_client_ip text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; s public.newsletter_subscribers; v_name text; begin
  if p_source is null or p_source not in ('unsubscribe_link', 'one_click') then raise exception 'Invalid source' using errcode = '22023'; end if;
  v_id := public.newsletter_unsubscribe_subscriber(p_token);
  if v_id is not null then select * into s from public.newsletter_subscribers where id = v_id for update; end if;
  if s.id is null then return jsonb_build_object('status', 'invalid'); end if;
  select name into v_name from public.tenants where id = s.tenant_id;
  if s.status = 'unsubscribed' then return jsonb_build_object('status', 'already_unsubscribed', 'tenantName', v_name); end if;
  perform public.newsletter_unsubscribe(s, p_source, public.newsletter_network_hash(s.tenant_id, p_client_ip), null);
  return jsonb_build_object('status', 'unsubscribed', 'tenantName', v_name);
end $$;
revoke all on function public.unsubscribe_newsletter_v1(text, text, text) from public, anon, authenticated;
grant execute on function public.unsubscribe_newsletter_v1(text, text, text) to service_role;

-- Ordering Worker cron (every 5 minutes): removes addresses that never confirmed, 30 days after their link expired
-- (with their request log: without a confirmation there is no consent to prove), and read-log entries older than 365
-- days. Answer {"subscribers", "accessEvents"}.
create function public.purge_newsletter_v1() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_subscribers integer; v_access integer; begin
  delete from public.newsletter_subscribers s using (select id from public.newsletter_subscribers
    where status = 'pending' and confirmed_at is null and token_expires_at < now() - interval '30 days' limit 1000) old
  where s.id = old.id;
  get diagnostics v_subscribers = row_count;
  delete from public.tenant_data_access_events a using (select id from public.tenant_data_access_events
    where created_at < now() - interval '365 days' limit 1000) old
  where a.id = old.id;
  get diagnostics v_access = row_count;
  return jsonb_build_object('subscribers', v_subscribers, 'accessEvents', v_access);
end $$;
revoke all on function public.purge_newsletter_v1() from public, anon, authenticated;
grant execute on function public.purge_newsletter_v1() to service_role;

-- ---------------------------------------------------------------------------------------------
-- Admin, API and AI (member JWT; owners and admins)
-- ---------------------------------------------------------------------------------------------
-- list_newsletter_subscribers_v1(tenant, status or null, search or null, limit, offset, source): {"canEdit",
-- "settings": {"enabled"}, "counts": {"pending", "confirmed", "unsubscribed"}, "subscribers": [{"id", "email", "status",
-- "requestedAt", "confirmedAt", "unsubscribedAt", "expired" (pending and the link expired), "source" (checkout or
-- shop_form)}], "hasMore"}, newest first. Search: part of the e-mail address. Refusals: 'invalid page' (22023), role
-- 42501. The read is logged (newsletter.subscribers_listed).
create function public.list_newsletter_subscribers_v1(p_tenant_id uuid, p_status text default null, p_search text default null,
  p_limit integer default 50, p_offset integer default 0, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_search text := nullif(lower(btrim(coalesce(p_search, ''))), ''); v_rows jsonb; begin
  if p_limit is null or p_limit not between 1 and 200 or p_offset is null or p_offset not between 0 and 1000000
     or (p_status is not null and p_status not in ('pending', 'confirmed', 'unsubscribed')) or length(v_search) > 254 then
    raise exception 'invalid page' using errcode = '22023';
  end if;
  perform public.tenant_data_access(p_tenant_id, p_source, 'newsletter.subscribers_listed',
    jsonb_build_object('status', p_status, 'search', v_search is not null, 'limit', p_limit, 'offset', p_offset));
  select coalesce(jsonb_agg(x.row order by x.n), '[]'::jsonb) into v_rows from (
    select row_number() over (order by coalesce(s.confirmed_at, s.requested_at) desc, s.id) n, public.newsletter_subscriber_json(s) row
    from public.newsletter_subscribers s
    where s.tenant_id = p_tenant_id and (p_status is null or s.status = p_status)
      and (v_search is null or strpos(s.email, v_search) > 0)
    order by coalesce(s.confirmed_at, s.requested_at) desc, s.id limit p_limit + 1 offset p_offset) x;
  return jsonb_build_object('canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'),
    'settings', jsonb_build_object('enabled', coalesce((select is_enabled from public.newsletter_settings where tenant_id = p_tenant_id), false)),
    'counts', (select jsonb_build_object('pending', count(*) filter (where status = 'pending'),
        'confirmed', count(*) filter (where status = 'confirmed'), 'unsubscribed', count(*) filter (where status = 'unsubscribed'))
      from public.newsletter_subscribers where tenant_id = p_tenant_id),
    'subscribers', coalesce((select jsonb_agg(value order by n) from jsonb_array_elements(v_rows) with ordinality e(value, n) where n <= p_limit), '[]'::jsonb),
    'hasMore', jsonb_array_length(v_rows) > p_limit);
end $$;
revoke all on function public.list_newsletter_subscribers_v1(uuid, text, text, integer, integer, text) from public, anon;
grant execute on function public.list_newsletter_subscribers_v1(uuid, text, text, integer, integer, text) to authenticated;

-- get_newsletter_subscriber_v1(tenant, subscriber, source): the subscriber and its consent log, oldest first:
-- {"subscriber": {...as listed}, "events": [{"event", "source", "createdAt", "consentVersion", "consentText",
-- "networkRecorded" (whether a network HMAC was stored; the HMAC itself is never returned)}]}. Refusals:
-- 'subscriber not found' (P0002), role 42501. The read is logged (newsletter.subscriber_viewed).
create function public.get_newsletter_subscriber_v1(p_tenant_id uuid, p_subscriber_id uuid, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.newsletter_subscribers; begin
  perform public.tenant_data_access(p_tenant_id, p_source, 'newsletter.subscriber_viewed', jsonb_build_object('subscriberId', p_subscriber_id));
  select * into s from public.newsletter_subscribers where id = p_subscriber_id and tenant_id = p_tenant_id;
  if s.id is null then raise exception 'subscriber not found' using errcode = 'P0002'; end if;
  return jsonb_build_object('subscriber', public.newsletter_subscriber_json(s),
    'events', coalesce((select jsonb_agg(jsonb_build_object('event', e.event, 'source', e.source, 'createdAt', e.created_at,
        'consentVersion', e.consent_version, 'consentText', e.consent_text, 'networkRecorded', e.network_hash is not null)
      order by e.created_at, e.id) from public.newsletter_consent_events e where e.subscriber_id = s.id), '[]'::jsonb));
end $$;
revoke all on function public.get_newsletter_subscriber_v1(uuid, uuid, text) from public, anon;
grant execute on function public.get_newsletter_subscriber_v1(uuid, uuid, text) to authenticated;

-- set_newsletter_settings_v1(tenant, enabled, source): switches the sign-up in the shop on or off; existing
-- subscribers stay. Audited as newsletter_settings.updated. Answer {"enabled"}.
create function public.set_newsletter_settings_v1(p_tenant_id uuid, p_enabled boolean, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_previous boolean; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_enabled is null then raise exception 'invalid settings' using errcode = '22023'; end if;
  select is_enabled into v_previous from public.newsletter_settings where tenant_id = p_tenant_id for update;
  insert into public.newsletter_settings(tenant_id, is_enabled, updated_at, updated_by) values (p_tenant_id, p_enabled, now(), auth.uid())
  on conflict (tenant_id) do update set is_enabled = excluded.is_enabled, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
  if coalesce(v_previous, false) <> p_enabled then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'newsletter_settings.updated', 'newsletter',
      jsonb_build_object('isEnabled', coalesce(v_previous, false)), jsonb_build_object('isEnabled', p_enabled));
  end if;
  return jsonb_build_object('enabled', p_enabled);
end $$;
revoke all on function public.set_newsletter_settings_v1(uuid, boolean, text) from public, anon;
grant execute on function public.set_newsletter_settings_v1(uuid, boolean, text) to authenticated;

-- unsubscribe_newsletter_subscriber_v1(tenant, subscriber, source): ends a subscription on the person's request (e.g.
-- by phone or e-mail to the restaurant). Logged in the consent log with the acting member, audited as
-- newsletter.unsubscribed (the subscriber id only). There is no way to confirm a subscription by hand: only the
-- person's own link does. Refusals: 'subscriber not found' (P0002), 'already unsubscribed' (22023), role 42501.
-- Answer: the subscriber as listed.
create function public.unsubscribe_newsletter_subscriber_v1(p_tenant_id uuid, p_subscriber_id uuid, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; s public.newsletter_subscribers; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  select * into s from public.newsletter_subscribers where id = p_subscriber_id and tenant_id = p_tenant_id for update;
  if s.id is null then raise exception 'subscriber not found' using errcode = 'P0002'; end if;
  if s.status = 'unsubscribed' then raise exception 'already unsubscribed' using errcode = '22023'; end if;
  perform public.newsletter_unsubscribe(s, p_source, null, auth.uid());
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'newsletter.unsubscribed', s.id::text,
    jsonb_build_object('status', s.status), jsonb_build_object('status', 'unsubscribed'));
  select * into s from public.newsletter_subscribers where id = s.id;
  return public.newsletter_subscriber_json(s);
end $$;
revoke all on function public.unsubscribe_newsletter_subscriber_v1(uuid, uuid, text) from public, anon;
grant execute on function public.unsubscribe_newsletter_subscriber_v1(uuid, uuid, text) to authenticated;

-- list_customers_v1(tenant, search, kind, newsletter, sort, limit, offset, source): the restaurant's customers.
--   kind: all | account (customer accounts) | guest (e-mail addresses of guest orders without an account)
--   newsletter: all | confirmed | pending | unsubscribed | none (never on the list)
--   sort: last_order (default; customers without an order last) | revenue | orders | name
--   search: part of name, e-mail or phone (case-insensitive)
-- Answer {"currency", "counts": {"customers", "accounts", "guests", "subscribed"} (whole restaurant, unfiltered),
--   "customers": [{"kind", "customerId" (account only), "name", "email", "phone", "orders", "revenueCents",
--   "firstOrderAt", "lastOrderAt", "registeredAt" (account only), "newsletter" (confirmed | pending | unsubscribed |
--   null)}], "hasMore"}. Orders count when neither cancelled nor refunded and the payment has not failed; revenue is
--   their total after discounts. Refusals: 'invalid page' (22023), role 42501. The read is logged (customers.listed).
create function public.list_customers_v1(p_tenant_id uuid, p_search text default null, p_kind text default 'all',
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
    -- The account of an e-mail address (the oldest one, should there be two).
    select distinct on (a.email) a.email, a.id from accounts a where a.email is not null order by a.email, a.created_at, a.id
  ), attributed as (
    -- A guest order counts for the account with its e-mail address.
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
