# Preisberechnung (ein Preislauf für Warenkorb und Bestellung)

Stand: 24.10.2026 (Plan Phase B, PR B1 und B2; Phase E, E3). Migrationen: `supabase/migrations/202610231002_price_cart.sql`, Aktionen und Coupons `supabase/migrations/202610231501_promotions.sql` (`docs/AKTIONEN_COUPONS.md`), Menü-Preismodi, Aktions-Prioritäten und Guthaben `supabase/migrations/202610241703_price_run_rewards.sql` (`docs/MENUES.md`, `docs/GUTHABEN_PUNKTE.md`), Prioritäten nach Handynummer-Bestätigung `supabase/migrations/202610241802_cart_promotions_priority.sql`. Shop: `apps/ordering/src/cartQuote.ts`, `apps/ordering/src/useCartQuote.ts`. Tests: `supabase/tests/price_cart/run.sh` (Golden-Test), `node --test apps/ordering/tests/cart-quote.test.mjs apps/ordering/tests/vat-display.test.mjs`.

Der Server ist die einzige Stelle, die Preise rechnet. Der Shop zeigt im Warenkorb, an der Kasse und im Kundenkonto die Zahlen, die die Bestellung bekommen wird: Zeilenbeträge, Liefergebühr, Gesamt und MwSt. je Satz. Er rechnet weder MwSt. noch Rabatte selbst; Rabatte zeigt er so, wie der Server sie nennt.

## Der Preislauf `price_cart`

`price_cart(tenant, customer, context, items, buyer)` ist eine reine Lese-Funktion in Postgres (`buyer`: Kontaktdaten und ID der Bestellung, die gerade entsteht; nur das Bestell-RPC gibt sie mit). Sie wurde ohne Verhaltensänderung aus dem Bestell-RPC herausgelöst: gleiche Prüfungen in gleicher Reihenfolge, gleiche Preise, gleicher Schnappschuss, gleiche Fehlermeldungen. Die Reihenfolge der Schritte ist die aus der Spezifikation (Punkt 13):

| # | Schritt | Stand |
|---|---|---|
| 1 | Normale Produktpreise (Treueprämie = 0 €) | aktiv |
| 2 | Produktoptionen (`option_selection`) | aktiv |
| 3 | Menüpreis (fest oder Summe minus % / Betrag), Slot-Aufpreise, Optionen der Bestandteile (`menu_selection`) | aktiv (Preismodi E3, `docs/MENUES.md`) |
| 4 | Automatische Aktionen, nach Priorität | aktiv (B2, Prioritäten E3, `docs/AKTIONEN_COUPONS.md`) |
| 5 | Coupon (höchstens ein Code) | aktiv (B2) |
| 6 | Referral-/Partner-Vorteil | keiner: Empfehlungsprämien sind persönliche Coupon-Codes (Schritt 5, `docs/EMPFEHLUNGEN.md`); Partner-Provisionen (Phase D) entfallen |
| 7 | Liefergebühr der Zone, Mindestbestellwert auf die Warensumme | aktiv |
| 8 | Lieferkosten-Rabatt (Gratis-Lieferung) | aktiv (B2) |
| 9 | Guthaben des Kundenkontos (`cart_credit`) | aktiv (E3, `docs/GUTHABEN_PUNKTE.md`) |
| 10 | Endpreis und MwSt.-Aufteilung (`cart_vat_breakdown`); dazu das Pfand der Zeilen (eigener Teil zu 19 %, nie rabattiert, nicht im Mindestbestellwert, `docs/PFAND.md`) | aktiv |

Die Rabatte (Schritte 4, 5 und 8) und ihre Kombinationsregeln stehen in `docs/AKTIONEN_COUPONS.md`, das Guthaben (Schritt 9) in `docs/GUTHABEN_PUNKTE.md`. Es zahlt, was nach allen Rabatten übrig ist, und wird wie ein Rabatt auf Zeilen und Liefergebühr verteilt.

