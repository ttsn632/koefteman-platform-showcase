-- Role "Verkäufer" (seller): read-only access for an external seller who shows the system (docs/VORFUEHRMODUS.md).
-- Only the enum value lives here: Postgres refuses a new enum value inside the transaction that added it, and every
-- migration file is applied as one transaction (DEV-002 release runbook B5). 202612021902_demo_mode.sql and
-- 202612021903_seller_role.sql use it.
alter type public.user_role add value if not exists 'seller';
