-- Personalbogen V1, database part (owner exception to the 01.11. feature stop, plan kp-staff-form-plan PR 1 of 3).
-- Owners and admins create an employee's record on Verwaltung → Personal; the employee signs in with his own account
-- (role Kasse by default, invited through the team invitation) and fills in "Mein Personalbogen". Owner decisions:
-- religion only as an optional church-tax code inside the encrypted envelope (1), Usta never gets access (3), the
-- short-retention part is deleted 3 months after exit and the rest at the end of the 6th calendar year after exit (4),
-- no health data in V1 (5).
--
-- * staff_records: one row per employee and restaurant. Names, status and dates stay plain so the list works without
--   decrypting. Everything else lives in three opaque envelopes the admin Worker encrypts (AES-256-GCM, key only as a
--   Worker secret, never in the database) before it calls the RPCs below; the database only checks the envelope shape
--   v1.<key-id>.<iv>.<ciphertext> (base64url) so plaintext can never be stored by mistake:
--     employee_ct            what the employee enters and the restaurant keeps until delete_due: birth data, sex,
--                            nationality, address, phone, Steuer-ID, Steuerklasse/Kinderfreibeträge, Hauptarbeitgeber,
--                            SV-Nummer, Krankenkasse, other jobs, school and vocational education;
--     employee_sensitive_ct  what the employee enters and the restaurant deletes 3 months after exit: bank account
--                            (IBAN, holder), residence title (type, valid until, work permitted), church-tax code,
--                            children, emergency contact;
--     employment_ct          the owner's part: Tätigkeit, Vollzeit/Teilzeit, Arbeitstage, Arbeitsort, befristet bis,
--                            Probezeit, pay type and amount, Urlaubstage.
--   missing_fields and every logged field list carry field NAMES only (checked: lowercase identifiers), never values.
-- * Status: invited, in_progress, submitted, checked are stored; 'exited' is not stored but follows from the exit
--   date once it is reached (exit_date <= current_date), so a notice with a future exit date does not lock the
--   employee out early.
-- * staff_record_events: the access log (who, when, which action, which field names; never values). Every call that
--   reads or changes data writes a row in the same transaction, the list and the log itself included. Kept apart from
--   tenant_admin_audit_events so the general audit timeline never carries personnel events. Deleting a record deletes
--   its log; one 'deleted' row without record and fields remains as proof of the deletion. 'list_viewed' rows carry
--   no record either (one row per list call).
-- * Access: both tables are closed to every Data API role, service_role included, so the admin Worker reaches the rows
--   only through the service-role RPCs below and every read of an envelope is logged. RLS is on with dormant select
--   policies (owner/admin, or the employee his own row) in case a grant is ever added. Every RPC checks the caller
--   again: owner/admin of an active restaurant for the manager RPCs (final deletion: owner only), and for the self RPCs
--   only the row linked to the calling account. Source 'ai' is refused before anything else (hint ai_refused), so
--   Usta cannot reach a record even through the Worker. No usta_area exists for personnel records.
-- * Linking: a trigger on tenant_invitations sets staff_records.user_id = accepted_by when the invitation the record
--   was created with is accepted; a revoked invitation of a never-linked record sets delete_due to 6 months later.
--
-- RPCs (all service role only; p_source 'admin_ui' or 'api'):
--   create_staff_record_v1, list_staff_records_v1, staff_record_for_manager_v1, save_staff_record_employment_v1,
--   set_staff_record_status_v1, staff_record_exit_v1, delete_staff_record_sensitive_v1, delete_staff_record_v1,
--   export_staff_records_v1, staff_record_events_v1 (owner/admin); staff_record_for_self_v1,
--   save_staff_record_self_v1 (the employee).

-- ---------------------------------------------------------------------------------------------
-- Shape checks (immutable, used by the table constraints)
-- ---------------------------------------------------------------------------------------------
create function public.staff_record_envelope_ok(p_value text) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select p_value is null
    or (length(p_value) <= 65536 and p_value ~ '^v1\.[A-Za-z0-9_-]{1,32}\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,}$');
$$;
revoke all on function public.staff_record_envelope_ok(text) from public, anon, authenticated, service_role;

create function public.staff_record_field_names_ok(p_names text[]) returns boolean
language sql immutable set search_path = public, pg_temp as $$
  select p_names is not null and coalesce(array_length(p_names, 1), 0) <= 200
    and not exists (select 1 from unnest(p_names) f where f is null or f !~ '^[a-z][A-Za-z0-9_.]{0,63}$');
