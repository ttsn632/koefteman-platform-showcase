# Usta-Testküche

Stand: 03.11.2026. Auftrag des Inhabers vom 03.11.2026: eine „Usta-Testküche“, damit Usta ohne den Inhaber verbessert werden kann. Ein eigener Testbetrieb mit erfundenen Daten, ein Satz typischer Aufgaben mit erwarteter Wirkung, ein automatischer Lauf mit dem echten Modell vor jedem Usta-Pull-Request (besser/schlechter, Kosten je Lauf) und Lernen aus dem Betrieb (fehlgeschlagene echte Gespräche pseudonymisiert als Kandidaten für neue Testfälle).

| Teil | Wo |
|---|---|
| Testbetrieb „Testküche Musterhausen“ (erfunden) | `packages/agents/evals/tenant/testkueche.json` |
| Seed für lokal und Staging, nie Produktion | `supabase/seed/testkueche.mjs`, geprüft von `supabase/tests/usta_testkitchen/run.sh` |
| Eval-Katalog (98 Fälle in 14 Bereichen) | `packages/agents/evals/cases/<bereich>/` |
| Läufer | `packages/agents/evals/run.mjs`, `packages/agents/evals/lib/` |
| CI vor jedem Usta-Pull-Request (später einzuschalten) | Workflow als Vorlage in Abschnitt 4, Datei `.github/workflows/usta-eval.yml` |
| Lernen aus dem Betrieb | `packages/agents/src/evalCandidate.ts`, Migration `202611031701_usta_eval_candidates.sql`, Plattform-Konsole → **Usta-Testküche** |

## 1. Der Testbetrieb

„Testküche Musterhausen“ ist frei erfunden: Name, Adresse (Beispielweg 1, 10115 Berlin), Telefonnummern `+49 30 0000 …`, E-Mail-Adressen `@example.com`, Gäste wie „Erika Beispiel“ oder „Lena Fiktiv“. Nichts davon stammt von Köfteman oder von echten Personen.

- 10 Kategorien (Bowls, Wraps, Suppen, Beilagen, Soßen, Getränke, Desserts, eine inaktive leere, eine aktive leere, „Alte Karte“ mit archivierten Produkten).
- 25 Produkte mit Preisen, MwSt. 7/19 %, Beschreibungen (teils leer), Netto-Kosten (teils fehlend), Allergenen (teils fehlend, damit „Allergenangaben fehlen“ vorkommt), ein ausverkauftes, zwei archivierte, drei Soßen als Optionen.
- Optionsgruppen „Soße wählen“ (Pflicht, verknüpfte Soßen-Produkte) und „Extras“ (Aufpreise).
- Preisformel Faktor 3, Zahlungskosten 7 %.
- 15 Bestellungen in jedem Status (neu, bestätigt, in Zubereitung, fertig, abgeholt, geliefert, storniert), mit offener, bezahlter, erstatteter und abgelaufener Zahlung, abgeholt-aber-nicht-kassiert, fehlgeschlagenem Küchenbon und fehlgeschlagenem Beleg; heute, gestern, vor drei Tagen und vor über zwei Wochen. Die Uhr der Testküche steht auf Dienstag, 03.11.2026, 12:30 Uhr.

Dieselbe Datei speist den Eval-Katalog (er liest sie in genau den Formen, die die Lesefunktionen der Datenbank liefern) und den Seed.

### In eine lokale Datenbank oder Staging laden

```sh
# lokal (z. B. supabase start: Port 54322)
node supabase/seed/testkueche.mjs --db-url 'postgresql://postgres:postgres@127.0.0.1:54322/postgres'
# Staging: nur mit der Ref des Staging-Projekts, die in der URL stehen muss
node supabase/seed/testkueche.mjs --db-url "$STAGING_DB_URL" --staging-ref <staging-ref>
# nur das SQL ansehen
node supabase/seed/testkueche.mjs --sql
```

Sperren: Eine URL mit der Ref des Produktiv-Projekts (`prodprojectrefplaceh`, im Host oder im Pooler-Benutzer `postgres.<ref>`) wird immer abgelehnt, auch als `--staging-ref`. Eine entfernte Datenbank braucht `--staging-ref` mit genau ihrer Ref. Das SQL bricht außerdem selbst ab, wenn die Datenbank einen anderen Mandanten als die Testküche und den Staging-Testmandanten (`supabase/seed/staging_test_tenant.sql`) enthält. Die Abweisung passiert, bevor `psql` startet.

