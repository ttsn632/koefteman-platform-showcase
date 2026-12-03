# HelloCash anbinden (Kasse)

Stand: 13.11.2026 (Z-Bericht jeden Morgen als Beleg an Lexware). Betriebsanleitung für Inhaber und Plattform. Hier stehen keine Geheimnisse.

HelloCash ist ein **Integrationsmodul** auf dem branchenneutralen Kern der Plattform (Integrations-Outbox, `docs/INTEGRATION_OUTBOX.md`; Kassenbelege `docs/BELEGE_KASSE.md`). Gebaut sind die Schritte 1 bis 3:

1. **Verbindung**: Das Restaurant trägt den API-Token seiner HelloCash-Kasse im Admin ein. Der Admin prüft ihn bei HelloCash und legt ihn sicher ab.
2. **Artikel**: HelloCash-Artikel einlesen und Online-Produkte zuordnen, einzeln oder **alles auf einmal** (automatisch verknüpfen nach Artikelnummer/EAN, fehlende Kategorien und Artikel in HelloCash anlegen). Danach gehen Änderungen an Online-Artikeln automatisch an HelloCash, und ein regelmäßiger **Abgleich** liest HelloCash und zeigt, wie weit beide auf demselben Stand sind. Änderungen, die jemand direkt in HelloCash macht, werden erkannt und nie stillschweigend überschrieben.

3. **Belege**: Jede Online-Bestellung wird ein von der HelloCash-TSE signierter Beleg (online bezahlt beim Zahlungseingang, Bar geparkt beim Annehmen und kassiert bei der Übergabe), Stornos werden storniert. Aus, bis das Restaurant „Belege an HelloCash“ einschaltet; die Plattform lässt bis zur Freigabe nur Testbelege durch (siehe „Belege“).

4. **Z-Bericht**: Jeden Morgen ab 6 Uhr liest der Admin die Tagesabschlüsse (Z-Bon) der Kasse seit dem letzten und legt jeden als Beleg „Z-Bericht Nr. …“ in **Belege** ab; von dort geht er ohne Prüf-Klick an Lexware (siehe „Z-Bericht (Schritt 4)“ und `docs/BELEGE.md` „Z-Berichte aus HelloCash“).

Noch **nicht** enthalten: Bestand, Monatsbericht und Exporte (spätere Schritte). Belege für Theken-/Telefon-Bestellungen (`docs/THEKE.md`) nutzen dieselbe Park-/Kassier-Logik mit Belegtext „Theke Nr. …“ / „Telefon-Bestellung Nr. …“ und Parkname „Theke Nr. …“ / „Telefon Nr. …“ und der fortlaufenden Bestellnummer (`docs/ORDER_NUMBERS.md`). Papier-Autodruck am Bondrucker: `docs/THEKE.md` (zuerst Epson-Netzwerkdrucker, `docs/EPSON_NETZDRUCK.md`; PassPRNT als Rückfall nur mit offenem Tablet). Beide drucken dieselbe bereits gebuchte Invoice, nie einen zweiten Beleg. Steuerfragen (Menü mit Getränk, Liefergebühr, Barzahlung und TSE) klärt die Steuerberatung, bevor Belege live gehen.

Grundregel: **Unser Admin bestimmt die Online-Artikel** und schickt Änderungen an HelloCash. Artikel, die nur an der Kasse oder in der Küche vorkommen, bleiben allein in HelloCash; der Admin fasst sie nie an.

## Was das Restaurant braucht

- HelloCash im Tarif **Premium** oder **Gastro** (die API gibt es nur dort; Gratis und Medium haben keine).
- Eine Rolle **Inhaber** oder **Admin** im Restaurant-Admin.
- Für Belege: eine aktive TSE in HelloCash und die Kasse beim Finanzamt gemeldet, ein Mitarbeiter „Online-Shop“. Für Schritt 1 und 2 noch nicht nötig.

## In HelloCash vorbereiten (Schritt für Schritt)

1. **Tarif prüfen**: Im Backoffice unter Abo/Tarif muss **Premium** oder **Gastro** stehen.
2. **Steuersätze prüfen**: 7 % und 19 % müssen aktiv sein. Fehlt ein Satz, den Online-Produkte nutzen, zeigt der Admin nach dem Einlesen einen Hinweis; solche Artikel lassen sich nicht übertragen.
3. **Artikelnummern pflegen** (empfohlen): Wo möglich bei den HelloCash-Artikeln dieselbe Artikelnummer eintragen wie die SKU im Admin (Sortiment → Produkt → „SKU / Artikelnummer“). Dann schlägt der Admin die Zuordnung fast überall von selbst vor. Sonst helfen EAN und Name.
4. **Vorher klären**: Ist schon ein anderes Programm per API mit HelloCash verbunden? Ein **neuer Token ersetzt den alten**; die andere Verbindung bricht dann ab.
5. **Token erzeugen**: Einstellungen → Allgemein → **helloCash API** → Token erzeugen mit genau diesen Berechtigungen (Scopes). Sie decken auch die späteren Schritte ab, damit später kein neuer Token nötig ist:
   `company:read`, `articles:read`, `articles:write`, `article_categories:read`, `article_categories:write`, `tax_rates:read`, `payment_methods:read`, `payment_methods:write`, `employees:read`, `invoices:read`, `invoices:write`, `parked_invoices:read`, `parked_invoices:write`, `reports:read`.
   Optional `exports:read` für einen späteren DSFinV-K-Download aus dem Admin.
   Für Schritt 1 und 2 werden davon genutzt: `company:read`, `articles:read`, `articles:write`, `article_categories:read`, `article_categories:write`, `tax_rates:read`.
   Für Belege (Schritt 3): `invoices:read`, `invoices:write` (Belege buchen, stornieren, unklare suchen), `parked_invoices:read`, `parked_invoices:write` (Bar/Karte parken, kassieren, verwerfen), `payment_methods:read`, `payment_methods:write` (Zahlungsarten „Stripe (online)“, „PayPal (online)“ und „Karte“ prüfen und anlegen) und `employees:read` (Mitarbeiter „Online-Shop“ als Kassierer und zum Verwerfen).
   Für den Z-Bericht (Schritt 4): `reports:read` (Tagesabschlüsse lesen). Fehlt die Berechtigung, steht das in Belege → Einstellungen („Dem HelloCash-Token fehlt die Berechtigung reports:read“); dann einen neuen Token mit allen Berechtigungen oben erzeugen und hier eintragen (er ersetzt den alten).
6. **Den Token nirgends hinschicken**, nicht per E-Mail, nicht in einen Chat. Nur selbst in die HelloCash-Karte im Admin einfügen.

## Im Admin verbinden (Integrationen → HelloCash)