**Eingabe.** `items` sind die Positionen wie bisher im Bestell-RPC (`product_id`, `quantity`, `option_ids`, `component_options`, `preparation_note`, `stamp_card_id`). `context` ist ein JSON-Objekt mit nur bekannten Schlüsseln (`cart_context`): `orderType` (`pickup` oder `delivery`), `postalCode`, `couponCode` (ein Code, höchstens 64 Zeichen), `expectedTotalCents` (der angezeigte Gesamtbetrag in Cent, nur für die Bestellung) und `rewardChoices` (die Gratis-Auswahl: `{"<Aktions-ID>": "<Produkt-ID>"}`, höchstens 20, `docs/AKTIONEN_COUPONS.md`). Der Partner-Code kommt mit seinem Schritt dazu. Unbekannte Schlüssel lehnt der Server ab (`22023`, Hinweis `cart_context_invalid`), damit kein Client glaubt, ein Coupon sei angewendet, den der Server gar nicht kennt.

**Antwort.** `{"ok": true, "orderType", "lines", "subtotalCents", "discounts", "discountCents", "delivery", "deliveryFeeCents", "deliveryDiscountCents", "depositCents", "totalCents", "vatBreakdown", "notApplied", "coupon", "rewards", "credit"}`. Jede Zeile hat `productId`, `productName`, `quantity`, `unitPriceCents`, `lineTotalCents`, `discountCents` (Anteil der Zeile an den Rabatten; `lineTotalCents` bleibt der Preis davor), `taxRate`, `depositCents` (Pfand je Stück, `docs/PFAND.md`; in `totalCents`, nicht in `lineTotalCents`), `options` (genau der Schnappschuss, den `order_items.options` speichert, bei Menüs mit `product_id`, `included_cents`, `parent_id`), `preparationNote` und `stampCard` (eingelöste Treuekarte oder `null`). `delivery` nennt Zone, Gebühr und Mindestbestellwert. `discounts` nennt die angewendeten Rabatte mit Betrag und Verteilung auf die Zeilen, `notApplied` die nicht angewendeten Aktionen mit Grund, `coupon` den Stand des Codes, `rewards` die Prämien, die der Kunde dazunehmen oder wählen kann (`docs/AKTIONEN_COUPONS.md`).

Bei einer Ablehnung: `{"ok": false, "error": {"code", "message", "hint", "errcode", "lineIndex", "missingCents"}, "lines", "subtotalCents"}`. `lines` sind die Zeilen, die vor der Ablehnung bepreist wurden; `lineIndex` (ab 0) nennt die abgelehnte Zeile, `missingCents` den fehlenden Betrag zum Mindestbestellwert.

| `code` | Meldung (wie bisher) |
|---|---|
| `product_unavailable` | A product is no longer available |
| `option_unknown`, `option_component_mismatch` | Invalid product option |
| `option_too_few`, `option_too_many`, `option_quantity` | Product option requirements are not satisfied |
| `loyalty_account_required` | Loyalty rewards require a customer account |
| `loyalty_reward_unavailable` | Loyalty reward not available |
| `delivery_unavailable` | Delivery is currently unavailable |
| `delivery_address_required` | Delivery address is required (nur Angebot: noch keine PLZ) |
| `delivery_outside_area` | Delivery address is outside the delivery area |
| `delivery_minimum_not_reached` | Minimum order value for delivery is not reached |
| `invalid_order_type`, `cart_empty` | Invalid order type, Cart is empty |
| `tenant_unavailable` | Restaurant is not available (nur Angebot) |

Fehlerhafte Eingaben (eine ID, die keine UUID ist, eine Menge, die keine Zahl ist) brechen wie bisher mit dem Postgres-Fehler ab.

**Rundung.** Alles in ganzen Cent. Menüanteile nach der Einzelverkaufspreismethode mit größtem Rest (`bundle_shares`), Liefergebühr nach größtem Rest auf die Sätze, MwSt. einmal je Satz (`docs/MWST_AUSWEIS.md`). Rabatte werden je Rabatt auf ihre Basis gerechnet, nach größtem Rest auf die Zeilen und innerhalb einer Zeile auf ihre MwSt.-Sätze verteilt.

