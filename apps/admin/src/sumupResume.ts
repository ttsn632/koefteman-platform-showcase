// SumUp Solo checkout on the Theke survives a remount (view switch, reload in the same tab): the open idempotency key,
// its phase and the order it pays are kept in sessionStorage per tenant, so a remounted Theke resumes that checkout
// instead of starting a second one (docs/SUMUP.md). Never holds card data or SumUp credentials.
import type { CounterCartLine, CounterWhen } from './counterModel';

// pending: Solo checkout started, outcome open. booking: Solo reported success and the booking is running.
// paid_unbooked: Solo success, booking failed — only a manual booking may follow. failed: Solo reported a terminal
// non-success; the key stays until a status check allows a new one. unclear: unbound checkout past the grace time, or
// any pending checkout past the hard cap — the staff checks the Solo and books manually or closes.
export type ReaderResumePhase = 'pending' | 'booking' | 'paid_unbooked' | 'failed' | 'unclear';
export type ReaderResume = {
  tenantId: string; idempotencyKey: string; phase: ReaderResumePhase; amountCents: number; startedAt: number;
  cart: CounterCartLine[]; name: string; phone: string; notes: string; when: CounterWhen;
};
type KeyValueStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

// An unbound checkout (SumUp ids never stored) is "unklar" after this long: the sheet becomes closeable and the manual
// path opens; it is never booked automatically.
export const UNBOUND_UNCLEAR_MS = 30_000;
// Any pending checkout (bound or not) is "unklar" this long after its start, even when SumUp or the Solo cannot be
// reached: the Theke stops waiting, keeps the key and never books automatically.
export const PENDING_UNCLEAR_MS = 120_000;

