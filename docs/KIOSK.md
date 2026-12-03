# Kiosk (Selbstbedienung)

Stand: 30.11.2026. Auftrag des Inhabers (Teil C nach Kundendisplay und digitalem Bon): Das iPad bleibt Kundendisplay
(`docs/KUNDENDISPLAY.md`). Das Windows-Tablet wird ein Kiosk „wie am anfang“: Der Kunde bestellt selbst und zahlt per Karte
am **eigenen (zweiten) SumUp Solo** des Kiosks. „fertig bestätigen lassen und wenn der kunde nichts macht direkt auf default
springen … etwa 1 minute“. Bon als QR-Code.

Migrationen: `supabase/migrations/202611301801_order_channel_kiosk.sql` (neuer Kanal `kiosk`, eigene Datei, weil ein neuer
Enum-Wert erst nach dem Commit nutzbar ist) und `supabase/migrations/202611301802_kiosk.sql` (setzt `202611281301`,
`202611291431`, `202611301201` und `202611011601` voraus). Nur auf Wort des Inhabers einspielen.

## Was der Kunde sieht

Seite `kueche.koefteman.example/kiosk` (`apps/admin/kiosk.html`, `src/kioskMain.tsx`, `src/Kiosk.tsx`, Regeln in
`src/kioskModel.ts`, Aussehen `src/kiosk.css`, Produktdialog `src/KioskConfigurator.tsx`). Bestellen (Inhaber 01.12.2026,
iPad quer zuerst, 1180 × 820 und 1024 × 768, ebenso Windows und Android): Hintergrund und Kategorien im Beige der Homepage,
Kacheln und Warenkorb weiß, der Produktdialog wie im Shop (siehe unten), kleine klare Schrift (Inter); Kategorien, Abschnittsüberschriften, Preise, „Deine Bestellung“, „Gesamt“ und „Weiter zur Bezahlung“ in der schmalen Überschriftenschrift des Shops (Barlow Condensed 600 in Großbuchstaben, selbst ausgeliefert über `@fontsource/barlow-condensed`; Inhaber 02.12.2026, die freigegebene Kiosk-Vorschau: „ja kiosk passt aber vll die schriftart bei den überschriften etwas dünner“); Namen immer **einzeilig** (die Schriftgröße passt sich der
Länge an, nichts wird umgebrochen oder abgeschnitten). Quer: Kategorien links, Produkte in der Mitte, Bestellung rechts;
hoch oder schmal: Kategorien oben, Bestellung unten.

