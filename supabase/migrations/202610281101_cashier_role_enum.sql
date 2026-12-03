-- Role "Kasse" (cashier): the tablet at the counter that keeps Bestellungen open (docs/KASSE.md).
-- Only the enum value lives here: Postgres refuses a new enum value inside the transaction that added it, and every
-- migration file is applied as one transaction (DEV-002 release runbook B5). 202610281102_cashier_role.sql grants
-- the role its rights.
alter type public.user_role add value if not exists 'cashier';
