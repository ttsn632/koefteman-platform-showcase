# HACCP-Temperaturprotokoll (Küchen-App und Admin)

Stand: 25.11.2026. Wunsch des Inhabers: „ja mach digital in der küchen app“. Ergänzung vom 25.11.2026: „wir müssen die
Temperaturen auch nachträglich eintragen ab dem 06.11.2026 … im Küchendashboard … immer als Dialog“.

Die Papierliste der Kühlgeräte wird digital: Die Küche trägt die Temperaturen bei Öffnung und bei Schluss in der
Küchen-App (`kueche.koefteman.example`, Reiter **Temperaturen**) ein, Inhaber und Admins legen die Geräte an und holen die
Monatsliste für die Lebensmittelkontrolle als PDF (Drucken) oder CSV. Mandantenfähig: alles hängt an `tenant_id` und
ist per RLS auf den eigenen Betrieb beschränkt.

Migration: `supabase/migrations/202611251001_haccp_temperature_log.sql` (spielt der Inhaber in Produktion ein).

## Grenzwerte (HACCP-Konzept des Inhabers)

| Gerät (Art) | Grenzwert | | Kerntemperatur (Stichprobe) | Grenzwert |
|---|---|---|---|---|
| Kühlung | ≤ 7 °C | | Köfte | ≥ 72 °C |
| Hackfleisch | ≤ 2 °C | | Geflügel | ≥ 75 °C |
| Geflügel | ≤ 4 °C | | Heißhalten | ≥ 65 °C |
| Tiefkühlung | ≤ -18 °C | | | |

Der Grenzwert eines Geräts ist beim Anlegen mit dem Wert seiner Art vorbelegt und kann je Gerät geändert werden
(-40 bis 15 °C). Die Kerntemperatur-Grenzwerte sind fest (in der Datenbank `haccp_core_min`); je Betrieb einstellbar
sind sie nicht.

## Küchen-App (`kueche.koefteman.example`)

- **Erinnerung als Dialog.** Zur Öffnung und zum Ladenschluss erscheint von selbst ein Dialog „Temperaturen eintragen ·
  Öffnung/Schluss“ über jedem Reiter (wie der Bestell-Alarm), mit einem Feld je aktivem Kühlgerät. Er kommt wieder, bis
  jedes aktive Gerät in dieser Runde einen Wert hat. „Später erinnern (15 Min.)“ (auch ✕ und Escape) blendet ihn nur auf
  diesem Gerät für 15 Minuten aus; dauerhaft wegklicken geht nicht. Kein E-Mail-, SMS- oder Push-Versand.
- **Zeitfenster** aus den Öffnungszeiten (Einstellungen → Öffnungszeiten, `tenant_opening_hours`, keine eigene
  Einstellung): Öffnung ab 30 Minuten vor Öffnung bis zum Beginn des Schluss-Fensters (eine verpasste Öffnungsrunde
  erinnert also den Tag über weiter); Schluss ab 30 Minuten vor Ladenschluss bis 3 Stunden danach. Ruhetag: keine
  Erinnerung. Öffnungszeiten über Mitternacht gehören zum Tag, an dem sie beginnen.
- **Häufigkeit** im Admin (Temperaturen → Geräte → „Erinnerung in der Küchen-App“): 2× täglich (Öffnung + Schluss,
  Standard), 1× täglich (Öffnung) oder 1× täglich (Schluss). Tabelle `haccp_settings`; ohne Zeile gilt 2×.
- **Eingabe** je Gerät in °C (Komma oder Punkt, eine Nachkommastelle). Ein Wert außerhalb des Grenzwerts wird rot, und
  das Feld **Maßnahme** ist Pflicht (z. B. „Tür geschlossen, Ware umgelagert, nach 30 Min. nachgemessen“). Ein weiterer
  Wert für dasselbe Gerät in derselben Runde (Nachmessung) wird zusätzlich gespeichert, nie anstelle des ersten.
- **Kürzel**: wer misst. Das Küchentablet hat ein gemeinsames Konto, darum wird neben dem Konto das Kürzel gespeichert
  (auf dem Gerät für die nächste Runde vorbelegt).