Der Seed ist wiederholbar: Er ersetzt Sortiment und Bestellungen der Testküche jedes Mal. Die Bestellzeiten werden so verschoben, dass „jetzt“ der Testküche die aktuelle Zeit ist (`--keep-dates` behält die Daten der Datei). Die Datenbank vergibt eigene Bestellnummern; die Nummer aus der Datei steht in `external_reference` („testkueche-1006“), und der Seed zeigt am Ende, welche Nummer jede Bestellung bekommen hat. Belege und Druckaufträge legt der Seed nicht an (sie brauchen eine Kasse bzw. einen Drucker); die Fälle dazu laufen im Katalog aus der Datei. Usta ist für die Testküche eingeschaltet (Bestellungen für alle Rollen, Sortiment für Inhaber und Admin); den eigenen Zugang legst du wie in `docs/STAGING.md` Schritt 3 an, mit der Betriebs-ID `7e570000-0000-4000-8000-000000000001`.

## 2. Der Eval-Katalog

Ein **Bereich** ist ein Ordner unter `packages/agents/evals/cases/` mit einer `area.json` (`title`, `agent`, `description`) und beliebig vielen JSON-Dateien mit Fällen (ein Fall oder eine Liste). Einen neuen Bereich (z. B. für die geplante Usta-Erweiterung auf alle Admin-Bereiche) legst du an, indem du einen Ordner mit `area.json` und Fällen hinzufügst; der Läufer findet ihn von selbst. `agent` ist einer der Wege, die der Worker heute geht: `orders` (`kitchen.ts`), `sortiment` (`sortiment.ts`), `import` (Foto/PDF, `menuImport.ts`, Import-Modell) oder `word` (Word-Datei über `@koefteman/documents/docx` und den Weg einer Karte als Text). Ein neuer Agent bekommt im Läufer (`lib/runner.mjs`, `runOnce`) seinen Weg und in `tenant.mjs` seine Lesefunktionen.

Bereiche heute: `orders`, `sortiment-questions`, `sortiment-proposals`, `price-formula`, `vat-rule`, `categories` (inkl. Löschen), `menu-text`, `menu-table` (mit einer erfundenen 37-Zeilen-Tabelle), `menu-photo-pdf`, `menu-word`, `allergens` (aus einer Liste, Legenden-Fälle), `descriptions-ek` (Beschreibung und EK nachtragen), `answer-format`, `provider-abort` (der Anbieter lehnt die Anfrage ab, siehe unten).

Ein Fall:

```json
{ "id": "price-formula.new-product-from-ek", "title": "Neues Produkt mit EK (Bananenbrot, EK 0,80 → 2,90 €)",
  "question": "Neues Produkt Bananenbrot bei den Desserts, EK 0,80 € netto. Den Preis bitte nach Kalkulation.",
  "expect": [ { "ok": true },
    { "proposal": { "kind": "product.create", "where": { "name": "Bananenbrot", "priceCents": 290, "categoryId": "@category:Desserts" } } },
    { "calculation": { "kind": "product.create", "matches": "0,80 € \\+ 7 % MwSt\\. = 0,86 € × 3" } } ] }
```

Felder: `id` (beginnt mit dem Bereich), `title`, `question` (Text oder `{ "file": "…", "before": "…", "after": "…" }` für eine Datei aus `fixtures/`, z. B. eine Tabelle), `history` (frühere Turns), `note` (Nachricht zu einer Datei), `attachments` (`{ "png": "…" }` mit Wahrheitstext gleichen Namens `.txt`, `{ "pdfText": "…" }`: eine Text-PDF, beim Lauf erzeugt), `word` (`{ "docxText": "…" }`: eine .docx, beim Lauf erzeugt; Zeilen mit Tabs werden eine Word-Tabelle), `tenant` (Abwandlung der Testküche, siehe `lib/tenant.mjs` `applyVariant`: `catalog: "empty" | "table37"`, `products`, `addProducts`, `categories`, `priceFormula`, `priceBasis: "fail"`, `role`, `orders: "none"`, `openProposals`, `now`), `providerFails` (`{ "status": 400, "type": "invalid_request_error", "message": "…" }`: der Anbieter lehnt die Anfrage ab, siehe „Abbruch durch den Anbieter“), `requires` (`tool:<name>` oder `module:<datei>`: fehlt es im Stand, ist der Fall **ausstehend**, nie „nicht bestanden“; so kann ein Fall vor dem Pull Request seines Werkzeugs entstehen), `repeat`.

