# Usta liest und schreibt E-Mails

Stand: 02.12.2026. Auftrag des Inhabers: Usta soll die Mails des Betriebs lesen und aus dem Chat heraus E-Mails verfassen und absenden, vom Absender des Betriebs und **immer erst nach seinem Klick auf „Senden“**.

Migration: `supabase/migrations/202612030231_usta_mail.sql` (**nicht angewendet**, erst nach Freigabe). Code: `apps/admin/src/ustaMailApi.ts` (Empfang, Entwürfe, Versand, Cron), `apps/admin/src/ustaMailModel.ts` (reine Regeln und Texte), `apps/admin/src/ustaMailClient.ts` (Browser), `packages/agents/src/mail.ts` (Lesen und Entwerfen mit dem Modell, pseudonymisiert), `apps/admin/src/UstaMail.tsx` (Seite E-Mails), `apps/admin/src/ui/MailDraftCard.tsx` (Entwurfskarte in Chat, App und Seite), `packages/documents/src/inbound.ts` (`bulkMail`, Reply-To, Thread-Kopfzeilen). Tests: `supabase/tests/usta_mail/run.sh`, `node --test apps/admin/tests/usta-mail-*.test.mjs packages/agents/tests/mail.test.mjs`.

## Plan in Kürze

1. **Empfang ohne Gmail-Zugriff**: Cloudflare Email Routing schickt info@, bestellung@ und den Catch-all von koefteman.de an den Admin-Worker statt direkt an das Postfach des Inhabers. Der Worker leitet **jede Mail zuerst unverändert** an das Postfach weiter (`message.forward`) und gibt danach eine Kopie an Usta. Scheitert Usta, ist die Mail trotzdem zugestellt.
2. **Usta sortiert**: Rechnungen von Lieferanten → Belege „zu prüfen“; Werbung, Newsletter und Spam → still abgelegt (keine Mitteilung); alles andere → Ereignis „Neue E-Mail“ in der Usta-App mit kurzer Zusammenfassung, Kategorie und einem Antwortentwurf.
3. **Usta schreibt**: im Chat (Admin und App) neue E-Mails und Antworten. Usta legt nur einen **Entwurf** an. Die Karte zeigt Absender, Empfänger, Kopie, Betreff, Text und Anhänge. Gesendet wird nur mit **„Senden“** auf der Karte, über Resend, im selben Thread und mit einer Kopie an das Postfach des Inhabers (Gesendet-Ablage).
4. **Alles aus, bis eingeschaltet**: Der Bereich „E-Mails“ ist für jeden Betrieb aus. Das Umstellen des Routings und das Einschalten macht der Inhaber bzw. die Plattform (unten, „Einrichten“).

## Ablauf

### Empfang (Worker `email()`)

Der Worker unterscheidet nach der Empfängeradresse: die Belege-Adressen (`DOCUMENT_INBOUND_DOMAIN`, `docs/BELEGE.md`) wie bisher; jede Adresse, deren Domain in `USTA_MAIL_FORWARD` steht, ist ein Postfach des Betriebs.

1. **Weiterleiten**: an die in `USTA_MAIL_FORWARD` für die Domain eingetragene Adresse, unverändert. Gibt es keine, wird die Mail abgewiesen („Diese Adresse ist nicht eingerichtet.“), damit der Absender es merkt, statt dass sie verloren geht. Scheitert die Weiterleitung, wirft der Worker den Fehler an Cloudflare zurück (die Mail wird nicht angenommen); Usta bekommt dann nichts.
2. **Kopie für Usta** (jeder Fehler hier wird nur geloggt):
   - größer als 25 MB, Adresse unbekannt oder Bereich aus → nichts weiter;
   - eigene Mail des Betriebs (Absender ist eine eigene Adresse) → nichts weiter;
   - DMARC fehlgeschlagen → `spam`, still, ohne Text;
   - Newsletter, Werbung, Abwesenheitsnotiz (`List-Unsubscribe`, `List-Id`, `Precedence: bulk/list/junk`, `Auto-Submitted`) → `newsletter`, still, ohne Text, kein Modell;
   - PDF-/Bild-Anhang, Belege-Adresse des Betriebs nimmt Mails an, Absender bestätigt (SPF/DKIM/DMARC) und entweder als Belege-Absender eingetragen oder „Rechnung/Invoice/Gutschrift…“ in Betreff, Dateiname oder Text → Anhänge als Belege „zu prüfen“ (wie eine Mail an die Belege-Adresse), still (der Beleg hat sein eigenes Ereignis);
   - Betreff oder Dateiname deutet auf einen sensiblen Brief (Krankmeldung, Bußgeld …, `packages/documents/src/sensitive.ts`) → `sensitive`, kein Modell, **kein Text gespeichert**;
   - Zugangsdaten, Passwort, geheimer Link oder Einmalcode im Text → `credentials`, kein Modell, **kein Text gespeichert**;
   - sonst liest Usta die Mail (unten) und legt Zusammenfassung, Kategorie und ggf. einen Antwortentwurf ab.
