# Ladezeit der Shop-Startseite

Stand: 20.11.2026. Die Startseite des Shops zeigt die Produkte sofort, ohne „Katalog wird geladen …“. Der Shop holt seine Startdaten (Katalog, Name, Logo, Design, Tracking-Konfiguration, Bestellannahme, Infozeile) in **einer** Antwort, die Cloudflare kurz am Rand vorhält. Ein wiederkehrender Besucher sieht die Speisekarte aus seiner Kopie im Browser, noch bevor die Antwort da ist.

Code: `apps/ordering/src/storefront.ts` (gemeinsam für Worker und Shop), `storefrontEdge.ts` (Route im Worker), `worker.ts`, `main.tsx`, `OrderingApp.tsx`, `consent.ts`, `index.html`, `public/_headers`. Tests: `node --test apps/ordering/tests/storefront.test.mjs apps/ordering/tests/legal-pages.test.mjs`.

## Vorher

Gemessen am 20.11.2026 auf koefteman.de (390 px, 4G, 4-fach gedrosselte CPU): Die Produkte erschienen nach 2,7 s, ab 1,1 s stand „Katalog wird geladen …“ da. Grund war eine Kette nacheinander laufender Abfragen: App-Code, `/api/config`, Betrieb und Tracking-Konfiguration, erst dann der Katalog. Im Katalog braucht `get_storefront_menus_v1` allein etwa 1,7 s in der Datenbank.

## Ablauf

1. `index.html` fragt `GET /api/storefront` (mit `?slug=` aus `VITE_TENANT_SLUG`, sonst nach dem Host) schon beim Parsen, parallel zum App-Code. Auf der Startseite lädt es die Bilder der ersten zwei Karten vor (Menü-Banner bzw. Produktfoto mit `srcset`), das erste mit hoher Priorität. Ein Menü-Banner kommt zweimal mit `media`: der Karten-Zuschnitt (4:3) für das Handy (unter 640 px, die Menü-Kacheln), das 16:9-Banner für breitere Bildschirme; der Browser lädt nur das passende.
2. Der Worker baut die Antwort mit dem **Anon-Key**, also mit denselben öffentlichen Abfragen, die der Shop selbst macht: Betrieb (auch `logo_url`, `logo_path`, `shop_theme`), Kategorien, Produkte, Menüs (`loadCatalogData`), `get_shop_tracking_config_v1`, `get_order_acceptance_status_v1` und die Infozeile (`loadShopInfo`).
3. `main.tsx` nimmt daraus Supabase-Adresse und Anon-Key, die Login-Anbieter, Name, Logo und Design und startet die Einwilligung mit der mitgelieferten Konfiguration. `OrderingApp` rendert den Katalog direkt aus der Antwort; Allergene, Angebote, Newsletter, Treuekarten und „Freunde werben“ laden danach wie bisher.
4. Jede Antwort ersetzt die Kopie im Browser (`localStorage` `koefteman.ordering.storefront.v1`, auf `/cookies` gelistet). Beim nächsten Besuch rendert der Shop sofort aus der Kopie und tauscht sie gegen die neue Antwort.

Ohne Antwort (Fehler, kein Betrieb, nach 6 s nichts da) lädt der Shop wie bisher, mit Ladezustand.

## Frische

- **Am Rand (Worker, `caches.default`):** bis 30 s alt wird eine Antwort so ausgeliefert. Bis 24 h alt wird sie sofort ausgeliefert, während der Worker im Hintergrund eine neue baut (stale-while-revalidate). Danach, oder wenn der Rand noch keine hat, wartet die Anfrage auf einen neuen Bau (etwa so lang wie `get_storefront_menus_v1`). Fehlgeschlagene Baus werden nie gespeichert. Supabase-Adresse, Anon-Key und Login-Schalter stehen nicht in der gespeicherten Kopie, jede Antwort bekommt die aktuellen des Workers.
- **Im Shop:** Eine Antwort gilt als aktuell, solange sie höchstens 30 s alt ist (der Worker schickt das Alter im Header `x-storefront-age`, gezählt ab Ankunft, nie Browser- gegen Serveruhr). Ist sie älter, oder kommt die Speisekarte aus der Kopie, holt der Shop direkt nach dem ersten Zeichnen den Katalog frisch aus der Datenbank und ersetzt ihn ohne Ladezustand. Schlägt das fehl, bleibt der gezeigte Katalog.
- **Preise und Verfügbarkeit:** Die Startdaten dienen nur der Anzeige. Warenkorb (`quote_cart_v1`) und Bestellung (Order-RPC) rechnen jede Position auf dem Server neu, ausverkaufte oder geschlossene Fälle lehnt der Server ab. Daran ändert sich nichts.
- **Bestellannahme:** Den Hinweis „Wir haben gerade geschlossen“ (oder „pausiert“) übernimmt der Shop aus einer aktuellen Antwort; aus der Kopie oder einer älteren Antwort nur, solange die genannte Zeit für neue Bestellungen noch vor uns liegt (`initialAcceptance`), damit der Hinweis die Speisekarte nicht einen Moment später nach unten schiebt. „Geöffnet“ übernimmt er nie aus einer Kopie. Die minütliche Abfrage (`watchOrderAcceptance`) läuft wie bisher sofort los und hat das letzte Wort.

## Einwilligung

Welche Pixel laden dürfen, entscheidet der Shop nie auf einer alten Konfiguration. Mit einer aktuellen Antwort startet die Einwilligung vor dem ersten Zeichnen ohne eigene Abfrage. Rendert der Shop aus der Kopie oder einer älteren Antwort, startet sie gleich danach mit aktueller Konfiguration (aus der neuen Antwort oder aus der Datenbank). Die Werbe-Ereignisse des Shops (`shopConsent.track`: PageView, ViewContent, AddToCart, InitiateCheckout) warten in ihrer Reihenfolge darauf und gehen danach genau einmal an die Pixel, die der Besucher erlaubt hat.

## Caching der App-Dateien

`public/_headers` gibt `/assets/*` (Vite benennt jede Datei nach ihrem Inhalt) `Cache-Control: public, max-age=31536000, immutable`. Ein wiederkehrender Browser fragt dafür nicht mehr nach.

## Messwerte

Lokal nachgestellt (Worker in Node mit Edge-Cache im Speicher, Supabase-Mock mit den aufgezeichneten öffentlichen Antworten von koefteman.de und produktionsnahen Laufzeiten, `get_storefront_menus_v1` 1,7 s; Chrome 390 px, CPU 4-fach), Median, Zeit bis zur ersten sichtbaren Produktkarte:

| Fall | vorher | nachher |
|---|---|---|
| Fast 4G, erster Besuch (Rand warm) | 3150 ms, ab 1196 ms Ladetext | 638 ms, kein Ladetext |
| Fast 4G, wiederkehrender Besuch | 3001 ms | 226 ms |
| Fast 4G, erster Besuch (Rand kalt) | 3150 ms | 2162 ms |
| Slow 4G, erster Besuch (Rand warm) | 6786 ms | 2735 ms |
| Slow 4G, wiederkehrender Besuch | 5911 ms | 692 ms |

## Offen

- `get_storefront_menus_v1` braucht etwa 1,7 s. Das bestimmt den Fall „Rand kalt“ (die erste Anfrage eines Rechenzentrums nach 24 h Ruhe) und die Auffrischung im Hintergrund. Eine schnellere Abfrage würde auch diesen Fall unter eine Sekunde bringen.
