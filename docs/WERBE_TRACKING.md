# Werbe-Tracking (Meta, TikTok, Google Ads, Google Analytics) mit Einwilligung

Ein Restaurant soll Werbung auf Facebook, Instagram, TikTok und Google schalten und messen können, welche Bestellungen daraus entstehen. Dafür braucht es im Shop ein Einwilligungsbanner (§ 25 TDDDG), die Pixel der Anbieter und das Google-Tag (mit Consent Mode v2, für Google Ads und Google Analytics) im Browser und zusätzlich serverseitige Kauf-Ereignisse (Meta Conversions API, TikTok Events API), die nur mit Einwilligung gesendet und mit dem Browser-Ereignis dedupliziert werden. Jedes Restaurant richtet seine Kanäle selbst im Admin ein; der Kern ist branchenneutral (Kanal, Ereignis, Einwilligung), nichts davon ist gastronomie-spezifisch.

## Ausbaustufen

| Schritt | Inhalt | Stand |
|---|---|---|
| 1 – Kanäle im Admin | Meta, TikTok, Google Ads unter **Integrationen**: IDs, Zugriffsschlüssel (Vault), Schalter, Testmodus, „Testereignis senden“, auditierte RPCs für Admin, API und KI | umgesetzt |
| 2 – Einwilligung + Browser-Pixel | Banner und „Cookie-Einstellungen“, versionierter Bannertext, Einwilligungsprotokoll, `/cookies` dynamisch, Meta/TikTok-Pixel mit PageView, ViewContent, AddToCart, InitiateCheckout, Purchase | umgesetzt |
| 3 – Server-Ereignisse | Purchase über Conversions API / Events API aus dem Integrations-Outbox, nur mit Einwilligung, Deduplizierung über die Bestell-ID, Not-Aus `ADS_EVENTS_ENABLED`, Statistik-Block | umgesetzt |
| 4 – Google Ads | Google-Tag im Browser mit Consent Mode v2, Kauf als Conversion (Endwert, Bestell-ID als Transaktions-ID), erweiterte Conversions mit Einwilligung | umgesetzt |
| 5 – Statistik + Banner-Design | Google Analytics 4 als vierter Kanal in der Banner-Kategorie **Statistik**; kleines Banner nach Entwurf des Inhabers („🍪 Cookies“, „Ablehnen“ und „Akzeptieren“ gleichwertig); Kanäle setzen nur Inhaber und Admins (die KI nicht mehr); Textvorschlag für die Datenschutzerklärung | **dieser Stand** |

**Ohne aktiven Kanal bleibt der Shop tracking-frei:** kein Banner, kein Skript, kein Cookie, `/cookies` wie bisher. Ab Schritt 2 zeigt der Shop das Einwilligungsbanner, sobald ein Kanal eingeschaltet ist und **Browser-Ereignisse** an sind (seit Schritt 4 auch Google Ads), und lädt den Pixel bzw. das Tag eines Anbieters erst nach Einwilligung (unten „Im Shop“ und „Google Ads im Shop“). Ab Schritt 3 meldet zusätzlich der Server den Kauf, wenn der Besucher dem Anbieter zugestimmt hat und beim Kanal **Server-Ereignisse** an sind (unten „Server-Ereignisse“).

## Entscheidungen des Inhabers (28.10.2026)

- **Google Ads:** „alles“ – wird mitgebaut: Conversion-Tracking mit Consent Mode v2, pro Mandant im Admin.
- **Wann zählt eine Bestellung als Kauf?** Barzahlung: wenn die Kasse/das Restaurant die Bestellung **annimmt**. Online bezahlt: beim **Zahlungseingang**. Eine spätere Stornierung wird nicht zurückgemeldet (Meta und TikTok bieten das nicht an). Im Browser heißt das: Purchase nur auf der Bestätigungsseite einer bestätigten Online-Zahlung; eine Barbestellung meldet nur das Server-Ereignis beim Annehmen, weil der Shop das Annehmen nicht sieht.
- **Wert des Kaufs:** **Endwert nach Rabatten** – der tatsächlich bezahlte Betrag nach allen Rabatten, Gutscheinen und Guthaben, einschließlich Liefergebühr.
- **Erweiterter Abgleich** (gehashte E-Mail und Telefonnummer): **an**, aber nur mit Einwilligung und pro Kanal abschaltbar (Standard eines neuen Kanals: an).
- **Gültigkeit und Aufbewahrung:** „was gesetzlich in Ordnung ist“ – umgesetzt als: Banner-Entscheidung gilt höchstens **12 Monate**, dann wird neu gefragt; das Einwilligungsprotokoll wird **3 Jahre** nach der letzten Änderung aufbewahrt und dann gelöscht, nicht länger. Begründung unten.

## Entscheidungen des Inhabers (04.11.2026)

- „Wir benutzen bald Werbetracker, heute noch, also brauchen wir einen Banner“: eigenes Banner im Shop-Stil (Köfteman und Mint), „Ablehnen“ so stark wie „Akzeptieren“, Kategorien, Widerruf jederzeit über den Fußzeilen-Link, Einwilligungsprotokoll, Google Consent Mode v2; Meta-Pixel, TikTok-Pixel, Google Ads und Google Analytics laden erst nach Einwilligung; die IDs trägt der Inhaber selbst im Admin ein; die Datenschutzerklärung wird um diese Dienste ergänzt (Textvorschlag unten, prüft der Inhaber).
- **Banner-Design:** „mach neben Cookies ein Cookie-Emoji und mach den Banner sehr klein auf Mobil und Desktop“ (Entwurf im Design-Canvas des Inhabers): Handy kleine Karte unten mit 10 px Abstand, Desktop kleine Karte unten links (etwa 380 px), keine Abdunkelung; Text genau „🍪 Cookies · Warenkorb und Login brauchen sie. Werbung messen wir nur mit deinem OK.“ mit „Einstellungen“ als Link; zwei gleich große Knöpfe ABLEHNEN / AKZEPTIEREN; Einstellungen mit Notwendig (immer an), Statistik, Marketing.

## Einrichten (Admin → Integrationen → Werbe-Tracking)

Nur **Inhaber** und **Admins** sehen und ändern die Kanäle. Jede Karte zeigt `Nicht verbunden`, `Ausgeschaltet`, `Verbunden`, `Aktion erforderlich` (Server-Ereignisse an, aber kein Zugriffsschlüssel) oder `Fehler` (das letzte Testereignis wurde abgelehnt).

**Vorher:** die Datenschutzerklärung erweitern (IT-Recht Kanzlei, Mandantenportal: Module „Meta Pixel / Facebook Custom Audiences“ mit Conversions API, „TikTok Pixel“ mit Events API, „Google Ads Conversion-Tracking“, „Google Analytics 4“; Textvorschlag unten unter „Datenschutzerklärung: Textvorschlag“). Der neue Text kommt über die Rechtstexte-Schnittstelle automatisch in den Shop (`docs/LEGAL_TEXTS.md`). Erst danach einen Kanal einschalten; der Admin weist darauf hin.

### Meta (Facebook/Instagram)

1. business.facebook.com → **Events Manager → Datenquellen → Verbinden → Web**: ein Dataset (Pixel) anlegen.
2. Unter **Einstellungen** die **Dataset-ID** (= Pixel-ID, nur Ziffern) kopieren und im Admin eintragen → **Speichern**.
3. Unter **Einstellungen → Conversions API → „Manuell einrichten“** einen **Zugriffsschlüssel** generieren und im Admin unter „Zugriffsschlüssel“ eintragen → **Prüfen und speichern**. Der Admin-Worker fragt die Graph API, ob der Schlüssel das Dataset erreicht (`GET /{dataset-id}`, sendet kein Ereignis). Liest der Schlüssel das Dataset, wird er als geprüft gespeichert. Der Schlüssel aus „Zugriffstoken generieren“ hat keine Berechtigungen (im Access Token Debugger: Systemnutzer, App „Conversions API Application“, leere Scope-Liste): Er darf Ereignisse senden, aber das Dataset nicht lesen. Meta lehnt das Lesen dann mit einem Berechtigungsfehler ab (Code 3, 10, 100 ohne Untercode 33 oder 200-299); der Schlüssel wird trotzdem gespeichert, gilt als „noch nicht geprüft“ und wird mit „Testereignis senden“ geprüft. Nicht gespeichert wird bei abgelehntem Schlüssel (190), unbekanntem oder nicht freigegebenem Dataset (100 mit Untercode 33, 803) und jedem anderen Fehler. Die Meldung im Admin und die Logzeile nennen Metas Fehlercode und Untercode (z. B. „Meta-Fehler 190, Untercode 463“), nie Metas Text oder Antwort.
4. Im Reiter **„Ereignisse testen“** den Test-Code (z. B. `TEST12345`) kopieren, im Admin mit **Testmodus** speichern, **Testereignis senden**, danach Testmodus aus.
5. Domain verifizieren: Unternehmenseinstellungen → Markensicherheit → Domains (DNS-TXT-Eintrag).

