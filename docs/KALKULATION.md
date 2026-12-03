# Kalkulation (variable Kosten und Deckungsbeitrag)

Je Produkt pflegen Inhaber und Admins die **variablen Kosten**: Wareneinsatz und Verpackung, beides netto je Einheit. Unter **Sortiment → Kalkulation** sehen sie je Produkt Netto-Verkaufspreis, Kosten, Ø Zahlungsgebühr und den Deckungsbeitrag I gegen ein Ziel. Das ist Stufe 1 des Treueprogramms, PR 1 von 5: Eine Gratis-Prämie kostet ihre variablen Kosten, nicht 0 € und nicht ihren Verkaufspreis. Mit diesen variablen Kosten rechnet die Kostenvorschau der Stempelkarten (PR 3, `docs/TREUEPROGRAMM.md`). Mit PR 5 kommt je Produkt der **Treueanteil** dazu (der Aufschlag, der die Prämienkosten trägt), „DB nach Treue“ und ein Preisvorschlag in 10-ct-Schritten (Abschnitt „Treueanteil“).

Migrationen: `supabase/migrations/202610300301_product_variable_costs.sql`, Treueanteil `202610300701_loyalty_cost_report.sql`. Rechnung: `apps/admin/src/calculationModel.ts`, Treueanteil und Preisvorschlag `apps/admin/src/loyaltyShareModel.ts`, Ansicht: `apps/admin/src/Calculation.tsx`, Tabelle: `apps/admin/src/CalculationTable.tsx`. Shop und Preislauf (`price_cart`) bleiben unverändert; bei einer Treue-Einlösung speichert die Datenbank die Kosten der Prämie (`docs/TREUEPROGRAMM.md`).

## Felder

| Feld | Wo | Bedeutung |
|---|---|---|
| Wareneinsatz netto | `products.food_cost_net_cents` | Kosten der Zutaten je Einheit. **Leer = Einkaufspreis** (`purchase_price_net_cents`, passt für Handelsware wie eine Dose). Bei einem Menü: leer = Summe der Standard-Bestandteile. |
| Verpackung netto | `products.packaging_cost_net_cents` | Verpackung je Einheit, leer = keine. Bei einem Menü ist das die **Menü-Verpackung**, sie kommt zur Verpackung der Bestandteile dazu. |
| Ø Zahlungsgebühr | `tenant_calculation_settings.payment_fee_percent` | % vom Bruttopreis, gemittelt über alle Zahlarten (bar = 0 %). Beispiel: Hälfte online zu 1,5 % + 0,25 € bei 24 € Bestellwert, Hälfte bar → etwa 1,3 %. Zahlungsgebühren tragen keine Umsatzsteuer, die Gebühr ist also netto. Ohne Einstellung 0 %. |
| Ziel-Deckungsbeitrag I | `tenant_calculation_settings.target_margin_percent` | % vom Netto-Verkaufspreis. Leer = kein Ziel. |
| Preisformel: Faktor | `tenant_calculation_settings.price_factor` | Usta schlägt Preise als Einkaufspreis brutto × Faktor × (1 + Zahlungskosten) vor, ohne die MwSt. noch einmal aufzuschlagen (1 bis 20, Standard 3; ein Netto-EK wird zuerst mit der MwSt. des Produkts brutto; gespeichert wird netto, ein brutto genannter EK zusätzlich als `purchase_price_gross_cents`); `docs/USTA_SORTIMENT.md`, „Preis aus dem Einkaufspreis“. |
| Preisformel: Zahlungskosten | `tenant_calculation_settings.price_fee_percent` | Aufschlag in % nach dem Faktor (0 bis 30, Standard 7); danach kommt keine MwSt. dazu. Nur für die Preisvorschläge von Usta; getrennt von der Ø Zahlungsgebühr. |

Gepflegt werden Wareneinsatz und Verpackung im Produkt-Fenster (Sortiment → Produkte, nur für Inhaber und Admins sichtbar), Zahlungsgebühr, Ziel und die Preisformel oben in der Kalkulation. Rezepturen (`PROJECT_CONTEXT.md`, „Rezepturen / Stücklisten“) sollen den Wareneinsatz später automatisch liefern.

