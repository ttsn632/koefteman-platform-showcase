# Usta als App: Büroassistent für den Inhaber

Stand: 02.12.2026. Auftrag des Inhabers: „Büroassistent für den Inhaber: Usta als eigene Handy-App (PWA, ‚Zum Home-Bildschirm‘, Web-Push), OHNE Meta/WhatsApp/Telegram, alles über lekkr. er soll die probleme direkt sehen bzw. ereignisse“.

Die App liegt unter `https://admin.koefteman.example/usta` (gleicher Worker, gleiche Anmeldung, gleiche Betriebe wie der Admin). Sie zeigt einen Ereignis-Feed des Betriebs mit Usta-Chat auf demselben Bildschirm und meldet wichtige Ereignisse als Web-Push aufs Handy. Kein Messenger, kein Drittanbieter außer dem Push-Dienst des Browsers selbst (Apple, Google, Mozilla, Microsoft).

Migration: `supabase/migrations/202612021317_usta_owner_app.sql`. Code: `apps/admin/src/ustaEvents.ts` (Regeln), `apps/admin/src/ustaAppApi.ts` (Worker-Route und Cron), `apps/admin/src/webPush.ts` (VAPID und Verschlüsselung nach RFC 8291/8292, nur WebCrypto), `apps/admin/src/UstaRoot.tsx` mit `ustaAppModel.ts` und `usta-app.css` (Oberfläche), `apps/admin/usta.html`, `apps/admin/public/usta-sw.js` (Service Worker), Deep-Link im Admin (`apps/admin/src/App.tsx`). Tests: `supabase/tests/usta_owner_app/run.sh`, `node --test apps/admin/tests/usta-app-*.test.mjs`.

## Was die App kann

- **Feed**: offene Ereignisse oben (dringend zuerst, dann neueste), darunter einklappbar „Erledigt“ der letzten 7 Tage. Jedes Ereignis hat Titel, kurzen Grund, Zeit und drei Aktionen:
  - **Ansehen** öffnet die passende Admin-Seite in diesem Betrieb (`/?ansicht=<seite>&bestellung=<id>&betrieb=<id>`; der Admin liest die Parameter einmal und entfernt sie aus der Adresszeile).
  - **Erledigt** / **Wieder öffnen**: die Entscheidung der Person (`set_usta_event_status_v1`, im Audit-Log `usta_event.done` / `usta_event.reopen`).
  - **Usta fragen** öffnet den Usta-Chat auf demselben Bildschirm und stellt das Ereignis als Frage (nur Titel und Grund). Es ist derselbe Chat wie im Admin (`/api/agent/kitchen/chat` über `useKitchenAgent`), keine eigene Chat-Logik. Usta schlägt nur vor; jede Änderung bleibt ein Vorschlag mit **Annehmen** wie im Admin (`docs/USTA_BEREICHE.md`). Ist Usta für den Betrieb aus, ist der Knopf aus, der Feed funktioniert trotzdem.
- **Push**: in den Einstellungen „Push auf diesem Handy einschalten“, die Liste der eigenen Handys mit **Abmelden** je Handy, der Datenschutz-Abschnitt, „Admin öffnen“ und „Abmelden“ (meldet auch Push auf diesem Handy ab).
- Auf breiten Bildschirmen steht der Chat als Spalte neben dem Feed, auf dem Handy als Leiste unten, die sich als Blatt öffnet.

Nur **Inhaber und Admins** des Betriebs (aktiver Betrieb). Andere Rollen sehen einen Satz und es wird nichts geladen; der Worker antwortet ihnen mit 403, die Datenbank zeigt ihnen keine Zeile.

## Regeln (Ereignisse)

Die Regeln sind reine Funktionen (`deriveOwnerEvents` in `ustaEvents.ts`) auf den Fakten von `usta_owner_signals_v1` (nur Service-Rolle). Sie lesen nur vorhandene Daten und vorhandene Einstellungen; Schwellen aus den Einstellungen des Betreiber-Alarms (`ops_alert_thresholds()`), den Öffnungszeiten und den HACCP-Erinnerungen. Nichts davon ändert eine Bestellung, eine Zahlung oder eine Einstellung, und kein Modell wird aufgerufen.

