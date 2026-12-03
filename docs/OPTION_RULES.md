# Produktoptionen (Optionsgruppen)

Optionsgruppen sind die eine Auswahl-Logik des Sortiments: „Sauce wählen“, „Getränk dazu“, „Beilage“, „Extras“, „Größe“, „Fleisch“, „Teig“. Sie ersetzen die „Features“ und „Feature-Packages“ des alten Systems. Wünsche zur Zubereitung („ohne Zwiebeln“, „extra scharf“) bleiben Hinweise an der Position, keine Optionen.

Admin: Sortiment → Extras & Optionen. Migrationen: `supabase/migrations/202610221201_option_groups_complete.sql`, `supabase/migrations/202610221202_product_sold_out.sql` (Ausverkauft), `supabase/migrations/202610222101_product_bundles.sql` (Art der Gruppe, Menü-Slots, `docs/MENUES.md`), `supabase/migrations/202610222301_product_bundle_admin.sql` (keine Menüs aus einer Kategorie, Slots nur über den Menü-Editor), `supabase/migrations/202610240901_option_group_menu_scope.sql` (Gruppe auch im Menü zeigen oder nicht), `supabase/migrations/202611281201_option_item_images.sql` (Bilder der Optionen, unten).

## Eine Option ist ein Produkt

Jede Option verweist auf ein echtes Produkt (`product_option_group_items.linked_product_id`). Cola, Ketchup oder Extra Fleisch werden nicht doppelt angelegt. Preis, MwSt.-Satz, Allergene, Bild, Beschreibung, Bestand und HelloCash-Zuordnung bleiben beim Produkt. Der Shop zeigt Name, Bild und Beschreibung des Produkts, so wie es jetzt heißt.

Ältere Optionen ohne Produkt (Freitext mit `price_delta_cents`) funktionieren weiter. Der Editor lässt sie unverändert.

## Im Shop und Ausverkauft

Ein Produkt hat zwei getrennte Schalter (Admin: Produktliste, Spalte Status; Personal darf beide umschalten, die Küche keinen):

| Schalter | Spalte | Bedeutung |
|---|---|---|
| Im Shop / Nur als Option | `is_available` | An: einzeln auf der Speisekarte. Aus: nicht einzeln gelistet, als Option anderer Produkte weiter angeboten und berechnet (z. B. eine Sauce, die nur als Option verkauft wird). |
| Ausverkauft | `is_sold_out` | Nirgends bestellbar: nicht auf der Speisekarte, in keiner Optionsgruppe (`product_option_config` lässt die Option weg, der Shop zeigt sie nicht, der Bestell-RPC lehnt sie als „Invalid product option“ ab), nicht als Treueprämie, und der Bestell-RPC lehnt das Produkt selbst ab („A product is no longer available“). Das gilt auch in Menü-Slots (`docs/MENUES.md`). |

Ist das einzige Produkt einer Pflichtgruppe ausverkauft, ist das Gericht so lange nicht bestellbar.

**Protokoll** (Migration `202611030102`): Jedes Umschalten der beiden Schalter und jedes Löschen eines Produkts schreibt eine Zeile in `tenant_admin_audit_events`, egal über welchen Weg (Produktliste einzeln oder als Sammelaktion, Menü-Editor, RPC, SQL). Aktionen `product.availability_changed` (vorher: Name, `is_available`, `is_sold_out`; nachher: beide Schalter) und `product.deleted` (vorher: Name, Kategorie, beide Schalter). Eine Sammelaktion schreibt eine Zeile je Produkt mit `batch` = Anzahl der Produkte. Dazu wer (Person und Rolle) und der Kanal: `admin_ui` (Admin), `ai` / `api` (wenn ein RPC das per `koefteman.audit_source` angibt), `sync` (Übernahme aus einer Integration), `api` ohne Person (Service-Rolle). Andere Änderungen am Produkt (Name, Preis, …) schreiben hier keine Zeile. Archivieren und Wiederherstellen (unten) schreiben keine `product.availability_changed`-Zeile, sondern `product.archived` / `product.restored` (Migration `202611030401`).

## Bald verfügbar

Migration `supabase/migrations/202611032001_product_coming_soon.sql`, Regel `packages/orders/src/coming-soon.ts` (Shop, Theke, Admin) und `public.product_is_coming_soon` (Datenbank). Für Produkte, die später eingeführt werden („ausgrauen, aber dennoch anzeigen, verfügbar ab 01.12.“):

