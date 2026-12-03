-- DEV-014: legal texts (Impressum, Datenschutzerklärung, AGB, Widerrufsbelehrung) are tenant data.
-- Prepared migration ONLY. Never apply to production without review.
--
-- Each restaurant chooses where its texts come from:
--   none    nothing configured yet; the shop shows a placeholder and the admin blocks go-live
--   manual  texts pasted in the admin UI (or sent through the same RPC by an API/AI client)
--   itrk    IT-Recht Kanzlei München, Legal Text Interface (LTI): the provider pushes every new
--           version to the admin Worker (/api/legal/itrk); the restaurant pairs its provider account
--           with a token generated here. Only the token's SHA-256 is stored.
-- Texts of every source are kept, so switching the source back does not lose pasted texts; the shop
-- shows the texts of the chosen source only. Tables are not readable by clients: tenant members use
-- the role-checked, audited RPCs below (the admin UI and API/AI clients call the same ones), the shop
-- reads one text through get_public_legal_text_v1, the admin Worker stores provider pushes with the
-- service role. Changes are audited in tenant_admin_audit_events (texts by length and SHA-256 only).

create table public.tenant_legal_settings (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  provider text not null default 'none' check (provider in ('none','manual','itrk')),
  itrk_token_hash bytea unique,
  itrk_token_hint text check (itrk_token_hint is null or itrk_token_hint ~ '^[0-9a-f]{4}$'),
  itrk_token_created_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null
);
comment on column public.tenant_legal_settings.itrk_token_hash is
  'SHA-256 of the LTI pairing token. The token itself is shown once to the owner/admin who created it and never stored.';

create table public.tenant_legal_texts (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  text_type text not null check (text_type in ('impressum','datenschutz','agb','widerruf')),
  source text not null check (source in ('manual','itrk')),
  title text not null check (btrim(title)<>'' and length(title)<=200),
  -- Untrusted HTML (pasted or pushed by the provider). The shop sanitizes it before rendering.
  html text not null check (btrim(html)<>'' and length(html)<=300000),
  language text not null default 'de',
  country text not null default 'DE',
  received_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null,
  primary key (tenant_id, text_type, source)
);

alter table public.tenant_legal_settings enable row level security;
alter table public.tenant_legal_texts enable row level security;
revoke all on public.tenant_legal_settings, public.tenant_legal_texts from public, anon, authenticated;

-- Settings, the stored texts per source (metadata only), and which texts the shop is missing.
-- goLiveReady: a source is chosen and it provides all four texts.
create function public.legal_settings_snapshot(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  with s as (
    select coalesce(x.provider, 'none') as provider, x.itrk_token_hash is not null as paired,
      x.itrk_token_hint, x.itrk_token_created_at
    from (select 1) one left join public.tenant_legal_settings x on x.tenant_id = p_tenant_id
  ), missing as (
    select coalesce(jsonb_agg(t.kind order by t.ord), '[]'::jsonb) as types
    from s, unnest(array['impressum','datenschutz','agb','widerruf']) with ordinality as t(kind, ord)
    where not exists (select 1 from public.tenant_legal_texts lt
      where lt.tenant_id = p_tenant_id and lt.text_type = t.kind and lt.source = s.provider)
  )
  select jsonb_build_object(
    'provider', s.provider,
    'itrk', jsonb_build_object('paired', s.paired, 'tokenHint', s.itrk_token_hint, 'tokenCreatedAt', s.itrk_token_created_at),
    'texts', (select coalesce(jsonb_agg(jsonb_build_object('type', lt.text_type, 'source', lt.source, 'title', lt.title,
        'receivedAt', lt.received_at, 'characters', length(lt.html)) order by lt.source, lt.text_type), '[]'::jsonb)
      from public.tenant_legal_texts lt where lt.tenant_id = p_tenant_id),
    'missing', missing.types,
    'goLiveReady', s.provider <> 'none' and jsonb_array_length(missing.types) = 0)
  from s, missing;
$$;
revoke all on function public.legal_settings_snapshot(uuid) from public, anon, authenticated;

create function public.legal_audit(p_tenant_id uuid, p_actor uuid, p_role public.user_role, p_source text,
  p_action text, p_target text, p_previous jsonb, p_next jsonb) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, p_actor, p_role, p_source, p_action, p_target, p_previous, p_next);
$$;
revoke all on function public.legal_audit(uuid, uuid, public.user_role, text, text, text, jsonb, jsonb) from public, anon, authenticated;

-- Owners and admins read the settings, also while the restaurant is suspended.
create function public.get_tenant_legal_settings_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'Only owners and admins may read the legal text settings' using errcode = '42501';
  end if;
  return public.legal_settings_snapshot(p_tenant_id);
end $$;
revoke all on function public.get_tenant_legal_settings_v1(uuid) from public, anon;
grant execute on function public.get_tenant_legal_settings_v1(uuid) to authenticated;