3. **Ablage** (`record_usta_mail_v1`): eine Zeile je Message-ID (eine erneute Zustellung legt nichts doppelt an), ein Ereignis `mail_new:<id>` in der Usta-App (nicht für stille Mails) und Ustas Antwortentwurf an Reply-To bzw. Absender, mit `In-Reply-To`/`References`. Passt das Ereignis oder der Entwurf nicht (z. B. Absender ohne gültige Adresse), bleibt die Mail trotzdem abgelegt.

### Lesen mit dem Modell (`readMail`)

- **Pseudonymisiert**: Name und Adresse des Absenders werden vor dem Modell durch Platzhalter ersetzt, ebenso jede E-Mail-Adresse, Telefonnummer und IBAN im Text (`createPseudonymSession`, `docs/PSEUDONYMISIERUNG.md`). Links werden zu „[Link]“; ein geheimer Link erreicht das Modell nie. Die Antwort wird geprüft (kein fremder Platzhalter, kein Klarwert, kein erfundener Name) und erst dann zurückübersetzt.
- Das Modell liefert über ein festes Werkzeug (`mail_triage`, `strict`): Kategorie, Zusammenfassung (≤ 300 Zeichen), ob eine Antwort nötig ist, und den Antwortentwurf. Der Wissenskern wird nicht gelesen.
- Kosten: Funktion `agent.mail` im KI-Verbrauch (`docs/KI_VERBRAUCH.md`); Tagesbudget von Usta wie im Chat. Ist das Budget erschöpft oder Usta auf der Plattform aus, wird die Mail ohne Zusammenfassung abgelegt (`no_model`).

### Schreiben (Chat, Seite E-Mails, App)

- **Chat** (Admin und Usta-App, derselbe Chat): eine Bitte wie „Schreib Le Patron eine Mail, dass wir Freitag die doppelte Menge brauchen“, „Antworte auf die Anfrage von gestern“ oder „E-Mail an events@… wegen …“ geht an `composeMail`. Usta bekommt die letzten 10 E-Mails pseudonymisiert (Absender, Betreff, Zusammenfassung; den Text nur der Mail, auf die geantwortet wird) und legt einen Entwurf an oder fragt zurück (`MAIL_RECIPIENT_QUESTION` / `MAIL_SUBJECT_QUESTION` in `packages/agents/src/mailQuestions.ts`). Die Antwort darauf geht zusammen mit der ursprünglichen Bitte und allen Antworten seither wieder an `composeMail` (Empfänger, dann Betreff); passt sie nicht zur Frage (keine Adresse auf die Empfängerfrage, eine neue Frage statt eines Betreffs) oder ist Ustas letzte Antwort keine dieser beiden Fragen, geht sie an ihren eigenen Usta (Statistik, Öffnungszeiten, Belege usw.), sonst an die Bestellungen. Browser (`staysInMailChat`) und Worker (`followUpOf`) prüfen das mit derselben Regel (`answersQuestion` in `apps/admin/src/ustaMailModel.ts`); nur bei Bereich E-Mails an bleiben Mail-Bitten und Antworten im Chat der Bestellungen, statt nach Statistik, Öffnungszeiten oder Belegen zu gehen. Empfänger, die Usta erfindet, werden verworfen; Adressen kommen nur aus der Bitte oder den vorhandenen E-Mails. Ist der Bereich E-Mails für den Betrieb aus oder Ustas Modell auf der Plattform aus, beantwortet Usta die Frage wie ohne den Bereich (Bestellungen); nur wenn der Bereich an ist, die Rolle aber nicht schreiben darf, kommt die Absage.
- **Seite E-Mails** (Betrieb → E-Mails, nur Inhaber und Admins): Eingang mit Zusammenfassung, Kategorie, Anhängen, „Antwort entwerfen“, „Text anzeigen“ (30 Tage) und „Erledigt“; Entwürfe; Gesendet (Versandprotokoll). „Neue E-Mail“: selbst schreiben oder mit Usta entwerfen, Belege als Anhang wählbar.
- **Usta-App**: Ereignis „Neue E-Mail: <Kategorie>“ mit „Antwort entwerfen“ (Entwurf als Karte im Chat der App) und „Ansehen“ (Seite E-Mails im Admin).
- **„Antwort entwerfen“** (App und Seite E-Mails) zeigt zuerst den offenen Entwurf, den Usta beim Empfang schon zu dieser Mail gespeichert hat (kein neuer Modellaufruf, kein zweiter Entwurf); nur ohne ihn schreibt Usta einen.
- **Entwurfskarte**: Von (Absender des Betriebs), An, Cc, Kopie (Gesendet-Ablage), Betreff, Text, Anhänge, dann **Senden** / **Bearbeiten** / **Verwerfen**. Nach dem Senden zeigt sie „Gesendet … · Kopie an …“; scheitert der Versand, den Grund und wieder „Senden“. „Bearbeiten“ bleibt offen, bis die Änderung gespeichert ist.

