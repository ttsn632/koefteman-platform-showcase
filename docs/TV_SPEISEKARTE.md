# TV-Speisekarte (Innenraum)

Stand: 02.12.2026. Auftrag des Inhabers: „wir brauchen noch ein bildschirm für den innenraum wo 30 oder 40 zoll wo unsere
speisekarte zu sehen ist“, dazu „mit produktbildern immer, alles muss zu sehen sein“. Ein Fernseher im Gastraum (30 bis
43 Zoll, Browser des Smart-TV oder Fire TV Stick) zeigt die ganze Speisekarte auf **einem** Bildschirm: jedes Produkt, das
gerade verkauft wird, mit Bild und Preis, live aus dem Sortiment im Admin. Kein Blättern, keine Diashow, keine Bedienung.
Das Aussehen ist die vom Inhaber freigegebene Vorschau („okey passt so bauen“).

Migration: `supabase/migrations/202612021601_menu_board.sql` (setzt `202611301802_kiosk.sql` voraus: die Liste der
Bremsen). Nur auf Wort des Inhabers einspielen.

## Was der Gast sieht

Seite `kueche.koefteman.example/tv` (`apps/admin/tv.html`, `src/menuBoardMain.tsx`, `src/MenuBoard.tsx`, Regeln und Maße in
`src/menuBoardModel.ts`, Aussehen `packages/shop-ui/src/menu-board.css`). Gezeichnet auf einer festen Bühne von 1920 × 1080,
die auf den Bildschirm skaliert wird (1280 × 720 und 4K zeigen dasselbe Bild, ein anderes Seitenverhältnis bekommt Ränder).

| Bereich | Inhalt |
|---|---|
| Kopf | das Logo des Betriebs (wie im Shop, sonst der Name), rechts „Frisch vom Grill“ und „Auch online · koefteman.de“ (die Shop-Adresse des Betriebs); ohne Netz zusätzlich „Offline · letzter Stand“ |
| Menüs (links) | **nur die Banner** der Menüs (4 : 3, Name und Preis stehen darauf; Inhaber: „menüs bei tv ohne preis nur bild da alles immer drauf steht“), abgerundet, ohne Rahmen und ohne rote Fläche daneben (Inhaber: „links und rechts bitte keine roten flächen sondern nur menübilder“); die Spalte ist genau so breit wie die Banner, untereinander so groß wie die Höhe erlaubt; würden sie schmaler als 200 px, in zwei Spalten, immer 4 : 3 und nie beschnitten (`menuColumn`). Ein Menü ohne Banner zeigt sein Foto mit Name und Preis. |
| Speisen (Mitte) | gleich große **Foto-Kacheln** (Inhaber: „mach die bilder von den produkten viel größer und die beschreibung kleiner“), je Kategorie eine Überschrift mit roter Linie über genau ihren Kacheln (Inhaber: „mach die kategorien über die jeweiligen produkte“). Die Gruppen liegen nebeneinander in Zeilen; Platz am Ende einer Zeile nimmt die nächste spätere Kategorie, die passt (`packFoodLines`). Die Spaltenzahl wählt `foodPlan` so, dass die Kacheln am größten werden und **alles** auf den Bildschirm passt, egal wie viele Produkte es sind. Unter dem Foto der Name (klein) und der Preis. |
| Getränke (rechts) | eine weiße Karte, die Getränke in zwei Spalten über die ganze Höhe verteilt; Schrift und Bild so groß wie es passt (gemessen, `fitScale`); ein Name bricht nur zwischen Wörtern um, nie mitten im Wort. |

- **Bilder**: das quadratische Produktfoto des Shops (480 × 480 aus Supabase Storage), immer ganz (`contain` auf Weiß,
  höchstens 1,1-fach vergrößert, damit nur der weiße Rand wegfällt; Inhaber: „passe die ränder der bilder an die sind
  überall abgeschnitten“). Ohne Foto der Platzhalter mit dem Anfangsbuchstaben und „Foto folgt“.