-- Chooses the source the shop shows. Writes need an owner/admin of an active restaurant.
create function public.set_tenant_legal_provider_v1(p_tenant_id uuid, p_provider text, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev text; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_provider is null or p_provider not in ('none','manual','itrk') then
    raise exception 'Unknown legal text provider' using errcode = '22023';
  end if;
  insert into public.tenant_legal_settings(tenant_id) values (p_tenant_id) on conflict (tenant_id) do nothing;
  select provider into v_prev from public.tenant_legal_settings where tenant_id = p_tenant_id for update;
  if v_prev is distinct from p_provider then
    update public.tenant_legal_settings set provider = p_provider, updated_at = now(), updated_by = auth.uid()
      where tenant_id = p_tenant_id;
    perform public.legal_audit(p_tenant_id, auth.uid(), v_role, p_source, 'legal.provider_changed', 'legal',
      jsonb_build_object('provider', v_prev), jsonb_build_object('provider', p_provider));
  end if;
  return public.legal_settings_snapshot(p_tenant_id);
end $$;
revoke all on function public.set_tenant_legal_provider_v1(uuid, text, text) from public, anon;
grant execute on function public.set_tenant_legal_provider_v1(uuid, text, text) to authenticated;

-- Manual fallback: stores a pasted text, or removes it when p_html is null or blank.
create function public.save_tenant_legal_text_v1(p_tenant_id uuid, p_type text, p_title text, p_html text, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_html text := nullif(btrim(p_html), ''); v_title text := nullif(btrim(p_title), ''); begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_type is null or p_type not in ('impressum','datenschutz','agb','widerruf') then
    raise exception 'Unknown legal text type' using errcode = '22023';
  end if;
  if v_html is null then
    delete from public.tenant_legal_texts where tenant_id = p_tenant_id and text_type = p_type and source = 'manual';
    if found then
      perform public.legal_audit(p_tenant_id, auth.uid(), v_role, p_source, 'legal.text_removed', 'manual:' || p_type, null, null);
    end if;
    return public.legal_settings_snapshot(p_tenant_id);
  end if;
  if v_title is null or length(v_title) > 200 then raise exception 'A title of at most 200 characters is required' using errcode = '22023'; end if;
  if length(v_html) > 300000 then raise exception 'Legal text is too long' using errcode = '22023'; end if;
  insert into public.tenant_legal_texts(tenant_id, text_type, source, title, html, received_at, updated_by)
  values (p_tenant_id, p_type, 'manual', v_title, v_html, now(), auth.uid())
  on conflict (tenant_id, text_type, source) do update set title = excluded.title, html = excluded.html,
    received_at = now(), updated_by = auth.uid();
  perform public.legal_audit(p_tenant_id, auth.uid(), v_role, p_source, 'legal.text_saved', 'manual:' || p_type, null,
    jsonb_build_object('title', v_title, 'characters', length(v_html), 'sha256', encode(extensions.digest(v_html, 'sha256'), 'hex')));
  return public.legal_settings_snapshot(p_tenant_id);
end $$;
revoke all on function public.save_tenant_legal_text_v1(uuid, text, text, text, text) from public, anon;
grant execute on function public.save_tenant_legal_text_v1(uuid, text, text, text, text) to authenticated;

-- Creates (or replaces) the provider pairing token and returns it once. The plaintext token is a
-- credential meant for the secure admin form (docs/SECURITY_INTEGRATIONS.md), so a caller that declares
-- p_source 'ai' is refused. p_source is self-declared, advisory audit metadata: the refusal only stops a
-- well-behaved AI client that labels itself and is not an enforced boundary (see docs/LEGAL_TEXTS.md).
create function public.create_legal_provider_token_v1(p_tenant_id uuid, p_provider text, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_token text; v_hint text; v_prev text; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_source = 'ai' then
    raise exception 'Provider tokens are created in the admin UI only' using errcode = '42501';
  end if;
  if p_provider is distinct from 'itrk' then raise exception 'Unknown legal text provider' using errcode = '22023'; end if;
  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  v_hint := right(v_token, 4);
  insert into public.tenant_legal_settings(tenant_id) values (p_tenant_id) on conflict (tenant_id) do nothing;
  select itrk_token_hint into v_prev from public.tenant_legal_settings where tenant_id = p_tenant_id for update;
  update public.tenant_legal_settings set itrk_token_hash = extensions.digest(v_token, 'sha256'), itrk_token_hint = v_hint,
    itrk_token_created_at = now(), updated_at = now(), updated_by = auth.uid()
  where tenant_id = p_tenant_id;
  perform public.legal_audit(p_tenant_id, auth.uid(), v_role, p_source, 'legal.provider_token_created', p_provider,
    jsonb_build_object('tokenHint', v_prev), jsonb_build_object('tokenHint', v_hint));
  return jsonb_build_object('token', v_token, 'settings', public.legal_settings_snapshot(p_tenant_id));
end $$;
revoke all on function public.create_legal_provider_token_v1(uuid, text, text) from public, anon;
grant execute on function public.create_legal_provider_token_v1(uuid, text, text) to authenticated;

-- Disconnects the provider: the token stops working. Texts already received stay stored.
create function public.revoke_legal_provider_token_v1(p_tenant_id uuid, p_provider text, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_prev text; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_provider is distinct from 'itrk' then raise exception 'Unknown legal text provider' using errcode = '22023'; end if;
  select itrk_token_hint into v_prev from public.tenant_legal_settings where tenant_id = p_tenant_id and itrk_token_hash is not null for update;
  if found then
    update public.tenant_legal_settings set itrk_token_hash = null, itrk_token_hint = null, itrk_token_created_at = null,
      updated_at = now(), updated_by = auth.uid()
    where tenant_id = p_tenant_id;
    perform public.legal_audit(p_tenant_id, auth.uid(), v_role, p_source, 'legal.provider_token_revoked', p_provider,
      jsonb_build_object('tokenHint', v_prev), null);
  end if;
  return public.legal_settings_snapshot(p_tenant_id);
end $$;
revoke all on function public.revoke_legal_provider_token_v1(uuid, text, text) from public, anon;
grant execute on function public.revoke_legal_provider_token_v1(uuid, text, text) to authenticated;

-- Provider side (service role only, admin Worker). The token identifies the restaurant.
-- Returns 'ok', 'unauthorized' (unknown token) or 'suspended' (restaurant is suspended).
create function public.check_legal_provider_token_v1(p_provider text, p_token text) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case when p_provider is distinct from 'itrk' or coalesce(p_token, '') !~ '^[0-9a-f]{64}$' then 'unauthorized'
    else coalesce((select case when t.is_active then 'ok' else 'suspended' end
      from public.tenant_legal_settings s join public.tenants t on t.id = s.tenant_id
      where s.itrk_token_hash = extensions.digest(p_token, 'sha256')), 'unauthorized') end;
$$;
revoke all on function public.check_legal_provider_token_v1(text, text) from public, anon, authenticated;
grant execute on function public.check_legal_provider_token_v1(text, text) to service_role;

-- Stores one pushed text (German, Germany) as the provider's current version. Same results as above,
-- plus 'stored'. Each push is audited without an actor (source 'api', target provider:type).
create function public.receive_legal_provider_text_v1(p_provider text, p_token text, p_type text, p_title text, p_html text)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_check text; v_tenant uuid; v_html text := nullif(btrim(p_html), ''); v_title text := nullif(btrim(p_title), ''); begin
  v_check := public.check_legal_provider_token_v1(p_provider, p_token);
  if v_check <> 'ok' then return v_check; end if;
  if p_type is null or p_type not in ('impressum','datenschutz','agb','widerruf') then
    raise exception 'Unknown legal text type' using errcode = '22023';
  end if;
  if v_title is null or length(v_title) > 200 or v_html is null or length(v_html) > 300000 then
    raise exception 'Legal text title or content invalid' using errcode = '22023';
  end if;
  select tenant_id into strict v_tenant from public.tenant_legal_settings where itrk_token_hash = extensions.digest(p_token, 'sha256');
  insert into public.tenant_legal_texts(tenant_id, text_type, source, title, html, received_at, updated_by)
  values (v_tenant, p_type, p_provider, v_title, v_html, now(), null)
  on conflict (tenant_id, text_type, source) do update set title = excluded.title, html = excluded.html,
    received_at = now(), updated_by = null;
  perform public.legal_audit(v_tenant, null, null, 'api', 'legal.text_received', p_provider || ':' || p_type, null,
    jsonb_build_object('title', v_title, 'characters', length(v_html), 'sha256', encode(extensions.digest(v_html, 'sha256'), 'hex')));
  return 'stored';
end $$;
revoke all on function public.receive_legal_provider_text_v1(text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.receive_legal_provider_text_v1(text, text, text, text, text) to service_role;

-- The shop's read: the text of the chosen source for an active restaurant, or null (placeholder).
create function public.get_public_legal_text_v1(p_tenant_id uuid, p_type text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('type', lt.text_type, 'title', lt.title, 'html', lt.html, 'updatedAt', lt.received_at)
  from public.tenant_legal_settings s
  join public.tenants t on t.id = s.tenant_id and t.is_active
  join public.tenant_legal_texts lt on lt.tenant_id = s.tenant_id and lt.source = s.provider and lt.text_type = p_type
  where s.tenant_id = p_tenant_id;
$$;
revoke all on function public.get_public_legal_text_v1(uuid, text) from public;
grant execute on function public.get_public_legal_text_v1(uuid, text) to anon, authenticated;
