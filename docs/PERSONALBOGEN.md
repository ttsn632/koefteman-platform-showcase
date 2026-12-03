# Personalbogen

Stand: 05.11.2026. Version 1, als Ausnahme vom Feature-Stopp vom 01.11. Wunsch des Inhabers: „Ich will, dass du etwas baust, wo wir den Personalbogen dann haben, wo wir den Mitarbeiter dann im Admin anlegen, damit das dort gebündelt drinsteht. Ganz einfach.“ Seine Entscheidungen vom 05.11.2026 („alles wie empfohlen“):

1. Konfession nur als freiwilliges Kirchensteuer-Kürzel, verschlüsselt.
2. Der Mitarbeiter meldet sich mit seinem eigenen Konto an (Rolle Kasse). Das Kassen-Tablet bleibt auf `kasse@` und zeigt keinen Personalbogen.
3. Usta bekommt nie Zugriff auf Personalbögen.
4. Löschen: Bankverbindung, Aufenthaltstitel, Kirchensteuer, Kinder 3 Monate nach dem Austritt, der Rest am Ende des 6. Kalenderjahres nach dem Austritt (Steuerberater bestätigen lassen). Der Notfallkontakt folgt laut freigegebenem Plan derselben 3-Monats-Regel.
5. Keine Gesundheitsdaten in Version 1.

Drei PRs: Datenbank (Migration `supabase/migrations/202611051001_staff_records.sql`, dazu `supabase/migrations/202611053001_staff_record_status_self.sql` für den Status in der Navigation, Tests `supabase/tests/staff_records/run.sh`), Worker (`apps/admin/src/staffCrypto.ts`, `apps/admin/src/staffModel.ts`, `apps/admin/src/staffApi.ts`, Tests `node --test apps/admin/tests/staff-records.test.mjs`), Oberfläche (`apps/admin/src/StaffPage.tsx`, `apps/admin/src/MyStaffForm.tsx`, `apps/admin/src/staffUiModel.ts`, Tests `node --test apps/admin/tests/staff-ui.test.mjs`; siehe „Oberfläche“). Danach der Arbeitsvertrag (siehe „Arbeitsvertrag“).

## Oberfläche

**Verwaltung → Personal** (nur Inhaber und Admin; Küche, Kasse, Service und Fahrer sehen die Seite nicht):

- **Liste:** Name, E-Mail, Status (eingeladen, in Bearbeitung, abgegeben, geprüft, ausgetreten), Anzahl fehlender Angaben, Eintritt, Austritt und „Löschen fällig“. Die Liste entschlüsselt nichts.
- **Mitarbeiter anlegen:** Vor- und Nachname, Eintrittsdatum, Wochenstunden, Lohnart und Lohn; dazu eine Einladung an die eigene E-Mail des Mitarbeiters (Rolle standardmäßig **Kasse**). Die Einladung geht wie unter Team per E-Mail raus. Die Freigabe der E-Mail in Cloudflare Access (Policy „Nur Inhaber“, `docs/KASSE.md`) bleibt ein Handgriff des Inhabers; das Fenster erinnert daran.
- **Bogen eines Mitarbeiters:** alle Abschnitte (Person, Steuer, Sozialversicherung, Bank, Aufenthalt nur außerhalb von EU/EWR/Schweiz, Ausbildung, Infektionsschutz, Beschäftigung) mit allen Werten im Klartext, fehlende Pflichtangaben markiert. „Bearbeiten“ öffnet den Teil des Arbeitgebers (Name, Beschäftigung, Lohn, Urlaub, Belehrung, „Kopie Aufenthaltstitel liegt vor“). **Geprüft** bei abgegebenen Bögen.
- **Austritt:** Datum eintragen oder ändern, auch in der Zukunft (der Bogen schließt erst an diesem Tag). Danach zeigt die Seite die beiden Löschtermine; ab dem ersten Termin **Sensible Daten löschen**, ab dem zweiten (und jederzeit, solange der Bogen nur eingeladen ist) **Endgültig löschen**, nur für den Inhaber.
- **Verlauf:** das Zugriffsprotokoll des Bogens (wer, wann, was, welche Felder; nie Werte).
- **Stempeluhr-PIN:** persönliche PIN für die Zeiterfassung setzen, ändern oder entfernen (nur als Hash gespeichert, `docs/ZEITERFASSUNG.md`). Endgültig löschen löscht auch die Zeiteinträge des Mitarbeiters (Korrekturen eingeschlossen); der Löschtermin liegt nach den 2 Jahren Aufbewahrung der Arbeitszeiten.
- **Arbeitsvertrag erstellen:** der fertige Arbeitsvertrag aus dem Bogen, zum Drucken oder „Als PDF sichern“ (siehe „Arbeitsvertrag“).
- **PDF drucken:** eine Druckansicht des Bogens mit Unterschriftszeilen; der Browser druckt sie oder sichert sie als PDF. Vorher protokolliert der Worker den Export (`/api/staff/export`, die CSV wird dabei verworfen). **CSV** für einen Bogen oder „CSV für Steuerberater“ für alle in der Liste; daneben stehen die Hinweise zur Übergabe und zum Öffnen in Excel (siehe „Export für den Steuerberater“).

