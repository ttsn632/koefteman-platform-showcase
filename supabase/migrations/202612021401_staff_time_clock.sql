-- Zeiterfassung v1 (docs/ZEITERFASSUNG.md): a time clock with a personal PIN on the shared kitchen tablet (and the
-- counter tablet) plus the monthly list per employee for the tax advisor. Restaurants fall under § 2a SchwarzArbG: begin, end
-- and duration of the daily working time of every employee must be recorded within 7 days and kept for 2 years
-- (§ 17 MiLoG). Builds on the Personalbogen (staff_records, 202611051001): only an employee with a record and a PIN set by
-- the owner can clock in.
--
-- * staff_time_pins: one PIN per employee and restaurant, set by owners and admins (Verwaltung → Personal). Only a bcrypt
--   hash is stored (pgcrypto crypt/gen_salt('bf')), never the PIN. failed_count counts wrong PINs in a row; every 5th
--   wrong PIN locks the clock for this employee (15 minutes, doubling with every further lock, at most 24 hours). Setting
--   a new PIN unlocks it. Deleting the Personalbogen deletes the PIN.
-- * staff_time_entries: the log, append-only. Kinds: clock_in (Kommen), clock_out (Gehen), break_start, break_end
--   (Pause). A punch at the clock (origin 'clock') always carries the server's time (occurred_at = entered_at, enforced
--   by the table). A mistake is never edited or deleted: an owner or admin adds a correction row (origin 'correction',
--   reason required) that either adds a missing entry, replaces an entry (replaces_id: the old row stays as the "before",
--   the new row is the "after") or voids it (is_void). Who and when: recorded_by, recorded_role, entered_at (server
--   time). An entry counts while it is not voided and no other row replaces it; each row can be replaced only once.
--   No Data API role may read or write either table (service_role included); everything goes through the RPCs below.
-- * Open shift: an employee whose last effective entry is Kommen or Pause and whose shift began more than 16 hours ago
--   counts as gone (missing clock-out): the clock offers Kommen again and the monthly list flags "Gehen fehlt" until an
--   owner or admin adds the missing entry.
-- * Roles: only the shared devices of an active restaurant punch: kitchen (the kitchen tablet) and cashier (the counter
--   tablet kasse@); the personal PIN identifies the employee. Personal accounts (owner, admin, staff) never punch, so
--   nobody clocks in from their own device. Owners and admins set PINs, read the monthly list and correct. Source 'ai' is refused (hint ai_refused): Usta never reaches working times.
-- * Retention: at least 2 years (§ 17 MiLoG). Only "Endgültig löschen" of the Personalbogen (delete_staff_record_v1,
--   redefined below) deletes entries: the employee's whole log (corrections included) goes with the record. That is
--   allowed from delete_due on (end of the exit year + 6, well after the 2 years) or while the record is still 'invited';
--   deleting the restaurant deletes its log with it (as every tenant table).
--
-- RPCs (authenticated, checked per call): time_clock_roster_v1, time_clock_punch_v1 (kitchen, cashier);
-- set_staff_time_pin_v1, staff_time_pins_v1, staff_time_month_v1, correct_staff_time_v1 (owner, admin).
-- Redefined: delete_staff_record_v1 (202611051001) also deletes the employee's time entries.

-- The composite key the new tables reference, so an entry or a PIN can only belong to an employee of the same restaurant.
create unique index staff_records_tenant_id_uidx on public.staff_records(tenant_id, id);

-- ---------------------------------------------------------------------------------------------
-- PINs
-- ---------------------------------------------------------------------------------------------
create table public.staff_time_pins (
  staff_record_id uuid primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  -- bcrypt hash of the PIN (4 to 6 digits); never the PIN itself.
  pin_hash text not null check (pin_hash ~ '^\$2[abxy]\$[0-9]{2}\$.{53}$'),
  set_at timestamptz not null default now(),
  set_by uuid references auth.users(id) on delete set null,
  failed_count integer not null default 0 check (failed_count >= 0),
  locked_until timestamptz,
  foreign key (tenant_id, staff_record_id) references public.staff_records(tenant_id, id) on delete cascade
);
create index staff_time_pins_tenant_idx on public.staff_time_pins(tenant_id);
alter table public.staff_time_pins enable row level security;
revoke all on table public.staff_time_pins from public, anon, authenticated, service_role;
comment on table public.staff_time_pins is
  'Zeiterfassung: bcrypt hash of each employee''s clock PIN and the lockout after wrong PINs. No Data API access; RPCs only.';

