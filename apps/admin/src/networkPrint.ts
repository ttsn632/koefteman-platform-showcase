// Receipts on the Epson network printer (docs/EPSON_NETZDRUCK.md, docs/THEKE.md). The Theke and Bestellungen queue a
// receipt where PassPRNT opened before (request_order_print_v1) and watch its job (order_print_job_v1). PassPRNT prints
// instead only when no network printer is assigned to the receipt type, or when the job has not printed within 15 seconds
// of being due (printer off, out of paper). The handover is claimed in the database once (order_print_job_v1 p_fallback),
// so a receipt never prints on both and two tablets never both open PassPRNT for it. The online receipts are also queued
// by the database itself, without an open tablet (online till receipt on payment, kitchen ticket on arrival): the
// tablet's request then returns that job and the tablet watches it like its own; the fallback exists only while it is open.
import type { PrintJob } from './printerModel';

type RpcClient = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message?: string } | null }>;
};

export type NetworkPrintKind = 'fiscal' | 'kitchen';
export type NetworkPrintJob = Pick<PrintJob, 'id' | 'status' | 'lastErrorCode' | 'lastError'> & { fallbackAt: string | null };

/**
 * What became of a receipt: `passprnt` = print it with PassPRNT (no network printer, or handed over to this tablet);
 * `printed` = on paper at the network printer; `elsewhere` = another tablet took it over to PassPRNT; `failed` = the
 * printer may or may not have printed it, a human decides ("Erneut drucken"); `queued` = waiting at the printer.
 */
export type NetworkPrintState =
  | { kind: 'passprnt' }
  | { kind: 'printed' }
  | { kind: 'elsewhere' }
  | { kind: 'failed'; message: string }
  | { kind: 'queued'; job: NetworkPrintJob };

export type NetworkPrintTiming = { fallbackMs?: number; pollMs?: number; leaseWaitMs?: number };

/** How long a due receipt may wait for the network printer before PassPRNT prints it. */
export const NETWORK_PRINT_FALLBACK_MS = 15_000;
const POLL_MS = 1500;
// The printer holds a job for up to its 60-second lease before the job counts as unknown; wait that out once it has it.
const LEASE_WAIT_MS = 75_000;
const UNKNOWN_MESSAGE = 'Der Netzwerkdrucker hat nicht gemeldet, ob gedruckt wurde. Bitte am Drucker prüfen und bei Bedarf „Erneut drucken“.';
const UNREADABLE_MESSAGE = 'Druckstatus des Netzwerkdruckers nicht lesbar. Bitte am Drucker prüfen und bei Bedarf „Erneut drucken“.';

const JOB_STATUSES = ['pending', 'leased', 'printed', 'failed', 'cancelled'];

export function parseNetworkPrintJob(value: unknown): NetworkPrintJob | null {
  if (!value || typeof value !== 'object') return null;
  const j = value as Record<string, unknown>;
  if (typeof j.id !== 'string' || typeof j.status !== 'string' || !JOB_STATUSES.includes(j.status)) return null;
  const text = (v: unknown) => (typeof v === 'string' ? v : null);
  return {
    id: j.id, status: j.status as PrintJob['status'], lastErrorCode: text(j.lastErrorCode), lastError: text(j.lastError),
    fallbackAt: text(j.fallbackAt),
  };
}

/** The state of a job; `handover` = it can no longer print at the printer, so PassPRNT may take it over. */
export function networkJobState(job: NetworkPrintJob): NetworkPrintState | { kind: 'handover'; job: NetworkPrintJob } {
  if (job.status === 'printed') return { kind: 'printed' };
  if (job.fallbackAt) return { kind: 'elsewhere' };
  if (job.status === 'pending' || job.status === 'leased') return { kind: 'queued', job };
  if (job.status === 'failed' && job.lastErrorCode === 'outcome_unknown') return { kind: 'failed', message: job.lastError || UNKNOWN_MESSAGE };
  return { kind: 'handover', job };
}

