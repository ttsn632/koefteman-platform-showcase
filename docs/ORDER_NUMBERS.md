# Bestellnummern

Jede Bestellung hat eine Bestellnummer `orders.order_number`, angezeigt als „Nr. 48213“. Migration: `supabase/migrations/202610171001_order_numbers.sql`, Tests: `supabase/tests/order_numbers/run.sh`.

Die Nummer ersetzt die früheren Bestellnamen („Sonnenschein 0001“, später „Feierabend-19AE1656“). Die erste Form zählte plattformweit hoch und verriet so die Gesamtzahl der Bestellungen. Die zweite hatte nur 32 Zufallsbits: Zwei Bestellungen eines Mandanten konnten denselben Namen bekommen, dann scheiterte die zweite Bestellung am eindeutigen Index und ging verloren.

## Wo sie erscheint

Shop: Bestätigung nach einer Barbestellung, Rückkehrseite nach Stripe oder PayPal, „Meine Bestellungen“ im Kundenkonto. Admin: Bestellliste, Theke, Küche, Lieferung, Abholungen, Banner für neue Bestellungen, Storno-Rückfrage, Benachrichtigungs-Log — überall dieselbe fortlaufende Bestellnummer, auch bei Theke-/Telefon-Bestellungen (`channel` `counter`/`phone`; `docs/THEKE.md`). HelloCash-Belegtext und Parkname nutzen dieselbe Nummer. E-Mails: Platzhalter `{{order_number}}` bzw. `{{bestellnummer}}` in den Kunden-Mails (Standardtexte: `docs/ORDER_NOTIFICATIONS.md`) und die Zahlungsalarme an das Restaurant.

Gäste und Kunden sehen die Nummer einer Online-Bestellung (Stripe, PayPal) erst, wenn sie bezahlt ist (`payment_status` `paid`, später auch `refunded`) oder das Restaurant sie angenommen hat (Status ab `confirmed`, außer `cancelled`). Solange die Zahlung noch offen ist, steht dort „Bestellnummer folgt nach Zahlung“: auf der Rückkehrseite, in „Meine Bestellungen“ und, falls eine Kunden-Mail so früh käme, in der Mail. Offen heißt: nicht storniert, `payment_status` `pending` oder `authorized` und ein laufender Checkout (Gast-Token noch gültig, eine PayPal-Erfassung läuft oder der Zahlungsversuch ist jünger als 3 Stunden, so lange gilt eine PayPal-Freigabe; Stripe-Sitzungen enden nach rund 31 Minuten). Eine stornierte, fehlgeschlagene oder abgebrochene Online-Bestellung bekommt nie eine Nummer und zeigt gar keine Nummernzeile, auch nicht auf der Rückkehrseite in den Zuständen fehlgeschlagen, abgebrochen oder unterbrochen. Die Datenbank liefert dafür `payment_open` (Kundenliste) bzw. `paymentOpen` (Bestätigung), berechnet in `customer_payment_open(orders)`. Eine Barbestellung zeigt ihre Nummer sofort. Admin, Küche, Lieferung und die Zahlungsalarme an das Restaurant zeigen die Nummer immer. Die Regel steht an einer Stelle in der Datenbank (`customer_order_number(orders)`).

## Vergabe

- Die Datenbank vergibt die Nummer beim Anlegen der Bestellung (Trigger `orders_assign_order_number`), egal über welchen Weg die Bestellung entsteht. Ein mitgeschickter Wert wird überschrieben, eine vergebene Nummer lässt sich nicht mehr ändern (`orders_order_number_guard`, auch nicht als `postgres`).
- Pro Mandant gibt es eine Zählerzeile in `tenant_order_number_counters`. Die Bestellung erhöht sie unter der Zeilensperre ihrer Transaktion. Gleichzeitige Bestellungen eines Mandanten warten kurz aufeinander, statt zu kollidieren. Die erste Bestellung eines neuen Mandanten legt die Zeile an.
- Eindeutig pro Mandant (`orders_tenant_order_number_uidx`), streng aufsteigend in der Reihenfolge der Vergabe, nie wiederverwendet. Wird eine Bestellung zurückgerollt (z. B. wegen fehlender Allergenangaben), rollt auch der Zähler zurück; keine gespeicherte Bestellung teilt eine Nummer mit einer anderen.
- Bestehende Bestellungen bekamen ihre Nummer bei der Migration nach demselben Verfahren, je Mandant in der Reihenfolge von `created_at`. `updated_at` blieb dabei unverändert. `friendly_name` bleibt als Historie in der Tabelle, wird aber nicht mehr erzeugt oder angezeigt.

