# Kundenkonto: Altersregel und Eltern-Bestätigung

Neue Kundenkonten fragen nach dem Alter, ohne Geburtsdatum und ohne Ausweis. Seit `202611251851` (Inhaber, 25.11.2026: „mach ab heute so, dass die user die ein account erstellen alter angeben müssen“) fragt **jede** Konto-Erstellung (Mein Konto, Kasse, `/gewinnspiel`, `/schueler`, Google/Apple beim ersten Öffnen von Mein Konto) nach dem Alter; seit `202612011001` (Inhaber, 01.12.2026: „bitte frage nach seinem alter also von jedem kunden und nicht nach einer range“) als **Alter in Jahren** (Zahlenfeld, Pflicht, ganze Zahl von 10 bis 110) statt „Unter 14“ / „14–15“ / „16–17“ / „18 oder älter“. Die Altersgruppe leitet die Datenbank aus dem Alter ab (14 oder 15 → `14_15`, 16 oder 17 → `16_17`, ab 18 → `18_plus`; unter 14 kein Konto), und alle Regeln lesen weiter die Gruppe. Ab 16 ist das Konto sofort aktiv. Mit 14 oder 15 ist es erst aktiv, wenn ein Elternteil oder Erziehungsberechtigter per E-Mail-Link zugestimmt hat (Double-Opt-in). Unter 14 gibt es kein Konto. Die Schüler-Registrierung auf `/schueler` nutzt dieselbe Eltern-Bestätigung nur für das Konto von 14/15. Das Gewinnspiel ist seit `202611172001` für alle ab 18 (`docs/GEWINNSPIEL.md`); die Altersgrenze 18 gilt nur dort, das Kundenkonto bleibt ab 14. Unter 18 zählt nur die Zustimmung eines Elternteils persönlich am Wagen, nicht die E-Mail (Entscheidung des Inhabers vom 16.11.2026).

Migration: `supabase/migrations/202611131601_guardian_consent_student_registration.sql` (auch Schüler-Merkmal und Verlosung), `supabase/migrations/202611251851_customer_age_18_plus.sql` (Altersgruppen `16_17` und `18_plus`), `supabase/migrations/202612011001_customer_age_years.sql` (Alter in Jahren, `set_my_age_v1`, `register_as_student_v2`). Code: `apps/ordering/src/guardian.ts`, `apps/ordering/src/GuardianViews.tsx`, `apps/ordering/src/guardianMail.ts`, `apps/ordering/src/worker.ts` (Routen `/api/guardian/*`), `apps/ordering/src/CustomerAccount.tsx`, `apps/ordering/src/CheckoutFlow.tsx`. Tests: `supabase/tests/student_registration/run.sh` (`03_age_checks.sql`, `09_auto_from_account.sql`, `10_age_years.sql`), `node --test apps/ordering/tests/guardian-student.test.mjs`.

## Für welche Konten

- **Schalter je Restaurant** (`customer_age_rules`). Die Migration schaltet ihn für Köfteman (`slug = 'koefteman'`) und den Staging-Testshop (`staging-test`) ein. Für ein weiteres Restaurant: `insert into public.customer_age_rules(tenant_id) values ('<tenant-id>');`.
- **Nur neue Konten.** Ein Kundenkonto (Zeile in `customers` mit Login), das nach dem Einschalten entsteht, bekommt eine Alterszeile (`customer_age_checks`). Konten, die es vorher gab, bleiben unverändert und haben keine Alterszeile. Gäste ohne Konto betrifft die Regel nicht.

## Bei der Registrierung

Die Formulare unter **Mein Konto** und an der **Kasse** fragen „Wie alt bist du? (in Jahren)“ (Zahlenfeld, Pflicht) und haben das Pflicht-Häkchen „Ich bin mindestens 16 oder meine Eltern sind einverstanden.“ `/schueler` fragt genauso nach dem Alter, `/gewinnspiel` auch (dort geht es nur ab 18 weiter, `docs/GEWINNSPIEL.md`). Ein leeres Feld, keine ganze Zahl oder ein Alter außerhalb von 10 bis 110 meldet das Formular („Bitte gib dein Alter in ganzen Jahren an (10 bis 110).“) und schickt nichts ab. Unter 14 legt der Shop kein Konto an („Ein Kundenkonto gibt es erst ab 14 Jahren.“). Das Alter geht als `age_years` in die Metadaten des Kontos (dazu die Gruppe `age_group`, nur für eine Datenbank von vor `202612011001`); beim Anlegen der Kundenzeile übernimmt die Datenbank das Alter und leitet die Gruppe daraus ab (Trigger `customers_age_check`). Ein ungültiges Alter oder eines unter 14 übernimmt sie nicht (das Konto fragt dann in Mein Konto). Gespeichert werden das Alter in Jahren und die Gruppe mit dem Zeitpunkt der Angabe (`customer_age_checks.age_years`, `age_group`, `declared_at`), nie ein Geburtsdatum.

