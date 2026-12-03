-- Shop header info line (v2): the restaurant states how long pickup and delivery usually take, in minutes.
-- Both are optional; the shop shows "Abholung ca. N Min." / "Lieferung ca. N Min." only when a value is set.
-- The storefront reads them with the public tenant row (policy tenants_public_storefront); owners and admins edit
-- them in Einstellungen -> Öffnungszeiten through the existing tenants update policy (tenants_update_manager).
alter table public.tenants
  add column if not exists pickup_minutes smallint check (pickup_minutes between 1 and 240),
  add column if not exists delivery_minutes smallint check (delivery_minutes between 1 and 240);

grant update (pickup_minutes, delivery_minutes) on public.tenants to authenticated;