| Feld | Spalte | Bedeutung |
|---|---|---|
| Bald verfügbar | `coming_soon` | An: das Produkt bleibt im Shop sichtbar, ausgegraut, mit „Bald verfügbar“ oder „Ab 01.12.“, ohne „+“ und ohne Produktfenster. Nirgends bestellbar: nicht im Shop, nicht an der Theke, nicht als Option oder im Menü-Slot (`product_option_config` lässt es weg wie ein ausverkauftes), nicht als Treueprämie oder Upselling-Vorschlag. |
| Verfügbar ab | `available_from` | Optional, nur mit dem Schalter. Ab diesem Tag (Kalendertag des Betriebs, `tenants.timezone`, sonst Europe/Berlin) ist das Produkt **ohne Umschalten** normal bestellbar; es gibt keinen Cron, jede Prüfung vergleicht mit dem heutigen Tag. Ohne Tag bleibt es ausgegraut, bis jemand den Schalter ausschaltet. |

- Angezeigt wird nur, was „Im Shop“ ist: ein Produkt „Nur als Option“ bleibt auch mit „Bald verfügbar“ unsichtbar (die Storefront-Policy ist unverändert).
- Der Server lehnt jede Bestellzeile eines solchen Produkts ab, egal über welchen Weg sie entsteht (Trigger `order_items_coming_soon_guard`: Shop-Checkout, Theke, jeder spätere Import; „A product is no longer available“, Hinweis `product_coming_soon`). Ein im Browser gemerkter Warenkorb verliert die Zeile mit einem Hinweis.
- Setzen dürfen Inhaber und Admin (Produkt bearbeiten → Verfügbarkeit, Liste: Status-Filter „Bald verfügbar“ und Badge „Ab 01.12.“), Personal nicht. Usta schlägt es mit `propose_product_coming_soon` vor (`docs/USTA_SORTIMENT.md`), angenommen wird nur mit „Annehmen“.
- HelloCash: der Artikel wird bis zum Tag **inaktiv** übertragen (`docs/HELLOCASH.md`).
- Protokoll: `product.coming_soon_changed` (vorher Name, `coming_soon`, `available_from`; nachher beide Felder), mit denselben Kanälen wie `product.availability_changed`.

**Archiviert** (Migration `202611030401_usta_menu_draft.sql`, `docs/USTA_SORTIMENT.md`): ein drittes Merkmal für alte Produkte. Ein archiviertes Produkt ist aus dem Shop und gilt überall als ausverkauft (`archived_at` gesetzt, `is_available` aus, `is_sold_out` an; die Datenbank hält das fest, die Schalter bleiben gesperrt, bis es wiederhergestellt ist), steht nicht mehr in der Produktliste (Filter „Archiviert“) und wird nie gelöscht. Archivieren und Wiederherstellen nur über `set_products_archived_v1` (Inhaber und Admin, auditiert); wiederhergestellt ist es „nicht im Shop“ und nicht ausverkauft.

## Einstellungen einer Gruppe

