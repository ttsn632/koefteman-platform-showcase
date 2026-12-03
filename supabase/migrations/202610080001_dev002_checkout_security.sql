-- DEV-002: prepared migration ONLY. Never apply to production without review.
-- Expand step: the old public RPC stays callable so the live client keeps working until the new
-- Worker is deployed. Its revoke is the separate contract migration
-- 202610100199_dev002_contract_revoke_legacy_order_rpc.sql (docs/security/DEV-002-RELEASE-RUNBOOK.md).
create table public.checkout_capabilities (
  order_id uuid primary key references public.orders(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id),
  token_hash bytea not null unique,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create table public.checkout_attempts (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders(id) on delete cascade,
  tenant_id uuid not null references public.tenants(id),
  provider text not null check (provider in ('stripe','paypal')),
  status text not null default 'reserved' check (status in ('reserved','ready','paid','failed')),
  amount_cents integer not null check (amount_cents > 0),
  currency text not null,
  provider_account text not null,
  provider_reference text unique,
  approval_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.checkout_webhook_events (
  provider text not null,
  provider_account text not null,
  event_id text not null,
  attempt_id uuid not null references public.checkout_attempts(id),
  created_at timestamptz not null default now(),
  primary key (provider, provider_account, event_id)
);
alter table public.checkout_capabilities enable row level security;
alter table public.checkout_attempts enable row level security;
alter table public.checkout_webhook_events enable row level security;
revoke all on public.checkout_capabilities, public.checkout_attempts, public.checkout_webhook_events from public, anon, authenticated;

-- Generate token in the same transaction as order creation, without exposing a reusable order-only RPC.
create function public.create_public_order_secure_v1(
  p_tenant_id uuid, p_customer jsonb, p_order_type text,
  p_payment_method public.payment_method, p_notes text,
  p_delivery_address jsonb, p_items jsonb
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id uuid; v_token text; begin
  v_id := public.create_public_order_v1(p_tenant_id,p_customer,p_order_type,p_payment_method,p_notes,p_delivery_address,p_items);
  if p_payment_method in ('stripe','paypal') then
    v_token := encode(extensions.gen_random_bytes(32),'hex');
    insert into public.checkout_capabilities(order_id,tenant_id,token_hash,expires_at)
    values(v_id,p_tenant_id,extensions.digest(v_token,'sha256'),now()+interval '15 minutes');
  end if;
  return jsonb_build_object('orderId',v_id,'checkoutToken',v_token);
end $$;
revoke all on function public.create_public_order_secure_v1(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb) from public;
grant execute on function public.create_public_order_secure_v1(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb) to anon, authenticated;

-- Service-role-only, serialized capability claim. Retried token returns the same attempt;
-- the Worker must never create a second provider session for an existing attempt.
create function public.claim_checkout_attempt_v1(
  p_order_id uuid, p_tenant_id uuid, p_token text, p_provider text
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_cap public.checkout_capabilities%rowtype; v_order public.orders%rowtype;
v_attempt public.checkout_attempts%rowtype; v_account text; v_currency text; v_may_initiate boolean := false; begin
  if p_token is null or length(p_token) <> 64 or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
  select * into v_cap from public.checkout_capabilities
    where order_id=p_order_id and tenant_id=p_tenant_id and token_hash=extensions.digest(p_token,'sha256')
    for update;
  if not found or v_cap.expires_at <= now() then return null; end if;
  select * into v_order from public.orders where id=p_order_id and tenant_id=p_tenant_id for update;
  if not found or v_order.payment_method::text<>p_provider or v_order.total_cents<=0
     or v_order.payment_status in ('paid','refunded','failed') then return null; end if;
  select i.external_account_id,t.currency into v_account,v_currency
    from public.tenant_integrations i join public.tenants t on t.id=i.tenant_id
    where i.tenant_id=p_tenant_id and i.provider=p_provider and i.status='connected'
      and t.is_active and i.external_account_id is not null;
  if v_account is null then return null; end if;
  select * into v_attempt from public.checkout_attempts where order_id=p_order_id for update;
  if not found then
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
revoke all on function public.claim_checkout_attempt_v1(uuid,uuid,text,text) from public,anon,authenticated;
grant execute on function public.claim_checkout_attempt_v1(uuid,uuid,text,text) to service_role;

create function public.complete_checkout_attempt_v1(
 p_attempt_id uuid,p_reference text,p_url text
) returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.checkout_attempts%rowtype; begin
 select * into v from public.checkout_attempts where id=p_attempt_id for update;
 if not found or v.status not in ('reserved','ready') or p_reference is null or p_url is null then return false; end if;
 if v.provider_reference is not null and (v.provider_reference<>p_reference or v.approval_url<>p_url) then return false; end if;
 update public.checkout_attempts set provider_reference=p_reference,approval_url=p_url,status='ready',updated_at=now() where id=p_attempt_id;
 update public.orders set external_reference=p_reference where id=v.order_id and tenant_id=v.tenant_id and payment_status='pending';
 return true;
end $$;
revoke all on function public.complete_checkout_attempt_v1(uuid,text,text) from public,anon,authenticated;
grant execute on function public.complete_checkout_attempt_v1(uuid,text,text) to service_role;

-- Signed webhook events must be validated by Worker before calling this RPC.
-- The DB checks provider/account/reference and monotone payment transitions.
create function public.apply_checkout_event_v1(
 p_provider text,p_account text,p_event_id text,p_reference text,
 p_amount_cents integer,p_currency text,p_new_status public.payment_status
) returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.checkout_attempts%rowtype; v_current public.payment_status; begin
 if p_event_id is null or p_reference is null or p_new_status not in ('pending','paid','failed') then return false; end if;
 select * into v from public.checkout_attempts
 where provider=p_provider and provider_account=p_account and provider_reference=p_reference for update;
 if not found or v.amount_cents<>p_amount_cents or v.currency<>upper(p_currency) then return false; end if;
 insert into public.checkout_webhook_events(provider,provider_account,event_id,attempt_id)
 values(p_provider,p_account,p_event_id,v.id) on conflict do nothing;
 if not found then return true; end if;
 select payment_status into v_current from public.orders where id=v.order_id and tenant_id=v.tenant_id for update;
 if v_current in ('paid','refunded') or (v_current='failed' and p_new_status='pending') then return true; end if;
 update public.orders set payment_status=p_new_status,updated_at=now()
 where id=v.order_id and tenant_id=v.tenant_id;
 update public.checkout_attempts set status=case when p_new_status='paid' then 'paid' when p_new_status='failed' then 'failed' else status end,updated_at=now() where id=v.id;
 return true;
end $$;
revoke all on function public.apply_checkout_event_v1(text,text,text,text,integer,text,public.payment_status) from public,anon,authenticated;
grant execute on function public.apply_checkout_event_v1(text,text,text,text,integer,text,public.payment_status) to service_role;

-- Serialize PayPal return/capture. A stale reservation is NOT automatically retried:
-- the provider must be reconciled first to prevent a second capture.
alter table public.checkout_attempts
  add column capture_started_at timestamptz;
create function public.reserve_paypal_capture_v1(
 p_order_id uuid,p_tenant_id uuid,p_reference text
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.checkout_attempts%rowtype; v_status public.payment_status; begin
 select * into v from public.checkout_attempts
 where order_id=p_order_id and tenant_id=p_tenant_id and provider='paypal'
   and provider_reference=p_reference and status='ready' for update;
 if not found or v.capture_started_at is not null then return null; end if;
 select payment_status into v_status from public.orders
 where id=p_order_id and tenant_id=p_tenant_id for update;
 if v_status<>'pending' then return null; end if;
 update public.checkout_attempts set capture_started_at=now() where id=v.id;
 return jsonb_build_object('id',v.id,'account',v.provider_account,
   'amountCents',v.amount_cents,'currency',v.currency);
end $$;
revoke all on function public.reserve_paypal_capture_v1(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.reserve_paypal_capture_v1(uuid,uuid,text) to service_role;