const PHASES: ReaderResumePhase[] = ['pending', 'booking', 'paid_unbooked', 'failed', 'unclear'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const storageKey = (tenantId: string) => `koefteman-theke-sumup:${tenantId}`;

function defaultStore(): KeyValueStore | null {
  try { return typeof sessionStorage === 'undefined' ? null : sessionStorage; } catch { return null; }
}

function isCartLine(value: unknown): value is CounterCartLine {
  if (!value || typeof value !== 'object') return false;
  const line = value as Record<string, unknown>;
  return typeof line.key === 'string' && typeof line.name === 'string' && Number.isInteger(line.quantity)
    && Number.isInteger(line.unitCents) && Array.isArray(line.optionIds) && Array.isArray(line.componentOptions)
    && (line.productId === null || typeof line.productId === 'string');
}

export function readReaderResume(tenantId: string, store: KeyValueStore | null = defaultStore()): ReaderResume | null {
  if (!store || !tenantId) return null;
  try {
    const raw = store.getItem(storageKey(tenantId));
    if (!raw) return null;
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (!v || v.tenantId !== tenantId || typeof v.idempotencyKey !== 'string' || !UUID.test(v.idempotencyKey)) return null;
    if (!PHASES.includes(v.phase as ReaderResumePhase) || !Number.isInteger(v.amountCents) || (v.amountCents as number) <= 0) return null;
    if (typeof v.startedAt !== 'number' || !Array.isArray(v.cart) || !v.cart.every(isCartLine)) return null;
    return {
      tenantId, idempotencyKey: v.idempotencyKey, phase: v.phase as ReaderResumePhase, amountCents: v.amountCents as number,
      startedAt: v.startedAt, cart: v.cart as CounterCartLine[],
      name: typeof v.name === 'string' ? v.name : '', phone: typeof v.phone === 'string' ? v.phone : '',
      notes: typeof v.notes === 'string' ? v.notes : '', when: v.when === 'later' ? 'later' : 'now',
    };
  } catch { return null; }
}

export function writeReaderResume(entry: ReaderResume, store: KeyValueStore | null = defaultStore()): boolean {
  if (!store) return false;
  try { store.setItem(storageKey(entry.tenantId), JSON.stringify(entry)); return true; } catch { return false; }
}

// Moves a stored checkout to a new phase; a different key is never overwritten.
export function updateReaderResumePhase(tenantId: string, idempotencyKey: string, phase: ReaderResumePhase,
  store: KeyValueStore | null = defaultStore()): void {
  const current = readReaderResume(tenantId, store);
  if (current && current.idempotencyKey === idempotencyKey) writeReaderResume({ ...current, phase }, store);
}

// Claims the booking of a paid checkout: false when that key is already booking or waits for a manual booking (another
// mount of the Theke got there first). sessionStorage is synchronous, so check and write cannot interleave in a tab.
export function claimReaderBooking(tenantId: string, idempotencyKey: string, store: KeyValueStore | null = defaultStore()): boolean {
  const current = readReaderResume(tenantId, store);
  if (!current || current.idempotencyKey !== idempotencyKey) return true;
  if (current.phase === 'booking' || current.phase === 'paid_unbooked') return false;
  writeReaderResume({ ...current, phase: 'booking' }, store);
  return true;
}

export function clearReaderResume(tenantId: string, store: KeyValueStore | null = defaultStore()): void {
  try { store?.removeItem(storageKey(tenantId)); } catch { /* storage unavailable: nothing to clear */ }
}

// A stored checkout that may still charge or has charged blocks any new Solo checkout on this Theke.
export function blocksNewCheckout(entry: ReaderResume | null, idempotencyKey?: string): boolean {
  if (!entry || entry.idempotencyKey === idempotencyKey) return false;
  return entry.phase !== 'failed';
}

// After a remount: what to do with the stored checkout, given the Solo status the Worker reports now.
// Only a checkout whose booking never started and that SumUp reports successful is booked automatically; booking and
// paid_unbooked stay manual (the booking may already exist), an unclear checkout stays unclear (never booked automatically).
export type ResumeAction = 'book' | 'poll' | 'manual' | 'unclear' | 'terminal';
export function resumeAction(entry: ReaderResume, remote: { status: string; bound?: boolean } | null, now: number): ResumeAction {
  if (entry.phase === 'booking' || entry.phase === 'paid_unbooked') return 'manual';
  if (entry.phase === 'unclear') return 'unclear';
  if (!remote) return isPastPendingCap(entry.startedAt, now) ? 'unclear' : 'poll';
  if (remote.status === 'successful') return 'book';
  if (remote.status === 'pending') {
    return isUnboundUnclear(remote, entry.startedAt, now) || isPastPendingCap(entry.startedAt, now) ? 'unclear' : 'poll';
  }
  return 'terminal';
}

export function isUnboundUnclear(remote: { status: string; bound?: boolean }, startedAt: number, now: number): boolean {
  return remote.status === 'pending' && remote.bound === false && now - startedAt >= UNBOUND_UNCLEAR_MS;
}

export function isPastPendingCap(startedAt: number, now: number): boolean {
  return now - startedAt >= PENDING_UNCLEAR_MS;
}

// While a Solo checkout key is held the cart is frozen, so the order booked from that key is the order it charged.
export function cartEditable(idempotencyKey: string | null): boolean {
  return !idempotencyKey;
}

// A Solo success is booked automatically only when the amount SumUp charged for the key equals the cart total;
// anything else (other amount, amount unknown) goes to a manual check.
export function paidAmountMatches(chargedCents: unknown, cartCents: number): boolean {
  return Number.isInteger(chargedCents) && chargedCents === cartCents;
}

// The Solo card sheet (status, release, manual booking of the held key) shows whenever a key is held, even when the
// Theke cannot reach the SumUp status right now; without a held key and without a ready Solo it is the manual flow.
export function showsSoloSheet(readerReady: boolean, idempotencyKey: string | null): boolean {
  return readerReady || !!idempotencyKey;
}

// "Nicht bezahlt (am Solo geprüft)" releases a held key only for an unclear or terminal checkout, whether or not the
// status can be checked: never while it can still be live (starting, waiting, idle) or once the Solo reported success.
export function canReleaseHeldKey(phase: string): boolean {
  return phase === 'unclear' || phase === 'failed' || phase === 'cancelled' || phase === 'timeout';
}

// Right after POST /api/sumup/checkout. A request that threw (network drop, timeout, error answer) is unconfirmed:
// SumUp may have started the checkout, so the same key is polled, never marked failed.
export type StartAction = 'book' | 'poll' | 'terminal';
export function startAction(started: { status: string } | null): StartAction {
  if (!started || started.status === 'pending') return 'poll';
  return started.status === 'successful' ? 'book' : 'terminal';
}

// A status check that failed: "checkout not found" is a confirmed non-start; anything else stays open until the
// 2-minute cap turns it unclear.
export type StatusErrorAction = 'terminal' | 'unclear' | 'wait';
export function statusErrorAction(code: string | undefined, startedAt: number, now: number): StatusErrorAction {
  if (code === 'not_found') return 'terminal';
  return isPastPendingCap(startedAt, now) ? 'unclear' : 'wait';
}
