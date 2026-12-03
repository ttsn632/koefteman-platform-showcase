-- Tenant icon: the restaurant's square icon in the browser tab (favicon), on the home screen (apple-touch-icon) and in
-- the web app manifest, for its shop and for the admin. Without an icon both show a neutral platform icon.
-- docs/MANDANTEN_ICON.md.
--
-- One icon is a set of PNG files in the private Storage bucket tenant-icons, all named <tenant_id>/<set uuid>-<size>.png:
--   512  required, 512 x 512 (manifest, and the source for every size that is missing)
--   192  manifest, 180 apple-touch-icon (on a white background, iOS fills transparency black), 32 browser tab
-- The admin UI draws all four sizes in the browser from the chosen PNG, WebP or SVG (an SVG is drawn as an image, so
-- no script in it runs, and only PNGs are stored). API/AI clients may upload only the 512 file. The bucket refuses
-- other types and files over 1 MB.
-- Storage access is tenant-scoped, as for the logo (202610201201_tenant_logo.sql):
--   every member of the restaurant reads its icon files
--   owners and admins of an active restaurant upload new files and delete files that are not part of the current icon
--   nobody overwrites a file (no update policy): a new icon is always a new set
-- tenants.icon_path names the current set (<tenant_id>/<set uuid>). Only set_tenant_icon_v1 changes it, after checking
-- the caller's role and the 512 file, and it audits every change in tenant_admin_audit_events. The shop and admin
-- Workers read it with the service role and serve the files on the restaurant's own domains (packages/branding).

alter table public.tenants
  add column icon_path text,
  add column icon_updated_at timestamptz,
  add constraint tenants_icon_path_check check (icon_path is null or (icon_path ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and split_part(icon_path, '/', 1) = id::text));
