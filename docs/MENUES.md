# Menüs / Combos

Ein Menü („Köfte Menü“, „Mittagsangebot“, „Familien-Box“) ist ein normales Produkt mit Slots: „Hauptgericht“, „Beilage“, „Getränk“, „Extras“. In jedem Slot wählt der Kunde echte Produkte. Das gewählte Produkt behält seine eigenen Optionsgruppen, soweit deren Zuordnung „auch bei Combos und Menüs anzeigen“ hat (`docs/OPTION_RULES.md`, Standard an). Die Reihenfolge ist immer: Menü → Slot → gewähltes Produkt → Optionsgruppen → Optionen. Beispiel: Köfte Menü → Köfte Classic → Sauce wählen → Käse +1 €.

Migrationen: `supabase/migrations/202610222101_product_bundles.sql` (Kern: Datenmodell, Preis, Prüfung, Bestellung und Anzeige der Bestandteile), `supabase/migrations/202610222301_product_bundle_admin.sql` (Menü-Editor: auditiertes Speicher-RPC, Aufräumen beim Löschen, Menüs im HelloCash-Abgleich), `supabase/migrations/202610222341_storefront_menus.sql` (Menüs im Shop, Abschnitt „Im Shop“) `supabase/migrations/202610231001_menus_in_shop.sql` (Menüs dürfen „Im Shop“ stehen) und `supabase/migrations/202610241702_menu_price_modes.sql` (Preismodi, Abschnitt „Preis“). Auf HelloCash-Belegen steht ein Menü als Kopfzeile mit seinen Bestandteilen (`docs/BELEGE_KASSE.md`).

## Datenmodell

| Was | Wo | Bedeutung |
|---|---|---|
| Menü | `products` + Zeile in `product_bundles` | Kategorie, Bild, Beschreibung, Preis, Satz, Verfügbarkeit und Ausverkauft wie jedes Produkt. `product_bundles.pricing_mode`: `fixed_plus_surcharges` (Menüpreis plus Aufpreise, Standard), `sum_minus_percent` (`pricing_percent`) oder `sum_minus_amount` (`pricing_amount_cents`), siehe „Preis“. |
| Slot | `product_option_groups` mit `kind = 'bundle_slot'`, am Menü über `product_option_group_products` | Dieselbe Auswahl-Logik wie Optionsgruppen (`docs/OPTION_RULES.md`): Name, Beschreibung, Pflicht, Mindestens/Höchstens, Inklusive, Reihenfolge, aktiv, ganze Kategorie als Quelle. |
| Produkt im Slot | `product_option_group_items` mit `linked_product_id` | `price_override_cents` ist der Aufpreis im Menü (leer = im Menüpreis enthalten), dazu „Bis zu“ (`max_quantity`), Vorauswahl, aktiv, Reihenfolge. |

Ein Menü bietet nur seine Slots an, jedes andere Produkt nur seine Optionsgruppen (`kind = 'options'`). Eine falsch angehängte Gruppe wird nicht angeboten. In einem Slot wird nur angeboten, was ein Produkt ist, nicht ausverkauft ist und selbst kein Menü ist (keine Menüs im Menü). Cola, Fanta oder Pommes werden also nie doppelt angelegt: Bestand, Bild, Allergene, MwSt.-Satz und HelloCash-Zuordnung bleiben beim Produkt. „Im Shop“ aus (nur als Option verkauft) schließt ein Produkt aus dem Slot nicht aus, „Ausverkauft“ schon.

Alle Fremdschlüssel sind mandantengleich (`(tenant_id, …)`): Ein Slot, ein Slot-Produkt oder eine Menü-Zeile kann nicht auf Daten eines anderen Betriebs zeigen.

Lesen: Mitglieder lesen alle Menüs ihres Betriebs, der Shop (Gäste und angemeldete Kunden) die Menüs der Produkte, die im Shop stehen. Geschrieben wird nur über `save_product_bundle_v1` (siehe „Menü-Editor“); Admin, API und KI nutzen dasselbe RPC.

## Menü-Editor (Sortiment → Menüs / Combos)

