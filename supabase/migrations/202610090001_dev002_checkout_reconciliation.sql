-- DEV-002 / AP5: prepared migration ONLY. Never apply to production without review.
-- Provider reconciliation for stuck checkout attempts and provider-verified late payments (DB-10).
-- Additive: new columns and service-role RPCs; apply_checkout_event_v1 delegates to v2.
-- Reconciliation only records what the Worker read from the provider. It never starts a
-- provider action itself and no RPC here can set `paid` without a provider event.
alter table public.checkout_attempts
  add column reconcile_lease_until timestamptz,
  add column reconcile_count integer not null default 0,
  add column reconciled_at timestamptz,
  add column reconcile_outcome text;
alter table public.checkout_webhook_events
  add column source text,
  add column payment_status public.payment_status;
alter table public.orders
  add column payment_late_confirmed_at timestamptz;
comment on column public.orders.payment_late_confirmed_at is
  'Set when a provider-verified payment arrives after the order was marked failed (DEV-002 DB-10). The restaurant decides: prepare or refund.';
create index checkout_attempts_reconcile_idx on public.checkout_attempts(created_at)
  where status in ('reserved','ready');

-- Every caller must name the verified provider source: a signed webhook, the Worker's own
-- PayPal capture response, or a reconciliation status query. failed -> paid stays allowed
-- (operator decision DB-10) but marks the order and notifies the restaurant.
create function public.apply_checkout_event_v2(
 p_provider text,p_account text,p_event_id text,p_reference text,
 p_amount_cents integer,p_currency text,p_new_status public.payment_status,p_source text
) returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.checkout_attempts%rowtype; v_current public.payment_status; v_late boolean; begin
 if p_event_id is null or p_reference is null or p_new_status not in ('pending','paid','failed')
    or p_source is null or p_source not in ('webhook','capture','reconciliation','legacy_v1')
    or (p_source='capture' and p_provider<>'paypal') then return false; end if;
 select * into v from public.checkout_attempts
 where provider=p_provider and provider_account=p_account and provider_reference=p_reference for update;
 if not found or v.amount_cents<>p_amount_cents or v.currency<>upper(p_currency) then return false; end if;
 insert into public.checkout_webhook_events(provider,provider_account,event_id,attempt_id,source,payment_status)
 values(p_provider,p_account,p_event_id,v.id,p_source,p_new_status) on conflict do nothing;
 if not found then return true; end if;
 select payment_status into v_current from public.orders where id=v.order_id and tenant_id=v.tenant_id for update;
 if v_current in ('paid','refunded') or (v_current='failed' and p_new_status<>'paid') then return true; end if;
 v_late := v_current='failed' and p_new_status='paid';
 update public.orders set payment_status=p_new_status,updated_at=now(),
   payment_late_confirmed_at=case when v_late then now() else payment_late_confirmed_at end
 where id=v.order_id and tenant_id=v.tenant_id;
 update public.checkout_attempts set status=case when p_new_status='paid' then 'paid' when p_new_status='failed' then 'failed' else status end,updated_at=now() where id=v.id;
 if v_late then
  insert into public.order_notification_outbox(tenant_id,order_id,event)
  values(v.tenant_id,v.order_id,'payment_late_confirmed') on conflict(order_id,event) do nothing;
 end if;
 return true;
end $$;
revoke all on function public.apply_checkout_event_v2(text,text,text,text,integer,text,public.payment_status,text) from public,anon,authenticated;
grant execute on function public.apply_checkout_event_v2(text,text,text,text,integer,text,public.payment_status,text) to service_role;

-- Keeps a Worker deployed before this migration working; it gets the same transitions.
create or replace function public.apply_checkout_event_v1(
 p_provider text,p_account text,p_event_id text,p_reference text,
 p_amount_cents integer,p_currency text,p_new_status public.payment_status
) returns boolean language sql security definer set search_path=public,pg_temp as $$
 select public.apply_checkout_event_v2(p_provider,p_account,p_event_id,p_reference,p_amount_cents,p_currency,p_new_status,'legacy_v1');
$$;

