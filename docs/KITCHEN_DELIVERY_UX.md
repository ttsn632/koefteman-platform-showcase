# Kitchen & Delivery UX

## Ziel

Die Kitchen- und Delivery-Dashboards sind operative Arbeitsoberflächen für den laufenden Restaurantbetrieb. Sie müssen schnell erfassbar, touchfreundlich, visuell hochwertig und auch unter Stress klar bedienbar sein.

Das Design soll nicht wie ein generisches Admin-Panel wirken. Es soll modern, ruhig und professionell aussehen, mit klarer Hierarchie, großzügigen Flächen und eindeutigen Statuszuständen.

## Gemeinsame Designprinzipien

- klare, reduzierte Oberfläche ohne unnötige Navigation
- große Touch-Ziele für Tablet und Touchscreen
- wichtige Informationen auf einen Blick erfassbar
- starke visuelle Hierarchie statt kleiner Tabellen
- Status immer eindeutig sichtbar
- Zeit seit Eingang bzw. seit Statuswechsel prominent anzeigen
- kritische bzw. verspätete Bestellungen stärker hervorheben
- responsive für Tablet, Desktop und große Küchenmonitore
- gute Lesbarkeit aus größerer Entfernung
- möglichst wenige Klicks pro Statuswechsel
- keine Informationsüberladung
- konsistente Komponenten zwischen Admin, Kitchen und Delivery
- Realtime-Aktualisierung über Supabase Realtime
- Multi-Tenant und Rollenrechte konsequent beibehalten

## Visual Style

Die Dashboards sollen hochwertig und bewusst gestaltet sein. Sie laufen im Betriebsmodus des Admin-Design-Systems (`docs/DESIGN_SYSTEM.md`, Abschnitt „Admin“): dieselben Tokens und Komponenten, größere Schrift, 48 px Touch-Ziele; im Admin hell oder dunkel nach der Wahl der Person, auf dem Küchen-Host immer hell, bis Stufe 4 des Stufenplans (`docs/DESIGN_SYSTEM.md`) ihn mit eigener Kontrastvariante neu gestaltet.

- weiße Grundfläche und Schatten nur nach Admin-Tokens (`docs/DESIGN_SYSTEM.md`, Abschnitt „Admin“)
- klare Typografie mit großen Bestellnummern und Statusüberschriften
- Karten mit sauberer Ausrichtung, großzügigem Weißraum und klaren Trennlinien
- Statusfarben sparsam und funktional einsetzen
- keine grellen Dauerfarben über große Flächen
- Icons nur unterstützend, nie als einzige Bedeutung
- Animationen nur für sinnvolle Zustandswechsel, nicht dekorativ
- alle Kernaktionen müssen ohne Erklärung verständlich sein

## Kitchen Dashboard

### Hauptansicht

Die Küche arbeitet primär mit einem Kanban-artigen Ablauf:

1. NEU (angenommene und annehmbare neue Bestellungen; siehe „Neue Bestellungen“)
2. IN ZUBEREITUNG
3. FERTIG

### Bestellkarte

Jede Bestellung erscheint als große Karte und zeigt mindestens:

- Bestellnummer (fortlaufend je Betrieb, `docs/ORDER_NUMBERS.md`)
- Bestellart: Lieferung oder Abholung
- Uhrzeit des Eingangs
- laufende Wartezeit
- Anzahl Positionen
- Produktname je Position
- Menge
- gewählte Optionen / Extras direkt unter dem Produkt
- wichtige Hinweise / Kundenkommentar
- Zahlungsstatus und Zahlungsart (bezahlt oder offen, und wie)