Inhaber und Admins legen ein Menü in einem Fenster an: Name, Beschreibung, Bild-URL, Kategorie, Preis des Menüs („Fester Menüpreis“, „Summe minus %“ oder „Summe minus Betrag“ mit Menüpreis, Prozent oder Betrag) und „Im Shop“, darunter die Slots. Je Slot: Name, Beschreibung, Pflicht, Einfach- oder Mehrfachauswahl mit Mindestens/Höchstens, aktiv und die Quelle, entweder ausgewählte Produkte (je Kategorie einzeln oder „+ Alle“) oder eine ganze Kategorie (neue Produkte der Kategorie kommen von selbst dazu). Je Produkt im Slot: Aufpreis (leer = im Menüpreis enthalten), „Bis zu“ (bei Mehrfachauswahl), vorausgewählt, aktiv und die Reihenfolge. Slots lassen sich verschieben und entfernen; „+ Hauptgericht“, „+ Beilage“, „+ Getränk“ und „+ Extras“ legen einen Slot mit passender Regel an, alles bleibt änderbar.

- **Kategorie „Menüs“:** Fehlt sie, bietet die Seite „Kategorie „Menüs“ anlegen“ an. Sie bekommt die kleinste Sortierung und steht damit ganz oben in der Speisekarte. Ein neues Menü landet von selbst in ihr und ist zunächst nicht im Shop.
- **Ausverkauft sichtbar:** Die Liste zeigt je Menü ausverkaufte Produkte („Getränk: Cola ausverkauft“) und rot „Nicht bestellbar“, wenn ein Pflicht-Slot gerade nichts anbieten kann. Im Fenster ist ein ausverkauftes Produkt durchgestrichen und markiert.
- **Preis-Check:** Unter den Slots steht die günstigste Wahl als Menü und einzeln („11,50 € statt einzeln 12,50 €, der Kunde spart 1,00 €“) und eine Warnung, wenn das Menü nicht günstiger ist, in jedem Preismodus. Das ist nur ein Hinweis für den Inhaber; den Preis einer Bestellung rechnet immer der Server.
- **Preismodus:** Bei „Summe minus …“ blendet das Fenster die Aufpreise der Slots aus (sie gelten dann nicht, bleiben aber gespeichert), und die Liste zeigt „Summe −10 %“ statt des Menüpreises. Gespeichert wird der Modus nach dem Menü mit `set_menu_pricing_v1` (nur wenn er sich geändert hat); als Preis des Menü-Produkts (Liste unter Produkte, HelloCash-Artikel) speichert das Fenster dann den Preis der günstigsten Wahl; er ist nur nominell.
- **Im Shop:** Ein neues Menü wird ohne „Im Shop“ gespeichert; eingeschaltet wird es im Fenster oder in der Liste, wenn es fertig ist. Unter Sortiment → Produkte ist die Zeile als Menü markiert; dort schaltet der Schalter „Im Shop“ bzw. unter „Mehr“ „Im Shop listen“ / „Aus dem Shop nehmen“ (ein Menü ist nie Option eines anderen Produkts, `listingToggle(product, isMenu)` in `apps/admin/src/productStatus.ts`). Bis zum Menü-Dialog im Shop sperrte `202610222301_product_bundle_admin.sql` das („menus not in shop yet“, Trigger `products_menu_not_in_shop`); `202610231001_menus_in_shop.sql` hebt das auf: Trigger und Funktion `guard_menu_not_in_shop` sind gelöscht, `save_product_bundle_v1` nimmt `isAvailable: true` an. Bestehende Menüs bleiben aus dem Shop, bis jemand sie einschaltet.
- **Banner:** Nach dem Speichern eines neuen Menüs bietet eine Karte ein Banner aus den Produktfotos des Menüs an (Banner-Editor, „Im Shop veröffentlichen“); alternativ lädt der Inhaber im Fenster ein Banner (z. B. aus Canva) hoch und wählt je einen Ausschnitt für Karussell (16:9) und Karte (4:3), gespeichert mit dem Menü. Beides über `set_menu_banner_v1` (`docs/MENU_BANNER.md`).
- **Personal** sieht die Menüs und schaltet „Ausverkauft“ und „Im Shop“ um wie bei jedem Produkt, ändert sonst nichts.
- **Keine Menüs aus einer Kategorie:** Eine Kategorie als Quelle (Slot oder Optionsgruppe) bietet nie ein Menü an, auch nicht ein Menü in derselben Kategorie oder das Menü selbst; ein Menü, das in die Kategorie kommt, wird dort nicht aufgenommen. So sperrt ein Menü in einer Quellkategorie den Editor nicht.
- **Löschen** eines Menüs geht wie bei jedem Produkt unter Sortiment → Produkte; seine Slots werden mitgelöscht.

