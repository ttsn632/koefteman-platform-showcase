# Betrieb: Monitoring und Alarme (DEV-017)

Diese Anleitung beschreibt, was die Plattform selbst überwacht, wer alarmiert wird und welche Schritte nur du als Betreiber erledigen kannst. Nichts davon ist aktiv, bevor du die Schritte in Abschnitt 3 ausführst.

**Entscheidung (15.10.2026):** Alarme gehen nur an den Betreiber, per E-Mail. Cloudflare Workers Paid ist gebucht, Cron-Trigger sind damit ohne die Free-Grenzen (50 Subrequests pro Lauf) möglich.

## 1. Überblick

| Baustein | Wo | Zweck |
|---|---|---|
| Strukturierte Logs | beide Worker | Eine JSON-Zeile pro `/api`-Anfrage und pro Cron-Lauf. Ohne personenbezogene Daten. |
| `/api/health` | Ordering-Worker | Ziel für den externen Uptime-Dienst. Meldet `ok` oder `degraded`. |
| Health-Snapshot | Datenbank | `ops_platform_health_v1()` (Betreiber) und `ops_health_v1(tenant)` (Inhaber/Admin). Zählt, was ein Mensch ansehen muss. |
| Alarm-Cron | Ordering-Worker, alle 5 Min. | Vergleicht den Snapshot mit den Schwellen und schickt eine kurze E-Mail über Resend (an den Betreiber deutsch, an die Alarm-Adresse eines Betriebs in deren Sprache). Ohne Spam: Erinnerungen mit wachsendem Abstand. |
| Plattform-Einstellungen | Tabelle `platform_alert_settings` | Empfänger, Absender, Zeitzone, Schwellen. Nur Betreiber (SQL-Editor oder Service-Role). |
| Mandanten-Alarm-E-Mail | Admin → Benachrichtigungen → Betriebsalarme | Optional pro Betrieb. Standardmäßig leer, dann bekommt nur der Betreiber Alarme. |

### Was der Alarm meldet

| Signal | Bedeutung | Standardschwelle |
|---|---|---|
| Online-Zahlungen ohne Abschluss | Zahlungsversuch offen, Bestellung noch `pending`, älter als 30 Min. (Blick zurück 24 Std.) | ab 1 |
| Zahlungen, die der Abgleich nicht klären konnte | Abgleich meldet z. B. `provider_mismatch`, `provider_ambiguous`, `*_rejected` | ab 1 |
| Verspätete Zahlungen / Zahlung auf stornierte Bestellung | Hinweis im Admin ohne Entscheidung (zubereiten/erstatten) | ab 1 |
| Bestell-E-Mails endgültig fehlgeschlagen | Outbox-Zeile `failed` in den letzten 24 Std. (ohne `legacy_unprocessed`) | ab 1 |
| Bestell-E-Mails hängen | Nicht zugestellt und nicht fehlgeschlagen, älter als 90 Min. | ab 1 |
| Bestellungen nicht angenommen | Status `new`, bar oder bezahlt, älter als 20 Min. (Blick zurück 24 Std.) | ab 1 |
| Zahlungsabgleich überfällig | Nur wenn `RECONCILIATION_ENABLED=true`: Versuche, die der Abgleich längst hätte prüfen müssen | ab 1 |
| Automatischer E-Mail-Versand läuft nicht | Nur wenn `NOTIFICATION_RETRY_ENABLED=true`: Sweeper seit über 20 Min. ohne Lauf | – |

**Dedupe:** Ein neues Signal oder eine gestiegene Zahl wird sofort gemeldet. Bleibt ein Signal unverändert offen, kommt die nächste Erinnerung nach 60 Min., dann nach 120, 240 … höchstens alle 24 Std. Verschwindet ein Signal, wird es vergessen; tritt es wieder auf, kommt sofort eine E-Mail. Alle offenen Punkte stehen in einer einzigen E-Mail.

**Datenschutz:** Logs, Alarme und Snapshot enthalten nur Zähler, Codes, IDs und Betriebsnamen. Kein Kundenname, keine E-Mail-Adresse, keine Telefonnummer, Adresse, kein Checkout-Token, keine Signatur und kein Anbieter-Body.

## 2. Logs lesen

Jede `/api`-Anfrage schreibt genau eine Zeile `event: "api_request"`:

