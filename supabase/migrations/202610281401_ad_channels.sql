-- Werbe-Tracking, step 1 (docs/WERBE_TRACKING.md): the ad channels Meta (Facebook/Instagram), TikTok and Google Ads
-- as tenant integrations, set up by owners and admins in the admin. The shop does not use them yet: no banner, no pixel
-- and no server event before the consent steps that follow (tracking consent, browser pixels, server purchase events).
-- * tenant_integrations gets the providers 'meta', 'tiktok' and 'google_ads'. configuration holds only non-secret
--   settings: pixel_id (Meta dataset ID, TikTok pixel code, Google Ads conversion ID AW-...), conversion_label (Google
--   Ads), browser_events, server_events, advanced_matching (on by default; used only with consent), test_mode,
--   test_event_code, and the last test (last_test_at, last_test_ok). status is the on/off switch: 'connected' (on),
--   'disabled' (off), 'not_connected' (no pixel ID). external_account_id stays empty: one pixel may serve several
--   restaurants of one owner, so it binds nothing.
-- * The access tokens of the Meta Conversions API and the TikTok Events API live in Supabase Vault only
--   (tenant_integration_secrets, closed to every API role), like the PayPal secret and the HelloCash token. The admin
--   Worker checks a token (Meta: with the Graph API) and stores it through save_ad_channel_token_v1, which refuses a
--   caller that declares itself as AI. No RPC returns a token to a browser; get_ad_channels_v1 says only whether one
--   is stored. Only the service role reads it back (ad_channel_token_v1) for test events and, later, server events.
-- * Owners and admins read and change the channels through the member RPCs below (admin UI, API and AI alike, with
--   p_source); every change is audited in tenant_admin_audit_events without any token. Suspended restaurants read only.

alter table public.tenant_integrations drop constraint tenant_integrations_provider_check;
alter table public.tenant_integrations add constraint tenant_integrations_provider_check
  check (provider in ('stripe','paypal','hellocash','lexware_office','document_ai','meta','tiktok','google_ads'));
alter table public.tenant_integration_secrets drop constraint tenant_integration_secrets_provider_check;
alter table public.tenant_integration_secrets add constraint tenant_integration_secrets_provider_check
  check (provider in ('paypal','hellocash','meta','tiktok'));
comment on table public.tenant_integration_secrets is
  'Vault references of tenant integration secrets (PayPal direct-mode client secret, HelloCash API token, Meta and TikTok access tokens). No API role may read it.';

-- The non-secret state of one channel as the admin shows it. Never a token: only whether one is stored.
create function public.ad_channel_json(p_tenant_id uuid, p_provider text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select jsonb_build_object(
  'provider', p_provider,
  'status', coalesce(i.status, 'not_connected'),
  'enabled', coalesce(i.status = 'connected', false),
  'pixelId', i.configuration ->> 'pixel_id',
  'conversionLabel', i.configuration ->> 'conversion_label',
  'browserEvents', coalesce((i.configuration ->> 'browser_events')::boolean, true),
  'serverEvents', coalesce((i.configuration ->> 'server_events')::boolean, p_provider <> 'google_ads'),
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
  -- What the channel offers: Google Ads has no server events (no token) and no test event code.
  'supportsToken', p_provider in ('meta','tiktok'),
  'supportsTestCode', p_provider in ('meta','tiktok'))
from (select 1) one
left join public.tenant_integrations i on i.tenant_id = p_tenant_id and i.provider = p_provider
left join public.tenant_integration_secrets r on r.tenant_id = p_tenant_id and r.provider = p_provider;
$$;
revoke all on function public.ad_channel_json(uuid, text) from public, anon, authenticated;

-- The three channels of a restaurant. Owners and admins; readable while the restaurant is suspended (canEdit false).
create function public.get_ad_channels_v1(p_tenant_id uuid, p_source text default 'api') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_source is null or p_source not in ('admin_ui','api','ai') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'Only owners and admins may view the ad channels' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'channels', jsonb_build_array(public.ad_channel_json(p_tenant_id, 'meta'), public.ad_channel_json(p_tenant_id, 'tiktok'),
      public.ad_channel_json(p_tenant_id, 'google_ads')),
    'canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'));
end $$;
revoke all on function public.get_ad_channels_v1(uuid, text) from public, anon;
grant execute on function public.get_ad_channels_v1(uuid, text) to authenticated;

