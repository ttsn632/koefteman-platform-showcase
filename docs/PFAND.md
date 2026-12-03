# Pfand je Produkt

Stand: 04.11.2026. Entscheidung des Inhabers vom 04.11.2026 („okey“ zur Empfehlung): Pfand je Produkt als eigenes Feld, im Shop „zzgl. 0,25 € Pfand“, auf Beleg/Bon und an der Theke als eigene Position zu 19 % MwSt., nie in Preisformel oder Einkaufspreis (EK). Usta liest im Sortiment die Spalte „Pfand“. Getränke können zuerst ohne Pfand angelegt und das Pfand später ergänzt werden.

Migrationen: `supabase/migrations/202611032301_product_deposit.sql` (Feld, Preislauf, Bestellungen, MwSt., Theke, Beleg-Kontext, Bestätigung, E-Mail), `supabase/migrations/202611032302_usta_deposit.sql` (Usta). Tests: `supabase/tests/product_deposit/run.sh`, `node --test packages/orders/tests/receipt.test.mjs apps/ordering/tests/cart-quote.test.mjs apps/admin/tests/counter.test.mjs apps/admin/tests/usta-deposit-ui.test.mjs packages/agents/tests/deposit.test.mjs packages/agents/tests/cost-basis.test.mjs supabase/tests/vat_display/order-mail.test.mjs`, Eval-Fall `menu-table.pfand-column` (`docs/USTA_TESTKUECHE.md`).

## Wo das Pfand steht

| Stelle | Was |
|---|---|
| Admin, Sortiment → Produkt | Feld **„Pfand (€)“** neben dem Bruttopreis (Inhaber, Admin; 0 bis 100 €, leer = kein Pfand). Die Produktliste zeigt „zzgl. 0,25 € Pfand“ unter dem Preis. |
| Shop (alle Themes) | Produktkarte: „zzgl. 0,25 € Pfand“ direkt über dem Preis, damit die Preise einer Reihe auf einer Höhe stehen (Inhaber 30.11.2026); Produktfenster: unter bzw. neben dem Preis. Warenkorb (auch die Warenkorb-Leiste neben der Karte), Kasse und Kundenkonto: eigene Zeile **„Pfand“** über „Gesamt“ mit dem Pfand aus `quote_cart_v1` (also auch dem der Options- und Menü-Produkte); bis der Server antwortet, nur das Pfand der Produkte selbst. Bestätigung (Barzahlung und nach der Online-Zahlung) und Bestätigungs-E-Mail ebenso. |
| Theke | Jede Position bringt ihr Pfand mit; eine Zeile „Pfand (19 % MwSt.)“ über der Summe, die Summe (Bar, Karte, SumUp) enthält es. |
| Beleg / Bon (HelloCash) | Eigene Position „Pfand“ zu 19 % nach der Bestellzeile, mit deren Menge (`docs/BELEGE_KASSE.md`). |
| Admin, Bestelldetail | Zeile „Pfand“ über „Gesamt“. |

## Rechnung (Server)

- **Gespeichert**: `products.deposit_cents` (je Stück, 0 = keins). Lesbar wie der Preis (Shop und Admin), schreiben dürfen es Inhaber und Admin wie die übrigen Preisfelder (Personal nur die Shop-Schalter, `products_staff_update_guard`).
- **Je Bestellzeile** (`price_cart`, `line_deposit_cents`): das Pfand des Produkts plus das Pfand jedes Produkts, das eine Option oder ein Menü-Bestandteil der Zeile ist (eine Cola im Menü oder als Option bringt ihr Pfand mit), je Stück. Eine Treueprämie behält ihr Pfand (Pfand ist kein Preis). Eine Größen-Option, deren Produkt selbst ein Pfand trägt, zählt es zusätzlich; Größen-Produkte deshalb ohne Pfand führen.
- **Bestellung**: `order_items.deposit_cents` (je Stück) und `orders.deposit_cents` (Summe) schreibt nur der Server (`create_public_order_v2`, `create_counter_order_v1`); der Browser schickt kein Pfand (ein Schlüssel im Kontext wird abgelehnt, einer an der Zeile nicht gelesen). Eine Zeile, die ein Inhaber selbst anlegt, bekommt das Pfand des Produkts (wie den Steuersatz); danach ändert die API weder das Pfand einer Zeile noch das einer Bestellung.
- **Gesamt**: `orders.total_cents` enthält das Pfand. Damit enthalten es die Online-Zahlung (Stripe/PayPal: `checkout_attempts.amount_cents = total_cents`), der Beleg und jede Statistik, die den Bestellwert liest. `subtotal_cents` bleibt die Ware.
- **Nie auf das Pfand**: Mindestbestellwert, Aktionen, Gutscheine, Guthaben und die Aufteilung der Liefergebühr rechnen nur mit der Ware. Preisformel, Einkaufspreis, Wareneinsatz und Deckungsbeitrag (Kalkulation) kennen das Pfand nicht.
- **MwSt.**: Das Pfand ist ein eigener Teil zu 19 % (`deposit_tax_rate()`), der der MwSt.-Aufteilung zugeschlagen wird, nachdem die Liefergebühr auf die Ware verteilt ist (`cart_vat_breakdown`, `order_vat_breakdown`). Beispiel: Köfte 7,50 € (7 %) und 2 × Cola 2,50 € (19 %, Pfand 0,25 €): Ware 12,50 €, Pfand 0,50 €, Gesamt 13,00 €; 7 %: 7,50 € (MwSt. 0,49 €), 19 %: 5,50 € (MwSt. 0,88 €).
- **Antworten**: `quote_cart_v1` nennt je Zeile `depositCents` (je Stück) und gesamt `depositCents`; `get_public_order_confirmation_v1` und `get_order_notification_payload_v1` nennen `depositCents` der Bestellung und je Position; `order_receipt_job_context_v1` je Position und Bestellung.

## HelloCash

Das Pfand geht als **freie Position ohne Artikel** an HelloCash (Name „Pfand“, Brutto je Stück, 19 %, Menge der Bestellzeile), so wie schon die Liefergebühr. Ein eigener Pfand-Artikel in HelloCash ist dafür nicht nötig und wird nicht angelegt; die Artikel-Übertragung (`products_integration_sync`) sieht das Pfand nicht, der Reaktivierungs-Schutz (`202611030101`) bleibt unverändert. Ein unklares Kassieren wird wie bisher nur einem Beleg mit gleichem Betrag und gleicher Aufteilung je Satz zugeordnet; beides enthält das Pfand.

## Usta

`docs/USTA_SORTIMENT.md` „Pfand“: Eine Spalte „Pfand“ (auch „Pfand €“, „Pfand (brutto)“, „Flaschenpfand“) einer Karte als Tabelle gibt jedem neuen Produkt sein Pfand mit (Karte: „Pfand 0,25 €“) und schlägt es für bestehende Produkte als Änderung vor (vorher → nachher, „0“ entfernt es; Annehmen setzt es wie das Feld im Produkt). Für ein einzelnes Produkt nennt die Person das Pfand im Chat („Cola hat 0,25 € Pfand“); Usta übernimmt nur einen Betrag, der in ihrem Text steht, und entfernt ein Pfand nur, wenn die Person es ausdrücklich sagt („ohne Pfand“).

## Nicht enthalten

- Pfand-Rücknahme (Leergut), Pfand-Gutschriften.
- Preisänderungen.
- Ein Pfand je Größe im Menü-Entwurf: Usta liest das Pfand aus der Zeile eines Produkts ohne Größen; Größen bekommen es im Produkt.
