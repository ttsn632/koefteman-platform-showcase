-- D2 follow-up: "Gesehen" on the delivery board. A delivery that is ready for delivery pulses and rings on the
-- admin app until someone taps "Gesehen" on its card; afterwards the card shows an eye icon for good.
-- The acknowledgement is order data, so it shows on every device and survives reloads (Realtime streams the
-- order update, the board's poll catches the rest).
-- Members never write the columns directly: mark_delivery_seen_v1 checks the caller's role in the order's
-- tenant and the tenant status, sets the columns once and writes order_delivery_seen_audit. The admin UI and
-- any API or AI client with a member's JWT call the same RPC (product principles: UI plus audited API).

alter table public.orders
  add column delivery_seen_at timestamptz,
  add column delivery_seen_by uuid;
comment on column public.orders.delivery_seen_at is
  'First "Gesehen" on the delivery board for this delivery; set by mark_delivery_seen_v1 only, see order_delivery_seen_audit.';

-- Append-only audit of who acknowledged a delivery, with role and source.
create table public.order_delivery_seen_audit (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  order_id uuid not null,
  actor_user_id uuid not null,
  actor_role public.user_role not null,
  source text not null check (source in ('admin_ui','api','ai')),
  created_at timestamptz not null default now(),
  -- Same-tenant reference (DEV-004 F-03 pattern): an audit row can only point at an order of its own tenant.
  constraint order_delivery_seen_audit_order_same_tenant_fk foreign key (tenant_id, order_id)
    references public.orders(tenant_id, id) on delete cascade
);
create index order_delivery_seen_audit_order_idx on public.order_delivery_seen_audit(order_id, created_at);
alter table public.order_delivery_seen_audit enable row level security;
revoke all on public.order_delivery_seen_audit from public, anon, authenticated;
grant select on public.order_delivery_seen_audit to authenticated;
create policy order_delivery_seen_audit_manager_read on public.order_delivery_seen_audit
  for select to authenticated using (public.has_tenant_role(tenant_id, '{owner,admin}'));

-- Clients and tenant members (anon/authenticated) may not write the columns; only the RPC below does.
create function public.guard_delivery_seen() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if current_user not in ('anon','authenticated') then return new; end if;
  if (tg_op = 'INSERT' and (new.delivery_seen_at is not null or new.delivery_seen_by is not null))
     or (tg_op = 'UPDATE' and (new.delivery_seen_at is distinct from old.delivery_seen_at
                               or new.delivery_seen_by is distinct from old.delivery_seen_by)) then
    raise exception 'deliveries are marked as seen through mark_delivery_seen_v1 only' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.guard_delivery_seen() from public, anon, authenticated;
create trigger orders_delivery_seen_guard
  before insert or update of delivery_seen_at, delivery_seen_by on public.orders
  for each row execute function public.guard_delivery_seen();

-- Marks a delivery as seen. Allowed for the roles that work the delivery board (owner, admin, staff, driver) on
-- an active tenant, for a delivery order that is ready for delivery. Idempotent: the first "Gesehen"
-- stays and is audited once; later calls return it unchanged. Orders of other tenants look like missing orders.
create function public.mark_delivery_seen_v1(p_order_id uuid, p_source text default 'api')
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v public.orders%rowtype; v_role public.user_role; begin
  if p_source is null or p_source not in ('admin_ui','api','ai') then
    raise exception 'source must be admin_ui, api or ai' using errcode = '22023';
  end if;
  select * into v from public.orders where id = p_order_id for update;
  if found then
    select role into v_role from public.tenant_users where tenant_id = v.tenant_id and user_id = auth.uid();
  end if;
  if v_role is null then raise exception 'order not found' using errcode = 'P0002'; end if;
  if v_role not in ('owner','admin','staff','driver') then
    raise exception 'role % may not mark deliveries as seen', v_role using errcode = '42501';
  end if;
  perform public.assert_tenant_writable(v.tenant_id);
  if v.order_type <> 'delivery' or v.status <> 'ready' then
    raise exception 'only a delivery that is ready can be marked as seen' using errcode = '22023';
  end if;
  if v.delivery_seen_at is null then
    update public.orders set delivery_seen_at = now(), delivery_seen_by = auth.uid() where id = v.id returning * into v;
    insert into public.order_delivery_seen_audit(tenant_id, order_id, actor_user_id, actor_role, source)
    values (v.tenant_id, v.id, auth.uid(), v_role, p_source);
  end if;
  return jsonb_build_object('orderId', v.id, 'seenAt', v.delivery_seen_at, 'seenBy', v.delivery_seen_by);
end $$;
revoke all on function public.mark_delivery_seen_v1(uuid, text) from public, anon;
grant execute on function public.mark_delivery_seen_v1(uuid, text) to authenticated;