### `save_product_bundle_v1(p_tenant_id, p_menu, p_source)` (Admin, API, KI)

Ein Aufruf speichert das Menü-Produkt und alle Slots in einer Transaktion. `p_source` ist `admin_ui`, `api` oder `ai`; erlaubt für Inhaber und Admins eines aktiven Betriebs. Jede Änderung steht im Audit-Protokoll (`tenant_admin_audit_events`, `bundle.created` bzw. `bundle.updated` mit dem Stand vorher und nachher); ein Speichern ohne Änderung schreibt nichts.

```json
{"id": null, "name": "Köfte Menü", "description": "Köfte nach Wahl, Beilage und Getränk", "imageUrl": "/images/menue.jpg",
 "priceCents": 1150, "categoryId": "<Menüs>", "isAvailable": false,
 "slots": [
  {"id": null, "name": "Hauptgericht", "description": null, "isRequired": true, "minSelections": 1, "maxSelections": 1, "isActive": true,
   "sourceCategoryId": null, "items": [{"productId": "<Köfte Classic>", "priceOverrideCents": null, "maxQuantity": 1, "defaultSelected": false, "isActive": true}]},
  {"id": null, "name": "Getränk", "description": null, "isRequired": true, "minSelections": 1, "maxSelections": 1, "isActive": true,
   "sourceCategoryId": "<Getränke>", "items": [{"productId": "<Ayran>", "priceOverrideCents": 50, "maxQuantity": 1, "defaultSelected": false, "isActive": true}]}]}
```

Antwort: `{"savedId": "<Menü-Produkt>", "menu": <Stand wie im Audit>}`. `id` leer legt ein neues Menü an (Slots dann ohne `id`); sonst muss `id` ein Menü des Betriebs sein und jede Slot-`id` ein Slot dieses Menüs. Slots, die fehlen, werden entfernt. Die Reihenfolge der Listen ist die Reihenfolge im Shop. Bei `sourceCategoryId` stehen alle Produkte der Kategorie im Slot; `items` tragen dann nur Einstellungen (und müssen zur Kategorie gehören).

Geprüft wird wie bei Optionsgruppen (`docs/OPTION_RULES.md`) und zusätzlich: 1 bis 10 Slots, mindestens einer aktiv; Menüpreis 0 bis 1.000 €; Bild-URL beginnt mit `https://`, `http://` oder `/`. Ablehnungen: `invalid menu` (Form oder Regel), `unknown product` / `unknown category` (anderer Betrieb oder gelöscht), `menu in menu` (ein Menü als Produkt eines Slots), `product not in source category`, `slot has no products`, `slot minimum not reachable`, `menu has no active slot` (alle `22023`), `menu not found` / `slot not found` (`P0002`), Rolle `42501`.

Fest für Slots: Aufpreise werden immer berechnet, nichts ist zusätzlich „inklusive“ (dafür ist der Menüpreis da), und der Shop zeigt die Bilder der Produkte. „Ausverkauft“ des Menüs ändert das RPC nicht (das ist der Schalter des Personals). Slots ändert nur dieses RPC: `save_option_group_v1` kennt nur Optionsgruppen (`kind = 'options'`) und antwortet bei einem Slot `option group not found` (im Admin: „Menü-Slots änderst du unter Sortiment → Menüs / Combos“), damit Aufpreis-Regeln und das Audit `bundle.updated` beim Menü bleiben.

**Steuersatz des Menüs:** Das RPC setzt ihn auf den Satz des Hauptgerichts, also des ersten aktiven Produkts im ersten aktiven Slot (Köfte Classic 7 %), und rechnet den Nettopreis danach. Er ist nur nominell: Die MwSt. einer Bestellung teilt den Menüpreis auf die gewählten Produkte auf (unten). Er benennt den HelloCash-Artikel des Menüs.

## Preis (der Server rechnet)