**Warum das Alter und kein Geburtsjahr:** Die Gruppe wird beim Angeben aus dem Alter abgeleitet und rückt danach nicht von selbst auf. Wer 17 angegeben hat, gilt also als 16–17, bis er sein Alter in Mein Konto korrigiert; niemand gilt als älter, als er angegeben hat. Ein Geburtsjahr wäre nicht genauer (es liegt bis zu einem Jahr daneben) und der Inhaber hat nach dem Alter gefragt.

**Altbestand:** Konten mit einer Altersgruppe (auch `16_plus`, angelegt bis `202611251851`) behalten sie und werden nicht neu gefragt; ihr Alter in Jahren ist leer, bis sie es in Mein Konto angeben. Schickt ein noch offenes älteres Formular nur eine Gruppe (`age_group`) ohne `age_years`, bleibt das neue Konto ohne Altersangabe, und Mein Konto fragt nach dem Alter. Konten von vor der Altersregel haben weiter keine Alterszeile. `/schueler` verfeinert ein `16_plus` auf die Gruppe aus dem dort angegebenen Alter (16–17 oder 18+) und speichert das Alter, wenn es zur Gruppe des Kontos passt. Fürs Gewinnspiel nehmen `18_plus`, `16_plus` und Konten ohne Alterszeile automatisch teil (Ausweis bei der Übergabe), `14_15` und `16_17` nicht.

**Google/Apple** und ältere Formulare liefern kein Alter in Jahren. Das Konto ist dann „Alter fehlt“ und fragt beim ersten Öffnen von Mein Konto danach, genau wie oben. So gilt dieselbe Regel für jeden Weg.

## Was „nicht aktiv“ heißt

Ein Konto ist nicht aktiv, solange das Alter fehlt oder bei 14/15 die Eltern noch nicht bestätigt haben:

- **Keine Bestellung mit dem Konto.** Ein Trigger auf `orders` lehnt jede Bestellung dieses Kontos ab (`22023`, Hinweis `account_inactive`), egal über welchen Weg. Die Kasse zeigt: „Dein Kundenkonto ist noch nicht aktiv …“.
- **Mein Konto zeigt nur den Altersschritt** (und Abmelden): keine Bestellungen, Adressen, Stempelkarten oder Daten. Ein neues Konto hat davon ohnehin noch nichts.
- Ohne Konto als Gast bestellen geht wie bisher (Barzahlung bleibt Konten vorbehalten).

Mit 16 oder älter ist das Konto sofort aktiv. Wer 14 oder 15 angegeben hat, kann das nicht auf 16 oder älter ändern, solange die Eltern das Konto nicht bestätigt haben (`age_locked`); das Alter innerhalb von 14/15 und die Angaben der Eltern lassen sich korrigieren, solange nichts bestätigt ist.

## Alter angeben oder korrigieren (Mein Konto → Daten)

Ein aktives Konto in einem Restaurant mit Altersregel sieht unter **Mein Konto → Daten** den Abschnitt „DEIN ALTER“: das gespeicherte Alter (bei Altbestand die Gruppe, z. B. „18 oder älter“) und ein Zahlenfeld zum Angeben oder Korrigieren (`set_my_age_v1`). Die Datenbank leitet die Gruppe mit denselben Regeln neu ab:

- **10 bis 13** wird abgelehnt (`under_14`), es ändert sich nichts. Keine ganze Zahl von 10 bis 110: `invalid age` (22023).
- **14 oder 15** braucht Name und E-Mail eines Elternteils, außer ein Elternteil hat das Konto schon bestätigt; das Konto ist bis zur Bestätigung nicht aktiv, der Link geht sofort raus.
- **Ab 16** ist das Konto aktiv (ein noch nicht bestätigtes 14/15 bleibt gesperrt, siehe oben).
- **Gewinnspiel:** Ein Konto, das auf unter 18 korrigiert, nimmt nur noch mit Zustimmung eines Elternteils am Wagen teil (sein Eintrag gilt als unter 18); eines, das auf 18 oder älter korrigiert, gilt nicht mehr als unter 18, außer der Eintrag wurde am Wagen angelegt.
- Ein **Konto von vor der Altersregel** (ohne Alterszeile) kann sein Alter ebenfalls angeben; danach gelten dieselben Regeln.

