-- Werbe-Tracking, step 4 (docs/WERBE_TRACKING.md): Google Ads conversion tracking in the shop with consent mode v2.
-- The Google tag (gtag.js) loads only after the visitor consented to Google Ads, like the Meta and TikTok pixels of step 2
-- (202610281601_tracking_consent.sql), and reports the purchase as a conversion with the final amount and the order ID
-- as transaction ID (Google counts one conversion per transaction ID). Google Ads has no server events (an upload would
-- need the Google Ads API with OAuth and a developer token), so the conversion comes from the browser only.
-- * New banner text tc-2026-10-30: shared intro/outro in text with a {vendors} placeholder; each provider's paragraph
--   lives in vendors.*.banner (Meta/TikTok: pages, products, cart, server purchase, matching ads; Google Ads: only the
--   purchase conversion from the browser — order value and ID, e-mail/phone as hash when enhanced conversions are on —
--   no page/product/cart events and no personalised advertising). get_shop_tracking_config_v1 fills {vendors} only with
--   the paragraphs of the active browser channels. Google's purpose names consent mode. Every visitor is asked again; a
--   decision on an older wording is refused.
-- * shop_tracking_channels and get_shop_tracking_config_v1 offer Google Ads when it is on with browser events, its
--   conversion ID and its conversion label; the shop configuration carries the label and whether enhanced conversions
--   are on. Order: Meta, TikTok, Google Ads. Still never a token.
-- * record_tracking_consent_v1 accepts a grant for Google Ads from then on (it checks the vendors against
--   shop_tracking_channels). Orders write no order_ad_events row for Google Ads (record_order_ad_consent only takes
--   channels with server events, and Google Ads has none).
-- * get_tracking_consent_stats_v1 counts the visitors who allowed Google Ads as well.

-- ---------------------------------------------------------------------------------------------
-- Banner text: intro/outro + one paragraph per provider (assembled for active channels only)
-- ---------------------------------------------------------------------------------------------
update public.tracking_consent_texts set is_current = false where is_current;
insert into public.tracking_consent_texts(version, text, vendors, is_current) values ('tc-2026-10-30',
  '{name} möchte mit deiner Einwilligung die Werbe-Pixel und Tags der unten genannten Anbieter einsetzen. {vendors} '
  || 'Die Anbieter verarbeiten diese Daten auch außerhalb der EU, insbesondere in den USA. Ohne deine Einwilligung wird '
  || 'nichts davon geladen oder gesendet. Du kannst deine Entscheidung jederzeit unter „Cookie-Einstellungen“ ändern '
  || 'oder widerrufen. Details in der Datenschutzerklärung.',
  jsonb_build_object(
    'meta', jsonb_build_object('name', 'Meta (Facebook, Instagram)', 'company', 'Meta Platforms Ireland Ltd., Dublin, Irland',
      'purpose', 'Meta-Pixel und Conversions API: Erfolgsmessung und Zielgruppen für Werbung auf Facebook und Instagram.',
      'banner', 'Meta speichert Cookies auf deinem Gerät und übermittelt Angaben zu deinem Besuch: aufgerufene Seiten, '
        || 'angesehene und in den Warenkorb gelegte Produkte, Bestellwert und Bestellnummer, dazu technische Angaben wie '
        || 'IP-Adresse und Browser. Nach einer Bestellung meldet zusätzlich unser Server den Kauf an Meta, mit deiner '
        || 'E-Mail-Adresse und Telefonnummer nur als verschlüsselter Prüfwert (Hash), damit der Kauf deiner Werbung '
        || 'zugeordnet werden kann. So können wir messen, welche Bestellungen über unsere Werbung entstehen, und dir '
        || 'passende Werbung zeigen.'),
    'tiktok', jsonb_build_object('name', 'TikTok', 'company', 'TikTok Technology Limited, Dublin, Irland',
      'purpose', 'TikTok-Pixel und Events API: Erfolgsmessung und Zielgruppen für Werbung auf TikTok.',
      'banner', 'TikTok speichert Cookies auf deinem Gerät und übermittelt Angaben zu deinem Besuch: aufgerufene Seiten, '
        || 'angesehene und in den Warenkorb gelegte Produkte, Bestellwert und Bestellnummer, dazu technische Angaben wie '
        || 'IP-Adresse und Browser. Nach einer Bestellung meldet zusätzlich unser Server den Kauf an TikTok, mit deiner '
        || 'E-Mail-Adresse und Telefonnummer nur als verschlüsselter Prüfwert (Hash), damit der Kauf deiner Werbung '
        || 'zugeordnet werden kann. So können wir messen, welche Bestellungen über unsere Werbung entstehen, und dir '
        || 'passende Werbung zeigen.'),
    'google_ads', jsonb_build_object('name', 'Google Ads', 'company', 'Google Ireland Limited, Dublin, Irland',
      'purpose', 'Google-Tag mit Consent Mode und erweiterten Conversions: nur Kauf-Conversion (Bestellwert und '
        || 'Bestellnummer, bei erweitertem Abgleich E-Mail und Telefon als Hash); keine Seiten-, Produkt- oder '
        || 'Warenkorb-Ereignisse und keine personalisierte Werbung.',
      'banner', 'Google Ads speichert Cookies für die Conversion-Messung und meldet nur den Kauf aus deinem Browser '
        || '(Bestellwert und Bestellnummer); mit dem erweiterten Abgleich zusätzlich deine E-Mail-Adresse und '
        || 'Telefonnummer nur als Hash. An Google gehen keine Seiten-, Produkt- oder Warenkorb-Ereignisse und keine '
        || 'Daten für personalisierte Werbung.')),
  true);