Umsetzung: Das Küchenticket zeigt alles ohne Aufklappen (Artikel und Menge groß, die gewählten Zutaten, Soßen und Extras darunter als Aufzählung mit einem Punkt je Zutat und abgewählte als rote Punkte „ohne …“, bei einem Menü unter der jeweiligen Komponente, Hinweise zur Zubereitung und die Bestellnotiz hervorgehoben, nie Preise) und eine große Aktion: „Bestellung annehmen“ (noch nicht angenommen, Badge „Nicht angenommen“), „Zubereitung starten“ (fragt die Zubereitungszeit) bzw. „Als fertig markieren“. Im Kopf jedes Tickets steht, ob und wie bezahlt ist (Wunsch des Inhabers 28.11.2026: „im küchendashboard muss auch stehen bezahlt und wie es bezahlt wurde“): grün **Bezahlt · Karte (SumUp)**, **Bezahlt · Stripe**, **Bezahlt · PayPal** bzw. **Bezahlt · Bar**, gelb **Offen · Bar bei Abholung** bzw. **Offen · Bar bei Lieferung** (eine offene Kartenzahlung einer Telefon-Bestellung: **Offen · Karte bei Abholung**), rot eine erstattete oder fehlgeschlagene Zahlung; nur Zahlungsart und -status aus der Bestellung, nie ein Betrag (`kitchenPaymentBadge` in `apps/admin/src/orderDisplay.ts`). Fertige Tickets schrumpfen auf Kopf und Artikelzeile; eine fertige Abholung trägt die große Aktion „Abgeholt“ (wie „Als abgeholt markieren“ unter „Bestellungen“), eine fertige Lieferung geht über das Lieferungs-Board weiter. Das Alter steht in Minuten seit Eingang am Ticket, ab 20 Minuten rot.

Optionen und Extras dürfen nicht versteckt sein. Beispiel:

`2× Köfte im Brot`

- Knoblauch
- Scharf
- Käse

### Aktionen

Pro Karte nur die für den aktuellen Status sinnvollen Aktionen anzeigen.

Beispiel:

- NEU (nicht angenommen) → `BESTELLUNG ANNEHMEN`
- NEU (angenommen) → `ZUBEREITUNG STARTEN`
- IN ZUBEREITUNG → `ALS FERTIG MARKIEREN`
- FERTIG → bei Abholung `ABGEHOLT`, bei Lieferung keine Küchenaktion mehr (weiter über das Lieferungs-Board)

Aktionen müssen groß, eindeutig und touchfreundlich sein.

„Bar kassiert?“: Wird eine Bestellung mit Barzahlung und noch offener Zahlung abgeschlossen (Abholung `ABGEHOLT` bzw. „Als abgeholt markieren“, Lieferung „Als geliefert markieren“), fragt jedes Board zuerst „Bar kassiert?“ (auf dem Küchen-Board ohne Betrag). „Ja, bar kassiert“ bestätigt die Zahlung wie „Barzahlung bestätigen“ (mit Kassenbeleg) und schließt die Bestellung in einem Schritt ab (`complete_with_cash_v1`, auch für Küche und Fahrer); schlägt das fehl, bleibt die Frage mit der Meldung offen. „Nein, noch offen“ schließt ab und lässt die Zahlung offen. Den Bon druckt nur „Bestellungen“ auf dem eigenen Gerät. Code: `asksCashOnComplete` (`apps/admin/src/orderDisplay.ts`), `apps/admin/src/Operations.tsx`.

### Zeit und Priorität

Zeit ist ein Kernelement der Kitchen UI.

- normale Bestellung: neutral
- nähert sich Zielzeit: deutlicher Hinweis
- über Zielzeit: klarer Warnzustand

Die Warnung soll auffallen, aber die gesamte Oberfläche nicht hektisch machen.

### Neue Bestellungen

Neue Bestellungen erscheinen per Realtime (Publication `supabase_realtime` für `orders` und `order_items`, per Migration) und zusätzlich per Abfrage alle 3 Sekunden. Die Publication sendet nur INSERT und UPDATE: Supabase filtert DELETE-Events nicht per RLS, sie würden sonst alle Mandanten erreichen (DEV-004 F-11). Gelöschte Bestellungen erkennt die Abfrage.

Pilot-Setup (Entscheidung D2): ein festes Küchentablet mit dem Admin im Vordergrund, egal in welcher Ansicht. Push/SMS aufs Handy folgt später.