Unter **Integrationen** stehen nur die Karten. Ein Klick auf eine Karte öffnet die eigene Seite der Integration; ihr Seitenkopf führt mit „← Integrationen“ zurück zu den Karten; unter den Karten wird nichts angezeigt (gleich für Stripe, PayPal und HelloCash). Die HelloCash-Karte zeigt den Stand („46 von 50 Produkten abgeglichen · verglichen …“). Die HelloCash-Seite hat als Unterstrich-Tabs die Bereiche **Abgleich** (Stand und „Alles auf einmal“), **Artikel** (einzeln zuordnen und entscheiden; der Tab zeigt die Zahl der Abweichungen), **Belege**, **Verlauf** (Übertragungen und Historie) und **Verbindung**.

1. Admin → **Integrationen** → Karte **HelloCash** → **Einrichten** (Bereich **Verbindung**).
2. Token in das Feld **API-Token** einfügen → **Prüfen und speichern**.

Beim Prüfen fragt der Admin-Worker HelloCash, ohne etwas zu ändern:
- `GET /company`: Nimmt HelloCash den Token an, und zu welcher Firma gehört er?
- je eine kleine Leseanfrage an Artikel, Kategorien und Steuersätze: Fehlt dem Token eine Lese-Berechtigung, zeigt der Admin das als Hinweis „Berechtigungen fehlen“. Schreib-Berechtigungen lassen sich nicht prüfen, ohne etwas zu ändern; fehlt `articles:write`, sagt das die erste Übertragung (mit genau diesem Scope im Text).

Nur wenn HelloCash den Token annimmt, wird gespeichert. Danach steht dort „Verbunden“ mit dem Namen und der ID der HelloCash-Firma. Der Token wird **nie wieder angezeigt**; zum Ersetzen einfach einen neuen eintragen und speichern. Eine HelloCash-Firma kann nur mit einem Restaurant verbunden sein.

- **Verbindung prüfen** testet den hinterlegten Token erneut (auch einen, den HelloCash zwischendurch abgelehnt hat).
- **Trennen** löscht den Token. Verknüpfungen und offene Übertragungen bleiben und warten, bis wieder verbunden wird.
- Ein Token einer **anderen** HelloCash-Firma beginnt von vorn: Verknüpfungen, eingelesene Daten und offene Übertragungen der bisherigen Firma werden entfernt (die Artikel-IDs gelten dort nicht).

Typische Meldungen:
- „HelloCash lehnt diesen Token ab“: falsch kopiert, gelöscht oder durch einen neueren Token ersetzt.
- „HelloCash verweigert den Zugriff … oder die API ist im Tarif nicht freigeschaltet“: Tarif ist nicht Premium/Gastro, oder dem Token fehlt die genannte Berechtigung.
- „Diese HelloCash-Firma ist bereits mit einem anderen Betrieb verbunden“: Jedes Restaurant braucht seine eigene HelloCash-Firma.
- „Token abgelehnt“ an der Karte: HelloCash nimmt den hinterlegten Token nicht mehr an (z. B. weil jemand in HelloCash einen neuen erzeugt hat). Alle Übertragungen warten, bis ein neuer Token gespeichert ist.
- „Handlungsbedarf“ an der Karte: Es gibt eine Abweichung oder eine fehlgeschlagene oder wartende Übertragung (siehe „Hinweis in der Übersicht“).

## Testmodus zuerst

Jede neue Verbindung startet im **Testmodus**. Der Admin zeigt den Modus deutlich oben in der HelloCash-Karte („Testmodus“ gelb, „Live-Betrieb“ grün) und lässt ihn dort umschalten (nur Inhaber und Admins; jede Änderung steht im Audit-Protokoll).

- Der Testmodus entscheidet, wie **Belege** gebucht werden: im Testmodus nur als Testbelege (HelloCash `test_mode`). Bar wird im Testmodus nicht geparkt (geparkte Belege kennen keinen Testmodus), der Testbeleg entsteht beim Kassieren.
- **Artikel** kennen in HelloCash keinen Testmodus. Verknüpfte Artikel werden auch im Testmodus in der echten Artikelliste geändert. Deshalb geht nur an HelloCash, was ein Mensch vorher verknüpft hat.
- Live schalten erst, wenn die Belege im Testmodus geprüft sind und die Steuerberatung zugestimmt hat.

## Artikel abgleichen

### Einlesen und zuordnen

1. **Artikel aus HelloCash einlesen**: liest alle Artikel, Kategorien und Steuersätze der Firma (nur lesen, HelloCash ändert sich dabei nicht). Der Stand wird gespeichert; **Neu einlesen** holt ihn erneut.
2. Der Admin schlägt für jedes Online-Produkt einen Artikel vor, in dieser Reihenfolge: **Artikelnummer** (unsere SKU), **EAN** (führende Nullen zählen nicht, wie bei HelloCash), **Name** (ohne Groß-/Kleinschreibung, Umlaute und Satzzeichen). Ein Vorschlag erscheint nur, wenn genau ein Artikel passt; sonst steht dort „Mehrere Treffer“ und du wählst selbst.
3. Für jedes Produkt entscheidest du:
   - **Verknüpfen, unseren Stand übertragen**: Der Artikel bekommt Name, Außer-Haus-Preis, Außer-Haus-Steuersatz und Kategorie aus dem Admin und wird aktiv.
   - **Verknüpfen, HelloCash übernehmen**: Das Produkt im Admin bekommt Name, Außer-Haus-Preis und -Satz aus HelloCash (und die Kategorie, falls die HelloCash-Kategorie verknüpft ist). Nur für Artikel, die in HelloCash aktiv sind; einen inaktiven Artikel mit „unseren Stand übertragen“ verknüpfen, dann wird er wieder aktiv.
   - **In HelloCash anlegen**: für Produkte, die es in HelloCash noch nicht gibt. Der neue Artikel bekommt unseren Namen, unsere Artikelnummer und EAN; Preis und Satz **im Haus** starten gleich wie online. Bitte danach an der Kasse prüfen, ob der Preis im Haus anders sein soll.
   - Nichts tun: Das Produkt bleibt unverknüpft und wird nie übertragen.
4. **Kategorien** werden genauso zugeordnet (HelloCash hat keine Unterkategorien). Hat ein verknüpftes Produkt eine Kategorie ohne Zuordnung, nimmt die Übertragung die eine aktive HelloCash-Kategorie mit genau diesem Namen oder legt sie an, wenn es keine gibt. Gibt es mehrere gleichnamige, wird keine angelegt: Der Artikel wird ohne Kategorie angelegt bzw. seine Kategorie in HelloCash nicht geändert, und die Kategorie bleibt zum **selbst zuordnen**. Eine Kategorie-Zuordnung lässt sich auf eine andere HelloCash-Kategorie ändern, aber nicht lösen (die nächste Übertragung würde sie über den Namen wieder verknüpfen).

