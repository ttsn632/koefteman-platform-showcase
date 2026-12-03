# Chef-Briefing und Chef-Chat

Jeden Morgen meldet sich Usta beim Inhaber mit einem kurzen Bericht über den Vortag: per E-Mail und als erste Nachricht im Usta-Chat des Admins. Inhaber und Admins wählen außerdem, ob der Admin klassisch startet oder im **Chef-Chat** (Usta-Chat mit dem Briefing oben).

**Entscheidung (Captain, 02.12.2026):** „muss fertig sein“ vor dem Videodreh; „ohne meta“: Der Chef-Chat läuft über das E-Mail-Briefing und den Usta-Chat in Admin und App, **nicht über WhatsApp oder Meta**. Lücke P18 der MVP-Analyse.

## Was im Briefing steht

Alles wird in SQL aus vorhandenen Daten gerechnet (`owner_briefing_facts`, Migration `202612021001_owner_briefing.sql`). Es gibt keinen Modellaufruf und keine Daten an einen KI-Dienst. Berichtet wird der Vortag in der Zeitzone des Betriebs (`tenants.timezone`).

| Zeile | Quelle | Link im Admin |
|---|---|---|
| Umsatz und Bestellungen, nach Kanal (Online, Theke, Telefon, Kiosk), gegen denselben Wochentag der Vorwoche, Stornos | `orders`; Umsatz zählt wie die Übersicht (`countsAsRevenue`) | Statistiken |
| Zahlungshinweise ohne Entscheidung | wie Betriebsalarm (`payment_late_confirmed_at`, `payment_on_cancelled_at`) | Bestellungen |
| Bestellungen der letzten 7 Tage, die nicht abgeschlossen sind, davon unbezahlt | `orders` (ohne Online-Bestellungen, deren Zahlung nie kam) | Bestellungen |
| Fehlende HACCP-Runden (Öffnung/Schluss) je Kühlgerät, Werte außerhalb des Grenzwerts | `haccp_*`, nur an Öffnungstagen und nur Runden, an die die Küchen-App erinnert | Temperaturen |
| Neue Belege und Briefe, Belege zur Prüfung, nicht an die Buchhaltung gesendete | `accounting_documents` (Z-Berichte zählen nicht als neu) | Belege |
| Personalbögen zu prüfen bzw. noch nicht ausgefüllt | `staff_records` (ohne Ausgetretene) | Personal |
| Arbeitsstunden | noch `null`; kommt mit der Zeiterfassung (Feld `staff.hours`) | Personal |
| Z-Bericht abgelegt oder fehlt | nur mit verbundenem HelloCash | Belege |

**Datenschutz:** nur Zahlen, Summen und die Namen von Kühlgeräten. Keine Namen, E-Mail-Adressen, Telefonnummern, Adressen oder Notizen von Gästen, keine Absender oder Betreffzeilen von Belegen, keine Namen oder Kürzel von Mitarbeitern (SQL-Test B-03). Usta meldet nur und schlägt vor. Jede Zeile führt auf die Seite, auf der ein Mensch handelt. Geändert wird nichts.

## Admin

- **Chef-Chat** (Seite `chef`, Gruppe Betrieb, nur Inhaber und Admins): das Briefing, „Schnell zu“ und die Einstellungen. Rechts der Usta-Chat dieser Seite. Neue Bestellungen erscheinen dort als Karte wie auf der Übersicht.
- **Übersicht:** Für Inhaber und Admins ersetzt die Karte „Chef-Briefing“ den bisherigen Platzhalter „Agent-Briefing“. Andere Rollen sehen den Platzhalter wie bisher.
- **Usta-Chat:** Auf Übersicht und Chef-Chat steht das Briefing als erste Nachricht über dem Gespräch, auch solange Usta selbst nicht freigeschaltet ist. Es wird alle 15 Minuten neu gelesen und nicht im Chatverlauf gespeichert.
- **Einstellungen (Chef-Chat → Einstellungen):**
  - Startseite „Admin“ oder „Chef-Chat“, je Person und Betrieb.
  - „Briefing jeden Morgen per E-Mail“ an die eigene Anmelde-Adresse, je Person (Opt-in, standardmäßig aus).
  - Uhrzeit 5–11 Uhr, je Betrieb (Standard 7 Uhr).
  - Jede Änderung steht im Verlauf (`tenant_admin_audit_events`, `briefing.*`), ohne Adresse.
- **Startseite:** Mit „Chef-Chat“ öffnet der Admin bei jedem Laden den Chef-Chat. Ein Link aus der E-Mail (`?ansicht=<seite>`) und ein noch offener eigener Personalbogen haben Vorrang. Die Seite des Links öffnet sich nur, wenn die Rolle sie sehen darf.

