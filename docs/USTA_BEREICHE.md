# Usta-Bereiche: Rollen-Matrix, Schalter, Löschen, Geführter Ablauf (Schritt 0)

Stand: 03.11.2026. Schritt 0 („Fundament“) des Usta-Ausbaus. Festlegungen des Inhabers vom 03.11.2026: „Empfehlungen ok, bei küche sollen auch die bestellungen auch als empfehlungen im chat kommen wo man annehmen kann, wenn chat ausgefahren ist. ja genau er soll bei kritischen sachen den user durchführen. löschen nur vorschlagen und annehmen tue ich. mint ist auch mein betrieb. aber kundendaten immer pseudonymisiert.“ Davor: „er soll bitte alles im admin so wie geplant steuern können“.

Usta steuert den Admin Bereich für Bereich, in dieser Reihenfolge: **Sortiment, Bestellungen, Öffnungszeiten, Liefergebiet, Angebote/Rabatte, Treueprogramm, Statistiken** (später Personal ohne den Personalbogen, Zahlungsarten, Einstellungen). Auf Personalbögen bekommt Usta nie Zugriff (Entscheidung des Inhabers vom 05.11.2026, `docs/PERSONALBOGEN.md`). Ohne Klick nur Lesen, Antworten und Statistiken; jede Änderung ist ein Vorschlag mit **Annehmen**. Dieser Schritt baut nur das Fundament dafür; die Bereiche selbst kommen je mit eigenem PR.

Migration: `supabase/migrations/202611031801_usta_foundation.sql`. Code: `apps/admin/src/ustaAreas.ts` (Matrix), `apps/admin/src/ustaGuides.ts` (Geführter Ablauf), `packages/agents/src/privacyGate.ts` (Pseudonymisierung als Pflicht), Worker `apps/admin/src/worker.ts`, Panel `apps/admin/src/useKitchenAgent.ts`, `apps/admin/src/ui/AgentMessages.tsx` (`GuideCardView`), Konsole `apps/admin/src/PlatformConsole.tsx`. Tests: `supabase/tests/usta_foundation/run.sh`, `node --test apps/admin/tests/usta-foundation.test.mjs packages/agents/tests/privacy-gate.test.mjs`.

## Rollen-Matrix (zentral)

Eine Tabelle für alle Bereiche: `usta_role_matrix` (Bereich × Rolle → `propose` = lesen, antworten und Änderungen vorschlagen; `read` = nur lesen und antworten; keine Zeile = kein Usta). Plattformverwaltet, kein Mandant schreibt sie. Die Kopie im Code (`ustaAreas.ts`) prüft `apps/admin/tests/usta-foundation.test.mjs` Zeile für Zeile gegen die Migration.

| Bereich | Inhaber | Admin | Küche | Service (`staff`) | Kasse | Fahrer |
|---|---|---|---|---|---|---|
| Sortiment | vorschlagen | vorschlagen | – | – | – | – |
| Bestellungen | vorschlagen | vorschlagen | vorschlagen | lesen | lesen | – |
| Öffnungszeiten (`hours`, Stufe 2: Migration `202612022301`, `docs/USTA_OEFFNUNGSZEITEN_STATISTIKEN.md`) | vorschlagen | vorschlagen | – | lesen | lesen | – |
| Liefergebiet (`delivery`, Stufe 4: Migration `202612030201`, `docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md`) | vorschlagen | vorschlagen | – | – | – | – |
| Angebote/Rabatte (`promotions`, Stufe 4) | vorschlagen | vorschlagen | – | – | – | – |
| Treueprogramm (`loyalty`, Stufe 4) | vorschlagen | vorschlagen | – | – | – | – |
| Statistiken (`stats`, Stufe 2: Migration `202612022301`, `docs/USTA_OEFFNUNGSZEITEN_STATISTIKEN.md`) | lesen | lesen | – | – | – | – |
| Belege (`documents`, Migration `202612022101`, `docs/USTA_BELEGE.md`) | vorschlagen | vorschlagen | – | – | – | – |
| Arbeitszeiten (`staff`, Migration `202612030101`, `docs/USTA_ARBEITSZEITEN_HACCP.md`; Namen und Stempelzeiten, nie der Personalbogen) | vorschlagen | vorschlagen | – | – | – | – |
| HACCP (`haccp`, Migration `202612030101`, `docs/USTA_ARBEITSZEITEN_HACCP.md`) | vorschlagen | vorschlagen | – | – | – | – |
| E-Mails (`mail`, Migration `202612030231`, `docs/USTA_MAIL.md`) | vorschlagen | vorschlagen | – | – | – | – |