comment on column public.tenants.icon_path is
  'Icon set in the private Storage bucket tenant-icons: <tenant_id>/<set uuid>, files <icon_path>-<32|180|192|512>.png. Written by set_tenant_icon_v1 only.';

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('tenant-icons', 'tenant-icons', false, 1048576, array['image/png'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

-- The restaurant an icon object belongs to, or null for any other bucket or a name that is not
-- <tenant uuid>/<set uuid>-<32|180|192|512>.png. Used by the Storage policies (as the caller) and the RPC.
create function public.tenant_icon_object_tenant(p_bucket_id text, p_name text) returns uuid
language sql immutable set search_path = public, pg_temp as $$
  select case when p_bucket_id = 'tenant-icons'
    and p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}-(32|180|192|512)\.png$'
    then split_part(p_name, '/', 1)::uuid end;
$$;
revoke all on function public.tenant_icon_object_tenant(text, text) from public, anon;
grant execute on function public.tenant_icon_object_tenant(text, text) to authenticated;

-- Upload gate: owner/admin of an active restaurant, and fewer than 20 files in its folder (five sets of four; the
-- admin UI deletes replaced sets, the cap keeps a failing or misbehaving client from filling the bucket).
create function public.tenant_icon_upload_allowed(p_tenant_id uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_tenant_id is not null and public.can_write_tenant(p_tenant_id, '{owner,admin}')
    and (select count(*) from storage.objects o where o.bucket_id = 'tenant-icons' and o.name like p_tenant_id::text || '/%') < 20;
$$;
revoke all on function public.tenant_icon_upload_allowed(uuid) from public, anon;
grant execute on function public.tenant_icon_upload_allowed(uuid) to authenticated;

-- Whether p_name is a file of a restaurant's current icon; those files cannot be deleted until another icon or none is set.
create function public.tenant_icon_in_use(p_name text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (select 1 from public.tenants t where t.icon_path is not null and p_name like t.icon_path || '-%');
$$;
revoke all on function public.tenant_icon_in_use(text) from public, anon;
grant execute on function public.tenant_icon_in_use(text) to authenticated;

create policy tenant_icons_member_select on storage.objects for select to authenticated
  using (public.is_tenant_member(public.tenant_icon_object_tenant(bucket_id, name)));
create policy tenant_icons_manager_insert on storage.objects for insert to authenticated
  with check (public.tenant_icon_upload_allowed(public.tenant_icon_object_tenant(bucket_id, name)));
create policy tenant_icons_manager_delete on storage.objects for delete to authenticated
  using (public.can_write_tenant(public.tenant_icon_object_tenant(bucket_id, name), '{owner,admin}')
         and not public.tenant_icon_in_use(name));

-- The current icon: set (path, null without an icon), the sizes uploaded, size of the 512 file, when it was set;
-- canEdit tells the UI whether to offer changes.
create function public.tenant_icon_snapshot(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'path', t.icon_path,
    'sizes', coalesce((select jsonb_agg(substring(o.name from '-(\d+)\.png$')::int order by substring(o.name from '-(\d+)\.png$')::int)
      from storage.objects o where o.bucket_id = 'tenant-icons' and t.icon_path is not null
        and o.name in (t.icon_path || '-32.png', t.icon_path || '-180.png', t.icon_path || '-192.png', t.icon_path || '-512.png')), '[]'::jsonb),
    'bytes', (select (o.metadata ->> 'size')::bigint from storage.objects o where o.bucket_id = 'tenant-icons' and o.name = t.icon_path || '-512.png'),
    'updatedAt', t.icon_updated_at,
    'canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'))
  from public.tenants t
  where t.id = p_tenant_id;
$$;
revoke all on function public.tenant_icon_snapshot(uuid) from public, anon, authenticated;

-- Every member reads which icon is set (the admin shows it in the tab for every role), also while suspended.
create function public.get_tenant_icon_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.is_tenant_member(p_tenant_id) then
    raise exception 'Only members of the restaurant may read its icon' using errcode = '42501';
  end if;
  return public.tenant_icon_snapshot(p_tenant_id);
end $$;
revoke all on function public.get_tenant_icon_v1(uuid) from public, anon;
grant execute on function public.get_tenant_icon_v1(uuid) to authenticated;

-- Sets the uploaded set p_path (<tenant_id>/<set uuid>) as the icon, or removes the icon when p_path is null or blank.
-- Owners and admins of an active restaurant only. The set's 512 file must already be in the restaurant's folder of
-- tenant-icons, as a PNG of at most 1 MB; the other sizes are optional. Audits a change and returns the snapshot plus
-- replacedPath: the set that is no longer the icon, whose files the caller may now delete from Storage.
create function public.set_tenant_icon_v1(p_tenant_id uuid, p_path text, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_path text := nullif(btrim(p_path), ''); v_prev text; v_meta jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if v_path is not null then
    if public.tenant_icon_object_tenant('tenant-icons', v_path || '-512.png') is distinct from p_tenant_id then
      raise exception 'Icon path must be <tenant id>/<uuid> in the restaurant''s folder' using errcode = '22023';
    end if;
    select o.metadata into v_meta from storage.objects o where o.bucket_id = 'tenant-icons' and o.name = v_path || '-512.png';
    if not found then raise exception 'Upload the icon file <path>-512.png to Storage first' using errcode = '22023'; end if;
    if coalesce(v_meta ->> 'mimetype', '') <> 'image/png' or coalesce((v_meta ->> 'size')::bigint, 0) not between 1 and 1048576 then
      raise exception 'The icon must be a PNG file of at most 1 MB' using errcode = '22023';
    end if;
  end if;
  select icon_path into v_prev from public.tenants where id = p_tenant_id for update;
  if v_prev is not distinct from v_path then
    return public.tenant_icon_snapshot(p_tenant_id) || jsonb_build_object('replacedPath', null);
  end if;
  update public.tenants set icon_path = v_path, icon_updated_at = now() where id = p_tenant_id;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source,
    case when v_path is null then 'branding.icon_removed' else 'branding.icon_set' end, 'icon',
    case when v_prev is not null then jsonb_build_object('path', v_prev) end,
    case when v_path is not null then jsonb_build_object('path', v_path, 'bytes', (v_meta ->> 'size')::bigint) end);
  return public.tenant_icon_snapshot(p_tenant_id) || jsonb_build_object('replacedPath', v_prev);
end $$;
revoke all on function public.set_tenant_icon_v1(uuid, text, text) from public, anon;
grant execute on function public.set_tenant_icon_v1(uuid, text, text) to authenticated;