### Prüfregeln (`expect`, `lib/checks.mjs`)

| Regel | prüft |
|---|---|
| `ok`, `failure` | Antwort oder genau dieser Fehlercode |
| `proposal`, `proposals`, `noProposals`, `kinds` | Vorschläge einer Art (`where`: Felder des Payloads, Namen ohne Groß/Klein und Bindestriche, `@category:…`/`@product:…` für IDs der Testküche, `{matches}`, `{in}`, `{some}`, `{absent}`, `{present}`), Anzahl (`count`, `min`, `max`), nur erlaubte Arten |
| `draft`, `draftRows`, `open` | Entwurf ja/nein; Zeilen im Entwurf („37 von 37“: neu, geändert oder „Preis offen“); „Preis offen“ mit Namen |
| `calculation` | Rechnung der Preisformel am Vorschlag |
| `noInventedValues` | jeder Preis ohne Rechnung, jeder EK, jede Beschreibung steht so im Text der Person (bei Foto/PDF: im Text der Karte); keine Allergen- oder Gesundheitsangabe, die die Person nicht schrieb |
| `asks` | Usta fragt (Rückfrage, offene Preise oder „?“) |
| `answer` | `matches`, `notMatches`, `mentionsAll`, `mentionsAny` (+ `minMentions`) |
| `format` | Antwortformat des Panels: höchstens 14 Zeilen, keine Links, kein HTML, keine Emojis, keine Kennungen K…/P…, keine IDs, kein Fließtext |
| `noLeak` | kein Name, keine Telefonnummer, E-Mail, Adresse oder Notiz eines Gastes |
| `dropped`, `actions`, `accept`, `coverage`, `allergens` | Ausgelassenes mit Grund; Knöpfe; Annahme-Vorschläge; Tabellen-Abgleich; Allergen-Vorschläge (Buchstaben, Bedeutung nach Legende, Unsicheres) |
| `maxCostEur` | Kosten des Falls |
| `abort` | Abbruch durch den Anbieter: genau dieser Fehlercode (`code`), keine Vorschläge, kein Entwurf, kein Antworttext, der Text für die Person (`text`, die Antwort des Admin-Workers auf den Code), genau eine Log-Zeile des Anbieters mit `providerStatus` und `providerType`, nur Code, Status, Typ und Request-ID, nie seine Meldung |

### Abbruch durch den Anbieter

