# Zeiterfassung (Stempeluhr mit PIN und Monatsliste)

Stand: 02.12.2026. Auftrag: „Zeiterfassung muss vor dem Videodreh fertig sein“. Arbeitszeiten aufzuschreiben fehlte bisher
(Lückenbericht P10) und ist in der Gastronomie Pflicht. Version 1: eine Stempeluhr mit persönlicher PIN am Küchen-Tablet
und eine Monatsliste je Mitarbeiter für Steuerberatung und Lohn. Mandantenfähig: alles hängt an `tenant_id`, jede
Funktion prüft Betrieb und Rolle.

Migration: `supabase/migrations/202612021401_staff_time_clock.sql` (spielt der Inhaber in Produktion ein, siehe
„Einrichtung“).

## Stempeluhr

- **Wo:** nur an den gemeinsamen Geräten: Küchen-Tablet (`kueche.<domain>`, Reiter **Stempeluhr**, `#stempeluhr`) und
  Kassen-Tablet (`kasse@`, im Admin unter **Betrieb → Arbeitszeiten**). Stempeln dürfen nur die Konten der Rollen Küche
  und Kasse eines aktiven Betriebs; die persönliche PIN sagt, wer stempelt. Persönliche Konten (Inhaber, Admin, Service)
  stempeln nie, damit niemand vom eigenen Gerät aus (z. B. von zu Hause) Kommen bucht. Inhaber und Admin sehen unter
  Betrieb → Arbeitszeiten nur die Monatsliste mit Korrekturen.
- **Ablauf:** Namen antippen → **Kommen** (wer nicht da ist), **Pause** oder **Gehen** (wer da ist), **Pause beenden**
  oder **Gehen** (wer in Pause ist) → eigene PIN auf dem Ziffernfeld (auch über eine Tastatur) → „Kommen 09:02 Uhr
  gebucht.“ Nach 5 Sekunden (bzw. 30 Sekunden ohne Eingabe) zeigt die Uhr wieder die Namen, damit niemand für die
  nächste Person stempelt.
- **Zeit:** immer die Uhrzeit des Servers, nie die des Tablets. Gehen während einer Pause beendet die Pause im selben
  Moment.
- **Kacheln:** Vorname und Anfangsbuchstabe des Nachnamens („Ayse K.“), Stand („da seit 09:02“, „in Pause seit 12:30“,
  „nicht da“). Es erscheinen nur Mitarbeiter mit Personalbogen und PIN, die noch nicht ausgetreten sind (Austritt heute
  oder später).
- **Gehen vergessen:** Ist eine Schicht nach 16 Stunden noch offen, gilt die Person als gegangen; die Uhr bietet wieder
  „Kommen“ an und die Monatsliste zeigt „Gehen fehlt“, bis Inhaber oder Admin es nachtragen.
- **Falsche PIN:** „PIN falsch. Noch N Versuche.“ Nach 5 falschen PINs in Folge ist die Stempeluhr für diese Person
  15 Minuten gesperrt, jede weitere Sperre doppelt so lange (höchstens 24 Stunden). Eine richtige PIN setzt den Zähler
  zurück, eine neue PIN hebt die Sperre auf.

## PIN (Verwaltung → Personal)

Inhaber und Admins öffnen einen Mitarbeiter und setzen im Kasten **Stempeluhr-PIN** die PIN (zweimal eingeben): 4 bis 6
Ziffern, nicht alle gleich und keine gerade Folge (1111, 1234, 9876 werden abgelehnt). Gespeichert wird nur ein
bcrypt-Hash (`pgcrypto`), nie die PIN; niemand kann sie zurücklesen. „PIN entfernen“ nimmt die Person von der Uhr. Die PIN
der Person persönlich sagen, nicht per Chat oder Mail. Ohne Personalbogen gibt es keine PIN: Wer stempeln soll, wird
zuerst unter Personal angelegt.

## Monatsliste und Korrekturen (Inhaber und Admin)

**Betrieb → Arbeitszeiten** (für Inhaber und Admin nur die Monatsliste, keine Stempeluhr):

- Monat wählen. Kennzahlen: Mitarbeiter, Arbeitszeit gesamt (Std.:Min. und dezimal), unvollständige Schichten, Hinweise.
- **Übersicht** je Mitarbeiter: Arbeitstage, Arbeitszeit, Pausen, Hinweise, „keine PIN gesetzt“. **Öffnen** zeigt jede
  Schicht (Datum, Kommen, Gehen, Pausen in Minuten, Arbeitszeit, Hinweise, „korrigiert“) und die Summen.
- Eine Schicht gehört zum Tag, an dem sie beginnt (Zeitzone des Betriebs), auch über Mitternacht.
  Arbeitszeit = Gehen − Kommen − Pausen. Eine laufende Schicht zählt bis jetzt („läuft“).
