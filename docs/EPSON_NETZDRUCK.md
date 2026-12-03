# Epson-Netzwerkdrucker (Server Direct Print)

Ein Restaurant kann Bons auf einem **Epson TM-m30II-H** im eigenen Netzwerk drucken, ohne iPad, Bluetooth oder PassPRNT. Der Drucker holt seine Druckaufträge alle 5 Sekunden selbst über das Internet beim Admin ab (Epson **Server Direct Print**, kurz SDP). Im Restaurant muss dafür nichts im Router freigegeben werden: Der Drucker fragt nach außen, niemand greift von außen auf ihn zu.

**Stand:** Drucker anlegen, Testdruck, Zuordnung je Bon-Art, Druckwarteschlange und SDP-Endpunkt (Teil 1), der automatische Druck von Theke und Bestellungen (Teil 2) und der Druck der Online-Bons ohne offenes Tablet (Server-Druck). Ist einer Bon-Art ein Netzwerkdrucker zugeordnet, geht der Bon dorthin. Online-Kassenbeleg und Küchenbon legt der Server selbst an, Bestellungen muss dafür nicht offen sein. Ist der Bon 15 Sekunden, nachdem er fällig ist, nicht gedruckt (oder ist kein Drucker zugeordnet), druckt ein **offenes** iPad wie bisher über PassPRNT (mPOP, 58 mm); ohne offenes iPad gibt es keinen Rückfall. Ablauf am iPad: `docs/THEKE.md`.

Migrationen: `supabase/migrations/202610281501_epson_server_direct_print.sql`, `supabase/migrations/202610281701_epson_print_receipts.sql` (Theke und Bestellungen, Rückfall auf PassPRNT), `supabase/migrations/202610291401_epson_server_print.sql` (Server-Druck der Online-Bons). Tests: `supabase/tests/epson_print/run.sh`, `supabase/tests/epson_print_receipts/run.sh` und `supabase/tests/epson_server_print/run.sh` (SQL), `apps/admin/tests/server-direct-print.test.mjs` (Endpunkt), `apps/admin/tests/printers.test.mjs` (Admin), `apps/admin/tests/network-print.test.mjs` und `apps/admin/tests/theke-print-ui.test.mjs` (Theke/Bestellungen), `packages/documents/tests/epos-print.test.mjs` (Bons).

## Welche Drucker

| Gerät | Netzdruck | Hinweis |
|---|---|---|
| **Epson TM-m30II-H** (Aufkleber „Model M362C“) | **ja** | LAN fest eingebaut, WLAN mit Adapter **OT-WL06** (nicht gleichzeitig mit LAN-Kabel). Papier 80 mm (Standard) oder 58 mm. |
| Epson TM-T20 (II, III, X, IV) | **nein** | Hat kein Server Direct Print. Ausnahme: TM-T20II-**i** (TM-Intelligent). Welches Modell es ist, zeigt erst der Aufkleber unten bzw. das Statusblatt (Selbsttest, siehe Schritt 2). Bis dahin bleibt der TM-T20 unberücksichtigt. |

Andere Modelle nimmt der Admin erst an, wenn sie identifiziert und getestet sind.

## Einrichten

### Im Admin (Integrationen → Drucker)

1. Unter **Neuer Drucker** einen Namen eingeben (z. B. „Theke“), Papierbreite **80 mm** lassen, **Drucker anlegen**.
2. Der Admin zeigt **einmalig** die Zugangsdaten an:
   - **URL**: `https://admin.koefteman.example/api/print/sdp` (bzw. die Adresse dieses Admins),
   - **ID**: z. B. `kp1a2b3c4d5e6f`,
   - **Passwort**: 24 Zeichen,
   - **Intervall**: 5 Sekunden.

   Das Passwort wird nur jetzt angezeigt und danach nie wieder (es liegt verschlüsselt im Vault der Datenbank). Geht es verloren: **Neues Passwort** wählen und das neue im Drucker eintragen; das alte gilt dann nicht mehr.

### Am Drucker (einmalig, etwa 10 Minuten)

