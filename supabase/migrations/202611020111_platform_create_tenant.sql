-- Superadmin stage 1, ship B (docs/PLATTFORM_KONSOLE.md "Betrieb anlegen"): a platform admin creates a business with
-- one click. Prepared migration ONLY. Never apply to production without review.
--
--   platform_create_tenant_v1           service role (admin Worker POST /api/platform/tenants): in ONE transaction the
--                                       business, its start settings, the AI budget, Usta and workers (OFF, trigger of
--                                       202611020101), optionally the assortment of another business, and the owner
--                                       invitation. Returns the invitation token to the Worker only, which mails it
--                                       after the commit and never hands it to the browser.
--   platform_resend_owner_invitation_v1 service role (POST /api/platform/tenants/invitation): a new link for the owner
--                                       invitation of a business that has no owner yet (the mail failed or expired).
--
-- The gate: the Worker first asks platform_admin_status_v1 with the caller's JWT (a platform_admins row AND a session at
-- aal2), then calls these with the service role and the caller's user id; the RPCs check the platform_admins row again.
-- Every call is audited in platform_audit_events (source admin_ui) and in the new business's tenant_admin_audit_events.
--
-- Start settings (as supabase/seed/staging_test_tenant.sql, but nothing open or live): opening hours closed on all
-- seven days, delivery off, Stripe and PayPal not connected, e-mail settings empty, legal texts provider 'none' (the shop
-- refuses orders until the business connects IT-Recht Kanzlei or enters its own texts; no legal texts are generated or
-- copied), AI budget 30 EUR a month. Without a domain the business is not live. The design preset is a shop theme of
-- ship C (tenants.shop_theme, 202611021201_shop_theme.sql: 'papier' or 'mint', default 'papier'), written in the same
-- transaction; afterwards only platform_set_tenant_shop_theme_v1 changes it.
--
-- Assortment copy ("Sortiment kopieren von …"): only what the source shop shows - active categories (under copied
-- parents), available products (without a category or in a copied one), active product options, active option groups
-- with their active items and product links, menus (product_bundles) of copied products. Every reference points to a
-- copied row; the source business is named only in platform_audit_events, never in the new business's audit. Not
-- copied: inactive or unavailable rows, SKU and EAN, photos and videos (no Storage objects, no media rows, no
-- image or video columns, no menu banner), purchase, food and packaging costs (internal figures of the source
-- business), food declarations (allergens and additives are the new business's own legal
-- statement; its items stay unorderable until it declares them), stock, orders, customers, promotions, loyalty,
-- upselling, integrations and their mappings, legal texts.
--
-- Superadmin gets no membership and no tenant RLS bypass: the business is reached only through the owner invitation.

-- ---------------------------------------------------------------------------------------------
-- Helpers (internal; not granted to any API role).
-- ---------------------------------------------------------------------------------------------
-- Raises 42501 unless p_actor is in platform_admins. The aal2 half of the gate is checked by the Worker under the
-- caller's JWT (platform_admin_status_v1) before it calls the service-role RPCs.
create function public.platform_admin_check(p_actor uuid) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_actor is null or not exists (select 1 from public.platform_admins where user_id = p_actor) then
    raise exception 'not authorized' using errcode = '42501';
  end if;
end $$;
revoke all on function public.platform_admin_check(uuid) from public, anon, authenticated;

