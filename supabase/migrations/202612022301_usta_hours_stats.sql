-- Usta-Ausbau, Stufe 2: Öffnungszeiten und Statistiken im Chat (docs/USTA_OEFFNUNGSZEITEN_STATISTIKEN.md). Owner's words
-- of 02.12.2026: "was kann denn usta alles? ich will vom chat aus ab jetzt alles machen. z.b. belege scannen etc. auch
-- eigentlich alles". The two areas exist since Schritt 0 (usta_areas 'hours' and 'stats', the role matrix of
-- 202611031801: hours = owner and admin propose, service and cashier read; stats = owner and admin read) and stay OFF for
-- every restaurant: this migration switches nothing on (set_usta_area_v1 on the owner's word, docs/USTA_BEREICHE.md).
--
-- Öffnungszeiten:
-- * tenant_closed_days: a day the restaurant stays closed (holiday, Betriebsferien), with a short note. It closes that
--   day's service in the ordering guard: tenant_hours_open_at (and so tenant_is_open, create_public_order_v1 and the
--   shop's status) treats a window whose service day is a closed day as closed; a window past midnight belongs to the day
--   it opened. tenant_next_order_acceptance_at skips closed days (and looks up to 60 days ahead instead of 8).
-- * set_opening_hours_v1: the one write path for the weekly hours (the admin's Einstellungen → Öffnungszeiten and
--   Usta's card alike): owner or admin of an active restaurant; one to seven weekdays, validated (HH:MM, opening and
--   closing differ); an optional expected state ("Vorher" of Usta's card) refuses a change made meanwhile (stale);
--   audited in tenant_admin_audit_events as opening_hours.updated with before and after.
-- * add_closed_day_v1 / remove_closed_day_v1: a closed day, today up to a year ahead, audited
--   (opening_hours.closed_day_added / _removed). Usta only proposes adding one; removing is done by hand in the admin.
-- * set_order_acceptance_v1 (the pause, 202610091301, unchanged otherwise): source ai now needs 'propose' in the area
--   Öffnungszeiten (usta_area_role), as accept_order_v1 does for the orders. Its own audit (tenant_order_acceptance_events)
--   stays as it is.
-- * Source ai on any of these writes needs Usta on, the area on and the role released with 'propose' (owner, admin).
-- * Reads for Usta (area 'hours', 'read'): usta_hours_access_v1 (gate), usta_hours_read_v1 (week, closed days from
--   today, the shop's current status) and usta_hours_status_v1 (the shop's status at one moment).
--
-- Statistiken (area 'stats', read only, owner and admin):
-- * usta_stats_access_v1 (gate); usta_stats_revenue_v1 (orders, revenue and average order value of a period, optionally
--   per day, week, month, weekday or channel), usta_stats_top_products_v1 (items by quantity) and usta_stats_peak_hours_v1
--   (orders and revenue per hour of the day and per weekday). Counted exactly as the admin's Übersicht counts revenue
--   (overviewModel.ts countsAsRevenue, also owner_briefing_v1): not cancelled, payment neither failed nor refunded, and
--   cash or card at the counter or an online payment paid or authorised; days in the restaurant's time zone; channel as
--   the Übersicht labels it (Theke, Telefon, Kiosk, else Lieferung or Abholung). Only counts and sums: never an order, a
--   number, a customer, a note or an address.
-- * ai_usage_events and record_ai_usage_v1 accept the features 'agent.hours' and 'agent.stats' (signature, grants and
--   behaviour unchanged, only the list of features grows).
-- Explicit grants on every new object (docs/DATA_API_GRANTS.md).

-- ---------------------------------------------------------------------------------------------
-- Closed days
-- ---------------------------------------------------------------------------------------------
create table public.tenant_closed_days (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  day date not null,
  note text check (note is null or char_length(note) <= 120),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (tenant_id, day)
);
alter table public.tenant_closed_days enable row level security;
revoke all on table public.tenant_closed_days from public, anon, authenticated, service_role;
grant select on table public.tenant_closed_days to authenticated, service_role;
create policy tenant_closed_days_member_select on public.tenant_closed_days for select to authenticated
  using (public.is_tenant_member(tenant_id));
comment on table public.tenant_closed_days is
  'Days a restaurant stays closed (holiday, Betriebsferien). Written only through add_closed_day_v1 / remove_closed_day_v1.';

-- Regular opening hours at a moment, a closed day closing its service (the window's service day: the day it opened, so
-- 18:00-02:00 on a closed Friday is closed until 02:00 Saturday, while Friday 00:00-02:00 of Thursday's window stays open).
create or replace function public.tenant_hours_open_at(p_tenant_id uuid, p_at timestamptz) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
with l as (select p_at at time zone coalesce(nullif(t.timezone, ''), 'Europe/Berlin') as ts from public.tenants t where t.id = p_tenant_id and t.is_active),
h as (select oh.weekday, oh.opens_at, oh.closes_at, l.ts::date as d, extract(isodow from l.ts)::int as dow, l.ts::time as tod
      from l join public.tenant_opening_hours oh on oh.tenant_id = p_tenant_id and not oh.is_closed),
w as (select case
        when weekday = dow and ((opens_at < closes_at and tod >= opens_at and tod < closes_at) or (opens_at > closes_at and tod >= opens_at)) then d
        when opens_at > closes_at and weekday = (case when dow = 1 then 7 else dow - 1 end) and tod < closes_at then d - 1 end as service_day
      from h)
select exists (select 1 from w where w.service_day is not null
  and not exists (select 1 from public.tenant_closed_days c where c.tenant_id = p_tenant_id and c.day = w.service_day));
$$;
revoke all on function public.tenant_hours_open_at(uuid, timestamptz) from public, anon, authenticated;

-- As in 202610091301, skipping closed days, up to 60 days ahead (null: none in that time).
create or replace function public.tenant_next_order_acceptance_at(p_tenant_id uuid, p_from timestamptz) returns timestamptz
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tz text; v_from timestamptz; v_local date; v_next timestamptz; begin
  select coalesce(nullif(timezone,''),'Europe/Berlin') into v_tz from tenants where id = p_tenant_id and is_active;
  if v_tz is null then return null; end if;
  select greatest(p_from, max(paused_until)) into v_from from tenant_order_acceptance
    where tenant_id = p_tenant_id and mode <> 'open' and paused_until > p_from;
  v_from := coalesce(v_from, p_from);
  if public.tenant_hours_open_at(p_tenant_id, v_from) then return v_from; end if;
  v_local := (v_from at time zone v_tz)::date;
  select min((d::date + h.opens_at) at time zone v_tz) into v_next
    from generate_series(v_local - 1, v_local + 60, interval '1 day') d
    join tenant_opening_hours h on h.tenant_id = p_tenant_id and h.weekday = extract(isodow from d)::int and not h.is_closed
    where (d::date + h.opens_at) at time zone v_tz > v_from
      and not exists (select 1 from tenant_closed_days c where c.tenant_id = p_tenant_id and c.day = d::date);
  return v_next;
end $$;
revoke all on function public.tenant_next_order_acceptance_at(uuid, timestamptz) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Weekly hours: the one write path (admin and Usta), validated and audited
-- ---------------------------------------------------------------------------------------------
-- Weekdays as one canonical array ordered by weekday: [{weekday 1..7, closed, opens 'HH:MM' | null, closes}]. Refuses
-- (22023, hint invalid_hours) anything else: no weekday twice, times as HH:MM, opening and closing differ. Internal.
create function public.opening_hours_canonical(p_days jsonb) returns jsonb
language plpgsql immutable set search_path = public, pg_temp as $$
declare v jsonb; v_out jsonb := '[]'::jsonb; v_wd int; v_closed boolean; v_opens text; v_closes text; v_seen int[] := '{}'; begin
  if p_days is null or jsonb_typeof(p_days) <> 'array' or jsonb_array_length(p_days) not between 1 and 7 then
    raise exception 'One to seven weekdays are needed' using errcode = '22023', hint = 'invalid_hours';
  end if;
  for v in select value from jsonb_array_elements(p_days) loop
    if jsonb_typeof(v) <> 'object' or coalesce(v->>'weekday', '') !~ '^[1-7]$' or jsonb_typeof(v->'closed') is distinct from 'boolean' then
      raise exception 'Each weekday needs weekday 1-7 and closed' using errcode = '22023', hint = 'invalid_hours';
    end if;
    v_wd := (v->>'weekday')::int;
    if v_wd = any(v_seen) then raise exception 'A weekday twice' using errcode = '22023', hint = 'invalid_hours'; end if;
    v_seen := v_seen || v_wd;
    v_closed := (v->>'closed')::boolean;
    v_opens := null; v_closes := null;
    if not v_closed then
      v_opens := v->>'opens'; v_closes := v->>'closes';
      if coalesce(v_opens, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or coalesce(v_closes, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' or v_opens = v_closes then
        raise exception 'Opening and closing as HH:MM, not the same' using errcode = '22023', hint = 'invalid_hours';
      end if;
    end if;
    v_out := v_out || jsonb_build_array(jsonb_build_object('weekday', v_wd, 'closed', v_closed, 'opens', v_opens, 'closes', v_closes));
  end loop;
  return (select jsonb_agg(e order by (e->>'weekday')::int) from jsonb_array_elements(v_out) e);
end $$;
revoke all on function public.opening_hours_canonical(jsonb) from public, anon, authenticated;

-- The stored hours of some weekdays in the same canonical form (a weekday without a row counts as closed). Internal.
create function public.opening_hours_of(p_tenant_id uuid, p_weekdays int[]) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('weekday', w, 'closed', coalesce(h.is_closed, true),
      'opens', case when coalesce(h.is_closed, true) then null else to_char(h.opens_at, 'HH24:MI') end,
      'closes', case when coalesce(h.is_closed, true) then null else to_char(h.closes_at, 'HH24:MI') end) order by w), '[]'::jsonb)
  from unnest(p_weekdays) w left join public.tenant_opening_hours h on h.tenant_id = p_tenant_id and h.weekday = w $$;
revoke all on function public.opening_hours_of(uuid, int[]) from public, anon, authenticated;

-- p_days: the weekdays to set (canonical form above, one to seven). p_expected: optional, the same weekdays as the caller
-- saw them; when they changed meanwhile nothing is written (hint stale). p_source admin_ui | api | ai (ai: Usta's card,
-- needs 'propose' in Öffnungszeiten). Answers {changed, week: all seven weekdays}.
create function public.set_opening_hours_v1(p_tenant_id uuid, p_days jsonb, p_expected jsonb default null, p_source text default 'admin_ui')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid := auth.uid(); v_role public.user_role; v_next jsonb; v_prev jsonb; v_weekdays int[]; begin
  v_role := public.tenant_manager_role(p_tenant_id, v_uid, p_source);
  if p_source = 'ai' then perform public.usta_area_role(p_tenant_id, 'hours', 'propose'); end if;
  v_next := public.opening_hours_canonical(p_days);
  select array_agg((e->>'weekday')::int order by (e->>'weekday')::int) into v_weekdays from jsonb_array_elements(v_next) e;
  perform pg_advisory_xact_lock(hashtextextended('tenant_opening_hours:' || p_tenant_id::text, 0));
  v_prev := public.opening_hours_of(p_tenant_id, v_weekdays);
  if p_expected is not null and public.opening_hours_canonical(p_expected) is distinct from v_prev then
    raise exception 'The opening hours changed meanwhile' using errcode = 'P0001', hint = 'stale';
  end if;
  if v_prev is distinct from v_next then
    insert into public.tenant_opening_hours(tenant_id, weekday, is_closed, opens_at, closes_at)
    select p_tenant_id, (e->>'weekday')::int, (e->>'closed')::boolean, (e->>'opens')::time, (e->>'closes')::time from jsonb_array_elements(v_next) e
    on conflict (tenant_id, weekday) do update set is_closed = excluded.is_closed, opens_at = excluded.opens_at, closes_at = excluded.closes_at;
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, v_uid, v_role, p_source, 'opening_hours.updated', 'opening_hours', jsonb_build_object('days', v_prev), jsonb_build_object('days', v_next));
  end if;
  return jsonb_build_object('changed', v_prev is distinct from v_next, 'week', public.opening_hours_of(p_tenant_id, array[1,2,3,4,5,6,7]));
end $$;
revoke all on function public.set_opening_hours_v1(uuid, jsonb, jsonb, text) from public, anon;
grant execute on function public.set_opening_hours_v1(uuid, jsonb, jsonb, text) to authenticated;
comment on function public.set_opening_hours_v1(uuid, jsonb, jsonb, text) is
  'Weekly opening hours: owner or admin, validated, optional stale check, audited as opening_hours.updated. Admin and Usta (source ai) alike.';

-- ---------------------------------------------------------------------------------------------
-- Closed days: add (admin and Usta's card) and remove (by hand in the admin only)
-- ---------------------------------------------------------------------------------------------
create function public.add_closed_day_v1(p_tenant_id uuid, p_day date, p_note text default null, p_source text default 'admin_ui')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid := auth.uid(); v_role public.user_role; v_today date; v_note text := nullif(btrim(coalesce(p_note, '')), ''); v_added boolean; begin
  v_role := public.tenant_manager_role(p_tenant_id, v_uid, p_source);
  if p_source = 'ai' then perform public.usta_area_role(p_tenant_id, 'hours', 'propose'); end if;
  select (now() at time zone coalesce(nullif(timezone, ''), 'Europe/Berlin'))::date into v_today from public.tenants where id = p_tenant_id;
  if p_day is null or p_day < v_today or p_day > v_today + 366 then
    raise exception 'A day from today up to a year ahead' using errcode = '22023', hint = 'invalid_day';
  end if;
  if char_length(v_note) > 120 then raise exception 'Note is too long' using errcode = '22023', hint = 'invalid_note'; end if;
  insert into public.tenant_closed_days(tenant_id, day, note, created_by) values (p_tenant_id, p_day, v_note, v_uid)
  on conflict (tenant_id, day) do nothing;
  v_added := found;
  if v_added then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, v_uid, v_role, p_source, 'opening_hours.closed_day_added', 'closed_day:' || p_day, null, jsonb_build_object('day', p_day, 'note', v_note));
  end if;
  return jsonb_build_object('added', v_added, 'day', p_day, 'note', (select note from public.tenant_closed_days where tenant_id = p_tenant_id and day = p_day));
end $$;
revoke all on function public.add_closed_day_v1(uuid, date, text, text) from public, anon;
grant execute on function public.add_closed_day_v1(uuid, date, text, text) to authenticated;
comment on function public.add_closed_day_v1(uuid, date, text, text) is
  'A closed day (today up to a year ahead): owner or admin, audited as opening_hours.closed_day_added. Usta (source ai) needs propose in Öffnungszeiten.';

create function public.remove_closed_day_v1(p_tenant_id uuid, p_day date, p_source text default 'admin_ui')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid := auth.uid(); v_role public.user_role; v_prev public.tenant_closed_days%rowtype; v_removed boolean; begin
  v_role := public.tenant_manager_role(p_tenant_id, v_uid, p_source);
  if p_source = 'ai' then
    raise exception 'Usta does not remove closed days' using errcode = '42501', hint = 'not_for_usta';
  end if;
  delete from public.tenant_closed_days where tenant_id = p_tenant_id and day = p_day returning * into v_prev;
  v_removed := found;
  if v_removed then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, v_uid, v_role, p_source, 'opening_hours.closed_day_removed', 'closed_day:' || p_day, jsonb_build_object('day', v_prev.day, 'note', v_prev.note), null);
  end if;
  return jsonb_build_object('removed', v_removed, 'day', p_day);
end $$;
revoke all on function public.remove_closed_day_v1(uuid, date, text) from public, anon;
grant execute on function public.remove_closed_day_v1(uuid, date, text) to authenticated;
comment on function public.remove_closed_day_v1(uuid, date, text) is
  'Removes a closed day: owner or admin by hand (admin_ui, api), audited as opening_hours.closed_day_removed; never Usta.';

-- ---------------------------------------------------------------------------------------------
-- The pause (202610091301, 202610101903): source ai needs propose in Öffnungszeiten
-- ---------------------------------------------------------------------------------------------
create or replace function public.set_order_acceptance_v1(
  p_tenant_id uuid, p_mode text, p_paused_until timestamptz default null,
  p_note text default null, p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid := auth.uid(); v_role public.user_role; v_prev public.tenant_order_acceptance%rowtype;
  v_prev_mode text := 'open'; v_until timestamptz; v_note text := nullif(btrim(coalesce(p_note,'')),''); begin
  if v_uid is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  select tu.role into v_role from public.tenant_users tu join public.tenants t on t.id = tu.tenant_id and t.is_active
    where tu.tenant_id = p_tenant_id and tu.user_id = v_uid;
  if v_role is null or v_role not in ('owner','admin','staff') then
    raise exception 'Not allowed to change order acceptance for this tenant' using errcode = '42501';
  end if;
  if p_source is null or p_source not in ('admin_ui','api','ai') then raise exception 'Invalid source' using errcode = '22023'; end if;
  -- Usta's card (source ai): only a role that proposes in Öffnungszeiten, with Usta and the area on (service: read_only).
  if p_source = 'ai' then perform public.usta_area_role(p_tenant_id, 'hours', 'propose'); end if;
  if char_length(v_note) > 500 then raise exception 'Note is too long' using errcode = '22023'; end if;
  if p_mode = 'paused' then
    if p_paused_until is null or p_paused_until <= now() then raise exception 'Pause end must be in the future' using errcode = '22023'; end if;
    if p_paused_until > now() + interval '7 days' then raise exception 'Pause end must be within 7 days' using errcode = '22023'; end if;
    v_until := p_paused_until;
  elsif p_mode in ('open','closed_today') then
    if p_paused_until is not null then raise exception 'Pause end is only allowed for mode paused' using errcode = '22023'; end if;
    if p_mode = 'closed_today' then v_until := public.tenant_closed_today_until(p_tenant_id, now()); end if;
  else
    raise exception 'Invalid order acceptance mode' using errcode = '22023';
  end if;

  -- Serialize concurrent changes per tenant so each audit row records the state it replaced.
  perform pg_advisory_xact_lock(hashtextextended('tenant_order_acceptance:' || p_tenant_id::text, 0));
  select * into v_prev from public.tenant_order_acceptance where tenant_id = p_tenant_id;
  if found and v_prev.mode <> 'open' and v_prev.paused_until > now() then v_prev_mode := v_prev.mode; end if;

  insert into public.tenant_order_acceptance(tenant_id, mode, paused_until, note, updated_by, updated_at)
  values (p_tenant_id, p_mode, v_until, v_note, v_uid, now())
  on conflict (tenant_id) do update set mode = excluded.mode, paused_until = excluded.paused_until,
    note = excluded.note, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  insert into public.tenant_order_acceptance_events(tenant_id, actor_user_id, actor_role, source,
    previous_mode, previous_paused_until, mode, paused_until, note)
  values (p_tenant_id, v_uid, v_role, p_source, v_prev_mode,
    case when v_prev_mode <> 'open' then v_prev.paused_until end, p_mode, v_until, v_note);
  return public.get_order_acceptance_status_v1(p_tenant_id, now());
end $$;
revoke all on function public.set_order_acceptance_v1(uuid,text,timestamptz,text,text) from public, anon;
grant execute on function public.set_order_acceptance_v1(uuid,text,timestamptz,text,text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Usta in Öffnungszeiten: gate and reads (area hours, read)
-- ---------------------------------------------------------------------------------------------
create function public.usta_hours_access_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('enabled', (v->>'enabled')::boolean, 'role', v->'role', 'released', v->>'access' is not null, 'access', v->'access')
  from (select public.usta_area_access(p_tenant_id, 'hours', auth.uid()) as v) s $$;
revoke all on function public.usta_hours_access_v1(uuid) from public, anon;
grant execute on function public.usta_hours_access_v1(uuid) to authenticated;
comment on function public.usta_hours_access_v1(uuid) is
  'Usta in Öffnungszeiten: whether it is on for the caller (Usta on, area hours on, role released) and the access (propose or read). Read-only.';

-- The week, the closed days from today (at most 30) and the shop's status now (get_order_acceptance_status_v1: open,
-- closed outside the hours, paused or closed for today, with its end and the next opening). No note of a pause, no actor.
create function public.usta_hours_read_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tz text; v_today date; begin
  perform public.usta_area_role(p_tenant_id, 'hours', 'read');
  select coalesce(nullif(timezone, ''), 'Europe/Berlin') into v_tz from public.tenants where id = p_tenant_id;
  v_today := (now() at time zone v_tz)::date;
  return jsonb_build_object('timezone', v_tz, 'now', to_char(now() at time zone v_tz, 'YYYY-MM-DD"T"HH24:MI'),
    'week', public.opening_hours_of(p_tenant_id, array[1,2,3,4,5,6,7]),
    'closedDays', (select coalesce(jsonb_agg(jsonb_build_object('day', c.day, 'note', c.note) order by c.day), '[]'::jsonb)
      from (select day, note from public.tenant_closed_days where tenant_id = p_tenant_id and day >= v_today order by day limit 30) c),
    'status', public.get_order_acceptance_status_v1(p_tenant_id, now()));
end $$;
revoke all on function public.usta_hours_read_v1(uuid) from public, anon;
grant execute on function public.usta_hours_read_v1(uuid) to authenticated;
comment on function public.usta_hours_read_v1(uuid) is
  'Usta in Öffnungszeiten: weekly hours, closed days from today and the shop status now. Read-only.';

-- The shop's status at one moment (from a day ago up to a year ahead): get_order_acceptance_status_v1 and the closed day
-- of that local date, if any.
create function public.usta_hours_status_v1(p_tenant_id uuid, p_at timestamptz) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_tz text; v_day date; begin
  perform public.usta_area_role(p_tenant_id, 'hours', 'read');
  if p_at is null or p_at < now() - interval '1 day' or p_at > now() + interval '366 days' then
    raise exception 'A moment from yesterday up to a year ahead' using errcode = '22023', hint = 'invalid_moment';
  end if;
  select coalesce(nullif(timezone, ''), 'Europe/Berlin') into v_tz from public.tenants where id = p_tenant_id;
  v_day := (p_at at time zone v_tz)::date;
  return coalesce(public.get_order_acceptance_status_v1(p_tenant_id, p_at), '{}'::jsonb)
    || jsonb_build_object('at', to_char(p_at at time zone v_tz, 'YYYY-MM-DD"T"HH24:MI'),
      'closedDay', (select jsonb_build_object('day', c.day, 'note', c.note) from public.tenant_closed_days c where c.tenant_id = p_tenant_id and c.day = v_day));
end $$;
revoke all on function public.usta_hours_status_v1(uuid, timestamptz) from public, anon;
grant execute on function public.usta_hours_status_v1(uuid, timestamptz) to authenticated;
comment on function public.usta_hours_status_v1(uuid, timestamptz) is
  'Usta in Öffnungszeiten: the shop status at one moment and its closed day, if any. Read-only.';

-- ---------------------------------------------------------------------------------------------
-- Usta in Statistiken: gate and read-only sums (area stats, read)
-- ---------------------------------------------------------------------------------------------
create function public.usta_stats_access_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('enabled', (v->>'enabled')::boolean, 'role', v->'role', 'released', v->>'access' is not null, 'access', v->'access')
  from (select public.usta_area_access(p_tenant_id, 'stats', auth.uid()) as v) s $$;
revoke all on function public.usta_stats_access_v1(uuid) from public, anon;
grant execute on function public.usta_stats_access_v1(uuid) to authenticated;
comment on function public.usta_stats_access_v1(uuid) is
  'Usta in Statistiken: whether it is on for the caller (Usta on, area stats on, role released). Read-only.';

-- The orders of a period (local days, both included) with their local time and the channel label of the Übersicht.
-- counted: whether it counts as revenue exactly as the admin's Statistiken page counts it (get_marketing_stats_v1,
-- 202610251001: not cancelled, payment neither refunded nor failed). open_online: counted, but an online payment still
-- open (neither cash nor card, neither paid nor authorized); the Übersicht (overviewModel.ts countsAsRevenue) leaves
-- these out, so Usta names them apart. Internal.
create function public.usta_stats_orders(p_tenant_id uuid, p_from date, p_to date)
returns table(order_id uuid, local_at timestamp, channel text, total_cents bigint, counted boolean, open_online boolean)
language sql stable security definer set search_path = public, pg_temp as $$
  with t as (select coalesce(nullif(timezone, ''), 'Europe/Berlin') as tz from public.tenants where id = p_tenant_id)
  select o.id, o.created_at at time zone t.tz,
    case o.channel::text when 'counter' then 'Theke' when 'phone' then 'Telefon' when 'kiosk' then 'Kiosk'
      else case when o.order_type::text = 'delivery' then 'Lieferung' else 'Abholung' end end,
    coalesce(o.total_cents, 0)::bigint,
    o.status::text <> 'cancelled' and o.payment_status::text not in ('failed', 'refunded'),
    o.status::text <> 'cancelled' and o.payment_status::text not in ('failed', 'refunded')
      and not (o.payment_method::text in ('cash', 'card') or o.payment_status::text in ('paid', 'authorized'))
  from public.orders o cross join t
  where o.tenant_id = p_tenant_id
    and o.created_at >= p_from::timestamp at time zone t.tz and o.created_at < (p_to + 1)::timestamp at time zone t.tz $$;
revoke all on function public.usta_stats_orders(uuid, date, date) from public, anon, authenticated;

-- The gate and the period of every stats read: 'read' in Statistiken, from <= to, at most 731 days. Internal.
create function public.usta_stats_check(p_tenant_id uuid, p_from date, p_to date) returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.usta_area_role(p_tenant_id, 'stats', 'read');
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 731 then
    raise exception 'A period of at most two years is needed' using errcode = '22023', hint = 'invalid_period';
  end if;
end $$;
revoke all on function public.usta_stats_check(uuid, date, date) from public, anon, authenticated;

-- Orders, revenue (cents) and the average order value of a period; p_group_by none | day (at most 93 days) | week (ISO,
-- key "2026-W48") | month ("2026-11") | weekday (1 = Monday) | channel (Theke, Telefon, Kiosk, Lieferung, Abholung).
-- Counted as the Statistiken page counts (usta_stats_orders). notCounted: orders the revenue leaves out (cancelled, payment
-- failed or refunded). openOnline: the part of orders and revenue whose online payment is still open (in the revenue, as
-- on the Statistiken page; not in the Übersicht's).
create function public.usta_stats_revenue_v1(p_tenant_id uuid, p_from date, p_to date, p_group_by text default 'none') returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_result jsonb; v_groups jsonb; begin
  perform public.usta_stats_check(p_tenant_id, p_from, p_to);
  if coalesce(p_group_by, '') not in ('none', 'day', 'week', 'month', 'weekday', 'channel') then
    raise exception 'Unknown grouping' using errcode = '22023', hint = 'invalid_group';
  end if;
  if p_group_by = 'day' and p_to - p_from > 92 then
    raise exception 'Per day at most 93 days' using errcode = '22023', hint = 'invalid_group';
  end if;
  select jsonb_build_object('from', p_from, 'to', p_to, 'groupBy', p_group_by,
    'orders', count(*) filter (where counted),
    'revenueCents', coalesce(sum(total_cents) filter (where counted), 0),
    'averageCents', case when count(*) filter (where counted) > 0 then round(sum(total_cents) filter (where counted)::numeric / count(*) filter (where counted)) end,
    'notCounted', count(*) filter (where not counted),
    'openOnline', jsonb_build_object('orders', count(*) filter (where open_online), 'revenueCents', coalesce(sum(total_cents) filter (where open_online), 0)))
  into v_result from public.usta_stats_orders(p_tenant_id, p_from, p_to);
  if p_group_by <> 'none' then
    select coalesce(jsonb_agg(jsonb_build_object('key', k, 'orders', n, 'revenueCents', c, 'averageCents', round(c::numeric / n)) order by k), '[]'::jsonb) into v_groups
    from (select case p_group_by when 'day' then to_char(local_at, 'YYYY-MM-DD') when 'week' then to_char(local_at, 'IYYY-"W"IW')
        when 'month' then to_char(local_at, 'YYYY-MM') when 'weekday' then extract(isodow from local_at)::int::text else channel end as k,
        count(*) as n, sum(total_cents) as c
      from public.usta_stats_orders(p_tenant_id, p_from, p_to) where counted group by 1) g;
    v_result := v_result || jsonb_build_object('groups', v_groups);
  end if;
  return v_result;
end $$;
revoke all on function public.usta_stats_revenue_v1(uuid, date, date, text) from public, anon;
grant execute on function public.usta_stats_revenue_v1(uuid, date, date, text) to authenticated;
comment on function public.usta_stats_revenue_v1(uuid, date, date, text) is
  'Usta in Statistiken: orders, revenue and average order value of a period, counted as the Statistiken page (get_marketing_stats_v1) counts revenue. Read-only; no order or customer data.';

-- The items of the period's counted orders by quantity (name as on the order, case ignored): the p_limit (1-20) most
-- sold with quantity and their line totals, the rest summed.
create function public.usta_stats_top_products_v1(p_tenant_id uuid, p_from date, p_to date, p_limit integer default 10) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_result jsonb; begin
  perform public.usta_stats_check(p_tenant_id, p_from, p_to);
  if p_limit is null or p_limit not between 1 and 20 then raise exception 'Between 1 and 20 products' using errcode = '22023', hint = 'invalid_limit'; end if;
  with i as (
    select i.product_name, i.quantity, i.line_total_cents
    from public.usta_stats_orders(p_tenant_id, p_from, p_to) o
    join public.order_items i on i.order_id = o.order_id and i.tenant_id = p_tenant_id
    where o.counted),
  g as (select min(product_name) as name, sum(quantity)::bigint as qty, sum(line_total_cents)::bigint as cents from i group by lower(btrim(product_name))),
  r as (select g.*, row_number() over (order by qty desc, cents desc, name) as rn from g)
  select jsonb_build_object('from', p_from, 'to', p_to,
    'products', coalesce(jsonb_agg(jsonb_build_object('name', name, 'quantity', qty, 'revenueCents', cents) order by rn) filter (where rn <= p_limit), '[]'::jsonb),
    'others', jsonb_build_object('products', count(*) filter (where rn > p_limit), 'quantity', coalesce(sum(qty) filter (where rn > p_limit), 0),
      'revenueCents', coalesce(sum(cents) filter (where rn > p_limit), 0)),
    'quantity', coalesce(sum(qty), 0))
  into v_result from r;
  return v_result;
end $$;
revoke all on function public.usta_stats_top_products_v1(uuid, date, date, integer) from public, anon;
grant execute on function public.usta_stats_top_products_v1(uuid, date, date, integer) to authenticated;
comment on function public.usta_stats_top_products_v1(uuid, date, date, integer) is
  'Usta in Statistiken: the most sold items of a period (counted orders only). Read-only; no order or customer data.';

-- Orders and revenue of the period's counted orders per hour of the day (local, 0-23) and per weekday (1 = Monday),
-- only those with orders, and the number of days in the period (for averages).
create function public.usta_stats_peak_hours_v1(p_tenant_id uuid, p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform public.usta_stats_check(p_tenant_id, p_from, p_to);
  return jsonb_build_object('from', p_from, 'to', p_to, 'days', p_to - p_from + 1,
    'orders', (select count(*) from public.usta_stats_orders(p_tenant_id, p_from, p_to) where counted),
    'hours', (select coalesce(jsonb_agg(jsonb_build_object('hour', h, 'orders', n, 'revenueCents', c) order by h), '[]'::jsonb)
      from (select extract(hour from local_at)::int as h, count(*) as n, sum(total_cents) as c
            from public.usta_stats_orders(p_tenant_id, p_from, p_to) where counted group by 1) x),
    'weekdays', (select coalesce(jsonb_agg(jsonb_build_object('weekday', w, 'orders', n, 'revenueCents', c) order by w), '[]'::jsonb)
      from (select extract(isodow from local_at)::int as w, count(*) as n, sum(total_cents) as c
            from public.usta_stats_orders(p_tenant_id, p_from, p_to) where counted group by 1) y));
end $$;
revoke all on function public.usta_stats_peak_hours_v1(uuid, date, date) from public, anon;
grant execute on function public.usta_stats_peak_hours_v1(uuid, date, date) to authenticated;
comment on function public.usta_stats_peak_hours_v1(uuid, date, date) is
  'Usta in Statistiken: orders and revenue per hour of the day and per weekday (counted orders only). Read-only.';

-- ---------------------------------------------------------------------------------------------
-- AI metering: Usta in Öffnungszeiten and Statistiken as their own features (docs/KI_VERBRAUCH.md)
-- ---------------------------------------------------------------------------------------------
alter table public.ai_usage_events drop constraint ai_usage_events_feature_check;
alter table public.ai_usage_events add constraint ai_usage_events_feature_check
  check (feature in ('embedding','chat','receipt','agent','agent.orders','agent.sortiment','agent.import','banner.photo','agent.belege','agent.hours','agent.stats'));

-- As in 202612022101, with the features 'agent.hours' and 'agent.stats'.
create or replace function public.record_ai_usage_v1(p_tenant_id uuid, p_feature text, p_model text, p_input_tokens integer,
  p_output_tokens integer default 0, p_request_id text default null, p_cache_write_tokens integer default 0,
  p_cache_read_tokens integer default 0) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_price public.ai_price_table; v_cost numeric; v_id bigint; s jsonb; begin
  if not exists (select 1 from public.tenants where id = p_tenant_id) then
    raise exception 'Unknown restaurant' using errcode = 'P0002', hint = 'unknown_tenant';
  end if;
  if p_feature is null or p_feature not in ('embedding','chat','receipt','agent','agent.orders','agent.sortiment','agent.import','banner.photo','agent.belege','agent.hours','agent.stats') then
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