| Feld | Inhalt |
|---|---|
| `requestId` | Cloudflare-Ray-ID (`cf-ray`), sonst eine Zufalls-ID |
| `route` | z. B. `/api/stripe/checkout`; unbekannte Pfade als `unknown` |
| `status`, `outcome` | HTTP-Status; `ok`, `client_error` oder `server_error` |
| `errorClass` | z. B. `db_unavailable`, `provider_unavailable`, `provider_rejected`, `invalid_signature`, `unauthorized`, `config_missing`, `upstream_error`, `exception` |
| `reason`, `errorName` | Fehlercode des Anbieters bzw. Name der Exception, nie die Meldung |
| `tenantId` | Betrieb, sobald er geprüft ist |
| `ms` | Dauer |

Der PayPal-Return antwortet immer mit 303 auf eine Shop-Seite (`status` 303, `outcome` `ok`); warum er nicht erfolgreich war, steht in `errorClass` (z. B. `instrument_declined`, `capture_unconfirmed`, `reservation_in_progress`). Zusätzlich schreibt er bei Ablehnung oder unklarem Capture eine Zeile `event: "paypal_return"` mit `outcome`, `reason` und `released`; `level: "error"` heißt: Capture unklar oder Betrag/Empfänger passt nicht, bitte im PayPal-Dashboard prüfen (Details: `docs/security/DEV-002-PKGC-PAYPAL-RETURN.md`).

Cron-Läufe schreiben `event: "cron_job"` mit `job` (`reconciliation`, `notification_retry`, `ops_alerts`, `order_expiry`, `phone_code_purge`, `newsletter_purge`, `tracking_consent_purge`, `student_purge`) und `counts`. Fehler stehen als `level: "error"` in der Konsole. Newsletter-Purge: `docs/KUNDEN_NEWSLETTER.md`; Schüler-Merkmale und Verlosung (`counts.statuses`, `counts.raffleEntries`): `docs/SCHUELERANGEBOT.md`; Einwilligungsprotokoll und Abgleichsdaten der Server-Kaufereignisse (`counts.events`, `counts.matches`): `docs/WERBE_TRACKING.md`.

Cloudflare-Dashboard → Workers & Pages → `koefteman-ordering` → Logs (Workers Logs, auf Paid 7 Tage). Nützliche Filter auf die Felder oben, z. B. `level` = `error`, `errorClass` = `provider_unavailable` oder `job` = `ops_alerts`.

## 3. Einmalige Einrichtung (Produktion)

Reihenfolge einhalten. Alles gehört zum Release nach `docs/security/DEV-002-RELEASE-RUNBOOK.md`; nichts davon wird vor deiner Freigabe ausgerollt.

### 3.1 Backup und Migration

1. Vor der Migration ein Backup ziehen: `supabase db dump --project-ref <produktions-ref> -f vor-dev017.sql` (Schema) und mit `--data-only` die Daten.
2. Migration `supabase/migrations/202610151301_dev017_ops_health_alerts.sql` mit den übrigen Migrationen des Releases anwenden.
3. Im **produktiven** SQL-Editor einmal `supabase/seed/platform_alert_settings.sql` ausführen. Das setzt dich als einzigen Empfänger und den Absender `Plattform-Alarm <alarm@koefteman.example>`.
   - Der Absender muss auf einer **in Resend verifizierten Domain** liegen. Sonst schlägt jeder Alarm fehl, und `/api/health` meldet `degraded`.
   - Prüfen: `select public.get_platform_alert_settings_v1();`

### 3.2 Secrets am Ordering-Worker

Alles als **Secret** anlegen (Dashboard → `koefteman-ordering` → Settings → Variables and Secrets → Typ *Secret*, oder `npx wrangler secret put <NAME>` in `apps/ordering`). Klartext-Variablen im Dashboard löscht `wrangler deploy`.

| Secret | Wert |
|---|---|
| `RESEND_API_KEY` | Resend-API-Key mit „Sending access“. Derselbe Resend-Account wie für die Bestell-E-Mails; ein eigener Key nur für Alarme ist besser, weil du ihn getrennt widerrufen kannst. |
| `HEALTH_TOKEN` | Mindestens 24 zufällige Zeichen, z. B. `openssl rand -hex 24`. Schaltet die Detailansicht von `/api/health` frei. |
| `OPS_ALERTS_ENABLED` | `true` |
| `NOTIFICATION_RETRY_ENABLED` | `true`, sobald der E-Mail-Sweeper laufen soll (`docs/ORDER_NOTIFICATIONS.md`) |
| `RECONCILIATION_ENABLED` | `true`, sobald der Zahlungsabgleich laufen soll (`docs/security/DEV-002-AP5-SECURITY-REVIEW.md`). Derselbe Lauf storniert unbezahlte Online-Bestellungen, deren Zahlung seit Stunden aussteht (Log `job: "order_expiry"`, `docs/MISSBRAUCHSSCHUTZ.md`). |