-- Leases stale attempts for one reconciliation run. SKIP LOCKED keeps parallel runs disjoint;
-- the lease backs off per attempt so a provider outage is not polled every run.
-- Floors: Stripe lookups after 60 s, abandonment after the 15-minute guest token TTL,
-- capture/session checks after 5 minutes so in-flight Worker requests have finished.
create function public.claim_checkout_reconciliation_v1(
 p_limit integer,p_reserved_grace_seconds integer,p_abandon_after_seconds integer,p_stale_seconds integer
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_limit integer := least(greatest(coalesce(p_limit,20),1),100);
 v_grace interval := make_interval(secs=>greatest(coalesce(p_reserved_grace_seconds,0),60));
 v_abandon interval := make_interval(secs=>greatest(coalesce(p_abandon_after_seconds,0),900));
 v_stale interval := make_interval(secs=>greatest(coalesce(p_stale_seconds,0),300));
 v_result jsonb; begin
 with picked as (
  select a.id from public.checkout_attempts a
  join public.orders o on o.id=a.order_id and o.tenant_id=a.tenant_id
  where o.payment_status='pending'
    and (a.reconcile_lease_until is null or a.reconcile_lease_until<=now())
    and ((a.status='reserved' and a.provider_reference is null
          and a.created_at<=now()-case when a.provider='stripe' then v_grace else v_abandon end)
      or (a.status='ready' and a.provider='paypal' and a.capture_started_at<=now()-v_stale)
      or (a.status='ready' and a.provider='stripe' and a.updated_at<=now()-v_stale))
  order by a.created_at
  limit v_limit
  for update of a skip locked
 ), leased as (
  update public.checkout_attempts a
  set reconcile_lease_until=now()+least(interval '5 minutes'*power(2,least(a.reconcile_count,7)),interval '6 hours'),
      reconcile_count=a.reconcile_count+1
  from picked where a.id=picked.id
  returning a.*
 )
 select coalesce(jsonb_agg(jsonb_build_object(
   'id',l.id,'orderId',l.order_id,'tenantId',l.tenant_id,'provider',l.provider,
   'kind',case when l.status='reserved' then 'reserved' when l.provider='paypal' then 'paypal_capture' else 'stripe_ready' end,
   'amountCents',l.amount_cents,'currency',l.currency,'providerAccount',l.provider_account,
   'providerReference',l.provider_reference,'createdEpoch',floor(extract(epoch from l.created_at))::bigint,
   'mayAbandon',l.status='reserved' and l.created_at<=now()-v_abandon
     and not exists(select 1 from public.checkout_capabilities c where c.order_id=l.order_id and c.expires_at>now()))
   order by l.created_at),'[]'::jsonb) into v_result from leased l;
 return v_result;
end $$;
revoke all on function public.claim_checkout_reconciliation_v1(integer,integer,integer,integer) from public,anon,authenticated;
grant execute on function public.claim_checkout_reconciliation_v1(integer,integer,integer,integer) to service_role;

-- Records a provider object found by a status query for a reserved attempt whose start
-- response was lost. Idempotent for the same reference; never overwrites another one.
create function public.adopt_checkout_reference_v1(
 p_attempt_id uuid,p_reference text,p_url text
) returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.checkout_attempts%rowtype; v_status public.payment_status; begin
 if p_reference is null or p_reference='' then return false; end if;
 select * into v from public.checkout_attempts where id=p_attempt_id for update;
 if not found then return false; end if;
 if v.provider_reference is not null then return v.provider_reference=p_reference; end if;
 if v.status<>'reserved' or exists(select 1 from public.checkout_attempts where provider_reference=p_reference) then return false; end if;
 select payment_status into v_status from public.orders where id=v.order_id and tenant_id=v.tenant_id for update;
 if v_status is distinct from 'pending' then return false; end if;
 update public.checkout_attempts set provider_reference=p_reference,approval_url=p_url,status='ready',updated_at=now() where id=v.id;
 update public.orders set external_reference=p_reference where id=v.order_id and tenant_id=v.tenant_id;
 return true;
end $$;
revoke all on function public.adopt_checkout_reference_v1(uuid,text,text) from public,anon,authenticated;
grant execute on function public.adopt_checkout_reference_v1(uuid,text,text) to service_role;

-- note: stamp the outcome only.
-- abandon: a reservation without provider reference, older than and outside the guest token
--   window, becomes failed. Without a reference no capture, webhook or reconciliation event
--   can ever match it; this is safe because no payment URL ever reached the customer.
-- release_capture: the provider confirmed that no capture exists, so the capture reservation
--   is cleared and the payer may return again. Reconciliation itself never captures.
create function public.resolve_checkout_reconciliation_v1(
 p_attempt_id uuid,p_action text,p_outcome text
) returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.checkout_attempts%rowtype; v_status public.payment_status; begin
 if p_action is null or p_action not in ('note','abandon','release_capture')
    or p_outcome is null or p_outcome !~ '^[a-z_]{1,64}$' then return false; end if;
 select * into v from public.checkout_attempts where id=p_attempt_id for update;
 if not found then return false; end if;
 if p_action='note' then
  update public.checkout_attempts set reconciled_at=now(),reconcile_outcome=p_outcome where id=v.id;
  return true;
 end if;
 select payment_status into v_status from public.orders where id=v.order_id and tenant_id=v.tenant_id for update;
 if v_status is distinct from 'pending' then return false; end if;
 if p_action='abandon' then
  if v.status<>'reserved' or v.provider_reference is not null or v.created_at>now()-interval '15 minutes'
     or exists(select 1 from public.checkout_capabilities where order_id=v.order_id and expires_at>now()) then return false; end if;
  update public.checkout_attempts set status='failed',updated_at=now(),reconciled_at=now(),reconcile_outcome=p_outcome where id=v.id;
  update public.orders set payment_status='failed',updated_at=now() where id=v.order_id and tenant_id=v.tenant_id;
  return true;
 end if;
 if v.status<>'ready' or v.provider<>'paypal' or v.capture_started_at is null
    or v.capture_started_at>now()-interval '5 minutes' then return false; end if;
 update public.checkout_attempts set capture_started_at=null,reconciled_at=now(),reconcile_outcome=p_outcome where id=v.id;
 return true;
end $$;
revoke all on function public.resolve_checkout_reconciliation_v1(uuid,text,text) from public,anon,authenticated;
grant execute on function public.resolve_checkout_reconciliation_v1(uuid,text,text) to service_role;
