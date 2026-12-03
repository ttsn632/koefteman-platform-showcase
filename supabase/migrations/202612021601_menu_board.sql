-- TV-Speisekarte (docs/TV_SPEISEKARTE.md): a TV in the dining room (30 or 40 inch, smart TV browser or Fire TV stick)
-- shows the whole menu on one screen: every available product with its picture and price, live from the product data.
-- Owner 02.12.2026: "wir brauchen noch ein bildschirm für den innenraum wo 30 oder 40 zoll wo unsere speisekarte zu sehen
-- ist", "mit produktbildern immer, alles muss zu sehen sein". Builds on the Kundendisplay and the kiosk (202611281301,
-- 202611301802: pairing by a short code, device token, revocation).
--
--   menu_board_pairings  a 6-digit code (10 minutes, single use) an owner/admin creates in the admin (Betrieb → TV-Speisekarte).
--   menu_boards          a paired TV: one business, a name, the hash of its token only. "TV trennen" revokes the token at
--                        once. No staff identity, no personal data.
--   menu_board_settings  per business: the categories left off the TV (e.g. Extras). Only owners/admins change them (audited).
--
-- The TV has no Supabase session and can do nothing but read: it calls claim_menu_board_v1 (code -> token) and
-- get_menu_board_v1 (token -> its business, logo, name and settings) with the anon key, and reads the public shop catalogue (categories, products, get_storefront_menus_v1) as the shop and the kiosk
-- do. No RPC here returns or touches orders, customers or anything of another business. Every table is closed to the
-- Data API roles (only these security definer RPCs use them).

-- ---------------------------------------------------------------------------------------------
-- Rate limit of the pairing (as the Kundendisplay and the kiosk): per client network and platform-wide.
-- ---------------------------------------------------------------------------------------------
alter table public.rate_limit_rules drop constraint rate_limit_rules_action_check;
alter table public.rate_limit_rules add constraint rate_limit_rules_action_check
  check (action in ('order_create','checkout_start','invitation_preview','invitation_accept','address_lookup','cart_quote','coupon_attempt',
    'phone_code_send','newsletter_subscribe','print_poll','tracking_consent','kitchen_login','kitchen_sumup_start','kitchen_sumup_poll',
    'customer_display_pair','digital_receipt_view','kiosk_pair','kiosk_order','kiosk_sumup_start','kiosk_sumup_poll',
    'menu_board_pair'));
-- A TV is paired once; a few typos are fine, guessing a 6-digit code is not.
insert into public.rate_limit_rules(tenant_id, action, subject, max_hits, window_seconds) values
  (null, 'menu_board_pair', 'ip', 10, 600),
  (null, 'menu_board_pair', 'ip', 40, 86400),
  (null, 'menu_board_pair', 'platform', 300, 600);

-- ---------------------------------------------------------------------------------------------
-- Tables (closed to the Data API roles; only the RPCs below use them)
-- ---------------------------------------------------------------------------------------------
create table public.menu_board_pairings (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  code_hash bytea not null,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  claimed_at timestamptz
);
-- An open code is unique platform-wide (the TV does not name the business).
create unique index menu_board_pairings_open_code on public.menu_board_pairings(code_hash) where claimed_at is null;
create index menu_board_pairings_tenant on public.menu_board_pairings(tenant_id);
alter table public.menu_board_pairings enable row level security;
revoke all on table public.menu_board_pairings from public, anon, authenticated;
grant select, insert, update, delete on table public.menu_board_pairings to service_role;

create table public.menu_boards (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 60),
  token_hash bytea not null unique,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid references auth.users(id) on delete set null
);
create index menu_boards_tenant on public.menu_boards(tenant_id) where revoked_at is null;
alter table public.menu_boards enable row level security;
revoke all on table public.menu_boards from public, anon, authenticated;
grant select, insert, update, delete on table public.menu_boards to service_role;

create table public.menu_board_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  -- Categories the TV leaves out (e.g. Extras); the TV shows everything else that is on sale.
  hidden_category_ids uuid[] not null default '{}' check (cardinality(hidden_category_ids) <= 200),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
alter table public.menu_board_settings enable row level security;
revoke all on table public.menu_board_settings from public, anon, authenticated;
grant select, insert, update, delete on table public.menu_board_settings to service_role;

comment on table public.menu_boards is
  'TV-Speisekarte (docs/TV_SPEISEKARTE.md): paired TVs showing the public menu; token hash only, no staff identity, no personal data.';
comment on table public.menu_board_settings is
  'TV-Speisekarte per business: the categories left off the TV (docs/TV_SPEISEKARTE.md).';

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------
-- The active TV of a token (business active), or no row.
create function public.menu_board_by_token(p_token text) returns public.menu_boards
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v public.menu_boards%rowtype; begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
  select b.* into v from public.menu_boards b join public.tenants t on t.id = b.tenant_id and t.is_active
   where b.token_hash = extensions.digest(p_token, 'sha256') and b.revoked_at is null;
  if not found then return null; end if;
  return v;
