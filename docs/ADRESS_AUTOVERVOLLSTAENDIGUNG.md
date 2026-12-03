# Adressvorschläge an der Kasse (Google Maps)

Bei Lieferung schlägt der Shop beim Tippen in „Straße & Hausnummer“ passende Adressen vor. Wählt der Kunde einen Vorschlag, füllt der Shop Straße, Hausnummer, PLZ und Ort aus. Alle Felder bleiben frei bearbeitbar, und wer keinen Vorschlag will, tippt einfach weiter wie bisher.

Die Funktion ist **aus**, bis der Betreiber einen Google-Maps-API-Key als Worker-Secret hinterlegt. Ohne Key sieht die Kasse genau so aus wie vorher, und kein Aufruf geht an Google.

Code: `apps/ordering/src/worker.ts` (Routen `/api/address/*`), `apps/ordering/src/addressAutocomplete.ts`, `apps/ordering/src/AddressInput.tsx`. Migration: `supabase/migrations/202610192201_address_lookup_rate_limit.sql`. Tests: `apps/ordering/tests/address-autocomplete.test.mjs`, `supabase/tests/abuse_protection/run.sh` (A-09b).

## Datenschutz: der Browser spricht nie mit Google

Der Shop lädt keine Ressourcen von Drittanbietern und schickt keine Besucher-IP an Google (Cookie-Entscheidung in `docs/LEGAL_TEXTS.md`). Deshalb gibt es **kein Google-Maps-JavaScript im Browser**. Der Ablauf:

1. Der Browser schickt das Getippte an die eigene Route des Shops (`POST /api/address/autocomplete`).
2. Der Ordering-Worker fragt Google Places API (New) und gibt nur Ort-ID, Haupt- und Nebentext der Vorschläge zurück.
3. Nach der Auswahl holt `POST /api/address/details` die Adressbestandteile der gewählten Ort-ID.

Google sieht dabei die Adresse von Cloudflare, nicht die des Besuchers. Der Worker baut jede Anfrage an Google neu und gibt keinen Header des Browsers weiter: keine IP, kein User-Agent, keine Sprache, keine Cookies. Er schickt nur den API-Key, die Feldmaske und den Anfrage-Inhalt. Im Browser wird nichts gespeichert. Die Sitzungskennung für Google ist eine Zufalls-UUID, die nur im Zustand des Eingabefelds liegt und nach der Auswahl verworfen wird. Das Inventar in `STORAGE_INVENTORY` bleibt unverändert. Ein Test spielt eine ganze Adresseingabe durch und prüft, dass der Browser dabei nur die relativen Routen `/api/address/*` des Shops aufruft und weder Cookies noch `localStorage` oder `sessionStorage` beschreibt.

In den Logs steht nie, was der Kunde getippt hat, und auch keine Adresse. Ein Fehler bei Google erscheint als `address_lookup_failed` mit `reason` (`autocomplete`, `details` oder `bias`) und dem HTTP-Status, ohne die Antwort von Google.

## Was der Kunde sieht

- Vorschläge erst ab 3 Zeichen, 250 ms nach dem letzten Tastendruck, höchstens 5 Stück, nur Adressen und Orte in Deutschland, auf Deutsch. Orte in der Nähe des Restaurants stehen vorn (siehe unten).
- Bedienung mit Maus, Touch oder Tastatur (Pfeiltasten, Enter, Escape). Das Feld ist eine zugängliche Combobox (`role="combobox"`, `aria-activedescendant`).
- Unter der Liste steht „Adressvorschläge von Google Maps“. Diese Textnennung verlangen Googles Richtlinien, wenn Places-Ergebnisse ohne Karte angezeigt werden. Das Google-Logo wird bewusst nicht geladen, weil es eine Ressource von Google wäre.
- Nach der Auswahl steht „Straße Hausnummer“ im Feld, PLZ und Ort sind gesetzt. Kennt Google einen Teil nicht (eine lange Straße hat z. B. mehrere PLZ), bleibt im Feld, was der Kunde schon eingetragen hat. Der Hinweis nennt jeden Teil, der danach noch fehlt, etwa „Bitte ergänze Hausnummer und PLZ.“. Fehlt die Hausnummer, bleibt der Cursor im Feld.
- Ist die Suche gesperrt, nicht erreichbar oder am Limit, erscheinen einfach keine Vorschläge, und das Feld funktioniert wie ein normales Eingabefeld.

