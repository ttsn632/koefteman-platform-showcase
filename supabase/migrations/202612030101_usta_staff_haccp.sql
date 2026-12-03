-- Usta-Ausbau, Stufe 3: Arbeitszeiten und HACCP im Chat (docs/USTA_ARBEITSZEITEN_HACCP.md). Owner's words of 02.12.2026:
-- "was kann denn usta alles? ich will vom chat aus ab jetzt alles machen. z.b. belege scannen etc. auch eigentlich alles".
-- Stage 3: who works today, hours per person, enter or correct a shift (without the Personalbogen), the temperatures and
-- the open alarms, and a corrective action for an alarm. Usta reads and proposes; the owner or an admin confirms a card,
-- which runs the existing audited write under their own login with source 'ai'. This migration switches nothing on.
--
-- * usta_areas + 'staff' (label Arbeitszeiten) and 'haccp' (label HACCP), after Belege; usta_role_matrix: owner and
--   admin 'propose' in both (the card is a proposal the person confirms), nobody else. Every restaurant gets both rows
--   switched OFF (the trigger tenants_seed_usta_areas covers restaurants created later); switching stays
--   set_usta_area_v1 on the owner's word.
-- * Gates (the Worker, under the caller's JWT): usta_staff_access_v1, usta_haccp_access_v1 (as usta_belege_access_v1).
--
-- Arbeitszeiten (Zeiterfassung, 202612021401):
-- * usta_staff_time_v1(tenant, from, to): the log rows of a period (at most 62 days; 2 days around it for shifts over
--   midnight), with the rows that replace them or that they replace, and the employees: id, first and last name, whether
--   a PIN is set. The Worker computes shifts, minutes and hints exactly as the monthly list (timeClockModel.ts). Never
--   another field of the Personalbogen (address, birth date, tax or social security number, bank, health), never the
--   reason of a correction, never who recorded a row.
-- * correct_staff_time_v1 (as 202612021401): source 'ai' (Usta's card) is no longer refused outright; it needs 'propose'
--   in the area Arbeitszeiten (usta_area_role: Usta on for the restaurant, area on, role released) and then runs the same
--   checks (owner or admin, reason 3 to 300 characters, nothing in the future) and writes the same append-only
--   correction row. The new column staff_time_entries.via_usta marks such a row. Every other time-clock RPC (roster,
--   punch, PIN, monthly list) still refuses 'ai' (hint ai_refused); the Personalbogen RPCs too.
--
-- HACCP (Temperaturprotokoll 202611251001, Funk-Thermometer 202612021431):
-- * usta_haccp_overview_v1(tenant): the active cold stores with limit, their newest value (manual or radio) and today's
--   values (count, min, max, out of limit), today's core temperatures, the open alarms and the alarms closed in the last
--   7 days (device, kind, since, values, whether a corrective action is entered). No initials, no account.
-- * usta_haccp_readings_v1(tenant, from, to, device): per device and day the values (count, min, max, out of limit,
--   backfilled) of a period (at most 62 days), and the values out of limit with their corrective action (at most 30).
-- * close_haccp_sensor_alarm_v1 (as 202612021431): source 'ai' (Usta's card) now needs 'propose' in the area HACCP.
--   Usta never records a temperature: record_haccp_readings_v1 keeps refusing 'ai'.
--
-- * ai_usage_events and record_ai_usage_v1 accept 'agent.staff' and 'agent.haccp' (and keep 'agent.hours' and
--   'agent.stats' of Stufe 2, 202612022301, so the order the two migrations are released in drops neither).
-- Every read runs under the caller's JWT and is read-only. Explicit grants on every new object (docs/DATA_API_GRANTS.md).

-- ---------------------------------------------------------------------------------------------
-- The areas and their rows in the matrix
-- ---------------------------------------------------------------------------------------------
insert into public.usta_areas(area, label, sort_order) values ('staff', 'Arbeitszeiten', 9), ('haccp', 'HACCP', 10);
insert into public.usta_role_matrix(area, role, access) values
  ('staff', 'owner', 'propose'), ('staff', 'admin', 'propose'),
  ('haccp', 'owner', 'propose'), ('haccp', 'admin', 'propose');
insert into public.tenant_usta_areas(tenant_id, area, updated_by)
select t.id, a.area, 'migration 202612030101 (Arbeitszeiten und HACCP, off)' from public.tenants t cross join (values ('staff'), ('haccp')) a(area)
on conflict (tenant_id, area) do nothing;

-- ---------------------------------------------------------------------------------------------
-- The caller's gates (Worker: status and chat)
-- ---------------------------------------------------------------------------------------------
create function public.usta_staff_access_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('enabled', (v->>'enabled')::boolean, 'role', v->'role', 'released', v->>'access' is not null, 'access', v->'access')
  from (select public.usta_area_access(p_tenant_id, 'staff', auth.uid()) as v) s $$;
revoke all on function public.usta_staff_access_v1(uuid) from public, anon;
grant execute on function public.usta_staff_access_v1(uuid) to authenticated;
comment on function public.usta_staff_access_v1(uuid) is
  'Usta in Arbeitszeiten: whether it is on for the caller (Usta on, area staff on, role released). Read-only.';

create function public.usta_haccp_access_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('enabled', (v->>'enabled')::boolean, 'role', v->'role', 'released', v->>'access' is not null, 'access', v->'access')
  from (select public.usta_area_access(p_tenant_id, 'haccp', auth.uid()) as v) s $$;
revoke all on function public.usta_haccp_access_v1(uuid) from public, anon;
grant execute on function public.usta_haccp_access_v1(uuid) to authenticated;
comment on function public.usta_haccp_access_v1(uuid) is
  'Usta in HACCP: whether it is on for the caller (Usta on, area haccp on, role released). Read-only.';

-- ---------------------------------------------------------------------------------------------
-- Arbeitszeiten: the log of a period for Usta
-- ---------------------------------------------------------------------------------------------
-- The material of Usta's answers, shaped like staff_time_month_v1 so the Worker computes shifts as the monthly list:
-- every log row from 2 days before p_from to 2 days after p_to in the restaurant's time zone, with the rows that
-- replace them or that they replace; the employees not gone before p_from and every one with rows in it; and names:
-- every employee of the restaurant (id, first and last name only, also one gone long ago, and whether gone before
-- today), so the Worker hides any of them from the model before the question is sent. Leaves out the reason of a correction, who recorded a row, weekly
-- hours, start and exit dates: Usta needs none of them.
-- Errors: 42501 (agent_off, role_not_released) from the gate; 22023 invalid_period (at most 62 days, from 2026 on).
create function public.usta_staff_time_v1(p_tenant_id uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tz text; v_from timestamptz; v_to timestamptz; v_entries jsonb; v_staff jsonb; v_names jsonb; begin
  perform public.usta_area_role(p_tenant_id, 'staff', 'read');
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 62 or p_from < date '2026-01-01' then
    raise exception 'A period of at most 62 days is needed' using errcode = '22023', hint = 'invalid_period';
  end if;
  select coalesce(nullif(t.timezone, ''), 'Europe/Berlin') into v_tz from public.tenants t where t.id = p_tenant_id;
  v_from := ((p_from - 2)::timestamp) at time zone v_tz;
  v_to := ((p_to + 3)::timestamp) at time zone v_tz;
  with base as (
    select e.* from public.staff_time_entries e where e.tenant_id = p_tenant_id and e.occurred_at >= v_from and e.occurred_at < v_to
  ), rows as (
    select * from base
    union
    select e.* from public.staff_time_entries e
     where e.tenant_id = p_tenant_id
       and (e.id in (select replaces_id from base where replaces_id is not null) or e.replaces_id in (select id from base))
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'seq', r.seq, 'staffRecordId', r.staff_record_id, 'kind', r.kind, 'occurredAt', r.occurred_at,
      'origin', r.origin, 'replacesId', r.replaces_id, 'isVoid', r.is_void, 'enteredAt', r.entered_at) order by r.occurred_at, r.seq), '[]'::jsonb)
    into v_entries from rows r;
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'firstName', s.first_name, 'lastName', s.last_name,
      'hasPin', exists (select 1 from public.staff_time_pins p where p.staff_record_id = s.id and p.tenant_id = s.tenant_id))
      order by lower(s.first_name), lower(s.last_name), s.id), '[]'::jsonb)
    into v_staff
    from public.staff_records s
   where s.tenant_id = p_tenant_id
     and ((s.exit_date is null or s.exit_date >= p_from)
          or exists (select 1 from jsonb_array_elements(v_entries) x where x ->> 'staffRecordId' = s.id::text));
  select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'firstName', s.first_name, 'lastName', s.last_name,
      'former', coalesce(s.exit_date < (now() at time zone v_tz)::date, false))
      order by lower(s.first_name), lower(s.last_name), s.id), '[]'::jsonb)
    into v_names from public.staff_records s where s.tenant_id = p_tenant_id;
  return jsonb_build_object('timeZone', v_tz, 'from', p_from, 'to', p_to, 'serverTime', now(), 'staff', v_staff, 'entries', v_entries, 'names', v_names);