-- ---------------------------------------------------------------------------------------------
-- Entries (append-only)
-- ---------------------------------------------------------------------------------------------
create table public.staff_time_entries (
  id uuid primary key default gen_random_uuid(),
  -- Order of entry, the tie-break for entries at the same instant (Pause beenden and Gehen in one punch).
  seq bigint generated always as identity,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  staff_record_id uuid not null,
  kind text not null check (kind in ('clock_in','clock_out','break_start','break_end')),
  -- When it happened: the server's time for a punch, the corrected time for a correction.
  occurred_at timestamptz not null,
  origin text not null check (origin in ('clock','correction')),
  -- Correction: the entry this row replaces (the "before"); with is_void the entry no longer counts.
  replaces_id uuid,
  is_void boolean not null default false,
  reason text check (reason is null or (reason = btrim(reason) and length(reason) between 3 and 300)),
  -- When and by whom the row was entered (server time, never from the client).
  entered_at timestamptz not null default now(),
  recorded_by uuid references auth.users(id) on delete set null,
  recorded_role public.user_role,
  unique (tenant_id, staff_record_id, id),
  foreign key (tenant_id, staff_record_id) references public.staff_records(tenant_id, id),
  foreign key (tenant_id, staff_record_id, replaces_id) references public.staff_time_entries(tenant_id, staff_record_id, id),
  -- A punch is always the server's time and never a correction; a correction always has a reason.
  check ((origin = 'clock' and replaces_id is null and not is_void and reason is null and occurred_at = entered_at)
      or (origin = 'correction' and reason is not null)),
  check (not is_void or replaces_id is not null),
  -- No times in the future, none before the clock existed.
  check (occurred_at <= entered_at + interval '1 minute' and occurred_at >= timestamptz '2026-01-01 00:00:00+00')
);
-- Each entry is replaced (or voided) at most once; a later correction replaces the correction.
create unique index staff_time_entries_replaces_uidx on public.staff_time_entries(replaces_id) where replaces_id is not null;
create index staff_time_entries_staff_idx on public.staff_time_entries(tenant_id, staff_record_id, occurred_at, seq);
create index staff_time_entries_tenant_idx on public.staff_time_entries(tenant_id, occurred_at);
alter table public.staff_time_entries enable row level security;
revoke all on table public.staff_time_entries from public, anon, authenticated, service_role;
comment on table public.staff_time_entries is
  'Zeiterfassung: append-only log of Kommen/Gehen/Pause (no update or delete for any Data API role), kept at least 2 years. Corrections are new rows (replaces_id, is_void, reason).';

-- ---------------------------------------------------------------------------------------------
-- Internal helpers
-- ---------------------------------------------------------------------------------------------

-- The caller's role and the restaurant's time zone; refuses AI callers, other roles and inactive restaurants.
create function public.staff_time_caller(p_tenant_id uuid, p_roles public.user_role[], p_source text,
  out o_role public.user_role, out o_tz text)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_source = 'ai' then
    raise exception 'AI callers never reach working times' using errcode = '42501', hint = 'ai_refused';
  end if;
  if p_source is null or p_source not in ('admin_ui','api') then raise exception 'Invalid source' using errcode = '22023'; end if;
  if auth.uid() is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  select tu.role, coalesce(nullif(t.timezone, ''), 'Europe/Berlin') into o_role, o_tz
    from public.tenant_users tu join public.tenants t on t.id = tu.tenant_id and t.is_active
    where tu.tenant_id = p_tenant_id and tu.user_id = auth.uid();
  if o_role is null or not (o_role = any(p_roles)) then
    raise exception 'Not allowed for this role in an active restaurant' using errcode = '42501';
  end if;
end $$;
revoke all on function public.staff_time_caller(uuid, public.user_role[], text) from public, anon, authenticated, service_role;

-- The entries of one employee that count: not voided and not replaced by a correction.
create function public.staff_time_effective(p_tenant_id uuid, p_staff_record_id uuid) returns setof public.staff_time_entries
language sql stable security definer set search_path = public, pg_temp as $$
  select e.* from public.staff_time_entries e
   where e.tenant_id = p_tenant_id and e.staff_record_id = p_staff_record_id and not e.is_void
     and not exists (select 1 from public.staff_time_entries r where r.replaces_id = e.id);
$$;
revoke all on function public.staff_time_effective(uuid, uuid) from public, anon, authenticated, service_role;

