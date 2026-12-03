# Integration outbox (core)

Stand: 21.10.2026. The industry-neutral core every integration module runs on. HelloCash (`docs/HELLOCASH.md`) is the
first module; Belege (`docs/BELEGE.md`) uses it for the mails to Lexware Office (provider `lexware_office`, kind
`document.mail`) and the AI extraction (provider `document_ai`, kind `document.extract`), and signals a later knowledge
store (provider `knowledge`, kind `document.indexable`: a document's text is final, changed or must leave the store; the
handler is `knowledgeIndexHandler` in `packages/knowledge` (`docs/WISSENSKERN.md`), not run by any Worker yet, so the jobs
wait until a tenant connects that provider, `docs/BELEGE.md` "Für einen späteren Wissensspeicher"). Cash-register receipts of orders (`docs/BELEGE_KASSE.md`) run on it as well: kinds `receipt.sale`
and `receipt.cancel` (provider `hellocash`, subject the order, never repeatable); their state lives in
`order_receipts`, which also guarantees one receipt per order and kind. Another POS reuses the same tables and runner.
The server purchase events of the ad channels (`docs/WERBE_TRACKING.md`) use it too: kind `ads.purchase` (providers
`meta` and `tiktok`, subject the order, repeatable because both providers deduplicate by event ID); their state lives in
`order_ad_events`, and the admin Worker runs them only while `ADS_EVENTS_ENABLED` is `true`.

Rules it implements (`docs/ARCHITECTURE.md` "Integrations", `PROJECT_CONTEXT.md`): external systems never become a hard
dependency of the order flow, every sync is repeatable, and every attempt is recorded.

## How it works

1. **Enqueue**: a change in the platform (a trigger or an RPC of a module) calls `enqueue_integration_job(tenant,
   provider, kind, subject_type, subject_id, payload, retry_safe)` inside its own transaction and returns. Nothing waits
   for the external system. At most one open job (`pending` or `held`) exists per tenant, provider, kind and subject:
   further changes fold into it, so the handler reads the current state when it runs.
2. **Claim**: a runner calls `claim_integration_jobs_v1(provider, limit, lease_seconds, tenant?, kinds?)` (service
   role); with `kinds` only jobs of those kinds (e.g. the instant receipt run). It leases due jobs of active tenants whose integration with that provider is `connected`; a disconnected integration
   keeps its jobs until it is connected again. A job whose subject already has a job running (another runner) waits,
   so the jobs of one subject never run at the same time.
   A job that succeeds closes failed repeatable jobs of the same kind and subject (`superseded`); a failed job that
   must not run twice (`outcome_unknown`) stays until a human closes it.
3. **Handle**: `runOutbox` (`packages/integrations/src/outbox.ts`) hands each job to the handler the module registered
   for its `kind`, one after the other.
4. **Finish**: `finish_integration_job_v1(job, lease, outcome, error_code, message, retry_after, detail)` records the
   outcome and writes the history row.

| Outcome | Result |
|---|---|
| `succeeded`, `skipped` | done (`skipped`: nothing had to change) |
| `retry` | temporary error: again after `retry_after` or the backoff (30 s, 2, 8, 32 min, then up to every 6 h); `failed` after `max_attempts` (default 8) |
| `deferred` | the provider asked to wait (rate limit, token rejected): again after `retry_after`, not counted as an attempt |
| `held` | waits for a human (e.g. a deviation); a module RPC releases it |
| `failed`, `cancelled` | permanent; owners/admins can `retry_integration_job_v1` or `cancel_integration_job_v1` |

A handler can ask to pause the tenant (`pauseTenant`): its remaining jobs of the batch are deferred with the same wait.
A job that would reopen while a newer job for the same subject is open is closed as superseded.

## Batches (bulk actions)

A human action that queues many jobs at once (HelloCash: "create everything that is missing", "link what matches")
creates an `integration_batches` row and sets `integration_jobs.batch_id` on each job it queued (a job it takes over
from an earlier batch moves to the new one). `integration_batch_v1(tenant, provider, batch?)` gives owners and admins
the batch (latest one by default) with one item per job: status, attempts, next attempt, the outcome, message and
`detail.action` of its last history entry. Handlers report what they did in `detail.action` (e.g. `created`,
`linked`, `review`, `unclear`, `already_linked`), so the admin shows progress and a result per item without a table
per module. The jobs of a batch run like any other (runner, backoff, rate limit); the admin works them off in small
steps while its page is open (`POST /api/hellocash/sync {limit}`) and the scheduled run does otherwise.

## Work that must never run twice

Some work is not repeatable (a fiscal receipt: HelloCash has no idempotency key, a second request is a second signed
receipt). Enqueue it with `retry_safe = false`. When the lease of such a job expires (the runner died mid-request), the
job is **not** retried but ends as `failed` with `outcome_unknown`, and `retry_integration_job_v1` refuses it: a human
or a reconciliation handler checks the external system first. Repeatable work (an article update) simply runs again.

## Tables

| Table | Content | Access |
|---|---|---|
| `integration_jobs` | the jobs (status, attempts, next attempt, lease, last error) | owners/admins read; written only by the functions |
| `integration_sync_events` | append-only history: attempts, outcomes, imports, human decisions; German message, error code, small detail object | owners/admins read |
| `integration_remote_items` | read-only snapshot of an external catalog for matching (`store_integration_remote_items_v1`, refreshed by a module's reconcile) | owners/admins read |
| `integration_batches` | bulk actions: kind, total, counts, who started it; jobs point to it with `batch_id` | owners/admins read |

Never stored: tokens, secrets, provider response bodies. Codes are reduced to short identifiers (`integration_code`).
Finished jobs are pruned after 30 days, history after 180 days (inside the claim).

## Adding a module

1. Allow the provider in `tenant_integrations` and, if it has a secret, in `tenant_integration_secrets`
   (Vault pattern of `docs/PAYPAL_DIREKT.md` and HelloCash).
2. Enqueue jobs from triggers or RPCs (`enqueue_integration_job`), with a `kind` per piece of work.
3. Register handlers `{ [kind]: (job) => JobResult }` and run them with `runOutbox` from a scheduled Worker; map provider
   errors to outcomes (temporary → `retry`, rate limit → `deferred` + `pauseTenant`, permanent → `failed` with a German
   message, needs a human → `held`).
4. Give every new table and function explicit `GRANT`/`REVOKE`; Supabase stops default grants on 2026-10-30.

The admin Worker runs the HelloCash handlers every 5 minutes when `INTEGRATION_SYNC_ENABLED` is `true`, and reconciles
each restaurant's HelloCash catalog every 15 minutes (`docs/HELLOCASH.md` "Immer auf demselben Stand" and "Betrieb").
It sends the ad purchase jobs (`ads.purchase`) only while `ADS_EVENTS_ENABLED` is `true` (`docs/WERBE_TRACKING.md`).
It runs the document handlers whenever `RESEND_API_KEY` or `DOCUMENT_AI_PROVIDER` is set (`docs/BELEGE.md` "Betrieb").
