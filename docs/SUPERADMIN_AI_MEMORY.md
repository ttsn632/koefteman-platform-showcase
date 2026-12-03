# Superadmin AI Memory, Workdirectory, RAG und Audit Log

Stand: 2026-10-06

## Ziel

KÖFTEMAN bekommt eine dauerhafte, chat-unabhängige Arbeits- und Wissensstruktur für Menschen und KI-Agenten. Neue Agenten sollen über definierte Pfade sofort verstehen:

- welches Unternehmen / welcher Tenant betroffen ist,
- welche Abteilung zuständig ist,
- welche Regeln gelten,
- welche Aufgaben offen sind,
- welche Standardprozesse existieren,
- welche Quellen / Dokumente verfügbar sind,
- was frühere Agenten bereits getan haben.

Jede KI-Aktion muss nachvollziehbar protokolliert werden. RAG ist die Such-/Retrieval-Schicht über dieses Wissen, aber nicht selbst die Source of Truth.

## Grundentscheidung: Hybrid statt nur Obsidian

Obsidian kann die sehr gute menschliche Oberfläche für die Workdirectory sein. Es soll aber nicht die einzige technische Datenbank oder das einzige Audit-System sein.

Canonical Sources:

1. Git / Repository: versionierte Regeln, Agent-Instruktionen, Templates, Prozessdefinitionen und Architektur.
2. Supabase/Postgres: Runtime-Zustand, Tasks, Agent Runs, Tool Calls, Approvals und unveränderbare Audit Events.
3. Supabase Storage: Originaldokumente, Scans, Rechnungen, Anhänge und andere Binärdateien.
4. RAG Index: abgeleiteter Suchindex über freigegebene Inhalte; jederzeit aus den Canonical Sources rekonstruierbar.
5. Obsidian Workdirectory: menschenlesbare operative Sicht, Notizen und ggf. synchronisierte/exportierte Log-Sichten.

Wichtig: Ein Markdown-Logordner allein reicht nicht als manipulationssicheres, paralleles Audit-System. Das kanonische Aktionslog liegt strukturiert in Postgres; Markdown-Logs können daraus erzeugt werden.

## Deterministischer Einstieg für jede KI

Im Root wird langfristig eine kurze `AI.md` bzw. `AGENTS.md` als Router vorgesehen. Sie enthält keine riesige Wissenssammlung, sondern die festen Einstiegspfade und Regeln.

Beispiel:

```text
/AI.md
/PROJECT_CONTEXT.md
/workspace/
  README.md
  company/
  departments/
  tenants/
  inbox/
  tasks/
  processes/
  templates/
  knowledge/
  logs/
```

Jeder Agent beginnt mit `AI.md` und lädt danach nur den für die Anfrage notwendigen Scope.

## Vorgeschlagene Workdirectory

```text
workspace/
  README.md
  company/
    COMPANY.md
    goals.md
    policies.md
    decisions/

  departments/
    finance/
      DEPARTMENT.md
      tasks/
      processes/
      templates/
      knowledge/
    operations/
      DEPARTMENT.md
      tasks/
      processes/
      templates/
      knowledge/
    purchasing/
      DEPARTMENT.md
      tasks/
      processes/
      templates/
      knowledge/
    marketing/
      DEPARTMENT.md
      tasks/
      processes/
      templates/
      knowledge/
    support/
      DEPARTMENT.md
      tasks/
      processes/
      templates/
      knowledge/
    technology/
      DEPARTMENT.md
      tasks/
      processes/
      templates/
      knowledge/

  tenants/
    <tenant-id-or-slug>/
      TENANT.md
      departments/
      knowledge/
      tasks/

  inbox/
    unclassified/
    finance/
    operations/
    purchasing/
    marketing/
    support/

  tasks/
    open/
    waiting/
    recurring/
    completed/

  processes/
    daily/
    weekly/
    monthly/
    yearly/

  templates/
    tasks/
    processes/
    reports/
    communications/

  knowledge/
    indexed/
    references/

  logs/
    agents/
    actions/
    tools/
    approvals/
    errors/
    daily/
```

Die physische Ordnerstruktur ist für Menschen und deterministisches Routing nützlich. In der Anwendung werden die Objekte zusätzlich strukturiert in der Datenbank geführt.

## Abteilungsdatei

Jede Abteilung besitzt eine `DEPARTMENT.md` mit mindestens:

- Zweck und Verantwortungsbereich
- erlaubte Agenten / Rollen
- Datenquellen
- Tools / Integrationen
- Eskalationsregeln
- Freigabegrenzen
- Standardprozesse
- wiederkehrende Tasks
- relevante RAG-Collections / Scopes
- Links auf Unterordner

