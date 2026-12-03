-- Loyalty stamp cards (docs/TREUEPROGRAMM.md): "buy 10 qualifying items, get the reward product once for free".
-- An industry-neutral module: its own loyalty_* tables point at products, customers, orders and order items; no core
-- table gets a new column.
-- * A card names the qualifying products, how many stamps a reward needs and the reward product. Owners and admins
--   create, edit and disable cards through one audited RPC (admin UI, API and AI use the same call).
-- * Stamps are never stored as a counter. They are counted from the customer account's completed orders (pickup
--   picked up, delivery delivered, not refunded) created since the card exists, one stamp per qualifying item; a
--   redeemed reward line earns none. Guest orders have no customer account and never collect stamps.
-- * A redemption is a reward line of an order, written by the order RPC only: the reward product at 0 € (chosen
--   options are charged as usual). It consumes the card's stamps while its order is neither cancelled nor refunded,
--   so a cancelled reward order gives the stamps back. The RPC locks the customer row first, so two orders of one
--   account never spend the same stamps.

-- ---------------------------------------------------------------------------------------------
-- Cards, qualifying products, redemptions
-- ---------------------------------------------------------------------------------------------
create table public.loyalty_stamp_cards (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 80),
  stamps_required integer not null check (stamps_required between 2 and 100),
  reward_product_id uuid not null,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, id),
  -- A product that is a reward cannot be deleted; the card names another reward first.
  constraint loyalty_stamp_cards_reward_product_fk foreign key (tenant_id, reward_product_id)
    references public.products(tenant_id, id)
);
create index loyalty_stamp_cards_tenant_idx on public.loyalty_stamp_cards(tenant_id, created_at);
comment on table public.loyalty_stamp_cards is
  'Stamp cards: stamps_required qualifying items in completed orders earn the reward product once for free.';

create table public.loyalty_stamp_card_products (
  tenant_id uuid not null,
  card_id uuid not null,
  product_id uuid not null,
  primary key (card_id, product_id),
  foreign key (tenant_id, card_id) references public.loyalty_stamp_cards(tenant_id, id) on delete cascade,
  foreign key (tenant_id, product_id) references public.products(tenant_id, id) on delete cascade
);
create index loyalty_stamp_card_products_product_idx on public.loyalty_stamp_card_products(tenant_id, product_id);
comment on table public.loyalty_stamp_card_products is 'Products whose items earn one stamp each on the card.';

create table public.loyalty_stamp_redemptions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  card_id uuid not null,
  customer_id uuid not null,
  order_id uuid not null,
  order_item_id uuid not null unique references public.order_items(id) on delete cascade,
  card_name text not null,
  stamps_used integer not null check (stamps_used > 0),
  created_at timestamptz not null default now(),
  -- One reward per card and order.
  unique (order_id, card_id),
  foreign key (tenant_id, card_id) references public.loyalty_stamp_cards(tenant_id, id),
  foreign key (tenant_id, customer_id) references public.customers(tenant_id, id) on delete cascade,
  foreign key (tenant_id, order_id) references public.orders(tenant_id, id) on delete cascade
);
create index loyalty_stamp_redemptions_customer_idx on public.loyalty_stamp_redemptions(tenant_id, customer_id, card_id);
comment on table public.loyalty_stamp_redemptions is
  'Reward lines: the order item that is a free reward and the stamps it consumed (while its order is not cancelled or refunded).';

-- Written by the RPCs below only. Members read cards; whoever may read an order sees which of its items are rewards.
alter table public.loyalty_stamp_cards enable row level security;
alter table public.loyalty_stamp_card_products enable row level security;
alter table public.loyalty_stamp_redemptions enable row level security;
revoke all on public.loyalty_stamp_cards, public.loyalty_stamp_card_products, public.loyalty_stamp_redemptions
  from public, anon, authenticated;
grant select on public.loyalty_stamp_cards, public.loyalty_stamp_card_products, public.loyalty_stamp_redemptions to authenticated;
create policy loyalty_stamp_cards_member_select on public.loyalty_stamp_cards for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff,kitchen}'));
create policy loyalty_stamp_card_products_member_select on public.loyalty_stamp_card_products for select to authenticated
  using (public.has_tenant_role(tenant_id, '{owner,admin,staff,kitchen}'));