## Rechnung

- **Netto-VK** = Bruttopreis ÷ (1 + MwSt.-Satz).
- **Ø Zahlungsgebühr** = Bruttopreis × Gebühr %.
- **DB I** = Netto-VK − Wareneinsatz − Verpackung − Ø Zahlungsgebühr; **DB I %** = DB I ÷ Netto-VK.
- **Status:** „Ziel erreicht“ (DB I % ≥ Ziel), „Unter Ziel“, „Kein Ziel“ oder „Kosten fehlen“ (weder Wareneinsatz noch Einkaufspreis; bei Menüs ein Bestandteil ohne Wareneinsatz oder ein Pflicht-Slot ohne Produkt).

Beispiel (synthetisch): Köfte im Brot 7,50 € zu 7 % → 7,01 € netto, Wareneinsatz 2,20 €, Verpackung 0,20 € → DB I 4,61 € (65,8 %). Mit 1,5 % Zahlungsgebühr (0,11 €) bleiben 4,50 € (64,2 %).

### Menüs

Ein Menü wird für seine **Standard-Auswahl** gerechnet: je aktivem Slot in der Reihenfolge des Menüs zuerst die vorausgewählten Produkte, dann die übrigen in der Reihenfolge des Slots, bis die Mindestanzahl erreicht ist (optionale Slots zählen nur mit vorausgewählten Produkten; bei Mehrfachauswahl bis zur „Bis zu“-Menge je Produkt). Ausverkauft spielt keine Rolle.

- **Preis** wie im Shop (`docs/MENUES.md`, Preismodi): fester Menüpreis plus Aufpreise der gewählten Produkte, oder Summe der Einzelpreise minus % bzw. Betrag (ohne Aufpreise).
- **Netto-VK:** Der Menüpreis wird wie bei der MwSt. nach der Einzelverkaufspreismethode auf die Produkte verteilt (`bundleShares`), jeder Anteil zum Satz seines Produkts. Beispiel: Menü XXL 16,90 € mit Teller XXL (14,50 €, 7 %), Pommes (3,50 €, 7 %) und Getränk 0,5 l (3,20 €, 19 %) → 11,56 € + 2,79 € + 2,55 € → 15,55 € netto.
- **Wareneinsatz** = eigener Wert des Menüs, sonst Summe der Bestandteile. **Verpackung** = Summe der Bestandteile + Menü-Verpackung.

Ein Menü im Modus „Summe minus …“ ändert seinen Preis mit den Preisen seiner Bestandteile, ein fester Menüpreis nicht; die Kalkulation zeigt beide mit dem aktuellen Stand.

## Treueanteil

Gratis-Prämien der Stempelkarten (`docs/TREUEPROGRAMM.md`) kosten ihre variablen Kosten. Bezahlt werden sie über einen kleinen Anteil in den Preisen aller Kanäle, ohne dass der Kunde es merkt. Die Kalkulation zeigt ihn je Produkt (Scout-Bericht, Abschnitte 3.1, 3.6 und 3.9):

- **Treueanteil** (ct netto und % vom Netto-VK) aus `loyalty_cost_allocation_v1` (unten), mit der geplanten Einlösequote q und dem Absatz der letzten 90 Tage. Er besteht aus dem **Stück-Anteil** der Stück-Karten, auf denen das Produkt zählt, und dem **Bestell-Anteil** o × Netto-VK (bei Menüs der Netto-VK der Standard-Auswahl).
- **DB nach Treue** = DB I − Treueanteil, mit Anteil am Netto-VK.
- **Preisvorschlag** in 10-ct-Schritten: der Treueanteil brutto (zum Satz des Produkts, bei Menüs mit dem Brutto/Netto-Verhältnis des Menüs) auf ganze 10 ct gerundet auf den heutigen Preis. Danach wird die **Deckung je Monat** geprüft (verkaufte Stück je Monat × (Netto-Erhöhung − Treueanteil)). Ist sie negativ, gehen die nächsten 10 ct an das Produkt mit Unterdeckung, das den höchsten Preis hat (dort fällt der Schritt am wenigsten auf), bis die Summe gedeckt ist. Beispiel (Scout-Bericht 3.6): 7,50 → 7,60 €, 12,90 → 13,10 €, 3,50 € bleibt, 2,50 → 2,60 €, 16,90 → 17,00 €, 13,90 → 14,00 €, Deckung +70,91 € je Monat.
- **Menüs** im Modus „Summe minus …“ bekommen keinen eigenen Vorschlag: Ihr Preis folgt den Vorschlägen ihrer Produkte („erbt von den Produkten“). Feste Menüpreise bekommen einen eigenen Vorschlag auf den Menüpreis (Aufpreise bleiben).
- Unter der Tabelle steht die Zeile **„Deckung Treuekosten / Monat“**: was die Vorschläge netto bringen, was die Treueanteile brauchen, die Differenz und die Treuekosten aller aktiven Karten je Monat. Hinweise nennen Karten ohne Prämienkosten, neue Karten ohne Planwert und Bestell-Karten, die sich ohne Umsatz nicht verteilen lassen.