- Ton: wiederholter Ton für jede neue, annehmbare Bestellung (bar oder online bereits `paid`; unbezahlte Online-Bestellungen lösen keinen Alarm aus), bis jemand sie annimmt (Status verlässt `new`, auf diesem oder einem anderen Gerät; erkannt per Realtime und Abfrage). Bei mehreren neuen Bestellungen läuft der Ton, bis alle angenommen sind. Es gibt kein „Gesehen – Ton aus“ für neue Bestellungen. Der Browser erlaubt Ton erst nach einem Tippen („Ton aktivieren“ oder ein beliebiges Tippen in der App), nach jedem Neuladen erneut. Sperrt der Browser den Ton wieder (z. B. die iPad-Home-Bildschirm-App nach dem Hintergrund), erscheint „Ton aktivieren“ wieder in der Kopfzeile (siehe Küchen-iPad).
- App-weit: Der Alarm hängt an der App-Hülle, nicht an einer Ansicht. Er läuft in jeder Ansicht (Bestellungen, Küche, Lieferung, Einstellungen, …) und beobachtet selbst (Realtime plus Abfrage alle 3 Sekunden) die neuen Bestellungen für Inhaber, Admin, Staff, Kasse und Küche sowie die abholbereiten, noch nicht gesehenen Lieferungen für Inhaber, Admin, Staff und Fahrer (siehe Lieferkarte). Ein Ansichtswechsel startet oder beendet ihn nicht.
- Alarm-Pille: rot, in der Kopfzeile jeder Ansicht und beim Scrollen sichtbar („2 neue Bestellungen“). Ein Tippen öffnet die neuen Bestellungen (Nummer, Art, Betrag, Uhrzeit, Kunde, Zahlungsart; ohne Betrag für die Rolle Küche und auf dem Küchen-Board für jede Rolle), je mit einer Schaltfläche „Annehmen“ (dieselbe Annahme wie „Bestellung annehmen“ auf „Bestellungen“) und außerhalb von „Bestellungen“ dem Link „Zu den Bestellungen“. Tab-Titel „(2) Neu · …“. Auf dem Küchen-Host (`kueche.koefteman.example`) kommen ein großes Banner über jedem Reiter und ein blinkender Tab-Titel im Hintergrund dazu (`docs/KUECHE_SUBDOMAIN.md`, „Sichtbarer Alarm“). Außerhalb der Boards warnt die Kopfzeile, wenn die Beobachtung keine Verbindung hat.
- Küche: kein eigener Ton. Die Spalte „Neu“ der Küche zeigt angenommene Bestellungen und die neuen, für die der Alarm läuft (bar sofort, online erst bezahlt). Eine Online-Bestellung (Stripe/PayPal), deren Zahlung abgebrochen, fehlgeschlagen oder noch offen ist, erscheint in keiner Spalte der Küche und kann nicht angenommen werden (Datenbank-Sperre, Migration `202611111001_unpaid_online_order_kitchen.sql`; auch kein Küchenbon); „Bestellungen“ zeigt sie mit dem Hinweis „Online-Zahlung nicht abgeschlossen.“ und ohne „Bestellung annehmen“ (stornieren bleibt möglich). Sobald die Zahlung bestätigt ist, läuft sie wie jede bezahlte Online-Bestellung. Eine noch nicht angenommene trägt das Badge „Nicht angenommen“ und die Schaltfläche „Bestellung annehmen“ (dieselbe Annahme wie auf „Bestellungen“; die Rolle Küche darf annehmen) und blinkt bis zur Annahme; eine angenommene blinkt mit rotem Rand, bis die Küche „Zubereitung starten“ tippt.
- Karten: Jede Karte, die auf ihr Board noch wartet, blinkt mit rotem Rand: auf „Bestellungen“ eine neue, annehmbare Bestellung bis zur Annahme, auf „Küche“ eine neue, annehmbare Bestellung bis zur Annahme und eine angenommene bis zum Start der Zubereitung, auf „Lieferung“ eine abholbereite Lieferung bis „Gesehen“ (siehe Lieferkarte). Mit `prefers-reduced-motion` bleibt der rote Rand ohne Animation stehen (dicker, mit Schatten).
- Bildschirm: Wake Lock hält den Bildschirm an, solange jemand mit Alarm angemeldet ist. Ohne Wake-Lock-Unterstützung weisen die Boards darauf hin, die automatische Sperre am Gerät abzuschalten.
- Verbindung: „Verbinde …“ (erste Abfrage nach dem Öffnen läuft noch, höchstens 10 Sekunden), „Live“ (Realtime verbunden), „Live (Abfrage)“ (nur Abfrage) oder rot „Keine Verbindung“, sobald die letzte Abfrage fehlgeschlagen ist oder die letzte erfolgreiche Abfrage älter als 10 Sekunden ist.
- Einstellungen (Einstellungen → Alarm für neue Bestellungen): Ton an/aus, Bestellarten (gelten für neue Bestellungen), Wiederholungsintervall, Lautstärke; Ton, Intervall und Lautstärke gelten auch für den Lieferungs-Ton. Tenant-Standard (Inhaber/Admin) plus optionale Abweichung pro Gerät (anlegen: Inhaber, Admin, Staff, Kasse, Küche; ändern/entfernen: Inhaber/Admin jedes Gerät, Staff/Kasse/Küche nur selbst angelegte). Der Alarm übernimmt Änderungen spätestens nach 60 Sekunden. Dieselben Funktionen stehen als auditierte RPCs bereit: `get_kitchen_alert_settings_v1`, `set_kitchen_alert_settings_v1`, `set_kitchen_alert_device_settings_v1`, `remove_kitchen_alert_device_v1` (Protokoll in `kitchen_alert_settings_audit`). Das frühere „Gesehen – Ton aus“ war nur im Browser gespeichert und keine Einstellung; es entfällt ersatzlos, die API ändert sich dafür nicht.