- **Kerntemperatur** (optional): Art (Köfte, Geflügel, Heißhalten), Produkt, °C; darunter Maßnahme Pflicht.
- **Nachtragen** (Dialog): für Werte, die früher gemessen und z. B. auf einem Zettel notiert wurden. Tag ab 06.11.2026 bis
  heute und Zeitpunkt „morgens (Öffnung)“ oder „abends (Schluss)“ wählen; der Dialog ist leer (kein Vorschlagswert, keine
  Sammel- oder Automatik-Befüllung, immer ein Tag und eine Runde) und zeigt: „Nur tatsächlich gemessene Werte eintragen
  (z. B. von Notizen). Nicht gemessene Tage leer lassen.“ Nachgetragene Werte haben **keine** Messuhrzeit und sind immer
  als „nachgetragen am <Eingabezeitpunkt> von <Kürzel>“ markiert, auch in der Monatsliste und im CSV.
- Der Reiter Temperaturen zeigt die Werte von heute je Gerät (Öffnung, Schluss, weitere) und die Kerntemperaturen. Den
  Verlauf und die Geräte sieht die Küche nicht.

## Admin (Betrieb → Temperaturen)

Sichtbar für Inhaber, Admin, Service und Küche (Eintragen wie in der Küchen-App, ohne den Erinnerungs-Dialog). Nur
Inhaber und Admins haben zusätzlich:

- **Verlauf & Export**: Monat wählen; Kennzahlen (Einträge, außerhalb Grenzwert, nachgetragen, nicht erfasst) und die
  **Monatsliste im Format der Papierliste**: je Gerät ein Blatt (Betrieb, Monat, Gerät, Art, Grenzwert; eine Zeile je
  Tag mit Öffnung und Schluss: °C, Uhrzeit, Kürzel; Maßnahme/Bemerkung; Zeile „Geprüft (Datum, Unterschrift)“), danach
  die Kerntemperaturen. „!“ markiert Werte außerhalb des Grenzwerts, „N“ nachgetragene. Eine fällige Runde ohne Wert
  steht als **„nicht erfasst“** da, Ruhetage als „Ruhetag“. Fällig ist eine Runde an einem offenen Tag ab dem 06.11.2026
  und ab dem Tag, an dem das Gerät angelegt wurde, wenn sie in der Erinnerung eingeschaltet ist und ihr Zeitfenster
  (heute) schon begonnen hat; sonst bleibt das Feld leer und zählt nicht als „nicht erfasst“.
  - **Drucken / Als PDF sichern**: Browser-Druck (A4 quer, ein Gerät je Seite), keine PDF-Bibliothek.
  - **CSV**: für Excel (Semikolon, Dezimalkomma, UTF-8 mit BOM). Eine Zeile je Wert mit Datum, Runde, Gerät/Produkt,
    Art, Temperatur, Grenzwert, Abweichung, Maßnahme, Messuhrzeit, Eingabezeitpunkt, Erfassung (`live`,
    `nachgetragen`, `Sensor`, `nicht erfasst`), Kürzel, Rolle, Quelle; Lücken als eigene Zeile „nicht erfasst“.
- **Geräte**: Kühlgeräte anlegen und ändern (Name, Art, Grenzwert, Reihenfolge, aktiv); darunter die Funk-Thermometer
  (SwitchBot verbinden, Thermometer zuordnen, Alarm-Verzögerungen; Abschnitt Funk-Thermometer).
  Ein Gerät mit Einträgen lässt sich nicht löschen (die Datenbank verweigert es); es wird ausgeschaltet und dann nicht
  mehr abgefragt. Ältere Einträge behalten Name und Grenzwert von damals (beides wird je Eintrag mitgespeichert).

## Datenbank

- `haccp_devices`: Kühlgeräte. Lesen: Inhaber, Admin, Service, Küche des Betriebs. Schreiben: Inhaber und Admin eines
  aktiven Betriebs (RLS).
- `haccp_temperature_readings`: das Protokoll, **nur anfügen**. Keine Data-API-Rolle darf Einträge ändern oder löschen
  (`authenticated` nur `select`, `service_role` nur `select, insert`). Geschrieben wird über
  `record_haccp_readings_v1(tenant, round, initials, entries, business_date, backfill, source)`: eine Runde als Ganzes
  (alle Werte oder keiner); Inhaber, Admin, Service und Küche eines aktiven Betriebs; nur aktive Geräte des eigenen
  Betriebs; Grenzwert immer vom Gerät bzw. fest für die Kerntemperatur, nie vom Client. Außerhalb des Grenzwerts ohne
  Maßnahme verweigert die Datenbank einen Eintrag von Hand (RPC und Tabellen-Constraint). Ein Sensor-Wert über dem
  Grenzwert wird ohne Maßnahme gespeichert; die Maßnahme gehört zum Alarm (Abschnitt Funk-Thermometer).