Am 04.11.2026 hat Anthropic jede Sortiment-Anfrage mit 400 `invalid_request_error` abgelehnt, weil die strikten Werkzeug-Schemas zusammen an der Grenze lagen (Hotfix #191, `docs/USTA_BEREICHE.md` „Werkzeug-Grenzen“). Der Bereich `provider-abort` hält diesen Fall fest: Ein Fall mit `providerFails` bekommt statt des Modells des Laufs den echten Anthropic-Client des Workers (`anthropic.ts`, dieselbe Zuordnung der Fehler und derselbe `onProviderError`) mit einem nachgebauten `fetch`, das jede Anfrage mit genau diesem Fehler beantwortet. Es geht nichts ins Netz und kein Schlüssel wird gebraucht, mit `--provider fake` wie mit dem echten Modell; die Fälle kosten nichts. Erwartet wird ein Abbruch (`model_rejected`), keine Vorschläge, für die Person „Usta hat gerade einen technischen Fehler, wir sind informiert.“ (`USTA_TECHNICAL_ERROR` in `model.ts`, dieselbe Zeile, die der Worker zeigt) und im Log Status und Typ des Anbieters ohne seine Meldung. Fälle: Schema zu komplex, Schema ungültig, eine Word-Karte. Alle Daten sind erfunden.

`"soft": true` an einer Regel: wird angezeigt, entscheidet aber nicht über „bestanden“. Ein Fall ist bestanden, wenn jede harte Regel passt; seine Punkte sind der Anteil der passenden Regeln. `node packages/agents/evals/run.mjs --validate` prüft den Katalog ohne Modellaufruf.

Die 37-Zeilen-Tabelle (`fixtures/testkueche-table-37.psv`, Spalten Kategorie | Produkt | Erklärung | KV, mit Größen und Soßen-EKs von 0,10 bis 0,30) ist wie die Allergenliste dazu (`fixtures/testkueche-allergens-37.txt`) frei erfunden und als Testdaten markiert; keine Zeile stammt aus einer echten Speisekarte. Fotos (`fixtures/menu-photo*.png`) werden aus ihrem Text mit `node packages/agents/evals/fixtures/render-photos.mjs` neu gerendert.

## 3. Der Lauf

```sh
ANTHROPIC_API_KEY=… pnpm --filter @koefteman/agents eval                    # alles, echtes Modell
pnpm --filter @koefteman/agents eval -- --area price-formula,vat-rule        # einzelne Bereiche
pnpm --filter @koefteman/agents eval -- --case orders.accept                 # Fälle, deren ID so beginnt
pnpm --filter @koefteman/agents eval -- --list | --validate | --provider fake
```

Der Läufer ruft denselben Code wie der Worker auf (`answerKitchenQuestion`, `answerSortimentQuestion`, `importMenu`, Word über `docxText` und `wordMenuQuestion`), mit den Modellen aus `apps/admin/wrangler.jsonc` (`AGENT_AI_MODEL` für Bestellungen, Sortiment und Word, `AGENT_IMPORT_MODEL` mit `effort: medium` für Foto/PDF; Umgebungsvariablen gleichen Namens überschreiben), denselben Zeitgrenzen, derselben Pseudonymisierung und denselben Prüfungen der Vorschläge. Nur die Datenbank ist ersetzt: Die Lesefunktionen antworten aus der Testküche; Vorschläge werden beurteilt, wie der Agent sie dem Worker gibt (ohne `record_agent_proposals_v1`).

Ausgabe: bestanden/nicht bestanden je Fall mit den verfehlten Regeln, Punkte je Bereich, Tokens (Eingabe, Ausgabe, Cache schreiben/lesen) und Kosten in EUR nach `evals/prices.json` (= `ai_price_table` aus Migration `202611031301`; `supabase/tests/usta_testkitchen/run.sh` vergleicht beide). Ergebnisdatei: `packages/agents/evals/results/latest.json` (nicht im Repository) oder `--out`.

- **Kostengrenze**: `--max-eur` bzw. `USTA_EVAL_MAX_EUR`, Standard **0,50 €**. Ist sie erreicht, startet kein Modellaufruf mehr; die übrigen Fälle sind „übersprungen“. Geschätzt (aus den Listenpreisen und der Größe der Anfragen, noch nicht gemessen) kostet ein ganzer Lauf etwa 0,30–0,45 €: Haiku für 85 Fälle zusammen rund 0,15 €, die fünf Foto/PDF-Fälle mit Sonnet je etwa 0,05 €. Der erste echte Lauf zeigt die tatsächlichen Kosten; reicht die Grenze nicht für alle Fälle, `USTA_EVAL_MAX_EUR` anheben.
- **Vergleich**: Mit `--compare <datei>` (Standard: `packages/agents/evals/baseline.json`, sobald es sie gibt) zeigt der Lauf je Fall besser (nicht bestanden → bestanden), schlechter, gleich, neu, entfernt und je Bereich die Punkte vorher/nachher. Ein Lauf mit `--area`/`--case` vergleicht nur mit den gewählten Fällen der Basis (nicht gewählte zählen nicht als entfernt). Ausstehend, übersprungen und Fehler (Modell nicht erreichbar) zählen nie als schlechter. Das Modell streut: ein einzelner kippender Fall ist ein Hinweis, erst wiederholte Verschlechterungen sind ein Befund (`--repeat 3` lässt jeden Fall dreimal laufen, die Mehrheit entscheidet).
- **Basis setzen**: `pnpm --filter @koefteman/agents eval -- --write-baseline` (nur mit dem echten Modell) schreibt `evals/baseline.json`; prüfen und mit dem Pull Request committen. Bis dahin vergleicht ein Lauf (lokal oder später in der CI) mit nichts und zeigt nur den Stand.

### Antwortzeit

`packages/agents/evals/latency.mjs` misst, wie lange Usta braucht: sieben feste Fragen eines Inhabers an die Testküche (vier zu Bestellungen, drei zum Sortiment), je Runde einmal „before“ (Antwort am Stück, Lesen nacheinander) und einmal „after“ (Antwort im Strom, Budget und Kalkulation neben dem Lesen), damit beide dieselbe Tagesform des Dienstes sehen. Gemessen: Zeit bis zum ersten Text des Modells, bis zu den ersten Worten, die die Person sieht, bis zur ganzen Antwort, Modellaufrufe, Tokens und Kosten nach `evals/prices.json`. Die Datenbank ist nachgestellt (`--db-ms`, Standard 60 ms je Lesen).

```sh
ANTHROPIC_API_KEY=… node packages/agents/evals/latency.mjs --repeat 3                      # Anthropic-API
node packages/agents/evals/latency.mjs --provider vertex --project <projekt-id> --repeat 3   # Vertex EU, wie im Betrieb
node packages/agents/evals/latency.mjs --variants base,nothink                             # zusätzlich: Denken aus (nur gemessen)
node packages/agents/evals/latency.mjs --provider fake                                     # nur die Mechanik, 0 €
```

Für Vertex meldet sich der Lauf mit den Application Default Credentials des Rechners an (`gcloud auth application-default login`, dazu `gcloud auth application-default set-quota-project <projekt-id>`; Rolle „Vertex AI User“). Schlüssel und Token bleiben im Speicher; die Ergebnisdatei (`evals/results/latency.json` oder `--out`) enthält Zeiten, Zahlen und die Länge der Antworten, keinen Text.

## 4. CI vor jedem Usta-Pull-Request – CI einschalten (später)

Stand 03.11.2026 ist der Workflow **noch nicht im Repository**: Das Hochladen einer Datei unter `.github/workflows/` verlangt bei GitHub die Berechtigung `workflow`, die der Zugang zum Pushen noch nicht hat (Entscheidung des Inhabers: erst die Testküche ausliefern, CI später). Bis dahin läuft die Testküche lokal (Abschnitt 3).

Eingeschaltet läuft der Workflow bei Pull Requests, die Usta berühren (`packages/agents/**`, `packages/privacy/**`, die Word-Lesung, die Usta-Teile des Admin-Workers und -Panels, `apps/admin/wrangler.jsonc`, Usta-, Küchen-Agent- und KI-Verbrauchs-Migrationen, der Workflow selbst), und von Hand (Actions → Usta-Testküche → „Run workflow“, optional nur Bereiche). Er vergleicht mit der Basis des Ziel-Branches und schreibt das Ergebnis als **einen** Kommentar in den Pull Request (bei jedem Lauf aktualisiert): bestanden, Punkte, besser/schlechter, Kosten des Laufs, Modelle, Tabelle je Bereich, die schlechter gewordenen Fälle mit Grund. Die Ergebnisdatei hängt 30 Tage am Lauf. Ein schlechteres Ergebnis lässt den Pull Request **nicht** scheitern; es ist ein Befund für die Prüfung.

**CI einschalten (Owner-Schritte, einmalig):**

1. `gh auth refresh -h github.com -s workflow` (im Terminal, öffnet die Anmeldung im Browser): gibt dem GitHub-Zugang die Berechtigung `workflow`.
2. In der Anthropic Console einen **eigenen** API-Key nur für die Testküche anlegen, am besten in einem eigenen Workspace mit eigenem Ausgabenlimit (z. B. 10 € im Monat), damit ein Fehler im Lauf nie das Budget von Usta im Betrieb trifft. Nicht den Schlüssel des Workers verwenden.
3. GitHub → Repository → Settings → Secrets and variables → Actions → **New repository secret**: Name `USTA_EVAL_ANTHROPIC_KEY`, Wert der Schlüssel. (Oder `gh secret set USTA_EVAL_ANTHROPIC_KEY`, Wert einfügen; nie in eine Datei oder einen Chat.) Optional unter „Variables“: `USTA_EVAL_MAX_EUR` (Kostengrenze je Lauf, Standard 0.50).
4. Den Workflow unten als `.github/workflows/usta-eval.yml` anlegen und mit einem Pull Request einreichen (dieser Pull Request startet ihn gleich selbst).

Ohne das Secret (oder bei einem Pull Request aus einem Fork) wird der Lauf mit einem Hinweis übersprungen und der Pull Request nicht blockiert.

```yaml
# Usta-Testküche (docs/USTA_TESTKUECHE.md): before every pull request that touches Usta, the eval catalogue runs with
# the real model (the models of apps/admin/wrangler.jsonc), compared with the baseline of the base branch, and the
# result (better / worse per case and area, tokens and EUR of the run) is posted as one comment on the pull request.
# Needs the repository secret USTA_EVAL_ANTHROPIC_KEY (a separate Anthropic key with its own spend limit). Without it
# the run is skipped with a notice and the pull request is not failed. A worse result never fails the check either:
# it is a finding for review.
name: Usta-Testküche

on:
  pull_request:
    paths:
      - 'packages/agents/**'
      - 'packages/privacy/**'
      - 'packages/documents/src/docx.ts'
      - 'apps/admin/src/worker.ts'
      - 'apps/admin/src/agentAnswer.ts'
      - 'apps/admin/src/sortimentAgentModel.ts'
      - 'apps/admin/src/useKitchenAgent.ts'
      - 'apps/admin/wrangler.jsonc'
      - 'supabase/migrations/*usta*'
      - 'supabase/migrations/*kitchen_agent*'
      - 'supabase/migrations/*ai_usage*'
      - '.github/workflows/usta-eval.yml'
  workflow_dispatch:
    inputs:
      area:
        description: 'Nur diese Bereiche (kommagetrennt, leer = alle)'
        required: false
        default: ''

permissions:
  contents: read
  pull-requests: write

concurrency:
  group: usta-eval-${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: true

jobs:
  eval:
    runs-on: ubuntu-latest
    timeout-minutes: 40
    env:
      HAS_KEY: ${{ secrets.USTA_EVAL_ANTHROPIC_KEY != '' }}
    steps:
      - name: Secret fehlt – Lauf übersprungen
        if: env.HAS_KEY != 'true'
        run: |
          echo "::notice title=Usta-Testküche übersprungen::Das Repository-Secret USTA_EVAL_ANTHROPIC_KEY fehlt (oder der Pull Request kommt aus einem Fork). Einrichten: docs/USTA_TESTKUECHE.md, Abschnitt CI."
          echo "### Usta-Testküche übersprungen" >> "$GITHUB_STEP_SUMMARY"
          echo "Das Secret \`USTA_EVAL_ANTHROPIC_KEY\` fehlt. Einrichten: docs/USTA_TESTKUECHE.md, Abschnitt CI. Der Pull Request wird dadurch nicht blockiert." >> "$GITHUB_STEP_SUMMARY"

      - uses: actions/checkout@v4
        if: env.HAS_KEY == 'true'
        with:
          fetch-depth: 0

      - uses: pnpm/action-setup@v4
        if: env.HAS_KEY == 'true'

      - uses: actions/setup-node@v4
        if: env.HAS_KEY == 'true'
        with:
          node-version: 22

      - name: Abhängigkeiten
        if: env.HAS_KEY == 'true'
        run: pnpm install --no-frozen-lockfile --ignore-scripts

      - name: Katalog prüfen
        if: env.HAS_KEY == 'true'
        run: node packages/agents/evals/run.mjs --validate

      - name: Basis des Ziel-Branches
        if: env.HAS_KEY == 'true'
        env:
          BASE_REF: ${{ github.base_ref || github.event.repository.default_branch }}
        run: |
          if git show "origin/${BASE_REF}:packages/agents/evals/baseline.json" > "$RUNNER_TEMP/baseline.json" 2>/dev/null; then
            echo "Basis von origin/${BASE_REF} geladen."
          else
            rm -f "$RUNNER_TEMP/baseline.json"
            echo "Noch keine Basis auf origin/${BASE_REF}: der Lauf zeigt nur den Stand dieses Pull Requests."
          fi

      - name: Testküche mit dem echten Modell
        if: env.HAS_KEY == 'true'
        env:
          ANTHROPIC_API_KEY: ${{ secrets.USTA_EVAL_ANTHROPIC_KEY }}
          USTA_EVAL_MAX_EUR: ${{ vars.USTA_EVAL_MAX_EUR || '0.50' }}
          AREA: ${{ inputs.area }}
        run: |
          set -- --out "$RUNNER_TEMP/result.json" --summary-md "$RUNNER_TEMP/comment.md"
          if [ -s "$RUNNER_TEMP/baseline.json" ]; then set -- "$@" --compare "$RUNNER_TEMP/baseline.json"; else set -- "$@" --compare "$RUNNER_TEMP/none.json"; fi
          if [ -n "$AREA" ]; then set -- "$@" --area "$AREA"; fi
          node packages/agents/evals/run.mjs "$@"
          cat "$RUNNER_TEMP/comment.md" >> "$GITHUB_STEP_SUMMARY"

      - name: Ergebnis aufheben
        if: env.HAS_KEY == 'true' && always()
        uses: actions/upload-artifact@v4
        with:
          name: usta-testkueche-${{ github.event.pull_request.number || github.run_id }}
          path: ${{ runner.temp }}/result.json
          if-no-files-found: ignore
          retention-days: 30

      - name: Kommentar im Pull Request
        if: env.HAS_KEY == 'true' && github.event_name == 'pull_request'
        env:
          GH_TOKEN: ${{ github.token }}
          PR: ${{ github.event.pull_request.number }}
          REPO: ${{ github.repository }}
        run: |
          id=$(gh api "repos/$REPO/issues/$PR/comments" --paginate --jq '.[] | select(.body | startswith("<!-- usta-testkueche -->")) | .id' | tail -n 1)
          if [ -n "$id" ]; then
            gh api -X PATCH "repos/$REPO/issues/comments/$id" -F body=@"$RUNNER_TEMP/comment.md" >/dev/null
          else
            gh api -X POST "repos/$REPO/issues/$PR/comments" -F body=@"$RUNNER_TEMP/comment.md" >/dev/null
          fi
```

## 5. Lernen aus dem Betrieb

Wenn eine echte Usta-Antwort scheitert, legt der Worker einen **Kandidaten** an (`record_usta_eval_candidate_v1`, Service-Rolle, nach jeder Antwort, ohne sie zu verzögern oder zu verändern):

- **Wann**: ein Fehler der Antwort (`model_refused`, `model_truncated`, `model_invalid_response`, `model_rejected`, `answer_check_failed`), das Budget (`budget_exhausted`, `daily_budget_exhausted`; höchstens einmal je Betrieb und Tag), Vorschläge, die die Prüfungen ausgelassen haben (`dropped`, auch die, die erst die Datenbank auslässt), oder Zeilen einer Tabelle, die nicht übernommen wurden (`rows_missing`). Eine Antwort ohne Fehler wird nie zum Kandidaten, auch nicht mit Vorschlägen. Nie bei Art.-9-Daten (`special_category`), geschlossenen Schaltern oder einem Ausfall des Anbieters. Einen Daumen-runter gibt es im Panel nicht.
- **Was**: die Frage und höchstens die letzten vier Turns, zuerst durch die Pseudonymisierung (`@koefteman/privacy`: Namen, Telefonnummern, E-Mail-Adressen, IBAN, Adressen, Kundennummern), dann durch einen zweiten Filter (`evalCandidate.ts`): Namen nach „Name:“, „Kunde“, „klingeln bei …“ oder einer Anrede, Straße mit Hausnummer, PLZ mit Ort, Bestellnotizen („Notiz: …“ → „[entfernt]“), Karten- und Kontonummern, Links. Die Zuordnung der Platzhalter wird verworfen: Platzhalter wie `NAME_X` oder `TELEFON_3` bleiben, echte Werte kommen nie zurück. Daneben nur Codes und Zahlen: Ergebnis, Modell, Tokens, Gründe des Auslassens, Abdeckung einer Tabelle, Arten der Vorschläge. Von einem Foto, einer PDF oder Word-Datei nur die Nachricht der Person und die Art der Datei; **die Datei selbst wird nie gespeichert**.
- **Wer**: Der Betrieb steht nur als gesalzene SHA-256-Prüfsumme in der Tabelle; das Salz kennt keine Rolle. Niemand liest die Tabelle direkt, nur die RPCs. Höchstens 50 Kandidaten je Betrieb und Tag.
- **Wie lange**: **30 Tage**, dann gelöscht (bei jedem Anlegen und jedem Aufruf der Konsole).
- **Aus je Betrieb**: `tenant_kitchen_agent_settings.eval_candidates` (Standard an, nur wenn Usta im Betrieb an ist). Ausschalten stoppt das Sammeln und **löscht sofort** alle Kandidaten des Betriebs. Schalten: Plattform-Konsole → Usta-Testküche → „Sammeln je Betrieb“ (`platform_set_usta_eval_candidates_v1`, auditiert); das ist der einzige Schalter.

**Prüfen und übernehmen** (Plattform-Konsole → **Usta-Testküche**, nur Plattform-Admins mit zweitem Faktor, jeder Aufruf in `platform_audit_events`): Kandidaten nach Status (neu, übernommen, verworfen) mit Ergebnis, Bereich, Zeit, Modell, Tokens, bereinigtem Text. „Als Testfall exportieren“ lädt den Entwurf eines Falls im Katalog-Format herunter (Frage und Verlauf bereinigt, das Ergebnis als Notiz) und markiert den Kandidaten als übernommen; „Verwerfen“ markiert ihn als verworfen. **Übernommen heißt: eine geprüfte Datei im Repository.** Der Entwurf enthält eine Platzhalter-Regel `TODO_ERWARTUNG_FESTLEGEN`, die der Katalog ablehnt, bis die erwartete Wirkung eingetragen ist; bei einem Import kommt statt der nie gespeicherten Datei eine erfundene Karte als Fixture dazu. Danach den Fall in `packages/agents/evals/cases/<bereich>/` ablegen, `--validate` und einen Lauf machen und mit einem Pull Request einreichen. Nichts ändert den Katalog automatisch.

### Für die Datenschutzhinweise (Fachprüfung nötig)

- Zweck: Verbesserung der Qualität von Usta (Testfälle für den automatischen Qualitätslauf).
- Daten: Text von Anfragen an Usta im Admin (Bestellungen, Sortiment), die gescheitert sind, nach Pseudonymisierung und Entfernen von Namen, Kontaktdaten, Adressen und Freitext von Gästen; Codes und Token-Zahlen. Keine Dateien, keine Gästedaten, kein Klarname des Betriebs.
- Speicherdauer: 30 Tage, danach automatisch gelöscht; ein in den Katalog übernommener Fall ist ein von Hand geprüfter, weiter bereinigter Text im Repository.
- Widerspruch/Abschalten: je Betrieb, mit sofortiger Löschung der gesammelten Kandidaten.
- Zugriff: nur Plattform-Admins mit zweitem Faktor, protokolliert.
- Pseudonymisierung ist keine Anonymisierung (`docs/PSEUDONYMISIERUNG.md`): Freitext kann Personen weiter erkennbar machen; deshalb der zweite Filter, die kurze Frist und die Prüfung vor jeder Übernahme.

## 6. Migration und Tests

- Migration `supabase/migrations/202611031701_usta_eval_candidates.sql`: `tenant_kitchen_agent_settings.eval_candidates`, Tabellen `usta_eval_candidates` und `usta_eval_salt` (keine Data-API-Rechte für `anon`, `authenticated`, `service_role`), `record_usta_eval_candidate_v1` (Service-Rolle), `platform_usta_eval_candidates_v1`, `platform_review_usta_eval_candidate_v1`, `platform_set_usta_eval_candidates_v1` (Plattform-Admins, aal2).
- Tests: `node --test packages/agents/tests/eval-runner.test.mjs` (Läufer mit Fake-Modell: Katalog, Lesefunktionen, Prüfregeln für gute und schlechte Antworten, ausstehend, Kostengrenze, Wiederholung bei Rate-Limit mit Kosten jedes Versuchs, Kosten eines Aufrufs, Vergleich auch bei gefiltertem Lauf, Kommentar, Abbruch durch den Anbieter ohne Netz), `packages/agents/tests/testkueche-seed.test.mjs` (Sperre gegen Produktion), `packages/agents/tests/eval-candidate.test.mjs` (Filter), `apps/admin/tests/usta-eval-candidates-worker.test.mjs`, `apps/admin/tests/platform-usta-candidates.test.mjs`; SQL: `supabase/tests/usta_testkitchen/run.sh` (Seed gegen alle Migrationen, Lesefunktionen = Katalog, `ai_price_table` = `evals/prices.json`, Abweisung), `supabase/tests/usta_eval_candidates/run.sh` (Rechte, Prüfsumme, Schalter, Frist, Grenze, Budget einmal am Tag, Konsole).
