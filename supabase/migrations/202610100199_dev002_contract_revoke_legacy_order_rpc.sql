-- DEV-002 Package A (F-03): CONTRACT migration. Prepared ONLY; never apply to production without review.
-- Apply it LAST, only after the ordering Worker whose client calls create_public_order_secure_v1 is
-- live (docs/security/DEV-002-RELEASE-RUNBOOK.md). Until then the live client still calls
-- create_public_order_v1, and revoking it earlier makes every order fail, cash included.
-- create_public_order_secure_v1 is SECURITY DEFINER and keeps calling the legacy function as owner.
-- Every earlier replacement of create_public_order_v1 re-granted it to anon/authenticated: a later
-- migration that replaces it must not re-grant it.
revoke all on function public.create_public_order_v1(uuid,jsonb,text,public.payment_method,text,jsonb,jsonb) from public, anon, authenticated;