-- ---------------------------------------------------------------------------------------------
-- Shop configuration with Google Ads
-- ---------------------------------------------------------------------------------------------
-- The channels whose pixel or tag the shop may load after consent: switched on, browser events on, with a pixel ID
-- (Google Ads: conversion ID and conversion label), restaurant not suspended. Meta, TikTok, Google Ads.
create or replace function public.shop_tracking_channels(p_tenant_id uuid) returns table(provider text, pixel_id text)
language sql stable security definer set search_path = public, pg_temp as $$
  select i.provider, i.configuration ->> 'pixel_id'
  from public.tenant_integrations i join public.tenants t on t.id = i.tenant_id and t.is_active
  where i.tenant_id = p_tenant_id and i.provider in ('meta', 'tiktok', 'google_ads') and i.status = 'connected'
    and coalesce((i.configuration ->> 'browser_events')::boolean, true) and nullif(i.configuration ->> 'pixel_id', '') is not null
    and (i.provider <> 'google_ads' or nullif(i.configuration ->> 'conversion_label', '') is not null)
  order by case i.provider when 'meta' then 1 when 'tiktok' then 2 else 3 end
$$;
revoke all on function public.shop_tracking_channels(uuid) from public, anon, authenticated;

-- get_shop_tracking_config_v1(tenant): as before; a Google Ads channel also carries "conversionLabel" and
-- "enhancedConversions" (its advanced matching switch). The banner text fills {vendors} with only the paragraphs of the
-- active browser channels (vendors.*.banner). Conversion ID and label are public anyway (they stand in every page that
-- loads the tag); tokens never leave Vault.
create or replace function public.get_shop_tracking_config_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((
    select jsonb_build_object('enabled', true, 'textVersion', x.version,
      'text', replace(replace(x.text, '{name}', coalesce(nullif(btrim(t.name), ''), 'Dieser Shop')), '{vendors}',
        coalesce((select string_agg(x.vendors -> c.provider ->> 'banner', ' '
            order by case c.provider when 'meta' then 1 when 'tiktok' then 2 else 3 end)
          from public.shop_tracking_channels(t.id) c), '')),
      'vendors', (select jsonb_agg(jsonb_build_object('provider', c.provider, 'name', x.vendors -> c.provider ->> 'name',
          'company', x.vendors -> c.provider ->> 'company', 'purpose', x.vendors -> c.provider ->> 'purpose')
        order by case c.provider when 'meta' then 1 when 'tiktok' then 2 else 3 end) from public.shop_tracking_channels(t.id) c),
      'channels', (select jsonb_agg(jsonb_build_object('provider', c.provider, 'pixelId', c.pixel_id) || case when c.provider = 'google_ads' then
          (select jsonb_build_object('conversionLabel', i.configuration ->> 'conversion_label',
            'enhancedConversions', coalesce((i.configuration ->> 'advanced_matching')::boolean, true))
           from public.tenant_integrations i where i.tenant_id = t.id and i.provider = 'google_ads') else '{}'::jsonb end
        order by case c.provider when 'meta' then 1 when 'tiktok' then 2 else 3 end) from public.shop_tracking_channels(t.id) c),
      'currency', t.currency)
    from public.tenants t cross join public.tracking_consent_texts x
    where t.id = p_tenant_id and t.is_active and x.is_current
      and exists (select 1 from public.shop_tracking_channels(t.id))), jsonb_build_object('enabled', false))
$$;
revoke all on function public.get_shop_tracking_config_v1(uuid) from public;
grant execute on function public.get_shop_tracking_config_v1(uuid) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Marketing -> Statistiken: Google Ads among the vendors allowed
-- ---------------------------------------------------------------------------------------------
-- get_tracking_consent_stats_v1(tenant, from, to, source): as in step 3; "allowed" is {"any", "meta", "tiktok",
-- "google_ads"}. Google Ads has no purchase events of the server, so "purchases" names Meta and TikTok only.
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
    'active', exists (select 1 from public.tenant_integrations i where i.tenant_id = p_tenant_id and i.provider in ('meta', 'tiktok', 'google_ads') and i.status = 'connected'),
    'decisions', (select jsonb_build_object('grant', count(*) filter (where action = 'grant'), 'deny', count(*) filter (where action = 'deny'),
      'change', count(*) filter (where action = 'change'), 'withdraw', count(*) filter (where action = 'withdraw')) from ev),
    'visitors', (select count(*) from latest),
    'allowed', (select jsonb_build_object(
      'any', count(*) filter (where exists (select 1 from jsonb_each(l.marketing) m where m.value = 'true'::jsonb)),
      'meta', count(*) filter (where l.marketing -> 'meta' = 'true'::jsonb), 'tiktok', count(*) filter (where l.marketing -> 'tiktok' = 'true'::jsonb),
      'google_ads', count(*) filter (where l.marketing -> 'google_ads' = 'true'::jsonb)) from latest l),
    'purchases', coalesce((select jsonb_agg(jsonb_build_object('provider', p.provider, 'sent', p.sent, 'test', p.test, 'waiting', p.waiting,
      'skipped', p.skipped, 'failed', p.failed) order by case p.provider when 'meta' then 1 else 2 end) from purchases p), '[]'::jsonb))
  into v_result;
  return v_result;
end $$;
revoke all on function public.get_tracking_consent_stats_v1(uuid, date, date, text) from public, anon;
grant execute on function public.get_tracking_consent_stats_v1(uuid, date, date, text) to authenticated;