Die Liefergebietsprüfung macht der Server: Die Kasse zeigt das Ergebnis des Angebots für die PLZ (`quote_cart_v1`, `docs/PREISBERECHNUNG.md`), und `create_public_order_secure_v2` entscheidet beim Bestellen. Eine vorgeschlagene Adresse wird genauso geprüft wie eine getippte.

## Nähe zum Restaurant

Die Vorschläge sind auf Deutschland **beschränkt** (`includedRegionCodes: ["de"]`) und auf einen Umkreis von 30 km um das Restaurant **gewichtet** (`locationBias`). Eine Gewichtung ist keine Grenze: Wer eine Adresse außerhalb tippt, findet sie trotzdem. Ob geliefert wird, entscheiden nur die Liefergebiete.

Den Mittelpunkt ermittelt der Worker aus der Adresse des Restaurants (`tenants.address_line1`, `postal_code`, `city`) mit einer Text Search von Places API (New) (nur das Feld `places.location`). Das Ergebnis wird im Worker und im Cloudflare-Cache des Standorts bis zu 30 Tage gehalten. So viel erlaubt Google für Koordinaten. Fehlt die Adresse des Restaurants oder findet Google sie nicht, gibt es Vorschläge ohne Gewichtung, nur auf Deutschland beschränkt. Eine neue Restaurant-Adresse wirkt sofort, weil die Adresse selbst der Schlüssel des Caches ist.

Es gibt keine neue Spalte und keine Einstellung im Admin: Der Mittelpunkt ist abgeleitete Information aus Stammdaten, die jeder Betrieb ohnehin pflegt.

## Missbrauchsschutz und Eingabeprüfung

- Jeder Aufruf von `/api/address/autocomplete` und `/api/address/details` zählt über `consume_rate_limit_v1` unter dem Vorgang `address_lookup`, pro Anschluss und plattformweit: **120 in 10 Min. und 600 in 24 Std.** Eine Adresse braucht meist 3 bis 10 Vorschlagsabfragen und eine Auswahl, also reicht das auch für mehrere Besteller hinter einem Anschluss. Darüber antwortet der Worker mit 429 und `Retry-After`. Ändern wie die anderen Plattform-Grenzen (`docs/MISSBRAUCHSSCHUTZ.md`, „Plattform-Grenzen ändern“), z. B. `update public.rate_limit_rules set max_hits = 200 where tenant_id is null and action = 'address_lookup' and window_seconds = 600;`.
- Ist die Bremse nicht erreichbar, läuft die Anfrage weiter (wie bei den anderen Worker-Grenzen).
- Nur `POST` vom eigenen Shop: Eine Anfrage mit fremdem `Origin` oder `sec-fetch-site: cross-site` wird mit 403 abgewiesen, bevor irgendetwas gezählt oder gefragt wird. Andere Websites können die Suche also nicht über die Browser ihrer Besucher mitbenutzen.
- Eingabe 3 bis 120 Zeichen, `tenantId` eine UUID eines aktiven Restaurants, Sitzungskennung 16 bis 36 Zeichen aus `A-Z a-z 0-9 _ -`, Ort-ID nur aus diesen Zeichen. Alles andere wird mit 400 abgewiesen, ohne Google zu fragen.
- Zusätzlich gehört eine Obergrenze in die Google Cloud (Schritt 5 unten). Sie schützt die Rechnung auch dann, wenn viele Anschlüsse gleichzeitig missbrauchen.

## Einrichtung (Betreiber)