**Mein Personalbogen** (jede Rolle, aber nur, wenn zum angemeldeten Konto ein Bogen gehört; das Kassen-Tablet `kasse@` hat keinen und zeigt die Seite nie):

- Die Abschnitte mit den Feldern des Mitarbeiters, ein kurzer Datenschutzhinweis, „Noch offen: …“ mit den fehlenden Angaben. **Entwurf speichern** jederzeit; **Absenden** nach dem Häkchen „Meine Angaben sind vollständig und richtig“. Gesendet werden nur geänderte Felder.
- Steuer-ID, SV-Nummer und IBAN stehen nach dem Speichern nur mit den letzten 4 Zeichen im Hinweis unter dem leeren Feld; ein neuer Wert überschreibt den alten. Den Teil des Arbeitgebers (Lohn usw.) sieht der Mitarbeiter nicht.
- Solange der Bogen eingeladen oder in Bearbeitung ist, öffnet der Admin für dieses Konto auf „Mein Personalbogen“. Nach dem Austritt ist die Seite nur noch lesbar.
- Beim Start und bei jedem Wechsel von Betrieb oder Rolle fragt der Admin nur, ob es einen eigenen Bogen gibt und welchen Status er hat (`/api/staff/mine-status`). Das entschlüsselt nichts und steht nicht im Verlauf. Die Werte lädt erst die geöffnete Seite „Mein Personalbogen“ (`/api/staff/mine`); erst das steht als „angesehen“ im Verlauf.

Auf beiden Seiten gibt es keinen Agenten: kein Panel, keine Leiste, keinen Knopf „Agent“, kein „Seite teilen“, und von dort geht keine Frage an Usta (`agentModel.ts`, `useKitchenAgent.ts`). Namen von Mitarbeitern stehen nicht in der Suche ⌘K. Die Einladung unter **System → Team** schlägt jetzt ebenfalls **Kasse** als Rolle vor.

## Felder

Die Liste steht in `apps/admin/src/staffModel.ts` (`STAFF_FIELDS`), dort auch die Prüfungen:

- **Mitarbeiter trägt ein:** Name, Geburtsname, Geburtsdatum, Geburtsort und -land, Geschlecht, Staatsangehörigkeit, Anschrift, Telefon, Notfallkontakt (freiwillig), Steuer-ID, Steuerklasse, Kinderfreibeträge, Hauptarbeitgeber, Kirchensteuer-Kürzel (freiwillig), SV-Nummer, Krankenkasse, Kinder unter 25 mit Geburtsdaten, weitere Beschäftigungen, IBAN und Kontoinhaber, bei Staatsangehörigkeit außerhalb von EU/EWR/Schweiz der Aufenthaltstitel, Schul- und Berufsabschluss, Datum der Bescheinigung vom Gesundheitsamt.
- **Inhaber/Admin trägt ein:** Eintrittsdatum, Wochenstunden, Tätigkeit, Beschäftigungsart, Arbeitstage, Arbeitsort, befristet bis, Probezeit, Lohnart und Betrag, Urlaubstage, Datum der Belehrung, „Kopie Aufenthaltstitel liegt vor“; freiwillig für den Arbeitsvertrag: Arbeit an Wochenenden, Arbeit an Feiertagen, Spätschichten bis (Uhrzeit). Diese drei liegen im verschlüsselten Teil des Arbeitgebers und zählen nie als fehlend.
- **Prüfungen:** Steuer-ID (11 Ziffern, Ziffernregel, Prüfziffer nach ISO 7064 MOD 11,10), SV-Nummer (12 Zeichen, Prüfziffer), IBAN (Modulo 97, deutsche IBAN 22 Zeichen). Fehler kommen je Feld auf Deutsch zurück, ohne den Wert.
- **Fehlende Angaben:** der Worker berechnet bei jedem Speichern die Namen der noch fehlenden Pflichtfelder (`missing_fields`, nur Namen). Abschicken geht auch mit Lücken, z. B. wenn die SV-Nummer noch nicht vergeben ist; die Liste zeigt die Lücken.

