-- Tenant logo: admin, kitchen and delivery show each restaurant's own logo top left (sidebar and phone header);
-- without a logo they show its name as a wordmark. docs/MANDANTEN_LOGO.md.
--
-- A logo comes from one of two sources:
--   upload  a file in the private Storage bucket tenant-logos under <tenant_id>/<uuid>.<png|jpg|webp>; the bucket
--           refuses other types and files over 512 KB. SVG is not stored (the admin UI turns an SVG into a PNG
--           before uploading, so no script-capable file is ever served from the bucket).
--   url     an https address of an image the restaurant already publishes, e.g. the logo of its own shop.
-- Storage access is tenant-scoped:
--   every member of the restaurant reads its logo files (the logo shows for kitchen and driver accounts too)
--   owners and admins of an active restaurant upload new files and delete files that are not the current logo
--   nobody overwrites a file (no update policy): a new logo is always a new file
-- tenants.logo_path / tenants.logo_url name the current logo. Only set_tenant_logo_v1 and set_tenant_logo_url_v1
-- change them, after checking the caller's role (and for an upload the file), and they audit every change in
-- tenant_admin_audit_events. The admin UI and API/AI clients with a member's JWT use the same calls.

alter table public.tenants
  add column logo_path text,
  add column logo_url text,
  add column logo_updated_at timestamptz,
  add constraint tenants_logo_path_check check (logo_path is null or split_part(logo_path, '/', 1) = id::text),
  add constraint tenants_logo_url_check check (logo_url is null or (logo_url ~ '^https://[^[:space:]"''<>\\]+$' and length(logo_url) <= 500)),
  add constraint tenants_logo_single_source_check check (logo_path is null or logo_url is null);
comment on column public.tenants.logo_path is
  'Object name of the uploaded logo in the private Storage bucket tenant-logos. Written by set_tenant_logo_v1 only.';
comment on column public.tenants.logo_url is
  'https address of a logo the restaurant publishes itself (e.g. its shop logo). Written by set_tenant_logo_url_v1 only.';

-- Köfteman (tenant cafe0000-0000-4000-8000-00000000f00d) shows the logo of its shop, which serves
-- apps/ordering/public/images/logo.svg on its domain. It keeps exactly that logo in the admin without anyone uploading
-- it; it stays tenant data and is replaced or removed in the admin like any other logo. That file is Köfteman's logo,
-- so every other restaurant, existing or created later, starts without a logo and shows its name. No-op where the
-- tenant does not exist or has no shop domain.
update public.tenants set logo_url = 'https://' || domain || '/images/logo.svg', logo_updated_at = now()
  where id = 'cafe0000-0000-4000-8000-00000000f00d'
    and domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' and logo_path is null and logo_url is null;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tenant-logos', 'tenant-logos', false, 524288, array['image/png','image/jpeg','image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- The restaurant a logo object belongs to, or null for any other bucket or a name that is not
-- <tenant uuid>/<uuid>.<png|jpg|webp>. Used by the Storage policies (as the caller) and the RPC.
create function public.tenant_logo_object_tenant(p_bucket_id text, p_name text) returns uuid
language sql immutable set search_path = public, pg_temp as $$
  select case when p_bucket_id = 'tenant-logos'
    and p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp)$'
    then split_part(p_name, '/', 1)::uuid end;
$$;
revoke all on function public.tenant_logo_object_tenant(text, text) from public, anon;
grant execute on function public.tenant_logo_object_tenant(text, text) to authenticated;

-- Upload gate: owner/admin of an active restaurant, and fewer than 10 files in its folder (the admin UI deletes
-- replaced files; the cap keeps a failing or misbehaving client from filling the bucket).
create function public.tenant_logo_upload_allowed(p_tenant_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_tenant_id is not null and public.can_write_tenant(p_tenant_id, '{owner,admin}')
    and (select count(*) from storage.objects o where o.bucket_id = 'tenant-logos' and o.name like p_tenant_id::text || '/%') < 10;
$$;
revoke all on function public.tenant_logo_upload_allowed(uuid) from public, anon;
grant execute on function public.tenant_logo_upload_allowed(uuid) to authenticated;

-- Whether p_name is a restaurant's current logo; that file cannot be deleted until another logo or none is set.
create function public.tenant_logo_in_use(p_name text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.tenants t where t.logo_path = p_name);
$$;
revoke all on function public.tenant_logo_in_use(text) from public, anon;
grant execute on function public.tenant_logo_in_use(text) to authenticated;

create policy tenant_logos_member_select on storage.objects for select to authenticated
  using (public.is_tenant_member(public.tenant_logo_object_tenant(bucket_id, name)));
create policy tenant_logos_manager_insert on storage.objects for insert to authenticated
  with check (public.tenant_logo_upload_allowed(public.tenant_logo_object_tenant(bucket_id, name)));
create policy tenant_logos_manager_delete on storage.objects for delete to authenticated
  using (public.can_write_tenant(public.tenant_logo_object_tenant(bucket_id, name), '{owner,admin}')
         and not public.tenant_logo_in_use(name));

-- The current logo: source (upload, url or null), object name or address, type and size of an upload, when it was
-- set; canEdit tells the UI whether to offer changes.
create function public.tenant_logo_snapshot(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'source', case when t.logo_path is not null then 'upload' when t.logo_url is not null then 'url' end,
    'path', t.logo_path,
    'url', t.logo_url,
    'mimeType', o.metadata ->> 'mimetype',
    'bytes', (o.metadata ->> 'size')::bigint,
    'updatedAt', t.logo_updated_at,
    'canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'))
  from public.tenants t
  left join storage.objects o on o.bucket_id = 'tenant-logos' and o.name = t.logo_path
  where t.id = p_tenant_id;