## Wer den Preislauf benutzt

| Funktion | Wer | Was |
|---|---|---|
| `quote_cart_v1(tenant, context, items)` | Shop (öffentlich) | Preis vor der Bestellung. Bremse `cart_quote` je Anschluss und Restaurant: 300 in 10 Minuten, 3000 in 24 Stunden (`docs/MISSBRAUCHSSCHUTZ.md`), danach HTTP 429 mit `rate_limited` wie beim Bestellen. Höchstens 100 Zeilen. Prüft nur, was zum Preis gehört: Restaurant aktiv, Produkte, Optionen, Prämien, Liefergebiet und Mindestbestellwert. Öffnungszeiten, Kontaktdaten, Zahlungsart und Allergenangaben prüft erst die Bestellung. Schreibt nichts (außer dem Zähler der Bremse). |
| `create_public_order_secure_v2(..., p_context)` | Shop (öffentlich) | Bestellung. Wie `v1` (Bremse, Zahlungsart, Allergene, Checkout-Token), dazu der Kontext. Typ und Adresse der Bestellung gehen vor den Kontext. Die Antwort nennt zusätzlich `deliveryFeeCents` und `discountCents` der Bestellung. Mit Code im Kontext: Bremse gegen das Raten von Codes, Sperre der begrenzten Aktionen (`docs/AKTIONEN_COUPONS.md`). |
| `create_public_order_secure_v1(...)` | alte Clients | Hülle: `v2` mit leerem Kontext (gleiche Antwort). |
| `create_public_order_v2` / `create_public_order_v1` | nur Service-Role | Das innere Bestell-RPC: Prüfungen vor dem Preis, Kundenzeile, Bestellung, dann `price_cart` und das Schreiben der Zeilen. `v1` ist die Hülle ohne Kontext. |

Die Bestellung sperrt vor dem Preislauf die Kundenzeile, wenn eine Treueprämie eingelöst wird; zwei gleichzeitige Bestellungen desselben Kontos zählen die Stempel so nacheinander (wie bisher).

Eine Ablehnung des Preislaufs wirft das Bestell-RPC genau wie vorher (Meldung, SQLSTATE, Hinweis), nachdem es die vorher bepreisten Zeilen geschrieben hat. So kommt auch bei zwei Fehlern in einem Warenkorb derselbe Fehler wie früher.

**Gewollte Änderungen:** Ein Aufruf mit `p_items = null` (kein JSON) legte bisher eine Bestellung ohne Zeilen an; jetzt lautet die Antwort „Cart is empty“. Die Antwort des öffentlichen Bestell-RPCs nennt zusätzlich die Liefergebühr der Bestellung (`deliveryFeeCents`).

## Im Shop

