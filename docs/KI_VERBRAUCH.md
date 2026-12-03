# KI-Verbrauch und Budget je Betrieb

Stand: 01.11.2026 (Stufe 1 der KI-Kostenkontrolle). Entscheidung des Inhabers vom 31.10.2026: **30 € KI-Budget pro Betrieb und Monat; bei 100 % pausiert der KI-Agent automatisch**, bis der Monat endet oder das Budget erhöht wird. Die Pause ist eine Regel im Backend, nicht im Prompt.

Migrationen: `supabase/migrations/202611011501_ai_usage_metering.sql`, `202611012201_ai_usage_receipts.sql` (Funktion `receipt` und Preise für das Belege-Auslesen), `202611021401_kitchen_agent.sql` (Funktion `agent`), `202611022001_kitchen_agent_cost.sql` (Preis von Claude Haiku 5.5, Tagesbudget des Agenten), `202611031301_ai_usage_cache_and_areas.sql` (Cache-Tokens mit eigenen Preisen, Usta nach Bereich), `202611032601_banner_photo_metering.sql` (Funktion `banner.photo` und Preise der Bildmodelle von OpenAI), `202611032602_menu_banner_photos.sql` (Tageslimit des KI-Bilds). Code: `packages/knowledge/src/metering.ts` (`@koefteman/knowledge/metering`).

## Was gebaut ist und was nicht

| Teil | Stand |
|---|---|
| Verbrauch je Aufruf (`ai_usage_events`), Preistabelle (`ai_price_table`), Budget je Betrieb (`tenant_ai_budgets`) | gebaut |
| Wächter `ai_budget_allows_v1` und Erfassung `record_ai_usage_v1` (Service-Rolle) | gebaut |
| Monatsübersicht `get_ai_usage_month_v1` (Inhaber, Admins) und Budget ändern `set_ai_budget_v1` (nur Inhaber, auditiert) | gebaut |
| Embeddings des Wissenskern-Indexers: Wächter vor dem Aufruf, Erfassung danach | gebaut (`packages/knowledge/src/indexer.ts`) |
| Admin-Chat des Wissenskerns (`POST /api/knowledge/chat`, weiter aus) | gebaut: Wächter vor dem ersten Vertex-Aufruf, Chat und Embedding der Frage erfasst (unten) |
| KI-Auslesen der Belege (Anthropic API, `docs/BELEGE.md` „KI-Verbrauch“) | gebaut: Wächter vor dem Senden eines Belegs, Erfassung danach (`feature` `receipt`) |
| Küchen-Agent Usta (Anthropic API, `docs/KUECHEN_AGENT.md`) | gebaut, weiter aus: Wächter `kitchen_agent_budget_allows_v1` (Monat und Tagesbudget des Agenten, Standard 1 €) vor jedem Modellaufruf, Erfassung danach je Bereich (`feature` `agent.orders`, `agent.sortiment`, `agent.import`, `agent.belege` (Fragen zu Belegen und Ustas Briefing eines im Chat fotografierten Briefs, `docs/USTA_BELEGE.md`), `agent.hours` und `agent.stats` (Öffnungszeiten und Statistiken, `docs/USTA_OEFFNUNGSZEITEN_STATISTIKEN.md`), `agent.staff` und `agent.haccp` (Fragen zu Arbeitszeiten und HACCP, `docs/USTA_ARBEITSZEITEN_HACCP.md`), `agent.promotions`, `agent.loyalty`, `agent.delivery` (Angebote, Treueprogramm, Liefergebiet, `docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md`), `agent.mail` für das Lesen und Entwerfen von E-Mails, `docs/USTA_MAIL.md`; `agent` für Aufrufe vor dem 03.11.2026) |
| KI-Bild der Menü-Banner (OpenAI, `docs/MENU_BANNER.md` „KI-Bild“) | gebaut, weiter aus: Wächter `banner_photo_budget_allows_v1` (Monat und Tageslimit des KI-Bilds: 3 € und 10 Bilder) vor jedem Aufruf in `start_banner_photo_v1`, Erfassung danach (`feature` `banner.photo`) |
| Reiter „Verbrauch“ auf der Agenten-Seite | gebaut (`apps/admin/src/AgentsPage.tsx`, unten) |

## Regeln

