-- Supabase breaking change of 2026-10-30 (changelog 45329, docs/DATA_API_GRANTS.md): new tables and sequences in public
-- no longer get the default grants for anon, authenticated and service_role. The production objects keep the grants
-- they already have, but a fresh database (preview branch, local supabase db reset) builds every object anew and so
-- would have none of the grants that earlier migrations left to the default privileges. This migration states those
-- grants explicitly, exactly as the old default privileges handed them out; in production it changes nothing.
-- Narrowing them is a separate decision: RLS stays the access control. Generated as the difference between all
-- migrations applied with the old and with the new default privileges (supabase/tests/data_api_grants/run.sh), so a
-- fresh database ends with the Data API grants production has on its tables and views. Sequences of identity columns
-- get no grants: an insert draws from them without any privilege on the sequence.

-- Tables
grant select, insert, update, delete on table public.categories to anon, authenticated, service_role;
grant select, insert, update, delete on table public.checkout_attempts to service_role;
grant select, insert, update, delete on table public.checkout_capabilities to service_role;
grant select, insert, update, delete on table public.checkout_webhook_events to service_role;
grant select, insert, update, delete on table public.customer_addresses to anon, authenticated, service_role;
grant select, insert, update, delete on table public.customers to anon, authenticated, service_role;
grant select, insert, update, delete on table public.food_additive_defaults to service_role;
grant select, insert, update, delete on table public.food_allergens to service_role;
grant select, insert, update, delete on table public.food_declaration_additives to service_role;
grant select, insert, update, delete on table public.food_declarations to service_role;
grant select, insert, update, delete on table public.kitchen_alert_settings_audit to service_role;
grant select, insert, update, delete on table public.loyalty_stamp_card_products to service_role;
grant select, insert, update, delete on table public.loyalty_stamp_cards to service_role;
grant select, insert, update, delete on table public.loyalty_stamp_redemptions to service_role;
grant select, insert, update, delete on table public.notification_template_defaults to service_role;
grant select, insert, update, delete on table public.ops_alert_runs to service_role;
grant select, insert, update, delete on table public.ops_alert_state to service_role;
grant select, insert, update, delete on table public.order_delivery_seen_audit to service_role;
grant select, insert, update, delete on table public.order_items to anon, authenticated, service_role;
grant select, insert, update, delete on table public.order_notification_outbox to service_role;
grant select, insert, update, delete on table public.order_notification_sweeper_status to service_role;
grant select, insert, update, delete on table public.order_payment_alert_events to service_role;
grant select, insert, update, delete on table public.orders to anon, authenticated, service_role;
grant select, insert, update, delete on table public.payments to anon, authenticated, service_role;
grant select, insert, update, delete on table public.platform_alert_settings to service_role;
grant select, insert, update, delete on table public.platform_audit_events to service_role;
grant select on table public.product_external_mappings to authenticated;
grant select, insert, update, delete on table public.product_external_mappings to service_role;
grant select, insert, update, delete on table public.product_option_group_items to anon, authenticated, service_role;
grant select, insert, update, delete on table public.product_option_group_products to anon, authenticated, service_role;
grant select, insert, update, delete on table public.product_option_groups to anon, authenticated, service_role;
grant select, insert, update, delete on table public.product_options to anon, authenticated, service_role;
grant insert, update, delete on table public.products to anon, authenticated;
grant select, insert, update, delete on table public.products to service_role;
grant select, insert, update, delete on table public.rate_limit_counters to service_role;
grant select, insert, update, delete on table public.rate_limit_denials to service_role;
grant select, insert, update, delete on table public.rate_limit_rules to service_role;
grant select, insert, update, delete on table public.rate_limit_secret to service_role;
grant select, insert, update, delete on table public.tenant_additives to service_role;
grant select, insert, update, delete on table public.tenant_admin_audit_events to service_role;
grant select, insert, update, delete on table public.tenant_alert_settings to service_role;
grant select on table public.tenant_delivery_settings to anon, authenticated;
grant select, insert, update, delete on table public.tenant_delivery_settings to service_role;
grant select, insert, update, delete on table public.tenant_delivery_zone_postal_codes to service_role;
grant select, insert, update, delete on table public.tenant_delivery_zones to service_role;
grant select, insert, update, delete on table public.tenant_email_settings to service_role;
grant select, insert, update, delete on table public.tenant_integration_secrets to service_role;
grant select, insert, update, delete on table public.tenant_integrations to service_role;
grant select, insert, update, delete on table public.tenant_invitations to service_role;
grant select, insert, update, delete on table public.tenant_kitchen_alert_devices to service_role;
grant select, insert, update, delete on table public.tenant_kitchen_alert_settings to service_role;
grant select, insert, update, delete on table public.tenant_legal_settings to service_role;
grant select, insert, update, delete on table public.tenant_legal_texts to service_role;
grant select, insert, update, delete on table public.tenant_notification_audit_events to service_role;
grant select, insert, update, delete on table public.tenant_notification_templates to service_role;
grant select, insert, update, delete on table public.tenant_opening_hours to anon, authenticated, service_role;
grant select, insert, update, delete on table public.tenant_order_acceptance to service_role;
grant select, insert, update, delete on table public.tenant_order_acceptance_events to service_role;
grant select, insert, update, delete on table public.tenant_order_number_counters to service_role;
grant select, insert, update, delete on table public.tenant_usage_events to anon, service_role;
grant insert, update, delete on table public.tenant_usage_events to authenticated;
grant select, insert, update, delete on table public.tenant_users to anon, authenticated, service_role;
grant select, insert, update, delete on table public.tenants to anon, service_role;
grant select, insert, delete on table public.tenants to authenticated;

-- Views
grant select, insert, update, delete on table public.tenant_usage_daily to anon, service_role;
grant insert, update, delete on table public.tenant_usage_daily to authenticated;
