-- Remove production-only leftovers of the first friendly-names version (522f138) and of an outbox iteration.
-- Production still names every order through the v1 trigger orders_assign_friendly_name ("Wort 0001" from a
-- platform-wide sequence, unique through a global index); after this file the v2 trigger orders_set_friendly_name
-- from 202609160003 names new orders, and existing names stay (unique per tenant via orders_tenant_friendly_name_uidx).
-- enqueue_order_preparation_notification has no trigger since 202609160001 and posts without a dispatch token.
-- Fresh databases never had any of these objects, so every statement is IF EXISTS and this file is a no-op there.
drop trigger if exists orders_assign_friendly_name on public.orders;
drop function if exists public.assign_order_friendly_name();
drop index if exists public.orders_friendly_name_unique_idx;
drop sequence if exists public.order_friendly_name_seq;
drop function if exists public.enqueue_order_preparation_notification();
