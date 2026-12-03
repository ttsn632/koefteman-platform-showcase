-- Werbe-Tracking, step 2 (docs/WERBE_TRACKING.md): the consent banner of the shop and its consent log. The browser pixels
-- of Meta and TikTok load only after the visitor consented, and only for a channel the restaurant switched on with its
-- browser events (step 1, 202610281401_ad_channels.sql). No channel on: no banner, the shop stays free of tracking.
-- * tracking_consent_texts: the banner text and the vendors it names, versioned like the newsletter consent text. The
--   shop shows the current version and sends it back with the decision; a decision on another version is refused, so a
--   new wording (new purposes, server events in step 3) asks every visitor again.
-- * tracking_consent_events: every decision of the banner and of the "Cookie-Einstellungen" (grant, deny, change,
--   withdraw) per random consent ID of the browser, with the choice per vendor, the text version, the source and an
--   HMAC of the client network (as the newsletter consent log does; never the address itself). No name, no e-mail, no
--   plain IP. Closed to every API role; only the ordering Worker writes it (service role, record_tracking_consent_v1).
--   Kept as proof (Art. 7 Abs. 1 DSGVO) until 3 years after the last decision of a consent ID, then deleted
--   (purge_tracking_consent_v1, ordering Worker cron).
-- * get_shop_tracking_config_v1 (anyone): whether the shop shows the banner, the text, the vendors and the pixel IDs of
--   the channels that are on with browser events. Never a token. Google Ads follows in step 4 and is not offered yet.

-- ---------------------------------------------------------------------------------------------
-- Banner texts and consent log
-- ---------------------------------------------------------------------------------------------
create table public.tracking_consent_texts (
  version text primary key check (version ~ '^[a-z0-9-]{4,40}$'),
  -- {name} stands for the restaurant's name.
  text text not null check (length(text) between 50 and 4000),
  -- Per provider: {"name", "company", "purpose"}; the banner names the vendors of the channels that are on.
  vendors jsonb not null check (jsonb_typeof(vendors) = 'object'),
  is_current boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index tracking_consent_texts_current_idx on public.tracking_consent_texts(is_current) where is_current;
alter table public.tracking_consent_texts enable row level security;
revoke all on table public.tracking_consent_texts from anon, authenticated, service_role;
comment on table public.tracking_consent_texts is
  'Versioned text of the shop''s consent banner (Werbe-Tracking) and the vendors it names. A new wording gets a new version and asks again.';

insert into public.tracking_consent_texts(version, text, vendors, is_current) values ('tc-2026-10-28',
  '{name} möchte mit deiner Einwilligung die Werbe-Pixel der unten genannten Anbieter einsetzen. Sie speichern Cookies '
  || 'auf deinem Gerät und übermitteln Angaben zu deinem Besuch an den jeweiligen Anbieter: aufgerufene Seiten, angesehene '
  || 'und in den Warenkorb gelegte Produkte, Bestellwert und Bestellnummer, dazu technische Angaben wie IP-Adresse und '
  || 'Browser. So können wir messen, welche Bestellungen über unsere Werbung entstehen, und dir passende Werbung zeigen. '
  || 'Die Anbieter verarbeiten diese Daten auch außerhalb der EU, insbesondere in den USA. Ohne deine Einwilligung wird '
  || 'nichts davon geladen. Du kannst deine Entscheidung jederzeit unter „Cookie-Einstellungen“ ändern oder widerrufen. '
  || 'Details in der Datenschutzerklärung.',
  jsonb_build_object(
    'meta', jsonb_build_object('name', 'Meta (Facebook, Instagram)', 'company', 'Meta Platforms Ireland Ltd., Dublin, Irland',
      'purpose', 'Meta-Pixel: Erfolgsmessung und Zielgruppen für Werbung auf Facebook und Instagram.'),
    'tiktok', jsonb_build_object('name', 'TikTok', 'company', 'TikTok Technology Limited, Dublin, Irland',
      'purpose', 'TikTok-Pixel: Erfolgsmessung und Zielgruppen für Werbung auf TikTok.'),
    'google_ads', jsonb_build_object('name', 'Google Ads', 'company', 'Google Ireland Limited, Dublin, Irland',
      'purpose', 'Google-Ads-Conversion-Tracking: Erfolgsmessung für Werbung bei Google.')),
  true);

create table public.tracking_consent_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  -- Random ID the browser keeps with its decision (no person behind it).
  consent_id uuid not null,
  -- grant: at least one vendor allowed (first time, or the same choice confirmed again); deny: none allowed and none was;
  -- change: another choice with at least one vendor; withdraw: none allowed after at least one was.
  action text not null check (action in ('grant', 'deny', 'change', 'withdraw')),
  -- The choice per vendor shown, e.g. {"meta": true, "tiktok": false}.
  marketing jsonb not null check (jsonb_typeof(marketing) = 'object'),
  text_version text not null references public.tracking_consent_texts(version),
  source text not null check (source in ('shop_banner', 'shop_settings')),
  -- HMAC of the client network (IPv4 address, IPv6 /64) keyed per restaurant; null without one.
  network_hash bytea,
  -- The moment of the decision itself, so the log keeps its order.
  created_at timestamptz not null default clock_timestamp()
);
create index tracking_consent_events_consent_idx on public.tracking_consent_events(tenant_id, consent_id, created_at desc);
create index tracking_consent_events_created_idx on public.tracking_consent_events(created_at);
alter table public.tracking_consent_events enable row level security;
revoke all on table public.tracking_consent_events from anon, authenticated, service_role;
comment on table public.tracking_consent_events is
  'Proof of the shop''s tracking consent: each decision per consent ID with the choice per vendor, text version, source and a network HMAC. Kept 3 years after the last decision.';

