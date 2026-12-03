-- Usta in Angebote/Rabatte, Treueprogramm und Liefergebiet (Stufe 4) fixtures. Synthetic data only; disposable,
-- networkless DB. Ids: c5d00000-….
-- A: owner, admin, kitchen; Usta on (orders for the kitchen); the three areas are switched on by the operator in the checks.
-- B: another restaurant with its own owner and an offer (never seen from A).
-- A sells Köfte im Brot (Kategorie Köfte), Cola (Kategorie Getränke) and an archived Ayran.
-- Offers of A: P1 "Mittag 10 %" (automatic, percent 10, running), P2 "Sommer-Coupon" (coupon SOMMER5, 5 €),
--   P3 "Willkommen" (the referral programme's welcome offer), P4 "Gratis-Lieferung" (paused, used by order O1).
-- Loyalty of A: card L1 "Köfte-Karte" (5 Köfte → 1 Köfte im Brot), terms text set. Customer accounts K1 (3 Köfte
--   delivered), K2 (6 Köfte delivered: reward ready), K3 (a cancelled order: nothing).
-- Delivery of A: on, zone Z1 "Mitte" (2,50 € / 15 €, 10115, 10117), zone Z2 "Nord" (3,50 € / 20 €, 13347); wait times 15/40.
insert into public.tenants(id, name, slug, is_active) values
  ('c5d00000-0000-4000-8000-00000000000a', 'Stufe4 A', 'stufe4-a', true),
  ('c5d00000-0000-4000-8000-00000000000b', 'Stufe4 B', 'stufe4-b', true);
update public.tenants set pickup_minutes = 15, delivery_minutes = 40 where id = 'c5d00000-0000-4000-8000-00000000000a';
insert into auth.users(id, email, created_at) values
  ('c5d00000-0000-4000-8001-000000000001', 'owner-a@example.invalid', now()),
  ('c5d00000-0000-4000-8001-000000000002', 'admin-a@example.invalid', now()),
  ('c5d00000-0000-4000-8001-000000000003', 'kitchen-a@example.invalid', now()),
  ('c5d00000-0000-4000-8001-000000000011', 'owner-b@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('c5d00000-0000-4000-8000-00000000000a', 'c5d00000-0000-4000-8001-000000000001', 'owner'),
  ('c5d00000-0000-4000-8000-00000000000a', 'c5d00000-0000-4000-8001-000000000002', 'admin'),
  ('c5d00000-0000-4000-8000-00000000000a', 'c5d00000-0000-4000-8001-000000000003', 'kitchen'),
  ('c5d00000-0000-4000-8000-00000000000b', 'c5d00000-0000-4000-8001-000000000011', 'owner');

insert into public.categories(id, tenant_id, name, slug) values
  ('c5d00000-0000-4000-8002-000000000001', 'c5d00000-0000-4000-8000-00000000000a', 'Köfte', 'koefte'),
  ('c5d00000-0000-4000-8002-000000000002', 'c5d00000-0000-4000-8000-00000000000a', 'Getränke', 'getraenke');
insert into public.products(id, tenant_id, category_id, name, slug, price_cents, is_available) values
  ('c5d00000-0000-4000-8003-000000000001', 'c5d00000-0000-4000-8000-00000000000a', 'c5d00000-0000-4000-8002-000000000001', 'Köfte im Brot', 'koefte-im-brot', 750, true),
  ('c5d00000-0000-4000-8003-000000000002', 'c5d00000-0000-4000-8000-00000000000a', 'c5d00000-0000-4000-8002-000000000002', 'Cola', 'cola', 250, true),
  ('c5d00000-0000-4000-8003-000000000003', 'c5d00000-0000-4000-8000-00000000000a', 'c5d00000-0000-4000-8002-000000000002', 'Ayran', 'ayran', 200, true),
  ('c5d00000-0000-4000-8003-000000000011', 'c5d00000-0000-4000-8000-00000000000b', null, 'Pide B', 'pide-b', 900, true);
update public.products set archived_at = now(), is_available = false, is_sold_out = true where id = 'c5d00000-0000-4000-8003-000000000003';

create schema uo;
create function uo.tenant(t text default 'a') returns uuid language sql immutable as $$ select ('c5d00000-0000-4000-8000-00000000000' || t)::uuid $$;
create function uo.id(kind int, n int) returns uuid language sql immutable as $$ select ('c5d00000-0000-4000-800' || kind || '-' || lpad(n::text, 12, '0'))::uuid $$;

-- Offers (kind 4), codes (kind 5).
insert into public.promotions(id, tenant_id, name, public_label, trigger, type, percent, amount_cents, order_types, is_active, created_at) values
  (uo.id(4, 1), uo.tenant('a'), 'Mittag 10 %', '10 % auf alles', 'automatic', 'percent_off', 10, null, '{pickup,delivery}', true, now() - interval '20 days'),
  (uo.id(4, 2), uo.tenant('a'), 'Sommer-Coupon', '5 € Rabatt', 'coupon', 'amount_off', null, 500, '{pickup,delivery}', true, now() - interval '10 days'),
  (uo.id(4, 3), uo.tenant('a'), 'Willkommen', 'Willkommensrabatt', 'coupon', 'percent_off', 15, null, '{pickup,delivery}', true, now() - interval '9 days'),
  (uo.id(4, 4), uo.tenant('a'), 'Gratis-Lieferung', 'Lieferung gratis', 'automatic', 'free_delivery', null, null, '{delivery}', false, now() - interval '8 days'),
  (uo.id(4, 11), uo.tenant('b'), 'B-Aktion', '20 % bei B', 'automatic', 'percent_off', 20, null, '{pickup}', true, now() - interval '5 days');
insert into public.promotion_targets(tenant_id, promotion_id, category_id, exclude, role) values
  (uo.tenant('a'), uo.id(4, 1), 'c5d00000-0000-4000-8002-000000000001', false, 'qualifier');
insert into public.coupon_codes(id, tenant_id, promotion_id, code) values (uo.id(5, 1), uo.tenant('a'), uo.id(4, 2), 'SOMMER5');
insert into public.referral_settings(tenant_id, invitee_promotion_id) values (uo.tenant('a'), uo.id(4, 3));

-- Customers (kind 6) and orders (kind 7) of A.
insert into public.customers(id, tenant_id, name, email) values
  (uo.id(6, 1), uo.tenant('a'), 'Kundin Eins', 'k1@example.invalid'),
  (uo.id(6, 2), uo.tenant('a'), 'Kunde Zwei', 'k2@example.invalid'),
  (uo.id(6, 3), uo.tenant('a'), 'Kunde Drei', 'k3@example.invalid');
insert into public.loyalty_stamp_cards(id, tenant_id, name, stamps_required, reward_product_id, is_active, created_at) values
  (uo.id(8, 1), uo.tenant('a'), 'Köfte-Karte', 5, 'c5d00000-0000-4000-8003-000000000001', true, now() - interval '60 days');
insert into public.loyalty_stamp_card_products(tenant_id, card_id, product_id) values
  (uo.tenant('a'), uo.id(8, 1), 'c5d00000-0000-4000-8003-000000000001');
insert into public.loyalty_settings(tenant_id, planned_redemption_rate, cost_budget_percent, terms_text)
values (uo.tenant('a'), 0.80, 2.00, 'Teilnahmebedingungen von Stufe4 A (synthetisch).');

create function uo.order(n int, customer int, koefte int, status text, order_type text default 'delivery', promotion int default null) returns void
language plpgsql as $$ begin
  insert into public.orders(id, tenant_id, customer_id, customer_name, customer_email, status, payment_method, payment_status,
    subtotal_cents, total_cents, channel, order_type, created_at)
  values (uo.id(7, n), uo.tenant('a'), uo.id(6, customer), 'Synthetisch', 'synthetisch@example.invalid', status::public.order_status, 'cash',
    'paid', koefte * 750, koefte * 750, 'online', order_type, now() - interval '3 days');
  insert into public.order_items(tenant_id, order_id, product_id, product_name, unit_price_cents, quantity, line_total_cents)
  values (uo.tenant('a'), uo.id(7, n), 'c5d00000-0000-4000-8003-000000000001', 'Köfte im Brot', 750, koefte, koefte * 750);
  if promotion is not null then
    insert into public.promotion_redemptions(tenant_id, promotion_id, order_id, customer_id, source, label, promotion_type, discount_cents, delivery_discount_cents, created_at)
    values (uo.tenant('a'), uo.id(4, promotion), uo.id(7, n), uo.id(6, customer), 'automatic', 'Lieferung gratis', 'free_delivery', 0, 250, now() - interval '3 days');
  end if;
end $$;
select uo.order(1, 1, 3, 'delivered', 'delivery', 4);
select uo.order(2, 2, 6, 'delivered');
select uo.order(3, 3, 4, 'cancelled');

-- Delivery of A (zones kind 9).
insert into public.tenant_delivery_settings(tenant_id, is_enabled) values (uo.tenant('a'), true)
on conflict (tenant_id) do update set is_enabled = true;
insert into public.tenant_delivery_zones(id, tenant_id, name, delivery_fee_cents, minimum_order_cents, is_active, sort_order) values
  (uo.id(9, 1), uo.tenant('a'), 'Mitte', 250, 1500, true, 0),
  (uo.id(9, 2), uo.tenant('a'), 'Nord', 350, 2000, true, 1);
insert into public.tenant_delivery_zone_postal_codes(tenant_id, zone_id, postal_code) values
  (uo.tenant('a'), uo.id(9, 1), '10115'), (uo.tenant('a'), uo.id(9, 1), '10117'), (uo.tenant('a'), uo.id(9, 2), '13347');

-- Runs p_sql as an authenticated member p_user (or anon without one); an error comes back as 'ERR:<sqlstate>:<hint>'.
create function uo.run(p_user uuid, p_sql text) returns text language plpgsql as $$
declare v text; h text; s text; begin
  perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
  perform set_config('request.jwt.claims', jsonb_strip_nulls(jsonb_build_object('sub', p_user, 'role', case when p_user is null then 'anon' else 'authenticated' end))::text, true);
  if p_user is null then set local role anon; else set local role authenticated; end if;
  begin execute p_sql into v; exception when others then get stacked diagnostics h = pg_exception_hint, s = returned_sqlstate; v := 'ERR:' || s || ':' || coalesce(h, ''); end;
  reset role;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return v;
end $$;
grant usage on schema uo to authenticated, anon;
grant execute on all functions in schema uo to authenticated, anon;