| Bildschirm | Inhalt |
|---|---|
| Start | die **Flyer-Diashow** des Kundendisplays (dieselben Flyer, derselbe Rückfall aus Shop-Menüs, wischbar) und groß **„Hier bestellen“** |
| Bestellen | links oben klein das Logo (120 px), darunter die Kategorien (Menüs zuerst; je ein kleines quadratisches Bild, das Foto des ersten Produkts mit Bild, sonst der Anfangsbuchstabe; die gewählte rot mit weißer Schrift; antippen springt zum Abschnitt, beim Scrollen ist der sichtbare markiert) und „Abbrechen“; in der Mitte auf Weiß alle Abschnitte untereinander, Kacheln mindestens 180 px breit (auf dem iPad quer drei pro Reihe, auf größeren Bildschirmen mehr), beliebig viele Reihen, der Preis rot; die **Menüs als Menü-Karten des Shops** (`MenuCard` aus `packages/shop-ui`, Inhaber 01.12.2026: „bei den menüs ist es aber nicht gleich wie auf der webseite“): das Banner 16 : 9 ganz (Preis und Ersparnis stehen darauf), ohne Banner die neutrale Karte des Shops mit Foto, „Menü“, Name und „Du sparst …“, zwei pro Reihe; Bild 4 : 3, ohne Foto ein heller Platzhalter; rechts „Deine Bestellung“ (scrollt, wenn sie voll wird): je Position links das kleine quadratische Produktbild (40 px; ein Menü sein Banner; ohne Foto der Platzhalter des Shops, das blasse Logo auf Food-Beige), Name und gewählte Zutaten/Soßen (ein Menü darunter eingerückt je Produkt eine Zeile, Inhaber 02.12.2026: „im warenkorb ist die aufschlüsselung für die combos auch nicht sauber“: „Köfte im Brot: Petersilie, Tomate · Soße: Knoblauch“, „Pommes: Ketchup“, „Getränk: Fanta 0,33 l“, ein Aufpreis am Zeilenende; immer vollständig und umbrechend, nichts zum Aufklappen, Inhaber 02.12.2026: „zeig bitte alle zutaten die gewählt wurden direkt an ohne dass man klicken muss um es aufzuklappen“, `menuLineParts`; nur Anzeige), rechts der Preis (Menge × Einzelpreis), darunter in einer Zeile **− Anzahl +** (− bei 1 nimmt die Position heraus) und **„Entfernen“**: ganz flach ohne Rahmen, Schatten und Tipp-Hervorhebung (nur beim Drücken eine leichte Fläche), die Anzahl in derselben Schrift, „Entfernen“ als rote Schrift (Inhaber 02.12.2026: „mach bei warenkorb plus minus ohne schatten und sauberer und etwas kleiner, die anzahl genau so, und den entfernen button passe dazu an“, „warenkorb kiosk plus minus hat grid schatten mach das einfach weg“); jeder Knopf bleibt 44 px zum Antippen (Inhaber 01.12.2026: „zeig im warenkorb auch das produktbild“, „der user muss auch aus dem warenkorb entfernen können anzahl angeben und ändern können“); unten fest „Gesamt“ (inkl. Pfand) und **„Weiter zur Bezahlung“** in Grün (weiße Schrift, leer blass; „weiter zur bezahlung in grün“). Bezahlt wird der Betrag, den der Server für den geänderten Warenkorb rechnet. |
| Produktdialog | **der Dialog des Shops** (Inhaber 01.12.2026: „kannst du es nicht so aussehen lassen wie am dialog auf der webseite? die ist übersichtlicher mit den kategorien im menü“, „kannst du auch css ähnlich machen wie webseite also stil etc.?“): `KioskConfigurator.tsx` setzt ihn aus den Bausteinen des Shops zusammen (`packages/shop-ui`: Fortschritt, Bestandteile, Optionskacheln, Schritt-Reiter, Knopf-Beschriftung) und lädt dessen CSS (`options.css`, `menu-dialog.css`, `papier.css` mit den Farben und der Schrift des Shop-Designs „Papier“). Oben wie im Shop: das Banner des Menüs (ein Produkt sein Foto), kompakt neben „MENÜ ZUSAMMENSTELLEN“ (ein Produkt „PRODUKT AUSWÄHLEN“), Name, Preis mit durchgestrichenem Einzelpreis und „Du sparst …“, „inkl. MwSt.“ und Beschreibung (höchstens zwei Zeilen), rechts das X. **Kein Schritt scrollt** auf dem iPad (1180 × 820 und 1024 × 768; der Dialog füllt fast den Bildschirm, die Kacheln nehmen den Platz, den der Schritt hat: vier pro Reihe wie im Shop, so hoch wie die Reihen erlauben, höchstens quadratisch; erst wenn sie niedriger als 96 px würden, fünf bis acht pro Reihe, `kioskTileGrid`; der Hinweis zur Zubereitung einzeilig). Passt ein Schritt trotzdem nicht, scrollt nur er im Dialog, „GESAMT“ und der Knopf bleiben unten stehen. |
| Menü | wie im Shop „Schritt 1 von 4 · Zutaten für Köfte im Brot“, darunter die Teile als Karten (Bild des gewählten Produkts, ein Getränk mit bis zu drei Getränkebildern; das Gewählte mit Optionen; antippen springt dorthin). **Kein Balken darüber** (anders als im Shop), sondern unter jeder Karte ihre eigene Linie (Inhaber 02.12.2026: „kiosk fortschritt immernoch nicht sauber“, „mach unter jede kategorie beim menü wie köfte im brot einen sauberen balken, köfte im brot zwei saubere linien, pommes zwei saubere linien, getränk eine linie“, „ja aber in der breite von dem bestandteil“): genau so breit wie die Karte, je Schritt des Teils ein gleich breites Segment (Köfte im Brot: Zutaten und Soße), 4 px hoch und rund; erledigt Köfteman-Rot, der aktuelle Schritt kräftiges Dunkelrot, offen beige. Erledigt ist ein Schritt erst, wenn der Gast dort war und er passt; der **grüne Haken** erst, wenn alle Schritte des Teils erledigt sind (ein vorgegebenes „Köfte im Brot“, dessen Zutaten und Soße schon passen, hat am Anfang keinen Haken). Zurück zu einem Teil: was schon durchlaufen war, bleibt erledigt. Ein Teil ohne Schritt hat ein Segment, erledigt, sobald der Gast weiter ist. Der Shop bleibt unverändert (Balken oben, `MenuProgress bar`, Linien nur über `MenuPart steps`). Dann die Gruppe des Schritts (Überschrift in Großbuchstaben, Beschreibung oder Preisregel, „Bis zu 6 · je Option 1×“) mit ihren Kacheln; Schrittfolge wie Shop und Theke (`menuSteps`, ein Teil mit nur einem Produkt fragt nichts). Ein Getränk geht mit dem Antippen weiter. Die Getränke-Kacheln geben ihre Höhe dem Bild (Inhaber 02.12.2026: „die bilder für die getränke sind nicht einheitlich. getränkebilder können auch größer werden“): das Preis-Etikett oben links auf dem Bild, Name und Allergenzeile je einzeilig, das Foto etwas vergrößert und in die Kachel multipliziert, so steht jedes Getränk gleich groß auf demselben Grund (`kiosk.css` `.is-drinks`; nur im Kiosk). Am Ende die **Übersicht** („DEIN MENÜ“ und „HINWEIS ZUR ZUBEREITUNG“). Unten „GESAMT · 14,00 € inkl. MwSt.“, „← ZURÜCK“ und **„WEITER →“** (fehlt eine Pflichtwahl, nennt eine rote Zeile sie: „Bitte „Getränk“ wählen.“; ein späterer Schritt öffnet sich erst danach), auf der Übersicht **„IN DEN WARENKORB · 14,00 €“**. |
| Produkt | ebenso Schritt für Schritt mit den nummerierten Reitern des Shops (1 Zutaten · 2 Soße), im letzten Schritt der Hinweis zur Zubereitung und „IN DEN WARENKORB · Preis“. |
| Kacheln | wie im Shop: Name, Preis-Etikett („gratis“ grün, „+0,30 €“, im Menü „inklusive“), gewählt = roter Rand, hellrote Fläche, Haken; ein Bild nur, wenn die Gruppe Bilder zeigt und die Option eins hat (Zutaten-/Soßenfoto, sonst das Foto des verknüpften Produkts), sonst eine Textkachel. Unter dem Namen die **Allergenzeile des Shops** („Allergene/Zusatzstoffe: A, G“, „Keine Hauptallergene“; `FoodCodes`, Daten aus `get_storefront_food_info_v1`, gespeichert wie das Sortiment, siehe „Schnell starten“). Sie wird nur angezeigt: jede Option bleibt wählbar wie bisher, eine ohne Angaben zeigt keine Zeile (Inhaber-Entscheidung B2). Preise und Prüfung wie Theke und Shop (`thekeDraft.tsx`, `counterModel.ts`) |
| Bezahlen | **„Mit Karte zahlen“** (nur wenn dem Kiosk ein Solo zugeordnet ist) oder **„An der Kasse bezahlen“** |
| Karte | „Bitte jetzt am Kartenterminal bezahlen“ mit Betrag, „Zahlung abbrechen“ |
| Danke (bezahlt) | **„Danke! Deine Nr. …“**, „Deine Bestellung ist in der Küche“, **QR-Code des digitalen Bons** (wie in Teil B), **„Fertig“** |
| An der Kasse | „Fast geschafft! Deine Nr. …“, „Bitte jetzt an der Kasse bezahlen: … €“, „Fertig“ |
| Zahlung nicht geklappt | „Nochmal mit Karte“, „An der Kasse bezahlen“, „Zurück“ (die Bestellung bleibt) |