end $$;
revoke all on function public.menu_board_by_token(text) from public, anon, authenticated, service_role;

-- The settings of a business as the TV and the admin read them (the defaults while none are saved). Only categories
-- of the business count among the hidden ones.
create function public.menu_board_settings_json(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'hiddenCategoryIds', coalesce((select jsonb_agg(c.id order by c.sort_order, c.name) from public.categories c
      where c.tenant_id = p_tenant_id and c.id = any(s.hidden_category_ids)), '[]'::jsonb))
  from (select 1) one left join public.menu_board_settings s on s.tenant_id = p_tenant_id
$$;
revoke all on function public.menu_board_settings_json(uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Admin (owners and admins of an active business): pair, list, disconnect, settings
-- ---------------------------------------------------------------------------------------------
create function public.create_menu_board_pairing_v1(p_tenant_id uuid, p_name text, p_source text default 'admin_ui') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_name text := btrim(coalesce(p_name, '')); v_code text; v_try integer := 0;
  v_expires timestamptz := now() + interval '10 minutes'; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if char_length(v_name) not between 1 and 60 then raise exception 'Invalid TV name' using errcode = '22023'; end if;
  -- Expired codes go (a bounded batch platform-wide); a business has at most 5 open codes.
  delete from public.menu_board_pairings where id in (select id from public.menu_board_pairings where expires_at < now() - interval '1 day' limit 200);
  delete from public.menu_board_pairings where id in (select id from public.menu_board_pairings
    where tenant_id = p_tenant_id and claimed_at is null order by created_at desc offset 4);
  loop
    v_try := v_try + 1;
    v_code := lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0');
    begin
      update public.menu_board_pairings set claimed_at = expires_at
       where code_hash = extensions.digest(v_code, 'sha256') and claimed_at is null and expires_at < now();
      insert into public.menu_board_pairings(tenant_id, name, code_hash, created_by, expires_at)
      values (p_tenant_id, v_name, extensions.digest(v_code, 'sha256'), auth.uid(), v_expires);
      exit;
    exception when unique_violation then
      if v_try >= 20 then raise; end if;
    end;
  end loop;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'menu_board.pairing_created', v_name, null, jsonb_build_object('expiresAt', v_expires));
  return jsonb_build_object('code', v_code, 'expiresAt', v_expires, 'name', v_name);
end $$;
revoke all on function public.create_menu_board_pairing_v1(uuid, text, text) from public, anon;
grant execute on function public.create_menu_board_pairing_v1(uuid, text, text) to authenticated;

-- The connected TVs of the business. online: seen in the last 3 minutes (a TV reads its state every minute).
create function public.list_menu_boards_v1(p_tenant_id uuid, p_source text default 'admin_ui') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  return coalesce((select jsonb_agg(jsonb_build_object('id', b.id, 'name', b.name, 'createdAt', b.created_at,
      'lastSeenAt', b.last_seen_at, 'online', coalesce(b.last_seen_at > now() - interval '3 minutes', false)) order by b.created_at, b.id)
    from public.menu_boards b where b.tenant_id = p_tenant_id and b.revoked_at is null), '[]'::jsonb);
end $$;
revoke all on function public.list_menu_boards_v1(uuid, text) from public, anon;
grant execute on function public.list_menu_boards_v1(uuid, text) to authenticated;

-- "TV trennen": the token stops at once (the TV shows the pairing screen at its next read).
create function public.revoke_menu_board_v1(p_tenant_id uuid, p_board_id uuid, p_source text default 'admin_ui') returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v public.menu_boards%rowtype; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  update public.menu_boards set revoked_at = now(), revoked_by = auth.uid()
   where id = p_board_id and tenant_id = p_tenant_id and revoked_at is null returning * into v;
  if not found then return false; end if;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'menu_board.revoked', v.id::text, jsonb_build_object('name', v.name), null);
  return true;
end $$;
revoke all on function public.revoke_menu_board_v1(uuid, uuid, text) from public, anon;
grant execute on function public.revoke_menu_board_v1(uuid, uuid, text) to authenticated;

create function public.get_menu_board_settings_v1(p_tenant_id uuid, p_source text default 'admin_ui') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  return public.menu_board_settings_json(p_tenant_id);
end $$;
revoke all on function public.get_menu_board_settings_v1(uuid, text) from public, anon;
grant execute on function public.get_menu_board_settings_v1(uuid, text) to authenticated;