-- Where an employee stands now: 'out', 'in' or 'break', since when, and whether the last shift is still open from more
-- than 16 hours ago (missing clock-out: counts as gone).
create function public.staff_time_state(p_tenant_id uuid, p_staff_record_id uuid,
  out o_state text, out o_since timestamptz, out o_missing_out boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_last public.staff_time_entries; v_in timestamptz; begin
  o_missing_out := false;
  select * into v_last from public.staff_time_effective(p_tenant_id, p_staff_record_id) order by occurred_at desc, seq desc limit 1;
  if v_last.id is null or v_last.kind = 'clock_out' then
    o_state := 'out'; o_since := v_last.occurred_at; return;
  end if;
  select max(occurred_at) into v_in from public.staff_time_effective(p_tenant_id, p_staff_record_id)
    where kind = 'clock_in' and occurred_at <= v_last.occurred_at;
  if coalesce(v_in, v_last.occurred_at) < now() - interval '16 hours' then
    o_state := 'out'; o_since := null; o_missing_out := true; return;
  end if;
  o_state := case when v_last.kind = 'break_start' then 'break' else 'in' end;
  o_since := case when o_state = 'break' then v_last.occurred_at else coalesce(v_in, v_last.occurred_at) end;
end $$;
revoke all on function public.staff_time_state(uuid, uuid) from public, anon, authenticated, service_role;

-- The employee of this restaurant, or P0002 record_not_found.
create function public.staff_time_record(p_tenant_id uuid, p_staff_record_id uuid) returns public.staff_records
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_row public.staff_records; begin
  select * into v_row from public.staff_records where id = p_staff_record_id and tenant_id = p_tenant_id;
  if v_row.id is null then raise exception 'Employee not found' using errcode = 'P0002', hint = 'record_not_found'; end if;
  return v_row;
end $$;
revoke all on function public.staff_time_record(uuid, uuid) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- The clock
-- ---------------------------------------------------------------------------------------------

-- The tiles of the clock: every employee with a PIN who has not left yet (exit date today or later), with first name
-- and the initial of the last name, where he stands now and whether his PIN is locked.
create function public.time_clock_roster_v1(p_tenant_id uuid, p_source text default 'admin_ui') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_tz text; v_today date; v_staff jsonb; begin
  select o_role, o_tz into v_role, v_tz from public.staff_time_caller(p_tenant_id, '{cashier,kitchen}', p_source);
  v_today := (now() at time zone v_tz)::date;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'name', r.first_name || ' ' || left(r.last_name, 1) || '.',
      'state', s.o_state, 'since', s.o_since, 'missingOut', s.o_missing_out,
      'lockedUntil', case when p.locked_until > now() then p.locked_until end)
      order by lower(r.first_name), lower(r.last_name), r.id), '[]'::jsonb)
    into v_staff
    from public.staff_records r
    join public.staff_time_pins p on p.tenant_id = r.tenant_id and p.staff_record_id = r.id
    cross join lateral public.staff_time_state(r.tenant_id, r.id) s
   where r.tenant_id = p_tenant_id and (r.exit_date is null or r.exit_date >= v_today);
  return jsonb_build_object('staff', v_staff, 'serverTime', now(), 'timeZone', v_tz);
end $$;
revoke all on function public.time_clock_roster_v1(uuid, text) from public, anon;
grant execute on function public.time_clock_roster_v1(uuid, text) to authenticated;
comment on function public.time_clock_roster_v1(uuid, text) is
  'Zeiterfassung: the employees with a PIN and their current state (out/in/break). Kitchen and cashier (the shared tablets) of an active restaurant.';

-- One punch with the employee's PIN: clock_in (from out), break_start (from in), break_end (from break), clock_out (from
-- in or break; from break it ends the break first, at the same instant). Always the server's time.
-- Answers {ok:true, action, at, state, name} or {ok:false, error}: wrong_pin (attemptsLeft), locked (lockedUntil),
-- no_pin, invalid_action (state). Wrong PINs are answered, not raised, so the counter is kept.
-- Errors: 42501 not kitchen or cashier of an active restaurant; 22023 invalid action; P0002 employee not found or left.
create function public.time_clock_punch_v1(p_tenant_id uuid, p_staff_record_id uuid, p_pin text, p_action text,
  p_source text default 'admin_ui') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_role public.user_role; v_tz text; v_today date; v_rec public.staff_records; v_pin public.staff_time_pins;
  v_failed integer; v_lock timestamptz; v_state text; v_since timestamptz; v_missing boolean; v_next text;