Menüpreis + Aufpreise der gewählten Slot-Produkte + Aufpreise der Optionen der gewählten Produkte. Preise aus dem Browser werden nie übernommen.

Beispiel aus der Spezifikation: Köfte Menü 11,50 € mit Köfte Classic (Knoblauch gratis, Ketchup 0,50 €, Käse 1,00 €), Salat (+1,00 €) und Cola kostet 14,00 €.

**Preismodi** (E3, `product_bundles.pricing_mode`, Migration `202610241702_menu_price_modes.sql`):

| Modus | Menüpreis der Auswahl |
|---|---|
| `fixed_plus_surcharges` (Standard) | der Preis des Menü-Produkts; Slot-Aufpreise kommen dazu |
| `sum_minus_percent` | Summe der Einzelpreise der gewählten Produkte minus `pricing_percent` % (0,01 bis 100, kaufmännisch auf ganze Cent gerundet) |
| `sum_minus_amount` | Summe der Einzelpreise der gewählten Produkte minus `pricing_amount_cents` (1 Cent bis 1.000 €), nie unter 0 € |

In beiden Summen-Modi zählt jedes gewählte Produkt mit seinem Einzelpreis; Slot-Aufpreise (`price_override_cents`) gelten nicht (`product_menu_config` schickt sie als 0, `menu_selection` ignoriert sie; Shop und Theke zeigen an den Slot-Kacheln deshalb keinen Aufpreis, `pricedMenu` in `packages/orders/src/menus.ts`). Optionen der gewählten Produkte kosten wie immer extra. Beispiel „Summe minus 10 %“: Köfte Classic 7,50 € + Salat 4,00 € + Cola 2,50 € = 14,00 €, Menüpreis 12,60 €; mit Ketchup und Käse 14,10 €. Der Menüpreis wird wie im festen Modus nach den Einzelpreisen auf die Produkte verteilt (unten). Eine Treueprämie verzichtet in jedem Modus auf den Menüpreis.

`menu_selection` nennt den Menüpreis der Auswahl als `menuPriceCents`; `price_cart`, `menu_offer` (Karte, „Zum Menü machen“, Upselling) und der Menü-Dialog im Shop rechnen damit.

`set_menu_pricing_v1(p_tenant_id, p_product_id, p_pricing, p_source)` (Inhaber und Admins, Admin, API, KI): `p_pricing = {"mode", "percent", "amountCents"}`, der Wert des anderen Modus leer. Auditiert als `bundle.updated` (Stand vorher und nachher mit `pricingMode`, `pricingPercent`, `pricingAmountCents`); ohne Änderung schreibt es nichts. Ablehnungen: `invalid menu pricing` (`22023`), `menu not found` (`P0002`), Rolle `42501`. Antwort: `{"productId", "pricingMode", "pricingPercent", "pricingAmountCents"}`.

## Aufteilung des Menüpreises für die MwSt. (Kapitänsentscheidung A4)

Ein Menü mit Getränk enthält Waren zu 7 % und zu 19 %. Der Menüpreis wird deshalb nach der Einzelverkaufspreismethode (BFH, Regelfall) auf die gewählten Produkte verteilt und je Bestandteil als `included_cents` gespeichert.

1. Gewicht je gewähltem Produkt: sein Einzelverkaufspreis (Bruttopreis des Produkts) minus dem Aufpreis, den es in diesem Menü kostet, mindestens 0. So zahlt „Salat +1 €“ seinen Aufpreis nicht doppelt, und ein Extra zum vollen Preis bekommt keinen Anteil am Menüpreis.
2. Anteil = Menüpreis × Gewicht / Summe der Gewichte, abgerundet auf ganze Cent.
3. Die übrigen Cent gehen einzeln an die größten Reste; bei gleichem Rest an den höheren Satz, dann an das frühere Produkt (wie die Liefergebühr in `docs/MWST_AUSWEIS.md`).
4. Haben alle Produkte das Gewicht 0, geht der ganze Menüpreis an das erste Produkt mit dem höchsten Satz.

Der Aufpreis eines Slot-Produkts gehört ganz zu diesem Produkt, Optionen eines Produkts zum Satz der Option.