1. **Netzwerk**: Den Drucker per **LAN-Kabel** an den Router anschließen (empfohlen, am stabilsten). Alternativ den WLAN-Adapter **OT-WL06** einstecken und nach der Epson-Anleitung mit dem WLAN verbinden. Der Drucker braucht Internet (HTTPS nach außen), sonst nichts.
2. **IP-Adresse und Modell prüfen**: Drucker ausschalten, **FEED gedrückt halten und einschalten**, loslassen, sobald er druckt. Das Statusblatt zeigt die **IP-Adresse**, das Modell (**TM-m30II-H**) und die Firmware. Steht dort ein anderes Modell, hier aufhören und melden.
3. **WebConfig öffnen**: Am Computer oder Tablet im selben Netzwerk im Browser `https://<IP-Adresse>` öffnen (Epson WebConfig; die Warnung zum Zertifikat des Druckers bestätigen). Anmelden mit dem Administrator-Passwort des Druckers (ab Werk steht es auf dem Aufkleber bzw. ist die Seriennummer).
4. **Root-Zertifikat aktualisieren**: In WebConfig unter **Netzwerksicherheit → Root-Zertifikat aktualisieren** (bzw. „Root Certificate Update“) ausführen. Ohne aktuelle Root-Zertifikate vertraut der Drucker dem Zertifikat des Admins nicht und fragt still nie ab.
5. **Server Direct Print einrichten**: Unter **TM-Intelligent → Server Direct Print**:
   - Server Direct Print: **Aktivieren**,
   - **ID** und **Passwort** aus dem Admin eintragen,
   - **URL1**: die URL aus dem Admin, URL2 und URL3 leer lassen,
   - **Intervall**: **5** Sekunden,
   - Druckauftrag-Abruf (Print Job Request) aktiv lassen; Statusmeldung (Status Notification) wird nicht gebraucht.
6. **Übernehmen und neu starten** („Send“ bzw. „Apply“, danach „Reset“/Neustart in WebConfig).
7. Im Admin bei dem Drucker **Testdruck** wählen. Nach spätestens einer Minute steht der Drucker auf **Online**, und der Testbon kommt heraus: Name des Restaurants und des Druckers, ein Lineal über die ganze Breite (48 Zeichen bei 80 mm), Umlaute und ein QR-Code.

Kommt kein Testbon: Statusblatt prüfen (hat er eine IP-Adresse?), Root-Zertifikat aktualisiert?, URL, ID und Passwort genau so eingetragen?, Intervall gesetzt? Steht der Drucker im Admin auf „Noch nie verbunden“, erreicht er den Admin nicht oder die Anmeldung stimmt nicht. Ein neues Passwort im Admin und erneut eintragen hilft bei Tippfehlern.

### Welcher Drucker druckt was

Unter **Welcher Drucker druckt was** wird je Bon-Art ein Drucker gewählt. Ein Drucker kann alle drei drucken (Standard bei einem Gerät):

| Bon-Art | Was | Wann |
|---|---|---|
| Theke-Beleg | Kassenbeleg (HelloCash, mit TSE-Daten und QR-Code) einer Theken- oder Telefonbestellung | nach dem Kassieren an der Theke bzw. „Bar-/Kartenzahlung bestätigen“ (von der Theke angelegt) |
| Online-Kassenbeleg | Kassenbeleg einer Online-Bestellung | sobald der HelloCash-Beleg der online bezahlten Bestellung gebucht ist bzw. nach bestätigter Bar-/Kartenzahlung (vom Server angelegt, auch ohne offenes Tablet) |
| Küchenbon | Bon ohne Preise für die Küche, kein Beleg; bei einer Telefon-Lieferung zugleich Fahrer-Bon mit Name, Adresse, Telefon und dem zu kassierenden Betrag (`docs/THEKE.md` „Lieferung am Telefon“) | beim Eingang einer online Bar/Karte-Bestellung oder einer Telefon-Bestellung (vom Server angelegt, auch ohne offenes Tablet) |

Eine online oder Telefon-Bestellung nur mit Getränken (`docs/KITCHEN_DELIVERY_UX.md`, „Nur Getränke“) bekommt am Tablet keinen Küchenbon; der Server-Küchenbon wird für sie noch angelegt, weil der Trigger beim Eingang der Bestellung ihre Positionen noch nicht kennt.

„Kein Netzwerkdrucker (PassPRNT)“ heißt: Dieser Bon druckt wie bisher über PassPRNT, also nur, wenn ein Tablet offen ist.

## Wie es funktioniert