end $$;
revoke all on function public.usta_staff_time_v1(uuid, date, date) from public, anon;
grant execute on function public.usta_staff_time_v1(uuid, date, date) to authenticated;
comment on function public.usta_staff_time_v1(uuid, date, date) is
  'Usta in Arbeitszeiten: log rows (with corrections) and employees (names only) of a period, and the names of all employees. Read-only; no other Personalbogen field.';

-- ---------------------------------------------------------------------------------------------
-- Arbeitszeiten: a correction from Usta's card
-- ---------------------------------------------------------------------------------------------
-- Marks a correction confirmed on Usta's card (source ai). Only a correction row can carry it.
alter table public.staff_time_entries add column via_usta boolean not null default false;
alter table public.staff_time_entries add constraint staff_time_entries_via_usta_correction check (not via_usta or origin = 'correction');
comment on column public.staff_time_entries.via_usta is
  'The correction was confirmed by the owner or an admin on a card of Usta (source ai, migration 202612030101).';

-- As 202612021401, with source 'ai': only with 'propose' in the area Arbeitszeiten (usta_area_role, hints agent_off,
-- role_not_released, read_only), then the same caller checks (owner or admin of an active restaurant) and the same row,
-- marked via_usta. Any other source as before ('admin_ui', 'api').
create or replace function public.correct_staff_time_v1(p_tenant_id uuid, p_staff_record_id uuid, p_action text, p_entry_id uuid,
  p_kind text, p_occurred_at timestamptz, p_reason text, p_source text default 'admin_ui') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_role public.user_role; v_tz text; v_rec public.staff_records; v_reason text; v_target public.staff_time_entries;
  v_kind text; v_at timestamptz; v_id uuid; v_usta boolean := p_source = 'ai';