| Beispiel | Anteile |
|---|---|
| 11,50 € mit Köfte Classic (7,50 €, 7 %), Pommes (3,50 €, 7 %), Cola (2,50 €, 19 %) | 6,39 € / 2,98 € / 2,13 € |
| 11,50 € mit Köfte Classic, Salat (4,00 €, +1,00 €, Gewicht 3,00 €), Cola | 6,64 € / 2,65 € (+ 1,00 €) / 2,21 € |

Die 30/70-Pauschale ist nicht gebaut; sie käme nur als Einstellung je Betrieb nach Bestätigung durch die Steuerberatung. Die Methode selbst bestätigt die Steuerberatung, bevor HelloCash-Belege live gehen.

## Eine Regel

- Datenbank: `menu_selection(menu, auswahl)` auf `product_menu_config(tenant, produkt)`, `bundle_shares(preis, teile)`. Der Bestell-RPC nutzt sie für jede Menü-Position.
- Fälle: `supabase/tests/product_bundles/cases.json` (`supabase/tests/product_bundles/run.sh`, dazu `03_admin.sql` für das Speicher-RPC).
- Admin: `apps/admin/src/MenuCatalog.tsx` und `apps/admin/src/menuModel.ts` (Prüfungen wie das RPC, Tests `apps/admin/tests/menus.test.mjs`).
- Shop: `menuSelection`, `menuPrice` und `bundleShares` in `packages/orders/src/menus.ts`, dieselbe Regel in TypeScript für den Menü-Dialog und den Warenkorb (Prüfung, Preis und Anteile vor der Bestellung). `packages/orders/tests/menus.test.mjs` läuft dieselben Fälle.

## Bestellung

Eine Menü-Position schickt die Slot-Auswahl als `option_ids` (wie Optionen: je Einheit eine ID, in der Reihenfolge der Wahl) und die Optionen jedes gewählten Produkts als `component_options`, eine Liste je Eintrag von `option_ids`:

```json
{"product_id": "<Köfte Menü>", "quantity": 1,
 "option_ids": ["<Köfte Classic>", "<Salat>", "<Cola>"],
 "component_options": [["<Knoblauch>", "<Ketchup>", "<Käse>"], [], []]}
```

Geprüft wird in dieser Reihenfolge, Fehler wie bei Optionen („Invalid product option“ bzw. „Product option requirements are not satisfied“ mit dem Hinweis `option_…`):

1. Die Slots wie eine Optionsgruppe: unbekannt, ausverkauft, falscher Slot, anderer Betrieb (`option_unknown`), zu oft dasselbe (`option_option_quantity`), Pflicht und Mindestens/Höchstens (`option_too_few`, `option_too_many`).
2. `component_options` fehlt, ist leer bzw. `null` oder hat genau so viele Listen wie `option_ids`, sonst `option_component_mismatch`. Bei einem Produkt, das kein Menü ist, ist `component_options` nicht erlaubt.
3. Je gewähltem Produkt (in Slot-Reihenfolge) seine Optionen mit seinen eigenen Regeln; eine Pflicht-Sauce der Köfte fehlt also auch im Menü nicht. Es zählen nur die Gruppen, deren Zuordnung „auch bei Combos und Menüs anzeigen“ hat (`product_option_config(tenant, produkt, true)` in `product_menu_config`, Migration `202610240901_option_group_menu_scope.sql`): eine Option einer anderen Gruppe ist im Menü `option_unknown`, eine solche Pflichtgruppe ist dort nicht Pflicht. SQL-Prüfungen: `supabase/tests/option_group_menu_scope/run.sh`.

Gespeichert wird wie bisher eine Zeile in `order_items` (Produkt = Menü, Satz = Satz des Menüs). Im vorhandenen `options`-JSON steht je gewähltem Produkt ein Eintrag mit `product_id` und `included_cents`, direkt danach seine Optionen mit `parent_id` (die ID seines Slot-Eintrags). Es gibt keine eigene Snapshot-Schicht (Entscheidung E1).

