-- Newsletter in the customer account (docs/KUNDEN_NEWSLETTER.md): a tab "Newsletter" under Mein Konto shows the
-- status of the account's own e-mail address, signs it up through the same double opt-in and unsubscribes it with one
-- click. No second consent path:
-- * Sign-up: request_newsletter_subscription_v1 with the new source 'account' (the ordering Worker sends it only for a
--   signed-in customer, with the account's confirmed e-mail address, never one typed into the form). Same consent text
--   and version, same rate limits, same confirmation e-mail; the request is logged with the account (actor_user_id).
-- * Status: get_my_newsletter_v1(tenant) for the signed-in customer, matched by the account's confirmed e-mail address
--   (the list holds addresses, not accounts).
-- * Unsubscribe: unsubscribe_my_newsletter_v1(tenant) ends a pending or confirmed subscription like the unsubscribe
--   link (newsletter_unsubscribe), logged with source 'account' and the account. Works while the sign-up is off.
-- Prepared migration ONLY. Never apply to production without review.

-- ---------------------------------------------------------------------------------------------
-- Consent log: source 'account' for requests and unsubscribes
-- ---------------------------------------------------------------------------------------------
do $$
declare c record; begin
  for c in select conname from pg_constraint
    where conrelid = 'public.newsletter_consent_events'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%source%'
  loop execute format('alter table public.newsletter_consent_events drop constraint %I', c.conname); end loop;
end $$;
alter table public.newsletter_consent_events
  add constraint newsletter_consent_events_source_check
    check (source in ('checkout', 'shop_form', 'account', 'confirm_link', 'unsubscribe_link', 'one_click', 'admin_ui', 'api', 'ai')),
  add constraint newsletter_consent_events_requested_check
    check (event <> 'requested' or (source in ('checkout', 'shop_form', 'account') and consent_version is not null and consent_text is not null)),
  add constraint newsletter_consent_events_confirmed_check check (event <> 'confirmed' or source = 'confirm_link'),
  add constraint newsletter_consent_events_unsubscribed_check
    check (event <> 'unsubscribed' or source in ('unsubscribe_link', 'one_click', 'account', 'admin_ui', 'api', 'ai'));

-- The confirmed e-mail address of the signed-in user (lower case); null without one. PL/pgSQL so the column
-- auth.users.email_confirmed_at (Supabase Auth) is resolved at call time, not when the migration is applied.
create function public.newsletter_account_email() returns text
language plpgsql stable security definer set search_path = public, auth, pg_temp as $$
begin
  return (select lower(btrim(u.email)) from auth.users u
    where u.id = auth.uid() and u.email_confirmed_at is not null and nullif(btrim(u.email), '') is not null);
end $$;
revoke all on function public.newsletter_account_email() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- request_newsletter_subscription_v1: as 202610281201, plus source 'account' with the requesting account
-- ---------------------------------------------------------------------------------------------
drop function public.request_newsletter_subscription_v1(uuid, text, text, text, text);
-- p_actor_user_id: required with source 'account' (the Worker passes the user of the verified access token), refused
-- otherwise. Everything else as before.
create function public.request_newsletter_subscription_v1(p_tenant_id uuid, p_email text, p_source text,
  p_consent_version text, p_client_ip text default null, p_actor_user_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_email text := lower(btrim(coalesce(p_email, ''))); v_tenant public.tenants; v_wait integer; v_token text;
  s public.newsletter_subscribers; begin
  if p_source is null or p_source not in ('checkout', 'shop_form', 'account')
     or (p_source = 'account') <> (p_actor_user_id is not null) then raise exception 'Invalid source' using errcode = '22023'; end if;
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
  insert into public.newsletter_consent_events(tenant_id, subscriber_id, event, source, consent_version, consent_text, network_hash, actor_user_id)
  values (p_tenant_id, s.id, 'requested', p_source, public.newsletter_consent_version(), public.newsletter_consent_text(v_tenant.name),
    public.newsletter_network_hash(p_tenant_id, p_client_ip), p_actor_user_id);
  return jsonb_build_object('status', 'send', 'subscriberId', s.id, 'email', s.email, 'token', v_token,
    'unsubscribeToken', public.newsletter_unsubscribe_token(s.id), 'expiresAt', s.token_expires_at, 'requestCount', s.request_count,
    'tenantName', v_tenant.name, 'timezone', v_tenant.timezone,
    'sender', (select jsonb_build_object('name', coalesce(e.sender_name, e.brand_name, v_tenant.name),
        'email', case when e.domain_status = 'verified' and lower(split_part(e.sender_email, '@', 2)) = lower(e.email_domain) then e.sender_email end,
        'replyTo', coalesce(e.reply_to_email, v_tenant.email))
      from (select 1) one left join public.tenant_email_settings e on e.tenant_id = p_tenant_id));
end $$;
revoke all on function public.request_newsletter_subscription_v1(uuid, text, text, text, text, uuid) from public, anon, authenticated;
grant execute on function public.request_newsletter_subscription_v1(uuid, text, text, text, text, uuid) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Customer account (customer JWT)
-- ---------------------------------------------------------------------------------------------
-- get_my_newsletter_v1(tenant): {"enabled": false} when the restaurant offers no newsletter (sign-up off, suspended or
-- unknown); otherwise {"enabled": true, "consentVersion", "consentText", "email" (the account's confirmed address or
-- null), "status" (none | pending | confirmed | unsubscribed), "expired" (pending and its link expired)}. Reads only the
-- caller's own address; nothing is written.
create function public.get_my_newsletter_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_email text; v_tenant public.tenants; s public.newsletter_subscribers; begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  select t.* into v_tenant from public.tenants t join public.newsletter_settings n on n.tenant_id = t.id and n.is_enabled
  where t.id = p_tenant_id and t.is_active;
  if v_tenant.id is null then return jsonb_build_object('enabled', false); end if;
  v_email := public.newsletter_account_email();
  if v_email is not null then select * into s from public.newsletter_subscribers where tenant_id = p_tenant_id and email = v_email; end if;
  return jsonb_build_object('enabled', true, 'consentVersion', public.newsletter_consent_version(),
    'consentText', public.newsletter_consent_text(v_tenant.name), 'email', v_email,
    'status', coalesce(s.status, 'none'),
    'expired', coalesce(s.status = 'pending' and (s.token_expires_at is null or s.token_expires_at <= now()), false));
end $$;
revoke all on function public.get_my_newsletter_v1(uuid) from public, anon;
grant execute on function public.get_my_newsletter_v1(uuid) to authenticated;

-- unsubscribe_my_newsletter_v1(tenant): ends the subscription (pending or confirmed) of the account's confirmed e-mail
-- address, like the unsubscribe link; the open confirmation link stops working. Logged with source 'account' and the
-- account. Also while the sign-up is off or the restaurant is suspended. Answer {"status"}: unsubscribed,
-- already_unsubscribed (nothing on the list or already withdrawn), no_email (no confirmed address on the account).
create function public.unsubscribe_my_newsletter_v1(p_tenant_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_email text; s public.newsletter_subscribers; begin
  if auth.uid() is null then raise exception 'authentication required' using errcode = '42501'; end if;
  v_email := public.newsletter_account_email();
  if v_email is null then return jsonb_build_object('status', 'no_email'); end if;
  select * into s from public.newsletter_subscribers where tenant_id = p_tenant_id and email = v_email for update;
  if s.id is null or s.status = 'unsubscribed' then return jsonb_build_object('status', 'already_unsubscribed'); end if;
  perform public.newsletter_unsubscribe(s, 'account', null, auth.uid());
  return jsonb_build_object('status', 'unsubscribed');
end $$;
revoke all on function public.unsubscribe_my_newsletter_v1(uuid) from public, anon;
grant execute on function public.unsubscribe_my_newsletter_v1(uuid) to authenticated;