$$;
revoke all on function public.staff_record_field_names_ok(text[]) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
create table public.staff_records (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  -- The employee's own account, set when he accepts the invitation; removing the account keeps the record.
  user_id uuid references auth.users(id) on delete set null,
  invitation_id uuid references public.tenant_invitations(id) on delete set null,
  first_name text not null check (first_name = btrim(first_name) and length(first_name) between 1 and 100),
  last_name text not null check (last_name = btrim(last_name) and length(last_name) between 1 and 100),
  status text not null default 'invited' check (status in ('invited','in_progress','submitted','checked')),
  start_date date,
  exit_date date,
  weekly_hours numeric(4,1) check (weekly_hours >= 0),
  -- § 43 IfSG: date of the health office certificate (employee) and of the employer's briefing (owner).
  ifsg_certificate_date date,
  ifsg_briefing_date date,
  -- Paper copy of the residence title on file (owner); part of the residence data deleted 3 months after exit.
  residence_copy_on_file boolean not null default false,
  employee_ct text check (public.staff_record_envelope_ok(employee_ct)),
  employee_sensitive_ct text check (public.staff_record_envelope_ok(employee_sensitive_ct)),
  employment_ct text check (public.staff_record_envelope_ok(employment_ct)),
  missing_fields text[] not null default '{}' check (public.staff_record_field_names_ok(missing_fields)),
  submitted_at timestamptz,
  checked_at timestamptz,
  checked_by uuid references auth.users(id) on delete set null,
  exported_at timestamptz,
  sensitive_deleted_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Due dates of the two deletions (owner decision 4): exit + 3 months, end of the 6th calendar year after exit.
  sensitive_delete_due date,
  delete_due date,
  check (exit_date is null or start_date is null or exit_date >= start_date),
  check (sensitive_deleted_at is null or (employee_sensitive_ct is null and not residence_copy_on_file))
);
create unique index staff_records_tenant_user_uidx on public.staff_records(tenant_id, user_id) where user_id is not null;
create unique index staff_records_invitation_uidx on public.staff_records(invitation_id) where invitation_id is not null;
create index staff_records_tenant_name_idx on public.staff_records(tenant_id, last_name, first_name);
alter table public.staff_records enable row level security;
revoke all on table public.staff_records from public, anon, authenticated, service_role;
create policy staff_records_select_self_or_manager on public.staff_records for select to authenticated
  using ((user_id = auth.uid() and public.tenant_member_role(tenant_id) is not null)
         or public.has_tenant_role(tenant_id, '{owner,admin}'));
comment on table public.staff_records is
  'Personalbogen: one employee record per restaurant. Envelopes are ciphertext from the admin Worker. No Data API access; service-role RPCs only, never for AI.';
comment on column public.staff_records.employee_ct is
  'Encrypted (admin Worker): the employee''s part kept until delete_due (birth data, address, Steuer-ID, SV-Nummer, Krankenkasse, education, ...).';
comment on column public.staff_records.employee_sensitive_ct is
  'Encrypted (admin Worker): the employee''s part deleted 3 months after exit (bank account, residence title, church-tax code, children, emergency contact).';
comment on column public.staff_records.employment_ct is
  'Encrypted (admin Worker): the owner''s part (Tätigkeit, pay, Urlaub, ...).';

create table public.staff_record_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  record_id uuid references public.staff_records(id) on delete cascade,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_role public.user_role,
  action text not null check (action in ('created','viewed','list_viewed','events_viewed','edited','submitted','checked',
                                         'exported','exited','sensitive_deleted','deleted')),
  fields text[] not null default '{}' check (public.staff_record_field_names_ok(fields)),
  created_at timestamptz not null default now(),
  check (record_id is not null or (action in ('deleted','list_viewed') and fields = '{}'))
);
create index staff_record_events_record_idx on public.staff_record_events(record_id, created_at desc);
create index staff_record_events_tenant_idx on public.staff_record_events(tenant_id, created_at desc);
alter table public.staff_record_events enable row level security;
revoke all on table public.staff_record_events from public, anon, authenticated, service_role;
create policy staff_record_events_select_manager on public.staff_record_events for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin}'));
comment on table public.staff_record_events is
  'Access log of staff_records: actor, role, action and field names, never values. No Data API access.';

-- ---------------------------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------------------------

-- The caller's role in an active restaurant. AI callers are refused first (owner decision 3).
create function public.staff_record_caller(p_tenant_id uuid, p_actor uuid, p_source text) returns public.user_role
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; begin
  if p_source = 'ai' then
    raise exception 'AI callers never get access to personnel records' using errcode = '42501', hint = 'ai_refused';
  end if;
  if p_source is null or p_source not in ('admin_ui','api') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if p_actor is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  select tu.role into v_role from public.tenant_users tu join public.tenants t on t.id = tu.tenant_id and t.is_active
    where tu.tenant_id = p_tenant_id and tu.user_id = p_actor;
  if v_role is null then raise exception 'Not a member of an active restaurant' using errcode = '42501'; end if;
  return v_role;