-- {hiddenCategoryIds: categories of this business}. Returns the saved settings.
create function public.save_menu_board_settings_v1(p_tenant_id uuid, p_settings jsonb, p_source text default 'admin_ui') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_before jsonb; v_hidden uuid[]; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  perform public.assert_tenant_writable(p_tenant_id);
  if jsonb_typeof(p_settings) is distinct from 'object' then raise exception 'Invalid settings' using errcode = '22023'; end if;
  if jsonb_typeof(coalesce(p_settings -> 'hiddenCategoryIds', '[]'::jsonb)) <> 'array'
     or jsonb_array_length(coalesce(p_settings -> 'hiddenCategoryIds', '[]'::jsonb)) > 200
     or exists (select 1 from jsonb_array_elements(coalesce(p_settings -> 'hiddenCategoryIds', '[]'::jsonb)) e
       where jsonb_typeof(e) <> 'string' or (e #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
    raise exception 'Invalid categories' using errcode = '22023';
  end if;
  -- Only categories of this business are kept.
  select coalesce(array_agg(distinct c.id), '{}') into v_hidden from public.categories c
   where c.tenant_id = p_tenant_id
     and c.id in (select (e #>> '{}')::uuid from jsonb_array_elements(coalesce(p_settings -> 'hiddenCategoryIds', '[]'::jsonb)) e);
  v_before := public.menu_board_settings_json(p_tenant_id);
  insert into public.menu_board_settings(tenant_id, hidden_category_ids, updated_at, updated_by)
  values (p_tenant_id, v_hidden, now(), auth.uid())
  on conflict (tenant_id) do update set hidden_category_ids = excluded.hidden_category_ids, updated_at = now(), updated_by = auth.uid();
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'menu_board.settings_updated', 'menu_board_settings', v_before,
    public.menu_board_settings_json(p_tenant_id));
  return public.menu_board_settings_json(p_tenant_id);
end $$;
revoke all on function public.save_menu_board_settings_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.save_menu_board_settings_v1(uuid, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- The TV (anon key, no session)
-- ---------------------------------------------------------------------------------------------
-- Code -> token. {ok:true, token} once; {ok:false, reason:'invalid'} for a wrong, used or expired code;
-- {ok:false, reason:'rate_limited', retryAfterSeconds} after too many attempts (every attempt counts).
create function public.claim_menu_board_v1(p_code text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_wait integer; v_pairing public.menu_board_pairings%rowtype; v_token text; begin
  v_wait := greatest(public.rate_limit_hit(null, 'menu_board_pair', 'ip', public.rate_limit_client_ip()),
                     public.rate_limit_hit(null, 'menu_board_pair', 'platform', 'all'));
  if v_wait > 0 then return jsonb_build_object('ok', false, 'reason', 'rate_limited', 'retryAfterSeconds', v_wait); end if;
  if p_code is null or btrim(p_code) !~ '^\d{6}$' then return jsonb_build_object('ok', false, 'reason', 'invalid'); end if;
  select p.* into v_pairing from public.menu_board_pairings p
    join public.tenants t on t.id = p.tenant_id and t.is_active
   where p.code_hash = extensions.digest(btrim(p_code), 'sha256') and p.claimed_at is null and p.expires_at > now()
   for update of p;
  if not found then return jsonb_build_object('ok', false, 'reason', 'invalid'); end if;
  update public.menu_board_pairings set claimed_at = now() where id = v_pairing.id;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into public.menu_boards(tenant_id, name, token_hash, created_by, last_seen_at)
  values (v_pairing.tenant_id, v_pairing.name, extensions.digest(v_token, 'sha256'), v_pairing.created_by, now());
  return jsonb_build_object('ok', true, 'token', v_token);
end $$;
revoke all on function public.claim_menu_board_v1(text) from public;
grant execute on function public.claim_menu_board_v1(text) to anon, authenticated;

-- Token -> what the TV needs: its business (id, name, logo, shop domain), its own name and the settings. null: unknown or disconnected
-- token, suspended business (the TV shows the pairing screen). logoUrl: the logo the shop shows (docs/MANDANTEN_LOGO.md):
-- its https address, or the uploaded one as the shop serves it (https://<shop domain>/brand/logo?v=<file>); null: the
-- TV writes the name instead.
create function public.get_menu_board_v1(p_token text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.menu_boards%rowtype; v_name text; v_logo text; v_path text; v_domain text; begin
  v := public.menu_board_by_token(p_token);
  if v.id is null then return null; end if;
  select t.name, t.logo_url, t.logo_path, lower(btrim(coalesce(t.domain, ''))) into v_name, v_logo, v_path, v_domain
    from public.tenants t where t.id = v.tenant_id;
  if v_logo is null or v_logo !~ '^https://[^\s"<>]+$' then
    v_logo := case when v_path ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]+$'
        and v_domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
      then 'https://' || v_domain || '/brand/logo?v=' || regexp_replace(split_part(v_path, '/', 2), '\.[a-z]+$', '') end;
  end if;
  if v.last_seen_at is null or v.last_seen_at < now() - interval '1 minute' then
    update public.menu_boards set last_seen_at = now() where id = v.id;
  end if;
  return jsonb_build_object('tenantId', v.tenant_id, 'tenantName', v_name, 'logoUrl', v_logo,
    'shopDomain', case when v_domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' then v_domain end, 'boardName', v.name,
    'settings', public.menu_board_settings_json(v.tenant_id));
end $$;
revoke all on function public.get_menu_board_v1(text) from public;
grant execute on function public.get_menu_board_v1(text) to anon, authenticated;