- **Jeder Modellaufruf** (Vertex AI, Anthropic, OpenAI) fragt **vorher** `ai_budget_allows_v1(tenant)` und ruft bei `allowed: false` kein Modell auf. **Nachher** speichert `record_ai_usage_v1` die Tokens. Gespeichert werden nur Zahlen, Modellname, Funktion und optional eine Anfrage-ID, nie Text.
- **Kosten** = Eingabe-Tokens × Eingabepreis + Ausgabe-Tokens × Ausgabepreis, Preise in EUR je 1 Mio. Tokens aus `ai_price_table`, zum Zeitpunkt der Erfassung. Ein Modell ohne eigene Zeile wird mit der Zeile `*` berechnet (bewusst teuer), damit kein unbekanntes Modell gratis läuft. Eine spätere Preisänderung ändert gespeicherte Kosten nicht.
- **Budgetmonat** ist der Kalendermonat in der Zeitzone des Betriebs (`tenants.timezone`, sonst `Europe/Berlin`). Ohne eigene Zeile in `tenant_ai_budgets` gilt **30 €**.
- **Pause**: verbraucht ≥ Budget (ein Budget von 0 € pausiert sofort). Der Wächter antwortet dann `reason: 'budget_exhausted'` mit deutscher Meldung („Das KI-Budget für diesen Monat ist aufgebraucht (30.00 von 30.00 €). Der KI-Agent ist pausiert, bis der Monat endet oder der Inhaber das Budget erhöht.“) und `resetsAt` (Monatsende). Gesperrte Betriebe: `tenant_suspended`; unbekannte: `unknown_tenant`.
- Ein Aufruf, der schon lief, wird **immer** erfasst, auch über dem Budget; der Wächter lehnt erst den nächsten ab. Laufen mehrere Aufrufe gleichzeitig, kann das Budget um diese Aufrufe überschritten werden.
- **Budget ändern** darf nur ein Inhaber eines aktiven Betriebs (`set_ai_budget_v1`, 0 bis 10.000 €, auf den Cent). Jede Änderung steht in `tenant_admin_audit_events` (`ai.budget_changed`, vorher/nachher). Erhöht er über den Verbrauch, ist die Pause sofort vorbei.
- **Preise** setzt nur die Plattform (`set_ai_price_v1`, Service-Rolle), auditiert in `platform_audit_events` (`ai_price.updated`).

## Schnittstellen

