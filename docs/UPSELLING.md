# Upselling (Vorschläge im Shop)

Stand: 23.10.2026 (Plan Phase B, B7). Migration: `supabase/migrations/202610231601_upselling.sql`. Shop: `apps/ordering/src/upsell.ts`, `apps/ordering/src/UpsellViews.tsx`. Admin: Marketing → Upselling (`apps/admin/src/UpsellSettings.tsx`, `apps/admin/src/upsellModel.ts`). Tests: `supabase/tests/upselling/run.sh`, `node --test apps/admin/tests/upselling.test.mjs apps/ordering/tests/shop-menus.test.mjs`.

Der Shop schlägt an vier Stellen etwas dazu vor. Je Schritt sieht der Kunde höchstens einen Vorschlag. Welcher es ist, legt der Betrieb mit Regeln im Admin fest. Den Preis eines Vorschlags rechnet immer der Server.

## Die vier Schritte

| Schritt | Wo | Was vorgeschlagen wird |
|---|---|---|
| `product` | Produktfenster eines Produkts | Ein Menü: der Kasten „Zum Menü machen“ aus `docs/MENUES.md`. Er öffnet den vorhandenen Menü-Dialog mit dem Produkt als Hauptgericht. Nicht beim Bearbeiten einer Position, nicht bei einer Treueprämie und nicht im Fenster eines Menüs. |
| `add` | Warenkorb direkt nach dem Hinzufügen | Ein Produkt, z. B. „Dazu ein Ayran?“. Auslöser ist das gerade hinzugefügte Produkt (auch ein Menü). |
| `cart` | Warenkorb, wenn er sonst geöffnet wird | Ein Produkt, passend zu dem, was im Warenkorb liegt. |
| `checkout` | Kasse, über der Zahlung | Ein Produkt, als letzte Gelegenheit vor dem Bezahlen. Nur an der Kasse des Shops, nicht an der Kasse aus dem Kundenkonto. |

**Einmal je Besuch.** Der Shop fragt einmal, wenn das Produktfenster, der Warenkorb oder die Kasse aufgeht, mit dem Warenkorb von diesem Moment. Eine Mengenänderung fragt nicht neu. Nach „Hinzufügen“ oder „Nein, danke“ kommt in diesem Besuch kein weiterer Vorschlag. Nach einem Hinzufügen zeigt der Warenkorb den `add`-Vorschlag statt des `cart`-Vorschlags.

**Annehmen.** Ein Produkt ohne Pflichtoptionen kommt mit „+ Hinzufügen“ direkt in den Warenkorb, ohne Optionen wie aus dem unberührten Produktfenster (nichts ist vorausgewählt, `docs/OPTION_RULES.md`). Ein Produkt mit Pflichtoptionen („ab 7,50 €“) öffnet mit „Auswählen →“ das Produktfenster, ein Menü den Menü-Dialog. Angenommen ist der Vorschlag erst, wenn die Position im Warenkorb liegt.

## Regeln (Marketing → Upselling)

Eine Regel hat einen Namen, einen Schritt, einen Auslöser, einen Vorschlag, eine optionale Überschrift und einen Schalter. Über allen Regeln steht der Schalter für alle Vorschläge (`upsell_settings`, ohne Zeile: an). Ausgeschaltet zeigt der Shop nirgends einen Vorschlag, auch nicht „Zum Menü machen“. Regeln und Zahlen bleiben erhalten.

| Feld | Bedeutung |
|---|---|
| Auslöser | Ein Produkt, eine Kategorie oder jedes Produkt. Im Produktfenster und beim Hinzufügen ist das das Produkt selbst. Im Warenkorb und an der Kasse passt die Regel, wenn irgendein Produkt im Warenkorb (oder seine Kategorie) passt. Im Produktfenster ist ein Menü kein Auslöser. |
| Vorschlag | Im Produktfenster ein Menü oder „Bestes Menü automatisch“: das Menü des Shops, das mit dem Produkt als Hauptgericht beginnt und die größte Ersparnis hat. Sonst ein Produkt, das kein Menü und nicht der Auslöser ist. |
| Überschrift | Text über dem Vorschlag, z. B. „Dazu ein Ayran?“. Leer: im Produktfenster „ALS MENÜ“, sonst „Dazu Ayran?“, „Passt dazu: Ayran“ oder „Noch Ayran dazu?“. |

**Reihenfolge.** Regeln für das Produkt gehen vor Regeln für seine Kategorie, die vor Regeln für jedes Produkt; bei Gleichstand die ältere. Die erste Regel, deren Vorschlag gerade angeboten werden kann, gewinnt. Ein Produkt wird nur vorgeschlagen, wenn es im Shop steht, nicht ausverkauft ist, seine Allergenangaben hat und nicht schon im Warenkorb liegt bzw. nicht gerade hinzugefügt wurde. Ein Menü nur, wenn es im Shop steht, nicht ausverkauft ist und das Produkt als Hauptgericht anbietet.

**Standardregel.** Jeder Betrieb hat die Regel „Zum Menü machen“ (Produktfenster, jedes Produkt, bestes Menü). Die Migration legt sie für bestehende Betriebe an, der Trigger `tenants_seed_upsell_rules` für neue. Damit zeigt das Produktfenster den Menü-Kasten wie vorher, nur höchstens einen. Wer ihn nicht will, schaltet die Regel aus oder löscht sie.

Höchstens 50 Regeln je Betrieb. Wird ein Produkt oder eine Kategorie gelöscht, gehen die Regeln mit, die sie nennen, mit ihren Zahlen.

