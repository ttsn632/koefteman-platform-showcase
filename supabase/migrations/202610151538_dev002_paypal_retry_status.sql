-- DEV-002 Package C: prepared migration ONLY. Never apply to production without review.
-- PayPal retry status on the guest confirmation (F-06). A decline can end while the customer's
-- tab already shows "Zahlung wird geprüft" (an overlapping second return got in_progress), or
-- reconciliation can release a stale reservation later. The confirmation read now tells the
-- guest that nothing was captured and the same PayPal order may be approved again.
-- * resolve_checkout_reconciliation_v1 release_capture also records capture_released_at and
--   capture_release_reason, like release_paypal_capture_v1 on the return path.
-- * get_public_order_confirmation_v1 adds paymentRetryPossible, derived from that state. Still
--   scoped to the guest token; no account, reference or release reason is exposed.
create or replace function public.resolve_checkout_reconciliation_v1(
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
 update public.checkout_attempts set capture_started_at=null,capture_released_at=now(),capture_release_reason=p_outcome,
   updated_at=now(),reconciled_at=now(),reconcile_outcome=p_outcome where id=v.id;
 return true;
end $$;
revoke all on function public.resolve_checkout_reconciliation_v1(uuid,text,text) from public,anon,authenticated;
grant execute on function public.resolve_checkout_reconciliation_v1(uuid,text,text) to service_role;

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
 return jsonb_build_object('orderNumber',upper(left(replace(o.id::text,'-',''),8)),'orderName',o.friendly_name,
  'status',o.status,'paymentStatus',o.payment_status,'paymentMethod',o.payment_method,'orderType',o.order_type,
  'totalCents',o.total_cents,'currency',v_currency,'estimatedReadyAt',o.estimated_ready_at,'items',v_items,
  'paymentRetryPossible',v_retry);
end $$;
revoke all on function public.get_public_order_confirmation_v1(uuid,uuid,text) from public;
grant execute on function public.get_public_order_confirmation_v1(uuid,uuid,text) to anon,authenticated;
