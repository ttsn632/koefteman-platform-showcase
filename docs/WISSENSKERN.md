# Wissenskern (RAG-Wissensspeicher)

Stand: 01.11.2026 (Teil 1: Speicher, Chunking, Embedding-Anbindung; Teil 2: Pseudonymisierung angebunden, Suche, Admin-Chat mit Quellen; alles **ausgeschaltet**). Betriebsanleitung für Plattform und Entwicklung. Hier stehen keine Geheimnisse.

Der Wissenskern macht die Dokumente eines Betriebs durchsuchbar, damit später ein Admin-Chat Fragen mit Quellenangabe beantworten kann („Was hat uns Metro im Oktober für Tomaten berechnet?“ → Antwort mit Verweis auf Beleg und Seite). Er ist streng pro Betrieb getrennt, löscht mit der Quelle und schickt keinen Text mit Personenbezug an ein KI-Modell, bevor die Pseudonymisierung steht.

## Was gebaut ist und was nicht

| Teil | Stand |
|---|---|
| Tabelle `knowledge_chunks` mit `pgvector`, RLS, Löschregeln, Sperren | gebaut (Migration `202610311001_knowledge_chunks.sql`) |
| Chunker (Abschnitte je Seite, deutsch, mit Überlappung) | gebaut (`packages/knowledge/src/chunker.ts`) |
| Embedding-Schnittstelle und Client für Google Vertex AI (EU) | gebaut, **aus** (`packages/knowledge/src/embeddings.ts`, `vertex.ts`) |
| Indexer für das Outbox-Ereignis `document.indexable` | gebaut, läuft noch nirgends (`packages/knowledge/src/indexer.ts`) |
| Pseudonymisierung vor dem Embedding | gebaut: `@koefteman/privacy` ist der Standard-Hook des Indexers (`packages/knowledge/src/privacy.ts`); nur mit ausdrücklich `pseudonymize: null` bettet er nichts ein |
| Suche (Retrieval-RPC `search_knowledge_chunks_v1`) | gebaut (Migration `202611011301_knowledge_search.sql`, `packages/knowledge/src/search.ts`) |
| Admin-Chat mit Quellen (`POST /api/knowledge/chat` im Admin-Worker) | gebaut, **aus** (`packages/knowledge/src/chat.ts`, `claude-vertex.ts`); Oberfläche kommt mit dem Agent-Panel |
| KI-Budget je Betrieb (30 € im Monat): Wächter vor jedem Modellaufruf, Verbrauch erfasst (Indexer und Chat) | gebaut (`packages/knowledge/src/metering.ts`, `docs/KI_VERBRAUCH.md`) |
| Anbindung des Indexers im Admin-Worker (Zeitplan), Integration `knowledge`, Backfill | offen |
| Briefe und E-Mails als Quelle | später (eigene Migration) |

Heute wird also nichts eingebettet: Der Anbieter `knowledge` ist in `tenant_integrations` nicht zugelassen, der Indexer läuft noch in keinem Zeitplan, die gesammelten `document.indexable`-Aufträge warten deshalb weiter (`docs/BELEGE.md` „Für einen späteren Wissensspeicher“). Der Chat antwortet, solange sein Schalter oder die Embeddings aus sind, mit `503 chat_disabled`.

## Datenfluss

1. Ein Beleg bekommt Text oder ändert sich → Trigger stellt den Outbox-Auftrag `document.indexable` (Anbieter `knowledge`) ein, ohne Inhalt (seit `202610221701`).
2. Der Indexer (`knowledgeIndexHandler`, über `runOutbox` aus `packages/integrations`) liest den aktuellen Zustand mit `knowledge_subject_v1`:
   - **nicht indexierbar** (gelöscht, sensibel, abgelehnt, kein Text) oder **Art nicht zugelassen** → alle Abschnitte des Belegs löschen (`delete_knowledge_chunks_v1`), fertig;
   - **unverändert** (gleicher `textHash`, gleiches Modell, gleiche Chunker-Version, laut `knowledge_chunk_state_v1`) → nichts zu tun;
   - sonst weiter mit 3.