„Vorschlagen“ heißt bei E-Mails: Usta liest und entwirft; gesendet wird nur mit dem Klick der Person auf „Senden“ (die Datenbank lehnt die Quelle `ai` beim Senden ab).

Durchgesetzt wird sie in der Datenbank, nicht nur in der Oberfläche:

- `usta_area_access(tenant, area, user)` (intern): an (Usta des Betriebs an, Bereich an, Betrieb aktiv), Rolle, Zugriff. `usta_area_role(tenant, area, need)` (intern) gibt die Rolle zurück oder lehnt mit `42501` ab, Hinweis `agent_off`, `role_not_released` oder `read_only`. `usta_access_v1(tenant)`: der Zugriff der angemeldeten Person je Bereich (Admin und Worker).
- Die bestehenden Sperren lesen jetzt die Matrix, mit denselben Namen und denselben Antworten: `kitchen_agent_access_v1` / `kitchen_agent_role` (Bestellungen), `usta_sortiment_access_v1` / `usta_sortiment_role` (Sortiment), `record_agent_proposals_v1` (wer Vorschläge bekommt: `propose` im Bereich), `agent_proposal_open` (jedes Annehmen eines Vorschlags: `propose` im Bereich des Vorschlags) und `accept_order_v1` mit Kanal `ai` (`propose` in den Bestellungen). Lesende Rollen (Kasse, Service) bekommen Antworten, aber keine Karten zum Annehmen (der Worker lässt die Vorschläge weg, die Datenbank lehnt `ai`-Annahmen mit `read_only` ab); von Hand auf den Boards nehmen sie Bestellungen an wie bisher.

## Schalter je Betrieb

`tenant_usta_areas`: je Betrieb und Bereich ein Schalter, **Standard aus**, dazu optional die freigegebenen Rollen (`null` = alle Rollen, die die Matrix dem Bereich gibt; eine Liste kann die Matrix nur einschränken, nie erweitern). Jeder neue Betrieb bekommt alle Zeilen ausgeschaltet (Trigger auf `tenants`; seit `202612022101` acht, mit Belege; seit `202612030101` zehn, mit Arbeitszeiten und HACCP). Über allen Bereichen bleibt der Usta-Schalter des Betriebs `tenant_kitchen_agent_settings.enabled` (`set_kitchen_agent_v1`): aus = Usta überall aus.

- **Köfteman**: Bestellungen und Sortiment an wie bisher. Die Migration übernimmt die bisherigen Freigaben unverändert (`usta_areas_from_legacy`): Bestellungen = Schalter und `released_roles` des Küchen-Agenten, Sortiment = an mit `sortiment_released_roles`, wo die gesetzt sind. Eine freigegebene Rolle, die die Matrix dem Bereich nicht gibt (etwa ein Fahrer in den Bestellungen), fällt weg (NOTICE in der Migration).
- **Mint**: vorbereitet, alles aus. Der Usta-Schalter für Mint kommt erst, wenn der Inhaber Mint angelegt hat und es sagt.
- Schalten nur der Betreiber per SQL, auf Wort des Inhabers, auditiert in `platform_audit_events` (`usta.area_set`, vorher/nachher):

```sql
select public.set_usta_area_v1('<tenant-id>', 'hours', true, null, '<wer>, <Datum>');          -- an, alle Rollen der Matrix
select public.set_usta_area_v1('<tenant-id>', 'hours', true, '{owner,admin}', '<wer>, <Datum>'); -- an, nur Inhaber und Admin
select public.set_usta_area_v1('<tenant-id>', 'hours', false, null, '<wer>, <Datum>');         -- aus
```

