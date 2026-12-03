-- SumUp Solo at the Theke of the kitchen host (docs/KUECHE_SUBDOMAIN.md, docs/SUMUP.md): kueche.koefteman.example is not
-- behind Cloudflare Access, so the admin Worker counts every request to the Theke's Solo checkout routes there per client
-- network (IPv4 address, IPv6 /64) with consume_rate_limit_v1, before the kitchen session is checked. Two platform-wide
-- actions: kitchen_sumup_start (start a checkout: puts an amount on the Solo) and kitchen_sumup_poll (reader status,
-- checkout status, cancel). Counters hold an HMAC only (rate_limit_hit). Only the admin Worker calls this, with the
-- service role. The admin host is not counted.

alter table public.rate_limit_rules drop constraint rate_limit_rules_action_check;
alter table public.rate_limit_rules add constraint rate_limit_rules_action_check
  check (action in ('order_create','checkout_start','invitation_preview','invitation_accept','address_lookup','cart_quote','coupon_attempt',
    'phone_code_send','newsletter_subscribe','print_poll','tracking_consent','kitchen_login','kitchen_sumup_start','kitchen_sumup_poll'));
-- A busy counter takes a few card payments a minute, each with a retry or two; 60 starts in 10 minutes leave room for
-- that. The Theke polls the checkout status every 1.5 seconds while the Solo waits (at most 2 minutes per checkout), so
-- two tablets behind one connection stay well below 1200 polls in 10 minutes.
insert into public.rate_limit_rules(tenant_id, action, subject, max_hits, window_seconds) values
  (null, 'kitchen_sumup_start', 'ip', 60, 600),
  (null, 'kitchen_sumup_poll', 'ip', 1200, 600);

-- Same body as 202610281501, with kitchen_sumup_start and kitchen_sumup_poll accepted.
create or replace function public.consume_rate_limit_v1(p_action text, p_client_ip text, p_tenant_id uuid default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_wait integer; begin
  if p_action is null or p_action not in ('checkout_start','invitation_preview','invitation_accept','address_lookup','print_poll',
    'kitchen_sumup_start','kitchen_sumup_poll') then
    raise exception 'unknown rate limit action' using errcode = '22023';
  end if;
  -- These actions are platform-wide; p_tenant_id is accepted for later tenant-scoped Worker actions.
  v_wait := public.rate_limit_hit(null, p_action, 'ip', public.rate_limit_network(p_client_ip));
  return jsonb_build_object('allowed', v_wait = 0, 'retryAfterSeconds', v_wait);
end $$;
revoke all on function public.consume_rate_limit_v1(text, text, uuid) from public, anon, authenticated;
grant execute on function public.consume_rate_limit_v1(text, text, uuid) to service_role;