### Nur Getränke

Wunsch des Inhabers (08.11.2026): „wenn wir oder der kunde getränke einzeln bestellt, darf es nicht in den küchenmonitor da getränke keine zubereitungsdauer haben.“ Eine Bestellung, deren Positionen alle Produkte einer Getränke-Kategorie sind (Slug `getraenke`, `heissgetraenke` oder `kaltgetraenke`, der Umlaut auch als `a`/`ä` und `ss` als `ß` geschrieben, z. B. `getranke` wie in Produktion; eine Kategorie wie „Menüs inkl. Getränk“ bleibt Essen), steht auf dem Küchen-Board nur, solange sie neu ist (der Alarm klingelt wie bei jeder neuen Bestellung, auch am Gerät der Rolle Küche, und sie kann dort angenommen werden); angenommen erscheint sie dort nie als etwas zu Kochendes und braucht keine Zubereitungszeit. Sie geht sofort auf **Fertig** (abholbereit): online beim Annehmen (auch über Usta), an der Theke direkt nach dem Kassieren. Bestellungen öffnet dann gleich „Als abgeholt markieren“, eine Lieferung kommt auf das Liefer-Board. Bleibt sie einmal auf „Bestätigt“ (z. B. wenn dieser Schritt fehlschlägt), bietet Bestellungen „Als fertig markieren“. Das Tablet druckt dafür keinen Küchenbon. Gemischte Online-Bestellungen, Positionen ohne Produkt (gelöschtes Produkt) und ein nicht lesbarer Katalog bleiben wie bisher Küchenbestellungen; Theke-Bestellungen gehen nie in die Küche („Theke-Bestellungen“), Telefon-Bestellungen mit Essen schon („Telefon-Bestellungen“). Offen: Den Server-Küchenbon (`docs/EPSON_NETZDRUCK.md`) legt die Datenbank weiter auch für Nur-Getränke-Bestellungen an.

### Theke-Bestellungen

Wunsch des Inhabers (11.11.2026): „bestellungen aus der theke sollen bitte nicht in der küche landen, brauchen wir nicht. nur die online bestellungen“. Eine Theke-Bestellung (Kanal `counter`) steht nie auf dem Küchen-Board (Küchenmonitor, Grill-Tablet), in keiner Spalte, und bekommt keinen Küchenbon (weder am Tablet noch vom Server). Sie geht direkt nach dem Anlegen an der Theke auf **Fertig** (abholbereit), wie eine Bestellung nur mit Getränken; Bestellungen öffnet dann „Als abgeholt markieren“, bleibt eine auf „Bestätigt“, bietet Bestellungen „Als fertig markieren“. Kassenbeleg (HelloCash), Belegdruck und Kassenlade für die Theke bleiben unverändert.

### Kiosk-Bestellungen

Auftrag des Inhabers (30.11.2026, `docs/KIOSK.md`): Eine Bestellung vom Selbstbedienungs-Kiosk (Kanal `kiosk`, Abzeichen
„Kiosk“) geht wie eine Theke-Bestellung an HelloCash, aber **in die Küche**, sobald sie bezahlt ist: am Solo des Kiosks
bezahlt sofort (bestätigt, Küchenbon am Netzwerkdrucker), mit „An der Kasse bezahlen“ erst, wenn die Theke kassiert hat
(vorher steht sie nicht auf dem Board, klingelt nicht und kann nicht angenommen werden). Nur Getränke gehen gleich auf
„Fertig“.

