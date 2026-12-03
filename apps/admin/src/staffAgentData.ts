// Usta in Arbeitszeiten (docs/USTA_ARBEITSZEITEN_HACCP.md): the Worker shapes what usta_staff_time_v1 returned into the
// view the agent reads (packages/agents/src/staffTime.ts), with the same rules as the monthly list (timeClockModel.ts):
// the entries that count (no voided or replaced row), the shifts with breaks, work minutes and the ArbZG hints, and where
// each employee stands now. Pure; the database returns no reason, no account and no field of the Personalbogen.
import { addWorkTimeHints, buildShifts, effectiveEntries, HINT_LABELS, monthDataOf, OPEN_SHIFT_HOURS, type ClockState, type TimeEntry } from './timeClockModel';

export type StaffViewMember = { id: string; firstName: string; lastName: string; hasPin: boolean; state: ClockState; since: string | null };
export type StaffViewShift = {
  staffId: string; date: string; start: string | null; end: string | null; breakMinutes: number; workMinutes: number | null;
  status: 'complete' | 'running' | 'missing_out' | 'missing_in'; hints: string[]; corrected: boolean;
  entries: Array<{ id: string; kind: TimeEntry['kind']; at: string }>;
};
export type StaffViewName = { id: string; firstName: string; lastName: string; former: boolean };
export type StaffView = { timeZone: string; staff: StaffViewMember[]; shifts: StaffViewShift[]; names: StaffViewName[] };

// Where an employee stands at now from the entries that count: the newest one decides (Kommen or Pause Ende: da; Pause
// Beginn: in Pause; Gehen: nicht da); an open shift older than the clock's 16 hours counts as gone (Gehen fehlt).
function stateOf(entries: readonly TimeEntry[], now: Date): { state: ClockState; since: string | null } {
  const past = entries.filter(e => Date.parse(e.occurredAt) <= now.getTime());
  const last = past[past.length - 1];
  if (!last || last.kind === 'clock_out') return { state: 'out', since: null };
  const start = [...past].reverse().find(e => e.kind === 'clock_in');
  if (!start || Date.parse(start.occurredAt) < now.getTime() - OPEN_SHIFT_HOURS * 3_600_000) return { state: 'out', since: null };
  return last.kind === 'break_start' ? { state: 'break', since: last.occurredAt } : { state: 'in', since: last.kind === 'clock_in' ? last.occurredAt : start.occurredAt };
}

// data: the answer of usta_staff_time_v1(tenant, from, to) (its window reaches 2 days before and 3 days after, so a shift
// past midnight is whole); only the shifts that begin from..to are kept. names: every employee of the restaurant (names only, former: gone before today).
export function staffViewOf(data: unknown, period: { from: string; to: string }, now: Date): StaffView {
  const month = monthDataOf(data, '');
  const counted = effectiveEntries(month.entries);
  const byId = new Map(month.entries.map(e => [e.id, e]));
  const staff: StaffViewMember[] = [];
  const shifts: StaffViewShift[] = [];
  for (const s of month.staff) {
    const own = counted.filter(e => e.staffRecordId === s.id);
    staff.push({ id: s.id, firstName: s.firstName, lastName: s.lastName, hasPin: s.hasPin, ...stateOf(own, now) });
    for (const shift of addWorkTimeHints(buildShifts(s.id, own, now, month.timeZone))) {
      if (shift.date < period.from || shift.date > period.to) continue;
      shifts.push({
        staffId: s.id, date: shift.date, start: shift.start, end: shift.end, breakMinutes: shift.breakMinutes, workMinutes: shift.workMinutes,
        status: shift.status, hints: shift.hints.map(h => HINT_LABELS[h]), corrected: shift.corrected,
        entries: shift.entryIds.map(id => byId.get(id)).filter((e): e is TimeEntry => !!e).map(e => ({ id: e.id, kind: e.kind, at: e.occurredAt })),
      });
    }
  }
  shifts.sort((a, b) => a.date.localeCompare(b.date) || (a.start ?? a.end ?? '').localeCompare(b.start ?? b.end ?? ''));
  const names: StaffViewName[] = (Array.isArray((data as { names?: unknown })?.names) ? (data as { names: any[] }).names : [])
    .filter(n => typeof n?.id === 'string').map(n => ({ id: n.id, firstName: String(n.firstName ?? ''), lastName: String(n.lastName ?? ''), former: n.former === true }));
  return { timeZone: month.timeZone, staff, shifts, names };
}