```json
[{"id": "<Slot-Auswahl>", "name": "Köfte Classic", "group_id": "<Hauptgericht>", "product_id": "<Köfte Classic>", "price_delta_cents": 0, "included_cents": 664, "tax_rate": 7},
 {"id": "<Knoblauch>", "name": "Knoblauch", "group_id": "<Saucen>", "parent_id": "<Slot-Auswahl>", "price_delta_cents": 0, "tax_rate": 7},
 {"id": "<Slot-Auswahl Salat>", "name": "Salat", "group_id": "<Beilage>", "product_id": "<Salat>", "price_delta_cents": 100, "included_cents": 265, "tax_rate": 7},
 {"id": "<Slot-Auswahl Cola>", "name": "Cola", "group_id": "<Getränk>", "product_id": "<Cola>", "price_delta_cents": 0, "included_cents": 221, "tax_rate": 19}]
```

Die MwSt. der Bestellung (`order_vat_breakdown`) rechnet je Bestandteil `price_delta_cents + included_cents` zu seinem Satz; der Teil des Menüs selbst ist, was übrig bleibt (normalerweise 0). Positionen ohne `included_cents` rechnen wie bisher. Die MwSt. im Warenkorb kommt von `quote_cart_v1` aus demselben Preislauf (`docs/PREISBERECHNUNG.md`).

## Im Shop

Was der Shop liest: `get_storefront_menus_v1(p_tenant_id)` (Gäste und Kunden). Je Menü, das im Shop steht und nicht ausverkauft ist, in der Reihenfolge der Speisekarte:

| Feld | Inhalt |
|---|---|
| `config` | `product_menu_config`, also genau das, womit der Bestell-RPC rechnet (Slots, Produkte mit Einzelpreis, Satz und eigenen Optionen) |
| `offer` | `menu_offer(config)`: Preis, Summe der Einzelpreise und Ersparnis der günstigsten Auswahl |
| `leads` | je Option des ersten Slots (die Hauptgerichte) das Angebot, wenn das Menü mit diesem Produkt beginnt |
| `banner` | `{carousel, card}`: die beiden Bilder des Menü-Banners im öffentlichen Bucket `menu-banners`, oder `null`, auch nach dem letzten Gültigkeitstag oder wenn ein aus Produktfotos gezeichneter Preis nicht mehr dem `offer` entspricht (`docs/MENU_BANNER.md`, Migrationen `202610231701_menu_banner.sql`, `202611011801_menu_banner_composition.sql`) |

**Günstigste Auswahl (`menu_offer`):** je Slot so viele Einheiten, wie er mindestens braucht (ein Pflicht-Slot eine), und zwar die Optionen mit dem kleinsten Aufpreis plus Pflichtoptionen ihres Produkts, dann dem kleinsten Einzelpreis plus Pflichtoptionen, dann in der Reihenfolge des Slots. Optionale Slots bleiben leer. Jedes gewählte Produkt bekommt die günstigsten Optionen, die seine Gruppen mindestens verlangen (`cheapest_required_options`: je Gruppe „Mindestens“ Einheiten, die inklusiven davon auf die teuersten gelegt; Migration `202610241001_menu_offer_mandatory_options.sql`). Ein Produkt, dessen Pflichtgruppen sich nicht erfüllen lassen, wird nicht gewählt. Gerechnet wird mit `menu_selection`, also wie der Bestell-RPC und `quote_cart_v1`: Preis = Menüpreis + Aufpreise + Optionen der Produkte, Einzelpreise = Summe der Einzelpreise der gewählten Produkte + dieselben Optionen (sie kosten im Menü und einzeln dasselbe), Ersparnis = Einzelpreise − Preis. Der Kartenpreis ist so nie kleiner als die günstigste Bestellung: „Köfte XXL“ 12,00 € mit zwei Köfte, deren Sauce Mindestens 1 und Inklusive 0 hat (+0,50 €), zeigt 13,00 €. `offer` trägt dazu `optionIds` und je Eintrag `componentOptions`. Beispiel Köfte Menü: Köfte Classic 7,50 € + Reis 3,00 € + Ayran 2,00 € = 12,50 € gegen 11,50 €, „Du sparst 1,00 €“. Die Zahl ist also die kleinste Ersparnis der günstigsten Wahl, nie mehr, als der Kunde wirklich spart.

