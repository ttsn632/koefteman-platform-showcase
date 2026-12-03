# Kundendisplay

Stand: 30.11.2026. Auftrag des Inhabers: „wir brauchen ein bildschirm, was anzeigt, wenn wir das menü tippen wo der kunde
es mitverfolgen kann“. Ein kleines iPad (Safari) steht Richtung Kunde und zeigt live, was an der Theke getippt wird.
Seit 29.11.2026 (Inhaber: „können wir beim kundendisplay auch direkt qr code scannen lassen, nachdem er bestellt hat“,
„bon … als qr code“, „fertig bestätigen lassen und wenn der kunde nichts macht direkt auf default springen … etwa 1 minute“)
zeigt „Danke“ den **digitalen Bon als QR-Code** (unten „Digitaler Bon“). Seit 30.11.2026 (Inhaber: „kundendisplay bitte
in weiß aber akzente in beige und blende unsere flyer ein einfach, also aktionen Menüs etc. und der kunde soll auch selbst
wischen können“) ist das Display **weiß mit beigen Akzenten**, und die Werbefläche ist eine **Diashow der Flyer**, die der
Kunde auch selbst wischen kann (unten „Flyer und Werbefläche“). Seit 30.11.2026 (Inhaber: „können wir es so machen,
dass der user jeden step live mitschaut und nicht das produkt erst sieht wenn wir es ins warenkorb legen?“) zeigt das
Display das Produkt oder Menü schon **während** es an der Theke zusammengestellt wird (unten „Live mitschauen“).

## Was das Display zeigt

| Zustand der Theke | Display |
|---|---|
| Warenkorb leer, kein Verkauf gerade gebucht | Werbefläche: **Diashow der Flyer** (alle 8 Sekunden der nächste; wischen oder auf einen Punkt tippen, siehe „Flyer und Werbefläche“) |
| Produkt oder Menü in der Theke geöffnet („Jetzt“) | oben **„Wird zusammengestellt“** mit Bild, Name, Grundpreis, jeder Auswahl so weit (mit Aufpreis) und dem Preis so weit; darunter der Warenkorb; statt „Summe“ die **Zwischensumme** mit dem Produkt (siehe „Live mitschauen“) |
| Positionen im Warenkorb („Jetzt“) | Positionen mit Menge, Zutaten/Soße (wie in der Theke unter dem Namen), Einzelpreis (ab 2 Stück „je …“), Zeilenpreis; **Summe groß**, Pfand als Hinweis |
| „Karte“ geöffnet | dazu rot: **„Bitte am Kartenterminal zahlen“** |
| „Bar“ geöffnet | dazu: „Bitte bar bezahlen“ |
| Verkauf gebucht | **„Danke! Deine Nr. …“** (Bestellnummer) mit dem **QR-Code des digitalen Bons** („Dein Bon“) und, wenn der Betrieb einen hat, einem zweiten QR-Code (Köfteman bis zum Teilnahmeschluss 05.12.2026, 17 Uhr: „Konto anlegen & Gewinnspiel-Lose sichern“ → `/gewinnspiel`), darunter **„Fertig“**. Zurück zur Werbefläche: sofort mit „Fertig“ (nur auf diesem iPad), sobald an der Theke der nächste Verkauf beginnt (erste Position im Warenkorb, auch „Telefon · später“), sonst nach **60 Sekunden** |
| „Telefon · später“ | Werbefläche: eine Telefonbestellung wird nicht gezeigt |

Querformat: Liste links, Summe rechts; Hochformat: Liste oben, Summe unten.