### Telefon-Bestellungen

Entscheidung des Inhabers (13.11.2026): „b. weil wenn es eine große bestellung ist ist es schwiereig“; sie ersetzt für Telefon die Entscheidung vom 11.11.2026 („nein telefon nicjt in die küche lassen“). Eine Telefon-Bestellung (Kanal `phone`, an der Theke „Telefon · später“) wird bestätigt angelegt und steht sofort auf dem Küchen-Board in **Neu**, wie eine angenommene Online-Abholbestellung, obwohl sie noch nicht bezahlt ist: Die Karte trägt das Abzeichen **Telefon · unbezahlt** und, wenn der Hinweis an der Theke eine Abholzeit nennt („18:30“, „18 Uhr“, „in 20 Min.“, gerechnet ab Eingang), „Abholung … Uhr“; der Hinweis selbst steht als Bestellnotiz darunter. Die Küche startet die Zubereitung und meldet sie fertig wie bei jeder Bestellung. Bezahlt und übergeben wird bei der Abholung an der Theke über den bestehenden Weg „Bar-/Kartenzahlung bestätigen“ in Bestellungen (Karte über SumUp Solo Lite von Hand), dort wird auch der Beleg gedruckt; danach zeigt die Karte nur noch **Telefon**. Solange sie unbezahlt ist, hat ihre fertige Karte auf dem Küchen-Board kein „Abgeholt“ und kein „Bar kassiert?“, sondern den Hinweis **An der Theke kassieren**; ist sie an der Theke bezahlt, gibt es dort wieder „Abgeholt“. Ist ein Netzwerkdrucker für den Küchenbon zugeordnet, legt die Datenbank beim Eingang den Küchenbon an (Migration `202611132101_phone_order_kitchen.sql`, `docs/EPSON_NETZDRUCK.md`). Eine Telefon-Bestellung nur mit Getränken geht wie bisher sofort auf **Fertig** und steht nicht als etwas zu Kochendes auf dem Küchen-Board; den Server-Küchenbon bekommt sie trotzdem, wie eine Online-Bestellung nur mit Getränken („Nur Getränke“), weil die Bestellung vor ihren Positionen angelegt wird. Die Sperre für unbezahlte Online-Zahlungen (Stripe/PayPal, Migration `202611111001`) bleibt unverändert: Eine Telefon-Bestellung ist immer Bar oder Karte, die Ausnahme gilt nur für den Kanal Telefon.

**Lieferung am Telefon** (Auftrag des Inhabers 28.11.2026, „Lieferung bei Telefonbestellung“; Migration `202611281601_phone_delivery.sql`, `docs/THEKE.md` „Lieferung am Telefon“): Eine Telefon-Bestellung kann eine Lieferung sein. Sie läuft wie jede Telefon-Bestellung (bestätigt, Zahlung offen, sofort in der Küche) mit dem Abzeichen **Telefon · Lieferung · unbezahlt** (bezahlt: **Telefon · Lieferung**); eine Zeit im Hinweis heißt dort „Lieferung … Uhr“. Fertig gemeldet kommt sie wie eine Online-Lieferung auf das Liefer-Board (Adresse, „Bar kassieren“, Navigation, Anrufen); kassiert wird an der Tür („Bar kassiert?“ beim „Als geliefert markieren“; eine Kartenzahlung an der Tür fragt das Liefer-Board nicht ab, sie wird danach in Bestellungen mit „Bar-/Kartenzahlung bestätigen“ bestätigt, die Lieferkarte zeigt dazu „Kartenzahlung an der Tür danach in Bestellungen bestätigen.“), deshalb fehlt auf ihrer fertigen Küchenkarte der Hinweis „An der Theke kassieren“. Ihr Küchenbon ist zugleich der **Fahrer-Bon**: unter der Kopfzeile ein Block „Fahrer-Bon – Lieferung“ mit Name, Adresse, Telefon und „Bar kassieren: … €“ / „Karte an der Tür: … €“ (bezahlt: „Bezahlt“). Küchenbons anderer Bestellungen, auch die von Online-Lieferungen, bleiben unverändert.

### Detailansicht

Ein Klick auf die Karte kann eine größere Detailansicht öffnen mit:

- kompletter Bestellung
- Kundennotiz
- Bestellzeit
- Statushistorie
- Zahlungsart
- Abholung/Lieferung