So muss ein Agent nicht das gesamte Unternehmen laden, wenn eine Anfrage eindeutig Finance oder Marketing betrifft.

## Prozesse und wiederkehrende Arbeit

Prozesse sind versionierte, wiederverwendbare Definitionen. Beispiele:

```text
processes/daily/marketing-check.md
processes/daily/operator-health-check.md
processes/monthly/finance-close.md
processes/monthly/inventory-reconciliation.md
processes/weekly/supplier-price-check.md
```

Ein Prozess beschreibt:

- Trigger / Zeitplan
- benötigte Inputs
- erlaubte Tools
- einzelne Schritte
- Validierungen
- erforderliche Freigaben
- erwartete Outputs
- Fehler-/Eskalationspfad
- Log-Anforderungen

Eine konkrete Ausführung erzeugt einen Task/Run und verändert nicht die Prozessvorlage.

## Tasks

Tasks sollen nicht ausschließlich Markdown-Dateien sein. Kanonisch werden sie in Postgres geführt; Markdown kann als Arbeitsansicht dienen.

Mindestens:

- id
- tenant_id (nullable für Plattformtasks)
- department_id
- process_id (optional)
- title
- description
- status
- priority
- assigned_agent / assigned_user
- source_type / source_id
- due_at
- created_at / updated_at / completed_at
- parent_task_id
- approval_state
- metadata

Untertasks können hierarchisch über `parent_task_id` modelliert werden.

## Superadmin

Der Superadmin ist die plattformweite Operator-Oberfläche und darf nicht mit einem normalen Tenant-Admin verwechselt werden.

Bereiche:

- Operator Dashboard
- Unternehmen / Tenants
- Abteilungen
- Inbox
- Tasks
- Prozesse / Automationen
- AI Agent Console
- RAG / Knowledge
- Integrationen
- Approvals
- Audit Log
- System Health

Der Superadmin-Agent kann tenantübergreifend arbeiten, aber nur über explizite privilegierte Tools und mit besonders strengen Audit-/Approval-Regeln. Tenant-Kontexte dürfen im RAG nicht versehentlich vermischt werden.

## Anfrage-Routing

Beispielablauf einer neuen Anfrage:

1. Anfrage erhält `tenant_id` bzw. Platform-Scope und User/Rolle.
2. Router klassifiziert Abteilung und Intent.
3. Agent lädt `AI.md` + zuständige `DEPARTMENT.md` + relevante Prozessdefinition.
4. RAG sucht nur im erlaubten Tenant-/Department-/User-Scope.
5. Agent erstellt/aktualisiert bei Bedarf Task(s).
6. Agent führt nur freigegebene Tools aus.
7. Kritische Aktion erzeugt Approval statt sofortiger Ausführung.
8. Jede relevante Entscheidung, Retrieval-Quelle, Tool-Aktion und Statusänderung wird geloggt.
9. Ergebnis wird an Nutzer und Task zurückgeschrieben.

## RAG-Kombination

RAG wird als Retrieval-Schicht über mehrere Quellen gebaut:

- Workdirectory Markdown
- Unternehmensrichtlinien
- Prozessdefinitionen
- abgeschlossene Tasks und relevante Ergebnisse
- Briefe / PDFs / Scans
- E-Mails und Anhänge
- Rechnungen / Verträge
- operative Daten, wo semantische Suche sinnvoll ist

Jeder RAG-Chunk braucht mindestens:

- tenant_id / platform scope
- department_id
- source_type
- source_id
- source_version
- document path / canonical URI
- access classification
- created_at / updated_at
- embedding version

RAG-Antworten müssen auf die kanonische Quelle zurückverweisen können. Gelöschte oder entzogene Quellen müssen aus dem Retrieval-Index entfernt werden.

## AI Memory

Nicht jede Chatnachricht wird automatisch zu dauerhafter Wahrheit. Dauerhaft gespeichert werden getrennte Klassen:

1. `facts`: bestätigte relevante Fakten
2. `decisions`: getroffene Entscheidungen mit Datum/Begründung
3. `preferences`: erlaubte dauerhafte Arbeitspräferenzen
4. `tasks`: offene/erledigte Arbeit
5. `processes`: wiederverwendbare Abläufe
6. `artifacts`: erzeugte Dateien/Reports
7. `events`: was tatsächlich passiert ist
8. `summaries`: verdichtete Zustände, die aus kanonischen Quellen rekonstruierbar sein müssen

Ein Agent darf aus einem alten Summary keine kritische Aktion ableiten, wenn die aktuelle Source of Truth widerspricht oder aktueller geprüft werden muss.

## Pflicht: vollständiges AI Action Logging

Jede Agent-Ausführung erhält eine `agent_run_id`. Alle Aktionen werden daran gehängt.

