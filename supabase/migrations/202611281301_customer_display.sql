-- Kundendisplay (docs/KUNDENDISPLAY.md): an iPad facing the customer shows the Theke's current cart live, read-only.
-- Owner 28.11.2026: "wir brauchen ein bildschirm, was anzeigt, wenn wir das menü tippen wo der kunde es mitverfolgen kann".
--
--   customer_display_pairings  a short code (6 digits, 10 minutes, single use) a Theke shows to pair one display.
--                              Created only by desk staff (owner, admin, staff, cashier, kitchen: tenant_desk_role) of an active business.
--   customer_displays          a paired display: bound to one business and one Theke (counter_key, the Theke device's
--                              own random id), holding the hash of its token only. No staff identity, no personal data.
--                              Revoked by the Theke ("Displays trennen"); a revoked token reads nothing.
--   customer_display_states    what the displays of one Theke show: phase (idle, cart, card, cash, thanks), line items
--                              (name, chosen ingredients/sauce, quantity, unit and line price), total, the order number
--                              on "Danke". Cleaned here (customer_display_clean_state): whatever the client sends, no
--                              customer name, phone, address, notes or line notes are ever stored or shown.
--   customer_display_settings  the hints of the idle screen per business (title + text). Köfteman starts with the
--                              owner's three; editable later.
--
-- The display has no Supabase session: it calls claim_customer_display_v1 (code -> token) and get_customer_display_v1
-- (token -> state) with the anon key. Both are rate-limited or token-bound; nothing else is reachable for anon, and no
-- RPC lets a display write. Every table is closed to the Data API roles (only these security definer RPCs use them).

-- ---------------------------------------------------------------------------------------------
-- Pairing attempts: per client network (cf-connecting-ip, as order_create) and a platform-wide cap.
-- ---------------------------------------------------------------------------------------------
alter table public.rate_limit_rules drop constraint rate_limit_rules_action_check;
alter table public.rate_limit_rules add constraint rate_limit_rules_action_check
  check (action in ('order_create','checkout_start','invitation_preview','invitation_accept','address_lookup','cart_quote','coupon_attempt',
    'phone_code_send','newsletter_subscribe','print_poll','tracking_consent','kitchen_login','kitchen_sumup_start','kitchen_sumup_poll',
    'customer_display_pair'));
-- A display is paired once; a few typos are fine, guessing a 6-digit code is not.
insert into public.rate_limit_rules(tenant_id, action, subject, max_hits, window_seconds) values
  (null, 'customer_display_pair', 'ip', 10, 600),
  (null, 'customer_display_pair', 'ip', 40, 86400),
  (null, 'customer_display_pair', 'platform', 300, 600);

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
create table public.customer_display_pairings (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  counter_key text not null check (counter_key ~ '^[A-Za-z0-9_-]{8,64}$'),
  code_hash bytea not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  claimed_at timestamptz
);
-- An open code is unique platform-wide (the display does not name the business).
create unique index customer_display_pairings_open_code on public.customer_display_pairings(code_hash) where claimed_at is null;
create index customer_display_pairings_counter on public.customer_display_pairings(tenant_id, counter_key);
alter table public.customer_display_pairings enable row level security;
revoke all on table public.customer_display_pairings from public, anon, authenticated;
grant select, insert, update, delete on table public.customer_display_pairings to service_role;

create table public.customer_displays (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  counter_key text not null check (counter_key ~ '^[A-Za-z0-9_-]{8,64}$'),
  token_hash bytea not null unique,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at timestamptz
);
create index customer_displays_counter on public.customer_displays(tenant_id, counter_key) where revoked_at is null;
alter table public.customer_displays enable row level security;
revoke all on table public.customer_displays from public, anon, authenticated;
grant select, insert, update, delete on table public.customer_displays to service_role;

create table public.customer_display_states (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  counter_key text not null check (counter_key ~ '^[A-Za-z0-9_-]{8,64}$'),
  state jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (tenant_id, counter_key)
);
alter table public.customer_display_states enable row level security;
revoke all on table public.customer_display_states from public, anon, authenticated;
grant select, insert, update, delete on table public.customer_display_states to service_role;

