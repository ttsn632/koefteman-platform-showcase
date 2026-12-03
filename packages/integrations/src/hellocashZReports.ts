// Z-Bericht from HelloCash (docs/HELLOCASH.md "Z-Bericht", docs/BELEGE.md "Z-Berichte aus HelloCash"): once a day in the
// morning the admin Worker reads the daily closings (Z-Bon) a tenant's register finalized since the last one it
// processed, and each becomes a Beleg (a one-page PDF built by @koefteman/documents/z-report) that goes to Lexware like
// any other approved receipt. This module is the pure part: when a day's run is due and which closings it takes. The
// Worker claims the run in the database (claim_hellocash_z_reports_v1: at most once per tenant and Berlin day) and
// stores each closing once (record_hellocash_z_report_v1: unique per HelloCash closing id).
import { HelloCashError, type HelloCashClient, type HelloCashDailyReport } from './hellocash';

export const Z_REPORT_TIME_ZONE = 'Europe/Berlin';
// The first cron tick from this hour on (Berlin time) runs the day's Z-Berichte; earlier ticks do nothing.
export const Z_REPORT_HOUR = 6;
// How far back a run looks when the last processed closing is older (or there is none): the day before the run.
// Never more than this many days, so a long pause does not turn into one huge request.
export const Z_REPORT_MAX_DAYS = 31;
// At most this many closings per tenant and run; the rest follow the next morning.
export const Z_REPORT_MAX_PER_RUN = 20;

const berlin = new Intl.DateTimeFormat('en-CA', { timeZone: Z_REPORT_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });

// The Berlin calendar date (YYYY-MM-DD) and hour (0-23) of an instant.
export function berlinDateHour(at: Date): { date: string; hour: number } {
  const parts = Object.fromEntries(berlin.formatToParts(at).map(p => [p.type, p.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) % 24 };
}

// The Berlin date of a closing's timestamp: the date of the Z-Bericht.
export function zReportDate(closedAt: string): string {
  const at = new Date(closedAt);
  if (Number.isNaN(at.getTime())) throw new Error('invalid closing time');
  return berlinDateHour(at).date;
}

// The Berlin day whose run is due at this instant (from 06:00 on), or null before 06:00. The database claims each
// tenant's run for that day once; later ticks of the same day find nothing to claim.
export function zReportRunDate(at: Date): string | null {
  const { date, hour } = berlinDateHour(at);
  return hour >= Z_REPORT_HOUR ? date : null;
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// The days a run asks HelloCash for: from the day of the last processed closing (or the day before the run when there
// is none), at most Z_REPORT_MAX_DAYS back, to the run's day.
export function zReportWindow(runDate: string, lastClosedAt: string | null): { from: string; to: string } {
  const earliest = addDays(runDate, -Z_REPORT_MAX_DAYS);
  let from = lastClosedAt ? zReportDate(lastClosedAt) : addDays(runDate, -1);
  if (from < earliest) from = earliest;
  if (from > runDate) from = runDate;
  return { from, to: runDate };
}

export interface ZReportTenant {
  tenantId: string;
  // closedAt of the newest closing stored for this tenant, null before the first.
  lastClosedAt: string | null;
  // HelloCash ids of the closings already stored (at least those inside the window).
  knownReportIds: number[];
}

export type ZReportOutcome = 'stored' | 'duplicate';
// One closing that cannot become a Beleg however often it is tried (its PDF cannot be built, the database refuses its
// figures): store throws this, the closing is skipped with the code and the run goes on.
export class ZReportRejected extends Error {
  override name = 'ZReportRejected';
  constructor(readonly code: string) { super(`Z-Bericht rejected: ${code}`); }
}
export interface ZReportRun { stored: number; duplicates: number; skipped: Array<{ id: number; number: number; code: string }>; remaining: number }

// Reads the tenant's closings inside the window, oldest first, skips the ones already stored and hands each new one to
// store (render the PDF, keep it, register the Beleg). A closing that cannot be taken (its number now belongs to a newer
// closing after a number-sequence reset, the closing's own data is malformed, store rejects it) is skipped with a code,
// so it never holds up the closings after it. Every other error (HelloCash not reachable or its answer cut off, a
// refused token, Storage or the database not reachable) ends the run; what was stored before stays, the rest is taken
// later (the window starts at the last stored closing). skipped is the caller's list, so the closings skipped before a
// run-ending error are still known to the caller.
export async function collectZReports(client: Pick<HelloCashClient, 'listDailyReports' | 'getDailyReport'>, tenant: ZReportTenant, runDate: string,
  store: (report: HelloCashDailyReport) => Promise<ZReportOutcome>, skipped: ZReportRun['skipped'] = []): Promise<ZReportRun> {
  const window = zReportWindow(runDate, tenant.lastClosedAt);
  const known = new Set(tenant.knownReportIds);
  const listed = await client.listDailyReports(window);
  const fresh = listed.filter(r => !known.has(r.id)).sort((a, b) => a.closedAt.localeCompare(b.closedAt) || a.id - b.id);
  const run: ZReportRun = { stored: 0, duplicates: 0, skipped, remaining: Math.max(0, fresh.length - Z_REPORT_MAX_PER_RUN) };
  for (const summary of fresh.slice(0, Z_REPORT_MAX_PER_RUN)) {
    try {
      const report = await client.getDailyReport(summary.number);
      if (report.id !== summary.id) { run.skipped.push({ id: summary.id, number: summary.number, code: 'number_reused' }); continue; }
      if (await store(report) === 'stored') run.stored += 1; else run.duplicates += 1;
    } catch (error) {
      if (error instanceof ZReportRejected) run.skipped.push({ id: summary.id, number: summary.number, code: error.code });
      else if (error instanceof HelloCashError && error.code === 'invalid_daily_report') run.skipped.push({ id: summary.id, number: summary.number, code: error.code });
      else throw error;
    }
  }
  return run;
}

// A run that skipped closings is recorded like a failure the admin sees: those Z-Berichte are missing in Lexware and are
// only tried again until a later closing is stored. Next to a run-ending failure, that failure's code and retry stay and the skipped closings are added
// to its message.
export function zReportSkipped(skipped: ZReportRun['skipped'], failure: { code: string; message: string; retry: boolean } | null = null):
  { code: string; message: string; retry: boolean } | null {
  if (!skipped.length) return failure;
  const message = `Nicht als Z-Bericht abgelegt: Tagesabschluss Nr. ${skipped.map(s => s.number).join(', ')}. Bitte in HelloCash prüfen und bei Bedarf als Beleg hochladen.`;
  return failure ? { ...failure, message: `${failure.message} ${message}` } : { code: 'closings_skipped', retry: false, message };
}

// Why a tenant's run failed, for the Belege settings (German) and the log (code), and whether to try again within the
// day (an hour later) or only the next morning. Never the content of HelloCash's answer.
export function zReportFailure(error: unknown): { code: string; message: string; retry: boolean } {
  if (!(error instanceof HelloCashError)) {
    const status = (error as { status?: unknown } | null)?.status;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return { code: 'store_refused', retry: false, message: 'Der Z-Bericht konnte nicht als Beleg abgelegt werden. Neuer Versuch am nächsten Morgen.' };
    }
    return { code: 'store_failed', retry: true, message: 'Der Z-Bericht konnte gerade nicht als Beleg abgelegt werden. Neuer Versuch in einer Stunde.' };
  }
  if (error.temporary) return { code: `hellocash_${error.kind}`, retry: true, message: 'HelloCash war gerade nicht erreichbar. Neuer Versuch in einer Stunde.' };
  if (error.kind === 'unauthorized') {
    return { code: 'hellocash_unauthorized', retry: false, message: 'HelloCash lehnt den Token ab. Bitte unter Integrationen → HelloCash einen neuen Token eintragen.' };
  }
  if (error.kind === 'forbidden') {
    return { code: 'hellocash_forbidden', retry: false,
      message: 'Dem HelloCash-Token fehlt die Berechtigung reports:read. Bitte in HelloCash einen Token mit reports:read erzeugen und unter Integrationen → HelloCash eintragen.' };
  }
  return { code: `hellocash_${error.kind}`, retry: false, message: `HelloCash hat die Abfrage der Tagesabschlüsse abgelehnt (${error.code}). Neuer Versuch am nächsten Morgen.` };
}