Vorgeschlagene Tabellen:

- `agent_runs`
- `agent_messages`
- `agent_actions`
- `agent_tool_calls`
- `agent_retrievals`
- `agent_approvals`
- `agent_errors`
- `audit_events`

`agent_runs`:

- id
- tenant_id / platform scope
- user_id
- agent_type
- department_id
- task_id
- trigger_type (user, schedule, event, webhook, agent)
- started_at / finished_at
- status
- model/provider metadata
- correlation_id

`agent_actions` / `audit_events`:

- id
- agent_run_id
- tenant_id
- actor_type / actor_id
- department_id
- task_id
- action_type
- target_type / target_id
- before_state (redacted where necessary)
- after_state (redacted where necessary)
- reason / short summary
- result
- created_at
- correlation_id

`agent_tool_calls`:

- tool name
- sanitized input
- sanitized output/result reference
- started_at / finished_at
- success/failure
- error reference

`agent_retrievals`:

- query / query hash
- scope
- returned source IDs
- source versions
- retrieval scores/metadata where useful

`agent_approvals`:

- requested action
- risk level
- requested_by
- approved/rejected_by
- requested_at / decided_at
- expiry
- decision

Secrets, Auth Tokens, komplette Zahlungsdaten und unnötige personenbezogene Inhalte dürfen nicht ungefiltert in Logs geschrieben werden. Logging benötigt Redaction-Regeln.

## Log-Ordner

Der vom Nutzer gewünschte `logs/`-Ordner bleibt Teil der Workdirectory. Er ist die lesbare Sicht auf das strukturierte Audit-System.

Beispiel:

```text
logs/
  agents/2026/10/06/<run-id>.md
  actions/2026/10/06.md
  tools/2026/10/06.md
  approvals/2026/10/06.md
  errors/2026/10/06.md
  daily/2026-10-06.md
```

Diese Dateien sollen vorzugsweise automatisch aus den kanonischen DB-Events erzeugt werden. Dadurch können Menschen sie in Obsidian lesen, während Superadmin/RAG zuverlässig mit strukturierten Daten arbeiten.

## Beispiel eines Agent-Run-Logs

```yaml
---
run_id: ar_...
tenant_id: ...
department: purchasing
task_id: task_...
trigger: user
started_at: 2026-10-06T19:30:00+02:00
status: completed
---
```

Danach menschenlesbar:

- Anfrage
- verwendete Quellen (IDs/Pfade)
- Entscheidungen
- Tool Calls
- Freigaben
- Änderungen
- Ergebnis
- offene Folgeaufgaben

## Obsidian

Obsidian eignet sich als Operator-Workspace, weil Markdown, Links, Ordner und Templates gut zu diesem Modell passen. Vorgesehen:

- Workdirectory als Vault bzw. definierter Teil eines Vaults
- Templates für Department, Task, Process, Decision und Daily Log
- generierte Log-Dateien sichtbar in Obsidian
- Links zwischen Unternehmen → Abteilung → Prozess → Task → Agent Run → Quelle

Obsidian ist dabei Oberfläche/Arbeitsraum, nicht die einzige Datenbank und nicht die einzige Sicherheitsgrenze.

## Nächste Implementierungsreihenfolge

1. `AI.md` als Root-Router definieren.
2. `workspace/` Grundstruktur und Templates anlegen.
3. Superadmin-Datenmodell für departments, tasks, processes und agent/audit logs entwerfen.
4. Migrationen mit Tenant-/Platform-Scope und RLS bauen.
5. append-only Audit-Service / Logging API bauen.
6. Agent Tool Gateway bauen, das automatisch `agent_run_id` und Audit Events erzeugt.
7. Superadmin UI: Dashboard, Tasks, Logs, Approvals.
8. Dokument-/E-Mail-Ingestion an RAG anbinden.
9. Department Router + scoped Retrieval bauen.
10. wiederkehrende Prozesse / Scheduler ergänzen.
11. Obsidian-/Markdown-Export bzw. Sync für menschenlesbare Workdirectory und Logs bauen.

## Nicht verhandelbare Regeln

- Jede KI-Aktion ist einem Run und Actor zuordenbar.
- Jede schreibende Tool-Aktion erzeugt Audit Events.
- Kritische Aktionen unterstützen Approval.
- Kein Secret Logging.
- Kein tenantübergreifendes Retrieval ohne expliziten Platform-Scope.
- RAG ist Index, nicht Source of Truth.
- Tasks/Logs dürfen nicht nur im Chat existieren.
- Prozessvorlagen sind versioniert.
- Alte Logs werden nicht still überschrieben.
- AI darf deterministische Geschäftslogik nicht durch freie Textinterpretation ersetzen.