**Zeiten** (`kioskModel.ts`):

- „Danke“ und „An der Kasse“: zurück zum Start mit **„Fertig“** oder ohne Eingabe nach **60 Sekunden** (Rest auf dem Knopf).
- Beim Bestellen (auch im Bezahl-Dialog und nach einer abgelehnten Zahlung): **2 Minuten** ohne Berührung → **„Noch da?“**
  im Stil des Shops (beiger Dialog, „Deine Bestellung wird sonst gleich gelöscht.“, roter Countdown-Kreis) mit
  „WEITER BESTELLEN“ / „Neu starten“; jede Berührung schließt ihn; ohne Antwort nach weiteren **20 Sekunden** Neustart
  (Warenkorb leer, Start).
- Während die Karte am Solo ist, läuft kein Zähler: die Zahlung endet von selbst (bezahlt, abgelehnt/abgebrochen oder nach
  **2 Minuten** „unklar“ wie an der Theke).

Auf dem Kiosk stehen **keine Kundendaten**: kein Name, keine Telefonnummer, kein Konto; er liest nur den öffentlichen
Shop-Katalog. Der Hinweis zu einer Position („ohne Zwiebeln“) geht wie im Shop an die Küche.

## Schnell starten

Stand: 01.12.2026 (Inhaber: „kiosk braucht lange um die produkte zu laden … da steht einen moment“). Code:
`src/kioskCache.ts`, `src/Kiosk.tsx`, `src/kioskMain.tsx`; das Sortiment liest der Kiosk wie die Theke
(`fetchThekeCatalog`, `docs/THEKE.md` „Sortiment laden“).