create policy loyalty_stamp_redemptions_order_select on public.loyalty_stamp_redemptions for select to authenticated
  using (exists (select 1 from public.orders o where o.id = order_id and o.tenant_id = loyalty_stamp_redemptions.tenant_id));

-- ---------------------------------------------------------------------------------------------
-- Counting
-- ---------------------------------------------------------------------------------------------
create index orders_tenant_customer_created_idx on public.orders(tenant_id, customer_id, created_at)
  where customer_id is not null;
-- The customer's stamps on the card: qualifying items of completed orders since the card exists, minus the stamps
-- of rewards whose order is neither cancelled nor refunded. Negative when an earning order was cancelled after its
-- stamps were spent; the next stamps fill that gap first.
create function public.loyalty_card_stamps(p_card public.loyalty_stamp_cards, p_customer_id uuid) returns integer
language sql stable set search_path = public, pg_temp as $$
  select (coalesce((select sum(oi.quantity)
      from public.orders o
      join public.order_items oi on oi.order_id = o.id and oi.tenant_id = o.tenant_id
      join public.loyalty_stamp_card_products cp on cp.card_id = p_card.id and cp.product_id = oi.product_id
      where o.tenant_id = p_card.tenant_id and o.customer_id = p_customer_id and o.created_at >= p_card.created_at
        and (o.status = 'delivered' or (o.order_type = 'pickup' and o.status = 'picked_up'))
        and o.payment_status <> 'refunded'
        and not exists (select 1 from public.loyalty_stamp_redemptions r where r.order_item_id = oi.id)), 0)
    - coalesce((select sum(r.stamps_used)
      from public.loyalty_stamp_redemptions r
      join public.orders o on o.id = r.order_id and o.tenant_id = r.tenant_id
      where r.card_id = p_card.id and r.customer_id = p_customer_id
        and o.status <> 'cancelled' and o.payment_status <> 'refunded'), 0))::integer
$$;
revoke all on function public.loyalty_card_stamps(public.loyalty_stamp_cards, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Shop: the signed-in customer's cards
-- ---------------------------------------------------------------------------------------------
-- The tenant's active cards with the caller's stamps. Without a session (or before the first order) the stamps are
-- 0 and signedIn tells the shop to invite the customer to an account. A suspended tenant has no cards.
create function public.get_loyalty_status_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_customer uuid; begin
  if auth.uid() is not null then
    select id into v_customer from public.customers where tenant_id = p_tenant_id and auth_user_id = auth.uid();
  end if;
  return jsonb_build_object('signedIn', auth.uid() is not null, 'cards', coalesce((
    select jsonb_agg(jsonb_build_object('id', c.id, 'name', c.name, 'stampsRequired', c.stamps_required,
        'stamps', s.stamps,
        'rewardAvailable', s.stamps >= c.stamps_required and rp.is_available,
        'rewardProduct', jsonb_build_object('id', rp.id, 'name', rp.name, 'available', rp.is_available),
        'qualifyingProducts', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name) order by p.sort_order, p.name), '[]'::jsonb)
          from public.loyalty_stamp_card_products cp join public.products p on p.id = cp.product_id and p.tenant_id = cp.tenant_id
          where cp.card_id = c.id))
      order by c.created_at, c.id)
    from public.loyalty_stamp_cards c
    join public.tenants t on t.id = c.tenant_id and t.is_active
    join public.products rp on rp.id = c.reward_product_id and rp.tenant_id = c.tenant_id
    cross join lateral (select case when v_customer is null then 0
      else greatest(public.loyalty_card_stamps(c, v_customer), 0) end as stamps) s
    where c.tenant_id = p_tenant_id and c.is_active), '[]'::jsonb));
end $$;
revoke all on function public.get_loyalty_status_v1(uuid) from public;
grant execute on function public.get_loyalty_status_v1(uuid) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- Admin: cards (owners and admins; admin UI, API and AI use the same audited RPCs)
-- ---------------------------------------------------------------------------------------------
create function public.loyalty_card_snapshot(p_card_id uuid) returns jsonb
language sql stable set search_path = public, pg_temp as $$
  select jsonb_build_object('name', c.name, 'stampsRequired', c.stamps_required, 'rewardProductId', c.reward_product_id,
    'qualifyingProductIds', (select coalesce(jsonb_agg(cp.product_id order by cp.product_id), '[]'::jsonb)
      from public.loyalty_stamp_card_products cp where cp.card_id = c.id),
    'isActive', c.is_active)
  from public.loyalty_stamp_cards c where c.id = p_card_id