### TikTok

1. ads.tiktok.com → **Tools → Events Manager → Web-Ereignisse → Einrichten → Manuell**: einen Pixel anlegen und den **Pixel-Code** im Admin eintragen.
2. Im Pixel unter **Einstellungen → Events API → „Zugriffstoken generieren“** und im Admin hinterlegen. TikTok bietet für diesen Schlüssel keine reine Leseprüfung; er gilt als „noch nicht geprüft“, bis das erste Testereignis angekommen ist.
3. Test-Code aus **„Ereignisse testen“** mit Testmodus speichern, **Testereignis senden**, danach Testmodus aus.

### Google Ads

1. ads.google.com → **Ziele → Conversions → Neue Conversion-Aktion → Website → manuell**.
2. Bei „Tag einrichten“ die **Conversion-ID** (`AW-…`) und das **Conversion-Label** im Admin eintragen. Eingeschaltet werden kann der Kanal nur mit beiden.
3. Für **erweiterte Conversions** in Google Ads unter **Ziele → Conversions → Einstellungen** „Erweiterte Conversions“ einschalten (Methode Google-Tag) und im Admin **Erweiterter Abgleich** anlassen.
4. Google Ads braucht keinen Zugriffsschlüssel und hat keinen Test-Code (Server-Uploads bräuchten die Google-Ads-API mit OAuth und Developer-Token). Geprüft wird im Browser mit dem **Google Tag Assistant** (tagassistant.google.com): den Shop dort öffnen, im Banner Google Ads zustimmen und eine online bezahlte Testbestellung aufgeben; das Tag meldet `conversion` mit Wert und Transaktions-ID. Danach die Testbestellung im Admin stornieren (die Conversion bleibt in Google Ads, siehe unten).

### Google Analytics

1. analytics.google.com → **Verwaltung → Property erstellen** (Zeitzone und Währung des Restaurants), dann **Datenstreams → Web**: die Shop-Adresse als Stream anlegen.
2. Im Datenstream die **Mess-ID** (`G-…`) kopieren und im Admin eintragen → **Speichern**, dann einschalten. Im Datenstream **„Optimierte Analysen“ (erweiterte Messung) ausschalten**: Der Shop meldet Seitenaufrufe und Bestellschritte selbst, sonst zählt Google sie doppelt.
3. In der Property unter **Datenerhebung** „Google Signale“ ausgeschaltet lassen und unter **Datenaufbewahrung** 2 oder 14 Monate wählen.
4. Google Analytics braucht keinen Zugriffsschlüssel und hat keinen Test-Code. Geprüft wird im Browser: Shop öffnen, im Banner unter „Einstellungen“ **Statistik** erlauben, dann unter **Berichte → Echtzeit** (oder im Google Tag Assistant) den Besuch sehen.

## Einstellungen je Kanal

| Feld | Bedeutung | Neuer Kanal |
|---|---|---|
| ID | Meta: Dataset-ID (Ziffern) · TikTok: Pixel-Code · Google Ads: Conversion-ID `AW-…` plus Conversion-Label · Google Analytics: Mess-ID `G-…` | leer |
| Kanal eingeschaltet | an = `connected`, aus = `disabled`; ohne ID `not_connected`. Einschalten nur mit ID; ID löschen schaltet aus | aus |
| Browser-Ereignisse | Pixel bzw. Google-Tag im Shop, nur nach Einwilligung; aus: kein Banner-Eintrag und kein Pixel/Tag für diesen Kanal (Google Ads: dann gar keine Conversion) | an |
| Server-Ereignisse | Purchase vom Server (nur mit Einwilligung, braucht den Zugriffsschlüssel); aus: kein Server-Ereignis für diesen Kanal; nicht bei Google Ads und Google Analytics | an |
| Erweiterter Abgleich | Server-Ereignisse tragen E-Mail, Telefon und Kunden-ID als SHA-256-Hash, nur mit Einwilligung. Google Ads: **erweiterte Conversions**, die Conversion im Browser trägt E-Mail und Telefon als SHA-256-Hash | an |
| Testmodus + Test-Code | Server-Ereignisse tragen den Test-Code und erscheinen nur unter „Ereignisse testen“, nicht in der Auswertung. Testmodus braucht einen Test-Code; nicht bei Google Ads | aus |

## Testereignis

„Testereignis senden“ schickt einen synthetischen **Purchase** über 0,01 € mit zufälliger Ereignis-ID und dem Test-Code des Kanals. Er enthält **keine Kundendaten**: als Kennung, die beide Anbieter verlangen, nur den SHA-256-Hash der zufälligen Ereignis-ID und einen festen User-Agent. Er geht nur bei eingeschaltetem Testmodus mit Test-Code raus, damit er nie in der Kampagnenauswertung landet. Der Admin zeigt die Antwort: angekommen, Zugriffsschlüssel abgelehnt, ID unbekannt bzw. nicht freigegeben, oder abgelehnt. Das Ergebnis steht danach auf der Karte („Fehler“ bis zum nächsten erfolgreichen Test, neuen Schlüssel oder gesendeten Server-Ereignis; ein Server-Ereignis, das der Anbieter mit `token_invalid` oder `pixel_unknown` ablehnt, setzt den Fehler ebenso). Bei Erfolg setzt `record_ad_channel_test_v1` `tokenVerifiedAt`; bei `token_invalid` entfernt es `tokenVerifiedAt` (UI: wieder „noch nicht geprüft“). `pixel_unknown` und `rejected` lassen `tokenVerifiedAt` unverändert. Ist der Anbieter nicht erreichbar, wird nichts gespeichert.

Endpunkte der Anbieter: Meta `POST https://graph.facebook.com/v23.0/{dataset-id}/events` (Schlüssel im `Authorization`-Header, nie in der URL), TikTok `POST https://business-api.tiktok.com/open_api/v1.3/event/track/` (Header `Access-Token`, Ereignis `CompletePayment`).

## Im Shop: Banner und Pixel (Schritt 2)

Ein Kanal erscheint im Shop, wenn er **eingeschaltet** ist, **Browser-Ereignisse** an sind, eine ID hat und der Betrieb nicht gesperrt ist (`get_shop_tracking_config_v1`). Gibt es keinen solchen Kanal, ändert sich nichts.

**Banner** (Entwurf des Inhabers, seit Schritt 5): eine kleine Karte, auf dem Handy unten mit 10 px Abstand zum Rand, auf dem Desktop unten links mit 380 px Breite, ohne Abdunkelung; die Speisekarte bleibt daneben bedienbar. Köfteman-Papierstil (`consent.css`), im Design Mint weiße Karte mit feiner Linie und runden Ecken (`themes/mint.css`).

- **Erste Ebene:** „🍪 **Cookies** · Warenkorb und Login brauchen sie. Werbung messen wir nur mit deinem OK.“ (Kurztext `summary` der Textversion) mit **„Einstellungen“** als Link, darunter **ABLEHNEN** und **AKZEPTIEREN** nebeneinander, dasselbe Element mit derselben Klasse: gleich groß, gleiche Farbe, gleiches Gewicht. Kein Schließen ohne Entscheidung, nichts vorausgewählt.
- **Einstellungen:** „Was darf mitlaufen?“ mit **Notwendig** (immer an), **Statistik** (Google Analytics) und **Marketing** (Meta, TikTok, Google Ads); eine Kategorie erscheint nur mit aktivem Kanal. Der Schalter einer Kategorie stellt alle ihre Anbieter um; hat sie mehrere, hat jeder Anbieter zusätzlich seinen eigenen Schalter (Name, Zweck, Unternehmen). Darunter der volle Text der Version mit dem Link zur Datenschutzerklärung, dann **ALLE ABLEHNEN** und **ALLE AKZEPTIEREN** (wieder gleich) und **AUSWAHL SPEICHERN**.
- Langtext aus der Datenbank (`tracking_consent_texts`, seit Schritt 5 Version `tc-2026-11-04`; gemeinsame Einleitung/Schluss plus ein Absatz je Anbieter in `vendors.*.banner`, von `get_shop_tracking_config_v1` nur für die aktiven Browser-Kanäle zusammengesetzt; seit Schritt 3 die Server-Ereignisse und die gehashte E-Mail-Adresse und Telefonnummer, seit Schritt 4 Google Ads nur als Kauf-Conversion) mit dem Namen des Restaurants und dem Link zur Datenschutzerklärung, darunter die Anbieter der aktiven Kanäle.
- **„Cookie-Einstellungen“** im Fuß jeder Seite und auf `/cookies` öffnet die Einstellungen mit der aktuellen Wahl, solange ein Kanal aktiv ist.