| Einstellung | Spalte | Bedeutung |
|---|---|---|
| Art | `kind` | `options` (Optionsgruppe eines Produkts) oder `bundle_slot` (Slot eines Menüs, `docs/MENUES.md`). Ein Menü bietet nur seine Slots an, jedes andere Produkt nur seine Optionsgruppen. Sortiment → Extras & Optionen zeigt nur `options`. |
| Einfach-/Mehrfachauswahl | `max_selections` = 1 / > 1 oder leer | Bei Einfachauswahl ersetzt eine neue Wahl die alte. |
| Pflichtauswahl | `is_required` | Mindestens 1 Auswahl. |
| Mindestens / Höchstens | `min_selections`, `max_selections` | Gezählt werden Einheiten: 2× Extra Fleisch zählt 2. Leer = beliebig viele. Höchstens 3 heißt nicht „jede Option 3×“: wie oft eine einzelne Option geht, sagt ihr „Max. pro Option“. Darf keine Option mehrfach, sagt der Editor das, und der Shop schreibt „je Option 1×“ zur Regel der Gruppe. |
| Inklusive | `free_selection_count` | Die ersten N gewählten Einheiten mit Aufpreis sind gratis; 0-€-Optionen verbrauchen keinen Gratisplatz (siehe unten). |
| Weitere kosten Aufpreis | `charge_additional_from_product` | Aus: jede Option der Gruppe ist gratis. |
| Bilder anzeigen | `show_images` | Der Shop zeigt das Bild jeder Option, die eines hat (unten „Bilder der Optionen“); eine Option ohne Bild bleibt eine Textzeile. |
| Beschreibungen anzeigen | `show_descriptions` | Der Shop zeigt die Produktbeschreibung jeder Option. |
| Aktiv, Reihenfolge | `is_active`, `sort_order` | Inaktive Gruppen zeigt der Shop nicht. |
| Kategorie als Quelle | `source_category_id` | Jedes Produkt dieser Kategorie ist eine Option, außer Menüs (`docs/MENUES.md`). Ein neues Produkt der Kategorie kommt von selbst dazu (am Ende), ein verschobenes oder gelöschtes fällt weg. Die Einstellungen der übrigen Optionen bleiben. |
| Angeboten bei | `product_option_group_products` | Die Produkte, bei denen der Shop die Gruppe zeigt. |
| auch bei Combos und Menüs anzeigen | `product_option_group_products.show_in_menus` | Je Produkt unter „Angeboten bei“ (und je Gruppe im Produktfenster unter Sortiment → Produkte, Abschnitt „Optionen“) ein zweiter Haken: An, zeigt der Shop die Gruppe auch, wenn das Produkt in einem Menü gewählt wird; aus, nur wenn es einzeln bestellt wird (z. B. „Getränk dazu“ beim Toast, aber nicht im Menü mit eigenem Getränke-Slot). Standard an, auch für alle Zuordnungen von vor der Einführung. Der Server prüft dasselbe (`docs/MENUES.md`). |

## Einstellungen einer Option

| Einstellung | Spalte | Bedeutung |
|---|---|---|
| Aufpreis | `price_override_cents` | Preis der Option in dieser Gruppe. Leer = Bruttopreis des Produkts. |
| Max. pro Option | `max_quantity` | Wie oft dieselbe Option in einer Position gewählt werden darf. Standard 1 (einmal). Beispiel: Extra Fleisch bis zu 3×. Ab 2 zeigt der Shop unter der Option „bis zu N×“ (ihr eigener Wert, höchstens „Höchstens“ der Gruppe). |
| Vorausgewählt | `default_selected` | Wählt seit der Kapitänsentscheidung vom 28.11.2026 („es ist nie nirgendswo was vorausgewählt ab jetzt“) nichts mehr vor: Shop und Theke (Admin und Küchen-App) öffnen jede Gruppe leer, wer eine Pflichtgruppe hat, wählt selbst. Ohne die Option in der Auswahl erscheint sie in der Küche (Küchenansicht, Küchenbon, Epson-Küchendruck) als „ohne X“ (`order_items.removed_options`, Migration `202611092101`). |
| Aktiv | `is_active` | Die Option nur in dieser Gruppe an- oder ausschalten. Personal darf nur das umschalten. Ausverkauft in allen Gruppen: der Schalter „Ausverkauft“ am Produkt. |

## Preis und Prüfung

Der Server rechnet, der Shop zeigt nur eine Vorschau mit derselben Regel. Eine Regel, zwei Umsetzungen mit gemeinsamen Testfällen:

- Datenbank: `option_selection(config, selection)` auf `product_option_config(tenant, product)`. Der Preislauf `price_cart` (Warenkorb-Angebot und Bestellung, `docs/PREISBERECHNUNG.md`) nutzt sie für jede Position.
- Shop: `packages/orders/src/options.ts`, die Konfiguration liest er mit `get_product_options_v1`.
- Gemeinsame Fälle: `supabase/tests/option_groups/cases.json` (SQL: `supabase/tests/option_groups/run.sh`, TypeScript: `packages/orders/tests/options.test.mjs`).

Eine Auswahl ist die Liste der gewählten Options-IDs in der Reihenfolge, in der der Kunde sie gewählt hat, je Einheit einmal (`option_ids` einer Position). Geprüft wird in dieser Reihenfolge:

1. Jede ID ist eine aktive Option einer aktiven Gruppe dieses Produkts, deren Produkt nicht ausverkauft ist, sonst „Invalid product option“.
2. Keine Option öfter als ihr „Max. pro Option“. Dieselbe Option zweimal bei „einmal“ wird abgelehnt (Befund P-2: dreimal dieselbe Sauce kam an „max. 2“ vorbei).
3. Je Gruppe liegen die Einheiten zwischen Mindestens (bei Pflicht mindestens 1) und Höchstens.

Fehler 2 und 3 lauten „Product option requirements are not satisfied“, der Hinweis (`hint`) nennt die Regel: `option_option_quantity`, `option_too_few`, `option_too_many`.

**Inklusive:** Je Gruppe sind die ersten N Einheiten mit Aufpreis (`chargeCents` > 0) in der Reihenfolge der Auswahl gratis, jede weitere kostet ihren Aufpreis. Kapitänsentscheidung A1 (Befund P-1): „gratis ist die erste“. Eine 0-€-Option kostet nichts und verbraucht keinen Gratisplatz (Kapitänsentscheidung A3 vom 28.11.2026, Migration `202611281231`): Chili-Öl ist in den Soßengruppen gratis und lässt die eine Gratis-Soße frei, egal ob es vor oder nach der Soße gewählt wird; Chili-Öl, Ketchup und Knoblauch kosten zusammen +0,30 €. Die Reihenfolge ist Teil der Auswahl und fest dokumentiert, dieselbe Liste ergibt immer denselben Preis. Damit es für den Kunden egal ist, was er zuerst wählt, kosten alle Optionen einer Gruppe mit „inklusive“ gleich viel (so die Praxis des Betriebs, z. B. alle Saucen gleich teuer). Der Editor weist darauf hin.

An der Bestellung (`order_items.options`) steht je Einheit ein Eintrag mit `id`, `name`, `group_id`, `price_delta_cents` (berechneter Preis dieser Einheit) und `tax_rate` (Satz des Produkts der Option, sonst der Satz der Position). 2× Extra Fleisch sind zwei Einträge. Warenkorb, Kasse, Kundenkonto, Admin und Küche zeigen sie zusammengefasst („2× Extra Fleisch“).

## Bilder der Optionen

Jede Option (Zutat, Soße, Extra) kann ein Bild haben; ohne Bild erscheint sie als reine Text-Kachel bzw. Textzeile. Das Bild einer Option ist das **Foto ihres Produkts** (`linked_product_id`, `docs/PRODUKTFOTOS.md`), kein eigenes Feld: dieselbe Mediathek, derselbe Bucket `product-images`, dieselben Zuschnitte. Gezeigt wird der quadratische Ausschnitt (1:1), ganz und auf Weiß. Am besten sind quadratische Bilder auf weißem Hintergrund (z. B. 1024 × 1024 px); sie bleiben im quadratischen Ausschnitt vollständig, der 4:3-Ausschnitt für Produktkarte und Produktfenster ist die mittlere Fläche.

**Admin:** Sortiment → Extras & Optionen → Gruppe bearbeiten → Tabelle „Optionen“, Spalte **Bild**: Vorschau oder „Kein Bild“, dazu **Hochladen**, **Ersetzen** und **Entfernen** (nur Inhaber und Admins eines aktiven Betriebs; Personal und Küche sehen nur die Vorschau). Das Bild wird sofort gespeichert, nicht erst mit „Speichern“ der Gruppe, und gilt überall, wo das Produkt erscheint. Entfernen nimmt das Foto vom Produkt; es bleibt in der Mediathek.

**Mehrere Bilder auf einmal:** Knopf **Bilder zuordnen** (Inhaber und Admins) über der Liste. Dateien wählen; jede Datei wird der Option zugeordnet, deren Namen sie trägt: Kleinbuchstaben, Bindestrich statt Leerzeichen oder Unterstrich, ß als ss, Akzente weg, Umlaute als ae/oe/ue oder ohne e, Endung egal. Beispiele: `sumak-zwiebel.png` → Sumak-Zwiebel, `knoblauchsosse.png` → Knoblauchsoße, `chili-oel.png` → Chili-Öl, `jalapeno.png` → Jalapeño, `sweet-chili.png` → Sweet Chili. Verglichen werden die Produkte aller Optionen der Optionsgruppen (jedes Produkt einmal). Der Admin zeigt vor dem Speichern, was wohin geht (und welches vorhandene Bild ersetzt wird), und listet jede Datei, die er **nicht** zuordnet, mit dem Grund: keine Option mit diesem Namen, passt zu mehreren Optionen, mehrere Dateien für dieselbe Option, kein Bild. Geraten wird nicht. Darunter stehen die Optionen, die noch kein Bild haben, mit dem passenden Dateinamen. „N Bilder speichern“ lädt die zugeordneten nacheinander hoch und zeigt je Datei, ob es geklappt hat. Modell: `apps/admin/src/optionImageModel.ts`, Ansicht: `apps/admin/src/OptionImages.tsx`.