- Wer und wann: `recorded_by` (Konto), `recorded_role`, `recorded_by_name` (Kürzel), `entered_at` (Eingabezeitpunkt,
  Serverzeit), `measured_at` (Messzeitpunkt, Serverzeit; bei Nachträgen leer), `business_date` (Tag des Betriebs in
  seiner Zeitzone), `is_backfill`. Live-Einträge nur für heute oder gestern (Schluss nach Mitternacht), Nachträge vom
  06.11.2026 bis heute und nur für Öffnung oder Schluss.
- `haccp_settings`: Erinnerung (Öffnung und/oder Schluss, mindestens eins); Alarm-Verzögerungen der Funk-Thermometer
  (`sensor_alarm_minutes`, `sensor_missing_minutes`).

## Aufbewahrung

Mindestens 2 Jahre. Es gibt **keine** automatische Löschung; die Einträge bleiben, bis der Betrieb selbst gelöscht wird.
Eine spätere Bereinigung dürfte nur Einträge älter als 2 Jahre betreffen.

## Funk-Thermometer (SwitchBot)

Migration `supabase/migrations/202612021431_haccp_switchbot_sensors.sql`, Worker `apps/admin/src/haccpSensorApi.ts`,
Client `packages/integrations/src/switchbot.ts` (SwitchBot Cloud-API v1.1, signiert mit HMAC-SHA256).

**Einrichten (Inhaber oder Admin, Admin → Betrieb → Temperaturen → Geräte):**

1. Thermometer und einen SwitchBot-Hub (Hub Mini/Hub 2) in der SwitchBot-App einrichten und den Cloud-Dienst der
   Thermometer einschalten. Für Tiefkühler den Indoor/Outdoor-Thermo-Hygrometer (`WoIOSensor`, misst bis −40 °C, mit
   Lithium-Batterien) innen, den Hub außerhalb; für Kühlschränke reicht Meter/Meter Plus.
2. In der SwitchBot-App: Profil → Einstellungen → App-Version 10× antippen → Entwickleroptionen → Token und Secret.
3. Unter „Funk-Thermometer (SwitchBot)“ Token und Secret einfügen → „Verbinden“. Der Worker prüft sie zuerst bei
   SwitchBot (Geräteliste) und speichert sie erst dann verschlüsselt in Supabase Vault (je Betrieb ein Secret). Sie
   werden nie wieder angezeigt, nicht geloggt und nicht an den Browser zurückgegeben. Neu verbinden ersetzt sie.
4. Jedem Thermometer ein Kühlgerät zuordnen (ein Thermometer je Gerät). Der Grenzwert kommt vom Gerät.
5. Alarm-Verzögerungen wählen: „zu warm“ (Standard 30 Min., 0 = sofort) und „kein Wert“ (Standard 60 Min.).

„SwitchBot trennen“ löscht Token und Secret (Vault); die Zuordnung bleibt für ein neues Verbinden. Nur Inhaber und
Admins (nicht Usta/KI) verbinden, trennen und ordnen zu; jede Änderung steht im Audit-Log.

**Messen:** Der Cron des Admin-Workers (alle 5 Minuten, nur mit der Variable `HACCP_SENSORS_ENABLED` = `true` aus
`apps/admin/wrangler.jsonc`, dort für Produktion und Staging gesetzt; `false` hält ihn an) fragt je Betrieb höchstens alle 15 Minuten jedes zugeordnete
Thermometer ab (`GET /v1.1/devices/{id}/status`). Jeder Wert wird ein Eintrag im Protokoll mit Quelle `sensor`, Runde
`spot`, ohne Kürzel, Messzeit = Abfragezeit; `sensor_reading_id` (`switchbot:<id>:<Viertelstunde>`) verhindert Duplikate.
Der erste Funk-Wert im Zeitfenster einer Runde (Öffnung ab 30 Min. vor Öffnung, Schluss ab 30 Min. vor Schluss bis
3 Std. danach) zählt als Wert dieser Runde, wenn niemand einen eingetragen hat: Die Küchen-App fragt dann nicht mehr
nach dieser Runde. Ein `sensor_unchanged`-Eintrag (unten) zählt nie als Wert einer Runde, weder in der Küchen-App noch
in Tagesansicht, Monatsliste und CSV; die Tagesansicht zeigt ihn unter „Funk (zuletzt)“ mit „Werte unverändert“.
Von Hand eintragen geht weiterhin jederzeit; ein Wert von Hand hat in der Liste Vorrang.