### Senden (nur auf Klick)

1. Der Browser ruft `POST /api/usta/mail/send` mit der Anmeldung der Person.
2. Der Worker beansprucht den Entwurf **unter der Anmeldung der Person** (`claim_usta_mail_send_v1`). Die Datenbank lehnt die Quelle `ai` ab (`confirm_required`): Usta kann nicht senden, auch nicht über eine Werkzeug-Antwort. Ein Entwurf wird nur einmal beansprucht (`send_pending`, `already_sent`).
3. Versand über Resend: Absender `<Name> <info@…>` aus den Einstellungen, An/Cc, **BCC an die Gesendet-Ablage**, `In-Reply-To`/`References` bei Antworten, Belege als Anhang (≤ 5, zusammen ≤ 10 MB), Idempotenzschlüssel `usta-mail-<entwurf>-<versuch>`.
4. Ergebnis (`finish_usta_mail_send_v1`, Service-Rolle): `sent` (mit der Resend-ID; eine Antwort schließt ihre Mail und deren Ereignis) oder `failed` mit Code. Bei Zeitüberschreitung oder 5xx/429 (`send_unconfirmed`: vielleicht doch gesendet) behält der nächste Versuch denselben Idempotenzschlüssel, damit nichts doppelt rausgeht; ebenso ein Entwurf, der 10 Minuten in `sending` hängt. Die Karte sagt dann „Die E-Mail wurde möglicherweise schon gesendet. Bitte im Gesendet-Ordner prüfen.“ und bietet kein „Bearbeiten“: die Datenbank lehnt Änderungen ab (`send_unconfirmed`), weil eine geänderte Mail einen neuen Schlüssel bekäme und doppelt rausgehen könnte.

Jede Aktion steht im Audit-Log des Betriebs (`usta_mail.draft`, `usta_mail.send`, `usta_mail.discard`, `usta_mail.done`, `usta_mail.reopen`); die Einstellungen im Plattform-Audit (`usta.mail_settings_set`).

## Rollen und Schalter

- Bereich `mail` („E-Mails“) in `usta_areas` mit Inhaber und Admin „vorschlagen“ (`docs/USTA_BEREICHE.md`); **für jeden Betrieb aus**. Küche, Personal, Kasse und Fahrer haben keinen Zugang (weder Seite noch Chat-Entwurf noch Zeilen).
- Usta muss für den Betrieb an sein (`set_kitchen_agent_v1`) und der Bereich an (`set_usta_area_v1(…, 'mail', true, null, …)`).
- Ohne Absender (`tenant_mail_settings`) wird kein Entwurf gespeichert (`mail_not_configured`).
- **Vorführ-Modus** (`docs/VORFUEHRMODUS.md`): Die Datenbank maskiert die Seite E-Mails und jede Entwurfskarte (Adressen `***@***`, Namen `M***`, „Betreff ausgeblendet“, „Zusammenfassung ausgeblendet“, kein Text, keine Dateinamen); „Text anzeigen“, Entwerfen, Ändern, Verwerfen und Senden lehnt sie ab (`demo_mode`, „Im Vorführ-Modus entwirft und sendet Usta keine E-Mails.“). Im Feed der Usta-App steht bei einem Mail-Ereignis „Neue E-Mail an den Betrieb.“ statt der Zusammenfassung (gespeichert bleibt sie). Eingehende Mails werden weiter gelesen und abgelegt.

## Einrichten (Inhaber, in dieser Reihenfolge)

Nichts davon ist mit diesem Bau passiert. Das Routing bleibt, wie es ist, bis der Inhaber es umstellt.