$$;
revoke all on function public.loyalty_card_snapshot(uuid) from public, anon, authenticated;

create function public.get_loyalty_cards_v1(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_tenant_id is null or not public.has_tenant_role(p_tenant_id, '{owner,admin}') then
    raise exception 'not authorized' using errcode = '42501';
  end if;
  return jsonb_build_object('canEdit', public.can_write_tenant(p_tenant_id, '{owner,admin}'), 'cards', coalesce((
    select jsonb_agg(public.loyalty_card_snapshot(c.id) || jsonb_build_object('id', c.id, 'createdAt', c.created_at,
        'redeemed', (select count(*) from public.loyalty_stamp_redemptions r join public.orders o on o.id = r.order_id
          where r.card_id = c.id and o.status <> 'cancelled' and o.payment_status <> 'refunded'))
      order by c.created_at, c.id)
    from public.loyalty_stamp_cards c where c.tenant_id = p_tenant_id), '[]'::jsonb));
end $$;
revoke all on function public.get_loyalty_cards_v1(uuid) from public, anon;
grant execute on function public.get_loyalty_cards_v1(uuid) to authenticated;

-- p_card: {"id": uuid|null, "name": text, "stampsRequired": 2..100, "rewardProductId": uuid,
-- "qualifyingProductIds": [uuid, ...] (1 to 50), "isActive": boolean}. Without id a new card is created; with id that
-- card is replaced. Cards are disabled, never deleted, so their rewards stay explainable. At most 5 active cards.
create function public.save_loyalty_card_v1(p_tenant_id uuid, p_card jsonb, p_source text default 'api') returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_role public.user_role; v_id uuid; v_name text; v_required integer; v_reward uuid; v_products uuid[]; v_active boolean;
  v_before jsonb; v_after jsonb; begin
  v_role := public.tenant_manager_role(p_tenant_id, auth.uid(), p_source);
  if p_card is null or jsonb_typeof(p_card) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_card) k
       where k not in ('id','name','stampsRequired','rewardProductId','qualifyingProductIds','isActive'))
     or jsonb_typeof(p_card -> 'name') is distinct from 'string'
     or jsonb_typeof(p_card -> 'stampsRequired') is distinct from 'number' or (p_card ->> 'stampsRequired') !~ '^\d{1,3}$'
     or jsonb_typeof(p_card -> 'rewardProductId') is distinct from 'string'
     or jsonb_typeof(p_card -> 'qualifyingProductIds') is distinct from 'array'
     or exists (select 1 from jsonb_array_elements(p_card -> 'qualifyingProductIds') x where jsonb_typeof(x) <> 'string')
     or jsonb_typeof(p_card -> 'isActive') is distinct from 'boolean'
     or coalesce(jsonb_typeof(p_card -> 'id'), 'null') not in ('null','string') then
    raise exception 'invalid stamp card' using errcode = '22023';
  end if;
  begin
    v_id := (p_card ->> 'id')::uuid;
    v_reward := (p_card ->> 'rewardProductId')::uuid;
    select coalesce(array_agg(distinct x::uuid), '{}') into v_products from jsonb_array_elements_text(p_card -> 'qualifyingProductIds') x;
  exception when invalid_text_representation then
    raise exception 'invalid stamp card' using errcode = '22023';
  end;
  v_name := btrim(p_card ->> 'name');
  v_required := (p_card ->> 'stampsRequired')::integer;
  v_active := (p_card ->> 'isActive')::boolean;
  if length(v_name) not between 1 and 80 or v_required not between 2 and 100
     or cardinality(v_products) not between 1 and 50 then
    raise exception 'invalid stamp card' using errcode = '22023';
  end if;
  if not exists (select 1 from public.products where tenant_id = p_tenant_id and id = v_reward)
     or (select count(*) from public.products where tenant_id = p_tenant_id and id = any(v_products)) <> cardinality(v_products) then
    raise exception 'unknown product' using errcode = '22023';
  end if;
  -- Serializes the card writes of a tenant (active-card limit).
  perform 1 from public.tenants where id = p_tenant_id for update;
  if v_id is not null then
    perform 1 from public.loyalty_stamp_cards where id = v_id and tenant_id = p_tenant_id for update;
    if not found then raise exception 'stamp card not found' using errcode = 'P0002'; end if;
    v_before := public.loyalty_card_snapshot(v_id);
    update public.loyalty_stamp_cards set name = v_name, stamps_required = v_required, reward_product_id = v_reward,
      is_active = v_active, updated_at = now() where id = v_id;
    delete from public.loyalty_stamp_card_products where card_id = v_id and product_id <> all(v_products);
  else
    insert into public.loyalty_stamp_cards(tenant_id, name, stamps_required, reward_product_id, is_active)
    values (p_tenant_id, v_name, v_required, v_reward, v_active) returning id into v_id;
  end if;
  insert into public.loyalty_stamp_card_products(tenant_id, card_id, product_id)
  select p_tenant_id, v_id, unnest(v_products) on conflict do nothing;
  if (select count(*) from public.loyalty_stamp_cards where tenant_id = p_tenant_id and is_active) > 5 then
    raise exception 'too many active stamp cards' using errcode = '23514';
  end if;
  v_after := public.loyalty_card_snapshot(v_id);
  if v_after is distinct from v_before then
    insert into public.tenant_admin_audit_events(tenant_id, actor_user_id, actor_role, source, action, target, previous, next)
    values (p_tenant_id, auth.uid(), v_role, p_source,
      case when v_before is null then 'loyalty_card.created' else 'loyalty_card.updated' end, v_id::text, v_before, v_after);
  end if;
  return public.get_loyalty_cards_v1(p_tenant_id) || jsonb_build_object('savedId', v_id);