create table public.customer_display_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  hints jsonb not null default '[]'::jsonb check (jsonb_typeof(hints) = 'array' and jsonb_array_length(hints) <= 12),
  updated_at timestamptz not null default now()
);
alter table public.customer_display_settings enable row level security;
revoke all on table public.customer_display_settings from public, anon, authenticated;
grant select, insert, update, delete on table public.customer_display_settings to service_role;

insert into public.customer_display_settings(tenant_id, hints)
select id, jsonb_build_array(
  jsonb_build_object('title', '20 % mit KOEFTE20', 'text', 'Code bei deiner Online-Bestellung eingeben.'),
  jsonb_build_object('title', 'Gewinnspiel', 'text', 'Mit Kundenkonto sammelst du bei jedem Köfte im Brot Lose.'),
  jsonb_build_object('title', 'Neu bei uns', 'text', 'Frag an der Theke nach unseren neuen Produkten.'))
from public.tenants where slug = 'koefteman'
on conflict (tenant_id) do nothing;

-- ---------------------------------------------------------------------------------------------
-- The state a display may show: only these fields, bounded. Anything else the client sends is dropped.
-- ---------------------------------------------------------------------------------------------
create function public.customer_display_cents(p jsonb) returns integer
language sql immutable set search_path = public, pg_temp as $$
  select case when jsonb_typeof(p) = 'number' and (p #>> '{}') ~ '^-?\d{1,8}$' then (p #>> '{}')::integer else 0 end
$$;
revoke all on function public.customer_display_cents(jsonb) from public, anon, authenticated;

create function public.customer_display_text(p jsonb, p_max integer) returns text
language sql immutable set search_path = public, pg_temp as $$
  select case when jsonb_typeof(p) = 'string' then left(btrim(regexp_replace(p #>> '{}', '[[:cntrl:]]', ' ', 'g')), p_max) else '' end
$$;
revoke all on function public.customer_display_text(jsonb, integer) from public, anon, authenticated;

create function public.customer_display_clean_state(p jsonb) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare v_phase text; v_items jsonb; v_number integer; begin
  v_phase := case when jsonb_typeof(p) = 'object' then p ->> 'phase' end;
  if v_phase is null or v_phase not in ('idle', 'cart', 'card', 'cash', 'thanks') then v_phase := 'idle'; end if;
  if v_phase = 'idle' then return jsonb_build_object('phase', 'idle'); end if;
  select coalesce(jsonb_agg(jsonb_build_object(
      'name', public.customer_display_text(e -> 'name', 80),
      'details', (select coalesce(jsonb_agg(public.customer_display_text(d, 120) order by dn), '[]'::jsonb)
                    from jsonb_array_elements(case when jsonb_typeof(e -> 'details') = 'array' then e -> 'details' else '[]'::jsonb end)
                         with ordinality as dd(d, dn)
                   where dn <= 12 and jsonb_typeof(d) = 'string'),
      'quantity', least(greatest(public.customer_display_cents(e -> 'quantity'), 1), 99),
      'unitCents', public.customer_display_cents(e -> 'unitCents'),
      'lineCents', public.customer_display_cents(e -> 'lineCents')) order by n), '[]'::jsonb)
    into v_items
    from jsonb_array_elements(case when jsonb_typeof(p -> 'items') = 'array' then p -> 'items' else '[]'::jsonb end)
         with ordinality as ee(e, n)
   where n <= 60 and jsonb_typeof(e) = 'object';
  v_number := public.customer_display_cents(p -> 'orderNumber');
  return jsonb_build_object('phase', v_phase, 'items', v_items,
    'totalCents', public.customer_display_cents(p -> 'totalCents'),
    'depositCents', public.customer_display_cents(p -> 'depositCents'))
    || case when v_phase = 'thanks' and v_number > 0 then jsonb_build_object('orderNumber', v_number) else '{}'::jsonb end;
end $$;
revoke all on function public.customer_display_clean_state(jsonb) from public, anon, authenticated;
grant execute on function public.customer_display_clean_state(jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Theke (desk staff): pair, publish, disconnect
-- ---------------------------------------------------------------------------------------------
create function public.create_customer_display_pairing_v1(p_tenant_id uuid, p_counter_key text, p_source text default 'admin_ui') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_code text; v_expires timestamptz := now() + interval '10 minutes'; v_try integer := 0; begin
  v_role := public.tenant_desk_role(p_tenant_id, auth.uid(), p_source);
  if p_counter_key is null or p_counter_key !~ '^[A-Za-z0-9_-]{8,64}$' then raise exception 'invalid counter key' using errcode = '22023'; end if;
  -- One open code per Theke; old codes go (a bounded batch platform-wide).
  delete from public.customer_display_pairings where tenant_id = p_tenant_id and counter_key = p_counter_key and claimed_at is null;
  delete from public.customer_display_pairings where id in (
    select id from public.customer_display_pairings where expires_at < now() - interval '1 day' limit 200);
  loop
    v_try := v_try + 1;
    v_code := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
    begin
      update public.customer_display_pairings set claimed_at = expires_at
       where code_hash = extensions.digest(v_code, 'sha256') and claimed_at is null and expires_at < now();
      insert into public.customer_display_pairings(tenant_id, counter_key, code_hash, created_by, expires_at)
      values (p_tenant_id, p_counter_key, extensions.digest(v_code, 'sha256'), auth.uid(), v_expires);
      exit;
    exception when unique_violation then
      if v_try >= 20 then raise; end if;
    end;
  end loop;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'customer_display.pairing_created', p_counter_key, null, jsonb_build_object('expiresAt', v_expires));
  return jsonb_build_object('code', v_code, 'expiresAt', v_expires,
    'displays', (select count(*) from public.customer_displays where tenant_id = p_tenant_id and counter_key = p_counter_key and revoked_at is null));
end $$;
revoke all on function public.create_customer_display_pairing_v1(uuid, text, text) from public, anon;
grant execute on function public.create_customer_display_pairing_v1(uuid, text, text) to authenticated;

-- The Theke's current cart for its displays. Returns how many displays are paired to this Theke.
create function public.publish_customer_display_v1(p_tenant_id uuid, p_counter_key text, p_state jsonb, p_source text default 'admin_ui') returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.tenant_desk_role(p_tenant_id, auth.uid(), p_source);
  if p_counter_key is null or p_counter_key !~ '^[A-Za-z0-9_-]{8,64}$' then raise exception 'invalid counter key' using errcode = '22023'; end if;
  if octet_length(coalesce(p_state, 'null'::jsonb)::text) > 65536 then raise exception 'state too large' using errcode = '22023'; end if;
  insert into public.customer_display_states(tenant_id, counter_key, state, updated_at)
  values (p_tenant_id, p_counter_key, public.customer_display_clean_state(p_state), now())
  on conflict (tenant_id, counter_key) do update set state = excluded.state, updated_at = excluded.updated_at;
  return (select count(*) from public.customer_displays where tenant_id = p_tenant_id and counter_key = p_counter_key and revoked_at is null);
end $$;
revoke all on function public.publish_customer_display_v1(uuid, text, jsonb, text) from public, anon;
grant execute on function public.publish_customer_display_v1(uuid, text, jsonb, text) to authenticated;

-- "Displays trennen": every display of this Theke stops at once; open codes go too. Returns how many were disconnected.
create function public.revoke_customer_displays_v1(p_tenant_id uuid, p_counter_key text, p_source text default 'admin_ui') returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_count integer; begin
  v_role := public.tenant_desk_role(p_tenant_id, auth.uid(), p_source);
  if p_counter_key is null or p_counter_key !~ '^[A-Za-z0-9_-]{8,64}$' then raise exception 'invalid counter key' using errcode = '22023'; end if;
  update public.customer_displays set revoked_at = now()
   where tenant_id = p_tenant_id and counter_key = p_counter_key and revoked_at is null;
  get diagnostics v_count = row_count;
  delete from public.customer_display_pairings where tenant_id = p_tenant_id and counter_key = p_counter_key and claimed_at is null;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'customer_display.revoked', p_counter_key, null, jsonb_build_object('displays', v_count));
  return v_count;
end $$;
revoke all on function public.revoke_customer_displays_v1(uuid, text, text) from public, anon;
grant execute on function public.revoke_customer_displays_v1(uuid, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The display (anon key, no session)
-- ---------------------------------------------------------------------------------------------
-- Code -> token. {ok:true, token} once; {ok:false, reason:'invalid'} for a wrong, used or expired code;
-- {ok:false, reason:'rate_limited', retryAfterSeconds} after too many attempts (every attempt counts).
create function public.claim_customer_display_v1(p_code text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_wait integer; v_pairing public.customer_display_pairings%rowtype; v_token text; begin
  v_wait := greatest(public.rate_limit_hit(null, 'customer_display_pair', 'ip', public.rate_limit_client_ip()),
                     public.rate_limit_hit(null, 'customer_display_pair', 'platform', 'all'));
  if v_wait > 0 then return jsonb_build_object('ok', false, 'reason', 'rate_limited', 'retryAfterSeconds', v_wait); end if;
  if p_code is null or btrim(p_code) !~ '^\d{6}$' then return jsonb_build_object('ok', false, 'reason', 'invalid'); end if;
  select p.* into v_pairing from public.customer_display_pairings p
    join public.tenants t on t.id = p.tenant_id and t.is_active
   where p.code_hash = extensions.digest(btrim(p_code), 'sha256') and p.claimed_at is null and p.expires_at > now()
   for update of p;
  if not found then return jsonb_build_object('ok', false, 'reason', 'invalid'); end if;
  update public.customer_display_pairings set claimed_at = now() where id = v_pairing.id;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.customer_displays(tenant_id, counter_key, token_hash, last_seen_at)
  values (v_pairing.tenant_id, v_pairing.counter_key, extensions.digest(v_token, 'sha256'), now());
  return jsonb_build_object('ok', true, 'token', v_token);
end $$;
revoke all on function public.claim_customer_display_v1(text) from public;
grant execute on function public.claim_customer_display_v1(text) to anon, authenticated;

-- Token -> what to show. null: unknown or disconnected token (the display asks for a new code). A state not updated for
-- 30 minutes is idle (a Theke closed mid-sale); ageSeconds lets the display end "Danke" after a few seconds.
create function public.get_customer_display_v1(p_token text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_display public.customer_displays%rowtype; v_name text; v_state jsonb; v_updated timestamptz; v_hints jsonb; begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
  select d.* into v_display from public.customer_displays d
   where d.token_hash = extensions.digest(p_token, 'sha256') and d.revoked_at is null;
  if not found then return null; end if;
  select t.name into v_name from public.tenants t where t.id = v_display.tenant_id and t.is_active;
  if not found then return null; end if;
  if v_display.last_seen_at is null or v_display.last_seen_at < now() - interval '1 minute' then
    update public.customer_displays set last_seen_at = now() where id = v_display.id;
  end if;
  select s.state, s.updated_at into v_state, v_updated from public.customer_display_states s
   where s.tenant_id = v_display.tenant_id and s.counter_key = v_display.counter_key;
  if v_state is null or v_updated < now() - interval '30 minutes' then v_state := jsonb_build_object('phase', 'idle'); end if;
  select coalesce(s.hints, '[]'::jsonb) into v_hints from public.customer_display_settings s where s.tenant_id = v_display.tenant_id;
  return jsonb_build_object('tenantId', v_display.tenant_id, 'tenantName', v_name, 'hints', coalesce(v_hints, '[]'::jsonb),
    'state', v_state, 'ageSeconds', coalesce(floor(extract(epoch from now() - v_updated))::integer, 0));
end $$;
revoke all on function public.get_customer_display_v1(text) from public;
grant execute on function public.get_customer_display_v1(text) to anon, authenticated;

comment on table public.customer_displays is
  'Kundendisplay (docs/KUNDENDISPLAY.md): paired read-only displays of a Theke; token hash only, no staff identity, no personal data.';
comment on function public.customer_display_clean_state(jsonb) is
  'Keeps only phase, items (name, details, quantity, unit/line cents), totals and the order number on thanks: never customer data.';