1. **Migration freigeben und anwenden** (`202612030231_usta_mail.sql`), Worker deployen.
2. **Weiterleitungsziel am Worker** `koefteman-admin` als Secret setzen (wie die anderen Schalter, `docs/CLOUDFLARE_DEPLOYMENT.md`):
   ```sh
   npx wrangler secret put USTA_MAIL_FORWARD --config apps/admin/wrangler.jsonc --env=""
   # Wert: koefteman.de=<postfach des inhabers>
   ```
   Das Postfach muss in Cloudflare Email Routing als Zieladresse **bestätigt** sein (ist es heute schon, weil die Regeln dorthin weiterleiten).
3. **Absender und Adressen** (SQL, Plattform, auditiert):
   ```sql
   select public.set_usta_mail_settings_v1('<betrieb>', '{info@koefteman.de,bestellung@koefteman.example,@koefteman.de}',
     'info@koefteman.de', 'Köfteman', '<postfach des inhabers>', '<wer>, <Datum>');
   ```
4. **Bereich einschalten** (SQL, auf Wort des Inhabers): `select public.set_usta_area_v1('<betrieb>', 'mail', true, null, '<wer>, <Datum>');`
5. **Routing umstellen** (Cloudflare-Dashboard → koefteman.de → Email → Email Routing → Routing rules): bei `info@`, `bestellung@` und beim **Catch-all** die Aktion von „Send to an email“ auf **„Send to a Worker“ → `koefteman-admin`** ändern. Danach eine Testmail an info@ schicken: sie muss im Postfach ankommen (Weiterleitung) und unter E-Mails erscheinen. **Zurück**: dieselben Regeln wieder auf „Send to an email“ → Postfach stellen; nichts geht verloren.
6. **Senden prüfen**: `RESEND_API_KEY` ist am Worker gesetzt (wie für Belege). Die Domain `koefteman.de` muss in Resend bestätigt sein (siehe DNS unten). Einen Entwurf an eine eigene Adresse senden; die Kopie muss im Postfach ankommen.

## DNS von koefteman.de (Stand 02.12.2026, nur öffentlich gelesen)

| Eintrag | Wert | Bewertung |
|---|---|---|
| MX `koefteman.de` | `route1/2/3.mx.cloudflare.net` | Empfang über Cloudflare Email Routing. Passt. |
| SPF `koefteman.de` | `v=spf1 include:_spf.mx.cloudflare.net ~all` | Erlaubt Cloudflare (Weiterleitung). Resend sendet mit eigener Return-Path-Domain `send.koefteman.example`, daher ist SPF dort maßgeblich. Passt. |
| `send.koefteman.example` (MX und SPF) | MX `feedback.forge.rmta.net`, SPF mit den IPs des Versanddienstes | Return-Path von Resend eingerichtet. Passt. |
| DKIM `resend._domainkey.koefteman.de` | öffentlicher Schlüssel vorhanden | Resend signiert mit `d=koefteman.de`. Passt; ob die Domain in Resend als „verified“ steht, im Resend-Dashboard prüfen. |
| DMARC `_dmarc.koefteman.de` | `v=DMARC1; p=none;` | **Fehlt noch**: keine Berichtsadresse (`rua`) und keine Durchsetzung. Empfehlung: zuerst `v=DMARC1; p=none; rua=mailto:<adresse>` für 2–4 Wochen Berichte, dann `p=quarantine`. Für das Senden ist das nicht nötig (DKIM ist ausgerichtet), es schützt vor gefälschten Mails mit eurem Absender. |
| TXT `koefteman.de` | zusätzlich ein Eintrag `p=MIGf…` (DKIM-Schlüssel ohne Selektor direkt auf der Domain) | Wirkungslos und vermutlich beim Einrichten von Resend an die falsche Stelle gelegt; kann gelöscht werden, sobald bestätigt ist, dass `resend._domainkey` gilt. |

Geprüft mit `dig +short TXT koefteman.de`, `dig +short TXT _dmarc.koefteman.de`, `dig +short TXT resend._domainkey.koefteman.de`, `dig +short MX koefteman.de`, `dig +short TXT send.koefteman.example`. Nichts wurde geändert.

## Datenschutz

**Was gespeichert wird** (nur Inhaber und Admins des Betriebs lesen es, RLS; schreiben nur der Worker und die RPCs):