Artikel, die keinem Online-Produkt zugeordnet sind, zählt der Admin nur („… bleiben unverändert (Kasse, Küche)“).

### Alles auf einmal (Bereich „Abgleich“)

Für den Start oder wenn viel fehlt, statt Produkt für Produkt. Beide Aktionen laufen als Aufträge einer **Sammelaktion** über die Outbox (`docs/INTEGRATION_OUTBOX.md`): Der Admin zeigt den Fortschritt („12 von 57 erledigt“) und danach pro Eintrag das Ergebnis: **angelegt**, **verknüpft**, **zu entscheiden**, **selbst zuordnen**, **übersprungen** oder **fehlgeschlagen** mit Grund. Solange die Seite offen ist, arbeitet der Admin die Aufträge in kleinen Schritten ab; sonst macht es der regelmäßige Durchlauf (wenn er eingeschaltet ist, siehe „Betrieb“). Bremst HelloCash, wartet die Aktion und macht danach weiter. **Fehlgeschlagene erneut versuchen** startet die fehlgeschlagenen Einträge neu.

- **Einlesen und automatisch verknüpfen**: liest alle Artikel, Kategorien und Steuersätze aus HelloCash (ändert dort nichts). Verknüpft werden ohne Rückfrage nur eindeutige Treffer: eine Kategorie mit genau einer aktiven HelloCash-Kategorie gleichen Namens, ein Produkt mit genau einem freien Artikel gleicher **Artikelnummer** oder **EAN**. Hat der gefundene Artikel dieselben Werte (Name, Außer-Haus-Preis und -Satz, Kategorie, aktiv), ist er sofort abgeglichen. Weichen Werte ab, wird er verknüpft, aber als **zu entscheiden** gehalten (wie eine Abweichung, siehe unten): Nichts wird überschrieben, bis jemand entscheidet. Treffer nur nach Name oder mehrere Treffer bleiben Vorschläge im Bereich **Artikel**.
- **Fehlende in HelloCash anlegen** (mit Rückfrage): legt jede Kategorie und jedes Produkt ohne Verknüpfung in HelloCash an und verknüpft es, die Kategorien zuerst. Vor jedem Artikel schaut der Admin in HelloCash nach: Gibt es dort schon genau einen freien Artikel mit unserer Artikelnummer oder EAN, wird dieser verknüpft (wie oben) statt einen zweiten anzulegen; gibt es einen gleichnamigen oder mehrere, wird nichts angelegt und das Produkt bleibt zum **selbst zuordnen**. Eine Kategorie mit genau einer gleichnamigen aktiven HelloCash-Kategorie wird verknüpft statt doppelt angelegt. Deshalb legt auch eine Wiederholung nach einem Abbruch nie einen Artikel doppelt an. Neue Artikel bekommen Name, Artikelnummer, EAN, Außer-Haus-Preis und -Satz; Preis und Satz im Haus starten wie online (bitte an der Kasse prüfen). Artikel kennen in HelloCash keinen Testmodus: Sie stehen sofort in der echten Artikelliste.

Wer die Aktion startet, in dessen Namen wird verknüpft (Rolle bei jeder Verknüpfung erneut geprüft, Audit-Eintrag `integration.bulk_started` und je Verknüpfung `integration.mapping_linked`). Verliert die Person die Rolle, stoppen die restlichen Einträge mit diesem Grund.

### Immer auf demselben Stand

- Jede Änderung an einem verknüpften Produkt geht wie bisher sofort als Auftrag an HelloCash.
- Zusätzlich liest der regelmäßige Durchlauf alle **15 Minuten** den ganzen HelloCash-Katalog jedes Restaurants (**Abgleich**; „Jetzt abgleichen“ sofort): Der eingelesene Stand für die Zuordnung wird erneuert (neue HelloCash-Artikel erscheinen als Vorschläge). Ein verknüpfter Artikel, den es in HelloCash nicht mehr gibt (fehlt in der Liste und HelloCash antwortet 404), wird als **Fehler** „Den verknüpften Artikel gibt es in HelloCash nicht mehr.“ markiert. Hat sich Name oder Status in HelloCash geändert, wird der Artikel ganz gelesen und nach der Abweichungs-Regel geprüft. Ein Produkt, dessen aktueller Stand nie bei HelloCash angekommen ist, bekommt einen Übertragungs-Auftrag (der Admin ist der Master; die Übertragung prüft vorher HelloCash und überschreibt nie eine Änderung von dort). Nicht, solange ein Auftrag offen ist, fehlgeschlagen ist oder nach der letzten Produktänderung verworfen wurde.
- Schlägt der Abgleich fehl (HelloCash nicht erreichbar, fehlende Lese-Berechtigung), wird der Versuch mit Zeit und kurzem Fehlercode gespeichert; das Restaurant ist erst nach 15 Minuten wieder dran und drängt die anderen nicht zurück. „Zuletzt mit HelloCash verglichen“ zeigt weiter den letzten erfolgreichen Abgleich.
- Preis, Satz und Kategorie stehen nicht in der HelloCash-Liste; sie prüft weiter der Durchlauf Artikel für Artikel (jeder höchstens alle 15 Minuten).
- Der Abgleich ändert in HelloCash nichts. Er schreibt nur dann einen Eintrag in den Verlauf, wenn er etwas gefunden oder übertragen hat.

Der Bereich **Abgleich** zeigt den Stand: **Abgeglichen** (von allen verknüpften Produkten), **Wird übertragen**, **Abweichungen**, **Fehler**, **Nicht verknüpft** (Produkte und Kategorien), dazu wann zuletzt mit HelloCash verglichen und übertragen wurde. Jedes verknüpfte Produkt zählt genau einmal (Abweichung vor Fehler vor ausstehend vor abgeglichen). Ist der regelmäßige Durchlauf serverseitig aus, sagt der Admin das.

### Was übertragen wird

| Im Admin | In HelloCash | Hinweis |
|---|---|---|
| Name | `name` | höchstens 150 Zeichen |
| Bruttopreis (online) | Außer-Haus-Preis (`take_away_gross_selling_price` mit `take_away_net_selling_price`, „Außer-Haus-Preis abweichend“ an) | Online-Bestellungen sind immer außer Haus (Abholung oder Lieferung) |
| MwSt. | Außer-Haus-Steuersatz (`take_away_tax_rate`) | der Satz muss in HelloCash aktiv sein |
| Kategorie | Artikelkategorie | über die Kategorie-Zuordnung |
| Produkt vorhanden | Status aktiv | ein gelöschtes Produkt setzt den Artikel auf **inaktiv** (nie gelöscht) |