- **Warteschlange** (`print_jobs`): Ein Druckauftrag gehört zu einem Drucker, einer Bon-Art und (außer beim Testdruck) einer Bestellung. Pro Bestellung und Bon-Art gibt es höchstens einen offenen Auftrag, pro Drucker höchstens einen offenen Testdruck; ein zweiter Auftrag gibt den offenen zurück, gedruckt wird nicht doppelt.
- **Server-Druck** (ohne offenes Tablet): Ist der Bon-Art ein Netzwerkdrucker zugeordnet, legt die Datenbank die Online-Bons selbst an (Trigger `orders_queue_server_print`): den **Online-Kassenbeleg**, wenn eine Online-Bestellung bezahlt ist (Stripe/PayPal bezahlt oder Bar-/Kartenzahlung bestätigt) und es ihren HelloCash-Beleg gibt (Belege an HelloCash an); der Drucker holt ihn, sobald der Beleg gebucht ist. Den **Küchenbon**, wenn eine online Bar/Karte-Bestellung oder eine Telefon-Bestellung (an der Theke „Telefon · später“, Migration `202611132101_phone_order_kitchen.sql`) eingeht. Theke-Bestellungen bekommen keinen Küchenbon; ihre und die Kassenbelege der Telefon-Bestellungen legt weiter die Theke an. Ohne zugeordneten Drucker, bei ausgeschalteten Belegen oder stornierter Bestellung entsteht nichts; ein Fehler dabei hält Bestellung und Zahlung nie auf. Audit: `print_job.enqueued` mit `requestedBy: server` (ohne Benutzer, Quelle `api`).
- **Kein Doppeldruck mit dem Tablet**: Der Server legt einen Bon nur an, wenn es für die Bestellung und Bon-Art noch keinen Auftrag gibt (offen, gedruckt, an PassPRNT übergeben oder anders beendet); hat ein Tablet ihn schon angelegt, bleibt es bei dessen Auftrag. Öffnet ein Tablet Bestellungen später, bekommt es den Auftrag des Servers zurück (`request_order_print_v1`, `queued: false`) und legt keinen zweiten an; ein schon gedruckter Bon druckt nicht noch einmal. Kommen Server und Tablet gleichzeitig, bleibt durch den eindeutigen offenen Slot genau ein Auftrag.
- **Abruf** (`POST /api/print/sdp`, `ConnectionType=GetRequest`): Der Admin-Worker prüft die Anmeldung des Druckers (HTTP Digest mit ID und Passwort), vermerkt „zuletzt abgefragt“ und gibt den ältesten fälligen Auftrag als **ePOS-Print-XML** zurück, oder nichts. Ein Kassenbeleg ist erst fällig, wenn sein Beleg in HelloCash gebucht ist; der Worker holt dann die Rechnung bei HelloCash und baut daraus den Bon (Kopf, Positionen, MwSt, Summe, Zahlart, TSE-Text, QR-Code).
- **Rückmeldung** (`ConnectionType=SetResponse`): Der Drucker meldet je Auftrag „gedruckt“ oder einen Fehlercode (z. B. `EPTR_REC_EMPTY`: kein Papier, `EPTR_COVER_OPEN`: Deckel offen). Der Admin zeigt das unter **Letzte Druckaufträge** und beim Drucker.
- **Keine Rückmeldung** innerhalb einer Minute nach der Übergabe: Der Auftrag steht auf „Fehlgeschlagen“ mit dem Hinweis, am Drucker zu prüfen, ob gedruckt wurde. Nichts wird von selbst wiederholt, damit kein Bon doppelt kommt. **Erneut drucken** startet ihn neu.
- **Verfall**: Ein Auftrag, der 30 Minuten nicht gedruckt werden konnte (Drucker aus, Beleg nicht gebucht), verfällt. Ein später Bon hilft niemandem.
- **Kann der Worker einen Bon nicht bauen** (z. B. HelloCash kurz nicht erreichbar), legt er ihn für 30 Sekunden zurück und gibt den nächsten Auftrag aus; nach 5 Versuchen ist er fehlgeschlagen.
- **Deaktivieren**: Ein deaktivierter Drucker kann sich nicht mehr anmelden, verliert seine Zuordnungen (die Bons drucken dann über PassPRNT) und seine wartenden Aufträge. Ein Auftrag, der schon an den Drucker übergeben war, endet als „Fehlgeschlagen“ (`outcome_unknown`) mit dem Hinweis, am Drucker zu prüfen, ob gedruckt wurde; der offene Slot ist frei und **Erneut drucken** geht nach dem erneuten Aktivieren. **Aktivieren** stellt ihn mit demselben Passwort wieder her; die Zuordnung danach neu wählen.
- **Gesperrter Betrieb**: Seine Drucker können sich nicht anmelden; ansehen geht, ändern nicht.
- **Rückfall auf PassPRNT** (Theke und Bestellungen, nur mit offenem Tablet): Hat der Drucker einen fälligen Bon nach 15 Sekunden nicht gedruckt, übernimmt das offene iPad ihn einmal, auch einen vom Server angelegten. **Ohne offenes Tablet gibt es keinen Rückfall**: Der Auftrag wartet am Drucker, bis er gedruckt ist oder nach 30 Minuten verfällt; öffnet jemand Bestellungen vorher (die Bestellung ist noch neu), übernimmt das iPad ihn wie eben beschrieben. Die Übernahme ist einmalig (`order_print_job_v1` mit `p_fallback`): Ein wartender Auftrag wird dabei verworfen (`passprnt_fallback`, der Drucker holt ihn nicht mehr), ein fehlgeschlagener (z. B. kein Papier) behält seinen Fehlercode; vermerkt ist es in `fallback_at` und im Audit-Log (`print_job.fallback`). Einen Auftrag, den der Drucker schon abgeholt hat, oder einen mit unbekanntem Ausgang übernimmt kein iPad. **Erneut drucken** hier unter Letzte Druckaufträge druckt ihn wieder auf dem Netzwerkdrucker.