end $$;
revoke all on function public.save_loyalty_card_v1(uuid, jsonb, text) from public, anon;
grant execute on function public.save_loyalty_card_v1(uuid, jsonb, text) to authenticated;

-- ---------------------------------------------------------------------------------------------
-- Order RPC: a line with "stamp_card_id" redeems that card's reward. Otherwise unchanged from 202610151438
-- (dev011 atomic delivery zones); the grants revoked by 202610100199 are kept by CREATE OR REPLACE.
-- Reward line rules: signed-in customer, active card of this tenant, the card's reward product, quantity 1, one
-- reward per card and order, enough stamps after locking the customer row. The product's base price is waived,
-- chosen options are charged. An online payment needs a total above 0 €.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_public_order_v1(p_tenant_id uuid, p_customer jsonb, p_order_type text, p_payment_method payment_method, p_notes text, p_delivery_address jsonb, p_items jsonb)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
 v_order_id uuid; v_customer_id uuid; v_customer_name text:=nullif(trim(coalesce(p_customer->>'name','')),''); v_customer_email text:=nullif(trim(coalesce(p_customer->>'email','')),''); v_customer_phone text:=nullif(trim(coalesce(p_customer->>'phone','')),''); v_subtotal integer:=0; v_delivery_fee integer:=0; v_delivery_settings record; v_delivery_zone record; v_postal_code text; v_line jsonb; v_product record; v_quantity integer; v_option_ids uuid[]; v_option_count integer; v_option_total integer; v_options_snapshot jsonb; v_unit_total integer; v_auth_user uuid:=auth.uid();
 v_card public.loyalty_stamp_cards; v_card_id uuid; v_redeemed uuid[]:='{}'; v_item_id uuid;