Nicht übertragen: Preis und Steuersatz **im Haus** (gehören der Kasse; nur beim Anlegen setzt der Admin sie gleich wie online, weil HelloCash sie dort verlangt), Bestand, Bilder, Beschreibung, Allergene, Optionen. „Ausverkauft“ (Verfügbarkeit im Shop) ist nicht „inaktiv“ und wird nicht übertragen. Ein Produkt **„Bald verfügbar“** (`docs/OPTION_RULES.md`, Migration `202611032001_product_coming_soon.sql`) wird bis zu seinem Tag als **inaktiv** übertragen (auch beim Anlegen), damit die Kasse es nicht vorher verkauft; Umschalten oder ein neuer Tag legen einen Auftrag an. Die Übertragung (oder das Anlegen), die den Artikel deshalb auf inaktiv setzt, merkt sich am Link den Stand, den sie hinterlassen hat (`comingSoonInactive`). Ab dem Tag (oder nach dem Ausschalten) legt der Abgleich den Auftrag an, und der Artikel wird **ohne Klick** wieder aktiv, solange HelloCash genau diesen Stand noch hält (gleiches `updated_at`, gleiche Werte). Wurde der Artikel seitdem an der Kasse geändert, oder war er schon vorher dort inaktiv, gilt die Reaktivierungs-Sperre wie immer (Migration `202611030101`): die Übertragung wartet als Abweichung auf „Unseren Stand übertragen“ eines Inhabers oder Admins. Eine spätere eigene Übertragung ohne „Bald verfügbar“ oder eine Abweichung löscht die Markierung. Im Shop und an der Theke ist das Produkt ab dem Tag ohne Klick bestellbar. Ein **archiviertes** Produkt (Sortiment → Produkte, `docs/USTA_SORTIMENT.md`, Migration `202611030401_usta_menu_draft.sql`) gilt wie ein ausgeblendetes: Archivieren überträgt nichts, eine spätere Übertragung (z. B. ein geänderter Name) lässt den Status des Artikels, wie er ist, und setzt einen inaktiven Artikel nie wieder aktiv; „Fehlende in HelloCash anlegen“ legt für ein archiviertes Produkt keinen Artikel an. Netto-Preise rechnet HelloCash selbst aus Brutto und Satz (vier Nachkommastellen). Der Admin schickt sie trotzdem mit, genau so berechnet: HelloCash verlangt beim Anlegen den Netto-Preis im Haus und, solange „Außer-Haus-Preis abweichend“ an ist, auch den Netto-Preis außer Haus (sonst lehnt HelloCash mit `take_away_required` ab). Ein Netto-Preis, der mehr als 0,01 abweicht, wird abgelehnt.

Übertragen wird, sobald ein verknüpftes Produkt gespeichert wird: Das Speichern legt in derselben Datenbank-Transaktion einen Auftrag an und wartet nie auf HelloCash. Der Admin stößt die Übertragung direkt danach an; sonst läuft sie mit dem nächsten Durchlauf (alle 5 Minuten). Mehrere Änderungen kurz hintereinander werden zu einem Auftrag, der den aktuellen Stand schickt, und es gehen nur die Felder raus, die sich wirklich unterscheiden.

### Menüs

Ein Menü (Sortiment → Menüs / Combos, `docs/MENUES.md`) ist ein eigener HelloCash-Artikel wie jedes Produkt (Kapitänsentscheidung M1): Name, Menüpreis als Außer-Haus-Preis, Kategorie (am besten „Menüs“) und als Satz der Satz des Hauptgerichts. Der Satz ist nur nominell, denn ein Artikel hat in HelloCash genau einen Satz, ein Menü mit Getränk aber zwei. Beim Anlegen (einzeln oder „Fehlende anlegen“) bekommt der Menü-Artikel „Bestand nicht führen“ (`stock_status = 2`); der Bestand gehört den Produkten im Menü. Im Bereich **Artikel** steht unter einem Menü „Menü: eigener Artikel ohne Bestand“.

Auf dem Beleg steht das Menü als Kopfzeile zu 0,00 € (mit dem Menü-Artikel), darunter die gewählten Produkte mit ihrem Anteil am Menüpreis und ihrem eigenen Satz (`docs/BELEGE_KASSE.md` „Belegzeilen“). Den Menü-Artikel bitte nicht direkt an der HelloCash-Kasse verkaufen (eine Zeile mit einem Satz wäre bei einem Getränk zu 19 % steuerlich falsch).

**Löschen eines verknüpften Produkts** setzt den HelloCash-Artikel auf inaktiv; die Rückfrage beim Löschen sagt das. Soll der Artikel an der Kasse aktiv bleiben, vorher unter Integrationen → HelloCash **Verknüpfung lösen**.

### Abweichungen (Änderungen direkt in HelloCash, abweichende Werte beim Verknüpfen)

Vor jeder Übertragung liest der Admin den Artikel. Zusätzlich prüft der Durchlauf verknüpfte Artikel, an denen eine Weile nichts übertragen wurde (jeder höchstens alle 15 Minuten; **Alle Artikel prüfen** sofort). Läuft währenddessen eine Übertragung für denselben Artikel, zählt das Ergebnis der Prüfung nicht (die Übertragung hat den neueren Stand); Übertragungen eines Artikels laufen nie gleichzeitig. Hat sich `updated_at` geändert und weicht eines unserer Felder (Name, Außer-Haus-Preis, -Satz, Kategorie, Status) von unserem letzten Stand ab, ist das eine **Abweichung**:

- Es wird **nichts überschrieben**. Der Auftrag wartet („Wartet auf Entscheidung“), die Zeile im Abgleich wird rot und zeigt „Unser Stand“ neben „HelloCash“.
- **Unseren Stand übertragen**: überschreibt die Änderung in HelloCash.
- **HelloCash-Stand übernehmen**: übernimmt Name, Preis, Satz und (verknüpfte) Kategorie ins Produkt. Nicht möglich, wenn der Artikel in HelloCash inaktiv gesetzt wurde: dann entweder wieder aktiv übertragen oder die Verknüpfung lösen.
- Änderungen, die nur Felder der Kasse betreffen (Bestand, Preis im Haus), sind keine Abweichung.
- **In HelloCash inaktiv wird nie automatisch wieder aktiv** (Migration `202611030101`): Ist der Artikel in HelloCash inaktiv, schreibt keine Übertragung „aktiv“ zurück, auch wenn unser letzter Stand den inaktiven Status schon kennt (z. B. eine Änderung ohne neues `updated_at`). Die Übertragung wartet als Abweichung („In HelloCash inaktiv: Der Artikel wird nicht automatisch wieder aktiviert.“) und schreibt nichts, auch keine anderen Felder. Wieder aktiv wird der Artikel nur durch eine ausdrückliche Entscheidung von Inhaber oder Admin: **Unseren Stand übertragen** auf dieser einzelnen Abweichung („Alle: unseren Stand übertragen“ lässt in HelloCash ausgeschaltete Artikel aus) oder **Verknüpfen, unseren Stand übertragen** mit einem inaktiven Artikel. Die Entscheidung gilt für genau diesen Stand (`reactivate` an der Verknüpfung, protokolliert in `integration.deviation_resolved`); die nächste Übertragung verbraucht sie, eine neue Änderung in HelloCash verlangt eine neue Entscheidung. Einzige Ausnahme: ein Artikel, den unsere Übertragung für „Bald verfügbar“ auf inaktiv gesetzt hat und den HelloCash seitdem nicht geändert hat, wird ab dem Tag ohne Klick wieder aktiv (Migration `202611032001`, siehe oben). „Nicht im Shop“ bleibt in HelloCash aktiv (unverändert).
- Beim automatischen Verknüpfen gefundene abweichende Werte erscheinen genauso („Beim Verknüpfen gefunden“) und werden genauso entschieden.
- **Alle: unseren Stand übertragen** bzw. **Alle: HelloCash übernehmen** (Bereich „Abgleich“) entscheidet alle offenen Abweichungen auf einmal mit denselben Regeln, lässt aber in beiden Richtungen Artikel aus, die in HelloCash inaktiv sind: Sie bleiben offen und werden gezählt („n Artikel sind in HelloCash ausgeschaltet und wurden nicht wieder aktiviert - einzeln prüfen“). Wieder aktivieren bleibt eine Entscheidung je Produkt.

### Übertragung und Verlauf

Die Karte „Übertragung und Verlauf“ zeigt, was wartet, was auf eine Entscheidung wartet und was fehlgeschlagen ist, und die letzten Einträge der Sync-Historie.

- Vorübergehende Fehler (HelloCash nicht erreichbar, Zeitüberschreitung) werden automatisch wiederholt: nach 30 Sekunden, 2, 8 und 32 Minuten, dann bis zu alle 6 Stunden, höchstens 8 Versuche. Nach dem letzten Versuch heißt es nicht mehr „Es wird automatisch erneut versucht“, sondern „Übertragung abgebrochen. Bitte erneut versuchen.“
- Bremst HelloCash (`429` mit `Retry-After`), wartet der Admin genau so lange, ohne den Versuch zu zählen, und schickt in diesem Durchlauf nichts mehr für dieses Restaurant.
- Dauerhafte Fehler stoppen mit einer Erklärung: fehlende Berechtigung (mit Scope), von HelloCash abgelehnter Wert (z. B. EAN schon vergeben, Steuersatz fehlt), Artikel in HelloCash gelöscht. Lehnt HelloCash einen Wert ab, nennt der Admin den Grund auf Deutsch und die betroffenen Felder („Ungültiger Wert bei EAN“) und hängt den Code von HelloCash für den Support an, z. B. „(tax_rate_not_found)“. Das Produkt zeigt dann im Abgleich „Fehler“ mit dieser Erklärung (auch nach dem letzten automatischen Versuch). **Erneut versuchen** startet den Auftrag neu, **Verwerfen** schließt ihn. Der fehlgeschlagene Auftrag schließt sich von selbst und zählt nicht mehr als Hinweis, sobald eine spätere Übertragung desselben Produkts gelingt, das Produkt gelöscht oder die Verknüpfung gelöst wird oder das Produkt mit „HelloCash übernehmen“ neu verknüpft wird. Bei einer neuen Verknüpfung mit „unseren Stand übertragen“ schließt er sich erst, wenn diese Übertragung gelingt.
- **Jetzt übertragen** (Bereich „Verlauf“) bearbeitet die wartenden Aufträge sofort, **Jetzt abgleichen** (Bereich „Abgleich“) vergleicht dazu den ganzen Katalog.

### Hinweis in der Übersicht

Inhaber und Admins sehen in der Übersicht unter **Jetzt zu tun** den Eintrag **HelloCash prüfen**, solange etwas einen Menschen braucht: ein abgelehnter Token, Abweichungen, fehlgeschlagene Übertragungen, Übertragungen, die auf eine Entscheidung warten, nicht gebuchte und zu prüfende Belege (z. B. „1 Abweichung · 1 Beleg nicht gebucht“). Beleg-Aufträge zählen dabei nicht als Übertragungen; ihr Beleg sagt, was fehlt. Der Eintrag öffnet die HelloCash-Einstellungen; die Karte unter Integrationen zeigt dann „Handlungsbedarf“ (oder „Token abgelehnt“). Bestellungen laufen davon unabhängig weiter.

## Belege (Schritt 3)

Regeln, Zeilen und Anzeige stehen in `docs/BELEGE_KASSE.md`; hier, was HelloCash betrifft.

**In HelloCash vorbereiten:** TSE aktiv (sonst lehnt HelloCash jeden Beleg mit „keine TSE aktiv“ ab, `451 tse_required`; nichts wird gebucht, „Nicht gebuchte erneut buchen“ holt es nach), Steuersätze 7 % und 19 % aktiv, ein Mitarbeiter **„Online-Shop“** (Kassierer der Online- und Theken-Belege, nötig zum Verwerfen geparkter Belege), der Token mit den Beleg-Berechtigungen oben. Die Zahlungsarten „Stripe (online)“, „PayPal (online)“ und „Karte“ (Typ „Sonstige“) legt der Admin beim ersten Beleg selbst an; „Bar“ ist eingebaut.

**Einschalten:** Integrationen → HelloCash → **Belege** → „Belege an HelloCash“ (Inhaber, Admin). Der Bereich zeigt, was die Plattform durchlässt (der strengere Wert aus Plattform-Schranke in der Datenbank und `HELLOCASH_RECEIPTS`: aus, nur Test, live), die letzten Belege und was zu prüfen ist. Solange die Schranke einen Beleg nicht durchlässt, entsteht keiner, und nach dem Öffnen wird nichts nachgebucht: Belege gibt es nur für Bestellungen ab dann (`docs/BELEGE_KASSE.md` „Schalter“). Ein neuer Token ändert den Schalter nicht.

**Was an HelloCash geht:**