| Stelle | Was der Kunde sieht |
|---|---|
| Speisekarte | Die Menüs stehen ganz oben in einem eigenen Abschnitt, auch wenn ihre Kategorie weiter hinten sortiert ist. Er heißt wie die Kategorie der Menüs („Menüs“, „Combos“), sonst „Menüs“. Eine Kategorie, in der nur Menüs stehen, erscheint nicht ein zweites Mal. Je Menü eine Coupon-Karte (mit Banner, sonst neutral mit „MENÜ“, Name und „Du sparst …“, nur wenn das Menü günstiger ist); ab 640 px als Wisch-Reihe, auf dem Handy als Kacheln, zwei nebeneinander. Darstellung: `docs/DESIGN_SYSTEM.md` „Shop v2“ und `docs/MENU_BANNER.md`. |
| Produktfenster eines Hauptgerichts | Kasten „Als Menü · Köfte Menü für 11,50 € · + Beilage und Getränk für 3,50 € mehr · Du sparst 1,50 €“ mit „Zum Menü machen“. Er öffnet den Menü-Dialog mit diesem Produkt im ersten Slot, mit den schon gewählten Optionen und dem Hinweis zur Zubereitung, beim ersten Schritt, der noch offen ist (meist Schritt 2). Nicht beim Bearbeiten einer Position und nicht bei einer Treueprämie. Ob und welches Menü (höchstens eines) der Kasten zeigt, entscheidet seit B7 die Upselling-Regel des Produktfensters, standardmäßig „Zum Menü machen“ mit dem Menü der größten Ersparnis (`docs/UPSELLING.md`). |
| Menü-Dialog | Schrittanzeige „Schritt 2 von 5 · Beilage wählen“ über einem schmalen Balken mit je einem Segment für Hauptgericht, Beilage, Getränk, Extras und Übersicht, darunter die Bestandteile als Kacheln (Produktbild des gewählten Produkts, ein Getränk mit einem kleinen Bild aus bis zu drei seiner Getränkefotos, Cola, Fanta und Gazoz zuerst (`drinkPictures`), ohne Fotos ein Symbol; das Gewählte mit seinen Optionen, Haken, sobald der Teil passt; antippen springt wie das Segment; auf dem Handy kleine Kacheln in einer Reihe, Bild und Name). Ein Pflicht-Slot mit nur einem Produkt ist schon gewählt und fragt nichts (`presetMenuUnits`): das Köfte-Menü öffnet direkt bei „Zutaten für Köfte im Brot“, ohne erst „Köfte im Brot“ anzutippen (Auftrag des Inhabers 29.11.2026), „Zum Menü machen“ beim ersten offenen Schritt oder den Optionen des nächsten Bestandteils (z. B. „Soßen zu Pommes“). Je Slot ein Schritt; hat das gewählte Produkt eigene Optionsgruppen, folgt je Gruppe ein Schritt direkt danach, Zutaten vor Soße („Zutaten für Köfte Classic“, dann „Soße für Köfte Classic“; siehe „Schritte“ unten). „Weiter“ prüft den Schritt und nennt, was fehlt. Die Übersicht zeigt „Dein Menü“ mit Bestandteilen, Optionen und Aufpreisen, die Ersparnis der eigenen Auswahl, Allergene und den Hinweis zur Zubereitung. Die Auswahl der Optionen ist dieselbe Oberfläche wie im Produktfenster (`OptionGroups`). |
| Warenkorb, Kasse, Bestätigung, Zahlungsrückkehr, Kundenkonto | Das Menü mit seinen Bestandteilen eingerückt, jeweils mit Optionen und Aufpreisen, darunter die MwSt. je Satz. Antippen im Warenkorb öffnet den Dialog auf der Übersicht. Fehlt die Konfiguration des Menüs (Abruf fehlgeschlagen oder Menü nicht mehr im Angebot), bleibt die Position unverändert und der Warenkorb zeigt „Menü kann gerade nicht bearbeitet werden“; entfernen und bestellen geht weiter, der Bestell-RPC entscheidet. |

Die Speisekarte erscheint erst mit den Menüs. Schlägt `get_storefront_menus_v1` fehl, liest der Shop `product_bundles` und lässt die Menü-Produkte weg; ein Menü öffnet nie das normale Produktfenster.

Der Dialog rechnet mit `menuSelection` auf der Konfiguration des Servers; der Bestell-RPC rechnet jede Menü-Position noch einmal. Die Warenkorb-Position trägt die Slot-Auswahl als `options` (mit `included_cents`) und je Eintrag die Optionen des Produkts als `component_options`; so geht sie an den Bestell-RPC und an `quote_cart_v1`, das Preis und MwSt. im Warenkorb rechnet (`docs/PREISBERECHNUNG.md`). Die Seite „Allergene & Zusatzstoffe“ listet Menüs nicht, ihre Bestandteile stehen dort einzeln.