3. **Sperre vor jedem Modellaufruf**: Fehlt der Embedding-Anbieter (Plattform-Schalter aus oder Einstellungen unvollständig) oder ist der Pseudonymisierungs-Hook ausdrücklich abgeschaltet (`null`), wartet der Auftrag (`deferred`, 6 Stunden, zählt nicht als Versuch). Es geht kein Text hinaus. Ebenso ohne Verbrauchszähler (`meter`); direkt vor dem Embedding fragt der Indexer außerdem das KI-Budget des Betriebs und wartet, wenn es aufgebraucht ist (`docs/KI_VERBRAUCH.md`).
4. **Chunking** (`chunkPages`): je Seite, nie über eine Seitengrenze; zuerst an Absätzen, dann an Sätzen, dann an Zeilen, dann an Wörtern. Satzenden sind deutsch erkannt (kein Schnitt nach „z. B.“, „Nr.“, „inkl.“, „MwSt.“, Initialen oder „1. Oktober“). Kassenbon- und Rechnungszeilen bleiben ganz. **Tabellen** (aufeinanderfolgende Zeilen mit Spaltenstruktur, z. B. Trennzeichen oder Beträge am Zeilenende) bleiben als Block zusammen; nur wenn eine einzelne Tabelle die Zeichengrenze überschreitet, wird sie an Zeilen- bzw. Wortgrenzen geschnitten. Höchstens 1.500 Zeichen je Abschnitt, 200 Zeichen Überlappung mit dem vorigen Abschnitt derselben Seite. Jeder Abschnitt ist ein **wörtlicher Ausschnitt** seiner Seite (die Datenbank prüft das). Deterministisch; die Version steht in `CHUNKER_VERSION` (aktuell 2). Mehr als 2.000 Abschnitte je Beleg lehnt der Indexer ab (`too_many_chunks`), bevor Pseudonymisierung oder Embedding laufen – dieselbe Obergrenze wie `replace_knowledge_chunks_v1`.
5. **Pseudonymisierung** (Standard-Hook `privacyPseudonymizeHook`): jeder Abschnitt geht durch `@koefteman/privacy` (E-Mail, Telefon, IBAN, Kennungen, Adressen, Anrede und häufige Vornamen werden zu Platzhaltern), mit einer frischen Sitzung je Abschnitt; das Mapping braucht ein Embedding nicht und verfällt sofort, es wird nirgends gespeichert oder protokolliert. Lehnt der Hook einen Abschnitt ab (leer oder Fehler, er sperrt im Zweifel), wird der ganze Beleg nicht aufgenommen (vorhandene Abschnitte werden gelöscht).
6. **Embedding**: nur der pseudonymisierte Text geht an das Modell (`task_type` `RETRIEVAL_DOCUMENT`).
7. **Speichern** (`replace_knowledge_chunks_v1`): ersetzt alle Abschnitte des Belegs in einer Transaktion. Die Funktion sperrt die Belegzeile, prüft erneut, dass er indexierbar und zugelassen ist und dass sein Text noch der ist, aus dem geschnitten wurde (`textHash`); sonst speichert sie nichts (`not_indexable` löscht zusätzlich, `stale` wartet auf das nächste Ereignis). Gespeichert wird der **Originalwortlaut** des Abschnitts (für Zitate im Admin), nicht der pseudonymisierte.

Metadaten wie Lieferant, Datum, Art oder Kategorie stehen nicht in `knowledge_chunks`; die Suche liest sie später aktuell am Beleg. So ändert eine Korrektur am Beleg nichts am Speicher.

## Tabelle `knowledge_chunks`