-- Changes the settings of one channel. A null argument keeps the current value; '' clears a text (pixel ID, label,
-- test code). A channel can only be on with a pixel ID (and, for Google Ads, a conversion label); without a pixel ID it
-- is 'not_connected', and removing the ID of a channel that is on switches it off. A new channel starts switched off, with browser events, server events (Meta, TikTok) and
-- advanced matching on and test mode off. Test mode needs a test event code; Google Ads has neither server events nor a
-- test code. Audited as ad_channel.updated when something changed.
create function public.set_ad_channel_v1(
  p_tenant_id uuid, p_provider text, p_pixel_id text default null, p_enabled boolean default null,
  p_browser boolean default null, p_server boolean default null, p_advanced_matching boolean default null,
  p_test_mode boolean default null, p_test_event_code text default null, p_conversion_label text default null,
  p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.tenant_integrations%rowtype; v_conf jsonb; v_pixel text; v_label text; v_code text;
  v_enabled boolean; v_status text; v_test boolean; v_before jsonb; v_after jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_provider is null or p_provider not in ('meta','tiktok','google_ads') then raise exception 'Unsupported ad channel' using errcode = '22023'; end if;
  insert into public.tenant_integrations(tenant_id, provider, status) values (p_tenant_id, p_provider, 'not_connected')
  on conflict (tenant_id, provider) do nothing;
  select * into v_prev from public.tenant_integrations where tenant_id = p_tenant_id and provider = p_provider for update;
  v_before := public.ad_channel_json(p_tenant_id, p_provider);
  v_conf := v_prev.configuration;

  v_pixel := case when p_pixel_id is null then v_conf ->> 'pixel_id' else nullif(btrim(p_pixel_id), '') end;
  if v_pixel is not null and v_pixel !~ (case p_provider when 'meta' then '^[0-9]{6,20}$'
                                                         when 'tiktok' then '^[A-Za-z0-9]{8,40}$'
                                                         else '^AW-[0-9]{6,20}$' end) then
    raise exception 'Invalid pixel ID' using errcode = '22023', hint = 'invalid_pixel_id';
  end if;
  v_label := case when p_conversion_label is null then v_conf ->> 'conversion_label' else nullif(btrim(p_conversion_label), '') end;
  if v_label is not null and (p_provider <> 'google_ads' or v_label !~ '^[A-Za-z0-9_-]{4,64}$') then
    raise exception 'Invalid conversion label' using errcode = '22023', hint = 'invalid_conversion_label';
  end if;
  v_code := case when p_test_event_code is null then v_conf ->> 'test_event_code' else nullif(btrim(p_test_event_code), '') end;
  if v_code is not null and (p_provider = 'google_ads' or v_code !~ '^[A-Za-z0-9_-]{4,64}$') then
    raise exception 'Invalid test event code' using errcode = '22023', hint = 'invalid_test_event_code';
  end if;
  if p_provider = 'google_ads' and (p_server or p_test_mode) then
    raise exception 'Google Ads has no server events and no test mode' using errcode = '22023', hint = 'not_supported';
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
    'server_events', case when p_provider = 'google_ads' then false else coalesce(p_server, (v_conf ->> 'server_events')::boolean, true) end,
    'advanced_matching', coalesce(p_advanced_matching, (v_conf ->> 'advanced_matching')::boolean, true),
    'test_mode', v_test,
    'test_event_code', v_code);
  -- A new pixel ID makes the last test and token verification for the old ID meaningless.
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

-- Stores or replaces the access token after the admin Worker checked it (p_verified: the provider accepted it for this
-- pixel). Tokens are entered in the secure admin form only, so a caller that declares p_source 'ai' is refused; like
-- the legal text token (docs/LEGAL_TEXTS.md) this stops a well-behaved AI client, the role check is the boundary.
-- Service role only. Audited without the token.
create function public.save_ad_channel_token_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_provider text, p_token text, p_verified boolean default false, p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev public.tenant_integrations%rowtype; v_secret uuid; v_had boolean; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  if p_source = 'ai' then raise exception 'Access tokens are entered in the admin UI only' using errcode = '42501'; end if;
  if p_provider is null or p_provider not in ('meta','tiktok') then raise exception 'Unsupported ad channel' using errcode = '22023'; end if;
  if p_token is null or length(p_token) not between 20 and 2048 or p_token !~ '^[A-Za-z0-9._~+/=|-]+$' then
    raise exception 'Invalid access token' using errcode = '22023', hint = 'invalid_token';
  end if;
  insert into public.tenant_integrations(tenant_id, provider, status) values (p_tenant_id, p_provider, 'not_connected')
  on conflict (tenant_id, provider) do nothing;
  select * into v_prev from public.tenant_integrations where tenant_id = p_tenant_id and provider = p_provider for update;
  select vault_secret_id into v_secret from public.tenant_integration_secrets where tenant_id = p_tenant_id and provider = p_provider for update;
  v_had := v_secret is not null;
  if v_secret is null then
    v_secret := vault.create_secret(p_token, p_provider || '_access_token:' || p_tenant_id::text, 'Access token of the ' || p_provider || ' ad channel');
    insert into public.tenant_integration_secrets(tenant_id, provider, vault_secret_id) values (p_tenant_id, p_provider, v_secret);
  else
    perform vault.update_secret(v_secret, p_token);
    update public.tenant_integration_secrets set updated_at = now() where tenant_id = p_tenant_id and provider = p_provider;
  end if;
  update public.tenant_integrations set
    configuration = case when coalesce(p_verified, false) then configuration || jsonb_build_object('token_verified_at', now())
                         else configuration - 'token_verified_at' end - 'last_test_at' - 'last_test_ok',
    last_error = null, updated_at = now()
  where id = v_prev.id;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, p_actor_user_id, v_role, p_source, 'integration.credentials_saved', p_provider,
    jsonb_build_object('tokenStored', v_had), jsonb_build_object('tokenStored', true, 'verified', coalesce(p_verified, false)));
  return public.ad_channel_json(p_tenant_id, p_provider);