- `usta_mail_messages`: Absender (Name, Adresse, Reply-To), Empfängeradresse des Betriebs, Betreff, Zeit, Message-ID/References, Kategorie, Ustas Zusammenfassung, Namen der Anhänge, Verweise auf daraus entstandene Belege, Status. **Den Text nur 30 Tage** (für Antworten); bei Newslettern, Spam, Zugangsdaten und sensiblen Briefen gar nicht.
- `usta_mail_drafts`: Entwürfe und Versandprotokoll (Empfänger, Betreff, Text, Anhänge, Status, wer gesendet hat, Resend-ID, Fehlercode). Der Text wird 30 Tage nach dem Senden oder Verwerfen gelöscht, das Protokoll ohne Text bleibt 365 Tage.
- `usta_owner_events` (Art `mail_new`): Titel „Neue E-Mail: <Kategorie>“ und Ustas Zusammenfassung als Grund. Anders als die übrigen Ereignisse kann der Grund damit einen Namen enthalten; die Push-Mitteilung bleibt allgemein („Usta: Neue E-Mail“).
- Im Browser bleibt von einer Entwurfskarte im gespeicherten Chat nur eine Zeile mit dem Betreff (keine Adressen, kein Text).

**Wie lange**: Text 30 Tage, empfangene Mails 180 Tage, verworfene Entwürfe 30 Tage, liegengelassene Entwürfe 180 Tage, Versandprotokoll 365 Tage (`purge_usta_mail_v1`, stündlich im Cron). Das Original liegt unabhängig davon im Postfach des Inhabers.

**Wozu und Grundlage**: Bearbeitung der geschäftlichen Post des Betriebs (Art. 6 Abs. 1 lit. b und f DSGVO; Absender sind Lieferanten, Gäste, Bewerber, Behörden). Bewerbungen und Behördenpost werden nur kategorisiert und zusammengefasst; über Bewerber entscheidet Usta nichts.

**Weitergabe**: Cloudflare (Empfang und Worker), Supabase (Ablage), das Usta-Modell (Vertex AI in der EU bzw. die Anthropic API, nur pseudonymisiert, ohne Adressen, Telefonnummern und Links), Resend (Versand: Absender, Empfänger, Betreff, Text, Anhänge). Eingetragen in `docs/UNTERAUFTRAGSVERARBEITER.md`. **Vor dem Einschalten**: Hinweis in der Datenschutzerklärung des Betriebs (Vorschlag unten) und Prüfung durch den Datenschutzberater.

**Vorschlag für die Datenschutzerklärung des Betriebs** (Abschnitt „Kontakt per E-Mail“, vom Datenschutzberater zu prüfen):

> Wenn Sie uns eine E-Mail schreiben, verarbeiten wir Ihre Angaben (Name, E-Mail-Adresse, Inhalt der Nachricht und Anhänge), um Ihr Anliegen zu bearbeiten (Art. 6 Abs. 1 lit. b DSGVO bei Anfragen zu Bestellungen, Reservierungen und Verträgen, sonst lit. f; unser berechtigtes Interesse ist die Beantwortung Ihrer Nachricht). Zur Sortierung und für Antwortentwürfe setzen wir einen KI-Assistenten ein. Er erhält Ihre Nachricht nur pseudonymisiert, also ohne Namen, E-Mail-Adressen, Telefonnummern und Links; Nachrichten mit Zugangsdaten oder besonders schutzbedürftigen Inhalten gibt er nicht an die KI. Jede Antwort wird von einem Menschen geprüft und von ihm abgeschickt. Dienstleister sind dabei Cloudflare (Empfang), Supabase (Speicherung), Google Cloud bzw. Anthropic (KI) und Resend (Versand); Übermittlungen in die USA erfolgen auf Grundlage des EU-US Data Privacy Framework bzw. der Standardvertragsklauseln. Den Text Ihrer Nachricht speichern wir in unserem System 30 Tage, die Angaben zur Nachricht 180 Tage; im Postfach bleibt sie, solange es für die Bearbeitung und gesetzliche Aufbewahrungspflichten nötig ist.

## Betrieb

- Log-Zeilen `event: "usta_mail"` mit `outcome`: `stored`/`duplicate` (Grund `kategorie:analyse`, ob ein Entwurf dabei ist), `skipped` (`too_large`, `area_off`, `unknown_address`, `own_mail`), `rejected` (`no_forward_target`), `copy_failed`, `not_read`, `drafted`, `draft_failed`, `sent`, `send_failed`, `not_recorded`. Nie eine Adresse, ein Betreff oder ein Text im Log.
- Cron: `job: "usta_mail_purge"` stündlich (`event: "cron_job"`).
- Testküche (synthetisch, ohne echte Mails): Rechnung von Le Patron an info@ → Belege; Newsletter → still; Anfrage für eine Feier → Ereignis mit Antwortentwurf; Mail mit Einmalcode → ohne Modell und ohne Text; im Chat „Antworte Le Patron, dass Freitag passt“ → Entwurfskarte, gesendet erst mit „Senden“.