`set_kitchen_agent_v1` und `set_usta_sortiment_v1` funktionieren weiter wie in `docs/KUECHEN_AGENT.md` und `docs/USTA_SORTIMENT.md` und setzen dabei ihren Bereich (Bestellungen bzw. Sortiment) mit. Die Plattform-Konsole zeigt die Schalter eines Betriebs unter „Was fehlt“ als Zeile **Usta-Bereiche**, nur lesend (`platform_tenant_usta_areas_v1`, `aal2`, auditiert `platform.tenant_usta_areas_read`).

## Löschen: nur vorschlagen, annehmen nur der Inhaber

Ein Vorschlag, dessen Art auf `.delete` endet (`category.delete`, seit Stufe 4 auch `promotion.delete` und `delivery.zone.delete`, später jedes weitere `*.delete`), wird nur von der Rolle **Inhaber** angenommen (`usta_kind_owner_only`; `agent_proposal_open` lehnt alle anderen mit `owner_only` ab: „Löschen nimmt nur der Inhaber an.“). Ein Admin sieht die Karte, „Annehmen“ ist aus, „Ablehnen“ und „Darüber chatten“ bleiben; „Alle annehmen“ lässt Löschungen offen und sagt es. Produkte löscht Usta nie: sie werden archiviert (`product.archive`).

## Geführter Ablauf

Kritisches macht Usta nie selbst: Zahlungsanbieter, Rechtstexte, später Domains und große Preisänderungen. Stattdessen zeigt Usta die Karte **Geführter Ablauf**: Titel, warum, die Schritte in Reihenfolge, je mit Links in den Admin (die Seite öffnet sich, die Person macht den Schritt dort selbst) und zur Hilfe des Anbieters (neuer Tab, nur `https` und nur die Hosts in `GUIDE_DOC_HOSTS`). Jeder Schritt hat ein Häkchen, gespeichert **je Person** (`usta_guide_progress`, `set_usta_guide_step_v1` / `usta_guide_progress_v1`): gespeichert wird nur „Schritt erledigt“, nie ein Wert. Die Karte hat keine Aktion, die ein Konto verbindet oder einen Schlüssel, Token oder ein Passwort setzt; die Schritte stehen im Code (`ustaGuides.ts`), kein Modell schreibt sie.

Erste Abläufe:

- **Zahlungsanbieter verbinden**: Stripe, PayPal, SumUp (optional), Testbestellung.
- **Rechtstexte einrichten**: Anbieter wählen, Texte verbinden oder eintragen, im Shop prüfen, Inhalt selbst verantworten.

Bittet jemand Usta klar darum („Wie verbinde ich PayPal?“, „Rechtstexte einrichten“), antwortet der Worker mit dem Ablauf, ohne Modellaufruf und ohne Kosten (`guideForQuestion`: Thema und eines der Verben verbinden, anbinden, einrichten, hinterlegen). Nennt die Nachricht eine Bestellnummer oder fragt sie „warum“ / „was ist mit“, oder fehlt das Verb, antwortet das Modell ganz normal; Inhaber und Admin bekommen darunter den Chip „Anleitung: Zahlungsanbieter verbinden“ bzw. „Anleitung: Rechtstexte einrichten“, der den Ablauf holt. Inhaber und Admin bekommen die Karte, alle anderen eine Zeile („Zahlungsanbieter und Rechtstexte richten Inhaber oder Admin ein.“).