-- ---------------------------------------------------------------------------------------------
-- Rate limit: action tracking_consent, counted per client network
-- ---------------------------------------------------------------------------------------------
alter table public.rate_limit_rules drop constraint rate_limit_rules_action_check;
alter table public.rate_limit_rules add constraint rate_limit_rules_action_check
  check (action in ('order_create','checkout_start','invitation_preview','invitation_accept','address_lookup','cart_quote','coupon_attempt',
    'phone_code_send','newsletter_subscribe','print_poll','tracking_consent'));
-- A household with a few devices decides a few times; nobody fills the log from one network.
insert into public.rate_limit_rules(tenant_id, action, subject, max_hits, window_seconds) values
  (null, 'tracking_consent', 'ip', 30, 600),
  (null, 'tracking_consent', 'ip', 200, 86400);

-- ---------------------------------------------------------------------------------------------
-- Shop: configuration (anyone), decision (ordering Worker), retention (ordering Worker cron)
-- ---------------------------------------------------------------------------------------------
-- The channels whose pixel the shop may load after consent: switched on, browser events on, with a pixel ID, restaurant
-- not suspended. Google Ads joins with step 4 (consent mode v2).
create function public.shop_tracking_channels(p_tenant_id uuid) returns table(provider text, pixel_id text)
language sql stable security definer set search_path = public, pg_temp as $$
  select i.provider, i.configuration ->> 'pixel_id'
  from public.tenant_integrations i join public.tenants t on t.id = i.tenant_id and t.is_active
  where i.tenant_id = p_tenant_id and i.provider in ('meta', 'tiktok') and i.status = 'connected'
    and coalesce((i.configuration ->> 'browser_events')::boolean, true) and nullif(i.configuration ->> 'pixel_id', '') is not null
  order by case i.provider when 'meta' then 1 else 2 end
$$;
revoke all on function public.shop_tracking_channels(uuid) from public, anon, authenticated;