| Fall | Anfrage |
|---|---|
| online bezahlt, oder Bar/Karte ohne Parken | `POST /invoices` mit `items` (Brutto-Preis je Einheit, Satz, `article_id` verknüpfter Produkte; bei Rabatt zusätzlich `discount_unit` `absolute` und `discount_value`, `docs/BELEGE_KASSE.md` „Belegzeilen“), `payment_method`, `text` „Online-Bestellung Nr. 47“ (Theke/Telefon: Belegtext mit Bestellnummer, `docs/BELEGE_KASSE.md`), `test_mode`, `output_format: digital` (Link und QR-Code), `cashier_id` des „Online-Shop“ |
| Bar/Karte angenommen (live) | `POST /parked-invoices` mit Namen „Online Nr. 47“ (Theke/Telefon: Parkname mit Bestellnummer) und denselben Zeilen |
| Bar/Karte kassiert | `POST /parked-invoices/{id}/checkout` mit „Bar“ bzw. „Karte“ |
| Storno | `POST /invoices/{id}/cancellation` (Auszahlung mit der Zahlungsart des Belegs) bzw. `POST /parked-invoices/{id}/discard` |
| unklare Anfrage | `GET /invoices?from&to&status=all` (Tage um den Versuch), dann `GET /invoices/{id}` für Kandidaten mit gleichem Betrag; `GET /parked-invoices` |

Pfand (`docs/PFAND.md`) geht als freie Position „Pfand“ zu 19 % ohne `article_id` mit (wie die Liefergebühr); ein eigener Pfand-Artikel in HelloCash ist nicht nötig. Gespeichert werden Belegnummer, ID, digitaler Link, QR-Code, TSE-Daten und die Steuer je Satz. Bucht HelloCash einen anderen Betrag als die Bestellung (z. B. wenn `price` doch netto gelesen würde) oder einen Live-Beleg statt eines Testbelegs, steht der Beleg als „Gebucht, prüfen“ im Admin.

**Grenzen:** `GET /invoices` zeigt nur Belege des Modus, in dem die Kasse gerade läuft. Unklare Testbelege findet die Suche deshalb unter Umständen nicht; dann entscheidet ein Mensch (nie automatisch neu gebucht). Den digitalen Link gibt es nur in der Antwort der Buchung; ein später gefundener Beleg hat keinen Link (HelloCash-Backoffice kann ihn teilen).

## Z-Bericht (Schritt 4)

Inhaber, 13.11.2026: Der Tagesabschluss soll an Lexware, „damit wir wissen wieviel geld wir haben“. HelloCash gibt den Tagesabschluss (Z-Bon) über die API nur als Daten heraus, nicht als PDF; der Admin baut daraus ein eigenes PDF.

- **Abruf**: Der Cron des Admin-Workers fragt ab 6:00 Uhr (Berlin) einmal je Betrieb und Tag `GET /reports/daily-reports?from=…&to=…` (seit dem Tag des zuletzt abgelegten Abschlusses, beim ersten Mal seit gestern) und für jeden neuen Abschluss `GET /reports/daily-reports/{Nummer}`. Nur lesen, Scope `reports:read`. Läuft unabhängig von `INTEGRATION_SYNC_ENABLED` und vom Testmodus (der Tagesabschluss ist immer der echte der Kasse); eine Kasse im Demo-Modus hat keine (`demo_mode_not_supported`).
- **Ohne Mitarbeiterdaten**: Die API liefert im Tagesabschluss auch die Umsätze je Mitarbeiter, wer den Abschluss gemacht hat, das Kassenbuch und die einzelnen Artikel. Der Client (`getDailyReport`) übernimmt davon nichts; im PDF und im Beleg stehen nur Umsatz, Stornos, Umsatzsteuer je Satz, Zahlarten und Belegnummern.
- **Einmal je Abschluss**: erkannt an der HelloCash-Id des Abschlusses (die Nummer zählt je Kasse und kann sich nach einem Zurücksetzen wiederholen). Ein Abschluss, dessen Nummer inzwischen einem neueren gehört, lässt sich nicht mehr abrufen und wird übersprungen, ebenso einer, dessen eigene Daten fehlerhaft sind oder der sich nicht ablegen lässt (Log mit Id und Code, Hinweis in Belege → Einstellungen); die folgenden gehen trotzdem durch. Eine abgeschnittene oder unlesbare Antwort beendet den Lauf dagegen (erneuter Versuch eine Stunde später).
- **Fehler**: Lehnt HelloCash den Token ab oder fehlt `reports:read`, steht der Grund in Belege → Einstellungen und es wird am nächsten Morgen erneut versucht; ist HelloCash nicht erreichbar, eine Stunde später. Log `event: "cron_job"`, `job: "z_reports"` (nie Token oder Inhalte).
- Alles Weitere (Beleg, Senden an Lexware, ohne Lexware-Adresse): `docs/BELEGE.md` „Z-Berichte aus HelloCash“.

## Betrieb (Plattform)

### Vor dem Merge: Migrationen

Die Migrationen `supabase/migrations/202610201401_integration_outbox.sql`, `supabase/migrations/202610201402_hellocash_connection_articles.sql`, `supabase/migrations/202610201801_hellocash_bulk_reconcile.sql` (Sammelaktionen und Abgleich: Tabelle `integration_batches`, Spalte `integration_jobs.batch_id`, `link_hellocash_article_v1` mit Richtung `review`), `supabase/migrations/202610231401_order_receipts.sql` (Belege: Tabelle `order_receipts`, Trigger auf `orders`, Beleg-RPCs; `hellocash_attention_v1` und `hellocash_sync_status_v1` zählen Beleg-Aufträge nicht mehr als Übertragungen, `get_public_order_confirmation_v1` liefert `receipt`; Plattform-Schranke `platform_receipt_settings`; `claim_integration_jobs_v1` bekommt `p_kinds`; `save_hellocash_connection_v1` behält die bisherige Konfiguration) und `supabase/migrations/202610281001_receipt_line_discounts.sql` (Beleg-Auftragskontext mit `discountCents` je Bestellzeile für Rabatte, `docs/BELEGE_KASSE.md`) wendet der Betreiber **vor dem Merge** an (Reihenfolge wie im Dateinamen, Release-Runbook `docs/security/DEV-002-RELEASE-RUNBOOK.md`). Jede neue Tabelle und Funktion hat ausdrückliche `GRANT`/`REVOKE` (ab 30.10.2026 vergibt Supabase keine Standardrechte mehr). Die Migrationen sind rein additiv bis auf zwei Verschärfungen: `product_external_mappings` ist für API-Rollen nur noch lesbar (geschrieben wird über die neuen RPCs), und `save_tenant_integration_v1` lässt zusätzlich `hellocash` zu.

### Cron am Admin-Worker