begin
  if v_usta then perform public.usta_area_role(p_tenant_id, 'staff', 'propose'); end if;
  select o_role, o_tz into v_role, v_tz from public.staff_time_caller(p_tenant_id, '{owner,admin}', case when v_usta then 'api' else p_source end);
  v_rec := public.staff_time_record(p_tenant_id, p_staff_record_id);
  if p_action is null or p_action not in ('add','change','void') then
    raise exception 'Invalid action' using errcode = '22023', hint = 'invalid_action';
  end if;
  v_reason := btrim(coalesce(p_reason, ''));
  if length(v_reason) not between 3 and 300 then raise exception 'Reason required' using errcode = '22023', hint = 'invalid_reason'; end if;
  if p_action <> 'add' then
    select * into v_target from public.staff_time_entries
      where id = p_entry_id and tenant_id = p_tenant_id and staff_record_id = v_rec.id for update;
    if v_target.id is null then raise exception 'Entry not found' using errcode = 'P0002', hint = 'entry_not_found'; end if;
    if v_target.is_void or exists (select 1 from public.staff_time_entries r where r.replaces_id = v_target.id) then
      raise exception 'Entry was already corrected' using errcode = '22023', hint = 'not_current';
    end if;
  end if;
  if p_action = 'void' then
    v_kind := v_target.kind; v_at := v_target.occurred_at;
  else
    v_kind := coalesce(p_kind, v_target.kind);
    v_at := p_occurred_at;
    if v_kind is null or v_kind not in ('clock_in','clock_out','break_start','break_end') then
      raise exception 'Invalid kind' using errcode = '22023', hint = 'invalid_kind';
    end if;
    if v_at is null or v_at > now() + interval '1 minute' or v_at < timestamptz '2026-01-01 00:00:00+00' then
      raise exception 'Invalid time' using errcode = '22023', hint = 'invalid_time';
    end if;
    v_at := date_trunc('minute', v_at);
    if p_action = 'change' and v_kind = v_target.kind and v_at = v_target.occurred_at then
      raise exception 'Nothing changed' using errcode = '22023', hint = 'no_change';
    end if;
  end if;
  insert into public.staff_time_entries(tenant_id, staff_record_id, kind, occurred_at, origin, replaces_id, is_void, reason,
    recorded_by, recorded_role, via_usta)
  values (p_tenant_id, v_rec.id, v_kind, v_at, 'correction', v_target.id, p_action = 'void', v_reason, auth.uid(), v_role, v_usta)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'action', p_action, 'replacesId', v_target.id);
