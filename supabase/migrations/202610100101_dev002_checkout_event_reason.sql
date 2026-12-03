-- DEV-002 Package A (F-04): prepared migration ONLY. Never apply to production without review.
-- Additive and read-only: explains why apply_checkout_event_v2 returned false for a verified
-- provider event. The Worker acknowledges such events with 2xx (a 4xx makes Stripe and PayPal retry
-- for days and can get the endpoint disabled) and logs this reason code instead.
-- unknown_reference: no attempt and no order carries the reference (e.g. a session the restaurant
--   created outside the platform); nothing to do.
-- legacy_order: an order created before DEV-002 (external_reference, no attempt); reconcile by hand.
-- account_mismatch / amount_mismatch / currency_mismatch / not_applied: alert, someone must look.
create function public.explain_checkout_event_v1(
 p_provider text,p_account text,p_reference text,p_amount_cents integer,p_currency text
) returns text language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v public.checkout_attempts%rowtype; begin
 if p_provider is null or p_provider not in ('stripe','paypal') or p_reference is null then return 'invalid_event'; end if;
 select * into v from public.checkout_attempts where provider=p_provider and provider_reference=p_reference;
 if not found then
  if exists(select 1 from public.orders where external_reference=p_reference and payment_method::text=p_provider) then
   return 'legacy_order';
  end if;
  return 'unknown_reference';
 end if;
 if v.provider_account is distinct from p_account then return 'account_mismatch'; end if;
 if v.amount_cents is distinct from p_amount_cents then return 'amount_mismatch'; end if;
 if v.currency is distinct from upper(p_currency) then return 'currency_mismatch'; end if;
 return 'not_applied';
end $$;
revoke all on function public.explain_checkout_event_v1(text,text,text,integer,text) from public,anon,authenticated;
grant execute on function public.explain_checkout_event_v1(text,text,text,integer,text) to service_role;