- **Was gezeigt wird**: wie Shop und Theke (`counterSections`): verfügbar, nicht ausverkauft, nicht „Bald verfügbar“ (ab
  dem Tag `available_from` erscheint es von selbst; der Tag wird bei jedem Abruf neu bestimmt), nicht archiviert; Menüs
  zuerst, dann die Kategorien in ihrer Reihenfolge, Getränke-Kategorien (Slug `getraenke` u. a.) rechts. Im Admin lassen sich Kategorien vom TV nehmen (z. B. Extras).
- **Live**: das Sortiment alle 20 Sekunden, der Zustand des TVs (Name, Logo, Einstellungen, getrennt?) jede Minute. Ein neuer
  Preis, „Ausverkauft“, ein neues Produkt erscheinen ohne Zutun.
- **Ohne Netz**: der letzte Stand bleibt stehen (auch nach einem Neustart: Kopien im Speicher des Browsers, höchstens 7 Tage,
  nur öffentliche Daten), dazu „Offline · letzter Stand“; nach 10 Sekunden wird es erneut versucht. Ist das Netz zurück,
  werden Bilder, die inzwischen nicht geladen wurden, neu geladen.
- **Schrift**: Barlow Condensed (Überschriften und Preise, Stärke 600) und Inter, beide mitgeliefert (keine Google Fonts).

## Einrichten

1. Admin → Betrieb → **TV-Speisekarte** (nur Inhaber und Admins; `src/MenuBoardSettings.tsx`, `src/menuBoardAdminApi.ts`):
   Name eingeben (z. B. „TV Innenraum“), **„Code erzeugen“** (6 Ziffern, 10 Minuten, einmal verwendbar).
2. Am Fernseher im Browser `kueche.koefteman.example/tv` öffnen und den Code mit der Fernbedienung eingeben (Zahlen, dann OK) –
   oder gleich die Adresse mit Code öffnen, die der Admin anzeigt (`kueche.koefteman.example/tv?code=123456`; der Code wird nach
   dem Koppeln aus der Adresse entfernt).
3. Vollbild: eine Taste der Fernbedienung drücken (Browser erlauben Vollbild nur nach einer Taste) oder die Seite als App
   installieren (Manifest `/tv.webmanifest`, Vollbild, quer). Die Seite hält den Bildschirm wach, wo der Browser es kann
   (Wake Lock); sonst im Menü des Fernsehers den Ruhemodus/Bildschirmschoner ausschalten.
4. **„Auf dem TV zeigen“**: Kategorien an- und abschalten, „Speichern“; die TVs zeigen es innerhalb einer Minute.
5. **„TV trennen“**: das Token gilt sofort nicht mehr; der TV löscht Token und Kopien und zeigt wieder die Kopplung.

Ältere Fernseher (Tizen, webOS, Fire TV): die Seite wird eigens für Chrome 64 / Safari 12 gebaut (`vite.tv.config.ts`,
zweiter Build-Schritt in `apps/admin/package.json`) und benutzt nur Flexbox, Grid, CSS-Variablen und `calc()`. Geprüft in
Chromium und WebKit bei 1920 × 1080 und 1280 × 720.

## Rechte und Schutz

- Der TV hat **keine Anmeldung**, nur sein Token (64 Hex-Zeichen im Speicher des Browsers; gespeichert wird nur sein
  SHA-256). Er liest nur: seinen Betrieb (Name, Logo, Shop-Adresse), seinen Namen, seine Einstellungen und das öffentliche
  Sortiment des Shops (`categories`, `products`, `get_storefront_menus_v1`, mit dem Anon-Schlüssel wie Shop und Kiosk).
  **Keine Kundendaten, keine Bestellungen**, nichts eines anderen Betriebs; er kann nichts schreiben.