| Funktion | Wer | Antwort |
|---|---|---|
| `ai_budget_allows_v1(p_tenant_id)` | Service-Rolle | `{allowed, reason, message, usedEur, budgetEur, resetsAt}` |
| `kitchen_agent_budget_allows_v1(p_tenant_id)` | Service-Rolle | wie `ai_budget_allows_v1`, dazu `usedTodayEur`, `dailyBudgetEur`; ist der Monat frei, aber das Tagesbudget des Agenten (alle Usta-Bereiche: `agent` und `agent.*`, Kalendertag des Betriebs) erreicht: `reason: 'daily_budget_exhausted'`, „Tagesbudget erreicht …“, `resetsAt` Tagesende |
| `banner_photo_budget_allows_v1(p_tenant_id)` | Service-Rolle | wie `ai_budget_allows_v1`, dazu `usedTodayEur`, `dailyBudgetEur` (3 €), `imagesToday`, `dailyImages` (10); ist der Monat frei, aber das Tageslimit des KI-Bilds erreicht (Ausgaben `banner.photo` bzw. Versuche in `menu_banner_photos`, Kalendertag des Betriebs, jeder Versuch zählt): `reason: 'daily_budget_exhausted'` („Tagesbudget für KI-Bilder erreicht …“) bzw. `'daily_images_exhausted'` („Tageslimit für KI-Bilder erreicht …“), `resetsAt` Tagesende. Die Grenzen sind die Zahlen des Inhabers vom 04.11.2026 (`banner_photo_limits()`); ändern = Migration. Dazu setzt der Inhaber im OpenAI-Projekt ein Monatsbudget von 20 $ als letzte Sicherung |
| `set_kitchen_agent_daily_budget_v1(p_tenant_id, p_daily_budget_eur, p_actor)` | Service-Rolle | Tagesbudget des Agenten (0 bis 1.000 €, auf den Cent), auditiert in `platform_audit_events` (`kitchen_agent.daily_budget_set`) |
| `record_ai_usage_v1(p_tenant_id, p_feature, p_model, p_input_tokens, p_output_tokens, p_request_id, p_cache_write_tokens, p_cache_read_tokens)` | Service-Rolle | `{recorded, costEur, usedEur, budgetEur, paused}`; `p_feature` ist `embedding`, `chat`, `receipt`, `agent.orders`, `agent.sortiment`, `agent.import`, `agent.belege` (seit `202612022101`), `agent.hours`, `agent.stats` (seit `202612022301`), `agent.staff`, `agent.haccp` (seit `202612030101`), `agent.promotions`, `agent.loyalty`, `agent.delivery` (seit `202612030201`), `agent.mail` (seit `202612030231`) (oder `agent`, vor der Trennung), `banner.photo`; `p_input_tokens` ohne Cache, die Cache-Tokens (Standard 0) zu ihren eigenen Preisen; `p_model` z. B. `vertex:gemini-embedding-001` oder `anthropic:claude-sonnet-5-5`; dieselbe `p_request_id` wird je Betrieb nur einmal gespeichert |
| `get_ai_usage_month_v1(p_tenant_id)` | Inhaber, Admins (auch gesperrter Betrieb, nur lesen) | `{month, usedEur, budgetEur, remainingEur, paused, resetsAt, canChangeBudget, byFeature: [{feature, calls, inputTokens, outputTokens, cacheWriteTokens, cacheReadTokens, costEur}]}` – für „12 von 30 €“ |
| `set_ai_budget_v1(p_tenant_id, p_budget_eur, p_source)` | nur Inhaber | wie `get_ai_usage_month_v1` |
| `set_ai_price_v1(p_model, p_input_eur_per_mtok, p_output_eur_per_mtok, p_source, p_actor, p_cache_write_eur_per_mtok, p_cache_read_eur_per_mtok)` | Service-Rolle | `{model, inputEurPerMTok, outputEurPerMTok, cacheWriteEurPerMTok, cacheReadEurPerMTok}`; Cache-Preise leer = bei einer neuen Zeile aus dem Eingabepreis (× 1,25 / × 0,1), bei einer bestehenden Zeile bleiben die gespeicherten Cache-Preise; nur ein angegebener Wert ändert sie |

Tabellen: RLS an; `ai_usage_events` und `tenant_ai_budgets` lesen Inhaber und Admins des eigenen Betriebs; `ai_price_table` liest nur die Service-Rolle. Geschrieben wird nur über die Funktionen oben, auch die Service-Rolle hat keine Schreibrechte auf die Tabellen. Ausdrückliche `GRANT`/`REVOKE` (`docs/DATA_API_GRANTS.md`).

## Preise (Startwerte)

| Modell | Eingabe € / 1 Mio. Tokens | Ausgabe € / 1 Mio. Tokens |
|---|---|---|
| `vertex:gemini-embedding-001` | 0,15 | 0 |
| `anthropic:claude-sonnet-5-5` (Belege, Standard) | 2 | 10 |
| `anthropic:claude-opus-5-5` (Belege, wenn gewählt) | 4 | 20 |
| `anthropic:claude-haiku-5-5` (Küchen-Agent Usta, ab 02.11.2026) | 0,10 | 0,50 |
| `vertex:claude-haiku-5-5` (Usta auf Vertex AI EU, ab 18.11.2026; Cache 0,1375 / 0,011) | 0,11 | 0,55 |
| `vertex:claude-sonnet-5-5` (Usta-Import auf Vertex AI EU, auch ein Wissenskern-Chat mit diesem Modell; Cache 2,75 / 0,11) | 2,20 | 11 |
| `openai:gpt-image-2.5-sunburst-2026-09-08` (KI-Bild der Banner, fester Snapshot) | 8 | 30 |
| `openai:gpt-image-1.5` (KI-Bild, dokumentierter Ersatz) | 8 | 32 |
| `*` (jedes Modell ohne eigene Zeile) | 5 | 25 |