- **Kopien im Browser** (`localStorage`, Schlüssel `koefteman.kiosk.*`): die Supabase-Adresse und der öffentliche Schlüssel
  aus `/api/config` (nur wenn sie nicht eingebaut sind), der Kiosk-Zustand aus `get_kiosk_v1` (Betrieb, Name, Karte bereit;
  gehört zur Kopplung, das Token selbst wird nicht kopiert), das Sortiment (Kategorien, Produkte, Menüs mit Banner und
  Angebot; höchstens 7 Tage alt) und die Allergenangaben (`get_storefront_food_info_v1`, nur für die Zeile unter dem
  Optionsnamen; höchstens 7 Tage alt). Nur öffentliche Daten, keine Personen- oder Bestelldaten.
- **Jeder Start nach dem ersten** zeigt Startbildschirm und Produkte sofort aus den Kopien und liest alles im Hintergrund neu
  (stale-while-revalidate); die Antwort der Datenbank ersetzt die Kopie und wird für den nächsten Start behalten. „Einen
  Moment“ steht nur beim allerersten Start (oder nach mehr als 7 Tagen ohne Start), dann wartet der Kiosk wie bisher auf die
  Datenbank.
- **Preise und Verfügbarkeit bleiben auf dem Server:** die Kopie dient nur der Anzeige. `place_kiosk_order_v1` und
  `kiosk_claim_checkout_v1` rechnen jede Position neu, lehnen einen geänderten Preis oder einen nicht erhältlichen Artikel
  ab, und der Kiosk liest das Sortiment dann neu (wie bisher); aufs Solo kommt immer der Betrag der Datenbank.
- **Bilder vorab:** die Kacheln laden die kleine Variante aus Storage (400 × 400 bzw. Menü-Banner 400 × 300, vom CDN als
  WebP; `thekeImageSrc`). Der Kiosk lädt sie, während der Startbildschirm steht, schon in den Browser-Cache, die
  Produktfotos sobald die Produkte da sind (vor den Menüs, der langsamsten Abfrage).
- **„Kiosk trennen“** (Token ungültig) löscht die Kopien; eine neue Kopplung startet leer.

Gemessen am 01.12.2026, lokal nachgestellt: gebaute `kiosk.html` (Vite-Build) mit einem Supabase-Nachbau mit
produktionsnahen Laufzeiten wie in `docs/THEKE.md` (Menüs 1,6 s, Produkte 0,25 s, Kategorien 0,12 s, `get_kiosk_v1` und
Flyer 0,15 s, `/api/config` 0,04 s, Bilder 0,12 s) und synthetischen Daten (54 Produkte in 8 Abschnitten, 5 Menüs mit
Banner, Kachelbilder 3–6 KB WebP); Chrome 1280 × 800 px, „Hier bestellen“ sofort angetippt, sobald es erscheint. App-Code im
Cache, Zeit ab Navigationsstart, Median aus 3 Läufen. Erster Start: leerer `localStorage` (bis auf die Kopplung) und neue
Bildadressen; erneutes Öffnen: Seite neu laden.

| Fall | Fast 4G, CPU 4-fach gedrosselt: vorher | nachher | ungedrosselt: vorher | nachher |
|---|---|---|---|---|
| Erneut öffnen: Startbildschirm | 937 ms | 333 ms | 226 ms | 24 ms |
| Erneut öffnen: erste Produktkachel | 2570 ms | 355 ms | 1844 ms | 33 ms |
| Erneut öffnen: „Einen Moment“ | ja (bis 2,5 s) | nie | ja (bis 1,8 s) | nie |
| Erster Start: Startbildschirm | 938 ms | 954 ms | 210 ms | 212 ms |
| Erster Start: erste Produktkachel | 2568 ms | 2607 ms | 1823 ms | 1827 ms |
| Erster Start: alle sichtbaren Kachelbilder geladen | 3915 ms | 3203 ms | 2125 ms | 1978 ms |

Von den 333 ms beim gedrosselten erneuten Öffnen entfallen etwa 285 ms auf das Laden der HTML-Seite selbst. Beim ersten
Start bleibt die erste Kachel an `get_storefront_menus_v1` (in der Datenbank etwa 1,6 s) gebunden; schneller ginge das nur
mit einer Änderung der Datenbankfunktion (Migration), die hier nicht Teil ist. Der Nachbau spricht HTTP/1.1 (höchstens
6 Bilder gleichzeitig); Supabase spricht HTTP/2, dort laden die Bilder eher schneller.

## Einrichten

1. Admin → Betrieb → **Kiosk** (nur Inhaber und Admins; `src/KioskSettings.tsx`, `src/kioskAdminApi.ts`): Name eingeben,
   **„Code erzeugen“** (6 Ziffern, 10 Minuten, einmal verwendbar).
