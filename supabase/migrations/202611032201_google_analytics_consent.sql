-- Werbe-Tracking, step 5 (docs/WERBE_TRACKING.md): Google Analytics 4 as a fourth channel, in its own banner category
-- "Statistik", and ad channels set by people only.
-- * tenant_integrations gets the provider 'google_analytics'. configuration holds only its measurement ID (G-…) in
--   pixel_id and the browser_events switch; like Google Ads it has no token, no server events and no test code.
-- * Owners and admins set it up under Integrationen like the other channels (get_ad_channels_v1 lists it last).
--   set_ad_channel_v1 refuses a caller that declares itself as AI for every channel: which tracker runs in the shop is
--   the owner's decision (docs/SECURITY_INTEGRATIONS.md, KI-Grenze); the AI still reads the channels and may remove a
--   token (clear_ad_channel_token_v1), which only stops server events.
-- * Banner design of the owner (04.11.2026): a small card with a short first layer ("🍪 Cookies · Warenkorb und Login
--   brauchen sie. Werbung messen wir nur mit deinem OK.", new column tracking_consent_texts.summary), "Ablehnen" and
--   "Akzeptieren" of equal size and weight, "Einstellungen" with Notwendig, Statistik and Marketing.
-- * New banner text tc-2026-11-04: the same paragraphs for Meta, TikTok and Google Ads, plus one for Google Analytics
--   (pages, products, cart and purchases for usage statistics, without Google signals and without personalised
--   advertising). Every visitor is asked again; a decision on an older wording is refused.
-- * shop_tracking_channels and get_shop_tracking_config_v1 offer Google Analytics when it is on with browser events and
--   its measurement ID; each vendor carries its banner category ('marketing' or 'statistics'). Order: Meta, TikTok,
--   Google Ads, Google Analytics. Still never a token.
-- * record_tracking_consent_v1 accepts a choice for google_analytics (the log keeps the choice per vendor in the
--   column "marketing", whatever the category). Orders write no order_ad_events row for it (record_order_ad_consent
--   only takes Meta and TikTok).
-- * get_tracking_consent_stats_v1 counts the visitors who allowed Google Analytics per vendor; allowed.any ("Werbung
--   erlaubt" in the admin) counts only the advertising vendors Meta, TikTok and Google Ads, never Statistik.

alter table public.tenant_integrations drop constraint tenant_integrations_provider_check;
alter table public.tenant_integrations add constraint tenant_integrations_provider_check
  check (provider in ('stripe','paypal','hellocash','lexware_office','document_ai','meta','tiktok','google_ads','sumup','google_analytics'));

-- ---------------------------------------------------------------------------------------------
-- Admin: the channel's state and settings
-- ---------------------------------------------------------------------------------------------
-- As in step 1; Google Analytics, like Google Ads, has no server events, token or test code.
create or replace function public.ad_channel_json(p_tenant_id uuid, p_provider text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select jsonb_build_object(
  'provider', p_provider,
  'status', coalesce(i.status, 'not_connected'),
  'enabled', coalesce(i.status = 'connected', false),
  'pixelId', i.configuration ->> 'pixel_id',
  'conversionLabel', i.configuration ->> 'conversion_label',
  'browserEvents', coalesce((i.configuration ->> 'browser_events')::boolean, true),
  'serverEvents', coalesce((i.configuration ->> 'server_events')::boolean, p_provider in ('meta','tiktok')),
  'advancedMatching', coalesce((i.configuration ->> 'advanced_matching')::boolean, true),
  'testMode', coalesce((i.configuration ->> 'test_mode')::boolean, false),
  'testEventCode', i.configuration ->> 'test_event_code',
  'tokenStored', r.vault_secret_id is not null,
  'tokenUpdatedAt', r.updated_at,
  'tokenVerifiedAt', i.configuration ->> 'token_verified_at',
  'lastTestAt', i.configuration ->> 'last_test_at',
  'lastTestOk', (i.configuration ->> 'last_test_ok')::boolean,
  'lastError', i.last_error,
  'updatedAt', i.updated_at,
  'supportsToken', p_provider in ('meta','tiktok'),
  'supportsTestCode', p_provider in ('meta','tiktok'))
from (select 1) one
left join public.tenant_integrations i on i.tenant_id = p_tenant_id and i.provider = p_provider
left join public.tenant_integration_secrets r on r.tenant_id = p_tenant_id and r.provider = p_provider;
$$;
revoke all on function public.ad_channel_json(uuid, text) from public, anon, authenticated;

-- The four channels of a restaurant. Owners and admins (also via API and AI); readable while suspended (canEdit false).
create or replace function public.get_ad_channels_v1(p_tenant_id uuid, p_source text default 'api') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_source is null or p_source not in ('admin_ui','api','ai') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'Only owners and admins may view the ad channels' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'channels', jsonb_build_array(public.ad_channel_json(p_tenant_id, 'meta'), public.ad_channel_json(p_tenant_id, 'tiktok'),
      public.ad_channel_json(p_tenant_id, 'google_ads'), public.ad_channel_json(p_tenant_id, 'google_analytics')),
    'canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'));
end $$;
revoke all on function public.get_ad_channels_v1(uuid, text) from public, anon;
grant execute on function public.get_ad_channels_v1(uuid, text) to authenticated;

-- As in step 1, plus Google Analytics (measurement ID G-…; no label, server events or test mode). A caller that declares
-- itself as AI is refused (42501, hint ai_not_allowed): the owner or an admin decides which tracker runs in the shop.
create or replace function public.set_ad_channel_v1(
  p_tenant_id uuid, p_provider text, p_pixel_id text default null, p_enabled boolean default null,
  p_browser boolean default null, p_server boolean default null, p_advanced_matching boolean default null,
  p_test_mode boolean default null, p_test_event_code text default null, p_conversion_label text default null,
  p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.tenant_integrations%rowtype; v_conf jsonb; v_pixel text; v_label text; v_code text;
  v_enabled boolean; v_status text; v_test boolean; v_before jsonb; v_after jsonb; v_google boolean; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_source = 'ai' then
    raise exception 'Ad channels are set up by owners and admins only' using errcode = '42501', hint = 'ai_not_allowed';
  end if;
  if p_provider is null or p_provider not in ('meta','tiktok','google_ads','google_analytics') then
    raise exception 'Unsupported ad channel' using errcode = '22023';
  end if;
  v_google := p_provider in ('google_ads','google_analytics');
  insert into public.tenant_integrations(tenant_id, provider, status) values (p_tenant_id, p_provider, 'not_connected')
  on conflict (tenant_id, provider) do nothing;
  select * into v_prev from public.tenant_integrations where tenant_id = p_tenant_id and provider = p_provider for update;
  v_before := public.ad_channel_json(p_tenant_id, p_provider);
  v_conf := v_prev.configuration;

  v_pixel := case when p_pixel_id is null then v_conf ->> 'pixel_id' else nullif(btrim(p_pixel_id), '') end;
  if v_pixel is not null and v_pixel !~ (case p_provider when 'meta' then '^[0-9]{6,20}$'
                                                         when 'tiktok' then '^[A-Za-z0-9]{8,40}$'
                                                         when 'google_ads' then '^AW-[0-9]{6,20}$'
                                                         else '^G-[A-Z0-9]{4,20}$' end) then
    raise exception 'Invalid pixel ID' using errcode = '22023', hint = 'invalid_pixel_id';
  end if;
  v_label := case when p_conversion_label is null then v_conf ->> 'conversion_label' else nullif(btrim(p_conversion_label), '') end;
  if v_label is not null and (p_provider <> 'google_ads' or v_label !~ '^[A-Za-z0-9_-]{4,64}$') then
    raise exception 'Invalid conversion label' using errcode = '22023', hint = 'invalid_conversion_label';
  end if;
  v_code := case when p_test_event_code is null then v_conf ->> 'test_event_code' else nullif(btrim(p_test_event_code), '') end;
  if v_code is not null and (v_google or v_code !~ '^[A-Za-z0-9_-]{4,64}$') then
    raise exception 'Invalid test event code' using errcode = '22023', hint = 'invalid_test_event_code';
  end if;
  if v_google and (p_server or p_test_mode) then
    raise exception 'Google Ads and Google Analytics have no server events and no test mode' using errcode = '22023', hint = 'not_supported';
  end if;
  v_test := coalesce(p_test_mode, (v_conf ->> 'test_mode')::boolean, false);
  if v_test and v_code is null then
    raise exception 'Test mode needs a test event code' using errcode = '22023', hint = 'test_code_missing';
  end if;

  -- Switching on needs the ID; removing the ID of a channel that is on switches it off.
  if p_enabled and (v_pixel is null or (p_provider = 'google_ads' and v_label is null)) then
    raise exception 'A channel can only be switched on with its ID' using errcode = '22023', hint = 'pixel_id_missing';
  end if;
  v_enabled := coalesce(p_enabled, v_prev.status = 'connected') and v_pixel is not null and (p_provider <> 'google_ads' or v_label is not null);
  v_status := case when v_pixel is null then 'not_connected' when v_enabled then 'connected' else 'disabled' end;

  v_conf := v_conf || jsonb_build_object(
    'pixel_id', v_pixel,
    'conversion_label', case when p_provider = 'google_ads' then v_label end,
    'browser_events', coalesce(p_browser, (v_conf ->> 'browser_events')::boolean, true),
    'server_events', case when v_google then false else coalesce(p_server, (v_conf ->> 'server_events')::boolean, true) end,
    'advanced_matching', coalesce(p_advanced_matching, (v_conf ->> 'advanced_matching')::boolean, true),
    'test_mode', v_test,
    'test_event_code', v_code);
  if v_pixel is distinct from v_prev.configuration ->> 'pixel_id' then
    v_conf := v_conf - 'last_test_at' - 'last_test_ok' - 'token_verified_at';
  end if;
  update public.tenant_integrations set configuration = jsonb_strip_nulls(v_conf), status = v_status,
    connected_at = case when v_status <> 'connected' then null else coalesce(v_prev.connected_at, now()) end,
    last_error = case when v_pixel is distinct from v_prev.configuration ->> 'pixel_id' then null else v_prev.last_error end,
    updated_at = now()
  where id = v_prev.id;

  v_after := public.ad_channel_json(p_tenant_id, p_provider);
  if (v_before - 'updatedAt' - 'lastError' - 'lastTestAt' - 'lastTestOk') is distinct from (v_after - 'updatedAt' - 'lastError' - 'lastTestAt' - 'lastTestOk') then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'ad_channel.updated', p_provider,
      v_before - 'updatedAt' - 'tokenUpdatedAt' - 'supportsToken' - 'supportsTestCode',
      v_after - 'updatedAt' - 'tokenUpdatedAt' - 'supportsToken' - 'supportsTestCode');
  end if;
  return v_after;
end $$;
revoke all on function public.set_ad_channel_v1(uuid, text, text, boolean, boolean, boolean, boolean, boolean, text, text, text) from public, anon;
grant execute on function public.set_ad_channel_v1(uuid, text, text, boolean, boolean, boolean, boolean, boolean, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Banner text tc-2026-11-04: the paragraphs of tc-2026-10-30 plus Google Analytics
-- ---------------------------------------------------------------------------------------------
-- summary: the short first layer of the banner ("🍪 Cookies · …", owner's wording); the full text with one paragraph per
-- active vendor stands in the settings. Both are part of the version the visitor decides on.
alter table public.tracking_consent_texts add column summary text check (summary is null or length(summary) between 20 and 400);
update public.tracking_consent_texts set is_current = false where is_current;
insert into public.tracking_consent_texts(version, summary, text, vendors, is_current)
select 'tc-2026-11-04', 'Warenkorb und Login brauchen sie. Werbung messen wir nur mit deinem OK.',
  '{name} möchte mit deiner Einwilligung die Pixel und Tags der unten genannten Anbieter einsetzen. {vendors} '
  || 'Die Anbieter verarbeiten diese Daten auch außerhalb der EU, insbesondere in den USA. Ohne deine Einwilligung wird '
  || 'nichts davon geladen oder gesendet. Du kannst deine Entscheidung jederzeit unter „Cookie-Einstellungen“ ändern '
  || 'oder widerrufen. Details in der Datenschutzerklärung.',
  x.vendors || jsonb_build_object(
    'google_analytics', jsonb_build_object('name', 'Google Analytics', 'company', 'Google Ireland Limited, Dublin, Irland',
      'purpose', 'Google Analytics 4 mit Consent Mode: Statistik, wie der Shop genutzt wird (Seiten, Produkte, Warenkorb, '
        || 'Käufe); ohne Google-Signale und ohne personalisierte Werbung.',
      'banner', 'Google Analytics speichert Cookies auf deinem Gerät und übermittelt Angaben zu deinem Besuch an Google: '
        || 'aufgerufene Seiten, angesehene und in den Warenkorb gelegte Produkte, Bestellwert und Bestellnummer, dazu '
        || 'technische Angaben wie IP-Adresse, Browser und Gerät. So sehen wir in zusammengefassten Statistiken, wie unser '
        || 'Shop genutzt wird. Google-Signale und Daten für personalisierte Werbung sind dabei ausgeschaltet.')),
  true
from public.tracking_consent_texts x where x.version = 'tc-2026-10-30';

-- ---------------------------------------------------------------------------------------------
-- Shop configuration with Google Analytics and the banner category of each vendor
-- ---------------------------------------------------------------------------------------------
-- The channels whose pixel or tag the shop may load after consent: switched on, browser events on, with an ID (Google
-- Ads: conversion ID and label), restaurant not suspended. Meta, TikTok, Google Ads, Google Analytics.
create or replace function public.shop_tracking_channels(p_tenant_id uuid) returns table(provider text, pixel_id text)
language sql stable security definer set search_path = public, pg_temp as $$
  select i.provider, i.configuration ->> 'pixel_id'
  from public.tenant_integrations i join public.tenants t on t.id = i.tenant_id and t.is_active
  where i.tenant_id = p_tenant_id and i.provider in ('meta', 'tiktok', 'google_ads', 'google_analytics') and i.status = 'connected'
    and coalesce((i.configuration ->> 'browser_events')::boolean, true) and nullif(i.configuration ->> 'pixel_id', '') is not null
    and (i.provider <> 'google_ads' or nullif(i.configuration ->> 'conversion_label', '') is not null)
  order by case i.provider when 'meta' then 1 when 'tiktok' then 2 when 'google_ads' then 3 else 4 end
$$;
revoke all on function public.shop_tracking_channels(uuid) from public, anon, authenticated;

-- get_shop_tracking_config_v1(tenant): as in step 4, plus "summary" (the first layer's short text) and per vendor
-- "category": "statistics" for Google Analytics, "marketing" otherwise (the settings group the switches by it).
-- Measurement IDs are public anyway.
create or replace function public.get_shop_tracking_config_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((
    select jsonb_build_object('enabled', true, 'textVersion', x.version, 'summary', x.summary,
      'text', replace(replace(x.text, '{name}', coalesce(nullif(btrim(t.name), ''), 'Dieser Shop')), '{vendors}',
        coalesce((select string_agg(x.vendors -> c.provider ->> 'banner', ' '
            order by case c.provider when 'meta' then 1 when 'tiktok' then 2 when 'google_ads' then 3 else 4 end)
          from public.shop_tracking_channels(t.id) c), '')),
      'vendors', (select jsonb_agg(jsonb_build_object('provider', c.provider, 'name', x.vendors -> c.provider ->> 'name',
          'company', x.vendors -> c.provider ->> 'company', 'purpose', x.vendors -> c.provider ->> 'purpose',
          'category', case when c.provider = 'google_analytics' then 'statistics' else 'marketing' end)
        order by case c.provider when 'meta' then 1 when 'tiktok' then 2 when 'google_ads' then 3 else 4 end) from public.shop_tracking_channels(t.id) c),
      'channels', (select jsonb_agg(jsonb_build_object('provider', c.provider, 'pixelId', c.pixel_id) || case when c.provider = 'google_ads' then
          (select jsonb_build_object('conversionLabel', i.configuration ->> 'conversion_label',
            'enhancedConversions', coalesce((i.configuration ->> 'advanced_matching')::boolean, true))
           from public.tenant_integrations i where i.tenant_id = t.id and i.provider = 'google_ads') else '{}'::jsonb end
        order by case c.provider when 'meta' then 1 when 'tiktok' then 2 when 'google_ads' then 3 else 4 end) from public.shop_tracking_channels(t.id) c),
      'currency', t.currency)
    from public.tenants t cross join public.tracking_consent_texts x
    where t.id = p_tenant_id and t.is_active and x.is_current
      and exists (select 1 from public.shop_tracking_channels(t.id))), jsonb_build_object('enabled', false))
$$;
revoke all on function public.get_shop_tracking_config_v1(uuid) from public;
grant execute on function public.get_shop_tracking_config_v1(uuid) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Consent log: a choice for Google Analytics
-- ---------------------------------------------------------------------------------------------
-- As in step 2, with google_analytics among the vendors a choice may name.
create or replace function public.record_tracking_consent_v1(p_tenant_id uuid, p_consent_id uuid, p_marketing jsonb,
  p_text_version text, p_source text, p_client_ip text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_previous public.tracking_consent_events; v_any boolean; v_previous_any boolean; v_action text; v_wait integer;
  v_event public.tracking_consent_events; begin
  if p_source is null or p_source not in ('shop_banner', 'shop_settings') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if p_consent_id is null or p_marketing is null or jsonb_typeof(p_marketing) <> 'object' or p_marketing = '{}'::jsonb
    or exists (select 1 from jsonb_each(p_marketing) m where m.key not in ('meta', 'tiktok', 'google_ads', 'google_analytics')
      or jsonb_typeof(m.value) <> 'boolean') then
    return jsonb_build_object('status', 'invalid');
  end if;
  if not exists (select 1 from public.tenants where id = p_tenant_id and is_active) then return jsonb_build_object('status', 'disabled'); end if;
  select * into v_previous from public.tracking_consent_events where tenant_id = p_tenant_id and consent_id = p_consent_id
  order by created_at desc, id desc limit 1;
  if v_previous.id is null and not exists (select 1 from public.shop_tracking_channels(p_tenant_id)) then
    return jsonb_build_object('status', 'disabled');
  end if;
  if p_text_version is distinct from (select version from public.tracking_consent_texts where is_current) then
    return jsonb_build_object('status', 'outdated_consent');
  end if;
  if exists (select 1 from jsonb_each(p_marketing) m where m.value = 'true'::jsonb
      and m.key not in (select c.provider from public.shop_tracking_channels(p_tenant_id) c)) then
    return jsonb_build_object('status', 'outdated_consent');
  end if;
  v_wait := public.rate_limit_hit(null, 'tracking_consent', 'ip', public.rate_limit_network(p_client_ip));
  if v_wait > 0 then return jsonb_build_object('status', 'rate_limited', 'retryAfterSeconds', v_wait); end if;

  v_any := exists (select 1 from jsonb_each(p_marketing) m where m.value = 'true'::jsonb);
  v_previous_any := coalesce(exists (select 1 from jsonb_each(v_previous.marketing) m where m.value = 'true'::jsonb), false);
  v_action := case
    when v_any and (v_previous.id is null or not v_previous_any or v_previous.marketing = p_marketing) then 'grant'
    when v_any then 'change'
    when v_previous_any then 'withdraw'
    else 'deny' end;
  insert into public.tracking_consent_events(tenant_id, consent_id, action, marketing, text_version, source, network_hash)
  values (p_tenant_id, p_consent_id, v_action, p_marketing, p_text_version, p_source, public.newsletter_network_hash(p_tenant_id, p_client_ip))
  returning * into v_event;
  return jsonb_build_object('status', 'recorded', 'action', v_action, 'recordedAt', v_event.created_at);
end $$;
revoke all on function public.record_tracking_consent_v1(uuid, uuid, jsonb, text, text, text) from public, anon, authenticated;
grant execute on function public.record_tracking_consent_v1(uuid, uuid, jsonb, text, text, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Marketing -> Statistiken: Google Analytics among the vendors allowed
-- ---------------------------------------------------------------------------------------------
-- As in step 4; "allowed" also has "google_analytics", and a Google Analytics channel that is on makes the block active.
create or replace function public.get_tracking_consent_stats_v1(p_tenant_id uuid, p_from date, p_to date, p_source text default 'api')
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
    'active', exists (select 1 from public.tenant_integrations i where i.tenant_id = p_tenant_id
      and i.provider in ('meta', 'tiktok', 'google_ads', 'google_analytics') and i.status = 'connected'),
    'decisions', (select jsonb_build_object('grant', count(*) filter (where action = 'grant'), 'deny', count(*) filter (where action = 'deny'),
      'change', count(*) filter (where action = 'change'), 'withdraw', count(*) filter (where action = 'withdraw')) from ev),
    'visitors', (select count(*) from latest),
    'allowed', (select jsonb_build_object(
      'any', count(*) filter (where l.marketing -> 'meta' = 'true'::jsonb or l.marketing -> 'tiktok' = 'true'::jsonb
        or l.marketing -> 'google_ads' = 'true'::jsonb),
      'meta', count(*) filter (where l.marketing -> 'meta' = 'true'::jsonb), 'tiktok', count(*) filter (where l.marketing -> 'tiktok' = 'true'::jsonb),
      'google_ads', count(*) filter (where l.marketing -> 'google_ads' = 'true'::jsonb),
      'google_analytics', count(*) filter (where l.marketing -> 'google_analytics' = 'true'::jsonb)) from latest l),
    'purchases', coalesce((select jsonb_agg(jsonb_build_object('provider', p.provider, 'sent', p.sent, 'test', p.test, 'waiting', p.waiting,
      'skipped', p.skipped, 'failed', p.failed) order by case p.provider when 'meta' then 1 else 2 end) from purchases p), '[]'::jsonb))
  into v_result;
  return v_result;
end $$;
revoke all on function public.get_tracking_consent_stats_v1(uuid, date, date, text) from public, anon;
grant execute on function public.get_tracking_consent_stats_v1(uuid, date, date, text) to authenticated;