| Art | Wann | Stufe | Admin-Seite | Endet |
|---|---|---|---|---|
| `order_unaccepted` | Bestellung länger als die Alarm-Schwelle (Standard 20 Min.) nicht angenommen, letzte 24 h | Dringend | Bestellungen | von selbst bei Annahme |
| `order_unpaid` | übergeben, nicht bezahlt, 30 Min. nach Übergabe | Prüfen | Bestellungen | von selbst bei Zahlung |
| `payment_alert` | Zahlung zu spät oder auf stornierte Bestellung (Abgleich) | Dringend | Bestellungen | von selbst |
| `payment_pending` | Online-Zahlungen länger als die Schwelle (Standard 30 Min.) ohne Abschluss, ab der Anzahl-Schwelle | Prüfen | Bestellungen | von selbst |
| `payment_review` | Fälle zum Prüfen aus dem Zahlungsabgleich | Dringend | Bestellungen | von selbst |
| `sumup_problem` | SumUp-Verbindung gestört; 3 oder mehr fehlgeschlagene Kartenzahlungen in der letzten Stunde | Dringend / Prüfen | Integrationen | von selbst |
| `kiosk_payment` | Kiosk-Kartenzahlung ohne Bestellung (bezahlt: Dringend, offen: Prüfen) | Dringend / Prüfen | Theke | von selbst |
| `document_new` | neuer Beleg oder Brief erkannt, zu prüfen, letzte 3 Tage (Art, Datum, Betrag; kein Absender, kein Text) | Info | Belege | von selbst nach Prüfung |
| `register_problem` | HelloCash verbunden oder gestört: Verbindung, nicht gebuchte Belege und Artikel-Übertragungen, unklare Belege, Z-Bericht-Fehler der letzten 2 Tage | Dringend / Prüfen | Integrationen | von selbst |
| `haccp_missing` | Öffnungs- oder Schließrunde 60 Min. nach Beginn ihres Fensters nicht vollständig (heute und gestern; Fenster wie `haccpModel.ts`; nicht am Ruhetag, nicht bei ausgeschalteter Erinnerung) | Prüfen | HACCP | nur wenn die Runde nachgetragen ist |
| `haccp_over_limit` | Messwert über/unter dem Grenzwert (Gerät, Wert, Grenze; keine Kürzel, kein Maßnahmentext) | Dringend | HACCP | bleibt, bis „Erledigt“ |
| `mail_new` | neue E-Mail an ein Postfach des Betriebs (`docs/USTA_MAIL.md`; nicht für Rechnungen, Werbung, Newsletter und Spam). Kein Ereignis aus den Regeln: der Worker legt es beim Empfang an. „Antwort entwerfen“ statt „Usta fragen“ legt Ustas Entwurf als Karte in den Chat | Info, Beschwerden Prüfen | E-Mails | bei „Erledigt“ oder wenn die Antwort gesendet ist |
| `letter_due` | ein Brief, den Usta im Chat gelesen hat (`docs/USTA_BELEGE.md` „Briefe und Dokumente“), braucht eine Antwort oder hat eine Frist (`usta_letter_signals_v1`): nur Kategorie und Frist, nie Absender oder Inhalt | Dringend (Frist vorbei oder in höchstens 2 Tagen), Prüfen (höchstens 7 Tage, oder Antwort ohne Frist), sonst Info | Belege | von selbst, wenn beantwortet, „Erledigt“ auf der Karte, abgelehnt oder sensibel |
| `day_summary` | Tagesabschluss 30 Min. nach Ladenschluss (ohne Öffnungszeiten 22:00; Nachlauf bis 12 h danach): Umsatz und Bestellungen, Vergleich mit demselben Wochentag der Vorwoche, Stornos | Info | Übersicht | bleibt, bis „Erledigt“ |

Jedes Ereignis hat einen festen Schlüssel `art:gegenstand` (z. B. `order_unaccepted:<bestell-id>`, `haccp_missing:2026-12-02:opening`, `day_summary:2026-12-02`), einmal je Betrieb. `sync_usta_owner_events_v1` legt neue an, aktualisiert bestehende, öffnet ein von selbst beendetes wieder, wenn es zurückkommt, und ein erledigtes nur, wenn seine Anzahl gestiegen ist. Ereignisse der Arten mit „von selbst“ enden, wenn die Regeln sie nicht mehr finden, offene wie erledigte; kommen sie wieder, sind sie wieder offen.

**Wann die Regeln laufen**: beim Öffnen der App und jede Minute, solange sie sichtbar ist (`POST /api/usta/events`, ohne Push), und im Cron des Admin-Workers alle 5 Minuten (mit Push, nur mit den VAPID-Einstellungen).

## Push

