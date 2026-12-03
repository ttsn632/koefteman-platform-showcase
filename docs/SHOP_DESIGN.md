# Shop-Design pro Betrieb (Superadmin, Stufe 1 – Ship C)

Stand: 01.11.2026. Der Shop zeigt Namen, Logo und Design des Betriebs, dem die Domain gehört, statt fest Köfteman. Das Design ist ein **Preset aus dem Code**, kein Farbeditor: Ein Betrieb hat genau eines der Presets unten, und nur ein Plattform-Admin (Ship A, `docs/PLATTFORM_KONSOLE.md`) wählt es.

Migration: `supabase/migrations/202611021201_shop_theme.sql`. Code: `apps/ordering/src/shopBrand.ts`, `ShopLogo.tsx`, `themes/mint.css`, `main.tsx`, `index.html`; Logo-Route `packages/branding/src/logo.ts`; Konsole `apps/admin/src/PlatformConsole.tsx`, `platformModel.ts`. Tests: `supabase/tests/platform_console/run.sh` (P-08), `node --test apps/ordering/tests/shop-brand.test.mjs packages/branding/tests/logo.test.mjs apps/admin/tests/platform-console.test.mjs`.

## Presets

| Wert (`tenants.shop_theme`) | Aussehen | Wer |
|---|---|---|
| `papier` (Standard) | Shop v2 „Papier“ (`docs/DESIGN_SYSTEM.md`): Papiergrund, ohne Rahmen, Ecken 5 px, Tinte, Logo-Rot und Indigo sparsam | jeder Betrieb, solange nichts anderes gewählt ist (Köfteman) |
| `mint` | weiße Fläche, weiße Karten mit feiner Linie, abgerundet (Knöpfe, Felder und Karten 12 px, Fenster 16 px, Tabs und Schalter als Pille), Text fast schwarz; Akzent Logo-Rot `#CC2A41` nur für Knöpfe, Preise und den aktiven Tab; Überschriften Barlow Condensed (schmal wie das Mint-Logo), Text Inter | Mint (wird erst angelegt, wenn der Inhaber es sagt) |

- Der Shop setzt das Preset auf `<html data-shop-theme="…">`. `shop-v2.css` ist „Papier“ und gilt ohne Attribut; `themes/<preset>.css` überschreibt nur unter seinem Attribut (jede Regel beginnt mit `:root[data-shop-theme="<preset>"]`, der Test prüft das).
- Ecken laufen über Tokens in `shop-v2.css`: `--r-ctl` (Knöpfe, Felder), `--r-card` (Karten, Fenster), `--r-pill` (Tabs, Schalter, Zähler, Schließen-Knopf, Allergen-Pillen, Menü-Schrittbalken). Für „Papier“ sind alle 5 px (seit 17.11.2026, vorher 0).
- Barlow Condensed (OFL) kommt wie Inter aus dem Shop selbst (`@fontsource/barlow-condensed`, Schnitte 600 und 700), nie von Google. Der Browser lädt die Dateien nur auf einer Seite, die die Schrift nutzt.
- **Neues Preset:** `themes/<name>.css` (nur gescopte Regeln), Import in `main.tsx` nach `shop-v2.css`, Wert in `SHOP_THEMES` (`shopBrand.ts`, `platformModel.ts`), im Inline-Skript von `index.html`, im Check der Spalte und in der Liste von `platform_create_tenant_v1` (neue Migration). Freie Farben pro Betrieb gibt es bewusst nicht (`docs/ARCHITECTURE.md`: kein Theme-Builder).

## Name und Logo im Shop

