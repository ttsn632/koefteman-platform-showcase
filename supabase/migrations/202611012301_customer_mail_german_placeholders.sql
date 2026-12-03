-- Customer mails: the platform default texts use the German placeholders of the v2 editor (docs/ORDER_NOTIFICATIONS.md
-- "Kunden-E-Mails"). Prepared migration ONLY. Never apply to production without review.
--
-- The editor's placeholder chips are German ({{vorname}}, {{bestellnummer}}, {{uhrzeit}}, {{betrieb}} …, added in
-- 202611011731); the default texts it shows still used the original names. This switches only the platform defaults in
-- notification_template_defaults, with the same wording:
--   {{customer_name}} → {{vorname}} (the greeting "Hallo …," as in the v2 prototype), {{brand_name}} → {{betrieb}},
--   {{order_number}} → {{bestellnummer}}, {{ready_time}} → {{uhrzeit}}, {{order_items}} → {{bestellung}},
--   {{order_total}} → {{summe}}, {{order_vat}} → {{mwst}}.
-- Texts a tenant saved (tenant_notification_templates) are not touched. The original placeholders keep working in
-- every text (supabase/functions/_shared/customer-mail.ts renders both names, notification_placeholders_valid accepts
-- both). The order-notifications function must already render the German names (customer-mail.ts of 202611011731)
-- when this runs, or the default mails would show empty values.

update public.notification_template_defaults
   set subject = replace(replace(replace(replace(replace(replace(replace(subject,
         '{{customer_name}}', '{{vorname}}'), '{{brand_name}}', '{{betrieb}}'), '{{order_number}}', '{{bestellnummer}}'),
         '{{ready_time}}', '{{uhrzeit}}'), '{{order_items}}', '{{bestellung}}'), '{{order_total}}', '{{summe}}'), '{{order_vat}}', '{{mwst}}'),
       body = replace(replace(replace(replace(replace(replace(replace(body,
         '{{customer_name}}', '{{vorname}}'), '{{brand_name}}', '{{betrieb}}'), '{{order_number}}', '{{bestellnummer}}'),
         '{{ready_time}}', '{{uhrzeit}}'), '{{order_items}}', '{{bestellung}}'), '{{order_total}}', '{{summe}}'), '{{order_vat}}', '{{mwst}}');