begin
 if not exists(select 1 from tenants where id=p_tenant_id and is_active=true) then raise exception 'Restaurant is not available'; end if;
 if not public.tenant_is_open(p_tenant_id,now()) then raise exception 'Restaurant is currently closed'; end if;
 if v_customer_name is null or v_customer_email is null or v_customer_phone is null then raise exception 'Name, email and phone are required'; end if;
 if p_order_type not in('pickup','delivery') then raise exception 'Invalid order type'; end if;
 if p_order_type='delivery' and (p_delivery_address is null or coalesce(p_delivery_address->>'address_line1','')='' or coalesce(p_delivery_address->>'postal_code','')='' or coalesce(p_delivery_address->>'city','')='') then raise exception 'Delivery address is required'; end if;
 if p_order_type='delivery' and p_payment_method='cash' and v_auth_user is null then raise exception 'Cash on delivery requires a customer account'; end if;
 if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)=0 then raise exception 'Cart is empty'; end if;
 if v_auth_user is not null then insert into customers(tenant_id,auth_user_id,name,email,phone,referral_code) values(p_tenant_id,v_auth_user,v_customer_name,v_customer_email,v_customer_phone,upper(substr(replace(gen_random_uuid()::text,'-',''),1,10))) on conflict(tenant_id,auth_user_id) where auth_user_id is not null do update set name=excluded.name,email=excluded.email,phone=excluded.phone,updated_at=now() returning id into v_customer_id; end if;
 insert into orders(tenant_id,customer_id,customer_name,customer_email,customer_phone,delivery_address,order_type,status,payment_method,payment_status,subtotal_cents,delivery_fee_cents,discount_cents,total_cents,notes) values(p_tenant_id,v_customer_id,v_customer_name,v_customer_email,v_customer_phone,case when p_order_type='delivery' then p_delivery_address else null end,p_order_type,'new',p_payment_method,'pending',0,0,0,0,nullif(trim(coalesce(p_notes,'')),'')) returning id into v_order_id;
 for v_line in select value from jsonb_array_elements(p_items) loop
  v_quantity:=greatest(1,least(99,coalesce((v_line->>'quantity')::integer,1)));
  select p.id,p.name,coalesce(p.selling_price_gross_cents,p.price_cents) unit_price into v_product from products p where p.id=(v_line->>'product_id')::uuid and p.tenant_id=p_tenant_id and p.is_available=true; if not found then raise exception 'A product is no longer available'; end if;
  v_card_id:=nullif(v_line->>'stamp_card_id','')::uuid;
  if v_card_id is not null then
   if v_customer_id is null then raise exception 'Loyalty rewards require a customer account' using errcode='22023',hint='loyalty_account_required'; end if;
   select c.* into v_card from loyalty_stamp_cards c where c.id=v_card_id and c.tenant_id=p_tenant_id and c.is_active and c.reward_product_id=v_product.id;
   if not found or coalesce((v_line->>'quantity')::integer,1)<>1 or v_card_id=any(v_redeemed) then raise exception 'Loyalty reward not available' using errcode='22023',hint='loyalty_reward_unavailable'; end if;
   -- Every redemption of this account waits here until the other order commits, then counts again.
   perform 1 from customers where id=v_customer_id for update;
   if public.loyalty_card_stamps(v_card,v_customer_id)<v_card.stamps_required then raise exception 'Loyalty reward not available' using errcode='22023',hint='loyalty_reward_unavailable'; end if;
   v_redeemed:=v_redeemed||v_card_id; v_product.unit_price:=0;
  end if;
  select coalesce(array_agg(value::uuid),array[]::uuid[]) into v_option_ids from jsonb_array_elements_text(coalesce(v_line->'option_ids','[]'::jsonb));
  select count(*),coalesce(sum(priced.charge_cents),0),coalesce(jsonb_agg(jsonb_build_object('id',priced.id,'name',priced.name,'group_id',priced.group_id,'price_delta_cents',priced.charge_cents) order by priced.group_sort,priced.selection_pos,priced.item_sort,priced.name),'[]'::jsonb) into v_option_count,v_option_total,v_options_snapshot from (select i.id,i.name,i.group_id,i.sort_order item_sort,g.sort_order group_sort,sel_id.selection_pos,case when sel.group_position<=coalesce(g.free_selection_count,0) then 0 when not coalesce(g.charge_additional_from_product,true) then 0 when i.linked_product_id is not null then coalesce(lp.selling_price_gross_cents,lp.price_cents,i.price_delta_cents) else i.price_delta_cents end charge_cents from unnest(v_option_ids) with ordinality sel_id(id,selection_pos) join product_option_group_items i on i.id=sel_id.id and i.tenant_id=p_tenant_id and i.is_active=true join product_option_groups g on g.id=i.group_id and g.tenant_id=p_tenant_id and g.is_active=true join product_option_group_products gp on gp.group_id=g.id and gp.tenant_id=p_tenant_id and gp.product_id=v_product.id left join products lp on lp.id=i.linked_product_id and lp.tenant_id=p_tenant_id cross join lateral (select count(*)::integer group_position from unnest(v_option_ids) with ordinality prior(id,pos) join product_option_group_items pi on pi.id=prior.id where pi.group_id=i.group_id and prior.pos<=sel_id.selection_pos) sel) priced;
  if v_option_count<>coalesce(array_length(v_option_ids,1),0) then raise exception 'Invalid product option'; end if;
  if exists(select 1 from product_option_group_products gp join product_option_groups g on g.id=gp.group_id where gp.tenant_id=p_tenant_id and gp.product_id=v_product.id and g.is_active=true and ((select count(*) from product_option_group_items i where i.group_id=g.id and i.id=any(v_option_ids))<case when g.is_required then greatest(1,g.min_selections) else g.min_selections end or (g.max_selections is not null and (select count(*) from product_option_group_items i where i.group_id=g.id and i.id=any(v_option_ids))>g.max_selections))) then raise exception 'Product option requirements are not satisfied'; end if;
  v_unit_total:=v_product.unit_price+v_option_total; v_subtotal:=v_subtotal+(v_unit_total*v_quantity);
  insert into order_items(tenant_id,order_id,product_id,product_name,unit_price_cents,quantity,options,line_total_cents,preparation_note) values(p_tenant_id,v_order_id,v_product.id,v_product.name,v_unit_total,v_quantity,v_options_snapshot,v_unit_total*v_quantity,nullif(trim(coalesce(v_line->>'preparation_note','')),'')) returning id into v_item_id;
  if v_card_id is not null then
   insert into loyalty_stamp_redemptions(tenant_id,card_id,customer_id,order_id,order_item_id,card_name,stamps_used) values(p_tenant_id,v_card.id,v_customer_id,v_order_id,v_item_id,v_card.name,v_card.stamps_required);
  end if;
 end loop;
 if p_order_type='delivery' then
  select * into v_delivery_settings from tenant_delivery_settings where tenant_id=p_tenant_id;
  if not found or not v_delivery_settings.is_enabled then raise exception 'Delivery is currently unavailable'; end if;
  v_postal_code:=public.normalize_postal_code(p_delivery_address->>'postal_code');
  select z.* into v_delivery_zone from tenant_delivery_zones z join tenant_delivery_zone_postal_codes zp on zp.zone_id=z.id and zp.tenant_id=z.tenant_id where z.tenant_id=p_tenant_id and z.is_active=true and public.normalize_postal_code(zp.postal_code)=v_postal_code limit 1;
  if not found then raise exception 'Delivery address is outside the delivery area'; end if;
  if v_subtotal<v_delivery_zone.minimum_order_cents then raise exception 'Minimum order value for delivery is not reached'; end if;
  v_delivery_fee:=v_delivery_zone.delivery_fee_cents;
 end if;
 if p_payment_method in ('stripe','paypal') and v_subtotal+v_delivery_fee<=0 then raise exception 'Online payment needs an order total above zero' using errcode='22023',hint='zero_total_online_payment'; end if;
 update orders set subtotal_cents=v_subtotal,delivery_fee_cents=v_delivery_fee,total_cents=v_subtotal+v_delivery_fee,updated_at=now() where id=v_order_id;
 return v_order_id;