| Spalte | Inhalt |
|---|---|
| `tenant_id` | Betrieb; Fremdschlüssel auf `tenants`, mit Kaskade |
| `subject_type`, `document_id` | Quelle (heute immer `accounting_document`); Fremdschlüssel `(tenant_id, document_id)` auf `accounting_documents(tenant_id, id)` mit Kaskade: ein Abschnitt kann nie auf den Beleg eines anderen Betriebs zeigen |
| `page`, `chunk_index` | Seite der Quelle (ab 1) und Position im Beleg (ab 0); eindeutig je Beleg |
| `content` | der Abschnitt im Originalwortlaut |
| `text_hash`, `source_text_hash` | SHA-256 des Abschnitts (von der Datenbank gesetzt) und des ganzen Belegtexts beim Schneiden |
| `token_count` | Tokens, die das Modell gezählt hat |
| `embedding` | `halfvec(3072)` (Schema `extensions`), HNSW-Index für Kosinus-Abstand |
| `embedding_model`, `chunker_version` | z. B. `vertex:gemini-embedding-001` und `2`; ein anderes Modell oder ein neuer Chunker bettet neu ein |
| `created_at` | Zeitpunkt |

**Zugriff**: RLS an; Inhaber und Admins lesen die Abschnitte ihres Betriebs (wie die Belege selbst), Mitarbeiter und andere Betriebe nichts, `anon` gar nichts. Geschrieben wird nur über die Service-Funktionen (`replace_knowledge_chunks_v1`, `delete_knowledge_chunks_v1`, lesend `knowledge_chunk_state_v1`); `service_role` hat keine direkten Tabellenrechte. Ausdrückliche `GRANT`/`REVOKE` (`docs/DATA_API_GRANTS.md`).

## Löschen

Embeddings aus personenbezogenen Texten gelten als personenbezogen; jeder Abschnitt ist deshalb fest mit seinem Beleg verknüpft und geht mit ihm:

- **Beleg gelöscht** oder **Betrieb gelöscht** → Fremdschlüssel-Kaskade, sofort.
- **Als sensibel markiert, abgelehnt, Text weg, Text geändert, Art nicht mehr zugelassen** → Trigger `accounting_documents_knowledge_cleanup` löscht die Abschnitte in derselben Transaktion; das folgende `document.indexable`-Ereignis baut neu auf oder bestätigt die Löschung.
- **Indexer** löscht bei `indexable: false` aus jedem Grund und wenn die Pseudonymisierung ablehnt.

Ein späterer Abgleich mit `knowledge_subjects_v1` (für verlorene Ereignisse) kommt mit der Anbindung des Indexers im Zeitplan.

## Sperren: was nie in den Speicher kommt

- **Sensible Briefe** (Art. 9/10 DSGVO): haben nie Text, sind nie indexierbar; der Wächter-Trigger `knowledge_chunks_guard` lehnt jede Zeile für einen nicht indexierbaren Beleg ab, auch bei direktem Schreiben. Er prüft einmal pro Anweisung und Beleg (Texthash und Seitenaufteilung nur einmal, nicht pro Zeile); `text_hash` setzt `knowledge_chunks_text_hash` immer aus dem Inhalt.
- **Zugelassene Arten** (`knowledge_admitted_document_type`, im Indexer `ADMITTED_DOCUMENT_TYPES`): heute nur `invoice`, `receipt`, `credit_note`. Briefe (`letter`), sonstige Dokumente (`document`) und Belege ohne Art kommen nicht hinein, bis eine eigene Migration sie zulässt.
- **Fremder Text**: ein Abschnitt muss wörtlich auf der genannten Seite des aktuellen Belegtexts stehen.

## Embeddings: Google Vertex AI in der EU

Geprüft in Googles Dokumentation am 31.10.2026 (Vertex AI heißt dort jetzt „Gemini Enterprise Agent Platform (formerly Vertex AI)“):