Standard Web Push (VAPID, RFC 8292; Inhalt verschlüsselt nach RFC 8291, `aes128gcm`). Der Inhalt einer Nachricht ist nur ein **allgemeiner Titel und eine Kennung**: „Usta: Bitte ansehen“ (dringend), „Usta: Tagesabschluss“, „Usta: Neue E-Mail“, „Usta: Neues Ereignis“ oder „Usta: N neue Ereignisse“. Der Text darunter ist immer „Tippe, um es in der App anzusehen.“ Kein Name, keine Bestellnummer, kein Betrag; die Einzelheiten lädt die App erst nach der Anmeldung. Ein Tippen öffnet `/usta?ereignis=<id>`, eine offene App springt zum Ereignis.

- Jedes Ereignis wird höchstens einmal gepusht (`pushed_at`, nur vom Cron beansprucht, an jedes angemeldete Handy), nur offene Ereignisse, die in den letzten 12 Stunden neu waren oder wieder aufgetreten sind. Das Aktualisieren der App markiert nichts als zugestellt. Ein Problem, das vorbei war (auch wenn es schon „erledigt“ war) und wiederkommt (z. B. SumUp oder die Kasse wieder getrennt), ist wieder offen, mit der neuen Zeit, und wird wieder gepusht.
- Empfänger sind die angemeldeten Handys der **aktuellen** Inhaber und Admins des Betriebs. Verliert jemand die Rolle oder verlässt den Betrieb, löscht ein Trigger seine Handys sofort.
- Push-Adressen nur der bekannten Push-Dienste (Apple `*.push.apple.com`, Google `fcm.googleapis.com`, Mozilla `*.push.services.mozilla.com`, Microsoft `*.notify.windows.com`), geprüft in der Datenbank und im Worker; nichts anderes wird aufgerufen.
- Meldet der Push-Dienst ein Handy als weg (404/410), wird es gelöscht. Höchstens 10 Handys je Person und Betrieb.
- **iPhone**: Push geht nur, wenn die App über Teilen → „Zum Home-Bildschirm“ installiert ist (iOS 16.4 oder neuer). Die Einstellungen zeigen dafür einen Hinweis statt des Knopfes.
- Der Service Worker cacht nichts und beantwortet keine Anfragen; er zeigt nur Mitteilungen und öffnet die App.

### Einrichten (Inhaber)

Push ist aus, bis alle drei Werte am Worker `koefteman-admin` gesetzt sind. Ohne sie läuft die App mit Feed und Chat, nur ohne Push, und der Cron macht nur die stündliche Löschung. Alle drei als **Secret** setzen (wie die anderen Schalter, damit ein Deploy sie nicht löscht; `docs/CLOUDFLARE_DEPLOYMENT.md`, Variablen und Secrets); geheim ist nur der private Schlüssel.

| Name | Inhalt |
|---|---|
| `USTA_PUSH_VAPID_PUBLIC_KEY` | öffentlicher Schlüssel (P-256, roh, base64url, 87 Zeichen); die App bekommt ihn zum Anmelden eines Handys |
| `USTA_PUSH_VAPID_PRIVATE_KEY` | privater Schlüssel (`d` des JWK, base64url, 43 Zeichen); verlässt den Worker nie |
| `USTA_PUSH_VAPID_SUBJECT` | Kontakt für die Push-Dienste: `mailto:…` oder `https://…` |

Schlüssel einmal lokal erzeugen (Node 20 oder neuer). Die Ausgabe nur in die Worker-Secrets übernehmen, nie ins Repo, in Logs oder in einen Chat:

```sh
node -e "crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign']).then(async k=>{const j=await crypto.subtle.exportKey('jwk',k.privateKey);const p=Buffer.from(await crypto.subtle.exportKey('raw',k.publicKey)).toString('base64url');console.log('PUBLIC',p);console.log('PRIVATE',j.d)})"
npx wrangler secret put USTA_PUSH_VAPID_PUBLIC_KEY --config apps/admin/wrangler.jsonc --env=""
npx wrangler secret put USTA_PUSH_VAPID_PRIVATE_KEY --config apps/admin/wrangler.jsonc --env=""
npx wrangler secret put USTA_PUSH_VAPID_SUBJECT --config apps/admin/wrangler.jsonc --env=""
```

Ein neues Schlüsselpaar macht alle bisherigen Handys ungültig; sie melden sich in der App neu an.

### Cloudflare Access