**Tageslimit:** SwitchBot erlaubt 10.000 Abfragen am Tag je Konto. Die Datenbank zählt jede Abfrage je Betrieb und Tag
und fragt ab 9.000 nicht mehr ab (ein Thermometer alle 15 Min. = 96 Abfragen am Tag). Lehnt SwitchBot den Zugang ab
(HTTP 401: Token/Secret falsch oder Limit erreicht), steht die Verbindung auf „Zugang abgelehnt“, der Betrieb wird nur
noch stündlich versucht, und der Inhaber bekommt einen Eintrag in `tenant_owner_events`. Ein Thermometer oder Hub
offline: kein Wert, nach der Verzögerung ein Alarm „kein Wert“.

**Grenze der SwitchBot-Cloud (alte Werte):** Der Status von SwitchBot (`/v1.1/devices/{id}/status`) enthält keine
Messzeit. Fällt ein Thermometer aus (Batterie leer, außer Reichweite), der Hub aber bleibt online, kann SwitchBot
weiter den letzten Wert des Thermometers liefern. Deshalb speichert jeder Funk-Eintrag auch Luftfeuchte und Batterie
(`sensor_humidity`, `sensor_battery`) und ist `sensor_unchanged`, wenn Temperatur, Luftfeuchte und Batterie genau dem
vorigen Funk-Eintrag des Geräts gleichen (der erste Wert nach dem Zuordnen gilt als neu). Solche Wiederholungen bleiben
im Protokoll und zählen für „über dem Grenzwert“, aber nicht als Lebenszeichen: Die Verzögerung für „kein Wert“ läuft
ab dem letzten neuen Wert. Kommen nur gleiche Werte, gibt es nach der Verzögerung den Alarm „kein Wert“ mit dem Hinweis,
dass sich die Werte nicht geändert haben (Sensor, Batterie und Hub prüfen); er schließt sich erst mit einem geänderten
Wert. Ein Thermometer, das wirklich exakt gleich misst (gleiche Temperatur auf 0,1 °C, Luftfeuchte und Batterie), löst
ihn ebenfalls aus; dann reicht ein Blick auf das Gerät.

**Alarme** (`haccp_sensor_alarms`, ausgewertet nach jeder Abfrage):

- **über dem Grenzwert**: alle Werte seit mindestens der Verzögerung über dem Grenzwert. Bleibt offen, bis jemand die
  Maßnahme mit Kürzel einträgt (Pflicht; Inhaber, Admin, Service, Küche); ein erneuter Alarm frühestens eine Verzögerung
  nach dem Schließen. Sinkt die Temperatur wieder, steht „wieder im Grenzwert“, die Maßnahme fehlt trotzdem noch.
- **kein Wert**: seit der Verzögerung kein neuer Wert von einem zugeordneten, aktiven Thermometer (nur unveränderte
  Wiederholungen zählen nicht, siehe oben). Schließt sich selbst, sobald wieder ein neuer Wert kommt; von Hand mit
  optionaler Bemerkung. Ein erneuter Alarm „kein Wert“ frühestens eine Verzögerung nach dem Schließen (wie bei „über
  dem Grenzwert“), sonst käme nach dem Schließen von Hand alle 15 Minuten ein neuer Alarm mit E-Mail.
- Anzeige: oben auf „Heute“ im Admin und in der Küchen-App (dort mit „Maßnahme eintragen“), Hinweis auf den anderen
  Reitern; in der Monatsliste als Bemerkung am Tag (mit Maßnahme, Kürzel), in der CSV als eigene Zeile „Alarm“
  (Erfassung „Alarm über Grenzwert“, „Alarm kein Wert“ oder „Alarm Werte unverändert“).
  „Außerhalb Grenzwert“ zählt einen Alarm einmal, nicht jeden Wert.