-- Issues (or renews) the owner invitation of p_tenant_id and audits it in the business. Same token scheme as
-- create_tenant_invitation_v1 (SHA-256 stored, token returned to the Worker), but the inviter is a platform admin who is
-- not a member, so the role check of the team RPCs does not apply. actor_role stays null in the audit row.
create function public.platform_owner_invitation(p_tenant_id uuid, p_actor uuid, p_email text, p_locale text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_token text := encode(extensions.gen_random_bytes(32), 'hex'); v_prev public.tenant_invitations; v_row public.tenant_invitations; begin
  perform pg_advisory_xact_lock(hashtextextended('tenant_users:' || p_tenant_id::text, 0));
  select * into v_prev from public.tenant_invitations where tenant_id = p_tenant_id and email = p_email and status = 'pending' for update;
  if v_prev.id is null then
    insert into public.tenant_invitations(tenant_id, email, role, token_hash, invited_by, expires_at, locale)
    values (p_tenant_id, p_email, 'owner', extensions.digest(v_token, 'sha256'), p_actor, now() + interval '7 days', p_locale)
    returning * into v_row;
  else
    if v_prev.sent_at > now() - interval '1 minute' then
      raise exception 'Invitation was sent less than a minute ago' using errcode = '55000', hint = 'invitation_cooldown';
    end if;
    update public.tenant_invitations set role = 'owner', token_hash = extensions.digest(v_token, 'sha256'), invited_by = p_actor,
      sent_at = now(), send_count = send_count + 1, expires_at = now() + interval '7 days'
    where id = v_prev.id returning * into v_row;
  end if;
  perform public.tenant_invitation_audit(v_row, p_actor, null, 'admin_ui',
    case when v_prev.id is null then 'invitation.created' else 'invitation.resent' end,
    case when v_prev.id is not null then jsonb_build_object('email', v_prev.email, 'role', v_prev.role, 'expiresAt', v_prev.expires_at) end,
    jsonb_build_object('email', v_row.email, 'role', v_row.role, 'expiresAt', v_row.expires_at, 'by', 'platform'));
  return public.tenant_invitation_mail(v_row, v_token);
end $$;
revoke all on function public.platform_owner_invitation(uuid, uuid, text, text) from public, anon, authenticated;

-- Copies what the shop of p_source shows into the empty business p_target (see the header for what is and is not
-- copied). New ids throughout; every reference is mapped to a copied row, so nothing points back into p_source.
-- Returns {"categories", "products", "optionGroups", "menus"}.
create function public.platform_copy_assortment(p_source uuid, p_target uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_cat jsonb; v_prod jsonb; v_grp jsonb; v_counts jsonb; begin
  -- Active categories whose parents are all copied (a category under an inactive one is not shown).
  with recursive shown as (
    select c.id from public.categories c where c.tenant_id = p_source and c.is_active and c.parent_id is null
    union
    select c.id from public.categories c join shown s on s.id = c.parent_id where c.tenant_id = p_source and c.is_active)
  select coalesce(jsonb_object_agg(id, gen_random_uuid()), '{}'::jsonb) into v_cat from shown;
  -- Available products without a category or in a copied one.
  select coalesce(jsonb_object_agg(p.id, gen_random_uuid()), '{}'::jsonb) into v_prod from public.products p
  where p.tenant_id = p_source and p.is_available and (p.category_id is null or v_cat ? p.category_id::text);
  select coalesce(jsonb_object_agg(id, gen_random_uuid()), '{}'::jsonb) into v_grp from public.product_option_groups
  where tenant_id = p_source and is_active;

  insert into public.categories(id, tenant_id, name, slug, description, sort_order, is_active, parent_id)
  select (v_cat->>c.id::text)::uuid, p_target, c.name, c.slug, c.description, c.sort_order, true, (v_cat->>c.parent_id::text)::uuid
  from public.categories c where c.tenant_id = p_source and v_cat ? c.id::text;

  -- Products: structure and selling prices. No photo or video, no stock, nothing sold out, no SKU or EAN, and no
  -- purchase, food or packaging costs (internal figures of the source business, not part of its shop).
  insert into public.products(id, tenant_id, category_id, name, slug, description, price_cents, is_available, sort_order, sku, ean,
    unit, selling_price_net_cents, selling_price_gross_cents, tax_rate, minimum_stock, stock_management, allow_negative_stock, quick_edit)
  select (v_prod->>p.id::text)::uuid, p_target, (v_cat->>p.category_id::text)::uuid, p.name, p.slug, p.description, p.price_cents,
    true, p.sort_order, null, null, p.unit, p.selling_price_net_cents, p.selling_price_gross_cents,
    p.tax_rate, p.minimum_stock, p.stock_management, p.allow_negative_stock, p.quick_edit
  from public.products p where p.tenant_id = p_source and v_prod ? p.id::text;

  insert into public.product_options(tenant_id, product_id, name, price_delta_cents, is_active, sort_order)
  select p_target, (v_prod->>o.product_id::text)::uuid, o.name, o.price_delta_cents, true, o.sort_order
  from public.product_options o where o.tenant_id = p_source and o.is_active and v_prod ? o.product_id::text;

  -- Option groups first without their category source, so the source sync does not fill them before their items are
  -- copied; the source is set at the end and the sync then finds the copied items in place.
  insert into public.product_option_groups(id, tenant_id, name, description, min_selections, max_selections, is_required, is_active,
    sort_order, free_selection_count, extra_selection_price_cents, charge_additional_from_product, show_images, show_descriptions, kind)
  select (v_grp->>g.id::text)::uuid, p_target, g.name, g.description, g.min_selections, g.max_selections, g.is_required, true,
    g.sort_order, g.free_selection_count, g.extra_selection_price_cents, g.charge_additional_from_product, g.show_images, g.show_descriptions, g.kind
  from public.product_option_groups g where g.tenant_id = p_source and v_grp ? g.id::text;

  insert into public.product_option_group_items(tenant_id, group_id, name, price_delta_cents, is_active, sort_order, linked_product_id,
    default_selected, price_override_cents, max_quantity)
  select p_target, (v_grp->>i.group_id::text)::uuid, i.name, i.price_delta_cents, true, i.sort_order,
    (v_prod->>i.linked_product_id::text)::uuid, i.default_selected, i.price_override_cents, i.max_quantity
  from public.product_option_group_items i
  where i.tenant_id = p_source and i.is_active and v_grp ? i.group_id::text
    and (i.linked_product_id is null or v_prod ? i.linked_product_id::text);

  insert into public.product_option_group_products(tenant_id, product_id, group_id, sort_order, show_in_menus)
  select p_target, (v_prod->>l.product_id::text)::uuid, (v_grp->>l.group_id::text)::uuid, l.sort_order, l.show_in_menus
  from public.product_option_group_products l
  where l.tenant_id = p_source and v_prod ? l.product_id::text and v_grp ? l.group_id::text;

  -- Menus: the pricing; the banner is a composition of photos and is not copied.
  insert into public.product_bundles(tenant_id, product_id, pricing_mode, pricing_percent, pricing_amount_cents)
  select p_target, (v_prod->>b.product_id::text)::uuid, b.pricing_mode, b.pricing_percent, b.pricing_amount_cents
  from public.product_bundles b where b.tenant_id = p_source and v_prod ? b.product_id::text;

  update public.product_option_groups t set source_category_id = (v_cat->>s.source_category_id::text)::uuid
  from public.product_option_groups s
  where s.tenant_id = p_source and v_cat ? s.source_category_id::text and t.tenant_id = p_target and t.id = (v_grp->>s.id::text)::uuid;

  select jsonb_build_object(
    'categories', (select count(*) from public.categories where tenant_id = p_target),
    'products', (select count(*) from public.products where tenant_id = p_target),
    'optionGroups', (select count(*) from public.product_option_groups where tenant_id = p_target),
    'menus', (select count(*) from public.product_bundles where tenant_id = p_target)) into v_counts;
  return v_counts;
end $$;
revoke all on function public.platform_copy_assortment(uuid, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Create a business.
-- ---------------------------------------------------------------------------------------------
-- p_tenant_id: chosen by the Worker, so an uploaded logo can already sit in the business's folder of tenant-logos
-- (p_logo_path = <p_tenant_id>/<uuid>.<png|jpg|webp>, checked like set_tenant_logo_v1). p_locale: the owner's language
-- for the invitation and, after acceptance, their messages (message_locales). p_copy_from: optional source business.
-- Refusals carry a hint the Worker maps to German text: invalid_name, invalid_slug, slug_taken, invalid_domain,
-- domain_taken, invalid_locale, invalid_email, invalid_preset, invalid_logo, copy_source_invalid, tenant_exists.
-- Returns {"tenant": {id, name, slug, domain}, "copied": {...} | null, "locale", "invitation": <tenant_invitation_mail with token>}.
create function public.platform_create_tenant_v1(p_actor_user_id uuid, p_tenant_id uuid, p_name text, p_slug text, p_domain text,
  p_locale text, p_owner_email text, p_copy_from uuid default null, p_logo_path text default null, p_design_preset text default 'papier')
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_name text := btrim(coalesce(p_name, ''));
  v_slug text := lower(btrim(coalesce(p_slug, '')));
  v_domain text := nullif(lower(btrim(coalesce(p_domain, ''))), '');
  v_email text := lower(btrim(coalesce(p_owner_email, '')));
  v_logo text := nullif(btrim(coalesce(p_logo_path, '')), '');
  v_locale text; v_theme text; v_meta jsonb; v_copied jsonb; v_invitation jsonb; v_tenant public.tenants;
begin
  perform public.platform_admin_check(p_actor_user_id);
  -- One create at a time, so the slug and domain checks below cannot race each other.
  perform pg_advisory_xact_lock(hashtextextended('platform_create_tenant', 0));

  if p_tenant_id is null then raise exception 'Tenant id is required' using errcode = '22023', hint = 'tenant_exists'; end if;
  if exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'A business with this id exists' using errcode = '23505', hint = 'tenant_exists';
  end if;
  if v_name = '' or length(v_name) > 120 or v_name ~ '[[:cntrl:]]' then
    raise exception 'Invalid name' using errcode = '22023', hint = 'invalid_name';
  end if;
  if v_slug !~ '^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$' then
    raise exception 'Invalid slug' using errcode = '22023', hint = 'invalid_slug';
  end if;
  if exists (select 1 from public.tenants where slug = v_slug) then
    raise exception 'Slug is taken' using errcode = '23505', hint = 'slug_taken';
  end if;
  if v_domain is not null and (length(v_domain) > 253
      or v_domain !~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$') then
    raise exception 'Invalid domain' using errcode = '22023', hint = 'invalid_domain';
  end if;
  if v_domain is not null and exists (select 1 from public.tenants where domain = v_domain) then
    raise exception 'Domain is taken' using errcode = '23505', hint = 'domain_taken';
  end if;
  v_locale := public.message_locale_code(p_locale);
  if length(v_email) > 254 or v_email !~ '^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$' then
    raise exception 'Invalid e-mail address' using errcode = '22023', hint = 'invalid_email';
  end if;
  v_theme := coalesce(p_design_preset, 'papier');
  if v_theme not in ('papier', 'mint') then
    raise exception 'Unknown design preset' using errcode = '22023', hint = 'invalid_preset';
  end if;
  if p_copy_from is not null and not exists (select 1 from public.tenants where id = p_copy_from) then
    raise exception 'Copy source not found' using errcode = '22023', hint = 'copy_source_invalid';
  end if;
  if v_logo is not null then
    if public.tenant_logo_object_tenant('tenant-logos', v_logo) is distinct from p_tenant_id then
      raise exception 'Logo path must be in the new business''s folder' using errcode = '22023', hint = 'invalid_logo';
    end if;
    select o.metadata into v_meta from storage.objects o where o.bucket_id = 'tenant-logos' and o.name = v_logo;
    if not found or coalesce(v_meta ->> 'mimetype', '') not in ('image/png','image/jpeg','image/webp')
       or coalesce((v_meta ->> 'size')::bigint, 0) not between 1 and 524288 then
      raise exception 'The logo must be an uploaded PNG, JPEG or WebP file of at most 512 KB' using errcode = '22023', hint = 'invalid_logo';
    end if;
  end if;

  -- The business. Its triggers add the additive list, the upsell starter rule and Usta with workers and grants (OFF).
  insert into public.tenants(id, name, slug, domain, is_active, logo_path, logo_updated_at, shop_theme)
  values (p_tenant_id, v_name, v_slug, v_domain, true, v_logo, case when v_logo is not null then now() end, v_theme)
  returning * into v_tenant;

  insert into public.tenant_opening_hours(tenant_id, weekday, is_closed)
  select p_tenant_id, d, true from generate_series(1, 7) d;
  insert into public.tenant_delivery_settings(tenant_id, is_enabled) values (p_tenant_id, false);
  insert into public.tenant_integrations(tenant_id, provider) values (p_tenant_id, 'stripe'), (p_tenant_id, 'paypal');
  insert into public.tenant_email_settings(tenant_id) values (p_tenant_id);
  insert into public.tenant_legal_settings(tenant_id, provider, updated_by) values (p_tenant_id, 'none', p_actor_user_id);
  insert into public.tenant_ai_budgets(tenant_id, monthly_budget_eur, updated_by, updated_source)
  values (p_tenant_id, public.ai_default_budget_eur(), p_actor_user_id, 'admin_ui');

  if p_copy_from is not null then v_copied := public.platform_copy_assortment(p_copy_from, p_tenant_id); end if;

  v_invitation := public.platform_owner_invitation(p_tenant_id, p_actor_user_id, v_email, v_locale);

  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, p_actor_user_id, null, 'admin_ui', 'tenant.created', p_tenant_id::text, null,
    jsonb_strip_nulls(jsonb_build_object('name', v_name, 'slug', v_slug, 'domain', v_domain, 'shopTheme', v_theme,
      'logo', v_logo is not null, 'copied', v_copied, 'by', 'platform')));
  insert into public.platform_audit_events(actor, source, action, next)
  values (p_actor_user_id::text, 'admin_ui', 'platform.tenant_created',
    jsonb_strip_nulls(jsonb_build_object('tenantId', p_tenant_id, 'name', v_name, 'slug', v_slug, 'domain', v_domain,
      'locale', v_locale, 'shopTheme', v_theme, 'logo', v_logo is not null, 'copiedFrom', p_copy_from, 'copied', v_copied,
      'invitationId', v_invitation->>'id')));

  return jsonb_build_object(
    'tenant', jsonb_build_object('id', v_tenant.id, 'name', v_tenant.name, 'slug', v_tenant.slug, 'domain', v_tenant.domain),
    'copied', v_copied,
    'locale', v_locale,
    'invitation', v_invitation);
end $$;
revoke all on function public.platform_create_tenant_v1(uuid, uuid, text, text, text, text, text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.platform_create_tenant_v1(uuid, uuid, text, text, text, text, text, uuid, text, text) to service_role;

-- ---------------------------------------------------------------------------------------------
-- Resend the owner invitation (the first mail failed, or the link expired before anyone accepted).
-- Only while the business has no owner: once an owner exists, the owner manages the team (resend_tenant_invitation_v1).
-- Refusals: owner_exists, invitation_invalid, invitation_cooldown. Returns {"tenant", "locale", "invitation"} like the create.
-- ---------------------------------------------------------------------------------------------
create function public.platform_resend_owner_invitation_v1(p_actor_user_id uuid, p_tenant_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_tenant public.tenants; v_inv public.tenant_invitations; v_invitation jsonb; begin
  perform public.platform_admin_check(p_actor_user_id);
  perform pg_advisory_xact_lock(hashtextextended('tenant_users:' || p_tenant_id::text, 0));
  select * into v_tenant from public.tenants where id = p_tenant_id;
  if v_tenant.id is null then raise exception 'Business not found' using errcode = 'P0002', hint = 'invitation_invalid'; end if;
  if exists (select 1 from public.tenant_users where tenant_id = p_tenant_id and role = 'owner') then
    raise exception 'The business has an owner' using errcode = '55000', hint = 'owner_exists';
  end if;
  select * into v_inv from public.tenant_invitations where tenant_id = p_tenant_id and status = 'pending' and role = 'owner'
    order by created_at desc limit 1;
  if v_inv.id is null then raise exception 'No open owner invitation' using errcode = 'P0002', hint = 'invitation_invalid'; end if;
  v_invitation := public.platform_owner_invitation(p_tenant_id, p_actor_user_id, v_inv.email, v_inv.locale);
  insert into public.platform_audit_events(actor, source, action, next)
  values (p_actor_user_id::text, 'admin_ui', 'platform.owner_invitation_resent',
    jsonb_build_object('tenantId', p_tenant_id, 'invitationId', v_invitation->>'id'));
  return jsonb_build_object(
    'tenant', jsonb_build_object('id', v_tenant.id, 'name', v_tenant.name, 'slug', v_tenant.slug, 'domain', v_tenant.domain),
    'locale', v_inv.locale,
    'invitation', v_invitation);
end $$;
revoke all on function public.platform_resend_owner_invitation_v1(uuid, uuid) from public, anon, authenticated;
grant execute on function public.platform_resend_owner_invitation_v1(uuid, uuid) to service_role;