end $$;
revoke all on function public.staff_record_caller(uuid, uuid, text) from public, anon, authenticated, service_role;

-- Owner/admin (or only owner) of an active restaurant.
create function public.staff_record_manager(p_tenant_id uuid, p_actor uuid, p_source text, p_owner_only boolean)
returns public.user_role
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role := public.staff_record_caller(p_tenant_id, p_actor, p_source); begin
  if v_role not in ('owner','admin') then
    raise exception 'Only owners and admins may view personnel records' using errcode = '42501';
  end if;
  if p_owner_only and v_role <> 'owner' then
    raise exception 'Only the owner may do this' using errcode = '42501', hint = 'owner_only';
  end if;
  return v_role;
end $$;
revoke all on function public.staff_record_manager(uuid, uuid, text, boolean) from public, anon, authenticated, service_role;

-- The record of this restaurant, locked for the write that follows.
create function public.staff_record_lock(p_tenant_id uuid, p_record_id uuid) returns public.staff_records
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_row public.staff_records; begin
  select * into v_row from public.staff_records where id = p_record_id and tenant_id = p_tenant_id for update;
  if v_row.id is null then raise exception 'Record not found' using errcode = 'P0002', hint = 'record_not_found'; end if;
  return v_row;
end $$;
revoke all on function public.staff_record_lock(uuid, uuid) from public, anon, authenticated, service_role;

create function public.staff_record_name(p_value text) returns text
language plpgsql immutable set search_path = public, pg_temp as $$
declare v text := btrim(coalesce(p_value, '')); begin
  if length(v) not between 1 and 100 then raise exception 'Invalid name' using errcode = '22023', hint = 'invalid_name'; end if;
  return v;
end $$;
revoke all on function public.staff_record_name(text) from public, anon, authenticated, service_role;

create function public.staff_record_check_input(p_envelopes text[], p_names text[]) returns void
language plpgsql immutable set search_path = public, pg_temp as $$
declare v text; begin
  foreach v in array coalesce(p_envelopes, '{}') loop
    if not public.staff_record_envelope_ok(v) then
      raise exception 'Encrypted field expected' using errcode = '22023', hint = 'invalid_envelope';
    end if;
  end loop;
  if p_names is not null and not public.staff_record_field_names_ok(p_names) then
    raise exception 'Field names expected' using errcode = '22023', hint = 'invalid_field_names';
  end if;
end $$;
revoke all on function public.staff_record_check_input(text[], text[]) from public, anon, authenticated, service_role;

create function public.staff_record_log(p_tenant_id uuid, p_record_id uuid, p_actor uuid, p_role public.user_role,
  p_action text, p_fields text[]) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into public.staff_record_events(tenant_id, record_id, actor_user_id, actor_role, action, fields)
  values (p_tenant_id, p_record_id, p_actor, p_role, p_action, coalesce(p_fields, '{}'));
$$;
revoke all on function public.staff_record_log(uuid, uuid, uuid, public.user_role, text, text[]) from public, anon, authenticated, service_role;

-- The status as shown and checked: 'exited' from the exit date on, otherwise the stored status.
create function public.staff_record_status(p_row public.staff_records) returns text
language sql stable set search_path = public, pg_temp as $$
  select case when p_row.exit_date <= current_date then 'exited' else p_row.status end;
$$;
revoke all on function public.staff_record_status(public.staff_records) from public, anon, authenticated, service_role;

-- The plain part of a record (list and detail). Envelopes are added only by the reads that log a 'viewed' event.
create function public.staff_record_json(p_row public.staff_records) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('id', p_row.id, 'firstName', p_row.first_name, 'lastName', p_row.last_name,
    'status', public.staff_record_status(p_row), 'linked', p_row.user_id is not null, 'userId', p_row.user_id,
    'email', (select u.email from auth.users u where u.id = p_row.user_id), 'invitationId', p_row.invitation_id,
    'startDate', p_row.start_date, 'exitDate', p_row.exit_date, 'weeklyHours', p_row.weekly_hours,
    'ifsgCertificateDate', p_row.ifsg_certificate_date, 'ifsgBriefingDate', p_row.ifsg_briefing_date,
    'residenceCopyOnFile', p_row.residence_copy_on_file, 'missingFields', to_jsonb(p_row.missing_fields),
    'submittedAt', p_row.submitted_at, 'checkedAt', p_row.checked_at, 'exportedAt', p_row.exported_at,
    'sensitiveDeletedAt', p_row.sensitive_deleted_at, 'sensitiveDeleteDue', p_row.sensitive_delete_due,
    'deleteDue', p_row.delete_due, 'createdAt', p_row.created_at, 'updatedAt', p_row.updated_at);