1. **Google-Cloud-Projekt.** In der [Google Cloud Console](https://console.cloud.google.com/) ein Projekt anlegen, z. B. `koefteman-shop-adressen`. Für Produktion und Staging je ein eigenes Projekt oder zumindest je einen eigenen Key verwenden.
2. **Abrechnung.** Dem Projekt ein Rechnungskonto zuordnen (Abrechnung → Konto verknüpfen). Ohne Rechnungskonto antwortet Google mit 403, und die Kasse zeigt einfach keine Vorschläge. Google Maps Platform berechnet pro Anfrage und gewährt je SKU ein monatliches Freikontingent. Aktuelle Preise: <https://mapsplatform.google.com/pricing/>. Abgerechnet werden:
   - **Autocomplete (New)** mit Sitzung: Die Vorschläge einer Eingabe und die eine Auswahl werden als Sitzung abgerechnet, weil der Shop dieselbe Sitzungskennung für Vorschläge und Details schickt.
   - **Place Details (New) Essentials**: nur das Feld `addressComponents`, eine Abfrage pro gewählter Adresse.
   - **Text Search (New) Pro**: nur für den Mittelpunkt, höchstens einmal je Restaurant-Adresse, Cloudflare-Standort und 30 Tage.
3. **API aktivieren.** APIs & Dienste → Bibliothek → **Places API (New)** aktivieren. Die alte „Places API“, die „Maps JavaScript API“ und die „Geocoding API“ werden **nicht** gebraucht.
4. **API-Key anlegen und einschränken.** APIs & Dienste → Anmeldedaten → Anmeldedaten erstellen → API-Schlüssel. Dann den Schlüssel bearbeiten:
   - **API-Einschränkungen:** „Schlüssel einschränken“ → nur **Places API (New)**.
   - **Anwendungseinschränkungen:** „Keine“. Der Key wird nur vom Worker benutzt und liegt nie im Browser. Websites (HTTP-Referrer) passen nicht, weil der Worker keinen Referrer schickt, und IP-Adressen passen nicht, weil Cloudflare Workers keine festen ausgehenden Adressen haben. Der Schutz ist deshalb: Key nur als Secret, nur Places API (New), Kontingente aus Schritt 5.
5. **Kontingente und Budget.** APIs & Dienste → Places API (New) → **Kontingente**: Tageslimits für „Autocomplete requests“, „Place Details requests“ und „Text Search requests“ setzen, passend zur erwarteten Bestellmenge (Start z. B. 2.000, 500 und 50 pro Tag). Abrechnung → **Budgets & Benachrichtigungen**: ein Monatsbudget mit E-Mail-Alarm bei 50 %, 90 % und 100 % anlegen. Ein Budget allein stoppt nichts, die Kontingente schon: Am Tageslimit antwortet Google mit 429, und die Kasse fällt auf die normalen Felder zurück.
6. **Migration einspielen.** `202610192201_address_lookup_rate_limit.sql` auf Staging und dann auf Produktion einspielen (`docs/STAGING.md`), **vor** dem Setzen des Keys. Ohne Migration lehnt die Bremse den Vorgang `address_lookup` als unbekannt ab. Der Worker loggt dann `rate_limit_unavailable` und lässt jede Anfrage ungebremst durch.
7. **Worker deployen** (wie immer, `docs/CLOUDFLARE_DEPLOYMENT.md`).
8. **Key als Secret setzen.** Ein Secret erstellt sofort ein neues Deployment der aktiven Version (`docs/CLOUDFLARE_DEPLOYMENT.md`, „Variablen und Secrets“):
   ```sh
   npx wrangler secret put GOOGLE_MAPS_API_KEY --config apps/ordering/wrangler.jsonc --env=""      # Produktion
   npx wrangler secret put GOOGLE_MAPS_API_KEY --config apps/ordering/wrangler.jsonc --env staging # Staging
   ```
   Nie als Var in `wrangler.jsonc` und nie als Build-Variable (`VITE_…`): Das landet im JavaScript.
9. **Prüfen.**
   - `curl -s https://koefteman.de/api/address/status` antwortet `{"enabled":true}`.
   - Die Detailansicht von `/api/health` (mit `x-health-token`, `docs/BETRIEB_MONITORING.md`) meldet `"addressLookup":true`. Das ist nur ja/nein, nie der Key.
   - Im Shop eine Lieferung wählen und in „Straße & Hausnummer“ die eigene Adresse tippen. Vorschläge erscheinen, die Auswahl füllt alle Felder. In den Browser-Entwicklertools (Netzwerk) gehen nur Anfragen an die eigene Domain.
   - Kommen keine Vorschläge: Worker-Logs nach `address_lookup_failed` filtern. `status: 403` heißt meist, dass das Rechnungskonto fehlt, die Places API (New) nicht aktiviert ist oder der Key auf eine andere API eingeschränkt ist. `status: 429` heißt Kontingent erreicht. `status: 400` heißt Anfrage abgelehnt (bitte melden).
10. **Datenschutzerklärung ergänzen** (unten), bevor die Funktion in Produktion eingeschaltet wird.

**Abschalten:** `npx wrangler secret delete GOOGLE_MAPS_API_KEY --config apps/ordering/wrangler.jsonc --env=""`. Danach antworten alle `/api/address/*`-Routen `{"enabled":false}`, und die Kasse zeigt sofort beim nächsten Laden wieder die normalen Felder. Einen kompromittierten Key in der Google Cloud Console löschen oder neu generieren und den neuen als Secret setzen.

## Datenschutzerklärung

Die Adresssuche übermittelt die eingegebene Adresse an Google. Das muss in der Datenschutzerklärung stehen. Die Texte kommen vom Rechtstext-Anbieter des Restaurants (`docs/LEGAL_TEXTS.md`). Bei IT-Recht Kanzlei im Mandantenportal prüfen, ob ein Baustein für „Google Maps Platform / Places API“ angeboten wird, und ihn aktivieren. Sonst, nach Prüfung durch den Rechtsberater, sinngemäß einfügen:

> **Adresssuche bei Lieferbestellungen (Google Maps Platform)**
>
> Wenn du bei einer Lieferbestellung deine Adresse eingibst, schlagen wir dir passende Adressen vor. Dafür übermitteln wir die eingegebenen Zeichen, die Kennung des ausgewählten Vorschlags und eine zufällige Sitzungskennung von unserem Server an die Google Maps Platform (Places API) der Google Ireland Limited, Gordon House, Barrow Street, Dublin 4, Irland. Dein Browser stellt dabei keine Verbindung zu Google her. Deine IP-Adresse, Gerätedaten und Cookies werden nicht an Google übermittelt. Wir speichern die Vorschläge nicht.
>
> Zweck ist die schnelle und fehlerfreie Erfassung der Lieferadresse. Rechtsgrundlage ist Art. 6 Abs. 1 lit. b DSGVO (Durchführung der Bestellung) sowie unser berechtigtes Interesse an korrekten Lieferadressen (Art. 6 Abs. 1 lit. f DSGVO). Die Nutzung ist freiwillig: Du kannst deine Adresse auch ohne Vorschläge vollständig selbst eingeben.
>
> Eine Verarbeitung durch die Google LLC in den USA ist nicht ausgeschlossen. Die Google LLC ist nach dem EU-US Data Privacy Framework zertifiziert (Angemessenheitsbeschluss der EU-Kommission, Art. 45 DSGVO). Weitere Informationen: <https://policies.google.com/privacy> und <https://cloud.google.com/maps-platform/terms>.

Eine Einwilligung oder ein Cookie-Banner braucht es dafür nicht: Es wird nichts auf dem Gerät gespeichert oder ausgelesen (§ 25 TDDDG greift nicht), und der Browser lädt nichts von Google. Die Cookie-Entscheidung in `docs/LEGAL_TEXTS.md` gilt unverändert.

## Schnittstelle

Alle Antworten haben `cache-control: no-store`. Ohne Key antwortet jede Route mit 200 und `{"enabled":false}`, ohne Bremse, Datenbank oder Google zu fragen.

| Route | Anfrage | Antwort |
|---|---|---|
| `GET /api/address/status` | | `{"enabled":true\|false}` |
| `POST /api/address/autocomplete` | `{"tenantId","input","sessionToken"}` | `{"enabled":true,"suggestions":[{"placeId","mainText","secondaryText"}]}` |
| `POST /api/address/details` | `{"tenantId","placeId","sessionToken"}` | `{"enabled":true,"address":{"street","houseNumber","postalCode","city"}}`, `address` ist `null` außerhalb Deutschlands oder wenn der Ort keine Adresse ist |

Fehler: 400 ungültige Eingabe, 403 fremde Herkunft, 404 Restaurant unbekannt oder inaktiv, 405 falsche Methode, 429 Limit (mit `Retry-After`), 502 Google nicht erreichbar oder lehnt ab, 503 Datenbank nicht erreichbar. Bei 502 und 503 enthält die Antwort `enabled:true` und den Hinweis „Die Adresssuche ist gerade nicht verfügbar. Bitte gib die Adresse von Hand ein.“

Zuordnung der Adressbestandteile (Place Details `addressComponents`): Straße = `route`, Hausnummer = `street_number`, PLZ = `postal_code`, Ort = `locality`, sonst `postal_town`, `administrative_area_level_3` oder `sublocality_level_1`. Ein Land außer `DE` ergibt `null`, ebenso ein Ort ohne Straße und ohne PLZ. Fehlende Teile bleiben leer, und der Kunde ergänzt sie.

## Nicht enthalten

Kartenanzeige, Navigation für Fahrer und Änderungen an gespeicherten Adressen im Kundenkonto. Die gespeicherten Adressen funktionieren wie bisher. Die Vorschläge gibt es nur, wo die Adresse von Hand eingegeben wird: für Gäste, bei Kunden ohne gespeicherte Adresse und bei „Andere Adresse“.