Der Admin-Worker hat jetzt einen Cron-Trigger alle 5 Minuten (`apps/admin/wrangler.jsonc`, auch in Staging): Er gleicht bis zu 3 Restaurants ab, deren Katalog seit 15 Minuten nicht verglichen wurde, bearbeitet bis zu 25 fällige Aufträge (auch die der Sammelaktionen) und prüft bis zu 20 Artikel. Er tut nur etwas, wenn das **Secret** `INTEGRATION_SYNC_ENABLED` genau `true` ist:

```
cd apps/admin && npx wrangler secret put INTEGRATION_SYNC_ENABLED   # Wert: true
```

Für Staging dasselbe mit `--env staging`. Der Z-Bericht (Schritt 4) läuft unabhängig von diesem Secret im selben Cron (ab 6:00 Uhr Berlin, einmal je Betrieb und Tag; Migration `supabase/migrations/202611131401_hellocash_z_reports.sql`, `docs/BELEGE.md`). Belege entstehen nur, soweit die **Plattform-Schranke** in der Datenbank es erlaubt (`set_platform_receipt_gate_v1`, Standard `off`), und der Durchlauf bucht sie nur, soweit zusätzlich das **Secret** `HELLOCASH_RECEIPTS` es erlaubt (`test` oder `live`, sonst keine; `docs/BELEGE_KASSE.md` „Schalter“). Was das Secret nicht erlaubt, wird übersprungen und nie nachgebucht; deshalb Schranke und Secret gemeinsam umstellen. Jeder Durchlauf schreibt eine Log-Zeile `event: "cron_job"`, `job: "integration_sync"` mit `outcome` (`ok`/`failed`) und `count` (bearbeitete Aufträge); ein fehlgeschlagener Abgleich eines Restaurants zusätzlich `job: "integration_reconcile"`, `outcome: "failed"` mit `tenantId` und Fehlercode (scheitert dabei das Speichern des Versuchs oder der Token-Ablehnung, zusätzlich `outcome: "attempt_not_recorded"` bzw. `"token_rejection_not_recorded"` mit `reason`; der Durchlauf läuft trotzdem weiter); nie Token oder Inhalte. Ohne das Secret laufen Übertragungen nur über „Jetzt übertragen“, „Jetzt abgleichen“, solange eine Sammelaktion auf der offenen Seite läuft, und direkt nach dem Speichern eines verknüpften Produkts; der Admin weist auf der HelloCash-Seite darauf hin.

## Für API und KI

Dieselben Endpunkte des Admin-Workers wie die Oberfläche, mit dem Supabase-Token (`Authorization: Bearer <JWT>`), `tenantId` und `source` `admin_ui`, `api` oder `ai`. Verbindung, Katalog und Sync: Inhaber/Admin. Beleg-Sofortlauf und Bondruck-URL: zusätzlich Personal, Kasse und Küche (siehe Zeilen; Rolle Kasse: `docs/KASSE.md`). Andere Rollen bekommen `403`, bevor HelloCash oder eine RPC gefragt wird.

| Endpunkt | Inhalt |
|---|---|
| `POST /api/hellocash/status` | `{status, connected, companyId, companyName, testMode, verifiedAt, missingScopes, lastError, attention: {tokenRejected, failedJobs, heldJobs, deviations, failedReceipts, unclearReceipts}, sync, background, receiptsEnabled, receiptGate}`. `sync` wie `hellocash_sync_status_v1`, `background`: läuft der regelmäßige Durchlauf. Nie der Token. |
| `POST /api/hellocash/connect` `{token, testMode?}` | prüft und speichert den Token |
| `POST /api/hellocash/check` | prüft den hinterlegten Token erneut |
| `POST /api/hellocash/disconnect` | löscht den Token |
| `POST /api/hellocash/import` | liest Artikel, Kategorien, Steuersätze ein (nur lesen) und antwortet wie `catalog` |
| `POST /api/hellocash/catalog` | Abgleich-Ansicht: Produkte mit Verknüpfung oder Vorschlag, Kategorien, eingelesene Artikel, `counterOnlyCount`, `missingTaxRates` |
| `POST /api/hellocash/link` `{productId, externalId, direction: 'push'\|'pull'}` | verknüpft (`pull` nur von einem aktiven Artikel, sonst `400 article_inactive`) |
| `POST /api/hellocash/create` `{productId}` | legt den Artikel in HelloCash an und verknüpft ihn |
| `POST /api/hellocash/unlink` `{productId}` | löst die Verknüpfung |
| `POST /api/hellocash/category` `{categoryId, externalId}` oder `{categoryId, create: true}` | Kategorie verknüpfen (auch neu verknüpfen) oder anlegen |
| `POST /api/hellocash/sync` `{check?: true, limit?: 1..25}` | bis zu `limit` (25) wartende Aufträge jetzt bearbeiten; mit `check` vorher den Katalog abgleichen und alle verknüpften Artikel prüfen. Antwort `{reconcile, jobs, checks}` |
| `POST /api/hellocash/receipts/run` | bis zu 5 fällige Beleg-Aufträge (`receipt.sale`, `receipt.cancel`) des Restaurants sofort bearbeiten (nach Annehmen, Barzahlung, Storno), nie Artikel-Übertragungen oder Abgleich; auch Personal, Kasse und Küche (die Rollen, die annehmen, stornieren oder kassieren), nicht Fahrer. Antwort `{claimed}` |
| `POST /api/hellocash/receipts/print` `{orderId}` | kurzlebige https-URL des schmalen HTML-Bons der bereits gebuchten Invoice für PassPRNT (`docs/THEKE.md`); nie zweiter Checkout, nie digitales Kunden-PDF, nie Token. Inhaber, Admin, Personal, Kasse, Küche. Antwort `{url}`. Ist dem Bon ein Epson-Netzwerkdrucker zugeordnet, fragt die Theke diese URL nur noch im Rückfall (kein Drucker oder nach 15 s nicht gedruckt); sonst holt der Admin-Worker dieselbe Invoice beim Abruf des Druckers (`POST /api/print/sdp`, `docs/EPSON_NETZDRUCK.md`) |
| `GET /api/hellocash/receipts/print-file?t=…` | PassPRNT holt `text/html` ohne Browser-Session; Auth nur über kurzlebiges HMAC-Token `t` (kein Browser-JWT, kein Access-Cookie). Cloudflare Access braucht einen Bypass für diesen Pfad auf `admin.koefteman.example` (gesamte Bypass-Liste: `docs/CLOUDFLARE_DEPLOYMENT.md`). Zieht HelloCash `GET /invoices/{id}` und rendert Header, Positionen, Summen, Zahlung, TSE und QR |
| `POST /api/hellocash/bulk` `{kind: 'link'\|'create'}` | Sammelaktion starten: `link` liest den Katalog ein und verknüpft eindeutige Treffer (Kategorie nach Name, Produkt nach Artikelnummer/EAN), `create` legt alles Fehlende an. Antwort `{batchId, kind, categories, products, linkedCategories, ignored, imported?}`; Fortschritt über `integration_batch_v1` |

