# Usta in Belege (Stufe 1: Belege im Chat, Stufe 2: Briefe und Dokumente)

Wunsch des Inhabers vom 02.12.2026: „was kann denn usta alles? ich will vom chat aus ab jetzt alles machen. z.b. belege scannen etc.“ Das ist der Ausbau von Usta in Stufen; diese Stufe bringt **Belege in den Chat**: ein Foto oder PDF im Usta-Chat anhängen (Admin und App „Usta“), Usta legt es unter Belege ab, liest Lieferant, Datum, Betrag und Umsatzsteuer aus und zeigt eine Karte zum Bestätigen; dazu Fragen zu den Ausgaben („Was hat Le Patron diesen Monat gekostet?“).

Stufe 2, Entscheidung des Inhabers vom 03.12.2026: „ich will sie im usta chat fotografieren, danach muss usta sie auslesen wie geplant und in belege richtig ordnen und an lexware schicken oder abheften wenn es dokumente sind oder muss es beantworten und davor mich briefen was er machen will.“ Siehe [Briefe und Dokumente](#briefe-und-dokumente-stufe-2).

Die Leitplanken bleiben: Usta schlägt vor, der Mensch bestätigt auf der Karte; nichts geht ohne einen weiteren Klick an Lexware; nur der Inhaber löscht; Kundendaten nur pseudonymisiert; Zugangsdaten nie an das Modell. Der Bereich ist **für jeden Betrieb aus**, bis der Inhaber ihn für einen Betrieb freigibt.

Migration: `supabase/migrations/202612022101_usta_belege.sql`. Code: `packages/agents/src/belege.ts` (Fragen), Worker `apps/admin/src/worker.ts` (`/api/agent/belege/*`), `apps/admin/src/belegeAgentModel.ts` (Karte, Routing), `apps/admin/src/useKitchenAgent.ts` (Anhängen, Karte, Fragen), `apps/admin/src/ui/AgentMessages.tsx` (`ReceiptCardView`), `apps/admin/src/AdminShell.tsx` und `apps/admin/src/UstaRoot.tsx` (Panel). Tests: `supabase/tests/usta_belege/run.sh`, `node --test packages/agents/tests/belege.test.mjs apps/admin/tests/usta-belege-worker.test.mjs apps/admin/tests/usta-belege-chat.test.mjs`.

Stufe 2: Migration `supabase/migrations/202612031301_usta_letters.sql`. Code: `packages/agents/src/letters.ts` (Briefing), `packages/documents/src/letterPdf.ts` (Antwort als PDF), `apps/admin/src/ustaLettersApi.ts` (`/api/agent/belege/letter`, `/letter/pdf`), `apps/admin/src/belegeAgentModel.ts` und `apps/admin/src/ui/AgentMessages.tsx` (`LetterCardView`), `apps/admin/src/documentImage.ts` (`photosPdf`, mehrere Seiten), `apps/admin/src/ustaEvents.ts` (`letter_due`). Tests: `supabase/tests/usta_letters/run.sh`, `node --test packages/agents/tests/letters.test.mjs apps/admin/tests/usta-letters-worker.test.mjs apps/admin/tests/usta-letters-chat.test.mjs apps/admin/tests/usta-app-events.test.mjs`.

## Bereich und Schalter

- Neuer Bereich `documents` („Belege“) in `usta_areas`, nach Statistiken. Rollen-Matrix: **Inhaber und Admin `propose`**, sonst niemand (`docs/USTA_BEREICHE.md`).
- Jeder Betrieb bekommt die Zeile **aus** (die Migration für bestehende, der Trigger für neue). Die Migration schaltet nichts ein.
- Einschalten nur der Betreiber per SQL, auf Wort des Inhabers, auditiert:

```sql
select public.set_usta_area_v1('<tenant-id>', 'documents', true, null, '<wer>, <Datum>');  -- an (Inhaber und Admin)
select public.set_usta_area_v1('<tenant-id>', 'documents', false, null, '<wer>, <Datum>'); -- aus
```

- Über allem bleibt der Usta-Schalter des Betriebs (`set_kitchen_agent_v1`): aus = Usta überall aus.
- Gate für Worker und Admin: `usta_belege_access_v1(tenant)` unter dem JWT der Person (an, Rolle, freigegeben).

## Anhängen: ein Beleg aus dem Chat

1. Büroklammer im Usta-Chat (Admin auf jeder Seite außer Sortiment, wo sie die Speisekarte nimmt; App „Usta“ auf dem Handy, dort mit Kamera). Erlaubt ist, was Belege beim Hochladen nimmt: PDF, Foto (JPEG, PNG, WebP; ein iPhone-Foto im HEIC-Format lehnt Belege mit Hinweis ab), E-Rechnung (XML), bis 10 MB. Eine Outlook-Mail (`.msg`) lehnt der Chat ab und verweist auf Belege. Ein großes Foto wird vorher wie in Belege verkleinert (`documentImage.ts`). **Mehrere Fotos auf einmal** (Stufe 2) sind die Seiten eines Dokuments: das Gerät fügt sie in der gewählten Reihenfolge zu einem PDF zusammen (`photosPdf`, eine JPEG-Seite je Foto, höchstens 30 Seiten und 10 MB; die Qualität sinkt stufenweise, bis es passt), dann geht es als eine Datei denselben Weg. Ein PDF oder eine E-Rechnung wird einzeln angehängt.
2. `POST /api/agent/belege/upload` (multipart: `tenantId`, `file`): Inhaber oder Admin, Bereich offen (`usta_belege_access_v1`), dann **derselbe Weg wie ein Upload in Belege** (`registerDocumentUpload`: Prüfung der Bytes, privater Speicher mit der Service-Rolle, `register_accounting_document_v1` mit der Person als Handelnde, Art „Beleg (Art offen)“, Quelle `ai`, KI-Auslesen sofort angestoßen, wenn es läuft). Antwort `201 {receipt, reading}`: die Felder der Karte, nie Pfad oder Link der Datei.
3. Die Karte im Chat zeigt Datei, **Lieferant, Datum, Brutto, Netto, Umsatzsteuer mit Steuersätzen, Kategorie, Art** und eine Zeile zum Stand. Solange die KI liest, liest die Karte den Beleg alle 3 Sekunden neu (`get_accounting_document_v1` unter dem Login der Person, höchstens etwa zwei Minuten).
4. **Bestätigen**: `approve_accounting_document_v1` mit `p_send = false` und Quelle `ai`, unter dem Login der Person. Der Beleg ist freigegeben, **nicht gesendet**. **Freigeben und an Lexware senden** (Stufe 2, nur wenn unter Belege die Lexware-Belegadresse eingetragen ist und die Art Rechnung, Kassenbon oder Gutschrift ist): derselbe Aufruf mit `p_send = true`, also dieselben Prüfungen wie unter Belege (Art sendbar, Adresse da, kein Duplikat ohne Haken); danach stößt der Chat den Versand gleich an (`POST /api/documents/run`) statt auf den nächsten Cron zu warten. Den Stand des Versands zeigt Belege. Ablehnen und Löschen bleiben unter Belege. Ein Duplikat (gleiche Datei oder gleiche Rechnungsnummer) bestätigt die Karte erst, wenn die Person ankreuzt, dass er trotzdem gilt (`p_ignore_duplicate`). Ohne Betrag ist Bestätigen aus.
5. **Korrigieren**: die Felder (Lieferant, Datum, Brutto, Umsatzsteuer, Kategorie, Art) direkt auf der Karte, gespeichert mit `update_accounting_document_v1` und Quelle `ai`; danach bestätigen.
6. **In Belege** öffnet die Seite Belege (in der App „Usta“ in einem neuen Tab).
7. **Ist ein Brief** (Stufe 2, nur bei offener Art): die Karte wird zur Brief-Karte und Usta liest den Brief (unten).

**KI-Auslesen aus** (`DOCUMENT_AI_PROVIDER` aus oder für den Betrieb ausgeschaltet): der Beleg wird trotzdem abgelegt; die Karte sagt „Auslesen ist aus“ und die Felder kommen über „Korrigieren“. Sensible Belege (Dateiname) liest die KI nie, wie in Belege.

Im Chat-Speicher des Tabs (sessionStorage) steht von einer Karte nur die Beleg-Id, der Dateiname und ob sie hier bestätigt wurde; die Felder werden beim Zurückkommen neu gelesen.

## Fragen zu Belegen

`POST /api/agent/belege/chat {tenantId, question, history?, stream?}`: Inhaber oder Admin, Bereich offen, Modell der Plattform an (`AGENT_AI_PROVIDER`). Auf der Seite Belege antwortet immer Usta in Belege; auf anderen Seiten geht eine Frage dorthin, wenn sie nach Belegen klingt (Beleg, Rechnung, Quittung, Kassenbon, Lieferant, Ausgaben, ausgegeben, gekostet, eingekauft, Vorsteuer, Umsatzsteuer; `isReceiptQuestion`), sonst wie bisher an Usta für die Bestellungen. Nennt die Frage eine Bestellung (`#1234`, `Nr. 1234`, `Bestellung 1234`), bleibt sie bei Usta für die Bestellungen, auch mit diesen Wörtern („Wurde der Beleg für Bestellung 1234 gedruckt?“). Ebenso als Nachfrage: Ging die letzte Frage in diesem Chat an Usta für die Bestellungen, bleibt „Und wurde der Beleg gedruckt?“ dort; nach Belege geht sie dann nur mit Einkaufs-Wörtern (Lieferant, Lieferantenrechnung, Einkauf, eingekauft, Ausgaben, Vorsteuer) oder einem Zeitraum („diesen Monat“, „im Oktober“). Ein bloßer Lieferantenname erkennt Usta nicht: „Was hat Le Patron gekostet?“ bleibt in einer solchen Nachfrage bei Usta für die Bestellungen, „Was hat Le Patron diesen Monat gekostet?“ oder „Lieferantenrechnungen von Le Patron“ geht nach Belege. Diese Nachfrage-Erkennung gilt nur im offenen Chat; nach dem Neuladen der Seite zählt die letzte Frage nicht mehr. Die Zeile „Beleg angehängt: <Datei>“ steht nur im Chat; als Verlauf (`history`) geht sie an kein Modell. Ist Usta für die Bestellungen aus, antwortet Usta in Belege überall.

Werkzeuge des Modells (nur lesen, je Frage höchstens drei Modellaufrufe, Budget vor jedem):

- `receipt_totals {from, to, groupBy: none|supplier|category|month, supplier?, category?}` → `usta_receipt_totals_v1`: Anzahl, Brutto, Umsatzsteuer, Netto, zu prüfen / freigegeben / gesendet; Lieferant enthält den Text (Groß- und Kleinschreibung egal); gruppiert nach Lieferant oder Kategorie (die 15 größten plus Rest) oder Monat. Höchstens zwei Jahre am Stück.
- `latest_receipts {limit, supplier?}` → `usta_receipt_latest_v1`: die neuesten Belege als Zeilen (Tag, Lieferant, Brutto, Umsatzsteuer, Kategorie, Art, Status), höchstens 20.

Gezählt werden nur Lieferanten-Belege (Rechnung, Kassenbon, Gutschrift, offene Art), nicht abgelehnte, nicht sensible, nie Briefe und nie die Z-Berichte aus HelloCash (Einnahmen). Tag eines Belegs ist sein Belegdatum, sonst der Tag des Hochladens (Berlin). Beträge in anderer Währung und Belege ohne Betrag stehen als Hinweis da, nicht in den Summen.

**Was das Modell sieht**: Summen, Anzahlen und die Zeilen oben, Beträge fertig als „178,50 €“, Daten als TT.MM.JJJJ, alles pseudonymisiert wie in den anderen Bereichen. **Nie**: eine Datei, ein Bild, den erkannten Text, einen Dateinamen, einen Speicherpfad oder Link, eine Id, eine E-Mail-Adresse oder wer hochgeladen hat (die Datenbank-Funktionen geben sie nicht zurück, und `belege.ts` lässt nur seine Felder durch). Den Wissenskern liest Usta in Belege nicht. Zugangsdaten in einer Frage gehen nicht an das Modell (`credentialReply`). Die Datei eines Belegs geht nur an die KI des Auslesens (`docs/BELEGE.md`, „KI-Auslesen“), nicht an Usta.

## Briefe und Dokumente (Stufe 2)

Ein Brief oder ein anderes Dokument wird im Chat **genauso fotografiert und abgelegt** wie ein Beleg (oben, auch mit mehreren Seiten). Das KI-Auslesen (`docs/BELEGE.md`, Anbieter laut `DOCUMENT_AI_PROVIDER`) erkennt die Art und speichert den Text. Dann:

- **Rechnung, Kassenbon, Gutschrift** → die Beleg-Karte wie bisher: bestätigen oder **Freigeben und an Lexware senden** (oben). Usta liest sie nicht als Brief.
- **Brief oder Dokument** (laut Auslesen, laut Art, oder die Person tippt „Ist ein Brief“) → die **Brief-Karte**, und Usta brieft den Inhaber, bevor irgendetwas passiert:

`POST /api/agent/belege/letter {tenantId, documentId}` (`ustaLettersApi.ts`): Inhaber oder Admin, Bereich Belege offen. Der Worker liest das Dokument unter dem Login der Person (`get_accounting_document_v1`) und gibt seinen **erkannten Text** an Ustas Modell (`AGENT_AI_PROVIDER`), **pseudonymisiert** (`packages/agents/src/letters.ts`: ein erster Durchgang findet die Namen, danach wird jede Schreibweise und jeder Namensteil zum selben Platzhalter; Mail-Adressen, Telefonnummern, IBAN und Anschriften als Platzhalter; Links als „[Link]“; höchstens 8000 Zeichen). Ein Aufruf, Werkzeug `letter_brief`: braucht es eine Antwort, Kategorie (Behörde, Finanzamt, Versicherung, Bank, Vermieter, Lieferant, Kunde, Personal, Vertrag, Werbung, Sonstiges), Absender, Datum (ein Datum vor 2000 oder mehr als ein Jahr voraus verwirft Usta), **Frist** (eine Frist wie „innerhalb von 14 Tagen“ ab dem Datum des Briefs; eine unplausible Frist — mehr als 60 Tage vorbei, mehr als drei Jahre weg oder vor dem Brief — verwirft Usta), **worum es geht**, **Ustas Vorschlag** und bei einer Antwort der **Antwortentwurf** (Betreff und Text, nichts zusagen, was der Betrieb nicht bestätigt hat). Die Antwort wird geprüft und zurückübersetzt; ein unbekannter Platzhalter oder ein Klarwert kostet die Zusammenfassung (Fehler `answer_check_failed`) bzw. nur die betroffene Zeile. Eine Antwortadresse nimmt Usta nur, wenn sie im Brief steht (sie ging als Platzhalter hinein); eine erfundene Adresse nie.

Gespeichert unter dem Login der Person mit `record_usta_letter_v1` (Quelle `ai`): eine Zeile in `usta_letters` (Art `file` oder `reply`, Zusammenfassung, Vorschlag, Frist, Antwort). Solange das Dokument „zu prüfen“ ist, wird es zur Art **Brief** (bei Antwort, oder wenn das Auslesen Brief sagte) oder **Dokument**, und Absender, Datum und Kategorie werden gesetzt, **wo noch nichts steht** (was die Person eingetragen hat, bleibt). Ein schon gelesener Brief wird aus der Datenbank beantwortet (kein zweiter Modellaufruf, kein zweiter Entwurf).

**Nie an Ustas Modell**: ein als sensibel markiertes Dokument (Usta liest es nicht, die Karte sagt es), ein Brief, dessen Anfang sensibel klingt (dieselben Wortstämme wie in Belege, `looksSensitive`, z. B. Krankenkasse, Arbeitsunfähigkeit, Strafsache; die Karte bietet dann nur Ablegen), ein Brief mit Zugangsdaten oder Codes (Passwort, Aktivierungscode, PIN, TAN, Einmalcode), ein Brief ohne erkannten Text, eine Rechnung oder ein abgelehnter Beleg (`not_a_letter`), nichts im **Vorführ-Modus** (`demo_mode`; die Karte blendet Zusammenfassung, Vorschlag, Adresse und Antwort dort aus). Den Wissenskern liest Usta hier nicht.

Die **Brief-Karte** zeigt Absender, Datum, Kategorie, Frist, Art, „Worum es geht“ und „Mein Vorschlag“, und:

- **Ablegen**: das Dokument bekommt seine Art (Brief oder Dokument, falls noch offen) und wird freigegeben (`approve_accounting_document_v1`, `p_send = false`): unter Belege „Abgelegt“, **nie gesendet**. Usta legt nichts von allein ab.
- **Korrigieren**: Absender, Datum, Kategorie (Vorschläge aus der Liste oben, jedes andere Wort geht auch) mit `update_accounting_document_v1`, die Frist mit `set_usta_letter_v1`.
- **Erledigt** / **Wieder offen** (bei Antwort oder Frist): `set_usta_letter_v1 {status}`.
- **Antwort per Mail**: steht im Brief die Mail-Adresse des Absenders und ist Ustas Bereich E-Mails für die Person offen und eingerichtet (`docs/USTA_MAIL.md`), legt der Worker, nachdem die Lesung gespeichert ist, einen **Entwurf** in Ustas Mail an (`save_usta_mail_draft_v1`, Quelle `ai`) und verknüpft ihn mit dem Brief (`set_usta_letter_v1`, Antwort dann per Mail); scheitert der Entwurf (oder lässt er sich nicht verknüpfen, dann wird er verworfen, `discard_usta_mail_draft_v1`), bleibt die Antwort ein Brief für die Post; der Entwurf erscheint als eigene Karte unter der Brief-Karte (und unter E-Mails) und geht **nur mit „Senden“** der Person raus (`/api/usta/mail/send`, wie jede Mail von Usta). Ist er gesendet, steht der Brief auf „Beantwortet“ (Trigger auf `usta_mail_drafts`).
- **Antwort per Post** (keine Adresse im Brief, Mail nicht eingerichtet, Bereich E-Mails aus): der Antworttext auf der Karte, **Antwort ändern** (gespeichert mit `set_usta_letter_v1`), **Text kopieren** und **Antwort als PDF** (`POST /api/agent/belege/letter/pdf`: A4 mit Betrieb, Empfänger = Absender des Briefs, Datum, Betreff, Text; `packages/documents/src/letterPdf.ts`; nichts gespeichert, nichts gesendet). Der Inhaber druckt, unterschreibt und schickt ihn selbst.

**Fristen im Blick**: offene Briefe mit Antwort oder Frist erscheinen in der App „Usta“ als Ereignis `letter_due` (`usta_letter_signals_v1`, nur Service-Rolle; `docs/USTA_APP.md`): je näher die Frist, desto dringender (vorbei oder höchstens 2 Tage: Dringend, höchstens 7 Tage: Prüfen, sonst Info; eine Antwort ohne Frist: Prüfen). Titel und Grund nennen nur die Kategorie und die Frist, nie Absender oder Inhalt. Beantwortet, erledigt, abgelehnt oder als sensibel markiert: das Ereignis endet von selbst.

Im Chat-Speicher des Tabs steht auch von einer Brief-Karte nur Id und Dateiname; Briefing und Antwort werden beim Zurückkommen aus der Datenbank gelesen. Log-Zeilen tragen nur Ids und Codes, nie Absender, Text, Zusammenfassung oder Adresse.

## Kosten

Fragen werden als Feature `agent.belege` erfasst (`record_ai_usage_v1`, Migration `202612022101`) und zählen gegen das Monatsbudget und Ustas Tagesbudget wie die anderen Bereiche (`kitchen_agent_budget_allows_v1`). Das Briefing eines Briefs (Stufe 2) zählt ebenso als `agent.belege` (ein Modellaufruf je Brief, Budget davor). Das Auslesen eines Belegs oder Briefs bleibt `receipt` (`docs/BELEGE.md`).

## Was noch nicht geht (spätere Stufen)

Senden an BuchhaltungsButler aus dem Chat, ein Beleg direkt aus der Kamera-Ansicht des Scanners, Ablehnen oder Löschen aus dem Chat (Löschen bleibt dem Inhaber unter Belege), eine Antwort per Post mit Briefkopf oder Anlage, Fristen in der Chef-Briefing-Mail, Briefe im Chef-Briefing des Admins. Nichts geht je automatisch raus und nichts wird bezahlt: Senden bleibt der Klick des Menschen.