**Entscheidung:** im Browser unter `koefteman.ordering.consent.v1` (zufällige Einwilligungs-ID, Textversion, Wahl je Anbieter, Datum; selbst technisch erforderlich, § 25 Abs. 2 Nr. 2 TDDDG) und im Protokoll über `POST /api/consent`. Das Banner fragt erneut, wenn die Entscheidung **12 Monate** alt ist, eine **neue Textversion** gilt oder ein Anbieter dazukommt, über den noch nicht entschieden wurde.

- Eine **Erlaubnis** wirkt erst, wenn das Protokoll sie bestätigt hat: Ist es nicht erreichbar, bleibt alles aus und das Banner sagt es. So steht hinter jedem geladenen Pixel ein Nachweis.
- Eine **Ablehnung oder ein Widerruf** wirkt sofort, auch ohne Protokoll. Beim Widerruf eines Anbieters, dessen Pixel schon lief, löscht der Shop dessen Cookies (`_fbp`, `_fbc` bzw. `_ttp`, `_tt_enable_cookie`, `ttcsid*`, auf dem Host und den übergeordneten Domains) und lädt die Seite ohne Pixel neu. Bei jedem Seitenaufruf löscht er außerdem die Cookies jedes Anbieters, der nicht erlaubt ist (auch nach dem Ausschalten eines Kanals).
- Lehnt der Worker die Entscheidung als veraltet ab (neue Textversion, Kanal inzwischen aus), lädt der Shop die Konfiguration neu und fragt erneut.

**Vor der Einwilligung** ist kein Skript eines Anbieters in der Seite (`fbevents.js`, TikTok `events.js`), es gibt kein `fbq`/`ttq`, kein Cookie und keine gespeicherte Click-ID (`fbclid`, `ttclid`); Ereignisse gehen ins Leere. Nur `apps/ordering/src/adPixels.ts` darf ein fremdes Skript laden oder Cookies anfassen (`apps/ordering/tests/consent.test.mjs` prüft das im DOM vor und nach der Einwilligung; `apps/ordering/tests/legal-pages.test.mjs` hält die Speicher-Inventarliste).

**Pixel:** Meta mit `autoConfig` aus (keine automatisch gesammelten Knopftexte oder Seitendaten) und `disablePushState` (der Shop meldet seine Ansichten selbst), TikTok ohne automatisches `page()`. Ereignisse:

| Ereignis | Wann | Meta / TikTok | Daten |
|---|---|---|---|
| PageView | je Ansicht des Shops (Speisekarte, Kasse, Allergene, Angebote, Konto, Zahlungsrückkehr); die Ansicht feuert es, `apply` nicht. Lädt eine neue Erlaubnis Pixel nach, sendet `decide` PageView **nur an die neu geladenen**, nicht erneut an schon laufende | `PageView` / `page()` | – |
| ViewContent | Produkt oder Menü öffnen (nicht beim Bearbeiten einer Zeile) | `ViewContent` / `ViewContent` | Produkt-ID, Preis, Währung |
| AddToCart | neue Zeile in den Warenkorb (auch ein angenommener Vorschlag; nicht Prämien und Bearbeitungen) | `AddToCart` / `AddToCart` | Produkt-ID, Menge 1, Preis mit Optionen |
| InitiateCheckout | Kasse öffnen, sobald der Mandant (und damit die Währung) bekannt ist; **einmal je Öffnen** der Kasse (kein zweites Ereignis, wenn der Mandant nachzieht) | `InitiateCheckout` / `InitiateCheckout` | Produkt-IDs, Mengen, Warenkorbwert, Währung |
| Purchase | Bestätigungsseite, sobald die Online-Zahlung bestätigt ist; **einmal je Anbieter und Bestell-ID**, bei später geladenem Pixel nur an diesen nachgereicht | `Purchase` / `CompletePayment` | Produkt-IDs, Mengen, Endbetrag nach allen Rabatten inkl. Liefergebühr (`total_cents`), Währung, Bestell-ID |

Stimmt der Besucher erst nach dem Neuladen der Bestätigungsseite zu, trägt der Browser-Purchase weiterhin Bestell-ID und Betrag, aber keine Produkt-IDs; das Server-Ereignis liefert die vollständige Produktliste, wenn die Bestellung schon mit Einwilligung aufgegeben wurde.

Jedes Ereignis hat eine **Ereignis-ID** (Meta `eventID`, TikTok `event_id`), Purchase die **Bestell-ID**: Dieselbe ID tragen die Server-Ereignisse, sodass jeder Anbieter den Kauf nur einmal zählt. Keine Produktnamen (ein Gericht kann etwas über Gesundheit oder Religion verraten), keine Namen, E-Mail-Adressen oder Telefonnummern; der erweiterte Abgleich gilt nur für die Server-Ereignisse.

**`/cookies`** nennt bei aktivem Kanal zusätzlich die gespeicherte Entscheidung und je aktivem Anbieter dessen Cookies mit Zweck und Speicherdauer (bei Google Ads auch den Eintrag der erweiterten Conversions im `sessionStorage`), mit dem Knopf „Cookie-Einstellungen ändern“. Ohne aktiven Kanal bleibt die Seite wie bisher.

## Google Ads im Shop (Schritt 4)

Google Ads steht im Banner wie Meta und TikTok, sobald der Kanal **eingeschaltet** ist, **Browser-Ereignisse** an sind und Conversion-ID und Conversion-Label hinterlegt sind (`get_shop_tracking_config_v1` liefert dann zusätzlich `conversionLabel` und `enhancedConversions`). Wer schon über den Bannertext `tc-2026-10-29` entschieden hat, wird mit `tc-2026-10-30` erneut gefragt: Der Text hat je einen Absatz für Meta, TikTok und Google Ads und setzt nur die Absätze der aktiven Kanäle ein (Meta/TikTok: Seiten, Produkte, Warenkorb, Server-Kauf, passende Werbung; Google Ads: nur Kauf-Conversion aus dem Browser mit Bestellwert und Bestellnummer, bei erweitertem Abgleich E-Mail und Telefon als Hash; keine Seiten-/Produkt-/Warenkorb-Ereignisse und keine personalisierte Werbung) und nennt Consent Mode und erweiterte Conversions im Google-Zweck.

**Vor der Einwilligung** ist kein `gtag.js` in der Seite, es gibt kein `gtag` und keinen `dataLayer`, kein `_gcl_*`-Cookie und keine gespeicherte `gclid`. Das Tag lädt erst nach der Erlaubnis für Google Ads (wie die Pixel: erst wenn das Protokoll sie bestätigt hat).

**Consent Mode v2:** Beim Laden setzt der Shop zuerst `gtag('consent', 'default', …)` mit allem auf `denied` (`ad_storage`, `ad_user_data`, `ad_personalization`, `analytics_storage`) und aktualisiert dann aus der Banner-Entscheidung auf `granted` für **`ad_storage`** (Werbe-Cookies `_gcl_au`, `_gcl_aw`) und **`ad_user_data`** (Daten für die Conversion-Messung). `ad_personalization` und `analytics_storage` bleiben `denied`, das Tag läuft mit `allow_ad_personalization_signals: false`: Das Banner fragt für Google nur die Erfolgsmessung, keine personalisierte Werbung und keine Analyse. Ein Widerruf schickt sofort `gtag('consent', 'update', …)` mit allem auf `denied`, löscht die `_gcl_*`-Cookies und gemerkte Hashes und lädt die Seite ohne Tag neu.

**Was Google bekommt:** nur den **Kauf**, keine Seitenaufrufe (`send_page_view: false`) und keine Produktansichten oder Warenkörbe. Auf der Bestätigungsseite einer bestätigten Online-Zahlung (wie Purchase bei Meta/TikTok, einmal je Bestellung, bei später erteilter Einwilligung nachgereicht):