- **Hinweise** (Orientierung, keine Rechtsberatung; Ausnahmen wie § 5 Abs. 2 und § 7 ArbZG oder ein Tarifvertrag prüft der
  Betrieb selbst):
  - „Gehen fehlt“, „Kommen fehlt“, „Pause ohne Ende“: der Eintrag ist unvollständig, bitte korrigieren;
  - „über 10 Std. (§ 3 ArbZG)“: mehr als 10 Stunden Arbeit an einem Tag;
  - „Pause zu kurz (§ 4 ArbZG)“: mehr als 6 Stunden mit weniger als 30 Minuten Pause bzw. mehr als 9 Stunden mit weniger
    als 45 Minuten; es zählen nur Pausen ab 15 Minuten;
  - „Ruhezeit unter 11 Std. (§ 5 ArbZG)“: zwischen dem Ende eines Arbeitstags und dem Beginn des nächsten.
- **CSV** (alle oder der geöffnete Mitarbeiter): Excel auf Deutsch (UTF-8 mit BOM, Semikolon, Dezimalkomma); eine Zeile je
  Schicht (Mitarbeiter, Datum, Tag, Kommen, Gehen, Pausen in Minuten, Arbeitszeit Std.:Min. und dezimal, Status,
  korrigiert, Hinweise) und eine Zeile „Summe <Monat>“ je Mitarbeiter. Zellen, die mit `=`, `+`, `-` oder `@` beginnen,
  bekommen ein Hochkomma. Die CSV wird nicht gespeichert und nicht verschickt; Übergabe an die Steuerberatung wie beim
  Personalbogen (Portal oder persönlich).
- **Drucken / Als PDF sichern:** Browser-Druck (A4 hoch, keine PDF-Bibliothek). Bei „alle“ zuerst eine Übersicht, dann je
  Mitarbeiter ein Arbeitszeitnachweis mit allen Schichten, Summen, Korrekturen und Unterschriftszeilen für Mitarbeiter
  und Arbeitgeber.
- **Korrigieren** (je Schicht) oder **Eintrag nachtragen**: einen Eintrag ändern (Art, Datum und Uhrzeit), stornieren
  (z. B. aus Versehen gestempelt) oder einen fehlenden nachtragen. Eine **Begründung** ist Pflicht (3 bis 300 Zeichen),
  Zeiten in der Zukunft gehen nicht. **Nichts wird geändert oder gelöscht:** Jede Korrektur ist ein neuer Eintrag, der den
  alten ersetzt; der alte bleibt im Protokoll. Der Kasten **Korrekturen** zeigt je Korrektur wann, wer (Konto und Rolle),
  Art (nachgetragen, geändert, storniert), vorher, nachher und die Begründung; das steht auch im Ausdruck.

Kein Agent auf diesen Seiten. Usta liest und schlägt nur über den Chat anderer Seiten vor (Bereich „Arbeitszeiten“, seit
`202612030101`, für jeden Betrieb aus, bis der Betreiber ihn freigibt; `docs/USTA_ARBEITSZEITEN_HACCP.md`): lesen über
`usta_staff_time_v1` (Namen und Stempelzeilen, keine Begründung, kein Konto, kein Feld des Personalbogens), ändern nur als
Karte, die die Person bestätigt; dann läuft `correct_staff_time_v1` mit Quelle `ai` (nur Inhaber und Admin mit `propose` im
Bereich, dieselben Prüfungen, die Zeile trägt `via_usta`). Alle anderen Funktionen der Stempeluhr lehnen die Quelle `ai` ab
(`ai_refused`).

## Datenbank

- `staff_time_pins`: je Mitarbeiter und Betrieb der bcrypt-Hash der PIN, wann und von wem gesetzt, Fehlversuche und
  Sperre. Gehört zum Personalbogen (`staff_records`); wird der Bogen gelöscht, ist auch die PIN weg.
- `staff_time_entries`: das Protokoll, **nur anfügen**. Arten `clock_in`, `break_start`, `break_end`, `clock_out`. Ein
  Eintrag der Uhr (`origin = 'clock'`) hat immer Serverzeit (`occurred_at = entered_at`, von der Tabelle erzwungen). Eine
  Korrektur (`origin = 'correction'`) hat immer eine Begründung; `replaces_id` zeigt auf den ersetzten Eintrag
  (höchstens einmal je Eintrag), `is_void` storniert ihn. Wer und wann: `recorded_by`, `recorded_role`, `entered_at`.
  Es zählt jeder Eintrag, der nicht storniert und nicht ersetzt ist.