## Verschlüsselung

Alles außer Namen, Status und den Datumsfeldern liegt in drei verschlüsselten Umschlägen (`employee_ct`, `employee_sensitive_ct`, `employment_ct`). Der Admin-Worker verschlüsselt vor dem RPC-Aufruf und entschlüsselt danach (`staffCrypto.ts`):

- AES-256-GCM (WebCrypto), für jedes Speichern ein neuer Zufalls-IV.
- Format `v1.<key-id>.<iv>.<ciphertext>` (base64url), so wie die Datenbank es prüft.
- Zusätzlich authentifiziert: Betrieb, Personalbogen und Umschlag. Ein Umschlag, der in einen anderen Bogen, einen anderen Betrieb oder einen anderen Umschlag kopiert wird, lässt sich nicht öffnen.
- Der Schlüssel steht nur im Worker-Secret `STAFF_DATA_KEY`, nie in der Datenbank, im Repo, in einer Antwort oder einer Logzeile.

Datenbank, Backups, Supabase-Dashboard, Plattform-Konsole und jeder KI-Weg sehen nur Zeichensalat.

## Runbook: STAFF_DATA_KEY setzen

Format: `<key-id>:<base64 von 32 Zufallsbytes>`, z. B. Key-ID `k1`. Mehrere Einträge durch Komma getrennt (nur beim Schlüsselwechsel); der erste verschlüsselt, alle entschlüsseln. Ohne Secret funktionieren nur die Liste und der Status für die Navigation; Lesen und Speichern antworten mit 503 `staff_key_missing`.

1. Reihenfolge beim ersten Mal: zuerst die Migration, dann der Worker-Deploy, dann das Secret, erst danach speichert jemand einen Bogen.
2. Schlüssel erzeugen und **zuerst** im Passwort-Manager des Inhabers ablegen (Eintrag „Köfteman STAFF_DATA_KEY Produktion“), mit der Key-ID davor:
   ```sh
   echo "k1:$(openssl rand -base64 32)"
   ```
   Den Wert nicht in Chats, Tickets, Mails oder Dateien im Repo kopieren.
3. Secret setzen; wrangler fragt den Wert verdeckt ab, den Eintrag aus dem Passwort-Manager einfügen:
   ```sh
   npx wrangler secret put STAFF_DATA_KEY --config apps/admin/wrangler.jsonc --env=""
   ```
   Staging bekommt einen **eigenen** Schlüssel (eigener Passwort-Manager-Eintrag): `npx wrangler secret put STAFF_DATA_KEY --config apps/admin/wrangler.jsonc --env staging`.
   Achtung (`docs/CLOUDFLARE_DEPLOYMENT.md`): ein Secret setzen erstellt sofort ein neues Deployment der aktiven Version.
4. Prüfen: im Admin einen Test-Bogen speichern und wieder öffnen. Antwortet der Worker `staff_key_invalid`, stimmt das Format nicht (Key-ID, Doppelpunkt, genau 32 Bytes base64).

**Schlüsselwechsel:** neuen Schlüssel erzeugen und mit neuer Key-ID **vorne** einsetzen, den alten dahinter lassen: `k2:<neu>,k1:<alt>`. Jedes Speichern schreibt den Bogen mit `k2` neu. Den alten Eintrag erst entfernen, wenn kein Bogen mehr mit `k1` geschrieben ist; bis dahin bleibt er auch im Passwort-Manager.

**Schlüssel verloren:** die verschlüsselten Angaben sind nicht wiederherstellbar. Neuen Schlüssel mit **neuer** Key-ID setzen (nie eine alte Key-ID für einen anderen Schlüssel verwenden). Teile mit der alten Key-ID zeigt der Worker als „nicht lesbar“ (`unreadable`) und zählt sie als fehlend; Mitarbeiter und Inhaber tragen sie neu ein. Der Steuerberater hat nach dem Export die maßgebliche Kopie. Steht unter einer bekannten Key-ID ein anderer Schlüssel, öffnet sich nichts und der Worker verweigert jedes Speichern (`staff_decrypt_failed`), damit nichts überschrieben wird.

## Worker-Endpunkte

Alle `POST`, Prüfung über `authorizeTenant`, danach prüfen die RPCs den Aufrufer erneut und schreiben das Zugriffsprotokoll (`staff_record_events`: wer, wann, welche Feldnamen, nie Werte).

