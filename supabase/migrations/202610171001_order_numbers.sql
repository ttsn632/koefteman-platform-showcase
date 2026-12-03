-- Order numbers instead of friendly names (docs/ORDER_NUMBERS.md).
-- Every order gets orders.order_number: unique per tenant, strictly ascending in the order the database assigns
-- them, never reused. The numbers must not reveal how many orders a tenant takes, so each tenant starts at a
-- random offset (10000-89999) and every order adds a random step of 1..step_max, where step_max is a random
-- per-tenant value (4-16) that only the database knows. Gaps are intended.
-- The counter row is updated under its row lock in the inserting transaction, so concurrent orders of one tenant
-- queue for the number instead of colliding, and a rolled-back order takes its number with it.
-- Friendly names are no longer generated: their v2 scheme (word + 8 uuid hex digits, 32 random bits) could
-- collide on orders_tenant_friendly_name_uidx and fail the insert. Existing names stay in the column as history.

create table public.tenant_order_number_counters (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  last_number bigint not null default (10000 + floor(random() * 80000))::bigint check (last_number >= 0),
  step_max integer not null default (4 + floor(random() * 13))::integer check (step_max between 1 and 100),
  updated_at timestamptz not null default now()
);
alter table public.tenant_order_number_counters enable row level security;
revoke all on public.tenant_order_number_counters from public, anon, authenticated;
comment on table public.tenant_order_number_counters is
  'Per-tenant order number counter. Offset and step_max are random and stay internal; see docs/ORDER_NUMBERS.md.';

alter table public.orders add column order_number bigint;
comment on column public.orders.order_number is
  'Per-tenant order number shown to customers and staff ("Nr. 48213"). Assigned on insert, never changes.';
comment on column public.orders.friendly_name is
  'History only: name of orders placed before 202610171001. No longer generated or shown.';

-- Backfill in created_at order per tenant under the same scheme. updated_at stays as it was.
insert into public.tenant_order_number_counters(tenant_id) select id from public.tenants;
do $$ begin
  if exists (select 1 from pg_trigger where tgrelid = 'public.orders'::regclass and tgname = 'trg_orders_updated_at') then
    alter table public.orders disable trigger trg_orders_updated_at;
  end if;
end $$;
with steps as materialized (
  select o.id, o.tenant_id, o.created_at, c.last_number, 1 + floor(random() * c.step_max)::bigint as step
  from public.orders o join public.tenant_order_number_counters c on c.tenant_id = o.tenant_id
), numbered as (
  select id, last_number + sum(step) over (partition by tenant_id order by created_at, id) as n from steps
)
update public.orders o set order_number = numbered.n from numbered where numbered.id = o.id;
do $$ begin
  if exists (select 1 from pg_trigger where tgrelid = 'public.orders'::regclass and tgname = 'trg_orders_updated_at') then
    alter table public.orders enable trigger trg_orders_updated_at;
  end if;
end $$;
update public.tenant_order_number_counters c set last_number = m.max_number, updated_at = now()
from (select tenant_id, max(order_number) as max_number from public.orders group by tenant_id) m
where m.tenant_id = c.tenant_id;

alter table public.orders alter column order_number set not null;
create unique index orders_tenant_order_number_uidx on public.orders(tenant_id, order_number);

-- Always assigns the number, whatever the client sent. Creates the tenant's counter on its first order.
create function public.assign_order_number() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_number bigint; begin
  for attempt in 1..2 loop
    update public.tenant_order_number_counters
       set last_number = last_number + 1 + floor(random() * step_max)::bigint, updated_at = now()
     where tenant_id = new.tenant_id
    returning last_number into v_number;
    exit when found;
    insert into public.tenant_order_number_counters(tenant_id) values (new.tenant_id) on conflict (tenant_id) do nothing;
  end loop;
  if v_number is null then raise exception 'order number counter missing for tenant %', new.tenant_id; end if;
  new.order_number := v_number;
  return new;
end $$;
revoke all on function public.assign_order_number() from public, anon, authenticated;
create trigger orders_assign_order_number before insert on public.orders
  for each row execute function public.assign_order_number();