## Bestellmenge bleibt verborgen

- Jeder Mandant startet bei einem zufälligen Wert zwischen 10000 und 89999.
- Jede Bestellung erhöht die Nummer um einen zufälligen Schritt zwischen 1 und `step_max`. `step_max` ist pro Mandant zufällig (4 bis 16) und nur in der Datenbank bekannt; die Tabelle ist für `anon` und `authenticated` gesperrt.
- Wer zwei eigene Bestellnummern vergleicht, sieht also nur eine Differenz: 800 können 50 oder 300 Bestellungen bedeuten.
- Unbezahlte Online-Bestellungen verraten keine Nummer (siehe oben). Sonst könnte jemand anonym Stripe- oder PayPal-Bestellungen anlegen, nie bezahlen und aus den Nummern kostenlos die Schrittweite und damit das Tagesvolumen schätzen.
- Grenze: Wer genug echte Bestellungen aufgibt, die bezahlt oder angenommen werden (oder Barbestellungen, die sofort eine Nummer zeigen), kann aus den Abständen die mittlere Schrittweite schätzen und mit zwei Bestellungen im Abstand eines Tages das Volumen grob hochrechnen (etwa ±5 % bei 20 bis 30 Proben). Dagegen schützt das Verfahren nicht. Die Bremse für Bestellungen pro Anschluss (`docs/MISSBRAUCHSSCHUTZ.md`) macht das Sammeln vieler Proben langsamer, verhindert es aber nicht.

## Rechtliche Einordnung (keine Rechtsberatung)

Die Bestellnummer ist keine Rechnungsnummer. Für Rechnungen verlangt § 14 Abs. 4 Satz 1 Nr. 4 UStG „eine fortlaufende Nummer mit einer oder mehreren Zahlenreihen, die zur Identifizierung der Rechnung vom Rechnungsaussteller einmalig vergeben wird“. Nach dem Umsatzsteuer-Anwendungserlass (Abschnitt 14.5 Abs. 10 UStAE) kommt es darauf an, dass die Nummer einmalig ist; eine lückenlose Folge ist nicht zwingend. Die Bestellnummer erfüllt diese Eigenschaften (einmalig je Mandant, aufsteigend, Lücken erlaubt), so dass ein späterer Rechnungsnummernkreis dasselbe Verfahren nutzen könnte.

Stand heute stellt die Plattform **keine Rechnungen** aus. Die Bestell-E-Mails sind Bestätigungen, keine Rechnungen. Zahlungsbelege von Stripe oder PayPal kommen, falls im jeweiligen Konto eingeschaltet, vom Zahlungsanbieter. Kassenbelege aus Online-Bestellungen bucht und signiert die Kasse (helloCash), wenn das Restaurant es einschaltet (`docs/BELEGE_KASSE.md`); die Bestellnummer steht dort im Belegtext, die Belegnummer vergibt die Kasse. Pflichten rund um Kassenbelege betreffen diese Nummer nicht. Vor der Einführung von Rechnungen die Anforderungen mit der Steuerberatung klären.

## API und KI

`order_number` ist eine Spalte von `orders`. Teammitglieder lesen sie nach Rolle direkt aus der Tabelle. Kunden lesen ihre Bestellungen über `list_customer_orders_v1(p_tenant_id)` (Feld `order_number`, `null` solange die Nummer verborgen ist, und `payment_open`); direkt aus der Tabelle sehen sie nur Bestellungen, deren Nummer sie sehen dürfen. Die RPCs geben sie als Text `orderNumber` zurück: `list_order_notifications_v1` und `get_order_notification_payload_v1` immer (dort zusätzlich `customerOrderNumber` für die Kunden-Mail), `create_public_order_secure_v1` und `get_public_order_confirmation_v1` nur, wenn der Gast sie sehen darf, sonst `null`. Es gibt nichts einzustellen; niemand kann eine Nummer setzen oder ändern. `{{order_name}}` in bestehenden Mandanten-Vorlagen gibt jetzt die Bestellnummer aus.

## Offene Punkte

- Nummernformat pro Mandant einstellbar (Präfix, Stellenzahl), im Admin und über die API.
- Bei Stripe und PayPal heißt die Position „Bestellung bei …“ ohne Nummer; mit Nummer wäre der Abgleich im Dashboard leichter.
- Mandanten-Vorlagen, die selbst `#{{order_number}}` schreiben, zeigen „#48213“. Die Standardtexte sagen „Nr.“; eigene Texte passt der Mandant im Admin an.
- Suche nach Bestellnummer im Admin.