| Pfad | Wer | RPC |
|---|---|---|
| `/api/staff/list` | Inhaber, Admin | `list_staff_records_v1` (nur Klartext-Spalten, nichts entschlüsselt) |
| `/api/staff/create` | Inhaber, Admin | Team-Einladung (`create_tenant_invitation_v1`, Rolle standardmäßig Kasse) oder vorhandenes Mitglied, dann `create_staff_record_v1` und `save_staff_record_employment_v1` |
| `/api/staff/get` | Inhaber, Admin | `staff_record_for_manager_v1` (alle Werte, protokolliert als `viewed` mit den Feldnamen) |
| `/api/staff/events` | Inhaber, Admin | `staff_record_events_v1` (Verlauf) |
| `/api/staff/save-employment` | Inhaber, Admin | `save_staff_record_employment_v1` |
| `/api/staff/check`, `/api/staff/reopen` | Inhaber, Admin | `set_staff_record_status_v1` (`checked` / `in_progress`) |
| `/api/staff/exit` | Inhaber, Admin | `staff_record_exit_v1` |
| `/api/staff/delete-sensitive` | Inhaber, Admin | `delete_staff_record_sensitive_v1` |
| `/api/staff/delete` | Inhaber | `delete_staff_record_v1` |
| `/api/staff/export` | Inhaber, Admin | `export_staff_records_v1`, Antwort als CSV-Download |
| `/api/staff/mine-status` | jede Rolle, nur eigener Bogen | `staff_record_status_for_self_v1`: nur `{linked, status}` für Navigation und Startseite, nichts entschlüsselt, kein Eintrag im Protokoll; ohne Bogen `{linked:false}` |
| `/api/staff/mine` | jede Rolle, nur eigener Bogen | `staff_record_for_self_v1` (die eigenen Werte, protokolliert als `viewed`), nur beim Öffnen von „Mein Personalbogen“; ohne Bogen `{linked:false}` |
| `/api/staff/save-self` | jede Rolle, nur eigener Bogen | `save_staff_record_self_v1` (Entwurf oder Abschicken) |
| `/api/staff/contract` | Inhaber, Admin | `staff_record_for_manager_v1` (nur die Werte des Arbeitsvertrags, protokolliert als `viewed` mit deren Feldnamen und der Markierung `contract`), dann `staff_employer_v1` (Name und Adresse des Betriebs, Name des Inhabers) |
| `/api/staff/save-employer` | Inhaber, Admin | `save_staff_employer_v1` (Name des Inhabers für den Arbeitsvertrag; leer löscht ihn) |

- Der Mitarbeiter sieht Steuer-ID, SV-Nummer und IBAN nach dem Speichern nur mit den letzten 4 Zeichen. Er kann sie überschreiben, aber nicht im Ganzen zurücklesen. Den Teil des Inhabers sieht er nicht.
- Speichern liest den Bogen vorher (Protokoll `viewed`), damit nicht mitgeschickte Felder erhalten bleiben und die fehlenden Angaben neu berechnet werden.

## Arbeitsvertrag

Wunsch des Inhabers (23.11.2026): ein Knopf „Arbeitsvertrag erstellen“, der aus dem Personalbogen einen fertigen, druckbaren Arbeitsvertrag erzeugt, ohne Handeintrag; die Paragraphen § 1 bis § 13 seiner Vorlage genau so, nur mit den Werten aus dem Bogen; mandantenfähig.

- **Vorlage:** `apps/admin/src/staffContract.ts`, nur mit Platzhaltern (keine echten Namen, Adressen oder Gehälter). Der Text von § 1 bis § 13 steht dort wörtlich; nur diese Stellen hängen von den Werten ab:
  - § 1: „besteht seit dem“ (Eintritt heute oder früher) oder „beginnt am“ (Eintritt in der Zukunft); „auf unbestimmte Zeit geschlossen“ oder „bis zum … befristet. Es kann auch vor Ablauf der Befristung nach § 11 ordentlich gekündigt werden.“ (§ 15 Abs. 4 TzBfG); „Eine Probezeit wird nicht vereinbart.“ oder „Die ersten N Monate gelten als Probezeit; in dieser Zeit kann das Arbeitsverhältnis mit einer Frist von zwei Wochen gekündigt werden.“ (§ 622 Abs. 3 BGB). Die Sätze für befristet, Probezeit und „beginnt am“ stehen so nicht in der Vorlage (Anwalt prüfen); der Wortlaut ist vom Betrieb freigegeben (23.11.2026). Ist die Probezeit leer, steht dort „fehlt“; nur eine eingetragene 0 ergibt „Eine Probezeit wird nicht vereinbart.“ Auf der Vertragsseite steht (nicht im Druck) der Hinweis „Befristung muss vor Arbeitsbeginn schriftlich vereinbart sein; Vertrag im Zweifel rechtlich prüfen lassen.“
  - § 2: Tätigkeit und Arbeitsort („Arbeitsort ist …“, das Feld so eintragen, wie es im Satz stehen soll).
  - § 3: Wochenstunden; der Satz „Der Arbeitnehmer erklärt sich bereit, im Rahmen des Dienstplans auch an Wochenenden und Feiertagen sowie in Spätschichten bis 22:00 Uhr zu arbeiten.“ nur mit den freiwilligen Feldern und nur mit den gewählten Teilen.
  - § 4: „ein monatliches Bruttogehalt von …“ (Monatslohn) oder „einen Bruttostundenlohn von …“ (Stundenlohn).
  - § 5: Urlaubstage und die Arbeitstage pro Woche („bezogen auf eine Fünf-Tage-Woche“).