- **Warenkorb** (Shop und Kundenkonto): Sobald er geöffnet ist, fragt der Shop `quote_cart_v1` (Abholung, kein Kontext) und zeigt Zeilenbeträge, Gesamt und MwSt. je Satz aus der Antwort. Eine Ablehnung (z. B. „Ein Produkt im Warenkorb ist nicht mehr verfügbar.“) steht unter der Summe.
- **Kasse**: Der Shop fragt mit Bestellart und PLZ. Liefergebühr und Zone, Gesamt, MwSt., „Außerhalb unseres Liefergebiets“ und der fehlende Betrag zum Mindestbestellwert kommen aus der Antwort. Die Liefergebiete liest der Shop nicht mehr selbst.
- **Zeitpunkt**: 150 ms nach der letzten Änderung (Menge, Option, Bestellart, PLZ). Eine Antwort gilt nur für den Warenkorb und Kontext, für die sie gefragt wurde; eine ältere Antwort wird nie für einen neueren Stand gezeigt.
- **Ohne Antwort** (gerade unterwegs, offline, gebremst): Der Shop zeigt die Summe seiner Zeilen und nur „inkl. MwSt.“. Bestellen geht trotzdem; die Bestellung rechnet und prüft ohnehin auf dem Server. Lehnt sie die Lieferung ab (kein Liefergebiet, Mindestbestellwert, Lieferung aus), zeigt der Shop das auf Deutsch.
- **Bestätigung**: Gesamt, Liefergebühr und MwSt. kommen aus der Antwort des Bestell-RPCs (Datenbank), nie aus dem Angebot.
- **Bestellen**: Der Shop ruft `create_public_order_secure_v2`, mit `couponCode` im Kontext, wenn ein Gutschein eingelöst ist (Feld an der Kasse, `docs/AKTIONEN_COUPONS.md`), mit `rewardChoices`, wenn der Kunde ein Gratisprodukt gewählt hat, und immer mit `expectedTotalCents`, dem Gesamtbetrag, den die Kasse zeigt. Eine Bestellung kostet nie mehr als angezeigt: Wäre der Server-Gesamtbetrag höher, lehnt das Bestell-RPC ab (`22023`, Hinweis `price_changed`, in `details` der Gesamtbetrag der Bestellung in Cent); der Shop holt ein neues Angebot, zeigt diesen Gesamtbetrag (ohne die Rabattzeilen und MwSt. des Angebots, die nicht zu ihm gehören) und schickt ihn mit, wenn der Kunde erneut bestellt. So endet die Rückfrage auch dann, wenn das Angebot selbst anders rechnet (z. B. Neukunden-Aktion und frühere Gastbestellung mit derselben Telefonnummer). Ein niedrigerer Betrag gilt einfach. Ohne `expectedTotalCents` (ältere Clients) prüft das RPC nicht.

## Tests

`supabase/tests/price_cart/run.sh` ist der Golden-Test: Er spielt alle Migrationen vor `202610231002` ein, schickt rund hundert Warenkörbe durch das alte Bestell-RPC (Produkte, Optionen mit Gratis-Anzahl, Wiederholungen, negative Aufpreise und Preis-Overrides, Menüs mit Bestandteil-Optionen, Treueprämien, Lieferzonen mit Mindestbestellwert, normalisierte PLZ, Zahlungsarten, alle Ablehnungen) und speichert, was jede Bestellung ergibt: Antwort, Bestellung, Zeilen, Schnappschuss, Einlösungen, MwSt., Checkout-Token, Kundenzeile. Jede Bestellung wird zurückgerollt, damit jede von denselben Daten ausgeht. Dann spielt er `202610231002` und alle späteren Migrationen ein und vergleicht:

- P-03: altes und neues `v1` liefern in jedem Fall dasselbe (außer den gewollten Änderungen oben; `deliveryFeeCents` ist die Liefergebühr der Bestellung),
- P-04: `v2` mit leerem Kontext liefert dasselbe wie `v1`,
- P-05: das Angebot zeigt für jede angenommene Bestellung dieselben Summen, dieselbe MwSt. und dieselben Zeilen (ohne Rabattanteil, `notApplied` leer), für jede Ablehnung des Preislaufs dieselbe Meldung,
- P-06: gespeicherte Bestellungen von vorher behalten ihre MwSt.-Aufteilung,
- P-07 bis P-11: Rechte, Kontext, Antwortform, keine Schreibzugriffe durch das Angebot, Bremse.

`supabase/tests/extended_rewards/run.sh` prüft Schritt 9 (Guthaben in Angebot und Bestellung, auch bei zwei gleichzeitigen Bestellungen), die Aktions-Prioritäten und die Menü-Preismodi; die Menü-Preismodi stehen außerdem in den gemeinsamen Menü-Fällen (`supabase/tests/product_bundles/cases.json`).

**Abnahme für B2:** Gemeinsame Fälle als JSON (wie `supabase/tests/vat_display/cases.json`), die gegen `price_cart` und gegen die kleine TS-Vorschau im Produktdialog (Optionen, Menü-Aufpreise) laufen. In B1 decken der Golden-Test und `cart-quote.test.mjs` den Preislauf ab.
