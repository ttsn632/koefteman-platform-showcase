-- DEV-002 Package B: prepared migration ONLY. Never apply to production without review.
-- Binds the checkout RPCs to the order state (independent review F-05, F-08, F-11, I-7).
-- * A cancelled order can no longer be claimed for checkout or reserved for PayPal capture.
-- * A provider-verified payment on a cancelled order is still recorded (the money moved), but
--   the order stays cancelled, is flagged and the restaurant is alerted so staff refund it.
-- * Every checkout RPC takes row locks in the same order: capability -> attempt -> order.
-- * Payment alert flags are written only by the verified provider path. Staff close an alert
--   with an audited decision through acknowledge_payment_alert_v1, never by a direct update.
-- * Expired guest capabilities are purged.

alter table public.orders
  add column payment_on_cancelled_at timestamptz,
  add column payment_alert_acknowledged_at timestamptz,
  add column payment_alert_acknowledged_by uuid,
  add column payment_alert_decision text check (payment_alert_decision in ('prepare','refund'));
comment on column public.orders.payment_on_cancelled_at is
  'Set when a provider-verified payment arrives for an order that was already cancelled (DEV-002 F-05). Staff refund it.';
comment on column public.orders.payment_alert_acknowledged_at is
  'Set by acknowledge_payment_alert_v1 when staff decided on a late or cancelled-order payment; see order_payment_alert_events.';

-- Append-only audit of payment alerts: who or which provider path raised one, and who decided what.
create table public.order_payment_alert_events (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants(id),
  order_id uuid not null,
  alert text not null check (alert in ('payment_late_confirmed','payment_on_cancelled_order')),
  action text not null check (action in ('raised','acknowledged')),
  source text,
  provider_event_id text,
  actor uuid,
  decision text check (decision in ('prepare','refund')),
  note text check (char_length(note) <= 500),
  created_at timestamptz not null default now(),
  -- Same-tenant reference (DEV-004 F-03 pattern): an audit row can only point at an order of its own tenant.
  constraint order_payment_alert_events_order_same_tenant_fk foreign key (tenant_id, order_id)
    references public.orders(tenant_id, id) on delete cascade
);
create index order_payment_alert_events_order_idx on public.order_payment_alert_events(order_id, created_at);
alter table public.order_payment_alert_events enable row level security;
revoke all on public.order_payment_alert_events from public, anon, authenticated;
grant select on public.order_payment_alert_events to authenticated;
create policy order_payment_alert_events_member_read on public.order_payment_alert_events
  for select to authenticated using (public.is_tenant_member(tenant_id));

-- I-7: expired capabilities are worthless (every check requires expires_at > now()) and are deleted
-- after a day. SKIP LOCKED never waits on a capability a running claim holds.
create function public.purge_expired_checkout_capabilities_v1(p_tenant_id uuid,p_limit integer)
returns integer language plpgsql security definer set search_path=public,pg_temp as $$
declare v_count integer; begin
 with doomed as (
  select order_id from public.checkout_capabilities
  where (p_tenant_id is null or tenant_id=p_tenant_id) and expires_at < now()-interval '1 day'
  order by expires_at
  limit least(greatest(coalesce(p_limit,100),1),1000)
  for update skip locked
 )
 delete from public.checkout_capabilities c using doomed where c.order_id=doomed.order_id;
 get diagnostics v_count=row_count;
 return v_count;
end $$;
revoke all on function public.purge_expired_checkout_capabilities_v1(uuid,integer) from public,anon,authenticated;
grant execute on function public.purge_expired_checkout_capabilities_v1(uuid,integer) to service_role;
create index checkout_capabilities_expires_idx on public.checkout_capabilities(expires_at);