`gtag('event', 'conversion', {send_to: 'AW-…/Label', value, currency, transaction_id})` mit `value` = **Endwert nach allen Rabatten, Gutscheinen und Guthaben einschließlich Liefergebühr** (`total_cents`), Währung des Restaurants und `transaction_id` = **Bestell-ID**. Google zählt je Transaktions-ID nur eine Conversion; ein Neuladen der Bestätigungsseite zählt also nicht doppelt.

**Erweiterte Conversions** (Schalter „Erweiterter Abgleich“ des Kanals, Standard an), nur mit Einwilligung für Google Ads: Beim Absenden einer Online-Bestellung rechnet der Shop SHA-256-Hashes von E-Mail-Adresse (getrimmt, klein geschrieben, bei `gmail.com`/`googlemail.com` ohne Punkte vor dem @) und Telefonnummer (E.164 mit `+`, deutsche Vorwahl wie `normalize_contact_phone`) und legt sie für die Rückkehr von Stripe/PayPal im `sessionStorage` des Tabs ab (`koefteman.ordering.ad-user.v1`, an die Bestell-ID gebunden). Die Bestätigungsseite schickt sie als Parameter `user_data: {sha256_email_address, sha256_phone_number}` nur im `conversion`-Event an das Google-Ads-Ziel (`send_to` AW-…/Label), nie seitenweit per `gtag('set', …)` und damit nie an Google Analytics, und löscht den Eintrag. Er verschwindet außerdem beim Widerruf, auf jeder Seite ohne Einwilligung für Google Ads, beim Schließen des Tabs und nach 24 Stunden. Nie die Werte selbst, nie bei ausgeschaltetem Schalter.

**Barbestellungen und Testmodus:** Google Ads hat keine Server-Ereignisse. Eine Barbestellung zählt erst, wenn die Kasse sie annimmt (Entscheidung des Inhabers); das sieht der Shop nicht, deshalb erreicht eine Barbestellung Google Ads **nicht**. Das ginge nur über einen Server-Upload (Offline-Conversions über die Google-Ads-API mit OAuth und Developer-Token), der nicht gebaut ist. Ein späteres Storno wird ebenso wenig zurückgemeldet. Google Ads hat keinen Test-Code; der Testmodus des Kanals gibt es dort nicht, geprüft wird mit dem Google Tag Assistant (oben „Einrichten“).

`order_ad_events` und der Server-Ausgang bleiben bei Meta und TikTok: Eine Bestellung mit Einwilligung nur für Google Ads schreibt keine Zeile.

## Google Analytics im Shop (Schritt 5)

Google Analytics steht im Banner unter **Statistik**, sobald der Kanal eingeschaltet ist, Browser-Ereignisse an sind und eine Mess-ID hinterlegt ist. Wer über eine ältere Textversion entschieden hat, wird mit `tc-2026-11-04` erneut gefragt (Kurztext neu, Absatz für Google Analytics).

**Vor der Einwilligung** wie bei den anderen: kein `gtag.js`, kein `gtag`/`dataLayer`, kein `_ga`-Cookie. **Consent Mode v2:** Google Ads und Google Analytics teilen sich ein Google-Tag. Wer zuerst erlaubt ist, lädt `gtag.js`; vor jedem anderen Befehl steht `gtag('consent', 'default', …)` mit allem auf `denied`. Google Analytics setzt danach nur **`analytics_storage`** auf `granted` (Werbe-Zwecke bleiben `denied`, solange Google Ads nicht ebenfalls erlaubt ist) und läuft mit `send_page_view: false`, `allow_google_signals: false` und `allow_ad_personalization_signals: false`.

**Ereignisse** (nur an die Mess-ID adressiert, `send_to: 'G-…'`, nie an das Google-Ads-Tag derselben Seite): `page_view`, `view_item`, `add_to_cart`, `begin_checkout`, `purchase` – dieselben Auslöser wie PageView, ViewContent, AddToCart, InitiateCheckout und Purchase der Pixel, mit Produkt-IDs, Mengen, Preisen und Währung (keine Namen); `purchase` mit `transaction_id` = **Bestell-ID** (Google zählt je Transaktions-ID einen Kauf). Google Analytics hat keine Server-Ereignisse; eine Barbestellung erscheint dort nicht.

**Widerruf:** `gtag('consent', 'update', …)` mit allem auf `denied`, die Cookies `_ga`, `_ga_*` (auch `_gid`, `_gat*`) werden auf dem Host und den übergeordneten Domains gelöscht, die Seite lädt ohne Tag neu, das Protokoll erhält `withdraw`. Bei jedem Seitenaufruf ohne Erlaubnis für Google Analytics löscht der Shop übrig gebliebene `_ga`-Cookies ebenfalls.

## Server-Ereignisse (Schritt 3)

Zusätzlich zum Browser-Pixel meldet der Server den **Kauf** an Meta (Conversions API, `Purchase`) und TikTok (Events API, `CompletePayment`). Er erreicht den Anbieter auch, wenn ein Werbeblocker den Pixel aufhält oder der Besucher die Bestätigungsseite nie sieht (Barbestellung).

**Nur mit Einwilligung.** Der Shop gibt bei der Bestellung in `p_context.consent` die Einwilligungs-ID, die Textversion und die Kennungen der laufenden Pixel mit (`{consentId, textVersion, match: {fbp, fbc, ttp, ttclid}}`; Meta `_fbp`/`_fbc`, TikTok `_ttp` und die `ttclid` der Einstiegsadresse, die nur im Speicher der Seite liegt), aber nur, solange die aktuelle Entscheidung mindestens einen Anbieter erlaubt (`shopConsent.orderConsent()`). `create_public_order_secure_v2` nimmt den Eintrag vor der Warenkorbprüfung heraus und prüft ihn nach dem Anlegen der Bestellung gegen das Protokoll (`record_order_ad_consent`): Die **letzte Entscheidung dieser Einwilligungs-ID bei diesem Restaurant** muss auf der aktuellen Textversion stehen, höchstens 12 Monate alt sein und den Anbieter erlauben, und der Kanal muss eingeschaltet sein und Server-Ereignisse an haben. Nur dann entsteht je Anbieter eine Zeile in `order_ad_events` mit einem Schnappschuss der Entscheidung (`textVersion`, `action`, `decidedAt`, `marketing`) und den Abgleichsdaten dieses Anbieters: seine Kennungen sowie IP-Adresse (`cf-connecting-ip`) und User-Agent aus den Anfrage-Headern. Ohne Einwilligung, bei Ablehnung, Widerruf, alter Textversion, unbekannter oder fremder ID oder einem unlesbaren Eintrag entsteht nichts, und die Bestellung läuft trotzdem durch. Unbekannte Formate der Kennungen werden verworfen.

**Wann:** wie der Inhaber entschieden hat. Online bezahlt (Stripe, PayPal): beim Zahlungseingang (`payment_status = paid`). Sonst (bar): wenn das Restaurant die Bestellung annimmt (Status `confirmed` oder weiter). Ein Trigger auf `orders` (`orders_queue_ad_events`) legt dann den Outbox-Auftrag `ads.purchase` an (Anbieter `meta` bzw. `tiktok`, Subjekt die Bestellung, wiederholbar, weil beide Anbieter über die Ereignis-ID deduplizieren), einmal je Bestellung und Anbieter. Ist der Kanal in diesem Moment aus oder ohne Server-Ereignisse, wird nichts gesendet (`channel_off`). Wird die Bestellung vorher storniert oder die Zahlung erstattet oder abgelehnt, ebenso nicht (`cancelled`). Eine Stornierung nach dem Senden wird nicht zurückgemeldet.

**Was:** Ereignis-ID = **Bestell-ID** (dieselbe wie beim Browser-Purchase, Deduplizierung), Zeitpunkt = Kaufmoment, `value` = **Endwert nach allen Rabatten, Gutscheinen und Guthaben einschließlich Liefergebühr** (`orders.total_cents`), Währung des Restaurants, Bestell-ID, Produkt-IDs mit Menge und Stückpreis (keine Namen), die Shop-Adresse, die Kennungen, IP-Adresse und User-Agent. Mit **Erweitertem Abgleich** (Standard an, je Kanal abschaltbar) zusätzlich die SHA-256-Hashes von E-Mail-Adresse (klein geschrieben, ohne Leerzeichen), Telefonnummer (Ziffern mit Ländervorwahl; für TikTok im Format E.164 mit `+`) und, bei Kundenkonto, der Kunden-ID; die Datenbank rechnet sie aus, der Worker sieht nie die Werte. Keine Namen, keine Adressen, keine Allergene.