begin
  select o_role, o_tz into v_role, v_tz from public.staff_time_caller(p_tenant_id, '{cashier,kitchen}', p_source);
  if p_action is null or p_action not in ('clock_in','clock_out','break_start','break_end') then
    raise exception 'Invalid action' using errcode = '22023', hint = 'invalid_action';
  end if;
  v_today := (now() at time zone v_tz)::date;
  v_rec := public.staff_time_record(p_tenant_id, p_staff_record_id);
  if v_rec.exit_date is not null and v_rec.exit_date < v_today then
    raise exception 'Employee has left' using errcode = 'P0002', hint = 'record_not_found';
  end if;
  select * into v_pin from public.staff_time_pins where tenant_id = p_tenant_id and staff_record_id = v_rec.id for update;
  if v_pin.staff_record_id is null then return jsonb_build_object('ok', false, 'error', 'no_pin'); end if;
  if v_pin.locked_until > now() then return jsonb_build_object('ok', false, 'error', 'locked', 'lockedUntil', v_pin.locked_until); end if;
  if p_pin is null or p_pin !~ '^[0-9]{4,6}$' or extensions.crypt(p_pin, v_pin.pin_hash) <> v_pin.pin_hash then
    v_failed := v_pin.failed_count + 1;
    if v_failed % 5 = 0 then
      v_lock := now() + make_interval(mins => least(15 * (2 ^ least(v_failed / 5 - 1, 7))::integer, 1440));
    end if;
    update public.staff_time_pins set failed_count = v_failed, locked_until = coalesce(v_lock, locked_until)
     where staff_record_id = v_pin.staff_record_id;
    if v_lock is not null then return jsonb_build_object('ok', false, 'error', 'locked', 'lockedUntil', v_lock); end if;
    return jsonb_build_object('ok', false, 'error', 'wrong_pin', 'attemptsLeft', 5 - v_failed % 5);
  end if;
  update public.staff_time_pins set failed_count = 0, locked_until = null where staff_record_id = v_pin.staff_record_id;

  select o_state, o_since, o_missing_out into v_state, v_since, v_missing from public.staff_time_state(p_tenant_id, v_rec.id);
  if not ((p_action = 'clock_in' and v_state = 'out') or (p_action = 'break_start' and v_state = 'in')
       or (p_action = 'break_end' and v_state = 'break') or (p_action = 'clock_out' and v_state in ('in','break'))) then
    return jsonb_build_object('ok', false, 'error', 'invalid_action', 'state', v_state);
  end if;
  if p_action = 'clock_out' and v_state = 'break' then
    insert into public.staff_time_entries(tenant_id, staff_record_id, kind, occurred_at, origin, entered_at, recorded_by, recorded_role)
    values (p_tenant_id, v_rec.id, 'break_end', now(), 'clock', now(), auth.uid(), v_role);
  end if;
  insert into public.staff_time_entries(tenant_id, staff_record_id, kind, occurred_at, origin, entered_at, recorded_by, recorded_role)
  values (p_tenant_id, v_rec.id, p_action, now(), 'clock', now(), auth.uid(), v_role);
  v_next := case p_action when 'clock_in' then 'in' when 'break_start' then 'break' when 'break_end' then 'in' else 'out' end;
  return jsonb_build_object('ok', true, 'action', p_action, 'at', now(), 'state', v_next,
    'name', v_rec.first_name || ' ' || left(v_rec.last_name, 1) || '.', 'missingOut', v_missing);
end $$;
revoke all on function public.time_clock_punch_v1(uuid, uuid, text, text, text) from public, anon;
grant execute on function public.time_clock_punch_v1(uuid, uuid, text, text, text) to authenticated;
comment on function public.time_clock_punch_v1(uuid, uuid, text, text, text) is
  'Zeiterfassung: Kommen/Pause/Gehen with the employee''s PIN, server time. Wrong PINs lock the employee''s clock after 5 attempts.';

-- ---------------------------------------------------------------------------------------------
-- Owners and admins
-- ---------------------------------------------------------------------------------------------