`get_public_order_confirmation_v1` (Rückkehr von Stripe oder PayPal) liefert je Position zusätzlich `options`, damit auch diese Seite die Bestandteile zeigt.

SQL-Prüfungen: `supabase/tests/menu_storefront/run.sh` (auf den Menü-Fixtures von `product_bundles`). Shop: `apps/ordering/tests/shop-menus.test.mjs`.

## Schritte

Shop und Theke gehen ein Menü gleich durch (`menuFlow`, `menuFlowCheck` in `packages/orders/src/menus.ts`): die Teile sind die Slots in ihrer Reihenfolge; ein Teil hat den Schritt seiner Wahl („slot:<Slot>“) und danach je gewähltem Produkt einen Schritt je eigener Optionsgruppe in der Reihenfolge von `optionSteps` (erst Zutaten, dann Soße; `docs/OPTION_RULES.md` „Schritte und Kacheln“), Schlüssel „options:<Slot>:<n-te Einheit des Slots>:<Gruppe>“. Ein Schritt prüft nur seinen Teil (seinen Slot bzw. die eine Gruppe seines Produkts). Ein Pflicht-Slot mit nur einem Produkt ist beim Öffnen schon gewählt (`presetMenuUnits`) und hat dann keinen eigenen Schritt, solange sein Produkt Optionsgruppen hat (`shownMenuFlow`); der Dialog öffnet beim ersten Schritt, der nicht passt oder nach Optionen eines Produkts fragt (`menuStartStep`). Ein Teil gilt als Getränk (Kachel mit bis zu drei Getränkefotos statt des Produktbilds, `drinkPictures`), wenn sein Slot so heißt (`menuPartKind`); an der Theke auch, wenn alle seine Produkte Getränke sind. Preis und Prüfung der ganzen Auswahl bleiben `menuSelection`.

## Allergene, Treue, Anzeige

- **Allergene:** Das Menü braucht keine eigene Erklärung. Jedes gewählte Produkt und jede Option braucht ihre (die des verknüpften Produkts), sonst wird die Bestellung abgelehnt („allergen information missing: …“).
- **Treuekarte:** Produkte in einem Menü bringen keine Stempel (Kapitänsentscheidung A3), denn gezählt wird `order_items.product_id`. Ist das Menü selbst eine Prämie, kostet es nur seine Aufpreise; die Anteile sind dann 0 €.
- **Anzeige:** Küche, Admin-Bestelldetail, Kundenkonto und E-Mail zeigen die Bestandteile eingerückt unter dem Menü, jeweils mit ihren Optionen. Dasselbe Produkt mehrfach ohne eigene Optionen erscheint als „2× Extra Fleisch“.
- **Erneut bestellen (Kundenkonto):** Ein Menü wird aus seinen Bestandteilen und deren Optionen neu gebaut und mit der Regel zum heutigen Preis berechnet. Was das Menü nicht mehr anbietet, fällt weg; passt die Auswahl dann nicht mehr (z. B. fehlt eine Pflicht-Sauce), wird die Position übersprungen und als „nicht mehr unverändert verfügbar“ gezählt.
- **Admin „Extras & Optionen“:** zeigt nur Optionsgruppen (`kind = 'options'`), keine Slots; die Slots bearbeitet der Menü-Editor.
- **HelloCash (Kapitänsentscheidung M1):** Ein Menü ist ein eigener HelloCash-Artikel wie jedes Produkt: Name, Menüpreis als Außer-Haus-Preis, nomineller Satz (Hauptgericht), Kategorie. Neu angelegt wird er ohne Bestandsführung (`stock_status = 2`); der Bestand gehört den Produkten im Menü. Der Abgleich markiert ihn („Menü: eigener Artikel ohne Bestand“). Auf dem späteren Beleg steht das Menü als Kopfzeile zu 0,00 €, darunter die gewählten Produkte mit ihrem Anteil und ihrem eigenen Satz; das baut der Belegschritt aus `order_items.options`.