- **Mandantenbindung**: Token → TV → Betrieb. Ruhender Betrieb: der TV liest nichts mehr und zeigt die Kopplung.
- **Bremse** (`rate_limit_rules`, `menu_board_pair`): Koppeln 10 Versuche in 10 Min. und 40 in 24 Std. je Anschluss, 300
  in 10 Min. plattformweit. Ein Betrieb hat höchstens 5 offene Codes.
- Tabellen `menu_board_pairings`, `menu_boards`, `menu_board_settings` sind für `anon` und `authenticated` geschlossen (RLS
  an); alles läuft über die RPCs unten. Im Audit-Log: `menu_board.pairing_created`, `menu_board.revoked`,
  `menu_board.settings_updated`.

## Schnittstellen

| Vorgang | Schnittstelle | Wer |
|---|---|---|
| Code erzeugen | `rpc/create_menu_board_pairing_v1(p_tenant_id, p_name, p_source)` → `{code, expiresAt, name}` | Inhaber/Admin |
| TVs lesen | `rpc/list_menu_boards_v1(p_tenant_id, p_source)` → Name, online (in den letzten 3 Min. gemeldet), zuletzt gesehen | Inhaber/Admin |
| TV trennen | `rpc/revoke_menu_board_v1(p_tenant_id, p_board_id, p_source)` | Inhaber/Admin |
| Einstellungen | `rpc/get_menu_board_settings_v1(p_tenant_id, p_source)`, `rpc/save_menu_board_settings_v1(p_tenant_id, p_settings, p_source)` mit `{hiddenCategoryIds}` (nur Kategorien des Betriebs) | Inhaber/Admin |
| TV koppeln | `rpc/claim_menu_board_v1(p_code)` → `{ok, token}` / `{ok:false, reason:'invalid'\|'rate_limited'}` | TV (anon) |
| TV-Zustand | `rpc/get_menu_board_v1(p_token)` → `{tenantId, tenantName, logoUrl, shopDomain, boardName, settings}` oder `null` | TV (anon) |

Küchen-Host (`src/kitchenHost.ts`): `GET /tv` (Seite, mit den Schutz-Headern der Küchen-Seiten) und `GET /tv.webmanifest`;
das Manifest gibt es auch auf dem Admin-Host. Keine eigene Worker-Route sonst.

## Tests

- SQL: `supabase/tests/menu_board/run.sh` (Rechte, Koppeln nur Inhaber/Admin eines aktiven Betriebs, einmal, Ablauf,
  Bremse, nur Hashes, Audit; was der TV liest, ohne Kunden- und Bestelldaten; öffentliches Sortiment; Einstellungen nur mit
  eigenen Kategorien; Trennen; ruhender Betrieb).
- `apps/admin/tests/menu-board.test.mjs`: Regeln (was gezeigt wird, Banner der Menüs, Gruppen und Zeilen der Speisen wie in
  der Vorschau, alles passt bei 1 bis 90 Speisen, Kopien je Kopplung), Küchen-Host und Manifest, die Seite in jsdom (Koppeln per
  Code und per Adresse, nur Anon-Schlüssel, alles auf einem Bildschirm, Platzhalter, live: Preis, Ausverkauft, ausgeblendete
  Kategorie, „Bald verfügbar“ am Tag `available_from` ohne Änderung im Sortiment; offline mit letztem Stand und Kopie beim
  Neustart; getrennt → Kopplung), die Admin-Seite und der Build für ältere TV-Browser (`tv.html` ohne Admin, Kiosk und supabase-js, kein `?.` und `??`).
- Nur synthetische Daten, keine Testbestellungen, keine Zahlungen.

## Offen

- Ein eigener Werbe- oder Aktionsbereich (der Bildschirm ist mit dem Sortiment voll; Einblendungen würden Produkte verdecken
  und sind deshalb weggelassen).
- Ein Usta-Werkzeug zum Koppeln und Einstellen (wie beim Kiosk bisher keins).