RPCs (alle mit `tenant_id`, RLS und Rollenprüfung in der Datenbank):

| RPC | Wer |
|---|---|
| `owner_briefing_v1(tenant)` | Inhaber, Admin; immer der Vortag in der Zeitzone des Betriebs |
| `get_owner_briefing_settings_v1(tenant)` | jedes Mitglied; andere Rollen bekommen nur `available: false` |
| `set_owner_briefing_settings_v1(tenant, settings, source)` | Inhaber, Admin eines aktiven Betriebs |
| `claim_owner_briefings_v1`, `record_owner_briefing_run_v1` | nur Service-Role (Admin-Worker) |

## E-Mail

Der Cron des Admin-Workers (alle 5 Minuten, `scheduledOwnerBriefings`) holt die fälligen Betriebe:

- **Fällig:** ab der eingestellten Stunde in der Zeitzone des Betriebs, bis 12 Uhr, einmal am Tag.
- **Empfänger:** nur Inhaber und Admins mit Opt-in.
- **Versand:** eine E-Mail je Person über Resend, mit Idempotency-Key `owner-briefing/<tenant>/<tag>/<user>`. Beim erneuten Versuch rechnet die Datenbank die Zahlen neu; wer die E-Mail schon hat, bekommt sie nicht noch einmal. Resend antwortet dann mit der ersten E-Mail oder mit 409 (Key schon benutzt), und beides zählt als gesendet.
- **Fehler:** Ist Resend nicht erreichbar (oder antwortet mit 429 oder 5xx, oder der Lauf bricht ab: `exception`), wird der Tag zurückgegeben und eine Stunde später erneut versucht, bis 12 Uhr. Andere Fehler (`recipient_invalid`, `facts_invalid`, `resend_4xx`, z. B. 403/422 bei nicht bestätigter Absender-Domain) werden nicht wiederholt. Chef-Chat → Einstellungen kündigt einen neuen Versuch nur an, solange er vor 12 Uhr noch kommt (`lastRun.retrying`), und sagt sonst, was zu prüfen ist.
- **Logs:** Sie enthalten nur IDs, Zähler und Codes (`event: "cron_job"`, `job: "owner_briefing"`), nie eine Adresse.

Betreff: `Chef-Briefing <Betrieb>: <Wochentag, TT.MM.> · <Umsatz> · <n> Punkte offen`. Der Text kommt als Klartext und als HTML (`ownerBriefingModel.ts` `briefingEmail`). Er enthält Links in den Admin und einen Link zu den Einstellungen.

### Einrichtung (nur durch den Inhaber, nichts davon ist automatisch aktiv)

1. Migration `supabase/migrations/202612021001_owner_briefing.sql` mit dem nächsten Release anwenden (`docs/security/DEV-002-RELEASE-RUNBOOK.md`). Sie ist in diesem Branch **nicht** auf Produktion angewendet.
2. Admin-Worker:
   - `RESEND_API_KEY` ist schon gesetzt (Einladungen, Belege).
   - Absender: optional das neue Secret oder die Variable **`BRIEFING_FROM`** („Name <adresse>“ auf einer in Resend verifizierten Domain). Ohne sie gilt `INVITATION_FROM`. Für Fremdbetriebe einen neutralen Absender wählen, keinen „Köfteman“-Text.
   - `ADMIN_URL` steht in `apps/admin/wrangler.jsonc` (`https://admin.koefteman.example`, Staging `https://test-admin.koefteman.example`). Ohne `ADMIN_URL` kommt die E-Mail ohne Links.
3. Ohne `RESEND_API_KEY` oder Absender wird kein Briefing beansprucht und nichts gesendet. Admin und Chef-Chat zeigen das Briefing trotzdem.

## Tests

- `supabase/tests/owner_briefing/run.sh`: Docker, ohne Netz, nur synthetische Daten. Abgedeckt sind Rechte, Zahlen des Tages, keine personenbezogenen Daten, Mandantentrennung, Rollen, Einstellungen mit Audit und der Morgenlauf.
- `apps/admin/tests/owner-briefing.test.mjs`: Zeilen, E-Mail, Links, Einstellungen, Karte, Chat-Nachricht und Seite.

## Später

- Web-Push in der Usta-App bzw. PWA.
- Arbeitsstunden aus der Zeiterfassung (`staff.hours`).
- Weitere Sprachen der E-Mail.
- Ein abendliches Briefing.
- WhatsApp oder Telegram nur nach einer neuen Entscheidung des Captains (neuer Unterauftragsverarbeiter).