**Anzeige:**

| Wo | Bild |
|---|---|
| Shop (Produktfenster, Menü-Slot, Optionen eines Menü-Bestandteils) | in Gruppen mit „Bilder anzeigen“: der quadratische Ausschnitt aus der Optionskonfiguration (`imagePath`), sonst wie bisher die kleine Kopie bzw. die Bild-URL des Produkts; ohne Bild kein leerer Rahmen, nur Text |
| Theke im Admin und Theke auf `kueche.koefteman.example` | jede Options-Kachel (auch mit −/+), unabhängig von „Bilder anzeigen“: der quadratische Ausschnitt; ohne Foto nur Text |

Optionen sind meist Produkte „Nur als Option“, die Gäste nicht aus `products` lesen dürfen. Deshalb trägt die Konfiguration (`product_option_config`, also `get_product_options_v1` und die Menü-Konfiguration) je Option `imagePath`: den Pfad des quadratischen Ausschnitts (`image_square_path`) des Produkts, wenn es ein Foto hat, sonst `null`. Preis und Prüfung lesen den Schlüssel nicht. Shop und Theke zeigen nur Pfade der Form `<tenant>/<uuid>-square.<jpg|png|webp>` aus dem öffentlichen Bucket. Tests: `supabase/tests/option_item_images/run.sh` (SQL), `apps/admin/tests/option-images.test.mjs`, `apps/admin/tests/edit-dialogs.test.mjs` (Spalte Bild, Sammel-Zuordnung), `apps/admin/tests/kitchen-option-images.test.mjs` (Theke), `apps/ordering/tests/product-options.test.mjs` und `apps/ordering/tests/shop-menus.test.mjs` (Shop), `packages/orders/tests/options.test.mjs`.

## Schritte und Kacheln

Shop (Produktfenster und Menü-Dialog) und Theke (Admin und Küchen-App) zeigen die Optionen eines Produkts im selben Schema (`optionSteps` in `packages/orders/src/options.ts`): ein Schritt je Gruppe, erst die eigene Wahl des Produkts (Größe, Fleisch, Teig …), dann die Zutaten, dann die Soße, ein Getränk zuletzt; Gruppen derselben Art behalten ihre Reihenfolge. Die Art kommt aus dem Namen der Gruppe (`optionStepKind`): „Soße“, „Sauce“, „Pommes-Soße“, „Dips“ sind Soßen, „Getränk …“ ein Getränk, „Zutaten“, „Extras“, „Belag“, „Topping“, „Salat“, „Gemüse“ Zutaten. Die Reihenfolge ist nur Anzeige: die Auswahl (und damit, welche Einheiten inklusive sind) bleibt in der Reihenfolge, in der gewählt wurde.