end $$;
revoke all on function public.correct_staff_time_v1(uuid, uuid, text, uuid, text, timestamptz, text, text) from public, anon;
grant execute on function public.correct_staff_time_v1(uuid, uuid, text, uuid, text, timestamptz, text, text) to authenticated;
comment on function public.correct_staff_time_v1(uuid, uuid, text, uuid, text, timestamptz, text, text) is
  'Zeiterfassung: owner/admin add, change or void an entry as a new row with reason (before/after kept, nothing deleted); from Usta''s card (source ai) only with propose in the area staff.';

-- ---------------------------------------------------------------------------------------------
-- HACCP: what Usta reads
-- ---------------------------------------------------------------------------------------------
-- Today in the restaurant's time zone: the active cold stores (name, kind, limit, radio thermometer or not) with their
-- newest value (any source; unchanged radio repeats flagged) and today's values (count, min, max, out of limit), today's
-- core temperatures, the open alarms and those closed in the last 7 days. Never initials or accounts.
create function public.usta_haccp_overview_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tz text; v_today date; v_devices jsonb; v_alarms jsonb; v_core jsonb; begin
  perform public.usta_area_role(p_tenant_id, 'haccp', 'read');
  select coalesce(nullif(t.timezone, ''), 'Europe/Berlin') into v_tz from public.tenants t where t.id = p_tenant_id;
  v_today := (now() at time zone v_tz)::date;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', d.id, 'name', d.name, 'kind', d.kind, 'maxCelsius', d.max_celsius, 'sensor', d.sensor_provider is not null and d.external_id is not null,
      'last', (select jsonb_build_object('celsius', r.celsius, 'at', coalesce(r.measured_at, r.entered_at), 'source', r.source, 'round', r.round,
                 'outOfLimit', r.out_of_limit, 'backfill', r.is_backfill, 'unchanged', coalesce(r.sensor_unchanged, false), 'day', r.business_date)
               from public.haccp_temperature_readings r where r.tenant_id = p_tenant_id and r.device_id = d.id
               order by coalesce(r.measured_at, r.entered_at) desc limit 1),
      'today', (select jsonb_build_object('count', count(*), 'min', min(r.celsius), 'max', max(r.celsius), 'outOfLimit', count(*) filter (where r.out_of_limit),
                 'manual', count(*) filter (where r.source = 'manual'))
               from public.haccp_temperature_readings r where r.tenant_id = p_tenant_id and r.device_id = d.id and r.business_date = v_today))
      order by d.sort_order, lower(d.name)), '[]'::jsonb)
    into v_devices from public.haccp_devices d where d.tenant_id = p_tenant_id and d.is_active;
  select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'deviceName', a.device_name, 'kind', a.kind, 'limitCelsius', a.limit_celsius,
      'startedAt', a.started_at, 'raisedAt', a.raised_at, 'endedAt', a.ended_at, 'lastCelsius', a.last_celsius, 'peakCelsius', a.peak_celsius,
      'lastReadingAt', a.last_reading_at, 'valuesUnchanged', a.values_unchanged, 'closedAt', a.closed_at, 'hasAction', a.corrective_action is not null,
      'closedAutomatically', a.closed_at is not null and a.closed_by is null)
      order by a.closed_at is not null, a.started_at desc), '[]'::jsonb)
    into v_alarms
    from (select * from public.haccp_sensor_alarms x where x.tenant_id = p_tenant_id
            and (x.closed_at is null or x.closed_at > now() - interval '7 days')
          order by x.closed_at is not null, x.started_at desc limit 20) a;
  select coalesce(jsonb_agg(jsonb_build_object('coreType', r.core_type, 'product', r.product, 'celsius', r.celsius, 'minCelsius', r.limit_celsius,
      'outOfLimit', r.out_of_limit, 'at', coalesce(r.measured_at, r.entered_at), 'hasAction', r.corrective_action is not null)
      order by r.entered_at), '[]'::jsonb)
    into v_core from public.haccp_temperature_readings r where r.tenant_id = p_tenant_id and r.kind = 'core' and r.business_date = v_today;
  return jsonb_build_object('timeZone', v_tz, 'today', v_today, 'serverTime', now(), 'devices', v_devices, 'alarms', v_alarms, 'core', v_core);
