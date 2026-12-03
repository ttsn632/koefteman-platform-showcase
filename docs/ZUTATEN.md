# Zutaten (Einkaufspreise brutto)

Unter **Verwaltung → Zutaten** pflegen Inhaber und Admins die Liste aller Zutaten, die der Betrieb einkauft (nicht die Produkte): Name, was ein Einkauf ist (Menge und Einheit), was er beim Lieferanten **brutto** kostet und optional den Lieferanten. Die Bruttopreise trägt der Inhaber einmal von Hand ein. Das ist Schritt 1 einer genaueren Kalkulation (Wort des Inhabers vom 05.11.2026).

Migration: `supabase/migrations/202611052001_ingredients.sql`. Modell: `apps/admin/src/ingredientModel.ts`, Ansicht: `apps/admin/src/Ingredients.tsx`. Tests: `supabase/tests/ingredients/run.sh` (SQL, Docker; auf Apple Silicon mit `DOCKER_DEFAULT_PLATFORM=linux/amd64`), `apps/admin/tests/ingredients.test.mjs`.

## Felder (`public.ingredients`)

| Feld | Bedeutung |
|---|---|
| `name` | 1–120 Zeichen, ohne Leerzeichen am Rand, einfache Leerzeichen. Je Betrieb eindeutig, Groß-/Kleinschreibung zählt nicht („Tomaten“ und „tomaten“ gehen nicht beide). |
| `purchase_unit` | Einheit des Einkaufs: `kg`, `g`, `l`, `ml`, `piece` (Stück), `pack` (Packung). |
| `purchase_quantity` | Wie viel ein Einkauf ist, über 0 bis 100000, höchstens drei Nachkommastellen (z. B. 10 kg, 0,5 l, 50 Stück, 1 Packung). |
| `gross_price_cents` | Was dieser Einkauf beim Lieferanten mit MwSt. kostet, in Cent (0 bis 100000 €). Leer = Preis fehlt noch; die Liste zeigt dann „Preis fehlt“. |
| `supplier` | Lieferant, optional, bis 120 Zeichen. |

Die Ansicht zeigt zusätzlich den Bruttopreis je Einheit (je kg, l, Stück oder Packung; Gramm und Milliliter umgerechnet auf kg und l). Der Bruttopreis wird in Euro eingegeben („89,90“).

## Rechte

- **Lesen:** nur Inhaber und Admins des Betriebs (RLS `ingredients_manager_read`). Service, Kasse, Küche, Fahrer, andere Betriebe und Gäste sehen keine Zeile; die Seite steht nur in der Navigation von Inhaber und Admin. Für Mitarbeiter wird sie später freigegeben.
- **Schreiben:** nur über `save_ingredient_v1` und `delete_ingredient_v1` (Inhaber und Admins eines aktiven Betriebs, `tenant_manager_role`); direkte Schreibrechte auf die Tabelle gibt es nicht. Ein Aufruf mit `p_source = 'ai'` (Usta) wird abgelehnt (`42501`, Hinweis `ai_not_allowed`): Die Einkaufspreise trägt der Inhaber selbst ein. `p_source` ist selbst erklärte Audit-Angabe; die Ablehnung hält einen ordentlichen KI-Client auf und ist keine erzwungene Grenze.
- Data-API-Rechte ausdrücklich (`docs/DATA_API_GRANTS.md`): `authenticated` und `service_role` nur `select`, `anon` nichts.

## RPCs

- `save_ingredient_v1(p_tenant_id, p_ingredient_id, p_ingredient, p_source)`: `p_ingredient_id` leer = neue Zutat. `p_ingredient` = `{"name", "purchaseUnit", "purchaseQuantity", "grossPriceCents" (ganze Cent oder null), "supplier" (Text oder null)}`, alle fünf Schlüssel Pflicht. Ablehnungen: `22023`/`invalid_ingredient` (Werte), `23505`/`duplicate_name` (Name gibt es schon), `P0002`/`not_found` (unbekannte Zutat dieses Betriebs). Gleiche Werte noch einmal ändern nichts. Protokolliert als `ingredient.created` bzw. `ingredient.updated` (vorher und nachher). Antwort: die Zutat (`id`, `name`, `purchaseUnit`, `purchaseQuantity`, `grossPriceCents`, `supplier`, `createdAt`, `updatedAt`).
- `delete_ingredient_v1(p_tenant_id, p_ingredient_id, p_source)`: löscht eine Zutat, protokolliert als `ingredient.deleted` (Werte vorher). Unbekannt: `P0002`/`not_found`. Antwort `{"id", "deleted": true}`.

## Was (noch) nicht dazugehört

Keine Verbindung zu Produkten, keine Rezepturen, keine berechneten Wareneinsätze und keine Preisvorschläge. Produkte, ihr Einkaufspreis (EK), die Preisformel (`docs/KALKULATION.md`) und Usta bleiben unverändert. Die Migration legt keine Zutaten an: Die erste Liste aus den Produktbeschreibungen kommt erst, nachdem der Inhaber sie geprüft hat. Geplant sind als nächste Schritte eine Rezeptur je Produkt (Zutat und Menge, aus der Beschreibung vorgeschlagen), daraus der Wareneinsatz je Produkt und ein Preisvorschlag mit Mindestpreisen für Spezialprodukte; gebaut wird das erst nach einer eigenen Freigabe.