$$;
revoke all on function public.staff_record_json(public.staff_records) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- Owner/admin RPCs
-- ---------------------------------------------------------------------------------------------

-- Creates the record of a new employee, linked to the team invitation the Worker created in the same request
-- (p_invitation_id, pending, this restaurant) or to an existing member's account (p_user_id), or to neither.
create function public.create_staff_record_v1(p_actor_user_id uuid, p_tenant_id uuid, p_first_name text, p_last_name text,
  p_invitation_id uuid default null, p_user_id uuid default null, p_start_date date default null,
  p_weekly_hours numeric default null, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_row public.staff_records; begin
  v_role := public.staff_record_manager(p_tenant_id, p_actor_user_id, p_source, false);
  perform pg_advisory_xact_lock(hashtextextended('staff_records:' || p_tenant_id::text, 0));
  if p_invitation_id is not null and p_user_id is not null then
    raise exception 'Link either an invitation or a member' using errcode = '22023', hint = 'invalid_link';
  end if;
  if p_weekly_hours is not null and p_weekly_hours not between 0 and 99.9 then
    raise exception 'Invalid weekly hours' using errcode = '22023', hint = 'invalid_hours';
  end if;
  if p_invitation_id is not null and not exists (select 1 from public.tenant_invitations
      where id = p_invitation_id and tenant_id = p_tenant_id and status = 'pending') then
    raise exception 'Invitation not found' using errcode = 'P0002', hint = 'invitation_invalid';
  end if;
  if p_invitation_id is not null and exists (select 1 from public.staff_records where invitation_id = p_invitation_id) then
    raise exception 'This invitation already has a record' using errcode = '23505', hint = 'already_has_record';
  end if;
  if p_user_id is not null then
    if not exists (select 1 from public.tenant_users where tenant_id = p_tenant_id and user_id = p_user_id) then
      raise exception 'Member not found' using errcode = 'P0002', hint = 'member_not_found';
    end if;
    if exists (select 1 from public.staff_records where tenant_id = p_tenant_id and user_id = p_user_id) then
      raise exception 'This member already has a record' using errcode = '23505', hint = 'already_has_record';
    end if;
  end if;
  insert into public.staff_records(tenant_id, user_id, invitation_id, first_name, last_name, start_date, weekly_hours)
  values (p_tenant_id, p_user_id, p_invitation_id, public.staff_record_name(p_first_name), public.staff_record_name(p_last_name),
    p_start_date, p_weekly_hours)
  returning * into v_row;
  perform public.staff_record_log(p_tenant_id, v_row.id, p_actor_user_id, v_role, 'created',
    array['first_name','last_name'] || case when p_start_date is not null then array['start_date'] else '{}'::text[] end
      || case when p_weekly_hours is not null then array['weekly_hours'] else '{}'::text[] end);
  return public.staff_record_json(v_row);
end $$;

-- The list: plain fields only, no envelope, so nothing is decrypted; logged as one 'list_viewed' row of the restaurant.
create function public.list_staff_records_v1(p_actor_user_id uuid, p_tenant_id uuid, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; begin
  v_role := public.staff_record_manager(p_tenant_id, p_actor_user_id, p_source, false);
  perform public.staff_record_log(p_tenant_id, null, p_actor_user_id, v_role, 'list_viewed', '{}');
  return coalesce((select jsonb_agg(public.staff_record_json(r) order by r.last_name, r.first_name, r.created_at)
    from public.staff_records r where r.tenant_id = p_tenant_id), '[]'::jsonb);
end $$;

-- One record with all three envelopes for the detail page. p_fields: the field names the Worker will show
-- (logged as 'viewed'); null logs the envelope names.
create function public.staff_record_for_manager_v1(p_actor_user_id uuid, p_tenant_id uuid, p_record_id uuid,
  p_fields text[] default null, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_row public.staff_records; begin
  v_role := public.staff_record_manager(p_tenant_id, p_actor_user_id, p_source, false);
  perform public.staff_record_check_input(null, p_fields);
  select * into v_row from public.staff_records where id = p_record_id and tenant_id = p_tenant_id;
  if v_row.id is null then raise exception 'Record not found' using errcode = 'P0002', hint = 'record_not_found'; end if;
  perform public.staff_record_log(p_tenant_id, v_row.id, p_actor_user_id, v_role, 'viewed',
    coalesce(p_fields, array['employee_ct','employee_sensitive_ct','employment_ct']));
  return public.staff_record_json(v_row) || jsonb_build_object('employeeCt', v_row.employee_ct,
    'employeeSensitiveCt', v_row.employee_sensitive_ct, 'employmentCt', v_row.employment_ct);
end $$;

-- The owner's part. Every argument replaces the stored value, except p_employment_ct: null keeps the envelope
-- (a save never clears it; deletion is the deletion RPCs' job). p_missing_fields: the field names still missing
-- (computed by the Worker); p_fields: the field names changed (logged as 'edited').
create function public.save_staff_record_employment_v1(p_actor_user_id uuid, p_tenant_id uuid, p_record_id uuid,
  p_first_name text, p_last_name text, p_start_date date, p_weekly_hours numeric, p_ifsg_briefing_date date,
  p_residence_copy_on_file boolean, p_employment_ct text, p_missing_fields text[], p_fields text[],
  p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_row public.staff_records; begin
  v_role := public.staff_record_manager(p_tenant_id, p_actor_user_id, p_source, false);
  perform public.staff_record_check_input(array[p_employment_ct], coalesce(p_missing_fields, '{}') || coalesce(p_fields, '{}'));
  if p_missing_fields is null or p_fields is null then
    raise exception 'Field names expected' using errcode = '22023', hint = 'invalid_field_names';
  end if;
  if p_weekly_hours is not null and p_weekly_hours not between 0 and 99.9 then
    raise exception 'Invalid weekly hours' using errcode = '22023', hint = 'invalid_hours';
  end if;
  v_row := public.staff_record_lock(p_tenant_id, p_record_id);
  if v_row.sensitive_deleted_at is not null then
    raise exception 'The record is closed after the deletion' using errcode = '55000', hint = 'sensitive_deleted';
  end if;
  if v_row.exit_date is not null and p_start_date is not null and p_start_date > v_row.exit_date then
    raise exception 'Start date after exit date' using errcode = '22023', hint = 'invalid_start_date';
  end if;
  update public.staff_records set first_name = public.staff_record_name(p_first_name),
    last_name = public.staff_record_name(p_last_name), start_date = p_start_date, weekly_hours = p_weekly_hours,
    ifsg_briefing_date = p_ifsg_briefing_date, residence_copy_on_file = coalesce(p_residence_copy_on_file, false),
    employment_ct = coalesce(p_employment_ct, employment_ct), missing_fields = p_missing_fields, updated_at = now()
  where id = v_row.id returning * into v_row;
  perform public.staff_record_log(p_tenant_id, v_row.id, p_actor_user_id, v_role, 'edited', p_fields);
  return public.staff_record_json(v_row);
end $$;

-- 'checked' (Geprüft) from 'submitted'; 'in_progress' hands a submitted or checked record back to the employee.
create function public.set_staff_record_status_v1(p_actor_user_id uuid, p_tenant_id uuid, p_record_id uuid,
  p_status text, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_row public.staff_records; begin
  v_role := public.staff_record_manager(p_tenant_id, p_actor_user_id, p_source, false);
  if p_status is null or p_status not in ('checked','in_progress') then
    raise exception 'Invalid status' using errcode = '22023', hint = 'invalid_status';
  end if;
  v_row := public.staff_record_lock(p_tenant_id, p_record_id);
  if (p_status = 'checked' and public.staff_record_status(v_row) <> 'submitted')
     or (p_status = 'in_progress' and public.staff_record_status(v_row) not in ('submitted','checked')) then
    raise exception 'Status change not allowed from %', public.staff_record_status(v_row) using errcode = '55000', hint = 'invalid_status_change';
  end if;
  update public.staff_records set status = p_status,
    checked_at = case when p_status = 'checked' then now() end,
    checked_by = case when p_status = 'checked' then p_actor_user_id end, updated_at = now()
  where id = v_row.id returning * into v_row;
  perform public.staff_record_log(p_tenant_id, v_row.id, p_actor_user_id, v_role,
    case when p_status = 'checked' then 'checked' else 'edited' end, array['status']);
  return public.staff_record_json(v_row);
end $$;

-- Austritt: sets the exit date and both deletion due dates (owner decision 4); the record counts as exited from the
-- exit date on. Can be corrected until the short-retention part is deleted.
create function public.staff_record_exit_v1(p_actor_user_id uuid, p_tenant_id uuid, p_record_id uuid,
  p_exit_date date, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_row public.staff_records; begin
  v_role := public.staff_record_manager(p_tenant_id, p_actor_user_id, p_source, false);
  v_row := public.staff_record_lock(p_tenant_id, p_record_id);
  if p_exit_date is null or (v_row.start_date is not null and p_exit_date < v_row.start_date) then
    raise exception 'Invalid exit date' using errcode = '22023', hint = 'invalid_exit_date';
  end if;
  if v_row.sensitive_deleted_at is not null then
    raise exception 'The record is closed after the deletion' using errcode = '55000', hint = 'sensitive_deleted';
  end if;
  update public.staff_records set exit_date = p_exit_date,
    sensitive_delete_due = (p_exit_date + interval '3 months')::date,
    delete_due = make_date(extract(year from p_exit_date)::int + 6, 12, 31), updated_at = now()
  where id = v_row.id returning * into v_row;
  perform public.staff_record_log(p_tenant_id, v_row.id, p_actor_user_id, v_role, 'exited', array['exit_date']);
  return public.staff_record_json(v_row);
end $$;

-- "Sensible Daten löschen": from sensitive_delete_due on, clears the short-retention part (bank account, residence
-- title and the paper-copy flag, church-tax code, children, emergency contact). A second call changes nothing.
create function public.delete_staff_record_sensitive_v1(p_actor_user_id uuid, p_tenant_id uuid, p_record_id uuid,
  p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_row public.staff_records; begin
  v_role := public.staff_record_manager(p_tenant_id, p_actor_user_id, p_source, false);
  v_row := public.staff_record_lock(p_tenant_id, p_record_id);
  if v_row.sensitive_deleted_at is not null then
    perform public.staff_record_log(p_tenant_id, v_row.id, p_actor_user_id, v_role, 'viewed', '{}');
    return public.staff_record_json(v_row);
  end if;
  if public.staff_record_status(v_row) <> 'exited' then
    raise exception 'Only after the exit' using errcode = '55000', hint = 'not_exited';
  end if;
  if v_row.sensitive_delete_due > current_date then
    raise exception 'Deletion is due on %', v_row.sensitive_delete_due using errcode = '55000', hint = 'not_due';
  end if;
  update public.staff_records set employee_sensitive_ct = null, residence_copy_on_file = false,
    sensitive_deleted_at = now(), updated_at = now()
  where id = v_row.id returning * into v_row;
  perform public.staff_record_log(p_tenant_id, v_row.id, p_actor_user_id, v_role, 'sensitive_deleted',
    array['employee_sensitive_ct','residence_copy_on_file']);
  return public.staff_record_json(v_row);
end $$;

-- "Endgültig löschen" (owner only): from delete_due on, or any time while the record is still 'invited' (nothing
-- entered by the employee yet). Deletes the record and its log and leaves one 'deleted' event as proof.
create function public.delete_staff_record_v1(p_actor_user_id uuid, p_tenant_id uuid, p_record_id uuid,
  p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_row public.staff_records; begin
  v_role := public.staff_record_manager(p_tenant_id, p_actor_user_id, p_source, true);
  v_row := public.staff_record_lock(p_tenant_id, p_record_id);
  if public.staff_record_status(v_row) <> 'invited' and (v_row.delete_due is null or v_row.delete_due > current_date) then
    raise exception 'Deletion is not due yet' using errcode = '55000', hint = 'not_due';
  end if;
  delete from public.staff_record_events where record_id = v_row.id;
  delete from public.staff_records where id = v_row.id;
  perform public.staff_record_log(p_tenant_id, null, p_actor_user_id, v_role, 'deleted', '{}');
  return jsonb_build_object('id', v_row.id, 'deleted', true);
end $$;

-- Export for the tax advisor (CSV or the PDF print view): the records with all three envelopes, logged as
-- 'exported' with the exported field names; sets exported_at.
create function public.export_staff_records_v1(p_actor_user_id uuid, p_tenant_id uuid, p_record_ids uuid[],
  p_fields text[], p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_ids uuid[]; v_result jsonb; begin
  v_role := public.staff_record_manager(p_tenant_id, p_actor_user_id, p_source, false);
  perform public.staff_record_check_input(null, p_fields);
  if p_fields is null then raise exception 'Field names expected' using errcode = '22023', hint = 'invalid_field_names'; end if;
  select array_agg(distinct i) into v_ids from unnest(coalesce(p_record_ids, '{}')) i where i is not null;
  if v_ids is null or array_length(v_ids, 1) > 200 then
    raise exception 'Between 1 and 200 records' using errcode = '22023', hint = 'invalid_records';
  end if;
  if (select count(*) from public.staff_records where tenant_id = p_tenant_id and id = any(v_ids)) <> array_length(v_ids, 1) then
    raise exception 'Record not found' using errcode = 'P0002', hint = 'record_not_found';
  end if;
  update public.staff_records set exported_at = now() where tenant_id = p_tenant_id and id = any(v_ids);
  insert into public.staff_record_events(tenant_id, record_id, actor_user_id, actor_role, action, fields)
  select p_tenant_id, i, p_actor_user_id, v_role, 'exported', p_fields from unnest(v_ids) i;
  select jsonb_agg(public.staff_record_json(r) || jsonb_build_object('employeeCt', r.employee_ct,
      'employeeSensitiveCt', r.employee_sensitive_ct, 'employmentCt', r.employment_ct) order by r.last_name, r.first_name, r.id)
    into v_result from public.staff_records r where r.tenant_id = p_tenant_id and r.id = any(v_ids);
  return v_result;
end $$;

-- The access log of one record (Verlauf), newest first; the read itself is logged as 'events_viewed' afterwards.
create function public.staff_record_events_v1(p_actor_user_id uuid, p_tenant_id uuid, p_record_id uuid,
  p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_result jsonb; begin
  v_role := public.staff_record_manager(p_tenant_id, p_actor_user_id, p_source, false);
  if not exists (select 1 from public.staff_records where id = p_record_id and tenant_id = p_tenant_id) then
    raise exception 'Record not found' using errcode = 'P0002', hint = 'record_not_found';
  end if;
  v_result := coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'action', e.action, 'fields', to_jsonb(e.fields),
      'actorUserId', e.actor_user_id, 'actorEmail', u.email, 'actorRole', e.actor_role, 'createdAt', e.created_at)
      order by e.created_at desc, e.id)
    from (select * from public.staff_record_events where record_id = p_record_id and tenant_id = p_tenant_id
          order by created_at desc, id limit 500) e
    left join auth.users u on u.id = e.actor_user_id), '[]'::jsonb);
  perform public.staff_record_log(p_tenant_id, p_record_id, p_actor_user_id, v_role, 'events_viewed', '{}');
  return v_result;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Employee RPCs: only the record linked to the calling account, in any role
-- ---------------------------------------------------------------------------------------------

-- "Mein Personalbogen": {linked:false} when the account has no record (e.g. the shared counter tablet), otherwise
-- the plain fields and the employee's two envelopes (not the owner's part), logged as 'viewed'.
create function public.staff_record_for_self_v1(p_actor_user_id uuid, p_tenant_id uuid, p_fields text[] default null,
  p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_row public.staff_records; begin
  v_role := public.staff_record_caller(p_tenant_id, p_actor_user_id, p_source);
  perform public.staff_record_check_input(null, p_fields);
  select * into v_row from public.staff_records where tenant_id = p_tenant_id and user_id = p_actor_user_id;
  if v_row.id is null then return jsonb_build_object('linked', false); end if;
  perform public.staff_record_log(p_tenant_id, v_row.id, p_actor_user_id, v_role, 'viewed',
    coalesce(p_fields, array['employee_ct','employee_sensitive_ct']));
  return public.staff_record_json(v_row) || jsonb_build_object('employeeCt', v_row.employee_ct,
    'employeeSensitiveCt', v_row.employee_sensitive_ct);
end $$;

-- The employee saves a draft or submits (p_submit). Names and the IfSG date replace the stored values; an envelope
-- argument null keeps the stored envelope. A change after submitting or checking sets the status to 'submitted'
-- again. From the exit date on the record is read-only for the employee.
create function public.save_staff_record_self_v1(p_actor_user_id uuid, p_tenant_id uuid, p_first_name text,
  p_last_name text, p_employee_ct text, p_employee_sensitive_ct text, p_ifsg_certificate_date date,
  p_missing_fields text[], p_fields text[], p_submit boolean default false, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_row public.staff_records; v_status text; begin
  v_role := public.staff_record_caller(p_tenant_id, p_actor_user_id, p_source);
  perform public.staff_record_check_input(array[p_employee_ct, p_employee_sensitive_ct],
    coalesce(p_missing_fields, '{}') || coalesce(p_fields, '{}'));
  if p_missing_fields is null or p_fields is null then
    raise exception 'Field names expected' using errcode = '22023', hint = 'invalid_field_names';
  end if;
  select * into v_row from public.staff_records where tenant_id = p_tenant_id and user_id = p_actor_user_id for update;
  if v_row.id is null then raise exception 'Record not found' using errcode = 'P0002', hint = 'record_not_found'; end if;
  if public.staff_record_status(v_row) = 'exited' then
    raise exception 'The record is closed after the exit' using errcode = '55000', hint = 'record_exited';
  end if;
  v_status := case when coalesce(p_submit, false) or v_row.status in ('submitted','checked') then 'submitted' else 'in_progress' end;
  update public.staff_records set first_name = public.staff_record_name(p_first_name),
    last_name = public.staff_record_name(p_last_name), employee_ct = coalesce(p_employee_ct, employee_ct),
    employee_sensitive_ct = coalesce(p_employee_sensitive_ct, employee_sensitive_ct),
    ifsg_certificate_date = p_ifsg_certificate_date, missing_fields = p_missing_fields, status = v_status,
    submitted_at = case when coalesce(p_submit, false) then now() else submitted_at end,
    checked_at = null, checked_by = null, updated_at = now()
  where id = v_row.id returning * into v_row;
  perform public.staff_record_log(p_tenant_id, v_row.id, p_actor_user_id, v_role, 'edited', p_fields);
  if coalesce(p_submit, false) then
    perform public.staff_record_log(p_tenant_id, v_row.id, p_actor_user_id, v_role, 'submitted', '{}');
  end if;
  return public.staff_record_json(v_row);
end $$;

do $$ declare f text; begin
  foreach f in array array[
    'public.create_staff_record_v1(uuid,uuid,text,text,uuid,uuid,date,numeric,text)',
    'public.list_staff_records_v1(uuid,uuid,text)',
    'public.staff_record_for_manager_v1(uuid,uuid,uuid,text[],text)',
    'public.save_staff_record_employment_v1(uuid,uuid,uuid,text,text,date,numeric,date,boolean,text,text[],text[],text)',
    'public.set_staff_record_status_v1(uuid,uuid,uuid,text,text)',
    'public.staff_record_exit_v1(uuid,uuid,uuid,date,text)',
    'public.delete_staff_record_sensitive_v1(uuid,uuid,uuid,text)',
    'public.delete_staff_record_v1(uuid,uuid,uuid,text)',
    'public.export_staff_records_v1(uuid,uuid,uuid[],text[],text)',
    'public.staff_record_events_v1(uuid,uuid,uuid,text)',
    'public.staff_record_for_self_v1(uuid,uuid,text[],text)',
    'public.save_staff_record_self_v1(uuid,uuid,text,text,text,text,date,text[],text[],boolean,text)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------------------------------
-- Linking on invitation acceptance (no change to the accept RPCs)
-- ---------------------------------------------------------------------------------------------
-- Accepted: the record created with this invitation gets the accepting account, unless that account already has a
-- record in this restaurant (the acceptance itself never fails because of a record). Revoked before anyone
-- accepted: the record is due for deletion 6 months later (it can be deleted any time while still 'invited').
create function public.staff_record_link_invitation() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if new.status = 'accepted' and old.status is distinct from 'accepted' and new.accepted_by is not null then
    with linked as (
      update public.staff_records r set user_id = new.accepted_by, updated_at = now()
      where r.invitation_id = new.id and r.tenant_id = new.tenant_id and r.user_id is null
        and not exists (select 1 from public.staff_records o where o.tenant_id = new.tenant_id and o.user_id = new.accepted_by)
      returning r.id
    )
    insert into public.staff_record_events(tenant_id, record_id, actor_user_id, actor_role, action, fields)
    select new.tenant_id, l.id, new.accepted_by,
      (select tu.role from public.tenant_users tu where tu.tenant_id = new.tenant_id and tu.user_id = new.accepted_by),
      'edited', array['user_id']
    from linked l;
  elsif new.status = 'revoked' and old.status is distinct from 'revoked' then
    with due as (
      update public.staff_records r set delete_due = (coalesce(new.revoked_at, now()) + interval '6 months')::date,
        updated_at = now()
      where r.invitation_id = new.id and r.tenant_id = new.tenant_id and r.user_id is null and r.delete_due is null
      returning r.id
    )
    insert into public.staff_record_events(tenant_id, record_id, actor_user_id, actor_role, action, fields)
    select new.tenant_id, d.id, new.revoked_by,
      (select tu.role from public.tenant_users tu where tu.tenant_id = new.tenant_id and tu.user_id = new.revoked_by),
      'edited', array['delete_due']
    from due d;
  end if;
  return null;
end $$;
revoke all on function public.staff_record_link_invitation() from public, anon, authenticated, service_role;
create trigger tenant_invitations_staff_record_link after update of status on public.tenant_invitations
  for each row execute function public.staff_record_link_invitation();