Abgleich, E-Mail-Sweeper und Alarme laufen nur, wenn ihr Flag genau `true` ist; `phone_code_purge`, `newsletter_purge`, `tracking_consent_purge` und `student_purge` laufen bei jedem Cron ohne Flag. Die Jobs sind voneinander unabhängig.

### 3.3 Cron-Trigger

Der Trigger steht in `apps/ordering/wrangler.jsonc` (`"triggers": {"crons": ["*/5 * * * *"]}`) und wird mit dem nächsten Deploy aktiv. Danach im Dashboard bei `koefteman-ordering` unter den Triggern prüfen, dass der Cron `*/5 * * * *` eingetragen ist. Nach spätestens 5 Minuten steht in den Logs eine Zeile `job: "ops_alerts"`.

Der Admin-Worker hat einen eigenen Cron (ebenfalls alle 5 Minuten) für die Integrations-Outbox; er läuft nur mit dem Secret `INTEGRATION_SYNC_ENABLED=true` am Admin-Worker und schreibt die Log-Zeile `job: "integration_sync"` (`docs/HELLOCASH.md`, Abschnitt Betrieb). Derselbe Cron sendet die Server-Kaufereignisse der Werbe-Kanäle (Meta, TikTok), nur mit dem Secret `ADS_EVENTS_ENABLED=true`, und schreibt `job: "ad_events"` sowie je Ereignis `event: "ads_event"` mit `provider`, `outcome` und `errorClass` (`docs/WERBE_TRACKING.md`, Abschnitt Server-Ereignisse). Er bearbeitet die Belege (Mails an Lexware, KI-Auslesen), sobald `RESEND_API_KEY` oder `DOCUMENT_AI_PROVIDER` gesetzt ist, und schreibt `job: "document_jobs"`; die Funk-Thermometer (SwitchBot) fragt er ab, solange die Variable `HACCP_SENSORS_ENABLED` in `apps/admin/wrangler.jsonc` `true` ist und ein Betrieb verbunden ist, und schreibt `job: "haccp_sensors"` (`docs/HACCP_TEMPERATUREN.md`, Abschnitt Funk-Thermometer); eingehende Belegmails schreiben `event: "document_mail"`, Probleme mit dem KI-Dienst für Belege (Anthropic API) `event: "document_ai"` (`docs/BELEGE.md`, Abschnitt Betrieb). Ab der eingestellten Morgenstunde verschickt er das Chef-Briefing an Inhaber und Admins mit Opt-in, nur mit `RESEND_API_KEY` und einem Absender (`BRIEFING_FROM` oder `INVITATION_FROM`), und schreibt `job: "owner_briefing"` (`docs/CHEF_BRIEFING.md`). Die App „Usta“ des Inhabers (`docs/USTA_APP.md`) löscht dort einmal je Stunde alte Ereignisse und Handys (`job: "usta_app_purge"`) und pusht neue Ereignisse nur mit den drei Einstellungen `USTA_PUSH_VAPID_*` (`job: "usta_app_push"`, Fehler als `event: "usta_push"`). Usta liest und schreibt E-Mails (`docs/USTA_MAIL.md`): stündlich `job: "usta_mail_purge"`; Empfang, Entwürfe und Versand als `event: "usta_mail"` mit `outcome` (`stored`, `skipped`, `rejected`, `copy_failed`, `not_read`, `drafted`, `draft_failed`, `sent`, `send_failed`, `not_recorded`), ohne Adressen, Betreffe oder Texte. `copy_failed` heißt: die Mail ist zugestellt, nur Usta hat sie nicht.

Ohne Flags bleiben nur die vier Purge-Jobs (`phone_code_purge`, `newsletter_purge`, `tracking_consent_purge`, `student_purge`). Ein Lauf mit Abgleich, Sweeper und Alarm braucht im schlimmsten Fall rund 200 Subrequests (Abgleich bis 160, Sweeper bis 26, Alarm wenige); auf Workers Paid ist das unkritisch.