## Bons auf Papier

Der Netzwerkdrucker druckt Text mit seiner eigenen Schrift, kein Bild: scharf, schnell und unabhängig von einem iPad. **80 mm** Papier hat 48 Zeichen pro Zeile, 58 mm 30 Zeichen (Papierbreite je Drucker im Admin einstellbar). Lange Namen werden umbrochen, Beträge stehen rechts. Der Drucker setzt den Text in seinen Zeichensatz um (deutsche Umlaute und ß gehen); Euro-Zeichen und das Multiplikationszeichen × hat er darin nicht, Beträge stehen deshalb als „2,50 EUR“ und Mengen als „2x …“. Der Kassenbeleg enthält dieselben Angaben wie der PassPRNT-Bon (`docs/THEKE.md`); der Küchenbon dieselben wie der PassPRNT-Küchenbon, dazu die Uhrzeit des Eingangs.

## Für KI und API

Alles geht über dieselben Mitglieder-RPCs wie im Admin (nur Inhaber und Admins des Restaurants, jede Änderung im Audit-Log `tenant_admin_audit_events`, nie mit Passwort):

| RPC | Zweck | Audit |
|---|---|---|
| `list_tenant_printers_v1(p_tenant_id)` | Drucker (ohne Passwort), Zuordnungen, letzte 20 Aufträge | – |
| `upsert_tenant_printer_v1(p_tenant_id, p_printer_id, p_label, p_paper_width_mm, p_model, p_reset_password, p_enabled, p_source)` | Drucker anlegen (`p_printer_id` null) oder ändern; bei neuem Drucker oder `p_reset_password` kommt **einmal** `credentials {sdpId, password}` zurück | `printer.created`, `printer.updated` |
| `disable_tenant_printer_v1(p_tenant_id, p_printer_id, p_source)` | Drucker deaktivieren | `printer.disabled`, `printer.unassigned` |
| `assign_printer_receipt_type_v1(p_tenant_id, p_receipt_type, p_printer_id, p_source)` | Bon-Art `theke_fiscal`, `online_fiscal` oder `kitchen` einem Drucker zuordnen (null: keiner) | `printer.assignment_changed` |
| `enqueue_print_job_v1(p_tenant_id, p_receipt_type, p_order_id, p_printer_id, p_source)` | Auftrag anlegen; Testdruck: `p_receipt_type` `test`, `p_printer_id`, keine Bestellung. Ohne zugeordneten Drucker `status: no_printer` | `print_job.enqueued` |
| `retry_print_job_v1(p_tenant_id, p_job_id, p_source)` | fehlgeschlagenen oder verworfenen Auftrag erneut drucken | `print_job.retried` |
| `cancel_print_job_v1(p_tenant_id, p_job_id, p_source)` | wartenden Auftrag verwerfen | `print_job.cancelled` |

Theke und Bestellungen (auch Personal, Kasse und Küche, die Drucker nicht verwalten) nutzen zwei eigene RPCs, beschrieben in `docs/THEKE.md`: `request_order_print_v1` und `order_print_job_v1` (inkl. PassPRNT-Rückfall und Freigabe bei endgültigem Buchungsfehler).

Nur der Admin-Worker (Service-Role) liest das Passwort (`sdp_printer_credentials_v1`), holt Aufträge ab (`claim_print_job_v1`) und meldet das Ergebnis (`finish_print_job_v1`).

## Betrieb

- **Cloudflare Access**: Der Pfad `/api/print/sdp` braucht eine **Bypass**-Ausnahme (wie der PassPRNT-Download, `docs/CLOUDFLARE_DEPLOYMENT.md`), sonst landet der Drucker auf der Access-Anmeldung. Nur genau dieser Pfad, für `admin.koefteman.example` und `test-admin.koefteman.example`. Schutz ist dort die Digest-Anmeldung je Drucker.
- **Rate-Limit**: Jede Anfrage an `/api/print/sdp` zählt unter `print_poll` je Anschluss, Standard 1200 in 10 Minuten (ein Drucker braucht etwa 240, mit Anmeldung je Abfrage), `docs/MISSBRAUCHSSCHUTZ.md`.
- **Logs**: Eine Zeile je Anfrage mit Route, Status und Grund (z. B. `sdp_auth_failed`, `sdp_nonce_stale`), nie ID, Passwort oder Bon-Inhalt.
- **Nur Staging zuerst**: Migration und Worker zuerst auf Staging (`docs/STAGING.md`) mit dem echten Drucker testen.
