-- D3: tenant-level order-acceptance pause ("Bestellannahme pausieren" / "heute geschlossen").
-- States: open (regular opening hours apply), paused until a given time, closed for the rest of today.
-- Enforcement lives in tenant_is_open, which create_public_order_v1 (and therefore the public
-- create_public_order_secure_v1 path) calls before writing an order, so the browser cannot skip it.
-- Changes go only through set_order_acceptance_v1: role-checked, tenant-scoped and audited, so the
-- admin UI and an AI acting with a member's token use the same interface.

create table public.tenant_order_acceptance (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  mode text not null default 'open' check (mode in ('open','paused','closed_today')),
  paused_until timestamptz,
  note text check (note is null or char_length(note) <= 500),
  updated_by uuid references auth.users(id) on delete set null,
  updated_at timestamptz not null default now(),
  check ((mode = 'open') = (paused_until is null))
);

create table public.tenant_order_acceptance_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  actor_user_id uuid references auth.users(id) on delete set null,
  actor_role public.user_role,
  source text not null check (source in ('admin_ui','api','ai')),
  previous_mode text not null check (previous_mode in ('open','paused','closed_today')),
  previous_paused_until timestamptz,
  mode text not null check (mode in ('open','paused','closed_today')),
  paused_until timestamptz,
  note text,
  created_at timestamptz not null default now()
);
create index idx_tenant_order_acceptance_events_tenant_created
  on public.tenant_order_acceptance_events(tenant_id, created_at desc);

alter table public.tenant_order_acceptance enable row level security;
alter table public.tenant_order_acceptance_events enable row level security;
revoke all on public.tenant_order_acceptance, public.tenant_order_acceptance_events from public, anon, authenticated;
grant select on public.tenant_order_acceptance, public.tenant_order_acceptance_events to authenticated;
create policy tenant_order_acceptance_select_member on public.tenant_order_acceptance
  for select using (public.is_tenant_member(tenant_id));
create policy tenant_order_acceptance_events_select_member on public.tenant_order_acceptance_events
  for select using (public.is_tenant_member(tenant_id));

-- Regular weekly opening hours only (the former tenant_is_open body, unchanged).
create function public.tenant_hours_open_at(p_tenant_id uuid, p_at timestamptz) returns boolean
language sql stable security definer set search_path = public as $$
with local_now as(select p_at at time zone coalesce(nullif(t.timezone,''),'Europe/Berlin') ts from tenants t where t.id=p_tenant_id and t.is_active=true),h as(select oh.*,l.ts,extract(isodow from l.ts)::int dow,l.ts::time tod from local_now l join tenant_opening_hours oh on oh.tenant_id=p_tenant_id)
select coalesce(bool_or(not is_closed and ((opens_at<closes_at and weekday=dow and tod>=opens_at and tod<closes_at) or (opens_at>closes_at and ((weekday=dow and tod>=opens_at) or (weekday=(case when dow=1 then 7 else dow-1 end) and tod<closes_at))))),false) from h;
$$;

-- Accepting orders = within opening hours and no active pause. Pause end is exclusive.
create or replace function public.tenant_is_open(p_tenant_id uuid, p_at timestamptz default now()) returns boolean
language sql stable security definer set search_path = public as $$
select public.tenant_hours_open_at(p_tenant_id, p_at)
  and not exists(select 1 from public.tenant_order_acceptance a
                 where a.tenant_id = p_tenant_id and a.mode <> 'open' and a.paused_until > p_at);
$$;
grant execute on function public.tenant_is_open(uuid,timestamptz) to anon, authenticated;

-- Earliest instant at or after p_from when orders are accepted again (null: none within 8 days).
create function public.tenant_next_order_acceptance_at(p_tenant_id uuid, p_from timestamptz) returns timestamptz
language plpgsql stable security definer set search_path = public as $$
declare v_tz text; v_from timestamptz; v_local date; v_next timestamptz; begin
  select coalesce(nullif(timezone,''),'Europe/Berlin') into v_tz from tenants where id = p_tenant_id and is_active;
  if v_tz is null then return null; end if;
  select greatest(p_from, max(paused_until)) into v_from from tenant_order_acceptance
    where tenant_id = p_tenant_id and mode <> 'open' and paused_until > p_from;
  if public.tenant_hours_open_at(p_tenant_id, v_from) then return v_from; end if;
  v_local := (v_from at time zone v_tz)::date;
  select min((d::date + h.opens_at) at time zone v_tz) into v_next
    from generate_series(v_local - 1, v_local + 7, interval '1 day') d
    join tenant_opening_hours h on h.tenant_id = p_tenant_id and h.weekday = extract(isodow from d)::int and not h.is_closed
    where (d::date + h.opens_at) at time zone v_tz > v_from;
  return v_next;
end $$;