## Zahlen je Regel

| Zahl | Bedeutung |
|---|---|
| Angezeigt | Wie oft der Shop den Vorschlag bekommen hat (je Öffnen einmal, `upsell_impressions`). |
| Angenommen | Wie oft danach die vorgeschlagene Position in den Warenkorb kam, höchstens einmal je Anzeige und innerhalb eines Tages. Die Quote steht dahinter. |
| Mehrumsatz | Summe der angenommenen Vorschläge zum Serverpreis (`price_cart`, Bruttopreis der Position vor Aktionen: `subtotalCents`), je eine Einheit. Bei „Zum Menü machen“ der Menüpreis mit der gewählten Auswahl minus dem Hauptgericht allein mit denselben Optionen (z. B. Köfte Menü 12,00 € − Köfte Classic 8,00 € = 4,00 €). Kann das Hauptgericht allein nicht bepreist werden, zählt 0 €. |

Gemessen wird der Warenkorb, nicht die Bestellung: Wird die Position wieder entfernt oder nicht bestellt, bleibt sie angenommen. Die Zahlen sind deshalb eine obere Grenze für den Mehrumsatz aus Bestellungen.

## Schnittstellen

| Funktion | Wer | Was |
|---|---|---|
| `get_upsell_suggestion_v1(tenant, step, items, product)` | Shop (öffentlich) | Der Vorschlag oder `null` (aus, Betrieb nicht aktiv, keine Regel passt). `items` wie die Bestellung (höchstens 100 Zeilen), `product` ist das Produkt des Fensters bzw. das gerade hinzugefügte. Antwort: `impressionId`, `ruleId`, `step`, `headline`, `kind` (`menu`/`product`), `productId`, `productName`, `imageUrl`, `priceCents`, `needsOptions`, bei Menüs `savingsCents` und `leadItemId`. Zählt als Anzeige. Bremse wie das Preisangebot (`cart_quote`, `docs/MISSBRAUCHSSCHUTZ.md`), danach HTTP 429 mit `rate_limited`. |
| `accept_upsell_suggestion_v1(tenant, impression, item)` | Shop (öffentlich) | Die Position, die der Shop für den Vorschlag hinzugefügt hat, wie die Bestellung sie schickt. `{"accepted": true}` nur einmal je Anzeige, wenn sie das vorgeschlagene Produkt ist und `price_cart` sie bepreist. Gleiche Bremse. |
| `get_upsell_rules_v1(tenant)` | Inhaber, Admins | `canEdit`, `isEnabled` und die Regeln mit `shown`, `accepted`, `extraCents` und `missingDefaults` (das vorgeschlagene Produkt hat eine Pflicht-Optionsgruppe ohne gültige Vorauswahl und wird deshalb nie vorgeschlagen), in Schritt-Reihenfolge und so, wie der Shop sie probiert. |
| `save_upsell_rule_v1(tenant, rule, source)` | Inhaber, Admins (Admin, API, KI) | `{"id", "name", "step", "headline", "triggerProductId", "triggerCategoryId", "suggestProductId", "isActive"}`. Ablehnungen: `invalid upsell rule`, `unknown product`, `unknown category`, `not a menu`, `menu not allowed` (`22023`), `too many upsell rules` (`23514`), `upsell rule not found` (`P0002`), Rolle `42501`. Antwort wie `get_upsell_rules_v1` plus `savedId`. |
| `delete_upsell_rule_v1(tenant, rule, source)` | Inhaber, Admins | Löscht die Regel mit ihren Zahlen. |
| `set_upsell_enabled_v1(tenant, enabled, source)` | Inhaber, Admins | Der Schalter für alle Vorschläge. |

Jede Änderung steht im Audit-Protokoll (`tenant_admin_audit_events`: `upsell_rule.created`, `upsell_rule.updated`, `upsell_rule.deleted`, `upsell.updated`), ein Speichern ohne Änderung schreibt nichts. Die Tabellen haben RLS: Inhaber und Admins lesen die Zeilen ihres Betriebs, geschrieben wird nur über die RPCs. Personal, Küche und Fahrer sehen die Seite nicht.

**Preise.** Ein Produkt bepreist `price_cart` als eine Einheit ohne Optionen. Hat es Pflichtoptionen, bepreist es `price_cart` mit den vorausgewählten Optionen; ohne passende Vorauswahl wird es nicht vorgeschlagen. Das Admin zeigt das bei der Regel in der Liste und beim Speichern an: „Wird nicht vorgeschlagen, bis jede Pflicht-Optionsgruppe des Produkts eine vorausgewählte Option hat.“ Vorschlagspreis und Mehrumsatz sind der Bruttopreis der Position vor Aktionen (`subtotalCents`), wie er auch im Warenkorb steht; automatische Aktionen zieht der Preislauf der Bestellung ab, nicht der Vorschlag. Ein Menü zeigt das Angebot von `get_storefront_menus_v1` mit dem Produkt als Hauptgericht (`menu_offer`, dieselbe Auswahlregel, mit der der Bestell-RPC rechnet), wie der Kasten es schon vorher zeigte. Den Preis der Bestellung rechnet ohnehin der Bestell-RPC. Rabatte aus Aktionen gehören zum Preislauf (`docs/PREISBERECHNUNG.md`) und nicht zum Upselling.

Nicht gebaut: Banner, Vorschläge für mehrere Produkte auf einmal, Zeitfenster, Rabatte nur für angenommene Vorschläge.