create function public.guard_order_number() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.order_number is distinct from old.order_number then
    raise exception 'order numbers are assigned once and never change' using errcode = '42501';
  end if;
  return new;
end $$;
revoke all on function public.guard_order_number() from public, anon, authenticated;
create trigger orders_order_number_guard before update of order_number on public.orders
  for each row execute function public.guard_order_number();

-- What a guest or customer may see. An online order (Stripe, PayPal) shows its number only once it is paid or
-- the restaurant accepted it; otherwise anyone could read numbers from unpaid orders for free and estimate the
-- order volume. Cash orders show it at once. Staff read orders.order_number directly and always see it.
create function public.customer_order_number(o public.orders) returns text
language sql immutable set search_path = public, pg_temp as $$
 select case when o.payment_method not in ('stripe','paypal') or o.payment_status in ('paid','refunded')
   or o.status in ('confirmed','in_preparation','ready','picked_up','delivered') then o.order_number::text end
$$;
revoke all on function public.customer_order_number(public.orders) from public, anon;
grant execute on function public.customer_order_number(public.orders) to authenticated;

-- Whether a hidden number will still come: the online payment is open and its checkout is live (guest token
-- unexpired, a capture running, or an attempt younger than the 3 hours a PayPal approval stays valid; Stripe
-- sessions end after about 31 minutes). An abandoned, failed or cancelled checkout never gets a number.
create function public.customer_payment_open(o public.orders) returns boolean
language sql stable set search_path = public, pg_temp as $$
 select public.customer_order_number(o) is null and o.status <> 'cancelled' and o.payment_status in ('pending','authorized')
   and (exists(select 1 from public.checkout_capabilities k where k.order_id=o.id and k.tenant_id=o.tenant_id and k.expires_at>now())
     or exists(select 1 from public.checkout_attempts a where a.order_id=o.id and a.tenant_id=o.tenant_id
       and a.status in ('reserved','ready') and (a.capture_started_at is not null or a.created_at>now()-interval '3 hours')))
$$;
revoke all on function public.customer_payment_open(public.orders) from public, anon, authenticated;

-- Customers read their orders through list_customer_orders_v1; the table shows them only orders whose number
-- they may see, so the column cannot be read around the gate.
drop policy orders_customer_self_select on public.orders;
create policy orders_customer_self_select on public.orders for select to authenticated using (
  exists(select 1 from public.customers c where c.id=orders.customer_id and c.auth_user_id=auth.uid() and c.tenant_id=orders.tenant_id)
  and public.customer_order_number(orders) is not null);

create function public.list_customer_orders_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',o.id,'order_number',public.customer_order_number(o),'status',o.status,
   'order_type',o.order_type,'total_cents',o.total_cents,'created_at',o.created_at,'estimated_ready_at',o.estimated_ready_at,
   'payment_method',o.payment_method,'payment_open',public.customer_payment_open(o),'order_items',(select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'order_id',i.order_id,
     'product_id',i.product_id,'product_name',i.product_name,'quantity',i.quantity,'options',i.options,'unit_price_cents',i.unit_price_cents,
     'line_total_cents',i.line_total_cents,'preparation_note',i.preparation_note) order by i.created_at,i.id),'[]'::jsonb)
     from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id)) order by o.created_at desc, o.id),'[]'::jsonb)
 from public.orders o join public.customers c on c.id=o.customer_id and c.tenant_id=o.tenant_id
 where o.tenant_id=p_tenant_id and c.auth_user_id=auth.uid()
$$;
revoke all on function public.list_customer_orders_v1(uuid) from public, anon;
grant execute on function public.list_customer_orders_v1(uuid) to authenticated;

-- Friendly names: stop generating, keep the values.
drop trigger if exists orders_set_friendly_name on public.orders;
drop function if exists public.set_order_friendly_name();
drop function if exists public.order_friendly_name(uuid);
drop index if exists public.orders_tenant_friendly_name_uidx;
alter table public.orders alter column friendly_name drop not null;