Ob eine Korrektur für einen bestimmten bestehenden Kunden nötig ist, entscheidet der Inhaber; der Code ändert keine bestehenden Kundendaten.

## Eltern-Bestätigung (Double-Opt-in)

1. Das Kind gibt Name und E-Mail-Adresse eines Elternteils an (Mein Konto: `set_my_age_v1`, bis `202612011001` `declare_my_age_v1`; `/schueler`: `register_as_student_v2`, vorher `register_as_student_v1`; beide alten Funktionen bleiben für noch offene ältere Seiten). Die eigene Adresse wird abgelehnt.
2. Der Shop ruft `POST /api/guardian/mail` mit der Sitzung des Kunden. Der Worker prüft die Sitzung, `request_guardian_confirmation_v1` erzeugt einen Link (gültig 7 Tage, gespeichert nur als SHA-256; ein neuer Link ersetzt den alten; höchstens alle 2 Minuten, 10 je 24 Stunden; neue Angaben zum Elternteil setzen die Zählung zurück) und der Worker schickt die E-Mail über Resend, mit denselben Absender-Regeln wie der Newsletter (eigene verifizierte Domain, sonst `NEWSLETTER_FROM`). Die E-Mail (Sie-Form) fragt seit `202611162001` immer nur nach dem Kundenkonto, auch bei Anfragen von vorher; die Verlosung steht in keiner E-Mail mehr (Eltern-Zustimmung nur persönlich am Wagen, `docs/SCHUELERANGEBOT.md`).
3. Der Link öffnet `/eltern/bestaetigen#token=…` (auf jedem Shop-Host). Erst der Klick auf „JETZT BESTÄTIGEN“ bestätigt (`POST /api/guardian/confirm`, `confirm_guardian_v1`), damit die Link-Vorschau eines E-Mail-Programms nichts auslöst. Bestätigt wird das Kundenkonto; für die Verlosung zählt die E-Mail-Bestätigung seit 202611162001 nicht (Eltern-Zustimmung nur vor Ort, docs/SCHUELERANGEBOT.md). Ein Link von vorher, der nur nach der Verlosung fragte, bestätigt nichts: `confirm_guardian_v1` antwortet `raffle_onsite`, und die Seite sagt den Eltern, dass für die Verlosung keine Bestätigung per E-Mail mehr nötig ist und die Zustimmung persönlich am Wagen (Am Eleonorenring 45) mit der Einverständniserklärung gegeben wird.
4. Ohne Klick passiert nichts: Das Konto bleibt inaktiv.

Gespeichert wird je Konto (`customer_guardian_consents`) nur: Name und E-Mail-Adresse des Elternteils, wofür bestätigt werden soll (Konto, Verlosung) und wann bestätigt wurde. Token und Adressen erscheinen in keinem Log und nie im Browser des Kindes. Wird das Kundenkonto gelöscht, fällt die Zeile mit. Teile, die nur der Verlosung dienen, werden mit der Verlosung gelöscht (`docs/SCHUELERANGEBOT.md`).

Im Admin zeigt **Kunden → Kunden** bei neuen Konten den Stand („Alter fehlt“, „Wartet auf Eltern“; `ageCheck` in `list_customers_v1`). Das ändert sich mit dem Alter in Jahren nicht: Der Stand kommt weiter aus der Gruppe.

## Rechtstexte (vom Inhaber in Admin → Rechtstexte einzufügen)

Datenschutzerklärung und AGB sind Daten des Restaurants (`docs/LEGAL_TEXTS.md`), der Code ändert sie nicht. **Vor dem Einspielen der Migration** sollte der Inhaber diese Absätze prüfen (lassen) und einfügen. Sie sind ein Entwurf:

**Datenschutzerklärung, Abschnitt „Kundenkonto für Minderjährige“:**