Die USD-Listenpreise sind 1:1 als EUR übernommen, damit die Umrechnung einen Aufruf nie billiger macht. Usta nutzt Prompt-Caching und meldet Cache-Schreiben und Cache-Lesen getrennt von der übrigen Eingabe; die Datenbank rechnet sie mit den Cache-Preisen der Zeile (Migration `202611031301`, Listenpreise von https://platform.claude.com/docs/en/about-claude/pricing, gelesen 03.11.2026: Haiku 5.5 0,125 / 0,01, Sonnet 5.5 2,50 / 0,10, Opus 5.5 5 / 0,20 € je 1 Mio.; ohne Cache-Preis × 1,25 / × 0,1 des Eingabepreises). Claude auf Vertex AI in der EU-Mehrregion `eu` kostet 10 % mehr als Googles globaler Endpunkt und die Anthropic API (Googles Preisliste https://cloud.google.com/model-garden/partner-models/pricing, Reiter „EU Multi-Region (EU)“, gelesen 18.11.2026; Migration `202611182001`). Bis 03.11.2026 kamen sie gewichtet in `input_tokens` (× 1,25 / × 0,1); diese Kosten bleiben. Beim KI-Bild zählt jede Eingabe (Text und Bilder) zum Bildpreis (8 €; Text kostet bei OpenAI 5 $), damit ein Aufruf nie zu billig erfasst wird (Preisliste https://developers.openai.com/api/docs/pricing, gelesen 04.11.2026); meldet OpenAI zu einem gelieferten Bild keine Tokens, wird es mit 16.000 Eingabe- und 8.000 Ausgabe-Tokens geschätzt erfasst, nie gratis. Die tatsächlichen Tokens beim ersten echten Bild mit der Schätzung (0,25–0,35 € je Bild) vergleichen. **Vor dem Einschalten eines Modells** den aktuellen Preis prüfen (Vertex AI bzw. für die Belege die Anthropic-Preisliste) und mit `set_ai_price_v1` eintragen (für das Claude-Modell des Chats eine eigene Zeile `vertex:<Modell>`, der Name wie ihn der Chat erfasst).

## Wissenskern-Indexer

`knowledgeIndexHandler` bekommt den Zähler als Option `meter` (`aiRpcMeter(rpc)` über die Service-Rolle). Ohne `meter` bettet er nichts ein (`deferred`, `ai_metering_missing`, 6 Stunden). Direkt vor dem Embedding fragt er den Wächter:

- abgelehnt → `deferred` mit `errorCode` `ai_budget_exhausted` (bzw. `ai_tenant_suspended`, `ai_unknown_tenant`), der Meldung des Wächters, `pauseTenant` (die übrigen Aufträge des Betriebs im Lauf warten ebenfalls) und `retryAfterSeconds` bis Monatsende, höchstens 6 Stunden (`BUDGET_RETRY_SECONDS`), damit ein erhöhtes Budget bald greift. Gespeicherte Abschnitte bleiben unverändert;
- erlaubt → Embedding, danach `record` mit der Summe der Tokens (`feature` `embedding`, Modell wie gespeichert). Schlägt nur die Erfassung fehl, wird trotzdem gespeichert; das Ergebnis trägt dann `usageRecorded: false`;
- bricht das Embedding nach bezahlten Aufrufen ab (z. B. 429 beim 1500. Abschnitt, unpassende Antwort), werden die Tokens der bereits erledigten Aufrufe trotzdem erfasst (`EmbeddingError.billedTokens`), ohne Text;
- kann der Wächter nicht antworten (Datenbank weg), ist das ein vorübergehender Fehler des Auftrags (`retry`), ohne Modellaufruf.

## Admin-Chat des Wissenskerns

`POST /api/knowledge/chat` (Admin-Worker, weiter **aus**, bis die Plattform Chat und Embeddings einschaltet) übergibt `usage: meteredUsage(aiRpcMeter((name, args) => serviceRpcJson(env, name, args)))` (Service-Rolle). Ablauf in `answerKnowledgeQuestion` (`packages/knowledge/src/chat.ts`):

- **vor dem ersten Vertex-Aufruf** (dem Embedding der Frage) fragt `usage.allow` den Wächter; abgelehnt → `budget_exhausted` (429, „Das KI-Budget deines Betriebs für diesen Monat ist aufgebraucht.“), kein Embedding, keine Suche, kein Modell;
- **nach den bezahlten Aufrufen** speichert `usage.record` den Chat-Aufruf (`feature` `chat`, Ein- und Ausgabe-Tokens) und das Embedding der Frage als zweiten Aufruf (`feature` `embedding`). Endet der Chat vor dem Modell (keine Treffer, Suche weg, gesperrter Treffer) oder am Modell ohne bezahlte Antwort (z. B. 429, 5xx), wird nur das Embedding gespeichert. Hat Vertex schon mit 200 geantwortet und der Client lehnt die Antwort ab (`chat_truncated`, `chat_refused`, `chat_invalid_response`), trägt `ChatModelError` deren Tokens (`inputTokens`, `outputTokens`, ohne Text) und sie werden trotzdem erfasst; ebenso die bezahlten Tokens eines abgelehnten Frage-Embeddings (`EmbeddingError.billedTokens`). Beide Zeilen werden unabhängig gespeichert: Schlägt eine fehl, wird die andere trotzdem versucht. Schlägt nur die Erfassung fehl, bekommt der Inhaber trotzdem seine Antwort;
- kann der Wächter nicht antworten (Datenbank weg), endet die Anfrage mit einem Fehler, ohne Vertex-Aufruf.

`unmeteredUsage` (`usage.ts`) bleibt für Tests.

## Agenten-Seite „Verbrauch“

Der Reiter ruft `get_ai_usage_month_v1(tenant)` unter dem JWT des Nutzers und zeigt `usedEur` „von“ `budgetEur` € („12,00 von 30,00 €“ wie im UX-v2-Entwurf) mit Balken, Anfragen und Kosten des Monats und, sobald es Verbrauch gibt, die Aufteilung nach Funktion (`byFeature`: Aufrufe, Tokens, Kosten; Cache-Schreiben und Cache-Lesen, sobald es sie gibt; Usta je Bereich). Ohne Verbrauch steht dort ehrlich 0 mit dem Hinweis, dass ausgeschaltete KI-Funktionen keine Kosten erzeugen. Bei `paused` erscheint der Hinweis mit dem Neustart am Ersten des Folgemonats. `canChangeBudget` (nur Inhaber) zeigt „Budget ändern“: Betrag eingeben, die Änderung bestätigen, dann `set_ai_budget_v1(tenant, betrag, 'admin_ui')`; Admins sehen den Knopf gesperrt mit „Nur der Inhaber kann das Budget ändern.“

## Tests

- `supabase/tests/ai_usage/run.sh` (Docker ohne Netz, synthetischer Verbrauch): Rechte, RLS je Betrieb, Preise je Modell und `*`, doppelte Anfrage-ID, „12 von 30 €“, Pause bei 100 % mit Meldung, Budgetmonat in der Zeitzone des Betriebs, Budget nur durch Inhaber (auditiert, Erhöhen hebt die Pause auf, 0 € pausiert), Preisänderung durch die Plattform (auditiert, gespeicherte Kosten bleiben), gesperrte und unbekannte Betriebe. Außerdem `supabase/tests/data_api_grants/run.sh`.
- `node --test packages/knowledge/tests/*.test.mjs`: `metering.test.mjs` (Wächter und Erfassung über gefälschtes `rpc`, Wartezeit, Chat-Haken) und `indexer.test.mjs` (Wächter vor dem Embedding, Erfassung danach, auch bei Abbruch nach bezahlten Aufrufen, Pause, ohne Zähler kein Embedding), `chat.test.mjs` (Wächter vor dem Embedding der Frage, Erfassung auch ohne Modellaufruf und bei abgelehnten, aber bezahlten Antworten von Modell und Frage-Embedding).
- KI-Bild: `supabase/tests/menu_banner/run.sh` (`03_banner_photos.sql`: Preis von `banner.photo`, Tageslimit nach Monat, 3 € und 10 Bildern, Usta-Verbrauch zählt nicht mit), `node --test apps/admin/tests/banner-photo-worker.test.mjs` (Wächter vor OpenAI, Erfassung mit Anfrage-ID, auch abgelehnte Bilder).
- `node --test apps/admin/tests/agents-page.test.mjs`: Reiter „Verbrauch“ mit gefälschtem `rpc` (0 € ehrlich, „12 von 30 €“ mit Aufteilung, Pause, Admin nur lesen, Budget ändern erst nach Bestätigung, Fehler).
- `node --test apps/admin/tests/knowledge-chat.test.mjs`: der Endpunkt fragt den Wächter unter der Service-Rolle vor jedem Vertex-Aufruf, aufgebraucht → 429 ohne Vertex, beantwortete Frage → zwei Verbrauchszeilen ohne Text.
