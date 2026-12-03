-- "Bar kassiert? Ja" (complete_with_cash_v1): sequential checks of who may confirm cash on completion, and when.
\set ON_ERROR_STOP on
set client_min_messages = notice;

-- Kitchen hands over an open cash pickup, the driver delivers an open cash delivery: payment paid, order finished,
-- one audit row with actor and role each.
do $$
declare
  kueche uuid := 'cc000000-0000-4000-8001-000000000002';
  fahrer uuid := 'cc000000-0000-4000-8001-000000000003';
  owner uuid := 'cc000000-0000-4000-8001-000000000001';
  v text;
begin
  v := cw.complete(kueche, 'cc000000-0000-4000-8005-000000000001');
  assert v not like 'ERR:%', 'kitchen completes open cash pickup: '||v;
  assert (v::jsonb)->>'status' = 'picked_up' and (v::jsonb)->>'paymentStatus' = 'paid', v;
  assert cw.state('cc000000-0000-4000-8005-000000000001') = 'picked_up/paid', cw.state('cc000000-0000-4000-8005-000000000001');
  assert (select count(*) = 1 from public.tenant_admin_audit_events where target = 'cc000000-0000-4000-8005-000000000001'
    and action = 'order.cash_completed' and actor_user_id = kueche and actor_role = 'kitchen' and source = 'admin_ui'
    and previous = '{"status":"ready","paymentStatus":"pending"}'::jsonb and next = '{"status":"picked_up","paymentStatus":"paid"}'::jsonb),
    'kitchen audit row';

  v := cw.complete(fahrer, 'cc000000-0000-4000-8005-000000000002');
  assert v not like 'ERR:%', 'driver completes open cash delivery: '||v;
  assert cw.state('cc000000-0000-4000-8005-000000000002') = 'delivered/paid', cw.state('cc000000-0000-4000-8005-000000000002');
  assert (select count(*) = 1 from public.tenant_admin_audit_events where target = 'cc000000-0000-4000-8005-000000000002'
    and action = 'order.cash_completed' and actor_user_id = fahrer and actor_role = 'driver'), 'driver audit row';

  v := cw.complete(owner, 'cc000000-0000-4000-8005-000000000011');
  assert v not like 'ERR:%', 'owner completes open cash delivery: '||v;
  assert cw.state('cc000000-0000-4000-8005-000000000011') = 'delivered/paid', cw.state('cc000000-0000-4000-8005-000000000011');
  raise notice 'PASS W-01 kitchen, driver and owner confirm cash and finish the order in one step, audited with actor and role';
end $$;

-- Refused: card, online (stripe, paypal), already paid, cancelled, not at the completion step, finished twice,
-- another restaurant's order, a driver on a pickup. Nothing changes and nothing is audited.
do $$
declare
  kueche uuid := 'cc000000-0000-4000-8001-000000000002';
  fahrer uuid := 'cc000000-0000-4000-8001-000000000003';
  r record;
  v text;
  before text;
begin
  for r in select * from (values
      (kueche, 'cc000000-0000-4000-8005-000000000003'::uuid, '55000', 'card'),
      (kueche, 'cc000000-0000-4000-8005-000000000004'::uuid, '55000', 'stripe'),
      (kueche, 'cc000000-0000-4000-8005-000000000005'::uuid, '55000', 'paypal'),
      (kueche, 'cc000000-0000-4000-8005-000000000006'::uuid, '55000', 'already paid'),
      (kueche, 'cc000000-0000-4000-8005-000000000007'::uuid, '55000', 'cancelled'),
      (kueche, 'cc000000-0000-4000-8005-000000000008'::uuid, '55000', 'in preparation'),
      (fahrer, 'cc000000-0000-4000-8005-000000000010'::uuid, '55000', 'delivery not yet on its way'),
      (kueche, 'cc000000-0000-4000-8005-000000000001'::uuid, '55000', 'already completed'),
      (kueche, 'cc000000-0000-4000-8005-000000000021'::uuid, 'P0002', 'another restaurant'),
      (fahrer, 'cc000000-0000-4000-8005-000000000009'::uuid, 'P0002', 'driver on a pickup')
    ) as t(actor, ord, code, what) loop
    before := cw.state(r.ord);
    v := cw.complete(r.actor, r.ord);
    assert v like 'ERR:' || r.code || ':%', r.what || ': ' || coalesce(v, 'null');
    assert cw.state(r.ord) = before, r.what || ' changed: ' || cw.state(r.ord);
  end loop;
  assert (select count(*) = 0 from public.tenant_admin_audit_events where action = 'order.cash_completed'
    and target not in ('cc000000-0000-4000-8005-000000000001', 'cc000000-0000-4000-8005-000000000002',
                       'cc000000-0000-4000-8005-000000000011')), 'refusals are not audited';
  raise notice 'PASS W-02 card, online, paid, cancelled, wrong step, other restaurant and driver on pickup are refused';
end $$;

-- No other payment right: kitchen and driver still may not set payment_status directly; anon may not call the RPC.
do $$
declare
  kueche uuid := 'cc000000-0000-4000-8001-000000000002';
  fahrer uuid := 'cc000000-0000-4000-8001-000000000003';
  v text;
begin
  v := cw.run('authenticated', kueche, $q$
    with u as (update public.orders set payment_status = 'paid', updated_at = now()
      where id = 'cc000000-0000-4000-8005-000000000009' returning 1) select count(*)::text from u $q$);
  assert v like 'ERR:42501:%', 'kitchen direct payment update: '||coalesce(v, 'null');
  v := cw.run('authenticated', fahrer, $q$
    with u as (update public.orders set payment_status = 'paid', updated_at = now()
      where id = 'cc000000-0000-4000-8005-000000000010' returning 1) select count(*)::text from u $q$);
  assert v like 'ERR:42501:%', 'driver direct payment update: '||coalesce(v, 'null');
  assert cw.state('cc000000-0000-4000-8005-000000000009') = 'ready/pending';
  assert cw.state('cc000000-0000-4000-8005-000000000010') = 'ready/pending';
  v := cw.run('anon', null, $q$ select public.complete_with_cash_v1('cc000000-0000-4000-8005-000000000009')::text $q$);
  assert v like 'ERR:42501:%', 'anon: '||coalesce(v, 'null');
  assert not has_function_privilege('anon', 'public.complete_with_cash_v1(uuid, text)', 'execute'), 'anon execute';
  assert has_function_privilege('authenticated', 'public.complete_with_cash_v1(uuid, text)', 'execute'), 'authenticated execute';
  raise notice 'PASS W-03 kitchen and driver still may not set the payment directly; anon may not call the RPC';
end $$;