2. Auf dem Tablet in Chrome `kueche.koefteman.example/kiosk` öffnen, Code eingeben, „Koppeln“.
3. Vollbild: Chrome → „Installieren“ (App ohne Browserleiste) oder Chrome im **Kiosk-Modus** starten, z. B. Verknüpfung
   `chrome.exe --kiosk https://kueche.koefteman.example/kiosk` (Windows-Autostart). Energieoptionen: Bildschirm nie ausschalten
   (die Seite hält ihn wach, wo der Browser es erlaubt).
4. **Solo des Kiosks** (optional, für Kartenzahlung): unter Integrationen → SumUp Solo muss SumUp verbunden sein (dieselben
   Zugangsdaten wie für die Theke). Am zweiten Solo: oberes Menü → Verbindungen → API → Verbinden; im Admin beim Kiosk
   **„Solo koppeln“**, den 8–9-stelligen Code eingeben. Mehrere Solos je Betrieb sind möglich: jeder Kiosk hat sein eigenes,
   die Theke behält ihres (Integrationen → SumUp Solo, unverändert). Dasselbe Solo kann nie zwei Kiosks oder Kiosk und Theke
   zugleich gehören. „Solo entkoppeln“ meldet es bei SumUp ab.
5. **„Kiosk trennen“**: das Token gilt sofort nicht mehr, das Tablet fragt wieder nach einem Code; ein zugeordnetes Solo
   wird vorher bei SumUp abgemeldet. Eine Zahlung, die schon am Solo läuft, darf noch 15 Minuten zu Ende gehen (wird sie
   bezahlt, wird die Bestellung gebucht).

## Was mit der Bestellung passiert

**Karte am Solo des Kiosks.** Der Kiosk schickt nur Positionen (Produkt, Optionen, Menü-Bestandteile, Hinweis) und die
gezeigte Summe, nie einen Betrag. Die Datenbank rechnet wie an der Theke (`price_cart`, Listenpreis ohne automatische
Shop-Aktionen, Pfand; „Bald verfügbar“, Allergenangaben und eine höhere Summe als gezeigt werden **vor** der Zahlung
abgelehnt) und hält die Positionen fest. Genau dieser Betrag geht über den Admin-Worker auf das Solo des Kiosks (dieselbe
Zustandsmaschine wie an der Theke: ein Idempotenz-Schlüssel je Versuch, kein zweiter Checkout, „abgebrochen“ erst nach
SumUps Bestätigung). Erst wenn SumUp die Zahlung bestätigt und der belastete Betrag genau der Summe entspricht, legt die
Datenbank die Bestellung an: Kanal **`kiosk`**, Abholung, Name „Kiosk“, **Karte, bezahlt, bestätigt**. Damit:

- **Küche**: sofort auf dem Küchen-Board (wie eine Telefon- oder Online-Bestellung; Abzeichen „Kiosk“), Küchenbon am
  Netzwerkdrucker, wenn einer zugeordnet ist. Nur Getränke: gleich „Fertig“ (wie an der Theke).
- **HelloCash**: der Beleg wird wie bei jeder bezahlten Bestellung vorgemerkt und gebucht, Belegtext und Parkname
  **„Kiosk Nr. …“** mit der fortlaufenden Bestellnummer.
- **Digitaler Bon**: der QR-Code auf „Danke“ (`order_digital_receipt_url`, dieselben Regeln wie in Teil B: zufälliger
  Schlüssel, nur als Hash gespeichert, 90 Tage, ohne Kundendaten).

Passt der Betrag nicht (sollte nie vorkommen), bucht nichts automatisch: „Bezahlt – bitte melde dich kurz an der Kasse“.
Bleibt die Zahlung unklar (2 Minuten ohne Antwort), versucht der Kiosk abzubrechen und bittet, sich an der Kasse zu melden.
Solche Zahlungen gehen nicht verloren: Die **Theke** zeigt jede Kiosk-Kartenzahlung, die nach 2 Minuten bei SumUp bezahlt,
aber nicht gebucht ist („Kartenzahlung bezahlt, nicht gebucht“), oder noch offen ist („Kartenzahlung unklar“), mit Uhrzeit,
Kiosk, Betrag und Positionen (`list_kiosk_checkout_issues_v1`). Eine unklare fragt die Theke erneut bei SumUp nach (sofort,
dann nach 30 Sekunden, mit doppeltem Abstand bis höchstens 5 Minuten) und bucht sie, sobald SumUp sie als bezahlt meldet;
abgebrochen oder abgelehnt verschwindet sie (`POST /api/kiosk/checkout/resolve`). **Buchen** versucht eine bezahlte erneut;
geht das nicht (z. B. ein Artikel wurde inzwischen gelöscht), gibt die Theke die Bestellung selbst ein und tippt **Erledigt**
(`kiosk_checkout_handled_v1`, protokolliert). „Erledigt“ gibt es nur für bezahlte und für Zahlungen, die SumUp nie erreicht
haben; eine bei SumUp noch laufende („Kartenzahlung unklar – noch nicht bestätigt“) bleibt stehen, bis SumUp sie beendet,
denn sie kann noch bezahlt werden. Lässt sie sich nicht mehr abfragen (SumUp meldet sie als unbekannt, SumUp ist nicht
mehr verbunden oder das Solo gehört nicht mehr zum Kiosk), steht sie als „Kartenzahlung nicht mehr prüfbar – bitte im
SumUp-Konto prüfen“ mit **Erledigt** da und wird nicht mehr abgefragt; als „nicht bezahlt“ gilt sie dadurch nie.
Rückerstattungen nur in der SumUp-App.