-- The order number in every read that identifies an order. orderName is gone; {{order_name}} in tenant
-- templates renders the order number (order-notifications).
create or replace function public.create_public_order_secure_v1(
  p_tenant_id uuid, p_customer jsonb, p_order_type text,
  p_payment_method public.payment_method, p_notes text,
  p_delivery_address jsonb, p_items jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_token text; v_missing text; v_number text; begin
  v_id := public.create_public_order_v1(p_tenant_id,p_customer,p_order_type,p_payment_method,p_notes,p_delivery_address,p_items);
  select string_agg(distinct m.name, ', ' order by m.name) into v_missing from (
    select oi.product_name as name from public.order_items oi
      where oi.order_id = v_id
        and not exists (select 1 from public.food_declarations d where d.tenant_id = p_tenant_id and d.product_id = oi.product_id)
    union all
    select o ->> 'name' from public.order_items oi cross join lateral jsonb_array_elements(oi.options) o
      where oi.order_id = v_id and public.food_option_item_declaration_id((o ->> 'id')::uuid) is null) m;
  if v_missing is not null then
    raise exception 'allergen information missing: %', v_missing using errcode = '22023';
  end if;
  if p_payment_method in ('stripe','paypal') then
    v_token := encode(extensions.gen_random_bytes(32),'hex');
    insert into public.checkout_capabilities(order_id,tenant_id,token_hash,expires_at)
    values(v_id,p_tenant_id,extensions.digest(v_token,'sha256'),now()+interval '15 minutes');
  end if;
  select public.customer_order_number(o) into v_number from public.orders o where o.id = v_id and o.tenant_id = p_tenant_id;
  return jsonb_build_object('orderId',v_id,'orderNumber',v_number,'checkoutToken',v_token);
end $$;

create or replace function public.get_public_order_confirmation_v1(p_order_id uuid,p_tenant_id uuid,p_token text)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare o public.orders%rowtype; v_currency text; v_items jsonb; v_retry boolean; begin
 if p_order_id is null or p_tenant_id is null or p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
 if not exists(select 1 from public.checkout_capabilities c
   where c.order_id=p_order_id and c.tenant_id=p_tenant_id
     and c.token_hash=extensions.digest(p_token,'sha256') and c.created_at>now()-interval '24 hours') then
  return null;
 end if;
 select * into o from public.orders where id=p_order_id and tenant_id=p_tenant_id;
 if not found then return null; end if;
 select currency into v_currency from public.tenants where id=o.tenant_id;
 select coalesce(jsonb_agg(jsonb_build_object('name',i.product_name,'quantity',i.quantity,'lineTotalCents',i.line_total_cents)
   order by i.created_at,i.id),'[]'::jsonb)
 into v_items from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id;
 -- The PayPal capture reservation was released without a capture: the guest may approve again.
 v_retry := o.payment_method='paypal' and o.payment_status='pending' and o.status<>'cancelled'
   and exists(select 1 from public.checkout_attempts a where a.order_id=o.id and a.tenant_id=o.tenant_id
     and a.provider='paypal' and a.status='ready' and a.capture_started_at is null and a.capture_released_at is not null);
 return jsonb_build_object('orderNumber',public.customer_order_number(o),
  'status',o.status,'paymentStatus',o.payment_status,'paymentMethod',o.payment_method,'orderType',o.order_type,
  'totalCents',o.total_cents,'currency',v_currency,'estimatedReadyAt',o.estimated_ready_at,'items',v_items,
  'paymentRetryPossible',v_retry,'paymentOpen',public.customer_payment_open(o));
end $$;

create or replace function public.list_order_notifications_v1(p_tenant_id uuid,p_filter text default 'attention',p_limit integer default 50)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_limit integer := least(greatest(coalesce(p_limit,50),1),200); v_result jsonb; begin
 perform public.notification_actor_role(p_tenant_id,array['owner','admin','staff']::public.user_role[],'api');
 if p_filter is null or p_filter not in ('attention','failed','all') then raise exception 'invalid filter' using errcode='22023'; end if;
 select coalesce(jsonb_agg(r order by r->>'createdAt' desc),'[]'::jsonb) into v_result from (
  select jsonb_build_object('id',n.id,'orderId',n.order_id,'orderNumber',o.order_number::text,
   'event',n.event,'state',case when n.processed_at is not null and n.last_error is null then 'sent'
     when n.processed_at is not null then 'skipped' when n.failed_at is not null then 'failed'
     when n.attempts>0 then 'retrying' else 'pending' end,
   'attempts',n.attempts,'lastError',n.last_error,'createdAt',n.created_at,'lastAttemptAt',n.last_attempt_at,
   'nextAttemptAt',n.next_attempt_at,'failedAt',n.failed_at,'processedAt',n.processed_at) r
  from public.order_notification_outbox n
  join public.orders o on o.id=n.order_id and o.tenant_id=n.tenant_id
  where n.tenant_id=p_tenant_id
    and (p_filter='all' or (p_filter='failed' and n.failed_at is not null)
      or (p_filter='attention' and n.processed_at is null))
  order by n.created_at desc limit v_limit) x;
 return v_result;
end $$;

create or replace function public.get_order_notification_payload_v1(p_id uuid,p_dispatch_token uuid)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare n public.order_notification_outbox%rowtype; o public.orders%rowtype; t public.tenants%rowtype;
 s public.tenant_email_settings%rowtype; v_key text; v_template jsonb; v_items jsonb; begin
 select * into n from public.order_notification_outbox where id=p_id and dispatch_token=p_dispatch_token;
 if not found then return null; end if;
 select * into o from public.orders where id=n.order_id and tenant_id=n.tenant_id;
 if not found then return jsonb_build_object('event',n.event,'order',null); end if;
 select * into t from public.tenants where id=o.tenant_id;
 select * into s from public.tenant_email_settings where tenant_id=o.tenant_id;
 v_key := case when n.event='order_ready' then 'order_ready_'||o.order_type else n.event end;
 select jsonb_build_object('key',d.template_key,'subject',coalesce(x.subject,d.subject),'body',coalesce(x.body,d.body),
   'enabled',d.is_mandatory or coalesce(x.is_enabled,true))
 into v_template from public.notification_template_defaults d
 left join public.tenant_notification_templates x on x.tenant_id=o.tenant_id and x.template_key=d.template_key
 where d.template_key=v_key;
 select coalesce(jsonb_agg(jsonb_build_object('name',i.product_name,'quantity',i.quantity,'lineTotalCents',i.line_total_cents)
   order by i.created_at,i.id),'[]'::jsonb)
 into v_items from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id;
 return jsonb_build_object('event',n.event,'template',v_template,
  'order',jsonb_build_object('id',o.id,'orderNumber',o.order_number::text,'customerOrderNumber',public.customer_order_number(o),
   'customerName',o.customer_name,'customerEmail',o.customer_email,'orderType',o.order_type,'paymentMethod',o.payment_method,
   'totalCents',o.total_cents,'estimatedReadyAt',o.estimated_ready_at,'items',v_items),
  'tenant',jsonb_build_object('name',t.name,'currency',t.currency,'timezone',t.timezone,'phone',t.phone,'email',t.email,
   'address',nullif(concat_ws(', ',nullif(t.address_line1,''),nullif(concat_ws(' ',nullif(t.postal_code,''),nullif(t.city,'')),'')),'')),
  'email',jsonb_build_object('senderName',s.sender_name,'senderEmail',s.sender_email,'replyToEmail',s.reply_to_email,
   'brandName',s.brand_name,'restaurantEmail',s.primary_email,'emailDomain',s.email_domain,
   'domainStatus',s.domain_status,'ordersLocalPart',s.orders_local_part));
end $$;

-- Platform default texts: "Nr. 48213" instead of "#48213". Tenant overrides keep their own wording.
update public.notification_template_defaults
   set subject = replace(subject, '#{{order_number}}', 'Nr. {{order_number}}'),
       body = replace(body, '#{{order_number}}', 'Nr. {{order_number}}')
 where subject like '%#{{order_number}}%' or body like '%#{{order_number}}%';