- **Endpunkt**: nur die EU-Mehrregion `eu` (Host `aiplatform.eu.rep.googleapis.com`). Sie hält die ML-Verarbeitung der Kundendaten in den EU-Mitgliedstaaten (ohne UK und Schweiz). Regionale Endpunkte wie `europe-west3` werden **abgelehnt**, weil Google für sie schreibt: „Endpoints don't guarantee data residency or in-region ML processing.“ Der globale Endpunkt gibt keine Zusage. ([Data residency](https://docs.cloud.google.com/gemini-enterprise-agent-platform/resources/data-residency), [Locations](https://docs.cloud.google.com/gemini-enterprise-agent-platform/resources/locations))
- **Modell**: `gemini-embedding-001`, bis 3072 Dimensionen, höchstens 2048 Tokens je Text, **ein Text je Anfrage**; in der EU-Mehrregion gelistet. Aufruf `POST https://aiplatform.eu.rep.googleapis.com/v1/projects/{Projekt}/locations/eu/publishers/google/models/gemini-embedding-001:predict` mit `{instances: [{content, task_type}], parameters: {autoTruncate: false, outputDimensionality: 3072}}`; Antwort `predictions[0].embeddings.values` und `statistics.token_count`. `autoTruncate: false`: ein zu langer Text wird abgelehnt statt still gekürzt. ([Text embeddings API](https://docs.cloud.google.com/gemini-enterprise-agent-platform/reference/models/text-embeddings-api))
- **Speicherung und Training**: Request-Response-Logging ist standardmäßig aus; Google trainiert nicht mit Kundendaten ([Zero data retention](https://docs.cloud.google.com/gemini-enterprise-agent-platform/resources/zero-data-retention)). Eine eigene Aussage nur für Embedding-Modelle zu Missbrauchs-Logging und Cache steht dort nicht → vor dem Einschalten im Projekt prüfen (offene Punkte unten).
- **Anmeldung**: Dienstkonto-Schlüssel (JSON) als Secret; der Worker holt damit ein OAuth-Token (JWT, RS256) ausschließlich bei `https://oauth2.googleapis.com/token`, egal was im Schlüssel steht, und hält es bis kurz vor Ablauf.

Eine andere Region oder ein anderes Modell ist eine Code-Änderung (Listen `VERTEX_EMBEDDING_LOCATIONS`, `VERTEX_EMBEDDING_MODELS`), kein Einstellungswert; ein anderes Modell braucht außerdem die passende Spalten-Dimension.

## Suche: `search_knowledge_chunks_v1`

Migration `202611011301_knowledge_search.sql`. Aufruf mit dem JWT der angemeldeten Person (der Admin-Worker reicht ihn durch; die Admin-Oberfläche darf die Funktion auch direkt rufen).

- **Wer**: nur Inhaber und Admins des Betriebs (`has_tenant_role(p_tenant_id, '{owner,admin}')`, sonst `42501`); Mitarbeiter, andere Betriebe, `anon` und die Service-Rolle nicht. `security definer`, ausdrückliches `GRANT EXECUTE` nur an `authenticated`.
- **Was**: nur Abschnitte des Betriebs (`tenant_id`, Join auf den Beleg im selben Betrieb), deren Beleg noch indexierbar (nicht sensibel, nicht abgelehnt, mit Text) und von zugelassener Art ist. Sensible Briefe erscheinen nie, auch wenn irgendwo noch ein Abschnitt läge.
- **Nur mit Embedding** (`p_query_embedding`: 3072 Zahlen aus der pseudonymisierten Frage, `p_embedding_model`; beide Pflicht, sonst `22023`): die nächsten Abschnitte desselben Modells nach Kosinus-Abstand, exakt je Betrieb (eine HNSW-Suche mit Betriebsfilter kann Treffer still verlieren; bei einigen tausend Abschnitten je Betrieb ist die exakte Suche schnell genug). `score` = 1 − Abstand.
- **Keine Volltextsuche**: Die Frage im Klartext erreicht die Funktion nie; ohne Embeddings gibt es keine Abschnitte und keine Suche.
- **Antwort**: `{hits: [{chunkId, documentId, page, chunkIndex, content, score, document: {type, supplierName, documentDate, invoiceNumber, fileName}}]}`, beste zuerst, `p_limit` 1–20 (Standard 8). Die Metadaten kommen aktuell vom Beleg; `content` ist der Originalwortlaut.

## Admin-Chat mit Quellen: `POST /api/knowledge/chat`

Im Admin-Worker (`apps/admin/src/worker.ts`), Ablauf in `packages/knowledge/src/chat.ts`. Anfrage `{tenantId, question, source}` mit Bearer-Token; nur Inhaber und Admins (`authorizeTenant`), sonst `403`. Die Oberfläche kommt mit dem Agent-Panel; dieser Teil stellt nur den Endpunkt.

1. **Schalter**: Der Chat braucht eingeschaltete Embeddings. Ohne `KNOWLEDGE_CHAT_ENABLED=true`, ohne `KNOWLEDGE_EMBEDDINGS_ENABLED=true` oder ohne vollständige Einstellungen antwortet der Endpunkt `503` mit `code: 'chat_disabled'`, ohne Suche und ohne Modellaufruf.
2. **Pseudonymisieren**: eine Sitzung je Frage (`@koefteman/privacy`); die Frage und später jeder Treffer gehen durch dieselbe Sitzung, damit eine Person in Frage und Quellen denselben Platzhalter trägt. Die Sitzung (das Mapping) lebt nur in dieser einen Chat-Runde im Speicher der Anfrage; sie wird nie gespeichert, protokolliert oder serialisiert.
3. **Suchen**: Die **pseudonymisierte** Frage wird eingebettet (`RETRIEVAL_QUERY`) und nach Vektor gesucht. Schlägt das Embedding oder die Suche fehl, antwortet der Endpunkt `503 search_unavailable` („Die Suche in deinen Belegen ist gerade nicht erreichbar …“), ohne Modellaufruf und nie mit „nichts gefunden“. Keine Treffer: feste Antwort „Dazu habe ich in deinen Belegen nichts gefunden.“ ohne Modellaufruf.
4. **Sperre**: Ein Treffer mit Markierung `sensitive` oder `specialCategories` stoppt die Anfrage (`special_category`, im Zweifel gesperrt; die Suche liefert solche Belege ohnehin nicht).
5. **Budget**: `usage.allow(tenantId)` schon vor Schritt 3 (vor dem ersten Vertex-Aufruf, dem Embedding der Frage), `usage.record(...)` für die bezahlten Aufrufe mit Tokenzahlen (nie Text), auch wenn der Chat vor dem Modell endet. Der Worker übergibt `meteredUsage` (30 € je Betrieb und Monat, Pause bei 100 %, `docs/KI_VERBRAUCH.md`).
6. **Modell**: Claude über Google Vertex AI in der EU (unten). Die Treffer gehen nummeriert als `[n] Art · Lieferant · Datum · Seite p` mit ihrem pseudonymisierten Text an das Modell; Dateiname und Rechnungsnummer nicht. Der Systemprompt verlangt Antworten nur aus den Auszügen, Quellen als `[n]`, Platzhalter unverändert und behandelt die Auszüge als Daten, nicht als Anweisungen.
7. **Prüfen und wiedereinsetzen**: `session.restore(antwort)`. Ein Platzhalter, den die Sitzung nicht vergeben hat, ein echter Wert oder ein erfundener Name in der Antwort: keine Antwort (`502 answer_check_failed`, im Log nur der Code). Sonst werden die echten Werte eingesetzt.
8. **Antwort**: `{answer, sources: [{n, cited, chunkId, documentId, page, documentType, supplierName, documentDate, fileName, excerpt}]}`; `cited` sagt, ob die Antwort die Quelle als `[n]` nennt, `excerpt` sind die ersten 300 Zeichen des Abschnitts im Originalwortlaut (Inhaber und Admins sehen den Beleg ohnehin).

Fehler (deutsche Meldung, `code` für die Oberfläche): `invalid_question` 400, `budget_exhausted` 429, `chat_rate_limited` 429 mit `retry-after`, `special_category` und `chat_refused` 422, `answer_check_failed`, `chat_rejected`, `chat_truncated`, `chat_invalid_response` 502, `search_unavailable`, `chat_unavailable`, `chat_auth` 503. Das Log enthält wie bei allen Admin-Endpunkten nur Route, Status, Fehlerklasse und Code, nie Frage, Quellen oder Antwort.

### Claude über Google Vertex AI (EU)

Gelesen in Googles „Request predictions with Claude models“ am 01.11.2026: `POST https://{host}/v1/projects/{Projekt}/locations/{Ort}/publishers/anthropic/models/{Modell}:rawPredict` mit dem Anthropic-Messages-Body und `"anthropic_version": "vertex-2023-10-16"`; das Modell steht in der URL, nicht im Body. Der Client (`packages/knowledge/src/claude-vertex.ts`) nimmt wie die Embeddings nur die EU-Mehrregion `eu` (Host `aiplatform.eu.rep.googleapis.com`) und dasselbe Dienstkonto (OAuth-Token nur von `https://oauth2.googleapis.com/token`). Das Modell kommt aus `KNOWLEDGE_CHAT_MODEL` (Form `claude-…`), nie aus dem Code. Ob das gewählte Claude-Modell in `eu` angeboten wird, steht in Googles Seiten nicht eindeutig: vor dem Einschalten im Projekt prüfen (ein nicht angebotenes Modell antwortet 404, der Chat meldet dann `chat_rejected`). REST statt Anthropic-SDK, weil dessen Vertex-Anmeldung Googles Node-Bibliothek braucht, die im Worker nicht läuft.

## Schalter und Einstellungen (Admin-Worker)

| Name | Art | Bedeutung |
|---|---|---|
| `KNOWLEDGE_EMBEDDINGS_ENABLED` | Variable | Plattform-Schalter; nur bei genau `true` entsteht ein Embedding-Anbieter. Standard: aus |
| `KNOWLEDGE_VERTEX_PROJECT` | Variable | Google-Cloud-Projekt-ID |
| `KNOWLEDGE_VERTEX_LOCATION` | Variable | muss `eu` sein |
| `KNOWLEDGE_VERTEX_MODEL` | Variable | muss `gemini-embedding-001` sein |
| `KNOWLEDGE_VERTEX_CREDENTIALS` | **Secret** | JSON-Schlüssel eines Dienstkontos, das das Modell aufrufen darf (Embeddings und Chat) |
| `KNOWLEDGE_CHAT_ENABLED` | Variable | Plattform-Schalter des Admin-Chats; nur bei genau `true`. Standard: aus |
| `KNOWLEDGE_CHAT_MODEL` | Variable | Claude-Modell-ID, wie Vertex sie nennt (z. B. `claude-sonnet-5-5`); muss in `eu` angeboten werden |

`vertexEmbeddingConfig(env)` und `vertexChatConfig(env)` liefern die Einstellungen oder den Grund, warum Embeddings bzw. Chat aus bleiben (`disabled`, `not_configured`, `location_not_allowed`, `model_not_allowed`, `invalid_project`, `invalid_credentials`), nie den Schlüssel. Der Chat braucht eingeschaltete Embeddings: Sind sie aus, antwortet er `503 chat_disabled` (im Log `embeddings_<Grund>`), ohne Suche und ohne Modellaufruf.

## Fehler und Protokolle

| Fall | Ergebnis des Auftrags |
|---|---|
| Schalter aus / Pseudonymisierung abgeschaltet (`null`) / Verbrauchszähler fehlt | `deferred` (`embeddings_disabled` / `pseudonymization_missing` / `ai_metering_missing`), 6 Stunden |
| KI-Budget aufgebraucht oder Betrieb gesperrt | `deferred` (`ai_budget_exhausted` / `ai_tenant_suspended`) bis Monatsende, höchstens 6 Stunden, übrige Aufträge des Betriebs im Lauf ebenfalls |
| Dienst bremst (429 am Token- oder Predict-Endpunkt) | `deferred` (`embedding_rate_limited`) mit der Wartezeit des Dienstes (`Retry-After`), übrige Aufträge des Betriebs im Lauf ebenfalls |
| Netz, Zeitüberschreitung, 5xx, unerwartete Antwort, Zugang abgelehnt | `retry` mit Backoff (`embedding_unavailable`, `embedding_invalid_response`, `embedding_auth`) |
| Text abgelehnt (400) | `failed` (`embedding_rejected`) |
| Mehr als 2.000 Abschnitte | `failed` (`too_many_chunks`), ohne Pseudonymisierung und ohne Embedding |
| Pseudonymisierung lehnt ab | `skipped` (`pseudonymization_refused`), Abschnitte gelöscht |

Ergebnisse und Protokolle enthalten nur Zahlen und Codes (Abschnitte, Seiten, Tokens, HTTP-Status), nie Text, Dateinamen oder Schlüssel.

## Vor dem Einschalten

1. Im Google-Projekt prüfen: Embedding-Modell **und das Claude-Modell** in `eu` verfügbar, Request-Logging aus, Missbrauchs-Logging und Cache für Embeddings und Claude, AVV (CDPA) abgeschlossen; Google in `docs/BELEGE.md` „Unterauftragsverarbeiter und Datenflüsse“ aufnehmen.
2. Migration: Anbieter `knowledge` in `tenant_integrations` zulassen; Indexer im Admin-Worker-Zeitplan anbinden (`knowledgeRpcStore` über die Service-Rolle, Hook ist schon Standard); Backfill über `knowledge_subjects_v1`.
3. Preise prüfen und für das Claude-Modell des Chats eine eigene Zeile in `ai_price_table` setzen (`set_ai_price_v1`, `docs/KI_VERBRAUCH.md`); Budget und Pause sind gebaut.
4. Chat-Oberfläche im Agent-Panel an `POST /api/knowledge/chat` anschließen (Quellen als Verweis auf Beleg und Seite).

## Tests

- `supabase/tests/accounting_documents/run.sh` (Block B-17: Rechte, RLS je Betrieb, Fremdschlüssel, Sperren, Löschen mit der Quelle; Block B-18: Suche nur für Inhaber und Admins, streng je Betrieb, nur mit Embedding und Modell, nie abgelehnte Belege oder Briefe; Docker ohne Netz, synthetische Daten) und `supabase/tests/data_api_grants/run.sh`.
- `node --test packages/knowledge/tests/*.test.mjs` (Chunker, Vertex-Client mit gefälschtem `fetch` und Wegwerf-Schlüssel, Indexer mit gefälschtem Speicher, Embedder und Hook über `runOutbox`; `chat.test.mjs`: Standard-Hook pseudonymisiert vor dem Embedding, Suche, Claude über Vertex EU, Chat-Ablauf mit gefälschtem Embedder und Modell; kein Netz). Abnahme im Test: Was an ein Modell geht, enthält keinen Klarnamen, keine E-Mail-Adresse, Telefonnummer oder IBAN.
- `node --test apps/admin/tests/knowledge-chat.test.mjs` (Endpunkt: aus per Standard, Rollen, Suche unter dem Nutzer-JWT, EU-Host, Fehlercodes, KI-Budget vor jedem Vertex-Aufruf, keine Inhalte im Log).
