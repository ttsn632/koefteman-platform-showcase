-- Restaurant opening hours and server-side ordering guard.
create table if not exists public.tenant_opening_hours (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  weekday smallint not null check (weekday between 1 and 7),
  is_closed boolean not null default false,
  opens_at time without time zone,
  closes_at time without time zone,
  primary key (tenant_id, weekday),
  check (is_closed or (opens_at is not null and closes_at is not null and opens_at <> closes_at))
);
alter table public.tenant_opening_hours enable row level security;
create policy "Public can read opening hours" on public.tenant_opening_hours for select using (exists(select 1 from public.tenants t where t.id=tenant_id and t.is_active=true));
create policy "Tenant members manage opening hours" on public.tenant_opening_hours for all using (public.is_tenant_member(tenant_id)) with check (public.is_tenant_member(tenant_id));
insert into public.tenant_opening_hours(tenant_id,weekday,is_closed,opens_at,closes_at)
select t.id,d,false,time '11:00',time '22:00' from public.tenants t cross join generate_series(1,7) d on conflict do nothing;
create or replace function public.tenant_is_open(p_tenant_id uuid,p_at timestamptz default now()) returns boolean language sql stable security definer set search_path=public as $$
with local_now as(select p_at at time zone coalesce(nullif(t.timezone,''),'Europe/Berlin') ts from tenants t where t.id=p_tenant_id and t.is_active=true),h as(select oh.*,l.ts,extract(isodow from l.ts)::int dow,l.ts::time tod from local_now l join tenant_opening_hours oh on oh.tenant_id=p_tenant_id)
select coalesce(bool_or(not is_closed and ((opens_at<closes_at and weekday=dow and tod>=opens_at and tod<closes_at) or (opens_at>closes_at and ((weekday=dow and tod>=opens_at) or (weekday=(case when dow=1 then 7 else dow-1 end) and tod<closes_at))))),false) from h;
$$;
grant execute on function public.tenant_is_open(uuid,timestamptz) to anon,authenticated;
-- Production also replaces create_public_order_v1 so it calls tenant_is_open before inserting an order.
