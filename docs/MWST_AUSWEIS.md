# MwSt. im Shop ausweisen

Stand: 20.10.2026. Migration: `supabase/migrations/202610201501_order_vat_display.sql`. Rechnung: `public.vat_breakdown` (Datenbank) und `packages/orders/src/vat.ts` (dieselbe Regel in TypeScript). Warenkorb und Kasse zeigen seit `202610231002_price_cart.sql` die Aufteilung des Servers (`quote_cart_v1`, `docs/PREISBERECHNUNG.md`). Tests: `supabase/tests/vat_display/run.sh`, `supabase/tests/price_cart/run.sh`, `node --test packages/orders/tests/*.test.mjs apps/ordering/tests/vat-display.test.mjs apps/ordering/tests/cart-quote.test.mjs apps/ordering/tests/payment-return.test.mjs apps/admin/tests/order-vat.test.mjs supabase/tests/vat_display/*.test.mjs`.

Alle Preise bleiben **Bruttopreise**. Der Shop zeigt, wie viel Mehrwertsteuer darin steckt, je Steuersatz. Welcher Satz für welches Produkt gilt, steht am Produkt (`products.tax_rate`, im Admin unter Sortiment → Produkt). Diese Funktion ändert **keinen** Steuersatz; welcher Satz richtig ist, klärt die Steuerberatung.

## Wo die MwSt. steht

| Stelle | Anzeige |
|---|---|
| Speisekarte | „Alle Preise inkl. MwSt.“ unter der Überschrift |
| Produktdetail | „inkl. MwSt.“ am Preis und an der Summe |
| Warenkorb (Shop und Kundenkonto) | unter „Gesamt“ je Satz „enthaltene MwSt. 7 %: x,xx €“, aus dem Angebot des Servers (`quote_cart_v1`) |
| Kasse (Zusammenfassung) | dasselbe, mit Liefergebühr, sobald das Liefergebiet feststeht |
| Bestätigung nach der Bestellung (Barzahlung) und nach der Online-Zahlung | Liefergebühr und MwSt. je Satz, aus der Datenbank |
| Bestätigungs-E-Mail (`order_placed`, `order_paid`) | Platzhalter `{{order_vat}}` unter „Gesamt“ |
| Admin, Bestelldetail | Liefergebühr, Gesamt und MwSt. je Satz (nicht für die Küche, die keine Preise sieht) |

Ist ein Satz unbekannt, steht statt der Aufteilung nur „inkl. MwSt.“ bzw. „Alle Preise inkl. MwSt.“. Das betrifft Bestellungen, die vor dieser Migration aufgegeben wurden (ihr Satz wurde nie gespeichert und wird nicht geraten), und Warenkörbe, solange das Angebot des Servers fehlt (gerade unterwegs, offline, gebremst).

## Was gespeichert wird

- `order_items.tax_rate`: der Satz des Produkts beim Bestellen. Das Bestell-RPC schreibt ihn auf dem Server (Preislauf `price_cart`, `docs/PREISBERECHNUNG.md`); der Browser schickt keinen Satz.
- `order_items.options[].tax_rate`: der Satz jeder Option. Eine Option, die mit einem Produkt verknüpft ist (Topping, Soße, Getränk), hat den Satz dieses Produkts; eine Option ohne eigenes Produkt (z. B. „Extra scharf“) den Satz des Hauptprodukts der Zeile.
- Der Satz ist mit der Zeile fest: Niemand ändert ihn über die API. Legt ein Inhaber oder Admin selbst eine Zeile an, bekommt sie den aktuellen Satz des Produkts, egal was die Anfrage sagt (Trigger `order_items_tax_rate_guard`).
- Ändert sich später der Satz eines Produkts, bleiben alte Bestellungen bei ihrem Satz.

## Rechnung

Eingabe sind Bruttobeträge in Cent mit ihrem Satz, dazu die Liefergebühr.

1. **Teile je Bestellzeile**: der Anteil des Produkts (Zeilensumme ohne Optionsaufpreise) zum Satz der Zeile, jeder Optionsaufpreis zum Satz der Option, jeweils mal Menge. Genau so rechnet der Server die Zeilensumme (`line_total_cents = (Produktpreis + Optionsaufpreise) × Menge`), alle Beträge sind ganze Cent.
2. **Summe je Satz**: Teile mit gleichem Satz werden addiert. Ein negativer Optionsaufpreis mindert seinen Satz.
3. **Liefergebühr**: Sie folgt der Ware und wird im Verhältnis der Bruttobeträge auf die Sätze verteilt (Nebenleistung). Ganze Cent nach dem größten Rest; bei gleichem Rest bekommt der höhere Satz den Cent. Besteht die Bestellung nur aus Gratis-Prämien (0 €), geht die ganze Gebühr auf den höchsten Satz der Bestellung.
4. **MwSt. je Satz**: einmal aus der Bruttosumme des Satzes, nicht je Zeile: `MwSt. = Brutto × Satz / (100 + Satz)`, kaufmännisch auf den Cent gerundet (ab 0,5 aufwärts), in ganzen Zahlen gerechnet. `Netto = Brutto − MwSt.`
5. **Kontrolle**: Für eine Bestellung zeigt der Server die Aufteilung nur, wenn die Summe aller Sätze genau dem Bestellwert (`orders.total_cents`) entspricht; sonst nur „inkl. MwSt.“.

