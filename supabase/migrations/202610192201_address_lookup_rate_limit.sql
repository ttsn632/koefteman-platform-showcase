-- Address autocomplete in the checkout (docs/ADRESS_AUTOVERVOLLSTAENDIGUNG.md): the ordering Worker proxies Google
-- Places for the shop, so every suggestion and every selected address is a paid request on the operator's key.
-- The Worker counts each lookup with consume_rate_limit_v1 under the new platform-wide action address_lookup,
-- per client network like checkout_start (202610191701_abuse_protection.sql). No new table, no personal data:
-- the address the customer types is never passed to the database.

alter table public.rate_limit_rules drop constraint rate_limit_rules_action_check;
alter table public.rate_limit_rules add constraint rate_limit_rules_action_check
  check (action in ('order_create','checkout_start','invitation_preview','invitation_accept','address_lookup'));

-- One delivery address takes a handful of suggestion requests and one detail request; a household or an office
-- entering several addresses stays well below 120 in 10 minutes, a script hammering the proxy does not.
insert into public.rate_limit_rules(tenant_id, action, subject, max_hits, window_seconds) values
  (null, 'address_lookup', 'ip', 120, 600),
  (null, 'address_lookup', 'ip', 600, 86400);

-- Same body as 202610191701, with address_lookup accepted.
create or replace function public.consume_rate_limit_v1(p_action text, p_client_ip text, p_tenant_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_wait integer; begin
  if p_action is null or p_action not in ('checkout_start','invitation_preview','invitation_accept','address_lookup') then
    raise exception 'unknown rate limit action' using errcode = '22023';
  end if;
  -- These actions are platform-wide; p_tenant_id is accepted for later tenant-scoped Worker actions.
  v_wait := public.rate_limit_hit(null, p_action, 'ip', public.rate_limit_network(p_client_ip));
  return jsonb_build_object('allowed', v_wait = 0, 'retryAfterSeconds', v_wait);
end $$;
revoke all on function public.consume_rate_limit_v1(text, text, uuid) from public, anon, authenticated;
grant execute on function public.consume_rate_limit_v1(text, text, uuid) to service_role;