- **Arbeitgeber:** Name und Adresse des Betriebs aus Einstellungen → Betrieb (`tenants`), der Name des Inhabers (unterschreibt als Arbeitgeber) aus dem Feld auf der Vertragsseite. Er liegt in `staff_employer_details` (Migration `supabase/migrations/202611231901_staff_contract_employer.sql`), nicht in `tenants`, weil der Shop die Betriebsdaten ohne Anmeldung liest. Die Tabelle ist wie `staff_records` für jede Data-API-Rolle gesperrt.
- **Fehlt etwas** (im Bogen oder beim Betrieb), steht an der Stelle ein sichtbares „fehlt: …“ statt einer leeren Linie, auch im Ausdruck; darüber nennt die Seite alle fehlenden Angaben. Kein Wert wird erfunden.
- **Schutz:** wie „Bogen eines Mitarbeiters“ nur Inhaber und Admin. Der Worker entschlüsselt nur die Felder des Vertrags (nie Bank, Aufenthalt, Kirchensteuer, Kinder, Steuer-ID oder SV-Nummer) und protokolliert das als `viewed` mit diesen Feldnamen; der Verlauf zeigt „Arbeitsvertrag erstellt“. Der Vertrag entsteht im Browser und wird nicht gespeichert, kein Agent, keine KI, kein externer Dienst. Drucken öffnet den Druckdialog des Browsers (A4, „Als PDF sichern“).
- Ort und Datum der Unterschrift bleiben wie in der Vorlage eine Linie zum Ausfüllen beim Unterschreiben.
- Tests: `node --test apps/admin/tests/staff-contract.test.mjs` (Text und Varianten), `apps/admin/tests/staff-records.test.mjs` (Endpunkte), `apps/admin/tests/staff-ui.test.mjs` (Seite), `supabase/tests/staff_records/run.sh` (S-11).

## Usta und KI bleiben draußen

- Jeder `/api/staff/*`-Aufruf mit `source: 'ai'` bekommt 403, bevor der Worker das Token oder die Datenbank anfragt; die RPCs lehnen `ai` zusätzlich ab (`ai_refused`).
- Kein Endpunkt steht in einer Werkzeugliste von Usta, es gibt keinen Usta-Bereich für Personal (`docs/USTA_BEREICHE.md`), die Tabellen sind für jede Data-API-Rolle gesperrt.
- Logzeilen tragen nur Codes (`api_request` mit Route, Status, Fehlerklasse), nie Werte.

## Export für den Steuerberater

`/api/staff/export` liefert eine CSV (UTF-8 mit BOM, `;`, deutsche Spaltennamen und Datumsformate, Excel-tauglich; Zellen, die mit `=`, `+`, `-` oder `@` beginnen, bekommen ein Hochkomma). Sie wird nicht gespeichert und nicht vom System verschickt. Übergabe über das Portal des Steuerberaters (z. B. DATEV Unternehmen online) oder persönlich, nicht als normale E-Mail.

Die lesbare Fassung ist das PDF. Die CSV enthält die Werte exakt als Text, für den Import beim Steuerberater. In Excel nicht per Doppelklick öffnen, sondern über **Daten → Aus Text/CSV** und dabei die Spalten „PLZ“, „Telefon“ und „Notfallkontakt Telefon“ als **Text** einstellen. Sonst verschwinden führende Nullen (z. B. PLZ `01067`), und das Hochkomma vor `+49`-Nummern (Schutz vor Formeln) ist sichtbar; das ist so gewollt.