**„An der Kasse bezahlen“.** Die Bestellung wird mit denselben Prüfungen angelegt, aber **offen** (Status neu, Zahlung
offen): nicht in der Küche, kein Küchenbon, kein HelloCash-Beleg, kein Alarm. Annehmen ist gesperrt (jeder Weg, Hinweis
`kiosk_payment_open`). Sie erscheint an der **Theke** oben als „Kiosk · an der Kasse zahlen: Nr. … · Betrag“ mit **Bar**,
**Karte** und **Storno** (`src/KioskOpenOrders.tsx`) und in **Bestellungen** mit „Bar kassiert“ / „Karte kassiert“. Erst dann
ist sie bezahlt und bestätigt und geht in die Küche und an HelloCash; der Kassenbeleg druckt wie nach einem Theke-Verkauf.
„Karte“ (an der Theke und „Karte kassiert“ in Bestellungen, `src/KioskCardSheet.tsx`, `src/kioskCounterCard.ts`) läuft wie
ein Kartenverkauf der Theke über das **Solo der Theke** (`/api/sumup/checkout`, `docs/SUMUP.md`): der Betrag der Bestellung
geht aufs Solo, die Theke wartet, und erst wenn SumUp genau diesen Betrag bestätigt, ist die Bestellung bezahlt
(`settle_kiosk_order_v1` mit dem Schlüssel des Checkouts; der Checkout gehört danach dieser einen Bestellung,
`sumup_reader_checkouts.order_id`). Abgelehnt, abgebrochen („Zahlung abbrechen“) oder unklar: nichts gebucht, die
Bestellung bleibt offen; solange die Kartenzahlung offen ist, warten „Bar“ und „Storno“. Die Datenbank lehnt „Karte“ ohne
bestätigte Solo-Zahlung ab (jeder Weg, auch eine direkte Zahlungsänderung; Hinweis `kiosk_card_needs_solo`), solange das
Solo der Theke bereit ist (Cloud API an, gekoppelt). Ohne bereites Solo bleibt wie bei einem Theke-Verkauf der manuelle
Weg: Betrag am Terminal eintippen, „Karte bezahlt“. Migration `supabase/migrations/202612010901_kiosk_counter_card_solo.sql`
(Fehler aus dem Test des Inhabers vom 30.11.2026: „Karte“ hatte die Bestellung ohne Solo sofort bezahlt).

**Online-Bestellungen mit Kartenzahlung vor Ort** (Entscheidung des Inhabers 01.12.2026): Eine offene Online-Bestellung
(Kanal `online`, Zahlungsart Karte, Zahlung offen) hat in Bestellungen statt „Kartenzahlung bestätigen“ **„Karte kassiert“**
und läuft genauso über das Solo der Theke (`KioskCardSheet.tsx`, `settle_kiosk_order_v1`, Checkout an die Bestellung
gebunden); sie behält ihren Status (Annehmen und Küche wie bisher), bezahlt wird sie erst nach SumUps Bestätigung genau
ihres Betrags, bei Ablehnung oder Abbruch bleibt sie offen. Die Datenbank lehnt die Kartenzahlung einer Online-Bestellung
ohne gebundene Solo-Zahlung ebenso ab (Hinweis `kiosk_card_needs_solo`), solange das Solo der Theke bereit ist; ohne
bereites Solo bleibt der manuelle Weg. Online-Bestellungen mit Barzahlung behalten „Barzahlung bestätigen“.
**Telefon-Bestellungen** behalten „Kartenzahlung bestätigen“ (Karte über SumUp Solo Lite von Hand,
`docs/KITCHEN_DELIVERY_UX.md`) und werden nicht gesperrt.

**Storno** (`cancel_kiosk_order_v1`): offen jede Theke-Rolle, bezahlt nur Inhaber und Admins (wie Theke-Bestellungen); bei
einem gebuchten Beleg folgt der Storno-Beleg. Rückerstattungen gibt es am Kiosk nicht.