end $$;
revoke all on function public.usta_haccp_overview_v1(uuid) from public, anon;
grant execute on function public.usta_haccp_overview_v1(uuid) to authenticated;
comment on function public.usta_haccp_overview_v1(uuid) is
  'Usta in HACCP: cold stores with newest and today''s values, today''s core temperatures, open and recent alarms. Read-only; no initials or accounts.';

-- Per device (or only p_device_id) and day of p_from..p_to (business days, at most 62 days): count, min, max, out of
-- limit, backfilled; and the values out of limit (newest first, at most 30) with their corrective action. Core
-- temperatures as their own rows (device null). Errors: 42501 from the gate; 22023 invalid_period, unknown_device.
create function public.usta_haccp_readings_v1(p_tenant_id uuid, p_from date, p_to date, p_device_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_days jsonb; v_out jsonb; begin
  perform public.usta_area_role(p_tenant_id, 'haccp', 'read');
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 62 then
    raise exception 'A period of at most 62 days is needed' using errcode = '22023', hint = 'invalid_period';
  end if;
  if p_device_id is not null and not exists (select 1 from public.haccp_devices d where d.tenant_id = p_tenant_id and d.id = p_device_id) then
    raise exception 'Unknown device' using errcode = '22023', hint = 'unknown_device';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('day', g.business_date, 'device', g.device_name, 'kind', g.kind, 'count', g.n, 'min', g.lo, 'max', g.hi,
      'outOfLimit', g.out_n, 'backfill', g.back_n) order by g.business_date, g.device_name nulls last), '[]'::jsonb)
    into v_days
    from (select r.business_date, r.device_name, r.kind, count(*) n, min(r.celsius) lo, max(r.celsius) hi,
            count(*) filter (where r.out_of_limit) out_n, count(*) filter (where r.is_backfill) back_n
            from public.haccp_temperature_readings r
           where r.tenant_id = p_tenant_id and r.business_date between p_from and p_to
             and (p_device_id is null or r.device_id = p_device_id) and not coalesce(r.sensor_unchanged, false)
           group by r.business_date, r.device_name, r.kind) g;
  select coalesce(jsonb_agg(jsonb_build_object('day', x.business_date, 'device', x.device_name, 'product', x.product, 'kind', x.kind,
      'celsius', x.celsius, 'limitCelsius', x.limit_celsius, 'limitType', x.limit_type, 'round', x.round, 'source', x.source,
      'at', coalesce(x.measured_at, x.entered_at), 'action', left(x.corrective_action, 300)) order by coalesce(x.measured_at, x.entered_at) desc), '[]'::jsonb)
    into v_out
    from (select * from public.haccp_temperature_readings r
           where r.tenant_id = p_tenant_id and r.business_date between p_from and p_to and r.out_of_limit
             and (p_device_id is null or r.device_id = p_device_id)
           order by coalesce(r.measured_at, r.entered_at) desc limit 30) x;
  return jsonb_build_object('from', p_from, 'to', p_to, 'days', v_days, 'outOfLimit', v_out);