-- Sets (or, with p_pin null, removes) an employee's PIN: 4 to 6 digits, not all the same digit and not a straight run
-- (1234, 9876). Unlocks the clock for him. Errors: 42501 not owner/admin; P0002 record_not_found; 22023 invalid_pin,
-- weak_pin.
create function public.set_staff_time_pin_v1(p_tenant_id uuid, p_staff_record_id uuid, p_pin text, p_source text default 'admin_ui')
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_tz text; v_rec public.staff_records; v_at timestamptz; begin
  select o_role, o_tz into v_role, v_tz from public.staff_time_caller(p_tenant_id, '{owner,admin}', p_source);
  v_rec := public.staff_time_record(p_tenant_id, p_staff_record_id);
  if p_pin is null then
    delete from public.staff_time_pins where tenant_id = p_tenant_id and staff_record_id = v_rec.id;
    return jsonb_build_object('staffRecordId', v_rec.id, 'pinSet', false);
  end if;
  if p_pin !~ '^[0-9]{4,6}$' then raise exception 'PIN: 4 to 6 digits' using errcode = '22023', hint = 'invalid_pin'; end if;
  if p_pin ~ '^(.)\1+$' or position(p_pin in '01234567890') > 0 or position(p_pin in '09876543210') > 0 then
    raise exception 'PIN too easy to guess' using errcode = '22023', hint = 'weak_pin';
  end if;
  insert into public.staff_time_pins(staff_record_id, tenant_id, pin_hash, set_at, set_by, failed_count, locked_until)
  values (v_rec.id, p_tenant_id, extensions.crypt(p_pin, extensions.gen_salt('bf', 8)), now(), auth.uid(), 0, null)
  on conflict (staff_record_id) do update set pin_hash = excluded.pin_hash, set_at = excluded.set_at, set_by = excluded.set_by,
    failed_count = 0, locked_until = null
  returning set_at into v_at;
  return jsonb_build_object('staffRecordId', v_rec.id, 'pinSet', true, 'setAt', v_at);
end $$;
revoke all on function public.set_staff_time_pin_v1(uuid, uuid, text, text) from public, anon;
grant execute on function public.set_staff_time_pin_v1(uuid, uuid, text, text) to authenticated;
comment on function public.set_staff_time_pin_v1(uuid, uuid, text, text) is
  'Zeiterfassung: owner/admin set (bcrypt hash only) or remove an employee''s clock PIN.';

-- Which employees have a PIN (for the Personal page): staff record id, when it was set, lock. Never the hash.
create function public.staff_time_pins_v1(p_tenant_id uuid, p_source text default 'admin_ui') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_tz text; v_result jsonb; begin
  select o_role, o_tz into v_role, v_tz from public.staff_time_caller(p_tenant_id, '{owner,admin}', p_source);
  select coalesce(jsonb_agg(jsonb_build_object('staffRecordId', p.staff_record_id, 'setAt', p.set_at,
      'lockedUntil', case when p.locked_until > now() then p.locked_until end) order by p.set_at), '[]'::jsonb)
    into v_result from public.staff_time_pins p where p.tenant_id = p_tenant_id;
  return v_result;
end $$;
revoke all on function public.staff_time_pins_v1(uuid, text) from public, anon;
grant execute on function public.staff_time_pins_v1(uuid, text) to authenticated;

-- The material of the monthly list: the restaurant's time zone, the employees (every one not gone before the month
-- began, and every one with entries in it) and every row of the log from 2 days before to 2 days after the month in the
-- restaurant's time zone (shifts over midnight, rest time to the previous day), with the rows that replace them or that
-- they replace, so the page can tell what counts and show each correction with before and after. The page computes
-- shifts, totals and hints (timeClockModel.ts). p_month: the first day of the month. Owner and admin only.
create function public.staff_time_month_v1(p_tenant_id uuid, p_month date, p_source text default 'admin_ui') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_tz text; v_from timestamptz; v_to timestamptz; v_entries jsonb; v_staff jsonb; begin
  select o_role, o_tz into v_role, v_tz from public.staff_time_caller(p_tenant_id, '{owner,admin}', p_source);
  if p_month is null or extract(day from p_month) <> 1 or p_month < date '2026-01-01' then
    raise exception 'Invalid month' using errcode = '22023', hint = 'invalid_month';
  end if;
  v_from := ((p_month - 2)::timestamp) at time zone v_tz;
  v_to := (((p_month + interval '1 month')::date + 2)::timestamp) at time zone v_tz;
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
      'origin', r.origin, 'replacesId', r.replaces_id, 'isVoid', r.is_void, 'reason', r.reason, 'enteredAt', r.entered_at,
      'recordedRole', r.recorded_role, 'recordedBy', u.email) order by r.occurred_at, r.seq), '[]'::jsonb)
    into v_entries
    from rows r left join auth.users u on u.id = r.recorded_by;
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', s.id, 'firstName', s.first_name, 'lastName', s.last_name, 'weeklyHours', s.weekly_hours,
      'startDate', s.start_date, 'exitDate', s.exit_date,
      'hasPin', exists (select 1 from public.staff_time_pins p where p.staff_record_id = s.id and p.tenant_id = s.tenant_id))
      order by lower(s.last_name), lower(s.first_name), s.id), '[]'::jsonb)
    into v_staff
    from public.staff_records s
   where s.tenant_id = p_tenant_id
     and ((s.exit_date is null or s.exit_date >= p_month)
          or exists (select 1 from jsonb_array_elements(v_entries) x where x ->> 'staffRecordId' = s.id::text));
  return jsonb_build_object('timeZone', v_tz, 'month', p_month, 'serverTime', now(), 'staff', v_staff, 'entries', v_entries);