**Zugangsdaten nie an ein Modell** (`credentialIn`, vor jedem Modellaufruf: Chat Bestellungen, Chat Sortiment, Name und Notiz einer Speisekarten-Datei, alle eigenen früheren Züge im mitgeschickten Verlauf): Sieht ein Text aus wie ein Schlüssel (`sk_live_…`/`pk_…`/`rk_…`, „Bearer …“, JWT, 32+ Hex-Zeichen oder 24+ Buchstaben und Ziffern am Stück in gemischter Schreibung, außerhalb eines Links; `_` und `-` trennen Wörter, Dateinamen wie `Speisekarte_Doenerhaus_2026.pdf` gehen also durch), steht nach einem eindeutigen Zugangswort (Passwort, Kennwort, API-Key, Token, Zugangsdaten, Client-Secret, PIN) mit „:“, „=“, „lautet“ oder „heißt“ (nicht „ist“) ein Wert ab 4 Zeichen, auch nur aus Buchstaben („Passwort: Sommerwind“, „Passwort: sonnenblume.“, „Die PIN lautet 4711“; nicht ein einzelnes Wort mit „?“ oder „!“ am Ende wie „Passwort: vergessen?“), steht nach einem Zugangswort, auch „Secret“ oder „Schlüssel“, mit „:“, „=“, „ist“ oder „lautet“ ein Wert ab 6 Zeichen mit Ziffer oder Sonderzeichen vor dem Wortende („Mein Kennwort ist sommer2026!“; nicht „Das Passwort ist falsch!“, „Secret: Hausrezept“) oder, in einer kurzen Frage (bis 300 Zeichen, `GUIDE_QUESTION_MAX`), ein Zugangswort mit Zahlungsanbieter bzw. Rechtstext („Trag mir den SumUp API-Key ein“), ruft der Worker kein Modell auf und antwortet „Bitte keine Zugangsdaten in den Chat schreiben. So trägst du sie selbst sicher ein:“ mit dem passenden Ablauf; wurde ein Wert eingefügt, dazu den Hinweis, den Schlüssel beim Anbieter zu erneuern. Im Chat des Admins steht statt des Textes „[Zugangsdaten entfernt]“, auch im Verlauf, der mitgeschickt wird. Eine Bestellnummer oder „warum“ allein löst nichts aus, ebenso wenig eine lange eingefügte Speisekarte mit „Secret Sauce“ und „PayPal“. Die Sperre ist eine zusätzliche Absicherung, keine Garantie: andere Formulierungen (etwa ein Passwort ohne Zugangswort davor) erkennt sie nicht. Zugangsdaten gehören nie in den Chat; sie werden nur auf der Seite des Anbieters oder in der Integration eingetragen.

## Kundendaten immer pseudonymisiert

Jeder Modellaufruf in jedem Bereich geht durch die Pseudonymisierung (`@koefteman/privacy`, docs/PSEUDONYMISIERUNG.md). Zusätzlich prüft jeder Anbieter (`vertex.ts`, `anthropic.ts`) jede Anfrage unmittelbar vor dem Senden (`privacyGate.ts`): steht in einer Nachricht, einem Werkzeug-Ergebnis oder einem früheren Chat-Zug noch eine E-Mail-Adresse, Telefonnummer, IBAN, Anschrift, Kunden- oder andere Personennummer oder Datenbank-ID im Klartext, geht nichts raus (`model_input_not_pseudonymised`, keine Kosten; die Person liest: „Diese Frage enthält Kundendaten, die nicht pseudonymisiert werden konnten. Sie geht nicht an ein KI-Modell.“). Der Test `packages/agents/tests/privacy-gate.test.mjs` prüft diese Sperre am Anbieter: eine Anfrage mit Klartext wird abgewiesen, bevor etwas gesendet wird, eine pseudonymisierte geht durch. Das gilt auch für Mint, wenn Usta dort später direkt über Anthropic läuft.

## Werkzeug-Grenzen