- **Aus dem Usta-Chat** (seit `202612030101`, `docs/USTA_ARBEITSZEITEN_HACCP.md`): Inhaber und Admin können Usta nach
  Temperaturen und offenen Alarmen fragen; Usta schlägt die Maßnahme als Karte vor, die Person ergänzt ihr Kürzel und
  bestätigt. Das ist derselbe `close_haccp_sensor_alarm_v1` mit Quelle `ai`, nur mit `propose` im Usta-Bereich HACCP
  (für jeden Betrieb aus, bis der Betreiber ihn freigibt). Temperaturen trägt Usta nie ein (`record_haccp_readings_v1`
  lehnt `ai` ab).
- Ereignis für den Inhaber: `tenant_owner_events` (Arten `haccp.sensor_out_of_range`, `haccp.sensor_missing`,
  `haccp.sensor_back`, `haccp.sensor_account_error`; Lesen für Inhaber und Admin). Diese kleine
  Tabelle ist der Platz für Inhaber-Ereignisse, bis die Usta-Inhaber-App eine eigene Ereignisliste hat.
- E-Mail an den Inhaber (einmal je Alarm, über Resend mit Idempotenz-Schlüssel): an die Alarm-Adresse aus
  `tenant_alert_settings`, sonst an die E-Mail-Adressen der Inhaber. Bis zu 5 Versuche in 24 Stunden.

**Secrets:** keine neuen. Der Admin-Worker braucht die vorhandenen `SUPABASE_SERVICE_ROLE_KEY`, `RESEND_API_KEY` und
`DOCUMENTS_FROM` (sonst `INVITATION_FROM`) als Absender. Ohne `RESEND_API_KEY` werden Alarme angezeigt, aber nicht
gemailt (Status `not_configured`). Token und Secret von SwitchBot liegen nur in Vault, nie als Worker-Secret.

**Webhook:** nicht gebaut. Die Admin-Domain liegt hinter Cloudflare Access (ein Webhook von SwitchBot käme nicht
durch), und das Abfragen alle 15 Minuten bleibt weit unter dem Tageslimit.

**Hinweis:** Das System ersetzt nicht die geeichten Thermometer nach DIN EN 12830, falls das HACCP-Konzept solche
verlangt; SwitchBot-Thermometer sind nicht danach geprüft. Werte im Zweifel von Hand gegenmessen.

**Betrieb:** Log-Zeile `job: "haccp_sensors"` mit `count` (gespeicherte Werte), `tenants`, `opened` (neue Alarme),
`mailed`; Fehler von SwitchBot nur als Code (`unauthorized`, `rate_limited`, `offline`, …).

## Nicht enthalten

Andere HACCP-Bereiche (Reinigungsplan, Wareneingang), andere Sensor-Anbieter (z. B. Shelly), Webhook von SwitchBot,
Push-Nachrichten (Alarme kommen in Admin, Küchen-App und per E-Mail).

## Tests

- `supabase/tests/haccp_temperatures/run.sh` (Docker, ohne Netzwerk, nur Testdaten): Rechte, Rollen, Grenzwerte,
  Maßnahme-Pflicht (von Hand), wer/wann, Nachtrag, Erinnerung, Sensor-Einträge, Gerät mit Einträgen.
- `supabase/tests/haccp_sensors/run.sh` (Docker, ohne Netzwerk): Vault-Speicherung, Rechte, Zuordnung, Abfrage-Budget,
  Sensor-Einträge, Alarme (öffnen, schließen, Maßnahme-Pflicht, „kein Wert“), Mails, Mandantentrennung, gesperrter Betrieb.
- `packages/integrations/tests/switchbot-client.test.mjs`: Signatur, Geräteliste, Status, Fehlercodes (SwitchBot gemockt).
- `apps/admin/tests/haccp-model.test.mjs`, `haccp-kitchen.test.mjs`, `haccp-admin.test.mjs`, `haccp-sensor-ui.test.mjs`,
  `haccp-sensor-worker.test.mjs` (`node --test`; SwitchBot, PostgREST und Resend gemockt).