Die Küche soll für Standardfälle jedoch nicht in diese Detailansicht wechseln müssen.

## Delivery Dashboard

### Hauptansicht

Die Delivery App arbeitet mit dem Ablauf:

1. ABHOLBEREIT
2. ZUGEWIESEN
3. UNTERWEGS
4. GELIEFERT

Statuswerte werden technisch auf die zentrale Order-Statuslogik abgebildet, z. B. `ready`, `picked_up`, `delivered`.

### Lieferkarte

Eine Lieferkarte zeigt mindestens:

- Bestellnummer
- Kunde
- Lieferadresse
- Telefonnummer
- Bestellsumme
- Zahlungsart und Zahlungsstatus
- Zeitpunkt der Bestellung
- Zeitpunkt seit `ready`
- Fahrer, falls zugewiesen
- Lieferhinweise

Umsetzung (Handy zuerst): Die Adresse ist das größte Element der Karte, darunter Kunde und Artikel, der Bar-Betrag („Bar kassieren“) hervorgehoben bzw. Zahlungsart und -status, der Lieferhinweis, „Navigation“ und „Anrufen“ als große Schaltflächen und darunter der nächste Schritt („Gesehen“, „Lieferung übernehmen“, „Als geliefert markieren“). Weitere Angaben (Positionen mit Optionen, E-Mail, Summe) unter „Details“. Statt dreier Spalten wählt der Fahrer mit drei großen Schaltflächen „Abholbereit“, „Unterwegs“ und „Geliefert“ (jeweils mit Anzahl, bei wartenden Lieferungen rot) genau eine Liste; beim Öffnen ist „Abholbereit“ gewählt. „Geliefert“ zeigt alle geladenen gelieferten Bestellungen.

Adresse und Telefonnummer müssen direkt nutzbar sein:

- Adresse → Karten-/Navigations-App öffnen
- Telefonnummer → Telefonfunktion öffnen, wo unterstützt

„Gesehen“: Eine Lieferung, die abholbereit (`ready`) auf dem Lieferungs-Board ankommt, blinkt mit rotem Rand, und in jeder Ansicht der Admin-App klingelt für alle, die Lieferungen als gesehen markieren dürfen (Inhaber, Admin, Staff, Fahrer), derselbe Ton wie für neue Bestellungen, mit der Alarm-Pille „Lieferung abholbereit“ in der Kopfzeile (aufgeklappt mit dem Link „Zur Lieferung“), bis jemand auf der Karte „Gesehen“ tippt (nicht erst „Lieferung übernehmen“: der Fahrer kann noch unterwegs sein). Danach zeigt die Karte oben rechts dauerhaft ein kleines graues Auge. Der Zustand liegt in der Bestellung (`orders.delivery_seen_at`, `delivery_seen_by`), gilt also auf jedem Gerät und nach dem Neuladen; andere Geräte sehen ihn per Realtime und Abfrage. Gesetzt wird er nur über die auditierte RPC `mark_delivery_seen_v1(p_order_id, p_source)` (Inhaber, Admin, Staff, Fahrer eines aktiven Betriebs; nur Lieferungen in `ready`; das erste „Gesehen“ bleibt; Protokoll in `order_delivery_seen_audit`, lesbar für Inhaber/Admin). Die Admin-Oberfläche und API-/KI-Clients mit dem JWT eines Mitglieds nutzen dieselbe RPC.

### Fahrerzuweisung

In der ersten Version reicht eine einfache Zuweisung eines Fahrers zu einer Bestellung.

Später möglich:

- automatische Vorschläge
- Tourenbildung
- mehrere Stops
- Entfernung / ETA
- Kartenansicht

### Fahreransicht

Für Fahrer soll die mobile Ansicht bewusst einfacher sein als die Disposition.

Der Fahrer sieht primär:

- nächste Lieferung
- Adresse
- Kunde
- Telefonnummer
- Zahlungsinfo
- Hinweis
- Button `ABGEHOLT`
- Button `GELIEFERT`

Keine unnötigen Admin-Funktionen.

## Realtime Order Flow

Zielablauf:

`Kunde bestellt → Admin sieht Bestellung → Küche sieht Bestellung → Küche startet Zubereitung → Küche markiert fertig → Delivery sieht Bestellung → Fahrer übernimmt → Fahrer markiert abgeholt → Fahrer markiert geliefert`