- **Name:** Seitentitel „<Name> bestellen“ (die Rechtstext-, Treue- und Newsletter-Seiten setzen ihren eigenen Titel), Alternativtext des Logos, „<Name> Startseite“ am Logo-Link. `index.html` hat nur noch den neutralen Titel „Bestellen“.
- **Logo:** dasselbe wie im Admin (`docs/MANDANTEN_LOGO.md`). Eine Adresse (`tenants.logo_url`, z. B. Köfteman `https://<domain>/images/logo.svg`) nutzt der Shop direkt. Eine hochgeladene Datei liegt im privaten Bucket; der Shop-Worker liefert die aktuelle Datei des Betriebs dieser Domain unter `/brand/logo?v=<uuid der Datei>` aus (Service-Rolle, Edge-Cache nach Dateiname; mit aktueller `v` ein Jahr `immutable`, sonst 5 Minuten mit ETag). Ausgeliefert wird nur ein echtes PNG, JPEG oder WebP mit passendem Typ; sonst 404.
- **Ohne Logo** (oder wenn es nicht lädt) steht der Name als Schriftzug an seiner Stelle. Konnte die Zeile des Betriebs nicht geladen werden, nimmt der Kopf den Namen, den die Seite selbst geladen hat (`ShopLogo` `fallbackName`), also nie einen leeren Schriftzug.

## Laden ohne Flackern

1. `index.html` setzt vor dem ersten Zeichnen das Preset, das dieser Host beim letzten Besuch hatte (`localStorage` `koefteman.shopTheme`).
2. `main.tsx` nimmt die Zeile des Betriebs (`name, logo_url, logo_path, shop_theme`) aus den Startdaten des Shops (`/api/storefront`, beim wiederkehrenden Besuch aus der Kopie im Browser, `docs/SHOP_LADEZEIT.md`); ohne sie lädt er sie aus der öffentlichen Storefront-Zeile (gleiche Abfrage wie der Katalog) parallel zum Consent-Start. Er rendert erst danach; Preset, Titel und Logo stehen damit vor dem ersten Inhalt fest.
3. Beim allerersten Besuch eines Mint-Shops zeigt die leere Seite bis zur Antwort der Datenbank den Papier-Grund (noch ohne Inhalt); ab dem zweiten Besuch nicht mehr.
4. Ohne die Migration (Spalte `shop_theme` fehlt, `42703`) lädt der Shop Name und Logo ohne die Spalte, nimmt „Papier“ und läuft weiter.

## Wer ändert das Design

| Wer | Darf |
|---|---|
| Plattform-Admin mit zweitem Faktor (`aal2`) | Preset beim Anlegen wählen (Feld „Design“, `docs/PLATTFORM_KONSOLE.md`); Preset eines Betriebs ändern: Plattform-Konsole (`/plattform`) → Betriebe → Spalte „Shop-Design“, Preset wählen, dann „Speichern“ (`platform_set_tenant_shop_theme_v1`). Die Auswahl allein (Klick oder Pfeiltasten) ist nur ein Entwurf und schreibt nichts; „Speichern“ ist gesperrt, solange der Entwurf dem gespeicherten Wert entspricht |
| Inhaber und Admins eines Betriebs | nichts: `shop_theme` ist nicht in ihrem Spalten-Update-Recht auf `tenants` |
| alle (auch anonym) | das Preset lesen (Teil der öffentlichen Storefront-Zeile, wie Name und Logo) |

`platform_set_tenant_shop_theme_v1(p_tenant_id, p_theme)` → `{"id", "shopTheme"}`; `42501` ohne Plattform-Admin auf `aal2`, `22023` bei unbekanntem Preset, `P0002` bei unbekanntem Betrieb. Jede Änderung schreibt `platform.tenant_shop_theme_set` mit vorher/nachher in `platform_audit_events` (Quelle `admin_ui`); denselben Wert noch einmal setzen ändert nichts und schreibt nichts. `platform_tenants_v1` nennt zusätzlich `shopTheme`. Ein geöffneter Shop zeigt das neue Design beim nächsten Laden.

## Einspielen

Migration vor dem Deploy des Shops einspielen (Release-Runbook B5); der Shop läuft auch ohne sie (Rückfall oben). Der Shop-Worker beantwortet `/brand/*` selbst (`run_worker_first` in `apps/ordering/wrangler.jsonc`).
