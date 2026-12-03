-- DEV-002 / AP5: prepared migration ONLY. Never apply to production without review.
-- DB-10: the payment status of a Stripe/PayPal order changes only through the verified
-- provider paths (security-definer RPCs such as apply_checkout_event_v2 and the
-- reconciliation RPCs). Direct writes by clients and tenant members (roles anon and
-- authenticated, e.g. PostgREST under orders_member_access) may neither change it, nor move
-- an order into or out of an online payment method, nor insert a non-pending online order.
-- Cash confirmation and status, ETA and cancel updates stay allowed.
create function public.guard_online_payment_status() returns trigger
language plpgsql set search_path=public,pg_temp as $$
begin
 if current_user not in ('anon','authenticated') then return new; end if;
 if tg_op='INSERT' then
  if new.payment_method in ('stripe','paypal') and new.payment_status<>'pending' then
   raise exception 'online payment status is set by the payment provider only' using errcode='42501';
  end if;
 elsif (old.payment_method in ('stripe','paypal') or new.payment_method in ('stripe','paypal'))
   and (new.payment_status is distinct from old.payment_status or new.payment_method is distinct from old.payment_method) then
  raise exception 'online payment status is set by the payment provider only' using errcode='42501';
 end if;
 return new;
end $$;
create trigger orders_online_payment_status_guard
 before insert or update of payment_status,payment_method on public.orders
 for each row execute function public.guard_online_payment_status();