$$;
revoke all on function public.tenant_logo_snapshot(uuid) from public, anon, authenticated;

-- Writes the new logo (at most one of p_path, p_url; both null removes it) and audits a change. The caller has
-- checked the role and the input. Returns the snapshot plus replacedPath: an uploaded file that is no longer the
-- logo, which the caller may now delete from Storage (the database cannot delete Storage files itself).
create function public.tenant_logo_write(p_tenant_id uuid, p_role public.user_role, p_source text, p_path text, p_url text, p_meta jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_prev record; begin
  select logo_path, logo_url into v_prev from public.tenants where id = p_tenant_id for update;
  if (v_prev.logo_path, v_prev.logo_url) is not distinct from (p_path, p_url) then
    return public.tenant_logo_snapshot(p_tenant_id) || jsonb_build_object('replacedPath', null);
  end if;
  update public.tenants set logo_path = p_path, logo_url = p_url, logo_updated_at = now() where id = p_tenant_id;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), p_role, p_source,
    case when p_path is null and p_url is null then 'branding.logo_removed' else 'branding.logo_set' end, 'logo',
    jsonb_strip_nulls(jsonb_build_object('path', v_prev.logo_path, 'url', v_prev.logo_url)),
    case when p_path is not null then jsonb_build_object('path', p_path, 'mimeType', p_meta ->> 'mimetype', 'bytes', (p_meta ->> 'size')::bigint)
         when p_url is not null then jsonb_build_object('url', p_url) end);
  return public.tenant_logo_snapshot(p_tenant_id)
    || jsonb_build_object('replacedPath', case when v_prev.logo_path is distinct from p_path then v_prev.logo_path end);
end $$;
revoke all on function public.tenant_logo_write(uuid, public.user_role, text, text, text, jsonb) from public, anon, authenticated;

-- Every member reads which logo is set (kitchen and driver accounts show it as well), also while suspended.
create function public.get_tenant_logo_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_tenant_member(p_tenant_id) then
    raise exception 'Only members of the restaurant may read its logo' using errcode = '42501';
  end if;
  return public.tenant_logo_snapshot(p_tenant_id);
end $$;
revoke all on function public.get_tenant_logo_v1(uuid) from public, anon;
grant execute on function public.get_tenant_logo_v1(uuid) to authenticated;

-- Sets the uploaded file p_path as the logo, or removes the logo when p_path is null or blank. Owners and admins
-- of an active restaurant only. The file must already be in the restaurant's folder of tenant-logos, as PNG, JPEG
-- or WebP of at most 512 KB.
create function public.set_tenant_logo_v1(p_tenant_id uuid, p_path text, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_path text := nullif(btrim(p_path), ''); v_meta jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if v_path is not null then
    if public.tenant_logo_object_tenant('tenant-logos', v_path) is distinct from p_tenant_id then
      raise exception 'Logo path must be <tenant id>/<uuid>.png, .jpg or .webp in the restaurant''s folder' using errcode = '22023';
    end if;
    select o.metadata into v_meta from storage.objects o where o.bucket_id = 'tenant-logos' and o.name = v_path;
    if not found then raise exception 'Upload the logo file to Storage first' using errcode = '22023'; end if;
    if coalesce(v_meta ->> 'mimetype', '') not in ('image/png','image/jpeg','image/webp')
       or coalesce((v_meta ->> 'size')::bigint, 0) not between 1 and 524288 then
      raise exception 'The logo must be a PNG, JPEG or WebP file of at most 512 KB' using errcode = '22023';
    end if;
  end if;
  return public.tenant_logo_write(p_tenant_id, v_role, p_source, v_path, null, v_meta);
end $$;
revoke all on function public.set_tenant_logo_v1(uuid, text, text) from public, anon;
grant execute on function public.set_tenant_logo_v1(uuid, text, text) to authenticated;

-- Sets an https address the restaurant publishes itself as the logo (null or blank removes the logo). Same roles.
create function public.set_tenant_logo_url_v1(p_tenant_id uuid, p_url text, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_url text := nullif(btrim(p_url), ''); begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if v_url is not null and (v_url !~ '^https://[^[:space:]"''<>\\]+$' or length(v_url) > 500) then
    raise exception 'The logo address must be an https URL of at most 500 characters' using errcode = '22023';
  end if;
  return public.tenant_logo_write(p_tenant_id, v_role, p_source, null, v_url, null);
end $$;
revoke all on function public.set_tenant_logo_url_v1(uuid, text, text) from public, anon;
grant execute on function public.set_tenant_logo_url_v1(uuid, text, text) to authenticated;