end;$function$;

-- ---------------------------------------------------------------------------------------------
-- Customer order list: same as 202610171001 (order numbers), each item also says whether it is a reward (card name).
-- ---------------------------------------------------------------------------------------------
create or replace function public.list_customer_orders_v1(p_tenant_id uuid) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',o.id,'order_number',public.customer_order_number(o),'status',o.status,
   'order_type',o.order_type,'total_cents',o.total_cents,'created_at',o.created_at,'estimated_ready_at',o.estimated_ready_at,
   'payment_method',o.payment_method,'payment_open',public.customer_payment_open(o),'order_items',(select coalesce(jsonb_agg(jsonb_build_object('id',i.id,'order_id',i.order_id,
     'product_id',i.product_id,'product_name',i.product_name,'quantity',i.quantity,'options',i.options,'unit_price_cents',i.unit_price_cents,
     'line_total_cents',i.line_total_cents,'preparation_note',i.preparation_note,
     'loyalty_reward',(select r.card_name from public.loyalty_stamp_redemptions r where r.order_item_id=i.id)) order by i.created_at,i.id),'[]'::jsonb)
     from public.order_items i where i.order_id=o.id and i.tenant_id=o.tenant_id)) order by o.created_at desc, o.id),'[]'::jsonb)
 from public.orders o join public.customers c on c.id=o.customer_id and c.tenant_id=o.tenant_id
 where o.tenant_id=p_tenant_id and c.auth_user_id=auth.uid()
$$;