end $$;
revoke all on function public.usta_haccp_readings_v1(uuid, date, date, uuid) from public, anon;
grant execute on function public.usta_haccp_readings_v1(uuid, date, date, uuid) to authenticated;
comment on function public.usta_haccp_readings_v1(uuid, date, date, uuid) is
  'Usta in HACCP: per device and day the values of a period and the values out of limit with their corrective action. Read-only.';

-- ---------------------------------------------------------------------------------------------
-- HACCP: closing an alarm from Usta's card
-- ---------------------------------------------------------------------------------------------
-- As 202612021431, with source 'ai' only when the caller has 'propose' in the area HACCP (usta_area_role); the card
-- carries the corrective action and the initials the person typed or confirmed. Any other source as before.
create or replace function public.close_haccp_sensor_alarm_v1(p_tenant_id uuid, p_alarm_id uuid, p_action text, p_initials text, p_source text default 'admin_ui')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_alarm public.haccp_sensor_alarms; v_action text; v_name text; begin
  if p_source is null or p_source not in ('admin_ui','api','ai') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  if p_source = 'ai' then perform public.usta_area_role(p_tenant_id, 'haccp', 'propose'); end if;
  select tu.role into v_role from public.tenant_users tu join public.tenants t on t.id = tu.tenant_id and t.is_active
    where tu.tenant_id = p_tenant_id and tu.user_id = auth.uid();
  if v_role is null or v_role not in ('owner','admin','staff','kitchen') then
    raise exception 'Only owners, admins, staff and the kitchen of an active restaurant close alarms' using errcode = '42501';
  end if;
  select * into v_alarm from public.haccp_sensor_alarms where tenant_id = p_tenant_id and id = p_alarm_id and closed_at is null for update;
  if v_alarm.id is null then raise exception 'Unknown alarm' using errcode = '22023', hint = 'unknown_alarm'; end if;
  v_name := btrim(coalesce(p_initials, ''));
  if length(v_name) not between 1 and 40 then raise exception 'Initials required' using errcode = '22023', hint = 'invalid_name'; end if;
  v_action := nullif(btrim(coalesce(p_action, '')), '');
  if v_action is not null and length(v_action) not between 3 and 500 then raise exception 'Invalid action' using errcode = '22023', hint = 'invalid_action'; end if;
  if v_alarm.kind = 'out_of_range' and v_action is null then
    raise exception 'Corrective action required' using errcode = '23514', hint = 'action_required';
  end if;
  update public.haccp_sensor_alarms set closed_at = now(), closed_by = auth.uid(), closed_role = v_role, closed_by_name = v_name,
    corrective_action = v_action, ended_at = coalesce(ended_at, case when kind = 'missing' then now() end)
  where id = v_alarm.id;
  insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
  values (p_tenant_id, auth.uid(), v_role, p_source, 'haccp.sensor_alarm_closed', 'haccp_sensor_alarm:' || v_alarm.id::text,
    jsonb_build_object('kind', v_alarm.kind), jsonb_build_object('kind', v_alarm.kind, 'initials', v_name, 'action', v_action));
  return jsonb_build_object('id', v_alarm.id, 'closed', true);