end $$;
revoke all on function public.staff_time_month_v1(uuid, date, text) from public, anon;
grant execute on function public.staff_time_month_v1(uuid, date, text) to authenticated;
comment on function public.staff_time_month_v1(uuid, date, text) is
  'Zeiterfassung: employees and log rows (with corrections) of a month for the monthly list. Owner and admin only.';

-- A correction by an owner or admin, always as a new row with a reason (3 to 300 characters):
--   add     a missing entry (p_kind, p_occurred_at);
--   change  an entry that counts now (p_entry_id): new time and/or kind; the old row stays as the "before";
--   void    an entry that counts now (p_entry_id), e.g. a punch by mistake; it stays in the log, marked.
-- Times may not lie in the future or before 2026. Errors: 42501 not owner/admin; P0002 record_not_found,
-- entry_not_found; 22023 invalid_action, invalid_kind, invalid_time, invalid_reason, not_current (already corrected or
-- voided), no_change.
create function public.correct_staff_time_v1(p_tenant_id uuid, p_staff_record_id uuid, p_action text, p_entry_id uuid,
  p_kind text, p_occurred_at timestamptz, p_reason text, p_source text default 'admin_ui') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_role public.user_role; v_tz text; v_rec public.staff_records; v_reason text; v_target public.staff_time_entries;
  v_kind text; v_at timestamptz; v_id uuid;
begin
  select o_role, o_tz into v_role, v_tz from public.staff_time_caller(p_tenant_id, '{owner,admin}', p_source);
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
    recorded_by, recorded_role)
  values (p_tenant_id, v_rec.id, v_kind, v_at, 'correction', v_target.id, p_action = 'void', v_reason, auth.uid(), v_role)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'action', p_action, 'replacesId', v_target.id);
end $$;
revoke all on function public.correct_staff_time_v1(uuid, uuid, text, uuid, text, timestamptz, text, text) from public, anon;
grant execute on function public.correct_staff_time_v1(uuid, uuid, text, uuid, text, timestamptz, text, text) to authenticated;
comment on function public.correct_staff_time_v1(uuid, uuid, text, uuid, text, timestamptz, text, text) is
  'Zeiterfassung: owner/admin add, change or void an entry as a new row with reason (before/after kept, nothing deleted).';

-- ---------------------------------------------------------------------------------------------
-- Personalbogen: "Endgültig löschen" takes the time entries with it
-- ---------------------------------------------------------------------------------------------
-- As 202611051001 (same checks, owner only, from delete_due on or while 'invited'), and the employee's time entries
-- (punches and corrections) are deleted in the same transaction before the record, so the foreign key never refuses it.
create or replace function public.delete_staff_record_v1(p_actor_user_id uuid, p_tenant_id uuid, p_record_id uuid,
  p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_row public.staff_records; begin
  v_role := public.staff_record_manager(p_tenant_id, p_actor_user_id, p_source, true);
  v_row := public.staff_record_lock(p_tenant_id, p_record_id);
  if public.staff_record_status(v_row) <> 'invited' and (v_row.delete_due is null or v_row.delete_due > current_date) then
    raise exception 'Deletion is not due yet' using errcode = '55000', hint = 'not_due';
  end if;
  delete from public.staff_time_entries where tenant_id = p_tenant_id and staff_record_id = v_row.id;
  delete from public.staff_record_events where record_id = v_row.id;
  delete from public.staff_records where id = v_row.id;
  perform public.staff_record_log(p_tenant_id, null, p_actor_user_id, v_role, 'deleted', '{}');
  return jsonb_build_object('id', v_row.id, 'deleted', true);
end $$;
