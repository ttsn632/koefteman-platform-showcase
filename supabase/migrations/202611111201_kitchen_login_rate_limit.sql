-- Kitchen host login (docs/KUECHE_SUBDOMAIN.md): kueche.koefteman.example is not behind Cloudflare Access, so its sign-in
-- (POST /api/kitchen/login on the admin Worker) counts every attempt before the password goes to Supabase Auth. Two
-- buckets under the platform-wide action kitchen_login: per client network (IPv4 address, IPv6 /64) and per e-mail
-- address. Too many attempts lock that network or that address out for the rest of the window (a short lockout);
-- Supabase Auth's own sign-in limit stays in force behind it. Counters hold an HMAC only (rate_limit_hit), no address
-- and no e-mail is stored. Only the admin Worker calls this, with the service role.

alter table public.rate_limit_rules drop constraint rate_limit_rules_action_check;
alter table public.rate_limit_rules add constraint rate_limit_rules_action_check
  check (action in ('order_create','checkout_start','invitation_preview','invitation_accept','address_lookup','cart_quote','coupon_attempt',
    'phone_code_send','newsletter_subscribe','print_poll','tracking_consent','kitchen_login'));
-- The kitchen tablet signs in once and keeps its session; a few typos are fine, guessing is not.
insert into public.rate_limit_rules(tenant_id, action, subject, max_hits, window_seconds) values
  (null, 'kitchen_login', 'ip', 10, 900),
  (null, 'kitchen_login', 'ip', 50, 86400),
  (null, 'kitchen_login', 'email', 5, 900),
  (null, 'kitchen_login', 'email', 30, 86400);

-- One sign-in attempt: counts it against both buckets and returns {allowed, retryAfterSeconds}. Both buckets are always
-- counted, so a refused network cannot keep trying other addresses for free. The e-mail is compared case-insensitively.
create function public.consume_kitchen_login_limit_v1(p_client_ip text, p_email text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_ip integer; v_email integer; begin
  v_ip := public.rate_limit_hit(null, 'kitchen_login', 'ip', public.rate_limit_network(p_client_ip));
  v_email := public.rate_limit_hit(null, 'kitchen_login', 'email', nullif(lower(btrim(coalesce(p_email, ''))), ''));
  return jsonb_build_object('allowed', greatest(v_ip, v_email) = 0, 'retryAfterSeconds', greatest(v_ip, v_email));
end $$;
revoke all on function public.consume_kitchen_login_limit_v1(text, text) from public, anon, authenticated;
grant execute on function public.consume_kitchen_login_limit_v1(text, text) to service_role;
comment on function public.consume_kitchen_login_limit_v1(text, text) is
  'Kitchen host sign-in limiter (admin Worker, service role): counts one attempt per client network and per e-mail.';