Mitglieder-RPCs (Supabase, gleicher Token): `set_hellocash_test_mode_v1(p_tenant_id, p_test_mode, p_source)`, `resolve_hellocash_deviation_v1(p_tenant_id, p_product_id, 'push'|'pull', p_source)`, `resolve_hellocash_deviations_v1(p_tenant_id, 'push'|'pull', p_source)` (alle auf einmal), `retry_integration_job_v1` und `cancel_integration_job_v1(p_tenant_id, p_job_id, p_source)`, `hellocash_attention_v1(p_tenant_id)` (was einen Menschen braucht), `hellocash_sync_status_v1(p_tenant_id)` (Stand: `linked, inSync, pending, failed, deviations, products, categories, unlinkedProducts, unlinkedCategories, openJobs, failedJobs, heldJobs, lastPushAt, reconcile`), `integration_batch_v1(p_tenant_id, 'hellocash', p_batch_id?)` (Fortschritt und Ergebnis der letzten bzw. genannten Sammelaktion). Lesen: `integration_jobs`, `integration_sync_events`, `integration_remote_items`, `integration_batches`, `category_external_mappings` (Inhaber/Admin), `product_external_mappings` (Mitglieder).

Eine KI soll den Token nicht selbst eintragen; er gehört in das Admin-Formular (`docs/SECURITY_INTEGRATIONS.md`, KI-Grenze). Status, Einlesen, Vorschläge, der Abgleich und der Verlauf sind für sie unbedenklich; Verknüpfen, Sammelaktionen und Abweichungen entscheiden bleibt eine bewusste Entscheidung eines Menschen.

## Sicherheit

- Der Token liegt nur in Supabase Vault. `tenant_integration_secrets` hält die Referenz und ist für alle API-Rollen gesperrt; auch Inhaber lesen ihn nicht. Nur der Admin-Worker liest ihn mit der Service-Rolle über `hellocash_token_v1`, um HelloCash zu fragen. Er steht nie in einer Antwort, einem Log, dem Audit-Protokoll oder der Sync-Historie.
- Speichern, Trennen, Verknüpfen, Lösen, Kategorien, Testmodus und Abweichungs-Entscheidungen prüfen die Rolle Inhaber/Admin im Worker **und** in der Datenbank und schreiben `tenant_admin_audit_events` (`integration.credentials_saved`, `integration.credentials_cleared`, `integration.account_bound`, `integration.test_mode_changed`, `integration.mapping_linked`, `integration.mapping_unlinked`, `integration.category_linked`, `integration.deviation_resolved`, `integration.bulk_started`).
- Fehler von HelloCash werden als Code und Feldnamen weitergegeben, nie mit dem Text oder Inhalt der Antwort.
- Nur verknüpfte Artikel werden geändert. Das Einlesen und der Abgleich sind reines Lesen. Artikel werden nur auf ausdrücklichen Klick angelegt (einzeln oder „Fehlende anlegen“). HelloCash kennt keinen Schutz gegen doppeltes Anlegen; deshalb sucht jeder Anlege-Auftrag vorher nach Artikelnummer, EAN und Name.

## Grenzen

- HelloCash hat **keine Webhooks**; Änderungen in HelloCash erkennt der Admin nur beim Lesen (vor jeder Übertragung, im Abgleich alle 15 Minuten und in der Prüfung Artikel für Artikel).
- Das Rate-Limit von HelloCash ist nicht veröffentlicht. Der Admin arbeitet Aufträge nacheinander ab und hält sich an `Retry-After`.
- Die API v2 ist neu. Der Client prüft jede Antwort gegen das dokumentierte Format; Abweichungen gelten als vorübergehender Fehler und erscheinen im Verlauf.

## Dateien und Tests

- Migrationen: `supabase/migrations/202610201401_integration_outbox.sql` (Kern), `supabase/migrations/202610201402_hellocash_connection_articles.sql` (Modul), `supabase/migrations/202610201801_hellocash_bulk_reconcile.sql` (Sammelaktionen, Abgleich), `supabase/migrations/202610222301_product_bundle_admin.sql` (Menüs: `isMenu` in Abgleich und Anlegen), `supabase/migrations/202610231401_order_receipts.sql` (Belege), `supabase/migrations/202610281001_receipt_line_discounts.sql` (Rabatte auf Belegzeilen, `docs/BELEGE_KASSE.md`), `supabase/migrations/202611131401_hellocash_z_reports.sql` (Z-Bericht als Beleg, `docs/BELEGE.md`).
- Paket `packages/integrations`: `src/hellocash.ts` (typisierter Client), `src/hellocashCatalog.ts` (Felder, Vorschläge, Abweichungen, automatische Verknüpfung), `src/hellocashSync.ts` (Aufträge, Sammelaktionen, Prüfung, Abgleich), `src/hellocashReceipts.ts` (Belege), `src/hellocashZReports.ts` (Z-Bericht: wann, welche Abschlüsse), `src/outbox.ts` (Runner). PDF des Z-Berichts: `packages/documents/src/zReport.ts`. Belegzeilen: `packages/orders/src/receipt.ts`.
- Admin: `apps/admin/src/worker.ts` (Endpunkte, Cron), `apps/admin/src/receiptContext.ts`, `apps/admin/src/Integrations.tsx` (Karten und Seite je Integration), `apps/admin/src/HelloCashSettings.tsx`, `apps/admin/src/ReceiptSettings.tsx` (Bereich „Belege“), `apps/admin/src/OrderReceipt.tsx` (Bestelldetail), `apps/admin/src/helloCashModel.ts`, `apps/admin/src/receiptModel.ts`. Bondruck-UI und PassPRNT: `docs/THEKE.md`.
- Tests (HelloCash immer gemockt, kein Netz): `supabase/tests/hellocash/run.sh`, `supabase/tests/order_receipts/run.sh`, `node --test packages/integrations/tests/*.test.mjs packages/documents/tests/z-report.test.mjs packages/orders/tests/receipt.test.mjs apps/admin/tests/hellocash*.test.mjs apps/admin/tests/receipts.test.mjs apps/admin/tests/passprnt.test.mjs apps/admin/tests/theke-print-api.test.mjs apps/admin/tests/theke-print-ui.test.mjs apps/admin/tests/network-print.test.mjs`; Netzwerkdrucker: `supabase/tests/epson_print/run.sh`, `supabase/tests/epson_print_receipts/run.sh`, `supabase/tests/epson_server_print/run.sh`.