-- get_shop_tracking_config_v1(tenant): {"enabled": false} without a channel (no banner), otherwise {"enabled": true,
-- "textVersion", "text" (with the restaurant's name), "vendors": [{"provider", "name", "company", "purpose"}],
-- "channels": [{"provider", "pixelId"}], "currency"}. Pixel IDs are public anyway (they stand in every page that loads
-- a pixel); tokens never leave Vault.
create function public.get_shop_tracking_config_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce((
    select jsonb_build_object('enabled', true, 'textVersion', x.version,
      'text', replace(x.text, '{name}', coalesce(nullif(btrim(t.name), ''), 'Dieser Shop')),
      'vendors', (select jsonb_agg(jsonb_build_object('provider', c.provider, 'name', x.vendors -> c.provider ->> 'name',
          'company', x.vendors -> c.provider ->> 'company', 'purpose', x.vendors -> c.provider ->> 'purpose')
        order by case c.provider when 'meta' then 1 else 2 end) from public.shop_tracking_channels(t.id) c),
      'channels', (select jsonb_agg(jsonb_build_object('provider', c.provider, 'pixelId', c.pixel_id)
        order by case c.provider when 'meta' then 1 else 2 end) from public.shop_tracking_channels(t.id) c),
      'currency', t.currency)
    from public.tenants t cross join public.tracking_consent_texts x
    where t.id = p_tenant_id and t.is_active and x.is_current
      and exists (select 1 from public.shop_tracking_channels(t.id))), jsonb_build_object('enabled', false))
$$;
revoke all on function public.get_shop_tracking_config_v1(uuid) from public;
grant execute on function public.get_shop_tracking_config_v1(uuid) to anon, authenticated, service_role;

-- record_tracking_consent_v1(tenant, consent id, choice per vendor, text version, source, client ip): the ordering
-- Worker logs a decision of the banner (shop_banner) or of the "Cookie-Einstellungen" (shop_settings). Answer
-- {"status", ...}:
--   recorded: {"action" (grant, deny, change, withdraw), "recordedAt"}.
--   invalid: no consent ID, or the choice is not an object of known vendors with true/false.
--   disabled: restaurant unknown or suspended, or no channel is on and this consent ID never decided (nothing to prove).
--   outdated_consent: the shop showed another text version, or allows a vendor whose channel is not on (any more); the
--     shop loads the configuration again and asks again.
--   rate_limited: {"retryAfterSeconds"}.
-- A refusal to allow is always recorded while the consent ID has a decision, also after the restaurant switched every
-- channel off, so a withdrawal is never lost.
create function public.record_tracking_consent_v1(p_tenant_id uuid, p_consent_id uuid, p_marketing jsonb,
  p_text_version text, p_source text, p_client_ip text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_previous public.tracking_consent_events; v_any boolean; v_previous_any boolean; v_action text; v_wait integer;
  v_event public.tracking_consent_events; begin
  if p_source is null or p_source not in ('shop_banner', 'shop_settings') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if p_consent_id is null or p_marketing is null or jsonb_typeof(p_marketing) <> 'object' or p_marketing = '{}'::jsonb
    or exists (select 1 from jsonb_each(p_marketing) m where m.key not in ('meta', 'tiktok', 'google_ads') or jsonb_typeof(m.value) <> 'boolean') then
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

-- Ordering Worker cron (every 5 minutes): deletes the whole log of a consent ID 3 years after its last decision
-- (limitation period of claims and fines, docs/WERBE_TRACKING.md), a bounded batch at a time. Answer {"events"}.
create function public.purge_tracking_consent_v1() returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_events integer; begin
  delete from public.tracking_consent_events e using (
    select o.tenant_id, o.consent_id from (select distinct tenant_id, consent_id from public.tracking_consent_events
      where created_at < now() - interval '3 years') o
    where not exists (select 1 from public.tracking_consent_events n where n.tenant_id = o.tenant_id and n.consent_id = o.consent_id
      and n.created_at >= now() - interval '3 years')
    limit 1000) old
  where e.tenant_id = old.tenant_id and e.consent_id = old.consent_id;
  get diagnostics v_events = row_count;
  return jsonb_build_object('events', v_events);
end $$;
revoke all on function public.purge_tracking_consent_v1() from public, anon, authenticated;
grant execute on function public.purge_tracking_consent_v1() to service_role;