### 3.4 Uptime-Monitor für `/api/health`

1. Solange `bestellen.koefteman.de` hinter Cloudflare Access liegt: in Zero Trust eine eigene Access-Application nur für den Pfad `bestellen.koefteman.de/api/health` mit Policy **Bypass** (Everyone) anlegen. Der spezifischere Pfad gewinnt; der Rest bleibt geschützt.
2. Beim Uptime-Dienst (z. B. UptimeRobot oder Better Stack) einen HTTP-Monitor anlegen:
   - URL `https://bestellen.koefteman.de/api/health`, Intervall 5 Min.
   - Erwartet: Status **200** und Schlüsselwort `"status":"ok"`. Bei `degraded` antwortet der Endpunkt mit **503**.
   - Alarm per E-Mail an dich.
3. Zusätzlich die Startseite `https://koefteman.de` überwachen.

`/api/health` meldet `degraded`, wenn die Datenbank nicht antwortet, die Supabase-Konfiguration fehlt oder ein eingeschalteter Job schweigt. Für den Alarm-Cron heißt das: kein Lauf seit 20 Min., kein Empfänger oder Absender, kein `RESEND_API_KEY` oder der letzte Versand an die Plattform-Empfänger (oder der Testalarm) ist fehlgeschlagen. Lehnt Resend die Alarm-Adresse eines Betriebs ab (`reason: "recipient_rejected"`), zählt das nicht dazu; jeder andere Fehler bei einer Betriebs-Mail schon (Key, Absender, Domain nicht verifiziert, Testmodus, fehlerhafte Anfrage, 429, 5xx, nicht erreichbar, unbekannte Fehler). So fällt auch ein toter Wächter von außen auf.

Detailansicht (nur mit Token, nie Werte, nur „vorhanden ja/nein“ und Zeitpunkte):
```sh
curl -s -H "x-health-token: <HEALTH_TOKEN>" https://bestellen.koefteman.de/api/health
```

### 3.5 Feuerprobe

1. Im produktiven SQL-Editor: `select public.request_ops_test_alert_v1('sql','<dein Name>');`
2. Innerhalb von 5 Min. kommt „Plattform-Alarm: Testalarm“. Kommt nichts: Logs nach `job: "ops_alerts"` filtern; `reason` nennt den Grund (z. B. `resend_403` = Key ungültig, Absender-Domain nicht verifiziert oder Testmodus, `not_configured` = Key oder Absender fehlt).
3. Uptime-Alarm testen: im Uptime-Dienst kurz eine falsche URL eintragen oder den Monitor pausieren und wieder starten, und den Empfang prüfen.
4. Ergebnis mit Datum im Vault-Log festhalten.

## 4. Alarme bearbeiten

Überblick über alle Betriebe im SQL-Editor: `select public.ops_platform_health_v1();`

| Signal | Was tun |
|---|---|
| Online-Zahlungen ohne Abschluss | Im Stripe- bzw. PayPal-Dashboard die Zahlung zur Bestellung suchen. Bei PayPal ist „freigegeben, aber nie zurückgekehrt“ der bekannte Restfall (AP5): Zahlung prüfen und die Bestellung von Hand abschließen oder stornieren. Verlassene Checkouts verschwinden nach 24 Std. von selbst aus der Zählung. |
| Abgleich konnte nicht klären | `select id,order_id,provider,reconcile_outcome from public.checkout_attempts where status in ('reserved','ready') and reconcile_outcome is not null;` und im Anbieter-Dashboard vergleichen. |
| Zahlungshinweise ohne Entscheidung | Der Betrieb entscheidet im Admin (Bestellungen): zubereiten oder erstatten. Notfalls den Betrieb anrufen. |
| E-Mails fehlgeschlagen / hängen | Admin → Benachrichtigungen → Versandprotokoll zeigt den Fehler. `resend_4xx`: Absender/Domain prüfen. `dispatch_unreachable`: Edge Function und Vault-URL prüfen. |
| Bestellungen nicht angenommen | Betrieb anrufen; Küchen-Tablet und Ton prüfen. |
| Zahlungsabgleich überfällig | Logs `job: "reconciliation"` prüfen. Fehlt die Zeile, läuft der Cron nicht oder `RECONCILIATION_ENABLED` fehlt. |
| E-Mail-Versand läuft nicht | Logs `job: "notification_retry"` prüfen; Cron und `NOTIFICATION_RETRY_ENABLED` kontrollieren. |