`admin.koefteman.example` liegt hinter Cloudflare Access; die App auch. Auf dem iPhone hat eine installierte App ihre eigenen Cookies: beim ersten Start einmal durch Access und dann in Lekkr anmelden. Das Manifest wird mit Cookies geladen (`crossorigin="use-credentials"`), damit Access es durchlässt. Push selbst braucht Access nicht: der Push-Dienst liefert direkt ans Handy, und die App lädt die Einzelheiten erst nach dem Tippen.

## Datenschutz

**Was gespeichert wird**

- `usta_owner_events`: je Ereignis Art, Stufe, Titel (≤ 120 Zeichen), Grund (≤ 300), Admin-Seite, ggf. Bestell-ID, Anzahl, Zeitpunkte, Status und wer es erledigt hat. Keine Kundendaten: nur Bestellnummern, Beträge, Gerätenamen und Zahlen. Ausnahme `mail_new`: der Grund ist Ustas Zusammenfassung der E-Mail und kann den Namen des Absenders enthalten (`docs/USTA_MAIL.md`, Datenschutz); die Push-Mitteilung bleibt allgemein („Usta: Neue E-Mail“). Lesen nur Inhaber und Admins des Betriebs (RLS); schreiben nur der Worker mit der Service-Rolle und „Erledigt“ über die RPC.
- `usta_push_subscriptions`: je Handy die Push-Adresse des Browsers mit ihren zwei Schlüsseln, die Person, eine Gerätebezeichnung wie „iPhone · Safari“ (aus dem User-Agent, ohne Versionsnummern), Zeitpunkte der letzten Zustellung und ein Fehlerzähler. Nur die Service-Rolle liest die Tabelle; die App sieht über `usta_push_devices_v1` nur die eigenen Handys, ohne Adresse und Schlüssel.

**Wozu**: damit Inhaber und Admins Probleme des Betriebs sofort sehen (Art. 6 Abs. 1 lit. b und f DSGVO gegenüber den eigenen Leuten; die Push-Anmeldung ist eine freiwillige Einwilligung der Person auf ihrem Gerät).

**Wie lange**: Ereignisse 30 Tage ab ihrem Zeitpunkt. Ein Handy, bis es abgemeldet wird, der Push-Dienst es als weg meldet, die Person die Rolle verliert, 10 Zustellungen hintereinander scheitern oder 120 Tage nichts zugestellt wurde (`purge_usta_owner_app_v1`, stündlich im Cron).

**Abmelden**: in der App unter Einstellungen je Handy „Abmelden“ (löscht die Zeile, `revoke_usta_push_v1`), „Abmelden“ der App (meldet Push auf diesem Handy für alle Betriebe ab), oder in den Mitteilungs-Einstellungen des Handys. Ein Inhaber kann einen Admin aus dem Betrieb nehmen; seine Handys sind dann sofort gelöscht.

**Weitergabe**: der Push-Dienst des Browsers (Apple, Google, Mozilla, Microsoft) bekommt die verschlüsselte Nachricht mit allgemeinem Titel und Kennung sowie die Push-Adresse; lesen kann er den Inhalt nicht (RFC 8291). Eingetragen in `docs/UNTERAUFTRAGSVERARBEITER.md`. Usta (der Chat) bekommt nur, was die Person im Chat fragt, wie im Admin; der Wissenskern und die Pseudonymisierung bleiben wie in `docs/USTA_BEREICHE.md`.

## Betrieb

- Log-Zeilen: `job: "usta_app_push"` (Anzahl zugestellter Nachrichten) und `job: "usta_app_purge"` als `event: "cron_job"`; Fehler als `event: "usta_push"` (`outcome: "failed"` mit dem Grund, `tenant_failed`) und `event: "usta_app"` (`refresh_failed`). Kein Inhalt eines Ereignisses und keine Push-Adresse in einem Log.
- Höchstens 50 Betriebe und 20 Handys je Betrieb pro Cron-Lauf. Gibt es mehr Betriebe mit Handy, nimmt jeder Lauf die 50, die am längsten nicht dran waren (`usta_owner_push_tenants_v1`, Zeitpunkt je Betrieb in `usta_owner_push_state`, gesetzt beim Nehmen, auch wenn nichts gepusht wird oder der Betrieb scheitert); so kommt jeder Betrieb spätestens im übernächsten Lauf dran, solange es nicht mehr als 100 sind.
- Nichts davon wird auf Produktion angewendet, bevor die Migration freigegeben und ausgerollt ist.