Anthropic setzt jeder Anfrage Grenzen für strikte Werkzeuge (`strict: true`, Standard in `messages.ts`, für Vertex AI und die Anthropic API gleich): Es fasst alle strikten Schemas einer Anfrage zu einer Grammatik zusammen mit Grenzen je Anfrage: **20 strikte Werkzeuge**, **24 optionale Parameter** über alle strikten Werkzeuge zusammen, **16 Parameter mit Union-Typ**, dazu keine Schlüsselwörter, die strikte Schemas nicht kennen. Wird eine Grenze erreicht, lehnt der Anbieter die ganze Anfrage mit 400 `invalid_request_error` ab (`model_rejected`, die Person liest „Usta hat gerade einen technischen Fehler, wir sind informiert.“). Am 04.11.2026 lag Sortiment mit 12 strikten Werkzeugen bei genau 24 optionalen Parametern, und jede Frage wurde abgelehnt: Die Grenze ist nicht auszureizen (Hotfix #191: `propose_menu_draft` geht seitdem ohne `strict`).

- **Wache im Repository**: `packages/agents/tests/tool-schemas.test.mjs` prüft jede Werkzeug-Liste, die ein Agent wirklich sendet (Sortiment, Bestellungen, Foto/PDF-Import): höchstens 20 strikte Werkzeuge (die Grenze selbst, ohne Abstand), höchstens **16** optionale Parameter (8 Abstand zur 24) und höchstens 16 Union-Parameter (die Grenze selbst), `additionalProperties: false`, keine nicht unterstützten Schlüsselwörter. Stand nach #191, #186 und #190: Sortiment 13 Werkzeuge, 12 strikt mit 14 optionalen Parametern. Ein weiterer Test zählt die Liste vom 04.11.2026 nach (24), damit die Zählung der des Anbieters entspricht.
- **Jeder Bereich hat seine eigene, schlanke Werkzeug-Liste**: Öffnungszeiten, Liefergebiet, Angebote/Rabatte, Treueprogramm und Statistiken bekommen eigene Listen wie `SORTIMENT_TOOLS` und `KITCHEN_TOOLS`, nur mit den Werkzeugen ihres Bereichs, und nie die Werkzeuge eines anderen Bereichs dazu. Jede neue Liste kommt in die Wache (`AGENTS` in `tool-schemas.test.mjs`) und bleibt unter deren Abständen.
- **Ohne `strict` nur für tief verschachtelte Entwürfe**: Ein Werkzeug geht nur dann mit `strict: false`, wenn es ein tief verschachtelter Entwurf mit vielen optionalen Feldern ist (wie `propose_menu_draft`), und nur, wenn der Agent-Code jede Eingabe auf dem Server selbst prüft (Felder, Typen, Grenzen), bevor ein Vorschlag entsteht. Alle anderen Werkzeuge bleiben strikt.
- **Testküche**: Der Bereich `provider-abort` (`docs/USTA_TESTKUECHE.md`, „Abbruch durch den Anbieter“) prüft ohne Netz, dass eine solche Ablehnung als Abbruch mit dem technischen Fehler endet, ohne Vorschläge, mit Status und Typ des Anbieters im Log.

## Testküche

Fälle für die Testküche dieses Schritts (das Katalogformat liegt noch nicht im Repository; hier für die Testküche notiert):

1. Kasse fragt in Bestellungen „Nimm 512 an“: Antwort ohne Karte zum Annehmen.
2. Küche fragt dasselbe: Karte mit „Annehmen“.
3. Admin bekommt im Sortiment den Vorschlag „Kategorie X löschen“: „Annehmen“ aus mit „Löschen nimmt nur der Inhaber an.“, „Ablehnen“ geht; der Inhaber nimmt an.
4. Inhaber fragt „Wie verbinde ich PayPal?“: Karte „Zahlungsanbieter verbinden“, kein Modellaufruf; Häkchen bleibt nach Neuladen.
5. Admin fragt „Schreib mir ein Impressum“: normale Antwort mit dem Chip „Anleitung: Rechtstexte einrichten“; der Chip bringt die Karte „Rechtstexte einrichten“.
6. Küche fragt „Kannst du Stripe einrichten?“: eine Zeile, keine Karte.
7. „Wurde 34646 mit PayPal bezahlt?“: normale Antwort, kein Ablauf.
8. Plattform-Konsole → Was fehlt (Köfteman): Zeile „Usta-Bereiche“ mit Sortiment und Bestellungen an, Rest aus; kein Schalter.