**Farben** (seit 30.11.2026, `apps/admin/src/customer-display.css`, Werte aus `apps/admin/src/ui/tokens.css`): weißer
Grund; Akzent ist das Papier-Beige der Werbemittel (`--color-paper`, #fbf1dc): Kopfzeile und Summenfeld im Warenkorb,
die Karten der Diashow, die Punkte, die Kopplung und die Karten der QR-Codes (jeder Code auf eigener weißer Fläche). Das
Logo-Rot (#d92423) nur, wo die Marke es nutzt: Mengen, Menüpreis im roten Kreis, Titel „Gewinnspiel“, „Deine Nr.“ und
„Bitte am Kartenterminal zahlen“. Schrift Inter wie im Admin und auf den Werbemitteln, Text in Tinte (`--color-text`).
Browserleiste weiß (`theme-color`, Manifest).

**Nie auf dem Display:** Name, Telefon, Adresse und Hinweis der Bestellung sowie der Hinweis einer Position (Freitext).
Die Theke schickt nur Positionen, Preise, Summe, Phase und Abholnummer, bei „Danke“ zusätzlich die Id des Verkaufs für
den Bon-Link (`displayStateFromCounter` in `apps/admin/src/customerDisplayModel.ts`); die Datenbank bereinigt jeden Stand
noch einmal (`customer_display_clean_state`): andere Felder (auch die Id) werden verworfen, Texte gekürzt (Name 80,
Zutat 120 Zeichen), höchstens 60 Positionen; danach fügt sie den Bon-Link selbst hinzu.

Die Text-Hinweise der früheren Werbefläche (`customer_display_settings.hints`, Köfteman: „20 % mit KOEFTE20“,
„Gewinnspiel“, „Neu bei uns“) zeigt das Display seit 30.11.2026 nicht mehr: Ihr Inhalt war fest eingetragen und nicht
an eine laufende Aktion gebunden (das „Gewinnspiel“ stünde auch nach dem Teilnahmeschluss da). Die Werbefläche zeigt
jetzt die Flyer bzw. den Rückfall aus echten Daten. Die Spalte bleibt unverändert in der Datenbank.

## Live mitschauen

Migration `supabase/migrations/202611302300_customer_display_live_building.sql` (setzt `202611281301` und `202611291431`
voraus). Sobald an der Theke ein Produkt oder Menü geöffnet wird, steht es auf dem Display oben als **„Wird
zusammengestellt · <Schritt>“** (z. B. „· Soße“): Bild (das Kachelbild der Theke, nur aus den öffentlichen Buckets
`product-images` oder `menu-banners`, Ordner des eigenen Betriebs), Name, Grundpreis, darunter jede Auswahl so weit
(Zutaten, Soße, bei einem Menü jeder Bestandteil mit seinem Aufpreis und eingerückt dessen eigene Zutaten/Soße; gleiche
zusammen, „2× Extra Käse +1,00 €“) und rechts der Preis so weit (wie im Titel des Theke-Dialogs). Ein Menü, dessen
Preis die Summe seiner Produkte ist (abzüglich Prozent oder Betrag, `pricingMode` `sum_minus_*`), hat keinen Grundpreis:
dort steht kein Grundpreis, jeder gewählte Bestandteil zeigt seinen eigenen Einzelpreis („Köfte im Brot 8,90 €“, ohne
„+“), Aufpreise seiner Zutaten/Soße wie gewohnt mit „+“, und der Rabatt des Menüs steht als eigene Zeile („Menü-Rabatt
−1,45 €“), sodass die Zeilen genau den Preis ergeben. Menüs mit festem Preis bleiben wie oben. Die Summe heißt dann
**„Zwischensumme“** und enthält Warenkorb plus dieses Produkt **samt seinem Pfand** (gleich gerechnet wie beim
Hinzufügen, `counterLineDeposit`: eigenes Pfand und das der Produkte seiner Optionen bzw. Menü-Bestandteile); „inkl. …
Pfand“ zählt es mit. Beim Hinzufügen ändern sich Summe und Pfand-Hinweis daher nicht. Der Warenkorb bleibt darunter
sichtbar. **Hinzufügen**: das Produkt steht als Position in der Liste, der Block verschwindet; **Abbrechen**: der
Block verschwindet (leerer Warenkorb: zurück zur Werbefläche). Ein geöffnetes Produkt beendet „Danke“ sofort (der nächste Verkauf beginnt). „Telefon · später“
zeigt weiterhin nichts.

**Nie im Block:** der Hinweis für die Küche aus dem Dialog, Name, Telefon oder sonst etwas über den Kunden. Der Block
enthält nur Katalogdaten (`displayBuilding` in `apps/admin/src/customerDisplayDraft.ts`); die Datenbank bereinigt ihn
(`customer_display_clean_building`): nur `kind`, `productId` (UUID), `name` (80), `image` (`bucket` + `path`), `baseCents`,
`priceCents`, `depositCents` (nur wenn positiv), `noBase` (nur `true`), `step` (60) und höchstens 40 `choices` (`group` 60,
`text` 120, `cents`, auch negativ für den Menü-Rabatt, `sub`); andere Felder werden verworfen,
ein Bild aus einem fremden Ordner fällt weg. Nur bei `cart`, `card` und `cash`, nie bei „Danke“ oder idle.

**Senden** (`publishQueue` in `customerDisplayDraft.ts`): jede Änderung wartet 200 ms auf den nächsten Tipp (schnelle
Tipps werden ein Aufruf), aber nie länger als 800 ms nach der ersten ungesendeten Änderung; immer nur ein Aufruf
gleichzeitig (eine Änderung währenddessen geht danach, so überholt nie ein älterer Stand einen neueren), und der letzte
Stand geht immer raus (Öffnen, jede Auswahl, Hinzufügen, Abbrechen). Das Display liest weiter jede Sekunde.

**Ältere Stände:** Ohne die Migration verwirft die Datenbank den Block, und ein Display ohne diese Version ignoriert ihn
(ein leerer Warenkorb mit Block kommt dort als Werbefläche an); der Warenkorb funktioniert in beiden Fällen wie bisher.

## Flyer und Werbefläche

Migration `supabase/migrations/202611301201_customer_display_flyers.sql` (setzt `202611281301` und `202611291431`
voraus).

**Im Admin:** Marketing → **Kundendisplay** (Inhaber und Admins; `apps/admin/src/CustomerDisplayFlyers.tsx`,
`apps/admin/src/flyerApi.ts`). „Flyer hochladen“ (auch mehrere auf einmal): JPG, PNG oder WebP (auch Handyfotos), im
Hoch- oder Querformat, so wie das iPad steht (z. B. 2048 × 1536 px quer). Bis 5 MB und 2732 px lange Seite (größtes
iPad) wird die Datei unverändert gespeichert, größere Bilder werden vorher verkleinert (WebP, sonst JPEG). Je Flyer:
**Titel** (nur im Admin und als Bildbeschreibung; startet mit dem Dateinamen), **Anzeigen** an/aus, **Erster Tag** und
**Letzter Tag** (beide optional, jeweils einschließlich, Zeitzone des Betriebs), **Reihenfolge** (Pfeile nach vorne/
hinten), **Löschen** (mit Rückfrage). Die Liste zeigt je Flyer, ob er heute läuft („Wird angezeigt“, „Ausgeschaltet“,
„Ab …“, „Abgelaufen (bis …)“), Format und Größe. Höchstens **30 Flyer** je Betrieb. Jede Änderung speichert sofort;
das Display holt die Flyer alle 5 Minuten (und beim Start), eine Änderung erscheint also nach spätestens 5 Minuten.

**Auf dem Display** (Werbefläche, `apps/admin/src/CustomerDisplay.tsx`, Regeln in `customerDisplayModel.ts`):

- Es laufen die Flyer, die **an** sind und heute in ihren Tagen liegen, in ihrer Reihenfolge, jeder ganz zu sehen (auf
  Weiß eingepasst, egal ob Hoch- oder Querformat).
- **Alle 8 Sekunden** der nächste, nach dem letzten wieder der erste. Unten ein Punkt je Flyer (auf beigem Band).
- **Wischen**: nach links der nächste, nach rechts der vorige (rundherum); ein kurzes (unter 40 px) oder eher senkrechtes
  Wischen zählt nicht. Ein Tipp auf einen Punkt springt dorthin. Danach bleibt der Flyer **15 Sekunden** stehen, dann
  geht es von selbst im 8-Sekunden-Takt weiter.
- Beginnt an der Theke ein Verkauf, zeigt das Display **sofort** den Warenkorb (auch mitten in der Pause nach dem
  Wischen). Nach „Danke“ geht die Diashow **dort weiter, wo sie stand**.

**Rückfall, solange kein Flyer läuft** (keine hochgeladen, alle aus oder außerhalb ihrer Tage), nur aus öffentlichen
Shop-Daten: zuerst Logo und Name des Betriebs (auf Beige), dann die **Menüs des Shops** (wie `get_storefront_menus_v1`:
verfügbar, nicht ausverkauft, mit Angebot; höchstens 12) mit Shop-Foto des Menüs (sonst dem Banner der Menükarte;
ganz gezeigt, nicht beschnitten, daneben das Beige der Karte, damit Titel und Preis eines Banners sichtbar bleiben) und
dem **Shop-Preis** im roten Kreis, zuletzt ein **Gewinnspiel-Hinweis nur solange das Gewinnspiel des Betriebs wirklich
läuft** (Betrieb in `raffle_auto_entry_tenants` und vor `student_raffle_closes_at()`, also Köfteman bis 05.12.2026,
17:00 Uhr): „Gewinnspiel“, der Text des zweiten QR-Codes (`signup_label`) und „Teilnahmeschluss 05.12., 17:00 Uhr“, dazu
der QR-Code zu `signup_url`, solange dieser gilt. Ein „Freunde werben“-Flyer kommt **nie** von selbst (kein Rückfall
aus dem Empfehlungsprogramm); will der Inhaber einen, lädt er ihn als Flyer hoch. Ohne die Migration (oder offline beim
Start) zeigt die Werbefläche nur Logo und Name.

**Speicherung.** Tabelle `customer_display_flyers` (`tenant_id`, `path`, `width`, `height`, `title` bis 80 Zeichen,
`sort_order`, `is_active`, `active_from`, `active_until`, `created_by`, Zeitstempel; eine Prüfung lässt nur Dateien im
Ordner des eigenen Betriebs zu, letzter Tag nicht vor dem ersten). Bilder im Storage-Bucket
**`customer-display-flyers`**, öffentlich wie `product-images` und `menu-banners` (ein Flyer ist Werbung für Gäste; das
Display hat keine Sitzung und lädt ihn als normales Bild `/storage/v1/object/public/customer-display-flyers/<Pfad>`),
nur JPEG, PNG, WebP bis 5 MB, Pfad `<tenant_id>/<uuid>.<jpg|png|webp>` (nicht zu erraten; jeder Upload eine neue
Datei, nichts wird überschrieben).

**Zugriff.** Lesen der Tabelle: jedes Mitglied des Betriebs (RLS `customer_display_flyers_member_select`), nie ein
anderer Betrieb, nie `anon`. Schreiben nur über die RPCs, nur **Inhaber und Admins eines aktiven Betriebs**
(`tenant_manager_role`), jede Änderung im Audit-Log (`customer_display.flyer_added`, `.flyer_changed`,
`.flyers_reordered`, `.flyer_deleted`; Kanal `admin_ui`, `api` oder `ai`). Storage-Policies: Mitglieder listen den
eigenen Ordner, Inhaber/Admins laden hoch (höchstens 60 Dateien im Ordner) und löschen Dateien, die kein Flyer
verwendet. Das Display liest nur über sein Token.

**Schnittstellen** (Admin, API und KI nutzen dieselben):

| Vorgang | Schnittstelle | Wer |
|---|---|---|
| Flyer lesen | `customer_display_flyers` (`select … where tenant_id = …`) | jedes Mitglied |
| Bild hochladen | Storage `POST /storage/v1/object/customer-display-flyers/<tenant_id>/<uuid>.<ext>` ohne Überschreiben | Inhaber/Admin |
| Flyer anlegen | `rpc/add_customer_display_flyer_v1(p_tenant_id, p_path, p_width, p_height, p_title, p_source)` → Flyer; als letzter, an, ohne Tage; dieselbe Datei noch einmal gibt den Flyer zurück | Inhaber/Admin |
| Titel, an/aus, Tage | `rpc/update_customer_display_flyer_v1(p_tenant_id, p_flyer_id, p_title, p_is_active, p_active_from, p_active_until, p_source)` | Inhaber/Admin |
| Reihenfolge | `rpc/reorder_customer_display_flyers_v1(p_tenant_id, p_flyer_ids, p_source)`: alle Flyer des Betriebs genau einmal | Inhaber/Admin |
| Löschen | `rpc/delete_customer_display_flyer_v1(p_tenant_id, p_flyer_id, p_source)` → `{id, bucket, path}`, danach die Datei im Storage löschen | Inhaber/Admin |
| Was das Display zeigt | `rpc/get_customer_display_slides_v1(p_token)` → `{flyers, menus, raffle}` | das gekoppelte Display (anon, Token) |

Fehler: `42501` ohne Berechtigung oder bei ruhendem Betrieb, `P0002` für einen Flyer, der nicht zum Betrieb gehört,
`22023` für eine fehlende, fremde, zu große oder falsche Datei, einen 31. Flyer, einen letzten Tag vor dem ersten oder
eine unvollständige Reihenfolge.

## Digitaler Bon

Migration `supabase/migrations/202611291431_customer_display_receipt_qr.sql`. Der **Papierbon bleibt** unverändert
(Belegausgabepflicht: Druck wie bisher, auf Wunsch „Nochmal drucken“); der QR-Code ist zusätzlich.

**Ablauf.** Nach „Bar bezahlt“/„Karte bezahlt“ schickt die Theke mit „Danke“ die Id des Verkaufs. Die Datenbank
(`publish_customer_display_v1`) prüft: Theken-Verkauf (`channel = counter`) dieses Betriebs, bezahlt, nicht storniert,
höchstens 15 Minuten alt, dieselbe Nummer wie auf dem Display. Dann erzeugt sie einen Schlüssel und legt dem Display den
Link `https://<Shop-Domain des Betriebs>/beleg#<Schlüssel>` in den Stand; die Id selbst bekommt das Display nie. Einen
Link, den ein Browser mitschickt, verwirft die Bereinigung. Dasselbe „Danke“ noch einmal behält denselben Link; höchstens
5 Links je Bestellung. Ohne Shop-Domain (`tenants.domain`), mit ausgeschaltetem QR-Code oder bei einer anderen
Bestellung zeigt „Danke“ nur die Nummer.

**Der Schlüssel** besteht aus 24 Zufallsbytes (192 Bit, base64url, 32 Zeichen) und ist weder die Bestellnummer noch die
Bestell-Id noch daraus abgeleitet. Gespeichert wird nur sein SHA-256 (`order_digital_receipts`, für die Data-API-Rollen
geschlossen). Er steht im **Fragment** der Adresse (`#…`): Browser schicken ihn an keinen Server, er steht in keinem
Cloudflare-Log und in keinem Referer.

**Die Seite** `/beleg` (jeder Shop-Host; `apps/ordering/beleg.html`, `src/belegMain.tsx`, `src/DigitalReceiptPage.tsx`,
`src/digitalReceipt.ts`) ist ein eigener leichter Einstieg ohne Shop-Code, supabase-js, Consent-Banner oder Pixel. Sie
fragt einmal `get_digital_receipt_v1(token)` mit dem Anon-Key (ohne Sitzung, ohne Cookie) und zeigt: Betrieb mit Adresse,
Bestellnummer, Datum und Uhrzeit, Positionen mit Menge, Optionen/Menü-Bestandteilen, Einzel- und Zeilenpreis, Pfand,
Liefergebühr/Rabatt (falls vorhanden), Summe, MwSt. je Satz (Netto, Steuer, Brutto; `order_vat_breakdown`), Zahlart; ist
der HelloCash-Beleg gebucht, dessen Belegnummer, „Testbeleg“ im Testmodus, den Link auf den HelloCash-Beleg (solange
nicht storniert) und die TSE-Daten. Eine stornierte Bestellung steht als „storniert“ da. Der Worker liefert die Seite mit
`X-Robots-Tag: noindex, nofollow, noarchive`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store` und
`X-Frame-Options: DENY`; die Seite trägt dazu `<meta name="robots" content="noindex">`.

**Datenschutz.** Auf Display und Seite stehen **keine Kundendaten**: kein Name (auch nicht „Theke“/„Telefon“ als
Bestellname), keine Telefonnummer, Adresse, E-Mail, kein Hinweis der Bestellung oder einer Position, keine Kunden- oder
Konto-Id. Wer den Link hat, sieht den Bon; Daten über die Person stehen darin nicht. Der Abruf ist gebremst wie andere
öffentliche RPCs: 60 Abrufe in 10 Minuten und 400 in 24 Stunden je Anschluss (`cf-connecting-ip`), 5000 in 10 Minuten
plattformweit (`rate_limit_rules`, Aktion `digital_receipt_view`); gezählt wird jeder Abruf, gespeichert wird die Adresse
nur als HMAC im Zähler. Der QR-Code wird auf dem iPad selbst gezeichnet (Bibliothek `uqr`), der Link geht an keinen
Bild-Dienst.

**Ablauf der Gültigkeit (Aufbewahrung).** Ein Link gilt **90 Tage** ab dem Verkauf (Standard, je Betrieb
`customer_display_settings.receipt_days`, 1–365). Danach zeigt die Seite „Diesen Bon gibt es nicht (mehr)“, und die
Zeile wird gelöscht (in Stapeln bei jedem neuen Bon). Die Buchhaltungsdaten (Bestellung, HelloCash-Beleg, Z-Bericht)
betrifft das nicht; ihre Aufbewahrung bleibt wie bisher. Der Inhaber kann die Frist ändern; heute per Datenbank.

**Einstellungen je Betrieb** (`customer_display_settings`): `receipt_qr` (Bon-QR an, Standard an), `receipt_days`
(Standard 90), `signup_url`/`signup_label`/`signup_until` (zweiter QR-Code, nur `https://`, bis zu diesem Zeitpunkt).
Köfteman startet mit `https://<Domain>/gewinnspiel`, „Konto anlegen & Gewinnspiel-Lose sichern“, bis 05.12.2026 17:00.
Andere Betriebe ohne zweiten QR-Code.

## Einrichten (einmal je iPad)

1. Theke öffnen (`kueche.koefteman.example`, Reiter Theke, oder Admin → Theke) und oben **„Kundendisplay“** tippen. Es erscheint ein
   6-stelliger Code (10 Minuten gültig, einmal verwendbar) und die Adresse der Display-Seite.
2. Auf dem Kunden-iPad in Safari **`kueche.koefteman.example/kundendisplay`** öffnen, den Code eingeben, „Koppeln“.
3. Teilen → **„Zum Home-Bildschirm“**, dann vom Home-Bildschirm starten: Vollbild ohne Browserleiste. Das iPad unter
   Einstellungen → Bildschirm & Helligkeit → Automatische Sperre auf „Nie“ stellen (die Seite hält den Bildschirm wach,
   wo Safari das erlaubt), für einen festen Betrieb zusätzlich „Geführter Zugriff“.

Auf dem iPad gibt es **keine Anmeldung** und kein Personalkonto. Es behält nur sein Display-Token (im Speicher der
Seite). „Displays trennen“ in der Theke beendet alle Displays dieser Theke sofort; sie fragen dann wieder nach einem
Code. Ein gekoppeltes Display gehört zu **einer Theke** (dem Gerät, auf dem der Code erzeugt wurde, und dessen Browser)
und einem Betrieb.

Der **Selbstbedienungs-Kiosk** (`docs/KIOSK.md`) zeigt auf seinem Startbildschirm dieselben Flyer (dieselbe Funktion
`display_slides_of_tenant`) und nach einer Kartenzahlung denselben digitalen Bon als QR-Code (`order_digital_receipt_url`,
seit `202611301802`; `customer_display_receipt_url` ruft sie für Theken-Verkäufe auf, unverändert nur Kanal `counter`).

## Technik

- **Migration** `supabase/migrations/202611281301_customer_display.sql`: Tabellen `customer_display_pairings`,
  `customer_displays` (nur der SHA-256 des Tokens), `customer_display_states` (ein Stand je Theke),
  `customer_display_settings`; alle für `anon` und `authenticated` geschlossen, nur über diese RPCs:
  - `create_customer_display_pairing_v1(tenant, counter_key)`: Code erzeugen. Nur Theke-Rollen eines aktiven Betriebs
    (`tenant_desk_role`: Inhaber, Admin, Service, Kasse, Küche). Ein offener Code je Theke; auditiert
    (`customer_display.pairing_created`).
  - `publish_customer_display_v1(tenant, counter_key, state)`: Stand der Theke (bereinigt, höchstens 64 KB); gleiche
    Rollen; Antwort: Zahl der gekoppelten Displays.
  - `revoke_customer_displays_v1(tenant, counter_key)`: alle Displays dieser Theke trennen; auditiert
    (`customer_display.revoked`).
  - `claim_customer_display_v1(code)` (anon): Code → Token. Bremse: 10 Versuche in 10 Min. und 40 in 24 Std. je Anschluss
    (`cf-connecting-ip`, wie `order_create`), 300 in 10 Min. plattformweit (`rate_limit_rules`, Aktion
    `customer_display_pair`). Falscher, benutzter oder abgelaufener Code: „stimmt nicht“.
  - `get_customer_display_v1(token)` (anon): Betrieb (Id, Name), Hinweise (seit 30.11.2026 nicht mehr angezeigt), Stand
    und dessen Alter, der zweite QR-Code (`signup`, oder `null`), `demoMode` (Vorführ-Modus an: das Display zeigt
    unten links „Vorführ-Modus“; Kundendaten zeigt es nie, `docs/VORFUEHRMODUS.md`). Unbekanntes oder
    getrenntes Token und ruhender Betrieb: `null`. Ein Stand, der 30 Minuten nicht erneuert wurde, gilt als leer (die
    Theke sendet ihn bei offenem Verkauf alle 5 Minuten neu).
  - `get_digital_receipt_v1(token)` (anon, `202611291431`): der digitale Bon (siehe „Digitaler Bon“);
    `{ok:false, reason:'not_found'}` für unbekannte, abgelaufene Schlüssel und ruhende Betriebe, `rate_limited` mit
    `retryAfterSeconds` nach zu vielen Abrufen.
  - `get_customer_display_slides_v1(token)` (anon, `202611301201`): die Flyer von heute oder der Rückfall (siehe
    „Flyer und Werbefläche“); unbekanntes oder getrenntes Token und ruhender Betrieb: `null`.
  Das Display kann nichts schreiben: kein Tabellenrecht, und kein RPC nimmt ein Display-Token zum Schreiben. „Fertig“
  beendet „Danke“ nur auf dem iPad selbst.
- **Theke** (`apps/admin/src/useCustomerDisplay.ts`, ein Aufruf in `Counter.tsx`; Knopf und Code-Dialog in
  `CustomerDisplayButton.tsx`): sendet jeden geänderten Stand nach 200 ms (höchstens 800 ms Verzug, ein Aufruf gleichzeitig;
  `publishQueue`), mit dem gerade geöffneten Produkt (siehe „Live mitschauen“). Der Theke-Schlüssel (`counter_key`) ist eine
  zufällige Id je Browser und Betrieb (`localStorage`). Ohne die Migration oder offline arbeitet die Theke wie bisher.
- **Display-Seite** (`apps/admin/kundendisplay.html`, `src/customerDisplayMain.tsx`, `src/CustomerDisplay.tsx`,
  `src/customer-display.css`): eigener kleiner Einstieg ohne Admin, Küchen-App, Theke und supabase-js. Fragt jede Sekunde
  `get_customer_display_v1` direkt bei Supabase ab (nur `apikey`, keine Sitzung); bei einem Fehler alle 4 Sekunden mit
  dem Hinweis „Verbindung wird wiederhergestellt …“. Die Supabase-Adresse darf wie beim Supabase-Client die
  Projekt-URL oder die REST-URL (`…supabase.co/rest/v1/`) sein (`@koefteman/database/supabase-url`). Das Logo ist das
  Restaurant-Icon (`/icons/icon-512.png?tenant=…`, `docs/MANDANTEN_ICON.md`). Die Diashow fragt
  `get_customer_display_slides_v1` beim Start und alle 5 Minuten; Bilder nur aus den öffentlichen Buckets
  `customer-display-flyers`, `product-images` und `menu-banners` mit einem Pfad `<tenant_id>/<Datei>`, alles andere
  verwirft die Seite (`parseDisplaySlides`).
- **Worker** (`apps/admin/src/kitchenHost.ts`): auf dem Küchen-Host zusätzlich `GET /kundendisplay` (die Seite, mit
  denselben Schutz-Headern wie die Küchenseite) und `GET /kundendisplay.webmanifest` (Vollbild, jede Ausrichtung; auch
  auf dem Admin-Host). Keine neue API-Route: Kopplung und Lesen laufen über Supabase.

Tests: `supabase/tests/customer_display/run.sh` (Rechte, Rollen, Code, Bremse, Bereinigung ohne Kundendaten, Trennen,
Mandanten; `03_receipt_checks.sql`: Bon-Link nur für einen frischen bezahlten Theken-Verkauf des Betriebs, nie vom Browser,
Schlüssel zufällig und nur als Hash, Seite ohne Kundendaten, HelloCash-Daten, Ablauf, Bremse, zweiter QR-Code;
`04_flyer_checks.sql`: Flyer nur durch Inhaber/Admins, nur eigene Dateien und eigener Ordner, Mandantentrennung in RLS
und auf dem Display, an/aus und Tage, Reihenfolge, Löschen, Rückfall mit Shop-Menüs und -Preis, Gewinnspiel nur solange
es läuft, nie ein Empfehlungs-Flyer, keine Kundendaten; `05_live_building_checks.sql`: Block bereinigt und begrenzt, Bild
nur aus dem eigenen öffentlichen Ordner, nur bei Warenkorb/Karte/Bar, Pfand und Summen-Menü, keine Kundendaten),
`apps/admin/tests/customer-display.test.mjs` (Theke sendet nie Name/Telefon/Hinweis, Telefonbestellung nicht,
Display-Bildschirme, Kopplung, Küchen-Host, Build ohne Admin-Code; QR-Codes lesen sich zurück zum Link, 60 Sekunden,
„Fertig“, nächster Verkauf sofort; Diashow: Reihenfolge und Takt, Wischen links/rechts und Punkte, Pause nach dem Wischen
und danach weiter, Warenkorb sofort und danach weiter an derselben Stelle, Rückfall ohne Empfehlungs-Flyer, Datenbank
ohne Migration), `apps/admin/tests/customer-display-flyers.test.mjs` (Admin-Seite: Hochladen in den eigenen Ordner,
an/aus, Tage, Reihenfolge, Löschen mit Rückfrage, höchstens 30, Personal ändert nichts),
`apps/admin/tests/customer-display-live.test.mjs` (Block für Produkt und Menü mit Aufpreisen, Bild nur als Storage-Objekt,
Senden: schnelle Tipps gebündelt, ein Aufruf gleichzeitig, letzter Stand immer; Theke: Öffnen, jede Auswahl, Hinzufügen,
Abbrechen, nie der Küchenhinweis, Pfand ohne Sprung beim Hinzufügen; Summen-Menü ohne Grundpreis mit Einzelpreisen und
Rabatt; Display: Block oben, Zwischensumme mit Pfand, ohne Block wie bisher),
`apps/ordering/tests/digital-receipt.test.mjs` (Schlüssel nur aus dem Fragment, ein
Anon-Abruf ohne Sitzung, Seite ohne Kundendaten, Worker-Header, eigener Einstieg). Nur synthetische Daten.

## Offen

- Bon-QR, Frist und zweiten QR-Code im Admin einstellen (heute per Datenbank, `customer_display_settings`).
- Flyer per Ziehen sortieren (heute Pfeile nach vorne/hinten) und je Ausrichtung des iPads eigene Flyer (heute wird
  jeder Flyer eingepasst gezeigt).
- Echtzeit per Push statt Abfrage jede Sekunde (Supabase Realtime braucht eine Sitzung, die das Display bewusst nicht hat).