Beispiel: 2 × Köfte (7,50 € zu 7 %) mit Cheddar (1,00 €, verknüpftes Produkt zu 19 %) und „Extra scharf“ (0,50 €, ohne Produkt, also 7 %), 1 × Cola (2,50 € zu 19 %), Liefergebühr 2,50 €.

| | 7 % | 19 % |
|---|---|---|
| Ware | 15,00 € + 1,00 € = 16,00 € | 2,00 € + 2,50 € = 4,50 € |
| Anteil Liefergebühr (16,00 : 4,50) | 1,95 € | 0,55 € |
| Brutto | 17,95 € | 5,05 € |
| enthaltene MwSt. | 1,17 € | 0,81 € |

Gratis-Prämien aus dem Treueprogramm (`docs/TREUEPROGRAMM.md`) stehen mit 0 € in der Rechnung; nur ihre bezahlten Optionen zählen.

Pfand (`docs/PFAND.md`): Das Pfand der Zeilen (`order_items.deposit_cents` × Menge) ist ein eigener Teil zu 19 %. Es kommt nach Schritt 3 dazu (die Liefergebühr folgt nur der Ware) und zählt in Schritt 4 und 5 mit: Die Summe aller Sätze ist der Bestellwert einschließlich Pfand.

Menüs (`docs/MENUES.md`): Der Menüpreis wird nach der Einzelverkaufspreismethode auf die gewählten Produkte verteilt und je Bestandteil als `options[].included_cents` gespeichert. Jeder Bestandteil zählt mit `price_delta_cents + included_cents` zu seinem eigenen Satz (Cola im Menü zu 19 %), der Teil des Menüs selbst ist, was übrig bleibt (normalerweise 0).

Warenkorb, Kasse und Bestätigung rechnen nicht selbst: Das Angebot (`quote_cart_v1`) und die Bestellung (`order_vat_breakdown`) teilen über dieselbe Funktion `cart_vat_breakdown` auf. Dieselben Fälle (`supabase/tests/vat_display/cases.json`) laufen gegen die Datenbank und gegen `vat.ts`.

## Schnittstellen

| RPC | Wer | Zweck |
|---|---|---|
| `create_public_order_secure_v2` (und `v1`) | Shop | Antwort enthält zusätzlich `totalCents`, `deliveryFeeCents` und `vatBreakdown` |
| `quote_cart_v1` | Shop (Warenkorb, Kasse, Kundenkonto) | `vatBreakdown` des Angebots, bevor bestellt wird |
| `get_public_order_confirmation_v1` | Shop (Gast-Token) | zusätzlich `deliveryFeeCents` und `vatBreakdown`; je Position `options` (Menü-Bestandteile, `docs/MENUES.md`) |
| `get_order_notification_payload_v1` | E-Mail-Funktion | zusätzlich `order.deliveryFeeCents` und `order.vatBreakdown` |
| `get_order_vat_breakdown_v1(p_tenant_id, p_order_id)` | Inhaber, Admin, Personal, Kasse; Fahrer nur für Lieferungen | Aufteilung einer Bestellung (Admin, API, KI) |

`vatBreakdown` ist `{"rates":[{"rate":7,"grossCents":…,"netCents":…,"vatCents":…}],"grossCents":…,"netCents":…,"vatCents":…}` oder `null`, wenn ein Satz unbekannt ist. Lesen braucht kein Audit; die Sätze selbst pflegt der Inhaber im Admin wie bisher.

## E-Mail

`{{order_vat}}` listet die enthaltene MwSt. je Satz, eine Zeile pro Satz. Die Standardtexte von `order_placed` und `order_paid` haben ihn (als `{{mwst}}`) unter „Gesamt: {{summe}}“. Hat ein Restaurant einen eigenen Bestätigungstext ohne `{{order_vat}}`, setzt die E-Mail-Funktion die Zeilen unter die Zeile mit `{{order_total}}` (gibt es keine, ans Ende). In anderen Mails erscheint die MwSt. nur, wo der Text `{{order_vat}}` enthält.

## Nicht enthalten

- Steuersätze ändern oder vorschlagen.
- Rechnungen. Kassenbelege bucht HelloCash mit denselben Sätzen und derselben Aufteilung der Liefergebühr (`docs/BELEGE_KASSE.md`).
- Die Behandlung der Liefergebühr oben ist die Standardannahme für eine Nebenleistung. Sieht die Steuerberatung das anders (z. B. immer 19 %), ändert sich nur Schritt 3 in `vat_breakdown` und `vat.ts`.