- Beide Tabellen sind für **jede** Data-API-Rolle gesperrt (`anon`, `authenticated`, `service_role`; RLS an). Zugriff
  nur über diese Funktionen (je Aufruf Betrieb, Rolle und aktiver Betrieb geprüft):

  | Funktion | Wer | Was |
  |---|---|---|
  | `time_clock_roster_v1` | Kasse, Küche | Kacheln der Uhr |
  | `time_clock_punch_v1` | Kasse, Küche | stempeln mit PIN |
  | `set_staff_time_pin_v1` | Inhaber, Admin | PIN setzen oder entfernen |
  | `staff_time_pins_v1` | Inhaber, Admin | wer eine PIN hat (nie der Hash) |
  | `staff_time_month_v1` | Inhaber, Admin | Mitarbeiter und alle Einträge eines Monats mit Korrekturen |
  | `correct_staff_time_v1` | Inhaber, Admin | nachtragen, ändern, stornieren (neuer Eintrag mit Begründung) |

- Fahrer und Konten anderer Betriebe werden abgelehnt; ein Mitarbeiter eines anderen Betriebs ist „nicht gefunden“.

## Aufbewahrung und Rechtliches (Orientierung)

- Gaststätten fallen unter § 2a SchwarzArbG: Beginn, Ende und Dauer der täglichen Arbeitszeit **aller** Beschäftigten
  spätestens nach 7 Tagen aufzeichnen und **mindestens 2 Jahre** aufbewahren (§ 17 MiLoG). Kioske (Einzelhandel): Pflicht
  nach § 17 MiLoG für Minijobber. Seit BAG 1 ABR 22/21 (13.09.2022) gilt zudem eine allgemeine Pflicht zur Zeiterfassung.
- Es gibt **keine** automatische Löschung. Die Zeiteinträge eines Mitarbeiters (auch die Korrekturen) werden zusammen mit
  seinem Personalbogen gelöscht, wenn der Inhaber ihn **endgültig löscht** (`delete_staff_record_v1`, in derselben
  Transaktion). Das geht erst ab dem Löschtermin des Bogens (Ende des 6. Kalenderjahres nach dem Austritt, also lange nach
  den 2 Jahren) oder solange der Bogen noch „eingeladen“ ist.
- Zeitbuchungen sind Beschäftigtendaten (Art. 6 Abs. 1 lit. c DSGVO, gesetzliche Pflicht). Sie gehören wie der
  Personalbogen als Datenkategorie „Mitarbeiterdaten“ in den AV-Vertrag mit dem Betrieb.

## Einrichtung durch den Inhaber

1. Migration `supabase/migrations/202612021401_staff_time_clock.sql` einspielen (Release-Runbook
   `docs/security/DEV-002-RELEASE-RUNBOOK.md`), dann den PR mergen. Neue Secrets gibt es keine.
2. Unter Verwaltung → Personal je Mitarbeiter eine PIN setzen und ihm persönlich sagen.
3. Am Küchen-Tablet den Reiter **Stempeluhr** öffnen. Ohne PIN erscheint dort der Hinweis, wo man sie setzt.

## Nicht enthalten

Dienstplan, Stempeln am eigenen Handy, Übergabe als Lohn-Paket an die Steuerberatung (CSV/PDF gibt es zum Herunterladen),
Prüfung gegen Minijob-Grenze und Mindestlohn, automatische Löschung nach Ablauf der Frist.

## Tests

- `supabase/tests/staff_time_clock/run.sh` (Docker, ohne Netzwerk, nur Testdaten): Rechte (Tabellen für jede Rolle zu),
  PIN nur als Hash und nur durch Inhaber/Admin, leichte PINs abgelehnt, Kacheln je Rolle und Betrieb, Ablauf Kommen/Pause/
  Gehen, Serverzeit und wer, Sperre nach falschen PINs, offene Schicht nach 16 Stunden, Korrekturen mit Begründung und
  vorher/nachher, kein Ändern oder Löschen über die Data API, Monatsdaten, KI abgelehnt, Endgültig löschen des
  Personalbogens nimmt seine Einträge mit (anderer Betrieb unberührt).
- `apps/admin/tests/time-clock-model.test.mjs`: Knöpfe je Stand, PIN-Regeln, Antworten der Uhr, zählende Einträge nach
  Korrekturen, Korrekturprotokoll, Schichten und Pausen, Hinweise nach ArbZG, Monatssummen, CSV, Zeitzone.
- `apps/admin/tests/time-clock-ui.test.mjs`: die Stempeluhr in jsdom (Name, Kommen, PIN, Bestätigung, falsche PIN), der
  Reiter Stempeluhr auf dem Küchen-Host und die Monatsliste mit Korrektur.