- Ein Schritt prüft nur seine Gruppe (`stepSelection`); „Weiter“ geht erst, wenn sie passt. Fehlt beim Hinzufügen noch etwas, öffnet der erste offene Schritt in Schrittreihenfolge (`failingStep`).
- Jede Option ist eine quadratische Kachel (vier nebeneinander; auf dem Handy, bis 520 px im Shop und 640 px an der Theke, kompakt drei nebeneinander: rundes Bild, wenn die Option eins hat, Name, Preis-Etikett; im Menü-Dialog die Wahl eines Slots, also welches Produkt oder Getränk den Bestandteil füllt (z. B. Pommesbrötchen, Pommesbrot), im Shop auf dem Handy zwei größere Kacheln nebeneinander mit dem ganzen Bild in Kachelbreite, Auftrag des Inhabers 30.11.2026; Zutaten und Soßen bleiben drei nebeneinander) mit Preis-Etikett: was die gewählte Option kostet, sonst was eine Einheit mehr jetzt kostet (`optionTileCharge`; solange die Gruppe noch inklusive Einheiten hat 0, bei Einfachauswahl der Preis statt der jetzigen Wahl). 0 heißt „gratis“, sonst „+0,30 €“. Das Etikett steht einzeilig immer am Fuß der Kachel (bei − n + darunter), die Kacheln einer Reihe sind gleich hoch: so stehen die Preise einer Reihe auf einer Höhe, wie viele Zeilen der Name auch braucht (Preise auf gleicher Höhe (Inhaber 30.11.2026: „die preise müssen bei den kacheln immer auf gleicher höhe sein“)). Die Etiketten rechnen live mit (Auftrag des Inhabers 29.11.2026): ist die Gratis-Soße gewählt (Pommes und Nuggets: beide), zeigen alle übrigen sofort „+0,30 €“; Chili-Öl (0 €) bleibt „gratis“ und lässt den Gratisplatz frei. Gewählt: roter Rand, hellrote Fläche, Häkchen, die Schrift bleibt dunkel.
- Unter der Regel der Gruppe („Bis zu 3 · je Option 1×“, `ruleHint`) steht ihre Preisregel, aus den Daten gebaut (`optionPriceHint`, Shop und Theke dieselben Worte): „Petersilie, Sumak-Zwiebel, Eisbergsalat, Tomate gratis · jede weitere Zutat +0,30 €“, „1 Soße gratis · Chili-Öl immer gratis · jede weitere Soße +0,30 €“, „2 Soßen gratis · …“; bei verschiedenen Aufpreisen „ab“ dem kleinsten. Keine Preisregel bei Einfachauswahl (jede Kachel nennt ihren Preis), wenn nichts extra kostet, und bei einem Menü-Slot (die Kacheln zeigen die Aufpreise). Die Texte der Produkte und Gruppen pflegt der Betrieb im Admin (am 29.11.2026 vereinheitlicht, z. B. „1 Soße gratis, jede weitere +0,30 €. Chili-Öl immer gratis.“); hat eine Gruppe eine eigene Beschreibung, zeigt der Shop nur sie, die errechnete Preisregel nur bei einer Gruppe ohne Beschreibung. Die Theke zeigt keine Beschreibung der Gruppe und immer die Preisregel.
- Die Preise selbst stehen in den Daten (Aufpreis, Inklusive); die Kacheln zeigen nur, was die Daten sagen.

## Getränk zum Produkt

Den fest eingebauten Kasten „ETWAS ZU TRINKEN?“ (alle Produkte der Kategorie `getraenke`) gibt es nicht mehr (Kapitänsentscheidung A5). Wer zu einem Gericht ein Getränk anbieten will, legt eine Gruppe an, z. B. „Getränk dazu“ mit Quelle „Ganze Kategorie: Getränke“, optional, Einfachauswahl, und hängt sie unter „Angeboten bei“ an die Gerichte. Das Getränk ist dann eine Option der Position (zum Preis des Getränks oder mit eigenem Aufpreis) statt einer eigenen Warenkorbzeile. Bestehende Bestellungen und Warenkörbe mit Getränk als eigener Zeile bleiben unverändert.

## Speichern

`save_option_group_v1(p_tenant_id, p_group, p_source)` speichert eine Gruppe mit ihren Optionen und Produkten in einem Schritt: nur Inhaber und Admins eines aktiven Betriebs, strenge Prüfung der Schlüssel und Werte (wie oben, dazu „Inklusive“ und „Max. pro Option“ höchstens „Höchstens“, Vorauswahl passt in die Gruppe, Mindestauswahl erreichbar), nur Produkte und Kategorien des eigenen Betriebs, Audit als `option_group.created` / `option_group.updated` mit vorher/nachher. Optional `menuProductIds`: die Produkte aus `productIds`, bei denen die Gruppe auch im Menü erscheint (nur zusammen mit `productIds`, sonst `invalid option group`); fehlt es, bleibt der Haken bestehender Zuordnungen, neue bekommen ihn. Admin, API und KI nutzen denselben RPC. Er speichert nur Optionsgruppen (`kind = 'options'`); einen Menü-Slot lehnt er mit `option group not found` ab, Slots speichert `save_product_bundle_v1` (`docs/MENUES.md`). Löschen bleibt ein direktes Löschen der Gruppe (Optionen und Zuordnungen gehen mit).
