// Network printers (docs/EPSON_NETZDRUCK.md): what list_tenant_printers_v1 returns and the labels and states the
// "Drucker" integration shows. Pure functions only, so the rules are unit-testable without a browser.
import type { StatusTone } from './ui/StatusBadge';

export type ReceiptType = 'theke_fiscal' | 'online_fiscal' | 'kitchen';
export type PrintJobStatus = 'pending' | 'leased' | 'printed' | 'failed' | 'cancelled';
export type Printer = {
  id: string; label: string; model: string; paperWidthMm: number; transport: string; sdpId: string; enabled: boolean;
  lastSeenAt: string | null; lastResponseCode: string | null; lastResponseAt: string | null; createdAt: string;
};
export type PrintJob = {
  id: string; printerId: string; receiptType: ReceiptType | 'test'; orderId: string | null; orderNumber: number | null; status: PrintJobStatus;
  attempts: number; lastErrorCode: string | null; lastError: string | null; createdAt: string; printedAt: string | null;
};
export type PrinterList = { printers: Printer[]; assignments: Partial<Record<ReceiptType, string>>; jobs: PrintJob[] };
// What upsert_tenant_printer_v1 returns once for a new printer or a new password.
export type PrinterCredentials = { sdpId: string; password: string };

export const SDP_PATH = '/api/print/sdp';
export const POLL_SECONDS = 5;
// The printer asks every 5 seconds and is marked seen at most every 15 seconds; a minute without it means offline.
export const ONLINE_SECONDS = 60;

export const MODEL_LABELS: Record<string, string> = { tm_m30ii_h: 'Epson TM-m30II-H' };
export const PAPER_OPTIONS = [{ value: '80', label: '80 mm' }, { value: '58', label: '58 mm' }] as const;
export const RECEIPT_TYPES: { value: ReceiptType; label: string; hint: string }[] = [
  { value: 'theke_fiscal', label: 'Theke-Beleg', hint: 'Kassenbeleg nach dem Kassieren an der Theke' },
  { value: 'online_fiscal', label: 'Online-Kassenbeleg', hint: 'Kassenbeleg einer online bezahlten Bestellung' },
  { value: 'kitchen', label: 'Küchenbon', hint: 'Bon ohne Preise für die Küche (online Bar/Karte)' },
];
/** Notice under „Welcher Drucker druckt was“ (docs/EPSON_NETZDRUCK.md). */
export const ASSIGNMENTS_NOTICE =
  'Die Zuordnung ist aktiv. Online-Kassenbelege und Küchenbons druckt der Server auch ohne offenes Tablet. PassPRNT ist nur Rückfall, solange ein Tablet offen ist. Details: docs/EPSON_NETZDRUCK.md.';
export const RECEIPT_TYPE_LABELS: Record<PrintJob['receiptType'], string> = {
  theke_fiscal: 'Theke-Beleg', online_fiscal: 'Online-Kassenbeleg', kitchen: 'Küchenbon', test: 'Testdruck',
};
export const JOB_STATUS: Record<PrintJobStatus, { label: string; tone: StatusTone }> = {
  pending: { label: 'Wartet', tone: 'neutral' },
  leased: { label: 'Wird gedruckt', tone: 'warn' },
  printed: { label: 'Gedruckt', tone: 'ok' },
  failed: { label: 'Fehlgeschlagen', tone: 'danger' },
  cancelled: { label: 'Verworfen', tone: 'neutral' },
};

/** The address the printer polls (URL1 in its Server Direct Print settings). */
export function sdpUrl(origin: string): string {
  return `${origin.replace(/\/+$/, '')}${SDP_PATH}`;
}

/** Whether the printer asked for work within the last minute. */
export function isOnline(printer: Pick<Printer, 'enabled' | 'lastSeenAt'>, now = Date.now()): boolean {
  const seen = printer.lastSeenAt ? Date.parse(printer.lastSeenAt) : NaN;
  return printer.enabled && !Number.isNaN(seen) && now - seen <= ONLINE_SECONDS * 1000;
}

export function formatSeen(iso: string, now = Date.now()): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  const minutes = Math.floor((now - ms) / 60000);
  if (minutes < 1) return 'gerade eben';
  if (minutes < 60) return `vor ${minutes} Min.`;
  return new Intl.DateTimeFormat('de-DE', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(ms));
}

/** The badge of a printer: online, offline since, never connected, or disabled. */
export function printerBadge(printer: Pick<Printer, 'enabled' | 'lastSeenAt'>, now = Date.now()): { label: string; tone: StatusTone } {
  if (!printer.enabled) return { label: 'Deaktiviert', tone: 'neutral' };
  if (!printer.lastSeenAt) return { label: 'Noch nie verbunden', tone: 'warn' };
  if (isOnline(printer, now)) return { label: 'Online', tone: 'ok' };
  return { label: `Offline, zuletzt ${formatSeen(printer.lastSeenAt, now)}`, tone: 'danger' };
}

/** The status of the "Drucker" integration card, in the words the other cards use. */
export function printersCardStatus(list: Pick<PrinterList, 'printers'> | null, now = Date.now()): string {
  const enabled = (list?.printers ?? []).filter(p => p.enabled);
  if (!enabled.length) return 'Nicht verbunden';
  if (enabled.every(p => isOnline(p, now))) return 'Verbunden';
  if (enabled.some(p => p.lastSeenAt)) return 'Handlungsbedarf';
  return 'Einrichtung ausstehend';
}

/** What a human can do with a job: print a failed or dropped one again, drop one that still waits. */
export function jobActions(job: Pick<PrintJob, 'status'>): ('retry' | 'cancel')[] {
  if (job.status === 'failed' || job.status === 'cancelled') return ['retry'];
  if (job.status === 'pending') return ['cancel'];
  return [];
}

export function jobTitle(job: Pick<PrintJob, 'receiptType' | 'orderNumber'>): string {
  return job.orderNumber != null ? `${RECEIPT_TYPE_LABELS[job.receiptType]} · Bestellung Nr. ${job.orderNumber}` : RECEIPT_TYPE_LABELS[job.receiptType];
}

/** The printers a receipt type can be assigned to: the enabled ones. */
export function assignablePrinters(list: Pick<PrinterList, 'printers'> | null): Printer[] {
  return (list?.printers ?? []).filter(p => p.enabled);
}
