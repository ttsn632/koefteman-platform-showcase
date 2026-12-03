-- DEV-002 Package C: prepared migration ONLY. Never apply to production without review.
-- PayPal return robustness (independent review F-06). Additive: reserve_paypal_capture_v1 stays
-- for the Worker that is live until this release is deployed.
-- * reserve_paypal_capture_v2 tells the Worker why a return cannot be captured (already paid,
--   capture in progress, failed, cancelled), so every return ends on a shop page, never on JSON,
--   and a repeated return after a successful capture lands on the success page again.
-- * Every reservation gets the next sequence number. The Worker derives the PayPal-Request-Id
--   from it, so a capture retried after a decline is not answered from PayPal's idempotency cache.
-- * release_paypal_capture_v1 clears the reservation after PayPal definitively refused the
--   capture (nothing was captured), so the customer can approve again with another funding
--   source. The sequence guard keeps a late Worker from clearing a newer reservation.
alter table public.checkout_attempts
  add column capture_sequence integer not null default 0,
  add column capture_released_at timestamptz,
  add column capture_release_reason text;
comment on column public.checkout_attempts.capture_release_reason is
  'Why the last PayPal capture reservation was released after a definitive provider refusal (DEV-002 F-06), e.g. instrument_declined.';

-- Lock order attempt -> order, as every other checkout RPC (F-08). Only the payer knows the
-- PayPal reference, so an unknown or foreign reference learns nothing about the order.
create function public.reserve_paypal_capture_v2(
 p_order_id uuid,p_tenant_id uuid,p_reference text
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.checkout_attempts%rowtype; v_status public.payment_status; v_order_status public.order_status; begin
 select * into v from public.checkout_attempts
 where order_id=p_order_id and tenant_id=p_tenant_id and provider='paypal' and provider_reference=p_reference for update;
 if not found then return jsonb_build_object('outcome','unknown'); end if;
 select payment_status,status into v_status,v_order_status from public.orders
 where id=p_order_id and tenant_id=p_tenant_id for update;
 if not found then return jsonb_build_object('outcome','unknown'); end if;
 if v_order_status='cancelled' then return jsonb_build_object('outcome','cancelled'); end if;
 if v_status='paid' or v.status='paid' then return jsonb_build_object('outcome','paid'); end if;
 if v_status in ('failed','refunded') or v.status='failed' then return jsonb_build_object('outcome','failed'); end if;
 if v_status<>'pending' or v.status<>'ready' or v.capture_started_at is not null then
  return jsonb_build_object('outcome','in_progress');
 end if;
 update public.checkout_attempts set capture_started_at=now(),capture_sequence=capture_sequence+1,updated_at=now()
 where id=v.id returning * into v;
 return jsonb_build_object('outcome','reserved','id',v.id,'account',v.provider_account,
   'amountCents',v.amount_cents,'currency',v.currency,'sequence',v.capture_sequence);
end $$;
revoke all on function public.reserve_paypal_capture_v2(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.reserve_paypal_capture_v2(uuid,uuid,text) to service_role;

create function public.release_paypal_capture_v1(
 p_attempt_id uuid,p_sequence integer,p_reason text
) returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare v public.checkout_attempts%rowtype; v_status public.payment_status; begin
 if p_sequence is null or p_reason is null or p_reason !~ '^[a-z_]{1,64}$' then return false; end if;
 select * into v from public.checkout_attempts where id=p_attempt_id for update;
 if not found or v.provider<>'paypal' or v.status<>'ready' or v.capture_started_at is null
    or v.capture_sequence<>p_sequence then return false; end if;
 select payment_status into v_status from public.orders where id=v.order_id and tenant_id=v.tenant_id for update;
 if v_status is distinct from 'pending' then return false; end if;
 update public.checkout_attempts set capture_started_at=null,capture_released_at=now(),
   capture_release_reason=p_reason,updated_at=now()
 where id=v.id;
 return true;
end $$;
revoke all on function public.release_paypal_capture_v1(uuid,integer,text) from public,anon,authenticated;
grant execute on function public.release_paypal_capture_v1(uuid,integer,text) to service_role;

-- F-14: PayPal capture webhooks do not always carry resource.payee. The Worker verifies the
-- event's signature first; the PayPal order ID it names is unique, so the account is taken from
-- the attempt that owns it. apply_checkout_event_v2 still checks amount and currency.
create function public.paypal_reference_account_v1(p_reference text)
returns text language sql stable security definer set search_path=public,pg_temp as $$
 select provider_account from public.checkout_attempts where provider='paypal' and provider_reference=p_reference
$$;
revoke all on function public.paypal_reference_account_v1(text) from public,anon,authenticated;
grant execute on function public.paypal_reference_account_v1(text) to service_role;