Statusänderungen sollen ohne manuelles Reload überall erscheinen.

## Rollen

Rollenmodell A und Rechte: `docs/security/ADMIN_AUTHORIZATION.md` (Kasse: `docs/KASSE.md`). Kitchen- und Delivery-Oberflächen zeigen nur Funktionen, die zur jeweiligen Rolle und zum Tenant gehören.

## Mobile / Tablet / Desktop

### Kitchen

Priorität:

1. Tablet
2. großer Touchscreen / Küchenmonitor
3. Desktop

### Delivery

Priorität:

1. Smartphone
2. Tablet
3. Desktop-Dispositionsansicht

### Küchen-iPad einrichten

Der Alarm funktioniert im Safari-Tab und als App auf dem Home-Bildschirm („Zum Home-Bildschirm“, öffnet ohne Safari-Leiste). Das gilt für jeden Betrieb gleich, nur die Admin-Adresse unterscheidet sich.

Voraussetzungen auf dem iPad:
- Stummmodus aus (Kontrollzentrum: Glocke nicht durchgestrichen) und Lautstärke hoch. Der Admin bittet iPadOS zwar, den Ton wie Medien abzuspielen (dann klingelt er auch im Stummmodus); ältere iPadOS-Versionen können das nicht, und sicher ist nur: Stummmodus aus.
- „Fokus“ / „Nicht stören“ aus, keine Bluetooth-Box oder Kopfhörer verbunden, die den Ton woanders ausgeben.
- Automatische Sperre: Der Admin hält den Bildschirm wach, solange er im Vordergrund ist. Wenn „Bildschirm anlassen“ angezeigt wird, darauf tippen oder unter Einstellungen → Anzeige & Helligkeit → Automatische Sperre „Nie“ wählen.
- Der Admin muss im Vordergrund bleiben. Im Hintergrund oder bei gesperrtem Bildschirm spielt iPadOS keinen Ton aus Web-Apps ab.

Ablauf nach dem Öffnen:
1. Admin öffnen (Safari-Tab oder Home-Bildschirm-Symbol) und mit dem Küchen-Konto anmelden.
2. Auf „Ton aktivieren“ tippen. Es ertönt ein kurzer Bestätigungston, die Schaltfläche verschwindet aus der Kopfzeile.
3. Nach jeder Rückkehr in die Home-Bildschirm-App (App-Wechsel, Bildschirm war gesperrt) sperrt iPadOS den Ton, weil es ihn sonst stumm weiterlaufen lassen kann. „Ton aktivieren“ erscheint dann wieder in der Kopfzeile; ein Tippen darauf oder irgendwo in die App reicht. Im Safari-Tab bleibt der Ton nach einem Tab-Wechsel normalerweise aktiv.
4. Zum Prüfen unter Einstellungen → Alarm für neue Bestellungen „Ton testen“ tippen.

Wenn es trotzdem still bleibt: Admin vom Home-Bildschirm schließen (in der App-Übersicht nach oben wischen), neu öffnen und erneut „Ton aktivieren“ tippen; als Notlösung den Safari-Tab verwenden.

## Nicht im ersten MVP

Folgende Funktionen sind sinnvoll, aber nicht Teil der ersten Dashboard-Version:

- automatische Tourenoptimierung
- GPS Live Tracking
- Fahrerstandort in Echtzeit
- komplexe ETA-Berechnung
- Heatmaps
- Performance-Rankings von Mitarbeitern
- AI-gestützte automatische Disposition

## Umsetzungsreihenfolge

1. zentrales Order- und Order-Event-Modell vervollständigen
2. sichere Order Creation implementieren
3. Realtime Statusänderungen etablieren
4. Kitchen Dashboard MVP
5. Delivery Dashboard MVP
6. Admin Bestellmanagement mit denselben Statusdaten
7. Benachrichtigungen und Sounds
8. Navigation / Maps für Delivery
9. später Tourenoptimierung und erweiterte Disposition

## Qualitätsziel

Die Dashboards sollen nicht nur funktionieren, sondern sich wie ein fertiges Produkt anfühlen.

Die wichtigste Leitlinie lautet:

**schön, klar, schnell und eindeutig.**

Im laufenden Restaurantbetrieb muss innerhalb weniger Sekunden erkennbar sein, was jetzt zu tun ist.