## Rechte und Schutz

- Der Kiosk hat **keine Anmeldung** und kein Personalkonto, nur sein Kiosk-Token (64 Hex-Zeichen im Speicher des Browsers;
  gespeichert wird nur sein SHA-256) und Kopien öffentlicher Daten für den schnellen Start („Schnell starten“). Er kann nur bestellen und für die eigene Bestellung am eigenen Solo zahlen: keine
  Bestellungen lesen, keine Kunden, nichts eines anderen Betriebs, kein Storno, keine Erstattung, nichts als bezahlt markieren.
- **Mandantenbindung**: Token → Kiosk → Betrieb; jede Zahlung, jede Bestellung und das Solo gehören zu diesem Betrieb. Ein
  Schlüssel eines anderen Kiosks wird nicht gefunden. Ruhender Betrieb: der Kiosk liest und bestellt nichts.
- **Bremsen** (`rate_limit_rules`): Koppeln 10 Versuche in 10 Min. und 40 in 24 Std. je Anschluss, 300 in 10 Min.
  plattformweit (`kiosk_pair`); Bestellungen und gestartete Kartenzahlungen 20 in 10 Min. und 300 in 24 Std. je Kiosk, 60 in
  10 Min. je Anschluss (`kiosk_order`); die Worker-Routen auf dem Küchen-Host 60 Starts (`kiosk_sumup_start`) und 1200
  Abfragen (`kiosk_sumup_poll`) in 10 Min. je Anschluss.
- Tabellen `kiosk_pairings`, `kiosk_devices`, `kiosk_checkouts` sind für `anon` und `authenticated` geschlossen; alles
  läuft über die RPCs unten. Koppeln, Solo zuordnen und Trennen stehen im Audit-Log (`kiosk.pairing_created`,
  `kiosk.reader_updated`, `kiosk.revoked`), ebenso jede Kiosk-Bestellung (`order.kiosk_created`), das Kassieren
  (`order.kiosk_paid`) und der Storno (`order.kiosk_cancelled`).

## Schnittstellen

| Vorgang | Schnittstelle | Wer |
|---|---|---|
| Code erzeugen | `rpc/create_kiosk_pairing_v1(p_tenant_id, p_name, p_source)` → `{code, expiresAt, name}` | Inhaber/Admin |
| Kiosks lesen | `rpc/list_kiosks_v1(p_tenant_id, p_source)` → Name, online, zuletzt gesehen, Solo, `cardReady` | Inhaber/Admin |
| Kiosk trennen | `rpc/revoke_kiosk_v1(p_tenant_id, p_kiosk_id, p_source)` | Inhaber/Admin |
| Solo koppeln / entkoppeln | `POST /api/kiosk/solo/pair {tenantId, kioskId, pairingCode}`, `POST /api/kiosk/solo/unpair {tenantId, kioskId}` (Admin-Host; `kiosk_set_reader_v1`) | Inhaber/Admin |
| Kiosk koppeln | `rpc/claim_kiosk_v1(p_code)` → `{ok, token}` / `{ok:false, reason:'invalid'|'rate_limited'}` | Kiosk (anon) |
| Kiosk-Zustand | `rpc/get_kiosk_v1(p_token)` → `{tenantId, tenantName, kioskName, cardReady}` oder `null` | Kiosk (anon) |
| Startbildschirm | `rpc/get_kiosk_slides_v1(p_token)` (wie `get_customer_display_slides_v1`) | Kiosk (anon) |
| An der Kasse bezahlen | `rpc/place_kiosk_order_v1(p_token, p_items, p_expected_total_cents)` → `{ok, orderNumber, totalCents}` | Kiosk (anon) |
| Karte | `POST /api/kiosk/checkout {token, idempotencyKey, items, expectedTotalCents}`, `…/status {token, idempotencyKey}` (bezahlt: `booked`, `orderNumber`, `receiptUrl`), `…/cancel` (Küchen-Host, `src/kioskApi.ts`) | Kiosk (Token) |
| Unklare / nicht gebuchte Kartenzahlungen | `rpc/list_kiosk_checkout_issues_v1(p_tenant_id, p_source)`, `POST /api/kiosk/checkout/resolve {tenantId, kioskId, idempotencyKey}` (SumUp erneut fragen, bezahlt: buchen), `rpc/kiosk_checkout_handled_v1(p_tenant_id, p_checkout_id, p_source)` („Erledigt“) | Theke-Rollen |
| An der Kasse kassieren | `rpc/settle_kiosk_order_v1(p_tenant_id, p_order_id, p_payment_method, p_source, p_sumup_idempotency_key)` (Karte: Schlüssel des bestätigten Theke-Checkouts) | Theke-Rollen |
| Storno | `rpc/cancel_kiosk_order_v1(p_order_id, p_source)` | Theke-Rollen (bezahlt: Inhaber/Admin) |

