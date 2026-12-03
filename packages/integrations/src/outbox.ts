// Runner of the integration outbox (docs/INTEGRATION_OUTBOX.md, tables and RPCs in
// supabase/migrations/202610201401_integration_outbox.sql). Industry-neutral: it leases due jobs through a store,
// hands each to the handler its module registered for the job's kind and reports the outcome. It knows no provider.
// * Jobs run one after the other, so a provider sees at most one request at a time per runner.
// * A handler that asks a tenant to pause (rate limit, rejected token) stops that tenant's remaining jobs of this
//   batch: they are handed back as 'deferred' (not counted as an attempt) with the same wait.
// * A handler that throws counts as a temporary error and is retried with backoff by the database.
// * When the time budget runs out, the remaining leased jobs are handed back right away instead of waiting for
//   their lease to expire.

export type JobOutcome = 'succeeded' | 'skipped' | 'retry' | 'deferred' | 'held' | 'failed' | 'cancelled';

export interface ClaimedJob {
  id: string;
  tenantId: string;
  provider: string;
  kind: string;
  subjectType: string;
  subjectId: string | null;
  payload: Record<string, unknown>;
  attempts: number;
  maxAttempts: number;
  leaseToken: string;
}

export interface JobResult {
  outcome: JobOutcome;
  errorCode?: string;
  message?: string;
  retryAfterSeconds?: number;
  detail?: Record<string, unknown>;
  // The provider asked to leave this tenant alone for now; its other jobs of the batch are deferred.
  pauseTenant?: boolean;
}

export type JobHandler = (job: ClaimedJob) => Promise<JobResult>;

export interface OutboxStore {
  claim(limit: number): Promise<ClaimedJob[]>;
  finish(job: ClaimedJob, result: JobResult): Promise<string>;
}

export interface OutboxRun {
  claimed: number;
  outcomes: Partial<Record<JobOutcome, number>>;
}

export async function runOutbox({ store, handlers, limit = 20, deadline }: {
  store: OutboxStore;
  handlers: Record<string, JobHandler>;
  limit?: number;
  // Epoch milliseconds after which no further job is started.
  deadline?: number;
}): Promise<OutboxRun> {
  const jobs = await store.claim(limit);
  const run: OutboxRun = { claimed: jobs.length, outcomes: {} };
  const paused = new Map<string, JobResult>();
  for (const job of jobs) {
    let result: JobResult;
    const pause = paused.get(job.tenantId);
    const handler = handlers[job.kind];
    if (pause) {
      result = { outcome: 'deferred', errorCode: pause.errorCode, message: pause.message, retryAfterSeconds: pause.retryAfterSeconds ?? 60 };
    } else if (deadline !== undefined && Date.now() >= deadline) {
      result = { outcome: 'deferred', errorCode: 'time_budget', message: 'Wird im nächsten Durchlauf übertragen.', retryAfterSeconds: 1 };
    } else if (!handler) {
      result = { outcome: 'failed', errorCode: 'unknown_kind', message: 'Für diese Art von Auftrag gibt es keine Verarbeitung.' };
    } else {
      try {
        result = await handler(job);
      } catch (error) {
        result = { outcome: 'retry', errorCode: 'handler_error', message: job.attempts >= job.maxAttempts
            ? 'Interner Fehler bei der Verarbeitung; Auftrag abgebrochen. Bitte erneut versuchen.'
            : 'Interner Fehler bei der Verarbeitung. Es wird automatisch erneut versucht.',
          detail: { errorName: error instanceof Error ? error.name : typeof error } };
      }
      if (result.pauseTenant) paused.set(job.tenantId, result);
    }
    await store.finish(job, result);
    run.outcomes[result.outcome] = (run.outcomes[result.outcome] ?? 0) + 1;
  }
  return run;
}