-- F-05 + F-08: same contract as 202610080001, plus: the attempt is locked before the order
-- (the order of every other checkout RPC) and a cancelled order is rejected.
create or replace function public.claim_checkout_attempt_v1(
  p_order_id uuid, p_tenant_id uuid, p_token text, p_provider text
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_cap public.checkout_capabilities%rowtype; v_order public.orders%rowtype;
v_attempt public.checkout_attempts%rowtype; v_has_attempt boolean; v_account text; v_currency text;
v_may_initiate boolean := false; begin
  if p_token is null or length(p_token) <> 64 or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
  select * into v_cap from public.checkout_capabilities
    where order_id=p_order_id and tenant_id=p_tenant_id and token_hash=extensions.digest(p_token,'sha256')
    for update;
  if not found or v_cap.expires_at <= now() then return null; end if;
  perform public.purge_expired_checkout_capabilities_v1(p_tenant_id,50);
  select * into v_attempt from public.checkout_attempts where order_id=p_order_id for update;
  v_has_attempt := found;
  select * into v_order from public.orders where id=p_order_id and tenant_id=p_tenant_id for update;
  if not found or v_order.status='cancelled' or v_order.payment_method::text<>p_provider or v_order.total_cents<=0
     or v_order.payment_status in ('paid','refunded','failed') then return null; end if;
  select i.external_account_id,t.currency into v_account,v_currency
    from public.tenant_integrations i join public.tenants t on t.id=i.tenant_id
    where i.tenant_id=p_tenant_id and i.provider=p_provider and i.status='connected'
      and t.is_active and i.external_account_id is not null;
  if v_account is null then return null; end if;
  if not v_has_attempt then
    insert into public.checkout_attempts(order_id,tenant_id,provider,amount_cents,currency,provider_account)
    values(p_order_id,p_tenant_id,p_provider,v_order.total_cents,upper(v_currency),v_account)
    returning * into v_attempt;
    v_may_initiate := true;
    update public.checkout_capabilities set consumed_at=now() where order_id=p_order_id;
  elsif v_attempt.tenant_id<>p_tenant_id or v_attempt.provider<>p_provider
     or v_attempt.amount_cents<>v_order.total_cents or v_attempt.provider_account<>v_account then
    return null;
  end if;
  return jsonb_build_object('id',v_attempt.id,'status',v_attempt.status,
    'amountCents',v_attempt.amount_cents,'currency',v_attempt.currency,
    'providerAccount',v_attempt.provider_account,'providerReference',v_attempt.provider_reference,
    'approvalUrl',v_attempt.approval_url,'customerEmail',v_order.customer_email,
    'mayInitiate',v_may_initiate);
end $$;

-- F-05: a cancelled order is never captured. A missing order is rejected too.
create or replace function public.reserve_paypal_capture_v1(
 p_order_id uuid,p_tenant_id uuid,p_reference text
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.checkout_attempts%rowtype; v_status public.payment_status; v_order_status public.order_status; begin
 select * into v from public.checkout_attempts
 where order_id=p_order_id and tenant_id=p_tenant_id and provider='paypal'
   and provider_reference=p_reference and status='ready' for update;
 if not found or v.capture_started_at is not null then return null; end if;
 select payment_status,status into v_status,v_order_status from public.orders
 where id=p_order_id and tenant_id=p_tenant_id for update;
 if v_status is distinct from 'pending' or v_order_status='cancelled' then return null; end if;
 update public.checkout_attempts set capture_started_at=now() where id=v.id;
 return jsonb_build_object('id',v.id,'account',v.provider_account,
   'amountCents',v.amount_cents,'currency',v.currency);
end $$;

-- F-05: same transitions as 202610090001. `paid` on a cancelled order is recorded but the order
-- stays cancelled; it is flagged and the restaurant gets one refund alert instead of the late
-- payment alert (both flags describe facts; one decision closes them).
create or replace function public.apply_checkout_event_v2(
 p_provider text,p_account text,p_event_id text,p_reference text,
 p_amount_cents integer,p_currency text,p_new_status public.payment_status,p_source text
) returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.checkout_attempts%rowtype; v_current public.payment_status; v_order_status public.order_status;
v_late boolean; v_cancelled boolean; v_alert text; begin
 if p_event_id is null or p_reference is null or p_new_status not in ('pending','paid','failed')
    or p_source is null or p_source not in ('webhook','capture','reconciliation','legacy_v1')
    or (p_source='capture' and p_provider<>'paypal') then return false; end if;
 select * into v from public.checkout_attempts
 where provider=p_provider and provider_account=p_account and provider_reference=p_reference for update;
 if not found or v.amount_cents<>p_amount_cents or v.currency<>upper(p_currency) then return false; end if;
 insert into public.checkout_webhook_events(provider,provider_account,event_id,attempt_id,source,payment_status)
 values(p_provider,p_account,p_event_id,v.id,p_source,p_new_status) on conflict do nothing;
 if not found then return true; end if;
 select payment_status,status into v_current,v_order_status from public.orders where id=v.order_id and tenant_id=v.tenant_id for update;
 if v_current in ('paid','refunded') or (v_current='failed' and p_new_status<>'paid') then return true; end if;
 v_late := v_current='failed' and p_new_status='paid';
 v_cancelled := v_order_status='cancelled' and p_new_status='paid';
 update public.orders set payment_status=p_new_status,updated_at=now(),
   payment_late_confirmed_at=case when v_late then now() else payment_late_confirmed_at end,
   payment_on_cancelled_at=case when v_cancelled then now() else payment_on_cancelled_at end
 where id=v.order_id and tenant_id=v.tenant_id;
 update public.checkout_attempts set status=case when p_new_status='paid' then 'paid' when p_new_status='failed' then 'failed' else status end,updated_at=now() where id=v.id;
 v_alert := case when v_cancelled then 'payment_on_cancelled_order' when v_late then 'payment_late_confirmed' end;
 if v_alert is not null then
  insert into public.order_notification_outbox(tenant_id,order_id,event)
  values(v.tenant_id,v.order_id,v_alert) on conflict(order_id,event) do nothing;
  insert into public.order_payment_alert_events(tenant_id,order_id,alert,action,source,provider_event_id)
  values(v.tenant_id,v.order_id,v_alert,'raised',p_source,p_event_id);
 end if;
 return true;
end $$;

-- F-11: staff close a payment alert with a decision. Authorized for owner/admin/staff of the
-- order's tenant (kitchen and driver do not decide on money), tenant-scoped and audited.
-- A refund alert for a cancelled order only accepts 'refund'.
create function public.acknowledge_payment_alert_v1(p_order_id uuid,p_decision text,p_note text default null)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.orders%rowtype; v_role public.user_role; v_alert text; begin
 if auth.uid() is null or p_decision is null or p_decision not in ('prepare','refund')
    or char_length(coalesce(p_note,''))>500 then return false; end if;
 select * into v from public.orders where id=p_order_id for update;
 if not found then return false; end if;
 select role into v_role from public.tenant_users where tenant_id=v.tenant_id and user_id=auth.uid();
 if v_role is null then return false; end if;
 if v_role not in ('owner','admin','staff') then
  raise exception 'role % may not decide payment alerts', v_role using errcode='42501';
 end if;
 v_alert := case when v.payment_on_cancelled_at is not null then 'payment_on_cancelled_order'
   when v.payment_late_confirmed_at is not null then 'payment_late_confirmed' end;
 if v_alert is null or v.payment_alert_acknowledged_at is not null
    or ((v_alert='payment_on_cancelled_order' or v.status='cancelled') and p_decision<>'refund') then return false; end if;
 update public.orders set payment_alert_acknowledged_at=now(),payment_alert_acknowledged_by=auth.uid(),
   payment_alert_decision=p_decision,updated_at=now() where id=v.id;
 insert into public.order_payment_alert_events(tenant_id,order_id,alert,action,actor,decision,note)
 values(v.tenant_id,v.id,v_alert,'acknowledged',auth.uid(),p_decision,nullif(btrim(p_note),''));
 return true;
end $$;
revoke all on function public.acknowledge_payment_alert_v1(uuid,text,text) from public,anon;
grant execute on function public.acknowledge_payment_alert_v1(uuid,text,text) to authenticated;

-- F-11: clients and tenant members (anon/authenticated) may not write the payment alert columns
-- either; only the security-definer paths above do. Online payment status rules are unchanged.
create or replace function public.guard_online_payment_status() returns trigger
language plpgsql set search_path=public,pg_temp as $$
begin
 if current_user not in ('anon','authenticated') then return new; end if;
 if tg_op='INSERT' then
  if new.payment_method in ('stripe','paypal') and new.payment_status<>'pending' then
   raise exception 'online payment status is set by the payment provider only' using errcode='42501';
  end if;
  if new.payment_late_confirmed_at is not null or new.payment_on_cancelled_at is not null
     or new.payment_alert_acknowledged_at is not null or new.payment_alert_acknowledged_by is not null
     or new.payment_alert_decision is not null then
   raise exception 'payment alerts are set by the payment provider only' using errcode='42501';
  end if;
  return new;
 end if;
 if (old.payment_method in ('stripe','paypal') or new.payment_method in ('stripe','paypal'))
   and (new.payment_status is distinct from old.payment_status or new.payment_method is distinct from old.payment_method) then
  raise exception 'online payment status is set by the payment provider only' using errcode='42501';
 end if;
 if new.payment_late_confirmed_at is distinct from old.payment_late_confirmed_at
    or new.payment_on_cancelled_at is distinct from old.payment_on_cancelled_at then
  raise exception 'payment alerts are set by the payment provider only' using errcode='42501';
 end if;
 if new.payment_alert_acknowledged_at is distinct from old.payment_alert_acknowledged_at
    or new.payment_alert_acknowledged_by is distinct from old.payment_alert_acknowledged_by
    or new.payment_alert_decision is distinct from old.payment_alert_decision then
  raise exception 'payment alerts are acknowledged through acknowledge_payment_alert_v1 only' using errcode='42501';
 end if;
 return new;
end $$;
drop trigger orders_online_payment_status_guard on public.orders;
create trigger orders_online_payment_status_guard
 before insert or update of payment_status,payment_method,payment_late_confirmed_at,payment_on_cancelled_at,
   payment_alert_acknowledged_at,payment_alert_acknowledged_by,payment_alert_decision on public.orders
 for each row execute function public.guard_online_payment_status();