Die Vorschläge ändern keinen Preis; der Inhaber setzt Preise wie bisher im Produkt. Kanalpreise gibt es nicht: Theke und Webshop rechnen mit denselben Preisen. Schlägt das Laden des Treueanteils fehl, zeigt die Ansicht DB I ohne die drei Spalten und nennt den Grund.

### `loyalty_cost_allocation_v1(p_tenant_id, p_q, p_days)`

Nur **Inhaber und Admins** des Betriebs (sonst `42501`); nur Summen, keine Kundendaten. `p_q` = Einlösequote 0,10 bis 1,00 (zwei Nachkommastellen; leer = geplante Einlösequote aus `loyalty_settings`, sonst 0,80), `p_days` = Fenster 7 bis 366 Tage (Standard 90); sonst `invalid allocation` (`22023`). Ein Monat sind 30 Tage.

- **Prämienkosten c** je Karte: die teuerste ihrer Prämien (Prämie und Prämien zur Wahl) zu variablen Kosten wie in der Kalkulation (Menüs mit der Standard-Auswahl, `loyalty_product_figures`); fehlt eine, fehlt c und die Karte wird nicht eingerechnet (`allocation: "missing"`).
- **Kosten je gezählter Einheit** k = q × c ÷ Schwelle N; **Kosten** K = E × k. E sind die gezählten Einheiten im Fenster nach den Regeln der Stempel (nur Bestellungen der Kunden über die Webseite mit Kundenkonto, abgeschlossen, mit allen Filtern der Karte; `loyalty_card_counted_units`). Eine Karte, die jünger als das Fenster ist, rechnet mit ihrem Planwert „Erwartet je Monat“ (`unitsSource: "plan"`), ohne Planwert mit den bisher gezählten Einheiten (`"partial"`).
- **Stück-Karten** liegen auf den Produkten, die sie zählen: K ÷ U je Stück, U = verkaufte Stück dieser Produkte im Fenster über alle Kanäle. Ohne solche Verkäufe werden sie wie Bestell-Karten verteilt (`"flat"`).
- **Bestell-Karten**: o = Σ K ÷ Netto-Umsatz des Fensters (Warenpositionen nach Rabatten zu ihrem Satz, alle Kanäle). Ohne Umsatz gilt der geplante Netto-Umsatz je Monat (`revenueSource: "plan"`), ohne beides bleiben diese Kosten unverteilt (`unallocatedPerMonthCents`).
- Gezählt werden Bestellungen wie in den Marketing-Statistiken: nicht storniert, Zahlung weder erstattet noch fehlgeschlagen. Prämien-Positionen sind kein Absatz.

Antwort: `q`, `days`, `from`, `to`, `netRevenueCents` (je Monat), `revenueSource`, `orderSharePercent`, `costPerMonthCents`, `unallocatedPerMonthCents`, `cards` (`cardId`, `name`, `countUnit`, `stampsRequired`, `rewardCostCents`, `costPerUnitCents`, `unitsPerMonth`, `unitsSource`, `costPerMonthCents`, `allocation`, `soldPerMonth`, `perPieceCents`) und `products` (`productId`, `soldPerMonth`, `grossCents`, `netCents`, `pieceCents`, `orderShareCents`, `shareCents`, `sharePercent`; jedes Produkt des Betriebs).

