-- Usta in Öffnungszeiten und Statistiken (Stufe 2) fixtures. Synthetic data only; disposable networkless DB.
-- Ids: tenants c5c00000-…-00000000000{a,b}, users …-8001-…, orders …-8004-…, items …-8005-….
-- A (Europe/Berlin): owner, admin, staff (service), cashier, kitchen. B: another restaurant with its own owner.
-- Hours of A: Monday to Thursday 11:00-22:00, Friday 11:00-02:00 (past midnight), Saturday 12:00-23:00, Sunday closed.
--
-- Orders of A (apps/admin/tests/usta-stats-parity.test.mjs reads the uh.order and uh.item lines of this file and counts
-- them with the admin's own overviewModel.ts, so both must agree; keep one call per line):
--   counted: 1, 2 (counter cash, payment still open), 3, 4 (PayPal authorised), 7, 9, 10 (30.11. 23:59 Berlin) and 11
--   (01.12. 00:10 Berlin, 30.11. in UTC); not counted: 5 (online, payment pending), 6 (cancelled), 8 (failed),
--   12 (refunded).
insert into public.tenants(id, name, slug, is_active, timezone) values
  ('c5c00000-0000-4000-8000-00000000000a', 'Stunden A', 'stunden-a', true, 'Europe/Berlin'),
  ('c5c00000-0000-4000-8000-00000000000b', 'Stunden B', 'stunden-b', true, 'Europe/Berlin');
insert into auth.users(id, email, created_at) values
  ('c5c00000-0000-4000-8001-000000000001', 'owner-a@example.invalid', now()),
  ('c5c00000-0000-4000-8001-000000000002', 'admin-a@example.invalid', now()),
  ('c5c00000-0000-4000-8001-000000000003', 'staff-a@example.invalid', now()),
  ('c5c00000-0000-4000-8001-000000000004', 'cashier-a@example.invalid', now()),
  ('c5c00000-0000-4000-8001-000000000005', 'kitchen-a@example.invalid', now()),
  ('c5c00000-0000-4000-8001-000000000011', 'owner-b@example.invalid', now());
insert into public.tenant_users(tenant_id, user_id, role) values
  ('c5c00000-0000-4000-8000-00000000000a', 'c5c00000-0000-4000-8001-000000000001', 'owner'),
  ('c5c00000-0000-4000-8000-00000000000a', 'c5c00000-0000-4000-8001-000000000002', 'admin'),
  ('c5c00000-0000-4000-8000-00000000000a', 'c5c00000-0000-4000-8001-000000000003', 'staff'),
  ('c5c00000-0000-4000-8000-00000000000a', 'c5c00000-0000-4000-8001-000000000004', 'cashier'),
  ('c5c00000-0000-4000-8000-00000000000a', 'c5c00000-0000-4000-8001-000000000005', 'kitchen'),
  ('c5c00000-0000-4000-8000-00000000000b', 'c5c00000-0000-4000-8001-000000000011', 'owner');

insert into public.tenant_opening_hours(tenant_id, weekday, is_closed, opens_at, closes_at)
select 'c5c00000-0000-4000-8000-00000000000a', w, w = 7,
  case when w = 7 then null when w = 6 then time '12:00' else time '11:00' end,
  case when w = 7 then null when w = 5 then time '02:00' when w = 6 then time '23:00' else time '22:00' end
from generate_series(1, 7) w
on conflict (tenant_id, weekday) do update set is_closed = excluded.is_closed, opens_at = excluded.opens_at, closes_at = excluded.closes_at;

create schema uh;
create function uh.tenant(t text default 'a') returns uuid language sql immutable as $$ select ('c5c00000-0000-4000-8000-00000000000' || t)::uuid $$;
create function uh.user(n int) returns uuid language sql immutable as $$ select ('c5c00000-0000-4000-8001-' || lpad(n::text, 12, '0'))::uuid $$;
create function uh.order_id(n int) returns uuid language sql immutable as $$ select ('c5c00000-0000-4000-8004-' || lpad(n::text, 12, '0'))::uuid $$;
-- One order: number, created (with offset), channel, type, status, payment method, payment status, total cents; tenant.
create function uh.order(n int, created timestamptz, channel text, kind text, status text, method text, payment text, total int, t text default 'a')
returns void language sql as $$
  insert into public.orders(id, tenant_id, customer_name, customer_email, customer_phone, order_type, status, payment_method, payment_status, channel,
    subtotal_cents, total_cents, created_at)
  values (uh.order_id(n), uh.tenant(t), 'Gast ' || n, 'gast' || n || '@example.invalid', '+49000000' || n, kind, status::public.order_status,
    method::public.payment_method, payment::public.payment_status, channel::public.order_channel, total, total, created) $$;
-- One item of an order: item number, order number, name, quantity, line total cents.
create function uh.item(n int, o int, name text, qty int, cents int, t text default 'a') returns void language sql as $$
  insert into public.order_items(id, tenant_id, order_id, product_name, unit_price_cents, quantity, line_total_cents)
  values (('c5c00000-0000-4000-8005-' || lpad(n::text, 12, '0'))::uuid, uh.tenant(t), uh.order_id(o), name, cents / qty, qty, cents) $$;

select uh.order(1, '2026-11-23 11:30+01', 'online', 'pickup', 'confirmed', 'stripe', 'paid', 2000);
select uh.order(2, '2026-11-23 12:15+01', 'counter', 'pickup', 'picked_up', 'cash', 'pending', 1250);
select uh.order(3, '2026-11-23 12:40+01', 'phone', 'pickup', 'picked_up', 'card', 'paid', 900);
select uh.order(4, '2026-11-23 18:05+01', 'online', 'delivery', 'delivered', 'paypal', 'authorized', 3100);
select uh.order(5, '2026-11-23 19:10+01', 'online', 'pickup', 'new', 'stripe', 'pending', 1500);
select uh.order(6, '2026-11-23 19:20+01', 'counter', 'pickup', 'cancelled', 'cash', 'pending', 800);
select uh.order(7, '2026-11-24 12:05+01', 'kiosk', 'pickup', 'picked_up', 'card', 'paid', 1700);
select uh.order(8, '2026-11-24 12:50+01', 'online', 'pickup', 'confirmed', 'stripe', 'failed', 1100);
select uh.order(9, '2026-11-24 23:30+01', 'online', 'delivery', 'delivered', 'stripe', 'paid', 2400);
select uh.order(10, '2026-11-30 23:59+01', 'online', 'pickup', 'picked_up', 'stripe', 'paid', 1000);
select uh.order(11, '2026-12-01 00:10+01', 'counter', 'pickup', 'picked_up', 'cash', 'paid', 600);
select uh.order(12, '2026-11-24 13:00+01', 'online', 'pickup', 'picked_up', 'stripe', 'refunded', 999);
select uh.order(13, '2026-11-23 12:00+01', 'online', 'pickup', 'picked_up', 'stripe', 'paid', 99900, 'b');

select uh.item(1, 1, 'Köfte Teller', 1, 1500);
select uh.item(2, 1, 'Ayran', 1, 500);
select uh.item(3, 2, 'Köfte im Brot', 2, 1000);
select uh.item(4, 2, 'Ayran', 1, 250);
select uh.item(5, 3, 'Köfte im Brot', 1, 500);
select uh.item(6, 3, 'Pommes', 1, 400);
select uh.item(7, 4, 'Köfte Teller', 2, 3000);
select uh.item(8, 5, 'Köfte Teller', 5, 7500);
select uh.item(9, 7, 'Köfte im Brot', 1, 500);
select uh.item(10, 7, 'Pommes', 2, 800);
select uh.item(11, 7, 'ayran', 1, 250);
select uh.item(12, 9, 'Köfte Teller', 1, 1500);
select uh.item(13, 9, 'Pommes', 1, 400);
select uh.item(14, 10, 'Köfte im Brot', 2, 1000);
select uh.item(15, 11, 'Pommes', 1, 400);
select uh.item(16, 13, 'Köfte Teller', 60, 99900, 'b');

-- Runs p_sql as an authenticated member p_user (or anon without one); an error comes back as 'ERR:<sqlstate>:<hint>'.
create function uh.run(p_user uuid, p_sql text) returns text language plpgsql as $$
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
-- A moment in A's local time: day + 'HH:MM' Berlin.
create function uh.at(d date, hm text) returns timestamptz language sql stable as $$ select (d + hm::time) at time zone 'Europe/Berlin' $$;
-- The next weekday (1 = Monday) after today in Berlin (at least tomorrow).
create function uh.next(w int) returns date language sql stable as $$
  select d::date from generate_series((now() at time zone 'Europe/Berlin')::date + 1, (now() at time zone 'Europe/Berlin')::date + 7, interval '1 day') d
  where extract(isodow from d)::int = w limit 1 $$;
grant usage on schema uh to authenticated, anon;
grant execute on all functions in schema uh to authenticated, anon;
