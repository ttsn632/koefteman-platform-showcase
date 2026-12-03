-- SumUp key prefixes (owner 27.11.2026: "Ungültige SumUp-Zugangsdaten." for real keys, docs/SUMUP.md).
-- Current SumUp keys carry an underscore prefix: Affiliate Keys "sup_afk_…" and Secret API Keys "sup_sk_…".
-- save_sumup_credentials_v1 (202611011601) accepted only hex and hyphens for the affiliate key, so a real
-- "sup_afk_" key was refused. This is its body with only the affiliate key check extended (and the "sup_sk_" form
-- of the API key named explicitly); the admin Worker (apps/admin/src/sumupApi.ts) checks the same patterns first.
-- * affiliate key: "sup_afk_" + 8..120 of [A-Za-z0-9_-], or the older hex/hyphen form, 8..128 characters overall.
-- * API key: "sup_sk_" + [A-Za-z0-9_-], or the older token characters, 20..512 characters overall (as before).
-- Nothing else changes: same Vault payload, audit and result. No data is changed.

create or replace function public.save_sumup_credentials_v1(
  p_actor_user_id uuid, p_tenant_id uuid, p_merchant_code text, p_api_key text, p_affiliate_key text,
  p_affiliate_app_id text, p_enabled boolean default null, p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_role public.user_role; v_prev public.tenant_integrations%rowtype; v_secret uuid; v_result jsonb;
  v_payload text; v_cfg jsonb; v_enabled boolean;
begin
  v_role := public.tenant_manager_role(p_tenant_id, p_actor_user_id, p_source);
  if p_merchant_code is null or p_merchant_code !~ '^[A-Za-z0-9]{4,32}$'
     or p_api_key is null or length(p_api_key) not between 20 and 512
       or p_api_key !~ '^(sup_sk_[A-Za-z0-9_-]+|[A-Za-z0-9._~+/=-]+)$'
     or p_affiliate_key is null or length(p_affiliate_key) not between 8 and 128
       or p_affiliate_key !~ '^(sup_afk_[A-Za-z0-9_-]{8,120}|[0-9a-fA-F-]{8,128})$'
     or p_affiliate_app_id is null or length(p_affiliate_app_id) not between 3 and 200
       or p_affiliate_app_id !~ '^[A-Za-z0-9._-]+$' then
    raise exception 'Invalid SumUp credentials' using errcode = '22023';
  end if;
  insert into public.tenant_integrations(tenant_id, provider) values (p_tenant_id, 'sumup') on conflict (tenant_id, provider) do nothing;
  select * into v_prev from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'sumup' for update;
  v_payload := jsonb_build_object('apiKey', p_api_key, 'affiliateKey', p_affiliate_key)::text;
  select vault_secret_id into v_secret from public.tenant_integration_secrets where tenant_id = p_tenant_id and provider = 'sumup' for update;
  if v_secret is null then
    v_secret := vault.create_secret(v_payload, 'sumup_credentials:' || p_tenant_id::text, 'SumUp Cloud API key and affiliate key');
    insert into public.tenant_integration_secrets(tenant_id, provider, vault_secret_id) values (p_tenant_id, 'sumup', v_secret);
  else
    perform vault.update_secret(v_secret, v_payload);
    update public.tenant_integration_secrets set updated_at = now() where tenant_id = p_tenant_id and provider = 'sumup';
  end if;
  v_enabled := coalesce(p_enabled, (v_prev.configuration ->> 'enabled')::boolean, false);
  v_cfg := coalesce(v_prev.configuration, '{}'::jsonb)
    || jsonb_build_object(
      'affiliate_app_id', p_affiliate_app_id,
      'enabled', v_enabled,
      'verified_at', now()
    );
  v_result := public.save_tenant_integration_v1(p_actor_user_id, p_tenant_id, 'sumup', p_merchant_code, 'connected', v_cfg, null, p_source);
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, p_actor_user_id, v_role, p_source, 'integration.credentials_saved', 'sumup',
    jsonb_build_object('merchant_code', v_prev.external_account_id, 'enabled', v_prev.configuration -> 'enabled',
      'affiliate_app_id', v_prev.configuration ->> 'affiliate_app_id'),
    jsonb_build_object('merchant_code', p_merchant_code, 'enabled', v_enabled, 'affiliate_app_id', p_affiliate_app_id));
  return v_result || jsonb_build_object(
    'merchantCode', p_merchant_code,
    'enabled', v_enabled,
    'affiliateAppId', p_affiliate_app_id,
    'readerId', v_cfg ->> 'reader_id',
    'readerName', v_cfg ->> 'reader_name',
    'readerReady', coalesce(nullif(v_cfg ->> 'reader_id', ''), null) is not null and v_enabled
  );
end $$;
revoke all on function public.save_sumup_credentials_v1(uuid, uuid, text, text, text, text, boolean, text) from public, anon, authenticated;
grant execute on function public.save_sumup_credentials_v1(uuid, uuid, text, text, text, text, boolean, text) to service_role;