end $$;
revoke all on function public.save_ad_channel_token_v1(uuid, uuid, text, text, boolean, text) from public, anon, authenticated;
grant execute on function public.save_ad_channel_token_v1(uuid, uuid, text, text, boolean, text) to service_role;

-- Removes the access token from Vault (server events stop until a new one is stored). Member RPC, also for the AI.
create function public.clear_ad_channel_token_v1(p_tenant_id uuid, p_provider text, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_secret uuid; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_provider is null or p_provider not in ('meta','tiktok') then raise exception 'Unsupported ad channel' using errcode = '22023'; end if;
  perform 1 from public.tenant_integrations where tenant_id = p_tenant_id and provider = p_provider for update;
  delete from public.tenant_integration_secrets where tenant_id = p_tenant_id and provider = p_provider returning vault_secret_id into v_secret;
  if v_secret is not null then
    delete from vault.secrets where id = v_secret;
    update public.tenant_integrations set configuration = configuration - 'token_verified_at' - 'last_test_at' - 'last_test_ok',
      last_error = null, updated_at = now()
    where tenant_id = p_tenant_id and provider = p_provider;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source, 'integration.credentials_cleared', p_provider,
      jsonb_build_object('tokenStored', true), jsonb_build_object('tokenStored', false));
  end if;
  return public.ad_channel_json(p_tenant_id, p_provider);
end $$;
revoke all on function public.clear_ad_channel_token_v1(uuid, text, text) from public, anon;
grant execute on function public.clear_ad_channel_token_v1(uuid, text, text) to authenticated;

-- The only way to a token: for the admin Worker's test events (and later the server events). Null without a token or
-- for a suspended restaurant. Service role only.
create function public.ad_channel_token_v1(p_tenant_id uuid, p_provider text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
select jsonb_build_object('token', s.decrypted_secret, 'pixelId', i.configuration ->> 'pixel_id',
  'testMode', coalesce((i.configuration ->> 'test_mode')::boolean, false), 'testEventCode', i.configuration ->> 'test_event_code')
from public.tenant_integrations i
join public.tenants t on t.id = i.tenant_id and t.is_active
join public.tenant_integration_secrets r on r.tenant_id = i.tenant_id and r.provider = i.provider
join vault.decrypted_secrets s on s.id = r.vault_secret_id
where i.tenant_id = p_tenant_id and i.provider = p_provider and p_provider in ('meta','tiktok');
$$;
revoke all on function public.ad_channel_token_v1(uuid, text) from public, anon, authenticated;
grant execute on function public.ad_channel_token_v1(uuid, text) to service_role;

-- Records the answer of the provider to a test event ("Testereignis senden"): p_error null on success, otherwise
-- token_invalid, pixel_unknown or rejected. Service role only; the acting owner/admin is checked again. Audited.
create function public.record_ad_channel_test_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_provider text, p_error text, p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  if p_provider is null or p_provider not in ('meta','tiktok') then raise exception 'Unsupported ad channel' using errcode = '22023'; end if;
  if p_error is not null and p_error not in ('token_invalid','pixel_unknown','rejected') then
    raise exception 'Invalid test result' using errcode = '22023';
  end if;
  update public.tenant_integrations set
    configuration = case when p_error = 'token_invalid'
      then (configuration || jsonb_build_object('last_test_at', now(), 'last_test_ok', false)) - 'token_verified_at'
      else configuration || jsonb_build_object('last_test_at', now(), 'last_test_ok', p_error is null)
        || case when p_error is null then jsonb_build_object('token_verified_at', now()) else '{}'::jsonb end
      end,
    last_error = p_error, updated_at = now()
  where tenant_id = p_tenant_id and provider = p_provider;
  if not found then raise exception 'Ad channel not set up' using errcode = 'P0002'; end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, p_actor_user_id, v_role, p_source, 'ad_channel.test_sent', p_provider, null,
    jsonb_build_object('ok', p_error is null, 'error', p_error));
  return public.ad_channel_json(p_tenant_id, p_provider);
end $$;
revoke all on function public.record_ad_channel_test_v1(uuid, uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.record_ad_channel_test_v1(uuid, uuid, text, text, text) to service_role;
