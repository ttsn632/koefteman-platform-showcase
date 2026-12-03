-- Superadmin stage 1, ship D (docs/PLATTFORM_KONSOLE.md "Was fehlt"): the readiness checklist of one business in the
-- platform console. Prepared migration ONLY. Never apply to production without review.
--
--   platform_tenant_readiness_v1(tenant)  read-only: what a business still lacks before it can go live, item by item.
--                                         Only states (done or not, a status word), never secrets, tokens, keys,
--                                         account ids, addresses or texts. Nothing is fixed automatically.
--
-- Same gate as the other console RPCs of ship A: platform_admin_actor() (a platform_admins row AND a session at aal2),
-- and one platform_audit_events row per call (source admin_ui). A refused call leaves no row. The domain item reads the
-- stored value only (no DNS or HTTP probe). Usta and the superagent are reported as they are (off while the AI is off);
-- they are information, not a go-live step, so they do not count towards done/total.
--
-- Returns {"tenantId", "name", "isActive", "done", "total", "items": [{"id", "done", "required", "state", ...}]}:
--   owner         an owner accepted the invitation          state accepted | pending | expired | none
--   logo          a logo is set (upload or URL)             state set | missing
--   icon          an app icon set is uploaded               state set | missing
--   domain        a shop domain is stored                   state set | missing, "domain" = the stored value
--   legal         legal texts provider is not 'none'        state none | manual | itrk
--   hours         at least one day is open                  state open | closed, "openDays" = 0..7
--   payment       Stripe, PayPal or SumUp connected         state connected | missing, "providers" = {stripe, paypal, sumup: status};
--                                                           Stripe/PayPal count as connected only with a bound payee account
--                                                           (the checkout rule tenant_accepts_payment_method), else 'pending'
--   pos           HelloCash connected                       state = tenant_integrations status, or not_connected
--   email         sender domain verified                    state = tenant_email_settings.domain_status, or not_configured
--   usta          Usta on (information only)                state on | off, "workersOn" / "workersTotal",
--                                                           "superagentAreas" = number of areas released (IT always),
--                                                           "kitchenAgent" = on | off (tenant_kitchen_agent_settings of
--                                                           202611021401; no row = off)

create function public.platform_tenant_readiness_v1(p_tenant_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_actor text := public.platform_admin_actor();
  v_tenant public.tenants;
  v_owner text; v_legal text; v_open int; v_pay jsonb; v_pos text; v_mail text;
  v_usta boolean; v_kitchen boolean; v_workers_on int; v_workers int; v_grants int;
  v_items jsonb; v_done int; v_total int;
begin
  select * into v_tenant from public.tenants where id = p_tenant_id;
  if v_tenant.id is null then raise exception 'Business not found' using errcode = 'P0002', hint = 'tenant_not_found'; end if;

  v_owner := case
    when exists (select 1 from public.tenant_users where tenant_id = p_tenant_id and role = 'owner') then 'accepted'
    when exists (select 1 from public.tenant_invitations where tenant_id = p_tenant_id and role = 'owner' and status = 'pending'
                   and expires_at > now()) then 'pending'
    when exists (select 1 from public.tenant_invitations where tenant_id = p_tenant_id and role = 'owner' and status = 'pending') then 'expired'
    else 'none' end;
  select coalesce((select provider from public.tenant_legal_settings where tenant_id = p_tenant_id), 'none') into v_legal;
  select count(*) into v_open from public.tenant_opening_hours where tenant_id = p_tenant_id and not is_closed;
  select jsonb_build_object(
    'stripe', coalesce((select case when status = 'connected' and external_account_id is null then 'pending' else status end
      from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'stripe'), 'not_connected'),
    'paypal', coalesce((select case when status = 'connected' and external_account_id is null then 'pending' else status end
      from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'paypal'), 'not_connected'),
    'sumup', coalesce((select status from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'sumup'), 'not_connected'))
  into v_pay;
  v_pos := coalesce((select status from public.tenant_integrations where tenant_id = p_tenant_id and provider = 'hellocash'), 'not_connected');
  v_mail := coalesce((select domain_status from public.tenant_email_settings where tenant_id = p_tenant_id), 'not_configured');
  v_usta := coalesce((select enabled from public.tenant_agents where tenant_id = p_tenant_id), false);
  v_kitchen := coalesce((select enabled from public.tenant_kitchen_agent_settings where tenant_id = p_tenant_id), false);
  select count(*) filter (where enabled), count(*) into v_workers_on, v_workers from public.tenant_agent_workers where tenant_id = p_tenant_id;
  select count(*) into v_grants from public.tenant_superagent_grants where tenant_id = p_tenant_id and granted;

  v_items := jsonb_build_array(
    jsonb_build_object('id', 'owner', 'required', true, 'done', v_owner = 'accepted', 'state', v_owner),
    jsonb_build_object('id', 'logo', 'required', true, 'done', v_tenant.logo_path is not null or v_tenant.logo_url is not null,
      'state', case when v_tenant.logo_path is not null or v_tenant.logo_url is not null then 'set' else 'missing' end),
    jsonb_build_object('id', 'icon', 'required', true, 'done', v_tenant.icon_path is not null,
      'state', case when v_tenant.icon_path is not null then 'set' else 'missing' end),
    jsonb_build_object('id', 'domain', 'required', true, 'done', v_tenant.domain is not null,
      'state', case when v_tenant.domain is not null then 'set' else 'missing' end, 'domain', v_tenant.domain),
    jsonb_build_object('id', 'legal', 'required', true, 'done', v_legal <> 'none', 'state', v_legal),
    jsonb_build_object('id', 'hours', 'required', true, 'done', v_open > 0, 'state', case when v_open > 0 then 'open' else 'closed' end,
      'openDays', v_open),
    jsonb_build_object('id', 'payment', 'required', true,
      'done', exists (select 1 from jsonb_each_text(v_pay) where value = 'connected'),
      'state', case when exists (select 1 from jsonb_each_text(v_pay) where value = 'connected') then 'connected' else 'missing' end,
      'providers', v_pay),
    jsonb_build_object('id', 'pos', 'required', true, 'done', v_pos = 'connected', 'state', v_pos),
    jsonb_build_object('id', 'email', 'required', true, 'done', v_mail = 'verified', 'state', v_mail),
    jsonb_build_object('id', 'usta', 'required', false, 'done', v_usta, 'state', case when v_usta then 'on' else 'off' end,
      'workersOn', v_workers_on, 'workersTotal', v_workers, 'superagentAreas', v_grants,
      'kitchenAgent', case when v_kitchen then 'on' else 'off' end));

  select count(*) filter (where (i->>'done')::boolean), count(*) into v_done, v_total
  from jsonb_array_elements(v_items) i where (i->>'required')::boolean;

  insert into public.platform_audit_events(actor, source, action, next)
  values (v_actor, 'admin_ui', 'platform.tenant_readiness_read',
    jsonb_build_object('tenantId', p_tenant_id, 'done', v_done, 'total', v_total));

  return jsonb_build_object('tenantId', v_tenant.id, 'name', v_tenant.name, 'isActive', v_tenant.is_active,
    'done', v_done, 'total', v_total, 'items', v_items);
end $$;
revoke all on function public.platform_tenant_readiness_v1(uuid) from public, anon;
grant execute on function public.platform_tenant_readiness_v1(uuid) to authenticated;