## 5. Empfänger und Schwellen ändern

**Plattform (nur Betreiber),** im SQL-Editor. Jede Änderung wird in `platform_audit_events` protokolliert:
```sql
select public.set_platform_alert_settings_v1('{"recipients":["<adresse>","<vertretung>"]}', 'sql', '<dein Name>');
select public.set_platform_alert_settings_v1('{"thresholds":{"ordersUnacknowledgedMinutes":30,"repeatMinutes":120}}', 'sql', '<dein Name>');
-- Schwelle zurück auf den Standard:
select public.set_platform_alert_settings_v1('{"thresholds":{"ordersUnacknowledgedMinutes":null}}', 'sql', '<dein Name>');
```
Schwellen: `*Minutes` sind Alter in Minuten (mindestens 1), `*Count` die Anzahl, ab der gemeldet wird (`0` schaltet das Signal ab). Dazu `jobStaleMinutes`, `repeatMinutes` und `maxRepeatMinutes`. Die Standardwerte liefert `select public.ops_alert_default_thresholds();`.

Den Systemzustand zeigt die Plattform-Konsole lesend (`docs/PLATTFORM_KONSOLE.md`). Eine Superadmin-Oberfläche zum Ändern kommt später (Zugriff per Ticket); bis dahin ist der SQL-Editor der Weg, ein KI-Agent nutzt dieselbe Funktion mit `source` `ai`.

**Pro Betrieb:** Inhaber und Admins tragen unter Admin → Benachrichtigungen → Betriebsalarme eine eigene Alarm-Adresse ein. Dieselbe Funktion steht API- und KI-Clients mit dem JWT eines Inhabers oder Admins zur Verfügung: `set_tenant_alert_settings_v1(p_tenant_id, '{"alertEmail":"…"}', 'api'|'ai')`. Jede Änderung steht im Audit des Betriebs. Ist die Adresse leer, bekommt nur der Betreiber Alarme. Für Köfteman bleibt sie leer. Die Mail an diese Adresse kommt in der Sprache der Person dahinter (`docs/NACHRICHTEN_SPRACHE.md`); die Mail an den Betreiber bleibt Deutsch.

Lehnt Resend diese Adresse ab (Fehler `validation_error` oder `invalid_parameter` zum Feld `to`, Status 400 oder 422; Log-`reason` `recipient_rejected`), steht im Log `outcome: "tenant_mail_failed"` mit `tenantId`, im Lauf-Summary zählt `tenantMailFailed`. Der nächste Versuch kommt erst nach `repeatMinutes`, danach mit doppeltem Abstand bis `maxRepeatMinutes`. Der Betrieb sieht unter Betriebsalarme „Alarm-Adresse nicht zustellbar“ (`alertDeliveryFailedAt` in `get_tenant_alert_settings_v1`), bis wieder eine Mail ankommt oder die Adresse geändert wird.

## 6. Staging

Der Cron-Trigger gilt auch für `koefteman-ordering-staging`. Ohne Flags laufen dort nur die Purge-Jobs. Für einen Test in Staging das Seed **nicht** ausführen, sondern im Staging-SQL-Editor eine eigene Adresse setzen und `OPS_ALERTS_ENABLED`, `RESEND_API_KEY` (Test-Key aus `docs/STAGING.md`, Abschnitt 11) und `HEALTH_TOKEN` als Secrets mit `--env staging` anlegen. Danach Flags und Key wieder entfernen.

## 7. Abschalten und Rollback

- Alarme aus: Secret `OPS_ALERTS_ENABLED` löschen oder auf `false` setzen. Der Cron läuft weiter, tut aber nichts.
- Ein hängender Lauf hält seine Sperre höchstens 4 Min.; danach übernimmt der nächste Lauf.
- Die Migration ist rein additiv (neue Tabellen und Funktionen, zwei Indizes). Ein Worker-Rollback auf eine Version davor ist ohne DB-Änderung möglich.

## 8. Tests

- Worker (Logs ohne personenbezogene Daten, `/api/health`, Schwellen und Dedupe der Alarme):
  `node --test apps/ordering/tests/ops-*.test.mjs apps/admin/tests/ops-logging.test.mjs`
- Datenbank (Snapshot, Berechtigungen, Einstellungen, Alarm-Sperre und -Zustand), ohne Netzwerk:
  `supabase/tests/dev017_monitoring/run.sh`
