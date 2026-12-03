-- The carts of the golden test and the capture. Loaded before the price_cart migration.
-- pc.cases: one public order per row with its expected outcome before the migration ('ok:<total cents>' or
-- 'err:<hint, message or SQLSTATE>'). quote_expect overrides what the quote must answer where it differs from the
-- order on purpose (the quote does not know the order's city or a customer row the order creates).
-- Payment: a customer pays cash unless stated; a guest of tenant A pays with Stripe (connected there), since guests
-- cannot pay cash after 202611091001. Guest cases of the other tenants keep cash: they are refused (tenant, opening
-- hours) before the payment method matters, and Stripe is not connected there. pay_guest_cash and d_guest_cash place
-- guest cash on purpose: the old RPC accepts it at pickup and refuses it at delivery, the new one refuses both.
-- pc.run(phase) places every order of pc.cases through the RPC of that phase, records what a customer, the
-- kitchen and the accounting see (answer, order, lines, snapshot, redemptions, VAT, checkout token, customer row) and
-- rolls the order back, so every case starts from the same data:
--   before:   create_public_order_secure_v1 before the migration (the reference),
--   after_v1: create_public_order_secure_v1 after it (now a wrapper of v2),
--   after_v2: create_public_order_secure_v2 with an empty context,
--   quote:    quote_cart_v1 with the order's type and postal code.
\set ON_ERROR_STOP on

create table pc.cases(n serial primary key, name text unique not null, expect text not null, uid uuid, tenant uuid not null,
  customer jsonb not null, order_type text not null, payment text not null, notes text, address jsonb, items jsonb, quote_expect text);
create table pc.results(phase text not null, name text not null, result jsonb not null, primary key (phase, name));
grant select on pc.cases to anon, authenticated;
grant select, insert on pc.results to anon, authenticated;

-- A cart line: product code, option codes in the order chosen, quantity (null: not sent), further keys.
create function pc.l(p_product text, p_options text[] default '{}', p_quantity integer default null, p_extra jsonb default '{}') returns jsonb
language sql immutable as $$
  select jsonb_build_object('product_id', pc.p(p_product), 'option_ids', coalesce((select jsonb_agg(pc.i(o) order by n)
      from unnest(p_options) with ordinality x(o, n)), '[]'::jsonb))
    || case when p_quantity is null then '{}'::jsonb else jsonb_build_object('quantity', p_quantity) end || p_extra $$;
-- component_options of a menu line: one comma-separated list of option codes per chosen slot option.
create function pc.comp(variadic p_lists text[]) returns jsonb language sql immutable as $$
  select jsonb_build_object('component_options', jsonb_agg(case when l = '' then '[]'::jsonb
    else (select jsonb_agg(pc.i(o) order by m) from unnest(string_to_array(l, ',')) with ordinality y(o, m)) end order by n))
  from unnest(p_lists) with ordinality x(l, n) $$;
create function pc.addr(p_postal text, p_city text default 'Berlin') returns jsonb language sql immutable as $$
  select jsonb_strip_nulls(jsonb_build_object('address_line1', 'Weg 1', 'postal_code', p_postal, 'city', p_city)) $$;
create function pc.add(p_name text, p_expect text, p_items jsonb, p_uid uuid default null, p_tenant uuid default pc.t('a'),
  p_order_type text default 'pickup', p_payment text default null, p_address jsonb default null,
  p_customer jsonb default '{"name":"Gast","email":"gast@example.invalid","phone":"0"}', p_notes text default null,
  p_quote_expect text default null) returns void language sql as $$
  insert into pc.cases(name, expect, uid, tenant, customer, order_type, payment, notes, address, items, quote_expect)
  values (p_name, p_expect, p_uid, p_tenant, p_customer, p_order_type,
    coalesce(p_payment, case when p_uid is null and p_tenant = pc.t('a') then 'stripe' else 'cash' end), p_notes, p_address, p_items, p_quote_expect) $$;

-- Products and options (tenant A, guest, pickup, Stripe unless stated).
select pc.add('k_sauce','ok:750',jsonb_build_array(pc.l('01',array['0101'])));
select pc.add('k_two_sauces','ok:800',jsonb_build_array(pc.l('01',array['0101','0102'])));
select pc.add('k_two_sauces_reversed','ok:800',jsonb_build_array(pc.l('01',array['0102','0101'])));
select pc.add('k_no_sauce','err:option_too_few',jsonb_build_array(pc.l('01')));
select pc.add('k_too_many_extras','err:option_too_many',jsonb_build_array(pc.l('01',array['0101','0201','0202','0202','0203'])));
select pc.add('k_same_sauce_twice','err:option_option_quantity',jsonb_build_array(pc.l('01',array['0101','0101'])));
select pc.add('k_extras','ok:1450',jsonb_build_array(pc.l('01',array['0101','0201','0202','0202'])));
select pc.add('k_extra_fleisch_three','err:option_option_quantity',jsonb_build_array(pc.l('01',array['0101','0202','0202','0202'])));
select pc.add('k_negative_option','ok:780',jsonb_build_array(pc.l('01',array['0101','0203','0205'])));
select pc.add('k_price_override','ok:900',jsonb_build_array(pc.l('01',array['0101','0301'])));
select pc.add('k_group_not_charged','ok:750',jsonb_build_array(pc.l('01',array['0101','0601'])));
select pc.add('k_inactive_group','err:option_unknown',jsonb_build_array(pc.l('01',array['0101','0501'])));
select pc.add('k_foreign_option','err:option_unknown',jsonb_build_array(pc.l('01',array['0101','5101'])));
select pc.add('k_option_not_uuid','err:22P02',jsonb_build_array(pc.l('01') || '{"option_ids":["nope"]}'));
select pc.add('k_option_ids_scalar','err:22023',jsonb_build_array(pc.l('01') || '{"option_ids":"nope"}'));
select pc.add('k_components_on_plain','err:option_component_mismatch',jsonb_build_array(pc.l('01',array['0101'],null,'{"component_options":[[]]}')));
select pc.add('k_components_empty','ok:750',jsonb_build_array(pc.l('01',array['0101'],null,'{"component_options":[]}')));
select pc.add('k_components_null','ok:750',jsonb_build_array(pc.l('01',array['0101'],null,'{"component_options":null}')));
select pc.add('q_three','ok:2250',jsonb_build_array(pc.l('01',array['0101'],3)));
select pc.add('q_zero','ok:750',jsonb_build_array(pc.l('01',array['0101'],0)));
select pc.add('q_over_limit','ok:74250',jsonb_build_array(pc.l('01',array['0101'],150)));
select pc.add('q_negative','ok:750',jsonb_build_array(pc.l('01',array['0101'],-5)));
select pc.add('q_text','err:22P02',jsonb_build_array(pc.l('01',array['0101']) || '{"quantity":"drei"}'));
select pc.add('q_numeric_string','ok:1500',jsonb_build_array(pc.l('01',array['0101']) || '{"quantity":"2"}'));
select pc.add('pide_large','ok:1150',jsonb_build_array(pc.l('02',array['0402'])));
select pc.add('pide_no_size','err:option_too_few',jsonb_build_array(pc.l('02')));
select pc.add('pide_two_with_cheese','ok:2100',jsonb_build_array(pc.l('02',array['0401','0201'],2)));
select pc.add('note_trimmed','ok:750',jsonb_build_array(pc.l('01',array['0101'],null,'{"preparation_note":"  gut durch  "}')));
select pc.add('note_blank','ok:750',jsonb_build_array(pc.l('01',array['0101'],null,'{"preparation_note":"   "}')));
select pc.add('mixed_rates','ok:2750',jsonb_build_array(pc.l('01',array['0101','0102'],2),pc.l('03',array[]::text[],3),pc.l('04'),pc.l('12')));
select pc.add('sold_out','err:A product is no longer available',jsonb_build_array(pc.l('09')));
select pc.add('not_available','err:A product is no longer available',jsonb_build_array(pc.l('10')));
select pc.add('foreign_product','err:A product is no longer available',jsonb_build_array(pc.l('51')));
select pc.add('unknown_product','err:A product is no longer available',jsonb_build_array(jsonb_build_object('product_id',gen_random_uuid())));
select pc.add('product_not_uuid','err:22P02',jsonb_build_array('{"product_id":"abc"}'::jsonb));
select pc.add('product_missing','err:A product is no longer available',jsonb_build_array('{"quantity":1}'::jsonb));
select pc.add('scalar_line','err:A product is no longer available','[5]'::jsonb);
select pc.add('second_line_unavailable','err:A product is no longer available',jsonb_build_array(pc.l('01',array['0101']),pc.l('09')));
select pc.add('first_of_two_faults','err:A product is no longer available',jsonb_build_array(pc.l('09'),pc.l('01')));
select pc.add('unit_below_zero','err:23514',jsonb_build_array(pc.l('14',array['0701'])));
-- The order's check of order_items refuses the negative line first; the quote writes no line and names the second one.
select pc.add('unit_below_zero_then_unavailable','err:23514',jsonb_build_array(pc.l('14',array['0701']),pc.l('09')),p_quote_expect=>'err:product_unavailable');
select pc.add('roll','ok:50',jsonb_build_array(pc.l('14')));
select pc.add('allergen_missing','err:allergen information missing: Mystery',jsonb_build_array(pc.l('11')));
select pc.add('allergen_missing_mixed','err:allergen information missing: Mystery',jsonb_build_array(pc.l('01',array['0101']),pc.l('11')));

-- Menus.
select pc.add('m_basic','ok:1150',jsonb_build_array(pc.l('20',array['1101','1201'],null,pc.comp('0101',''))));
select pc.add('m_surcharges','ok:2000',jsonb_build_array(pc.l('20',array['1102','1202','1302','1302'],null,pc.comp('0402','','',''))));
select pc.add('m_slot_too_many','err:option_too_many',jsonb_build_array(pc.l('20',array['1102','1202','1301','1302','1302'],null,pc.comp('0402','','','',''))));
select pc.add('m_component_missing_option','err:option_too_few',jsonb_build_array(pc.l('20',array['1101','1201'],null,pc.comp('',''))));
select pc.add('m_without_components','err:option_too_few',jsonb_build_array(pc.l('20',array['1101','1201'])));
select pc.add('m_component_count','err:option_component_mismatch',jsonb_build_array(pc.l('20',array['1101','1201'],null,pc.comp('0101'))));
select pc.add('m_component_not_uuid','err:option_unknown',jsonb_build_array(pc.l('20',array['1101','1201'],null,'{"component_options":[["xx"],[]]}')));
select pc.add('m_missing_slot','err:option_too_few',jsonb_build_array(pc.l('20',array['1101'],null,pc.comp('0101'))));
select pc.add('m_foreign_slot_option','err:option_unknown',jsonb_build_array(pc.l('20',array['1101','1201','5101'],null,pc.comp('0101','',''))));
select pc.add('m_option_on_drink','err:option_unknown',jsonb_build_array(pc.l('20',array['1101','1201'],null,pc.comp('0101','0101'))));
select pc.add('m_two','ok:2300',jsonb_build_array(pc.l('20',array['1101','1201'],2,pc.comp('0101',''))));
select pc.add('m_free_component','ok:500',jsonb_build_array(pc.l('22',array['2101','2201'])));
select pc.add('m_with_drink_line','ok:1400',jsonb_build_array(pc.l('20',array['1101','1201'],null,pc.comp('0101','')),pc.l('03')));

-- Loyalty rewards.
select pc.add('l_guest','err:loyalty_account_required',jsonb_build_array(pc.l('03',array[]::text[],null,jsonb_build_object('stamp_card_id',pc.k('01')))));
select pc.add('l_reward','ok:750',jsonb_build_array(pc.l('01',array['0101']),pc.l('03',array[]::text[],null,jsonb_build_object('stamp_card_id',pc.k('01')))),pc.u('01'));
select pc.add('l_reward_quantity_two','err:loyalty_reward_unavailable',jsonb_build_array(pc.l('03',array[]::text[],2,jsonb_build_object('stamp_card_id',pc.k('01')))),pc.u('01'));
select pc.add('l_reward_twice','err:loyalty_reward_unavailable',jsonb_build_array(pc.l('03',array[]::text[],null,jsonb_build_object('stamp_card_id',pc.k('01'))),pc.l('03',array[]::text[],null,jsonb_build_object('stamp_card_id',pc.k('01')))),pc.u('01'));
select pc.add('l_wrong_product','err:loyalty_reward_unavailable',jsonb_build_array(pc.l('04',array[]::text[],null,jsonb_build_object('stamp_card_id',pc.k('01')))),pc.u('01'));
select pc.add('l_inactive_card','err:loyalty_reward_unavailable',jsonb_build_array(pc.l('02',array['0401'],null,jsonb_build_object('stamp_card_id',pc.k('02')))),pc.u('01'));
select pc.add('l_no_stamps','err:loyalty_reward_unavailable',jsonb_build_array(pc.l('03',array[]::text[],null,jsonb_build_object('stamp_card_id',pc.k('01')))),pc.u('02'));
-- The order creates U3's customer row; the quote has none and answers like for a guest.
select pc.add('l_new_account','err:loyalty_reward_unavailable',jsonb_build_array(pc.l('03',array[]::text[],null,jsonb_build_object('stamp_card_id',pc.k('01')))),pc.u('03'),
  p_quote_expect=>'err:loyalty_account_required');
select pc.add('l_zero_total_stripe','err:zero_total_online_payment',jsonb_build_array(pc.l('13',array[]::text[],null,jsonb_build_object('stamp_card_id',pc.k('03')))),pc.u('01'),p_payment=>'stripe');
select pc.add('l_zero_total_cash','ok:0',jsonb_build_array(pc.l('13',array[]::text[],null,jsonb_build_object('stamp_card_id',pc.k('03')))),pc.u('01'));
select pc.add('l_zero_goods_delivery_stripe','ok:590',jsonb_build_array(pc.l('13',array[]::text[],null,jsonb_build_object('stamp_card_id',pc.k('03')))),pc.u('01'),
  p_order_type=>'delivery',p_payment=>'stripe',p_address=>pc.addr('20095'));
select pc.add('l_empty_card_id','ok:750',jsonb_build_array(pc.l('01',array['0101'],null,'{"stamp_card_id":""}')));
select pc.add('l_card_not_uuid','err:22P02',jsonb_build_array(pc.l('01',array['0101'],null,'{"stamp_card_id":"x"}')));
select pc.add('l_two_cards','ok:0',jsonb_build_array(pc.l('03',array[]::text[],null,jsonb_build_object('stamp_card_id',pc.k('01'))),pc.l('13',array[]::text[],null,jsonb_build_object('stamp_card_id',pc.k('03')))),pc.u('01'));

-- Delivery (a guest pays online, a customer may pay cash).
select pc.add('d_zone_fee','ok:1750',jsonb_build_array(pc.l('01',array['0101'],2)),pc.u('01'),p_order_type=>'delivery',p_address=>pc.addr('10115'));
select pc.add('d_minimum','err:Minimum order value for delivery is not reached',jsonb_build_array(pc.l('01',array['0101'])),pc.u('01'),p_order_type=>'delivery',p_address=>pc.addr('10115'));
select pc.add('d_outside','err:Delivery address is outside the delivery area',jsonb_build_array(pc.l('01',array['0101'])),pc.u('01'),p_order_type=>'delivery',p_address=>pc.addr('99999'));
select pc.add('d_inactive_zone','err:Delivery address is outside the delivery area',jsonb_build_array(pc.l('01',array['0101'])),pc.u('01'),p_order_type=>'delivery',p_address=>pc.addr('10117'));
select pc.add('d_postal_normalized','ok:1750',jsonb_build_array(pc.l('01',array['0101'],2)),pc.u('01'),p_order_type=>'delivery',p_address=>pc.addr('  ab   12 '));
select pc.add('d_postal_blank','err:Delivery address is outside the delivery area',jsonb_build_array(pc.l('01',array['0101'])),pc.u('01'),p_order_type=>'delivery',p_address=>pc.addr('   '));
select pc.add('d_free_zone','ok:750',jsonb_build_array(pc.l('01',array['0101'])),pc.u('01'),p_order_type=>'delivery',p_address=>pc.addr('10119'));
select pc.add('d_guest_stripe','ok:1340',jsonb_build_array(pc.l('01',array['0101'])),p_order_type=>'delivery',p_payment=>'stripe',p_address=>pc.addr('20095'));
select pc.add('d_no_address','err:Delivery address is required',jsonb_build_array(pc.l('01',array['0101'])),pc.u('01'),p_order_type=>'delivery');
select pc.add('d_no_city','err:Delivery address is required',jsonb_build_array(pc.l('01',array['0101'])),pc.u('01'),p_order_type=>'delivery',p_address=>pc.addr('10119',null),
  p_quote_expect=>'ok:750');
select pc.add('d_guest_cash','err:Cash on delivery requires a customer account',jsonb_build_array(pc.l('01',array['0101'])),p_order_type=>'delivery',p_payment=>'cash',
  p_address=>pc.addr('10119'));
select pc.add('d_no_settings','err:Delivery is currently unavailable',jsonb_build_array(pc.l('51')),pc.u('01'),pc.t('b'),'delivery',p_address=>pc.addr('10115'));
select pc.add('d_switched_off','err:Delivery is currently unavailable',jsonb_build_array(pc.l('81')),pc.u('01'),pc.t('e'),'delivery',p_address=>pc.addr('10115'));
select pc.add('d_line_before_zone','err:A product is no longer available',jsonb_build_array(pc.l('09')),pc.u('01'),p_order_type=>'delivery',p_address=>pc.addr('99999'));
select pc.add('d_menus','ok:2550',jsonb_build_array(pc.l('20',array['1101','1201'],2,pc.comp('0101',''))),pc.u('01'),p_order_type=>'delivery',p_address=>pc.addr('10115'));
select pc.add('d_mixed_rates_fee','ok:1940',jsonb_build_array(pc.l('01',array['0101','0201']),pc.l('03',array[]::text[],2)),pc.u('01'),p_order_type=>'delivery',p_address=>pc.addr('20095'));

-- Payment, tenant, customer, cart.
select pc.add('pay_paypal_not_connected','err:payment method not available: paypal',jsonb_build_array(pc.l('01',array['0101'])),p_payment=>'paypal');
select pc.add('pay_stripe','ok:750',jsonb_build_array(pc.l('01',array['0101'])),p_payment=>'stripe');
select pc.add('pay_guest_cash','ok:750',jsonb_build_array(pc.l('01',array['0101'])),p_payment=>'cash');
select pc.add('t_inactive','err:Restaurant is not available',jsonb_build_array(pc.l('61')),p_tenant=>pc.t('c'));
select pc.add('t_unknown','err:Restaurant is not available',jsonb_build_array(pc.l('01')),p_tenant=>gen_random_uuid());
select pc.add('t_closed','err:Restaurant is currently closed',jsonb_build_array(pc.l('71')),p_tenant=>pc.t('d'));
-- The order checks opening hours and the address before the cart; the quote checks neither, so it names the empty cart.
select pc.add('t_closed_empty_cart','err:Restaurant is currently closed','[]'::jsonb,p_tenant=>pc.t('d'),p_quote_expect=>'err:cart_empty');
select pc.add('c_no_email','err:Name, email and phone are required',jsonb_build_array(pc.l('01',array['0101'])),p_customer=>'{"name":"Gast","phone":"0"}');
select pc.add('c_blank_name','err:Name, email and phone are required',jsonb_build_array(pc.l('01',array['0101'])),p_customer=>'{"name":"  ","email":"g@example.invalid","phone":"0"}');
select pc.add('type_invalid','err:Invalid order type',jsonb_build_array(pc.l('01',array['0101'])),p_order_type=>'dinein');
select pc.add('cart_empty','err:Cart is empty','[]'::jsonb);
select pc.add('cart_json_null','err:Cart is empty','null'::jsonb);
select pc.add('cart_object','err:Cart is empty','{}'::jsonb);
select pc.add('address_before_cart','err:Delivery address is required','[]'::jsonb,pc.u('01'),p_order_type=>'delivery',p_quote_expect=>'err:cart_empty');
-- An intended difference: v1 placed an order without lines for p_items null; price_cart refuses it. Placed by a
-- customer paying cash, so that the cart is what the new RPC refuses (a guest's cash is refused before the cart).
select pc.add('cart_sql_null','ok:0',null,pc.u('02'),p_quote_expect=>'err:cart_empty');
select pc.add('notes_trimmed','ok:750',jsonb_build_array(pc.l('01',array['0101'])),p_notes=>'  Bitte klingeln  ');
select pc.add('u1_new_name','ok:750',jsonb_build_array(pc.l('01',array['0101'])),pc.u('01'),p_customer=>'{"name":"Neuer Name","email":"u1@example.invalid","phone":"0111"}');
select pc.add('u3_first_order','ok:750',jsonb_build_array(pc.l('01',array['0101'])),pc.u('03'));
select pc.add('u2_stripe_delivery','ok:1940',jsonb_build_array(pc.l('01',array['0101','0201']),pc.l('03',array[]::text[],2)),pc.u('02'),p_order_type=>'delivery',p_payment=>'stripe',p_address=>pc.addr('20095'));

-- ---------------------------------------------------------------------------------------------
-- Capture
-- ---------------------------------------------------------------------------------------------
-- What an order shows everywhere: the order row, its lines (as a set; their order is created_at, id), the
-- redemption per line, the VAT breakdown and the checkout tokens. Runs as the owner (RLS hides orders from a guest).
create function pc.order_state(p_order uuid) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'order', (select jsonb_build_object('tenant', o.tenant_id, 'hasCustomer', o.customer_id is not null, 'name', o.customer_name,
        'email', o.customer_email, 'phone', o.customer_phone, 'address', o.delivery_address, 'type', o.order_type, 'status', o.status,
        'payment', o.payment_method, 'paymentStatus', o.payment_status, 'subtotal', o.subtotal_cents, 'fee', o.delivery_fee_cents,
        'discount', o.discount_cents, 'total', o.total_cents, 'notes', o.notes)
      from public.orders o where o.id = p_order),
    'items', (select coalesce(jsonb_agg(x order by x::text), '[]'::jsonb) from (
      select jsonb_build_object('product', i.product_id, 'name', i.product_name, 'unit', i.unit_price_cents, 'quantity', i.quantity,
        'options', i.options, 'line', i.line_total_cents, 'note', i.preparation_note, 'rate', i.tax_rate,
        'redemption', (select jsonb_build_object('card', r.card_id, 'cardName', r.card_name, 'stamps', r.stamps_used,
          'customer', r.customer_id = o.customer_id) from public.loyalty_stamp_redemptions r where r.order_item_id = i.id)) x
      from public.order_items i join public.orders o on o.id = i.order_id where i.order_id = p_order) s),
    'vat', public.order_vat_breakdown(p_order),
    'tokens', (select count(*) from public.checkout_capabilities c where c.order_id = p_order))
$$;
create function pc.customer_row(p_tenant uuid, p_uid uuid) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('name', c.name, 'email', c.email, 'phone', c.phone)
  from public.customers c where c.tenant_id = p_tenant and c.auth_user_id = p_uid $$;
create function pc.order_counts() returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('orders', (select count(*) from orders), 'items', (select count(*) from order_items),
    'customers', (select count(*) from customers), 'redemptions', (select count(*) from loyalty_stamp_redemptions),
    'tokens', (select count(*) from checkout_capabilities)) $$;
grant execute on all functions in schema pc to anon, authenticated, service_role;

create function pc.run_case(p_phase text, c pc.cases) returns jsonb language plpgsql as $$
declare v_res jsonb; v_out jsonb; v_state text; v_msg text; v_hint text; v_order uuid;
begin
  begin
    if p_phase = 'quote' then
      v_res := public.quote_cart_v1(c.tenant, jsonb_strip_nulls(jsonb_build_object('orderType', c.order_type,
        'postalCode', case when c.order_type = 'delivery' then c.address ->> 'postal_code' end)), c.items);
      v_out := jsonb_build_object('ok', true, 'quote', v_res);
    else
      if p_phase = 'after_v2' then
        v_res := public.create_public_order_secure_v2(c.tenant, c.customer, c.order_type, c.payment::public.payment_method, c.notes, c.address, c.items, '{}'::jsonb);
      else
        v_res := public.create_public_order_secure_v1(c.tenant, c.customer, c.order_type, c.payment::public.payment_method, c.notes, c.address, c.items);
      end if;
      v_order := (v_res ->> 'orderId')::uuid;
      v_out := jsonb_build_object('ok', true, 'answer', jsonb_build_object('keys', (select jsonb_agg(k order by k) from jsonb_object_keys(v_res - 'deliveryFeeCents') k),
          'orderNumber', v_res ->> 'orderNumber' is not null, 'checkoutToken', v_res ->> 'checkoutToken' is not null,
          'totalCents', v_res -> 'totalCents', 'deliveryFeeCents', v_res -> 'deliveryFeeCents', 'vatBreakdown', v_res -> 'vatBreakdown'),
        'state', pc.order_state(v_order), 'customerRow', pc.customer_row(c.tenant, c.uid));
    end if;
    raise exception using errcode = 'PC000', message = 'roll back the case';
  exception
    when sqlstate 'PC000' then null;
    when others then
      get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text, v_hint = pg_exception_hint;
      v_out := jsonb_build_object('ok', false, 'sqlstate', v_state, 'message', v_msg, 'hint', nullif(v_hint, ''));
  end;
  return v_out;
end $$;

-- Every case as its caller: a guest as anon, a customer as authenticated with that user's claims.
create function pc.run(p_phase text) returns void language plpgsql as $$
declare c pc.cases;
begin
  for c in select * from pc.cases order by n loop
    perform set_config('request.jwt.claim.sub', coalesce(c.uid::text, ''), false);
    perform set_config('request.jwt.claims', case when c.uid is null then '' else json_build_object('sub', c.uid, 'role', 'authenticated')::text end, false);
    execute format('set role %I', case when c.uid is null then 'anon' else 'authenticated' end);
    insert into pc.results values (p_phase, c.name, pc.run_case(p_phase, c));
    reset role;
  end loop;
  perform set_config('request.jwt.claim.sub', '', false);
  perform set_config('request.jwt.claims', '', false);
end $$;

-- An outcome against an expectation: 'ok:<total>' (order total or quote total) or 'err:<x>' with x the hint, the
-- message, the SQLSTATE or (quote) the error code.
create function pc.matches(p_result jsonb, p_expect text) returns boolean language sql immutable as $$
  select case
    when p_expect like 'ok:%' then (p_result ->> 'ok')::boolean and coalesce(p_result -> 'state' -> 'order' ->> 'total',
      case when (p_result -> 'quote' ->> 'ok')::boolean then p_result -> 'quote' ->> 'totalCents' end) = substr(p_expect, 4)
    else substr(p_expect, 5) in (coalesce(p_result ->> 'hint', '-'), coalesce(p_result ->> 'message', '-'), coalesce(p_result ->> 'sqlstate', '-'),
      coalesce(p_result -> 'quote' -> 'error' ->> 'code', '-'))
  end $$;
grant execute on all functions in schema pc to anon, authenticated, service_role;