end $$;
revoke all on function public.close_haccp_sensor_alarm_v1(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.close_haccp_sensor_alarm_v1(uuid, uuid, text, text, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- AI metering: Usta's questions in Arbeitszeiten and HACCP as their own features (docs/KI_VERBRAUCH.md)
-- ---------------------------------------------------------------------------------------------
alter table public.ai_usage_events drop constraint ai_usage_events_feature_check;
alter table public.ai_usage_events add constraint ai_usage_events_feature_check
  check (feature in ('embedding','chat','receipt','agent','agent.orders','agent.sortiment','agent.import','banner.photo','agent.belege',
    'agent.hours','agent.stats','agent.staff','agent.haccp'));

-- As in 202612022101, with the features 'agent.hours', 'agent.stats' (Stufe 2), 'agent.staff' and 'agent.haccp'.
create or replace function public.record_ai_usage_v1(p_tenant_id uuid, p_feature text, p_model text, p_input_tokens integer,
  p_output_tokens integer default 0, p_request_id text default null, p_cache_write_tokens integer default 0,
  p_cache_read_tokens integer default 0) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_price public.ai_price_table; v_cost numeric; v_id bigint; s jsonb; begin
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'Unknown restaurant' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  if p_feature is null or p_feature not in ('embedding','chat','receipt','agent','agent.orders','agent.sortiment','agent.import','banner.photo','agent.belege',
      'agent.hours','agent.stats','agent.staff','agent.haccp') then
    raise exception 'Invalid feature' using errcode = '22023', hint = 'invalid_feature';
  end if;
  if p_model is null or p_model !~ '^[a-z][a-z0-9-]*:[A-Za-z0-9._@-]{1,120}$' then
    raise exception 'Invalid model' using errcode = '22023', hint = 'invalid_model';
  end if;
  if p_input_tokens is null or p_input_tokens < 0 or coalesce(p_output_tokens, 0) < 0
     or coalesce(p_cache_write_tokens, 0) < 0 or coalesce(p_cache_read_tokens, 0) < 0 then
    raise exception 'Invalid token count' using errcode = '22023', hint = 'invalid_tokens';
  end if;
  if p_request_id is not null and p_request_id !~ '^[A-Za-z0-9._:-]{1,120}$' then
    raise exception 'Invalid request id' using errcode = '22023', hint = 'invalid_request_id';
  end if;
  select * into v_price from public.ai_price_table where model = p_model;
  if v_price.model is null then select * into v_price from public.ai_price_table where model = '*'; end if;
  if v_price.model is null then raise exception 'No price for this model' using errcode = 'P0002', hint = 'no_price'; end if;
  v_cost := public.ai_call_cost_eur(v_price, p_input_tokens, coalesce(p_output_tokens, 0), coalesce(p_cache_write_tokens, 0),
    coalesce(p_cache_read_tokens, 0));
  insert into public.ai_usage_events(tenant_id, feature, model, priced_as, input_tokens, output_tokens, cache_write_tokens,
    cache_read_tokens, cost_eur, request_id)
  values (p_tenant_id, p_feature, p_model, v_price.model, p_input_tokens, coalesce(p_output_tokens, 0), coalesce(p_cache_write_tokens, 0),
    coalesce(p_cache_read_tokens, 0), v_cost, p_request_id)
  on conflict (tenant_id, request_id) do nothing returning id into v_id;
  s := public.ai_budget_state(p_tenant_id);
  return jsonb_build_object('recorded', v_id is not null, 'costEur', case when v_id is null then 0 else round(v_cost, 6) end,
    'usedEur', s->'usedEur', 'budgetEur', s->'budgetEur', 'paused', s->'paused');
end $$;
revoke all on function public.record_ai_usage_v1(uuid, text, text, integer, integer, text, integer, integer) from public, anon, authenticated;
grant execute on function public.record_ai_usage_v1(uuid, text, text, integer, integer, text, integer, integer) to service_role;