## Rechte und Datenschutz

Wareneinsatz und Verpackung sind interne Daten wie der Einkaufspreis (DEV-004 F-06, `docs/security/DEV-004-TENANT-ISOLATION.md`):

- Die Spalten stehen nicht im Spalten-Grant von `products`: Gäste, Kunden und Mitglieder können sie nicht abfragen.
- `product_cost_fields_v1(p_tenant_id)` liefert sie nur **Inhabern und Admins** des Betriebs; Service, Kasse, Küche, Fahrer und andere Betriebe bekommen keine Zeilen, Gäste dürfen die Funktion nicht aufrufen. `product_internal_fields_v1` gibt sie nicht aus.
- Geschrieben werden sie nur über `set_product_costs_v1(p_tenant_id, p_product_id, p_costs, p_source)` (Inhaber und Admins eines aktiven Betriebs; `p_costs = {"foodCostNetCents", "packagingCostNetCents"}`, je ganze Cent 0 bis 1.000.000 oder `null`). Auditiert als `product.costs_updated` mit beiden Werten vorher und nachher; ohne Änderung schreibt es nichts. Ein direktes Schreiben der Spalten über die API lehnt der Trigger `products_cost_columns_guard` ab (`42501`).
- `tenant_calculation_settings` lesen Inhaber und Admins (RLS), geschrieben wird nur über `set_calculation_settings_v1(p_tenant_id, p_settings, p_source)` (`{"paymentFeePercent": 0 bis 20, "targetMarginPercent": 0 bis 100 oder null}`, höchstens zwei Nachkommastellen), auditiert als `calculation.settings_updated`.
- Die Preisformel schreibt nur `set_price_formula_v1(p_tenant_id, p_settings, p_source)` (`{"priceFactor": 1 bis 20, "priceFeePercent": 0 bis 30}`, höchstens zwei Nachkommastellen; Inhaber und Admins eines aktiven Betriebs), auditiert als `calculation.price_formula_updated`. `usta_price_basis_v1(p_tenant_id)` gibt Formel und Netto-Kosten je Produkt (Wareneinsatz, sonst Einkaufspreis, dazu dessen gespeicherter Brutto-EK `costGrossCents`, Migration `202611032402`) nur Inhabern und Admins (sonst `42501`); der Admin-Worker liest sie für Usta, das Modell sieht keine Beträge (Migration `202611030801`).
- Ablehnungen: `invalid product costs` / `invalid calculation settings` / `invalid price formula` (`22023`), `product not found` (`P0002`), Rolle `42501`.

Der Reiter **Kalkulation** erscheint nur für Inhaber und Admins.

## Tests

- `supabase/tests/product_costs/run.sh`: Rechte (anon, Service, Kasse, Küche, Fahrer, fremder Betrieb, gesperrter Betrieb), Lesen, Schreiben mit Audit, Ablehnungen, Schreibschutz der Spalten, Einstellungen, Shop-Spalten unverändert; Preisformel und `usta_price_basis_v1` (F-01 bis F-03).
- `supabase/tests/dev004/run.sh`: P-15 bis P-17 (Spalten nicht lesbar, RPC nur für Inhaber/Admins, kein direktes Schreiben).
- `apps/admin/tests/calculation.test.mjs`: Rechenmodell (Produkt, Einkaufspreis als Wareneinsatz, Zahlungsgebühr, Ziel, Menüs mit festem Preis, „Summe minus %“ und „Summe minus Betrag“, Vorauswahl, Mehrfachauswahl, fehlende Kosten), Formular-Werte, Lader und Speichern mit Stub, Tabelle, Reiter nur für Inhaber und Admins; Treueanteil, „DB nach Treue“ und Preisplan gegen die Tabelle 3.6 des Scout-Berichts, erbende Menüs, Lader des Treueanteils, Tabelle mit Deckungszeile.
- `supabase/tests/marketing_stats/run.sh` (`03_loyalty_costs.sql`): `loyalty_cost_allocation_v1` gegen die Tabellen 3.4 und 3.6 (synthetische Daten), Rechte, gezählte Einheiten, keine Kundendaten.