> Ein Kundenkonto kann ab 14 Jahren angelegt werden. Bei der Registrierung fragen wir nach Ihrem Alter in Jahren, nicht nach dem Geburtsdatum. Aus dem Alter leiten wir eine Altersgruppe ab (14–15, 16–17 oder 18 und älter). Alter und Altersgruppe speichern wir mit dem Zeitpunkt der Angabe, solange das Kundenkonto besteht; bei Konten, die vor dem 01.12.2026 angelegt wurden, ist nur die damals gewählte Altersgruppe gespeichert (vor dem 25.11.2026 auch „16 und älter“), bis Sie Ihr Alter im Kundenkonto angeben. Ihr Alter können Sie im Kundenkonto jederzeit angeben oder korrigieren. Wir nutzen Alter und Altersgruppe nur für die Altersregeln des Kontos (ab 14, mit 14 und 15 mit Zustimmung der Eltern) und unseres Gewinnspiels (automatische Teilnahme ab 18). Bei 14- und 15-Jährigen wird das Konto erst aktiv, wenn ein Elternteil bzw. Erziehungsberechtigter über einen Link per E-Mail zustimmt. Dafür speichern wir Name und E-Mail-Adresse des Elternteils sowie den Zeitpunkt der Zustimmung, solange das Kundenkonto besteht. Rechtsgrundlage ist Art. 6 Abs. 1 lit. b DSGVO (Kundenkonto) in Verbindung mit §§ 106 ff. BGB. Die E-Mail versenden wir über Resend.

**Datenschutzerklärung, Abschnitt „Schülerangebot“** (`docs/SCHUELERANGEBOT.md`, Stand 17.11.2026):

> Wer sich auf koefteman.de/schueler als Schüler/in registriert, erhält am Kundenkonto ein Schüler-Kennzeichen (Selbstauskunft, ohne Ausweis), das bis zum 31.07.2027 gilt und danach gelöscht wird. Rechtsgrundlage ist Art. 6 Abs. 1 lit. b DSGVO.

**Datenschutzerklärung, Abschnitt „Gewinnspiel“** (`docs/GEWINNSPIEL.md`, Stand 01.12.2026):

> Kundinnen und Kunden ab 18 nehmen mit einer bezahlten Online-Bestellung mit Köfte im Brot automatisch an unserem Gewinnspiel teil (koefteman.de/teilnahme). Dafür vergeben wir eine Teilnehmernummer und zählen die Lose aus den Bestellungen und dem Alter bzw. der Altersgruppe, die ohnehin im Kundenkonto stehen. Rechtsgrundlage ist unser berechtigtes Interesse, unsere Kundinnen und Kunden ohne zusätzlichen Schritt teilnehmen zu lassen (Art. 6 Abs. 1 lit. f DSGVO). Sie können dem jederzeit widersprechen (Art. 21 DSGVO), z. B. per E-Mail an info@koefteman.de; dann nehmen Sie nicht teil. Bei der Gewinnübergabe sehen wir uns zum Altersnachweis den Ausweis an, ohne ihn zu kopieren oder zu speichern.
>
> Für das Gewinnspiel auf koefteman.de/gewinnspiel speichern wir am Kundenkonto die Teilnehmernummer, den Zeitpunkt der Bestätigung „Ich bin mindestens 18 Jahre alt“ (kein Geburtsdatum) und, wenn der Link zur Anmeldung sie nennt, die Kampagnen-Kürzel der Werbung (utm_source, utm_medium, utm_campaign; keine Klick-Kennung, kein Cookie, kein Tracking-Pixel). Die Lose zählen wir aus den Online-Bestellungen des Kundenkontos. Bei Minderjährigen, die wir am Wagen eintragen, speichern wir, dass sie unter 18 sind, den Namen des Erziehungsberechtigten, das Datum seiner Zustimmung und wer von uns es eingetragen hat; die unterschriebene Einverständniserklärung bewahren wir als Beleg auf. Diese Daten löschen wir nach der Ziehung und der Übergabe der Gewinne, spätestens am 31.01.2027. Rechtsgrundlage ist Art. 6 Abs. 1 lit. b DSGVO, für die Kampagnen-Kürzel unser berechtigtes Interesse, den Erfolg unserer Werbung zu messen (Art. 6 Abs. 1 lit. f DSGVO). Einzelheiten: koefteman.de/teilnahme.

**AGB, Satz zum Vertragsschluss mit Minderjährigen:**

> Ein Kundenkonto können Personen ab 14 Jahren anlegen; 14- und 15-Jährige nur mit Zustimmung eines Elternteils bzw. Erziehungsberechtigten, die über einen Link per E-Mail erteilt wird.