Worker-intern (Service-Rolle): `kiosk_session_v1`, `kiosk_claim_checkout_v1`, `kiosk_checkout_row_v1`,
`kiosk_complete_checkout_v1`, `kiosk_checkout_gone_v1`, `kiosk_set_reader_v1`, `kiosk_reader_of_v1`. Die SumUp-Schlüssel bleiben im Vault; der Kiosk
sieht sie nie. Die Theke-Routen (`docs/SUMUP.md`) und ihr Verhalten sind unverändert; Theke und Kiosk teilen nur die
Zustandsmaschine (`startClaimedCheckout`, `checkoutStatusRow`, `cancelCheckout` in `src/sumupApi.ts`).

Die Flyer des Startbildschirms liest die Datenbank für Display und Kiosk aus derselben Funktion
(`display_slides_of_tenant`); den Bon-Link baut `order_digital_receipt_url` (Theke: nur `counter`, Kiosk: nur `kiosk`).

## Tests

- SQL: `supabase/tests/kiosk/run.sh` (Rechte, Koppeln, Bremsen, Lesen, „An der Kasse bezahlen“ ohne Küche und HelloCash,
  Annehmen gesperrt, Kassieren mit Küchenbon und Beleg, Nur-Getränke, Storno, Solo je Kiosk, Bestellung nur nach genau dem
  bestätigten Betrag und nur einmal, Bon-Link ohne Kundendaten, Bremse je Kiosk, Trennen, ruhender Betrieb; K-05b: „Karte“ an
  der Theke nur mit bestätigter Zahlung am Solo der Theke über genau den Betrag, einmal gebunden, offen bei Ablehnung/Abbruch,
  manuell nur ohne bereites Solo; K-05c: dasselbe für Online-Bestellungen mit Karte, Online-Bar und Telefon-Karte manuell).
- `apps/admin/tests/kiosk-counter-card.test.mjs`: „Karte“ an der Theke in jsdom (Betrag aufs Solo, Buchung erst nach
  Bestätigung, abgelehnt, „Zahlung abbrechen“, unklar, anderer Betrag, Wiederaufnahme ohne zweiten Checkout, manuell ohne Solo)
  und „Karte kassiert“ in Bestellungen (Kiosk und Online mit Karte; Telefon-Karte und Online-Bar manuell:
  `apps/admin/tests/cash-ask-on-complete.test.mjs`).
- `apps/admin/tests/kiosk.test.mjs`: Regeln (Noch da? nach 2 Minuten, Danke 60 Sekunden, Zahlungsantworten), Worker (eigenes Solo, Betrag der
  Datenbank, Buchung erst nach Bestätigung, Abbrechen, Solo koppeln nur im Admin), Küchen-Host (Seite, Manifest, nur die drei
  Zahl-Routen), die Kacheln eines Schritts (`kioskTileGrid`: vier pro Reihe, alles passt, nie Scrollen), die Seite in jsdom (Koppeln, Start, Kategorie-Sprung bleibt markiert bis das Scrollen steht, Produktdialog mit Soße, der Dialog des Shops beim Menü mit Fortschritt, Teilen, Pflichtwahl, Zurück und Übersicht, Menü-Karte und Kopf des Shops (Banner, Preis mit Ersparnis, Beschreibung), Allergenzeile nur zur Anzeige, Warenkorb mit Bild, − Anzahl +, Entfernen und Summe, An der Kasse, Karte mit QR-Code, abgelehnt, ohne
  Solo, Noch da?, getrennt), schneller Start (Kopien je Kopplung, höchstens 7 Tage, Startbildschirm und Produkte vor der
  Antwort der Datenbank, die frische Antwort ersetzt sie, „Einen Moment“ nur beim ersten Start, Trennen löscht die Kopien), Theke-Leiste (auch unklare und nicht gebuchte Kartenzahlungen), Admin-Seite und der Build (`kiosk.html` ohne Admin, Küchen-App und supabase-js).
- `packages/integrations/tests/hellocash-receipts.test.mjs`: „Kiosk Nr. …“.
- Keine echten SumUp- oder HelloCash-Aufrufe, nur synthetische Daten.

## Offen

- Ein offene „An der Kasse“-Bestellung nach einer Frist automatisch stornieren (heute: Storno an der Theke).
- Allergene/Zusatzstoffe am Produkt selbst im Kiosk anzeigen (der Shop zeigt sie; der Kiosk zeigt sie bisher nur unter den Optionen und prüft sonst nur, dass sie hinterlegt sind).