-- "Closed for today" ends where the next service day starts. A service that runs past midnight
-- still belongs to the day it opened, so closing at 01:00 inside a Friday night window ends
-- Friday's service and reopens at Saturday's first opening, not at midnight.
create function public.tenant_closed_today_until(p_tenant_id uuid, p_at timestamptz) returns timestamptz
language plpgsql stable security definer set search_path = public as $$
declare v_tz text; v_ts timestamp; v_dow int; v_tod time; v_service date; v_until timestamptz; begin
  select coalesce(nullif(timezone,''),'Europe/Berlin') into v_tz from tenants where id = p_tenant_id;
  if v_tz is null then return null; end if;
  v_ts := p_at at time zone v_tz; v_dow := extract(isodow from v_ts)::int; v_tod := v_ts::time; v_service := v_ts::date;
  if not exists(select 1 from tenant_opening_hours where tenant_id = p_tenant_id and weekday = v_dow and not is_closed
                  and ((opens_at < closes_at and v_tod >= opens_at and v_tod < closes_at)
                       or (opens_at > closes_at and v_tod >= opens_at)))
     and exists(select 1 from tenant_opening_hours where tenant_id = p_tenant_id and not is_closed and opens_at > closes_at
                  and weekday = (case when v_dow = 1 then 7 else v_dow - 1 end) and v_tod < closes_at) then
    v_service := v_service - 1;
  end if;
  select min((d::date + h.opens_at) at time zone v_tz) into v_until
    from generate_series(v_service + 1, v_service + 8, interval '1 day') d
    join tenant_opening_hours h on h.tenant_id = p_tenant_id and h.weekday = extract(isodow from d)::int and not h.is_closed
    where (d::date + h.opens_at) at time zone v_tz > p_at;
  return coalesce(v_until, (v_service + 1)::timestamp at time zone v_tz);
end $$;

revoke all on function public.tenant_hours_open_at(uuid,timestamptz) from public, anon, authenticated;
revoke all on function public.tenant_next_order_acceptance_at(uuid,timestamptz) from public, anon, authenticated;
revoke all on function public.tenant_closed_today_until(uuid,timestamptz) from public, anon, authenticated;

-- Public storefront status. state: open | closed (outside opening hours) | paused | closed_today.
-- The internal note and actor stay private; members read them from the tables above.
create function public.get_order_acceptance_status_v1(p_tenant_id uuid, p_at timestamptz default now()) returns jsonb
language sql stable security definer set search_path = public as $$
select jsonb_build_object(
  'accepting_orders', public.tenant_is_open(t.id, p_at),
  'state', case when a.tenant_id is not null then a.mode
                when public.tenant_hours_open_at(t.id, p_at) then 'open' else 'closed' end,
  'paused_until', a.paused_until,
  'next_opening_at', case when public.tenant_is_open(t.id, p_at) then null
                          else public.tenant_next_order_acceptance_at(t.id, p_at) end,
  'timezone', coalesce(nullif(t.timezone,''),'Europe/Berlin'),
  'checked_at', p_at)
from public.tenants t
left join public.tenant_order_acceptance a on a.tenant_id = t.id and a.mode <> 'open' and a.paused_until > p_at
where t.id = p_tenant_id and t.is_active;
$$;
revoke all on function public.get_order_acceptance_status_v1(uuid,timestamptz) from public;
grant execute on function public.get_order_acceptance_status_v1(uuid,timestamptz) to anon, authenticated;

-- The one write path for admin UI and API/AI callers. Requires a signed-in member of the tenant
-- with role owner, admin or staff; kitchen and driver accounts cannot change order acceptance.
-- p_source records the declared channel (admin_ui, api, ai); the actor is always auth.uid().
-- p_paused_until is required for 'paused' (future, at most 7 days ahead) and rejected otherwise;
-- 'closed_today' computes its end from the tenant's own opening hours and timezone.
create function public.set_order_acceptance_v1(
  p_tenant_id uuid, p_mode text, p_paused_until timestamptz default null,
  p_note text default null, p_source text default 'api'
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_uid uuid := auth.uid(); v_role public.user_role; v_prev public.tenant_order_acceptance%rowtype;
  v_prev_mode text := 'open'; v_until timestamptz; v_note text := nullif(btrim(coalesce(p_note,'')),''); begin
  if v_uid is null then raise exception 'Not authenticated' using errcode = '42501'; end if;
  select tu.role into v_role from public.tenant_users tu join public.tenants t on t.id = tu.tenant_id
    where tu.tenant_id = p_tenant_id and tu.user_id = v_uid;
  if v_role is null or v_role not in ('owner','admin','staff') then
    raise exception 'Not allowed to change order acceptance for this tenant' using errcode = '42501';
  end if;
  if p_source is null or p_source not in ('admin_ui','api','ai') then raise exception 'Invalid source' using errcode = '22023'; end if;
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