**Senden:** Der Cron des Admin-Workers (alle 5 Minuten) arbeitet die Aufträge ab, **nur wenn das Secret `ADS_EVENTS_ENABLED` genau `true` ist** (Not-Aus: sonst wird nichts gesendet, die Aufträge warten und verfallen nach 7 Tagen). Vor dem Senden prüft er erneut: Einwilligung nicht widerrufen (`consent_withdrawn`), Kanal an mit Server-Ereignissen (`channel_off`), Bestellung nicht storniert (`cancelled`), Kauf höchstens 7 Tage alt (`expired`; ältere nehmen die Anbieter nicht an), Zugriffsschlüssel vorhanden (`token_missing`). Im **Testmodus** trägt das Ereignis den Test-Code des Kanals und erscheint nur unter „Ereignisse testen“. Antworten:

| Antwort | Ergebnis |
|---|---|
| angenommen | `sent` (im Testmodus als Test markiert) |
| Schlüssel abgelehnt / ID unbekannt | `failed` mit `token_invalid` bzw. `pixel_unknown`; die Kanal-Karte zeigt „Fehler“ (bei `token_invalid` auch wieder „noch nicht geprüft“) |
| sonst abgelehnt | `failed` mit `rejected` |
| Rate-Limit (HTTP 429; Meta 4, 17, 32, 613, 80004; TikTok 40100) | wartet 5 Minuten, die übrigen Aufträge dieses Restaurants im selben Lauf ebenso |
| nicht erreichbar | Wiederholung mit Backoff des Outbox |

Jeder Versuch steht im Sync-Verlauf des Outbox; die Log-Zeile `event: "ads_event"` nennt Kanal, Ergebnis und Fehlerklasse, nie Schlüssel, Hash, IP-Adresse oder User-Agent. Der Lauf schreibt `event: "cron_job"`, `job: "ad_events"`.

**Abgleichsdaten** (Kennungen, IP-Adresse, User-Agent) werden geleert, sobald das Ereignis gesendet, verworfen oder abgelehnt ist, spätestens nach **7 Tagen** (`purge_tracking_consent_v1`, Cron des Ordering-Workers, `counts.matches`); ein Ereignis, das bis dahin nicht fällig oder nicht gesendet war, endet als `expired`. Die Zeile selbst (Status, Einwilligungs-ID, Schnappschuss) bleibt als Nachweis bei der Bestellung.

**Marketing → Statistiken** zeigt einen Block „Werbe-Tracking“, sobald ein Kanal an ist oder der Zeitraum Zahlen hat: Entscheidungen im Banner (erlaubt, abgelehnt, geändert, widerrufen), Anteil der Besucher, die Werbung (Meta, TikTok oder Google Ads) erlaubt haben, mit der Zahl je Anbieter einschließlich Google Analytics (letzte Entscheidung im Zeitraum), und je Kanal die Kauf-Ereignisse (gesendet, Test, wartet, nicht gesendet, abgelehnt). Nur Summen (`get_tracking_consent_stats_v1`).

## Für API und KI

Dieselben Wege wie die Oberfläche, mit dem Supabase-Token (`Authorization: Bearer <JWT>`) und `source`/`p_source` `admin_ui`, `api` oder `ai`. Nur Inhaber/Admin; Personal, Küche und Fahrer bekommen `42501` bzw. `403`. Ein gesperrter Betrieb liest nur (`canEdit: false`). **Seit Schritt 5 ändert die KI keinen Kanal mehr:** `set_ad_channel_v1` lehnt `p_source = 'ai'` mit `42501` (`hint` `ai_not_allowed`) ab, für alle vier Kanäle. Welcher Tracker im Shop läuft, entscheidet der Inhaber bzw. ein Admin selbst.

Mitglieder-RPCs (Supabase):

| RPC | Inhalt |
|---|---|
| `get_ad_channels_v1(p_tenant_id, p_source)` | `{channels: [...], canEdit}`, Reihenfolge Meta, TikTok, Google Ads, Google Analytics; je Kanal `provider, status, enabled, pixelId, conversionLabel, browserEvents, serverEvents, advancedMatching, testMode, testEventCode, tokenStored, tokenUpdatedAt, tokenVerifiedAt, lastTestAt, lastTestOk, lastError, updatedAt, supportsToken, supportsTestCode`. **Nie ein Schlüssel**, nur `tokenStored`. |
| `set_ad_channel_v1(p_tenant_id, p_provider, p_pixel_id, p_enabled, p_browser, p_server, p_advanced_matching, p_test_mode, p_test_event_code, p_conversion_label, p_source)` | ändert einen Kanal; `null` lässt einen Wert, wie er ist, `''` leert einen Text. Wechselt oder leert die Pixel-/Dataset-ID, werden `last_test_at`, `last_test_ok` und `token_verified_at` aus `configuration` entfernt (Prüfung galt für die alte ID). Antwort wie ein Eintrag aus `channels`. Fehler `22023` mit `hint` `invalid_pixel_id`, `invalid_conversion_label`, `invalid_test_event_code`, `test_code_missing`, `pixel_id_missing`, `not_supported`; `42501` mit `hint` `ai_not_allowed` für `p_source = 'ai'`. Audit `ad_channel.updated` (vorher/nachher, ohne Schlüssel), nur wenn sich etwas ändert. |
| `clear_ad_channel_token_v1(p_tenant_id, p_provider, p_source)` | entfernt den Schlüssel aus Vault (Server-Ereignisse stoppen) und streicht `token_verified_at` sowie `last_test_*` aus `configuration`. Auch für die KI erlaubt. Audit `integration.credentials_cleared`. |

Admin-Worker:

| Endpunkt | Inhalt |
|---|---|
| `POST /api/ads/token` `{tenantId, provider: 'meta'\|'tiktok', token, source}` | prüft (Meta) und speichert den Zugriffsschlüssel über `save_ad_channel_token_v1` (Service-Rolle, prüft Inhaber/Admin erneut). **`source: 'ai'` wird mit `403 ai_not_allowed` abgelehnt**, in Worker und Datenbank. Fehler: `400 invalid_input`, `token_invalid`, `pixel_id_missing` (Meta: erst die Dataset-ID speichern, `409`), `pixel_unknown`, `rejected` (bei Meta nennt `error` den Fehlercode; die Logzeile hat `reason` z. B. `meta_token_invalid:190.463`); `502`, wenn Meta nicht erreichbar ist. Antwort `{verified, message?, channels, canEdit}`; `verified: false` mit `message`, wenn Meta das Lesen des Datasets verweigert (Logzeile `ads_token_check`, `reason` z. B. `meta_unverified:100`). Audit `integration.credentials_saved` ohne Schlüssel. |
| `POST /api/ads/test` `{tenantId, provider: 'meta'\|'tiktok', source}` | sendet das Testereignis und speichert das Ergebnis (`record_ad_channel_test_v1`, Audit `ad_channel.test_sent`; bei `token_invalid` ohne `tokenVerifiedAt`). Auch für die KI erlaubt. `409` mit `token_missing`, `pixel_id_missing` oder `test_mode_off`; Google Ads `400 not_supported`. Antwort `{ok, result: 'ok'\|'token_invalid'\|'pixel_unknown'\|'rejected', message, channels, canEdit}`; bei Meta nennt `message` den Fehlercode (Logzeile `ads_test`, `reason` z. B. `meta_rejected:100`). |

Ob und für welche Kanäle der Shop das Banner zeigt und der Server Käufe meldet, steuern dieselben Schalter (`set_ad_channel_v1`, `p_enabled`, `p_browser`, `p_server`, `p_advanced_matching`, `p_test_mode`), nur durch Inhaber und Admins (nicht die KI). Das Einwilligungsprotokoll und `order_ad_events` sind für keine API-Rolle lesbar; Kennzahlen daraus liefert nur:

| RPC | Inhalt |
|---|---|
| `get_tracking_consent_stats_v1(p_tenant_id, p_from, p_to, p_source)` | ganze Tage in der Zeitzone des Restaurants wie `get_marketing_stats_v1` (höchstens 366): `{active, decisions: {grant, deny, change, withdraw}, visitors, allowed: {any, meta, tiktok, google_ads, google_analytics}, purchases: [{provider, sent, test, waiting, skipped, failed}]}`. `allowed.any` zählt nur Besucher, die Meta, TikTok oder Google Ads erlaubt haben (Werbung), nie Google Analytics (Statistik). Nur Summen, nichts je Person. Inhaber/Admin (auch gesperrter Betrieb); sonst `42501`, ungültiger Zeitraum oder `p_source` `22023`. |

Shop (ohne Anmeldung):

| Weg | Inhalt |
|---|---|
| `get_shop_tracking_config_v1(p_tenant_id)` (Supabase, auch `anon`) | `{enabled: false}` ohne aktiven Kanal, sonst `{enabled: true, textVersion, summary, text, vendors: [{provider, name, company, purpose, category}], channels: [{provider, pixelId}], currency}`, Reihenfolge Meta, TikTok, Google Ads, Google Analytics; `summary` ist der Kurztext der ersten Ebene, `category` `statistics` (Google Analytics) oder `marketing`; `text` nur mit den Banner-Absätzen der aktiven Kanäle; ein Google-Ads-Kanal zusätzlich mit `conversionLabel` und `enhancedConversions`. Nie ein Schlüssel. |
| `create_public_order_secure_v2(…, p_context)` | wie bisher; zusätzlich `p_context.consent = {consentId, textVersion, match: {fbp?, fbc?, ttp?, ttclid?}}` (oben „Server-Ereignisse“). Ein fehlender oder unbrauchbarer Eintrag ändert an der Bestellung nichts. |
| `POST /api/consent` (Ordering-Worker) `{tenantId, consentId, marketing: {meta?: bool, tiktok?: bool, google_ads?: bool, google_analytics?: bool}, textVersion, source: 'shop_banner'\|'shop_settings'}` (`marketing` hält die Wahl je Anbieter, auch für die Kategorie Statistik) | schreibt die Entscheidung über `record_tracking_consent_v1` (Service-Rolle) ins Protokoll. Nur vom eigenen Shop (`origin`). Antwort `{status: 'recorded', action, recordedAt}` mit `action` `grant`, `deny`, `change` oder `withdraw`. Fehler: `400 invalid`, `404 disabled` (kein Kanal und für diese ID nie entschieden, Betrieb gesperrt), `409 outdated_consent` (andere Textversion oder erlaubter Anbieter nicht aktiv), `429 rate_limited` (30 je Anschluss in 10 Min., 200 in 24 Std.), `503`. Ein Widerruf wird auch nach dem Ausschalten aller Kanäle noch protokolliert. |

Die KI darf Kanäle lesen, testen und einen Schlüssel entfernen (das stoppt nur Server-Ereignisse), aber seit Schritt 5 **keinen Kanal einrichten oder umschalten** und **nie einen Schlüssel lesen oder setzen** (`docs/SECURITY_INTEGRATIONS.md`, KI-Grenze). `p_source` ist eine Selbstauskunft für das Audit; die Grenze ist, dass kein Weg einen Schlüssel zurückgibt.

## Sicherheit

- Zugriffsschlüssel liegen nur in Supabase Vault. `tenant_integration_secrets` hält die Referenz und ist für alle API-Rollen gesperrt; auch Inhaber lesen sie nicht. Nur der Admin-Worker liest einen Schlüssel mit der Service-Rolle über `ad_channel_token_v1` (nicht für gesperrte Betriebe), um ein Testereignis oder ein Server-Ereignis zu senden.
- Ein Schlüssel steht nie in einer Antwort, einem Log, dem Audit-Protokoll oder einer URL. Das Eingabefeld ist ein Passwortfeld, wird nie vorbefüllt und nach dem Speichern geleert; danach zeigt der Admin „Hinterlegt“, mit „· geprüft …“ wenn `tokenVerifiedAt` gesetzt ist, sonst „· noch nicht geprüft“. Der Klartextschlüssel erscheint nie.
- `tenant_integrations.configuration` enthält nur nicht-geheime Angaben (IDs, Schalter, Test-Code, Zeitpunkte). `external_account_id` bleibt leer: ein Pixel darf mehreren Betrieben desselben Inhabers dienen.
- Jede Änderung prüft die Rolle Inhaber/Admin eines aktiven Betriebs in der Datenbank (`tenant_manager_role`) und schreibt `tenant_admin_audit_events` mit Quelle (`admin_ui`, `api`, `ai`).

## Recht: Einwilligung, Gültigkeit, Aufbewahrung

- **Rechtsgrundlage:** Pixel und Cookies der Anbieter greifen auf das Endgerät zu und sind nicht unbedingt erforderlich; sie brauchen deshalb vorher eine Einwilligung (§ 25 Abs. 1 TDDDG). Die Verarbeitung der Daten (auch Server-Ereignisse und gehashte E-Mail/Telefon) stützt sich auf dieselbe Einwilligung (Art. 6 Abs. 1 lit. a DSGVO). Ohne Einwilligung: kein Skript, kein Cookie, kein Server-Ereignis, kein Hash.
- **Banner:** „Akzeptieren“ und „Ablehnen“ gleich groß und gleich prominent auf der ersten Ebene, nichts vorausgewählt, Statistik und Marketing je Kategorie und je Anbieter wählbar, jederzeit über „Cookie-Einstellungen“ änderbar und widerrufbar (Art. 7 Abs. 3 DSGVO). Die gespeicherte Entscheidung selbst ist technisch erforderlich (§ 25 Abs. 2 Nr. 2 TDDDG) und wird in `/cookies` genannt. Der Bannertext nennt Zwecke, Datenarten, Anbieter und die Übermittlung in die USA und beschreibt je **aktivem** Anbieter nur das, was der Shop tatsächlich sendet (Absatz Meta/TikTok: Seiten, Produkte, Warenkorb, Server-Kauf, passende Werbung; Absatz Google Ads: nur Kauf-Conversion, keine Personalisierung; inaktive Kanäle fehlen im Text); ein neuer Wortlaut bekommt eine neue Version in einer Migration und fragt alle erneut (so `tc-2026-10-29` für die Server-Ereignisse und den erweiterten Abgleich, `tc-2026-10-30` für Google Ads mit Conversion aus dem Browser und erweiterten Conversions sowie Absätze nur für aktive Kanäle, `tc-2026-11-04` für Google Analytics und den Kurztext der ersten Ebene).
- **Kurze erste Ebene (vom Inhaber gewünscht, bitte prüfen lassen):** Die erste Ebene nennt nur „Cookies · Warenkorb und Login brauchen sie. Werbung messen wir nur mit deinem OK.“; Anbieter, Zwecke, Statistik und die Übermittlung in die USA stehen einen Klick weiter unter „Einstellungen“ (Langtext der Version) und in der Datenschutzerklärung. Aufsichtsbehörden (DSK-Orientierungshilfe Telemedien) erwarten, dass schon die erste Ebene die wesentlichen Zwecke und Empfänger erkennen lässt; ob der Kurztext dafür reicht, gehört zur Prüfung mit der IT-Recht Kanzlei. Ein anderer Wortlaut ist eine neue Textversion (Migration), keine Code-Änderung.
- **Consent Mode v2 ist kein Ersatz für die Einwilligung:** Das Google-Tag lädt erst nach der Einwilligung; Consent Mode teilt Google nur mit, welche Zwecke erlaubt sind (Werbe-Cookies und Nutzerdaten für die Messung ja, Personalisierung und Analyse nein). Ohne Einwilligung schickt der Shop auch keine „cookielosen“ Pings an Google.
- **Hashes der erweiterten Conversions:** Der `sessionStorage`-Eintrag mit den Hashes ist selbst ein Zugriff auf das Endgerät und entsteht deshalb nur mit der Einwilligung für Google Ads; er hält höchstens bis zur Meldung, zum Schließen des Tabs bzw. 24 Stunden (Speicherbegrenzung, Art. 5 Abs. 1 lit. e DSGVO).
- **12 Monate, dann neu fragen:** TDDDG und DSGVO nennen keine feste Frist. Eine Einwilligung gilt aber nur für den Zweck und die Umstände, unter denen sie erteilt wurde, und muss die Person weiterhin zutreffend informiert halten (Art. 4 Nr. 11, Art. 7 DSGVO); eine unbegrenzt fortgeltende Banner-Entscheidung wäre deshalb kaum zu rechtfertigen. 12 Monate sind eine verbreitete Obergrenze in der Praxis; zusätzlich wird bei jeder neuen Version des Bannertexts (neue Anbieter, neue Zwecke) sofort neu gefragt.
- **Einwilligungsprotokoll 3 Jahre:** Der Betrieb muss eine Einwilligung nachweisen können (Art. 7 Abs. 1, Art. 5 Abs. 2 DSGVO). Diesen Nachweis braucht er, solange Ansprüche oder Verfahren wegen der Verarbeitung möglich sind: Schadensersatz nach Art. 82 DSGVO verjährt regelmäßig nach 3 Jahren (§§ 195, 199 BGB), Bußgeldverfahren nach Art. 83 DSGVO ebenfalls nach 3 Jahren (§ 41 Abs. 1 BDSG i. V. m. § 31 Abs. 2 Nr. 1 OWiG). Länger aufzubewahren widerspräche der Speicherbegrenzung (Art. 5 Abs. 1 lit. e DSGVO); deshalb wird jeder Eintrag 3 Jahre nach der letzten Änderung der Entscheidung gelöscht. Das Protokoll (`tracking_consent_events`) enthält keine Klartext-IP und keinen Namen, nur Einwilligungs-ID, Zeitpunkt, Entscheidung je Anbieter, Textversion, Herkunft und einen pro Betrieb geschlüsselten Hash des Anschlusses (wie beim Newsletter-Protokoll). Gelöscht wird das ganze Protokoll einer Einwilligungs-ID 3 Jahre nach ihrer letzten Entscheidung (`purge_tracking_consent_v1`, Cron des Ordering-Workers, Log-Zeile `cron_job` mit `job: tracking_consent_purge`).
- **Abgleichsdaten der Server-Ereignisse:** Kennungen (`_fbp`, `_fbc`, `_ttp`, `ttclid`), IP-Adresse und User-Agent einer Bestellung werden nur mit Einwilligung gespeichert und nach dem Senden, spätestens nach 7 Tagen geleert: länger braucht sie niemand, weil die Anbieter ältere Ereignisse nicht mehr annehmen (Speicherbegrenzung, Art. 5 Abs. 1 lit. e DSGVO). E-Mail und Telefon werden dafür nicht zusätzlich gespeichert, sondern beim Senden aus der Bestellung gehasht.
- **Drittland und Verantwortlichkeit** stehen in der Datenschutzerklärung (gemeinsame Verantwortlichkeit mit Meta nach Art. 26 DSGVO, EU-US Data Privacy Framework bzw. Standardvertragsklauseln). Meta, TikTok und Google sind eigene bzw. gemeinsam Verantwortliche, keine Unterauftragsverarbeiter der Plattform; `docs/UNTERAUFTRAGSVERARBEITER.md` nennt sie entsprechend.