/**
 * Queues the receipt of an order on the network printer of its receipt type. `reprint` is "Erneut drucken": a new job
 * unless one is still open; otherwise an order that already printed, or went to PassPRNT, is not printed again. Any
 * answer that is not a queue state (no printer assigned, the RPC unavailable or refused) means PassPRNT, as before.
 */
export async function requestNetworkPrint(
  db: RpcClient, tenantId: string, orderId: string, kind: NetworkPrintKind, reprint = false,
): Promise<NetworkPrintState | { kind: 'handover'; job: NetworkPrintJob }> {
  let res: { data: unknown; error: unknown };
  try {
    res = await db.rpc('request_order_print_v1', {
      p_tenant_id: tenantId, p_order_id: orderId, p_kind: kind, p_reprint: reprint, p_source: 'admin_ui',
    });
  } catch {
    return { kind: 'passprnt' };
  }
  if (res.error || !res.data || typeof res.data !== 'object') return { kind: 'passprnt' };
  const job = parseNetworkPrintJob((res.data as { job?: unknown }).job);
  return job ? networkJobState(job) : { kind: 'passprnt' };
}

async function readJob(db: RpcClient, tenantId: string, jobId: string, fallback: boolean) {
  try {
    const { data, error } = await db.rpc('order_print_job_v1', { p_tenant_id: tenantId, p_job_id: jobId, p_fallback: fallback, p_source: 'admin_ui' });
    if (error || !data || typeof data !== 'object') return null;
    const job = parseNetworkPrintJob((data as { job?: unknown }).job);
    return job ? { job, fallback: (data as { fallback?: unknown }).fallback === true } : null;
  } catch {
    return null;
  }
}

/** One-shot handover: cancels a still-pending job so it is no longer open for a later Erneut or PassPRNT. */
export async function claimNetworkPrintFallback(db: RpcClient, tenantId: string, jobId: string): Promise<boolean> {
  const claimed = await readJob(db, tenantId, jobId, true);
  return claimed?.fallback === true;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Waits for a queued or failed job: printed, handed over to PassPRNT (this tablet won the claim), taken by another
 * tablet, or failed with a message. A job still waiting after `fallbackMs` is handed over; one the printer already holds
 * is waited out (its outcome decides), never printed a second time with PassPRNT.
 */
export async function awaitNetworkPrint(
  db: RpcClient, tenantId: string, job: NetworkPrintJob, timing: NetworkPrintTiming = {},
): Promise<Exclude<NetworkPrintState, { kind: 'queued' }>> {
  const fallbackMs = timing.fallbackMs ?? NETWORK_PRINT_FALLBACK_MS;
  const pollMs = timing.pollMs ?? POLL_MS;
  const deadline = Date.now() + fallbackMs;
  const leaseDeadline = deadline + (timing.leaseWaitMs ?? LEASE_WAIT_MS);
  let current = job;
  for (;;) {
    const state = networkJobState(current);
    if (state.kind !== 'queued' && state.kind !== 'handover') return state;
    if (state.kind === 'handover' || (current.status === 'pending' && Date.now() >= deadline)) {
      const claimed = await readJob(db, tenantId, current.id, true);
      if (!claimed) return { kind: 'failed', message: UNREADABLE_MESSAGE };
      if (claimed.fallback) return { kind: 'passprnt' };
      // Lost the claim: the printer took the job meanwhile, it printed, or another tablet has it.
      const next = networkJobState(claimed.job);
      if (next.kind === 'handover' || (next.kind === 'queued' && claimed.job.status === 'pending')) {
        return { kind: 'failed', message: UNREADABLE_MESSAGE };
      }
      current = claimed.job;
      continue;
    }
    if (Date.now() >= leaseDeadline) return { kind: 'failed', message: UNKNOWN_MESSAGE };
    await sleep(pollMs);
    const read = await readJob(db, tenantId, current.id, false);
    if (read) current = read.job;
  }
}