## Datenschutzerklärung: Textvorschlag (vom Inhaber zu prüfen)

**Nur ein Vorschlag, keine Rechtsberatung, wird nicht automatisch veröffentlicht.** Die Datenschutzerklärung des Shops kommt über die Rechtstexte-Schnittstelle der IT-Recht Kanzlei (`docs/LEGAL_TEXTS.md`). Am sichersten ist, dort im Mandantenportal die Module „Google Analytics 4“, „Google Ads Conversion-Tracking“, „Meta Pixel / Facebook Custom Audiences“ (mit Conversions API) und „TikTok Pixel“ (mit Events API) zu ergänzen und den Text mit dem folgenden abzugleichen; er beschreibt, was dieser Shop tatsächlich tut. Nur die Abschnitte der Kanäle übernehmen, die der Betrieb einschaltet. `[Restaurant]` steht für den Namen des Betriebs.

> ### Einwilligung in Cookies, Statistik und Werbemessung
>
> Beim ersten Besuch fragen wir in einem Banner, ob du Statistik- und Werbedienste erlaubst. Ohne deine Einwilligung lädt unser Bestellshop keinen dieser Dienste und speichert nur die Einträge, die für Warenkorb, Bestellung und Kundenkonto technisch erforderlich sind (§ 25 Abs. 2 Nr. 2 TDDDG). Mit deiner Einwilligung (§ 25 Abs. 1 TDDDG, Art. 6 Abs. 1 lit. a DSGVO) setzen wir die unten genannten Dienste ein. Deine Entscheidung speichern wir in deinem Browser und protokollieren sie mit einer zufälligen Kennung, Zeitpunkt, Textversion und einem verschlüsselten Prüfwert deines Internetanschlusses (keine IP-Adresse), um sie nachweisen zu können (Art. 7 Abs. 1 DSGVO); das Protokoll löschen wir drei Jahre nach deiner letzten Entscheidung. Nach zwölf Monaten fragen wir erneut.
>
> **Widerruf:** Du kannst deine Einwilligung jederzeit mit Wirkung für die Zukunft ändern oder widerrufen, über den Link „Cookie-Einstellungen“ unten auf jeder Seite (Art. 7 Abs. 3 DSGVO). Bei einem Widerruf löschen wir die Cookies der Dienste in deinem Browser und laden die Seite ohne sie neu.
>
> ### Google Analytics 4 (Statistik)
>
> Mit deiner Einwilligung zur Statistik nutzen wir Google Analytics 4 der Google Ireland Limited, Gordon House, Barrow Street, Dublin 4, Irland („Google“). Google Analytics setzt Cookies (`_ga`, `_ga_…`, Speicherdauer bis zu 2 Jahre) und erhält Angaben zu deinem Besuch: aufgerufene Seiten, angesehene und in den Warenkorb gelegte Produkte (Produktnummer, Menge, Preis), den Beginn der Bestellung, bei einem Kauf Bestellwert und Bestellnummer, dazu technische Angaben wie IP-Adresse (in der EU vor der Speicherung gekürzt bzw. nicht gespeichert), Browser, Gerät und ungefährer Ort. Wir nutzen die Auswertungen nur zusammengefasst, um zu verstehen, wie unser Shop genutzt wird. Google-Signale und Daten für personalisierte Werbung sind ausgeschaltet. Google verarbeitet die Daten in unserem Auftrag (Art. 28 DSGVO, Google Ads Data Processing Terms). Daten können in die USA übermittelt werden; Google LLC ist unter dem EU-US Data Privacy Framework zertifiziert (Angemessenheitsbeschluss der EU-Kommission, Art. 45 DSGVO), ergänzend gelten Standardvertragsklauseln. Aufbewahrung in Google Analytics: [2 / 14] Monate. Mehr: https://policies.google.com/privacy
>
> ### Google Ads Conversion-Tracking (Marketing)
>
> Mit deiner Einwilligung für Google Ads lädt unser Shop das Google-Tag von Google Ireland Limited (Anschrift wie oben) mit dem Google Consent Mode v2. Es setzt Cookies (`_gcl_au`, `_gcl_aw`, bis zu 90 Tage) und meldet nur den Kauf aus deinem Browser (Bestellwert, Bestellnummer, Währung), damit wir sehen, welche Bestellungen über unsere Anzeigen bei Google entstehen. Nutzt [Restaurant] die erweiterten Conversions, gehen zusätzlich deine E-Mail-Adresse und Telefonnummer nur als SHA-256-Prüfwert (Hash) an Google. Keine Seiten-, Produkt- oder Warenkorb-Ereignisse, keine personalisierte Werbung. Drittlandübermittlung wie oben (EU-US Data Privacy Framework). Mehr: https://policies.google.com/privacy
>
> ### Meta-Pixel und Conversions API (Marketing)
>
> Mit deiner Einwilligung für Meta nutzen wir den Meta-Pixel und die Conversions API der Meta Platforms Ireland Ltd., Merrion Road, Dublin 4, D04 X2K5, Irland („Meta“). Der Pixel setzt Cookies (`_fbp`, `_fbc`, bis zu 90 Tage) und übermittelt aufgerufene Seiten, angesehene und in den Warenkorb gelegte Produkte, den Beginn der Bestellung, Bestellwert und Bestellnummer sowie technische Angaben wie IP-Adresse und Browser. Nach einer Bestellung meldet zusätzlich unser Server den Kauf an Meta, mit deiner E-Mail-Adresse, Telefonnummer und Kundennummer nur als SHA-256-Prüfwert. So messen wir, welche Bestellungen über unsere Werbung auf Facebook und Instagram entstehen, und können dir dort passende Werbung zeigen. Für die Erhebung und Übermittlung dieser Daten sind wir mit Meta gemeinsam verantwortlich (Art. 26 DSGVO; Vereinbarung: https://www.facebook.com/legal/controller_addendum); für die weitere Verarbeitung ist Meta allein verantwortlich. Daten können an Meta Platforms, Inc. in den USA übermittelt werden; Meta ist unter dem EU-US Data Privacy Framework zertifiziert, ergänzend gelten Standardvertragsklauseln. Mehr: https://www.facebook.com/privacy/policy
>
> ### TikTok-Pixel und Events API (Marketing)
>
> Mit deiner Einwilligung für TikTok nutzen wir den TikTok-Pixel und die Events API der TikTok Technology Limited, 10 Earlsfort Terrace, Dublin, D02 T380, Irland („TikTok“). Der Pixel setzt Cookies (`_ttp`, `_tt_enable_cookie`, `ttcsid…`, bis zu 13 Monate) und übermittelt dieselben Angaben wie oben beim Meta-Pixel; nach einer Bestellung meldet zusätzlich unser Server den Kauf mit E-Mail-Adresse und Telefonnummer nur als SHA-256-Prüfwert. Zweck: Erfolgsmessung und Zielgruppen für Werbung auf TikTok. [Gemeinsame Verantwortlichkeit nach Art. 26 DSGVO laut TikTok-Bedingungen – mit der Kanzlei klären.] Daten können in Drittländer übermittelt werden, insbesondere in die USA, nach Singapur und Malaysia; Grundlage sind Standardvertragsklauseln der EU-Kommission (Art. 46 Abs. 2 lit. c DSGVO). Mehr: https://www.tiktok.com/legal/privacy-policy-eea
>
> ### Deine Rechte
>
> Du hast die Rechte auf Auskunft, Berichtigung, Löschung, Einschränkung, Datenübertragbarkeit und Widerspruch (Art. 15 bis 21 DSGVO) sowie das Recht, dich bei einer Datenschutz-Aufsichtsbehörde zu beschweren (Art. 77 DSGVO).

Zu prüfen mit der Kanzlei: Anschriften und Fristen der Anbieter (Stand ihrer Bedingungen), die Rolle von TikTok (gemeinsame Verantwortung oder Auftragsverarbeitung), ob Google Analytics als Auftragsverarbeitung geführt wird, und der Kurztext der ersten Banner-Ebene (oben „Recht“). Erst nach dem Einpflegen der Datenschutzerklärung einen Kanal einschalten.

## Betrieb (Plattform)

Migration `supabase/migrations/202610281401_ad_channels.sql` (Schritt 1): erweitert die Provider-Prüfungen von `tenant_integrations` (`meta`, `tiktok`, `google_ads`) und `tenant_integration_secrets` (`meta`, `tiktok`) und legt die RPCs an.

Migration `supabase/migrations/202610281601_tracking_consent.sql` (Schritt 2): Tabellen `tracking_consent_texts` (mit der ersten Textversion) und `tracking_consent_events` (für alle API-Rollen gesperrt), Rate-Limit-Aktion `tracking_consent`, `get_shop_tracking_config_v1`, `record_tracking_consent_v1`, `purge_tracking_consent_v1`.

Migration `supabase/migrations/202610291301_order_ad_events.sql` (Schritt 3): neuer Bannertext `tc-2026-10-29`, Tabelle `order_ad_events` (für alle API-Rollen gesperrt), Trigger `orders_queue_ad_events`, `create_public_order_secure_v2` mit `p_context.consent`, `order_ad_event_context_v1` und `finish_order_ad_event_v1` (Service-Rolle), `purge_tracking_consent_v1` mit den Abgleichsdaten, `get_tracking_consent_stats_v1`.

Migration `supabase/migrations/202610292141_google_ads_consent_mode.sql` (Schritt 4): neuer Bannertext `tc-2026-10-30` (Intro/Outro plus Absatz je Anbieter in `vendors.*.banner`, von `get_shop_tracking_config_v1` nur für aktive Kanäle zusammengesetzt), `shop_tracking_channels` und `get_shop_tracking_config_v1` mit Google Ads (Conversion-Label, erweiterte Conversions), `get_tracking_consent_stats_v1` mit `allowed.google_ads`. Schritt 4 braucht kein neues Secret.

Migration `supabase/migrations/202611032201_google_analytics_consent.sql` (Schritt 5): Provider `google_analytics` in `tenant_integrations`, `ad_channel_json`/`get_ad_channels_v1`/`set_ad_channel_v1` mit Google Analytics und Ablehnung von `p_source = 'ai'`, Spalte `tracking_consent_texts.summary` und neuer Bannertext `tc-2026-11-04` (Kurztext des Inhabers, Absatz für Google Analytics), `shop_tracking_channels`/`get_shop_tracking_config_v1` mit Google Analytics, `summary` und `category`, `record_tracking_consent_v1` mit `google_analytics`, `get_tracking_consent_stats_v1` mit `allowed.google_analytics`. Kein neues Secret.

Alle rein additiv bzw. ersetzen Funktionen mit gleicher Signatur; jede Funktion und Tabelle hat ausdrückliche `GRANT`/`REVOKE`. Der Betreiber wendet sie vor dem Merge an (Release-Runbook `docs/security/DEV-002-RELEASE-RUNBOOK.md`). Schritt 3 braucht am Admin-Worker das Secret **`ADS_EVENTS_ENABLED=true`**; ohne es werden keine Server-Ereignisse gesendet (Not-Aus: Secret entfernen oder auf etwas anderes setzen). Der Purge läuft im vorhandenen Cron des Ordering-Workers.

## Dateien und Tests

- Migrationen: `supabase/migrations/202610281401_ad_channels.sql`, `supabase/migrations/202610281601_tracking_consent.sql`, `supabase/migrations/202610291301_order_ad_events.sql`, `supabase/migrations/202610292141_google_ads_consent_mode.sql`, `supabase/migrations/202611032201_google_analytics_consent.sql`.
- Admin: `apps/admin/src/worker.ts` (`/api/ads/token`, `/api/ads/test`, Server-Ereignisse im Cron), `apps/admin/src/MarketingStats.tsx` und `apps/admin/src/marketingStatsModel.ts` (Block „Werbe-Tracking“), `apps/admin/src/Integrations.tsx` (Gruppe „Werbe-Tracking“), `apps/admin/src/AdChannelSettings.tsx`, `apps/admin/src/adChannelModel.ts`.
- Shop: `apps/ordering/src/consent.ts` (Konfiguration, Entscheidung, Protokoll, Hashes der erweiterten Conversions; `main.tsx` startet sie vor dem UI; rendert der Shop aus seiner Kopie im Browser oder aus älteren Startdaten, startet sie gleich danach mit aktueller Konfiguration, und die Werbe-Ereignisse des Shops warten darauf, `docs/SHOP_LADEZEIT.md`), `apps/ordering/src/adPixels.ts` (Pixel, Google-Tag mit Consent Mode, Ereignisse, Conversion, Hashes, Cookies löschen), `apps/ordering/src/shopStorage.ts` (`koefteman.ordering.ad-user.v1`), `apps/ordering/src/ConsentViews.tsx` (Banner, Fußzeilen-Link, `/cookies`), `apps/ordering/src/consent.css` und `apps/ordering/src/themes/mint.css` (Banner im Design Mint), Ereignisse in `OrderingApp.tsx`, `AccountShop.tsx` (Konto-Ansicht) und `PaymentReturn.tsx`, Einwilligung der Bestellung in `CheckoutFlow.tsx`, `apps/ordering/src/worker.ts` (`/api/consent`, Purge).
- Tests (Anbieter immer gemockt, kein Netz): `supabase/tests/ad_channels/run.sh`, `supabase/tests/tracking_consent/run.sh`, `supabase/tests/order_ad_events/run.sh`, `supabase/tests/google_ads/run.sh`, `supabase/tests/google_analytics/run.sh`, `node --test apps/admin/tests/ad-channels.test.mjs apps/admin/tests/ad-channels-ui.test.mjs apps/admin/tests/ad-events.test.mjs apps/admin/tests/marketing-stats.test.mjs apps/ordering/tests/consent.test.mjs apps/ordering/tests/google-ads.test.mjs apps/ordering/tests/google-analytics.test.mjs apps/ordering/tests/account-shop.test.mjs apps/ordering/tests/legal-pages.test.mjs apps/ordering/tests/payment-return.test.mjs`.
