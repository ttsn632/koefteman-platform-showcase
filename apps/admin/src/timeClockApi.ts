// Zeiterfassung (docs/ZEITERFASSUNG.md): the database calls of the time clock and the monthly list. Everything runs under
// the signed-in account and goes through the RPCs of migration 202612021401 (the tables are closed to the Data API); each
// RPC checks the role itself: the clock only for the shared cashier and kitchen devices; PINs, the month and corrections for
// owners and admins.
import {
  correctionErrorMessage, monthDataOf, pinErrorMessage, punchAnswerOf, rosterOf,
  type ClockAction, type MonthData, type PunchAnswer, type RosterTile,
} from './timeClockModel';

type Db = any;
type Answer<T> = { ok: true; data: T } | { ok: false; error: string };

export type Roster = { staff: RosterTile[]; timeZone: string; serverTime: string };

export async function loadRoster(db: Db, tenantId: string): Promise<Answer<Roster>> {
  const { data, error } = await db.rpc('time_clock_roster_v1', { p_tenant_id: tenantId, p_source: 'admin_ui' });
  if (error) return { ok: false, error: error.code === '42501' ? 'Mit diesem Konto ist die Stempeluhr nicht freigegeben.' : 'Die Stempeluhr konnte nicht geladen werden.' };
  return { ok: true, data: { staff: rosterOf(data), timeZone: typeof data?.timeZone === 'string' ? data.timeZone : 'Europe/Berlin', serverTime: String(data?.serverTime ?? '') } };
}

export async function punch(db: Db, tenantId: string, staffRecordId: string, pin: string, action: ClockAction): Promise<PunchAnswer> {
  try {
    const { data, error } = await db.rpc('time_clock_punch_v1', { p_tenant_id: tenantId, p_staff_record_id: staffRecordId, p_pin: pin, p_action: action, p_source: 'admin_ui' });
    return punchAnswerOf(data, error);
  } catch {
    return { ok: false, error: 'unavailable' };
  }
}

// month: "YYYY-MM".
export async function loadMonth(db: Db, tenantId: string, month: string): Promise<Answer<MonthData>> {
  const { data, error } = await db.rpc('staff_time_month_v1', { p_tenant_id: tenantId, p_month: `${month}-01`, p_source: 'admin_ui' });
  if (error) return { ok: false, error: error.code === '42501' ? 'Nur Inhaber und Admins sehen die Arbeitszeiten.' : 'Die Arbeitszeiten konnten nicht geladen werden.' };
  return { ok: true, data: monthDataOf(data, month) };
}

export type CorrectionInput =
  | { action: 'add'; kind: ClockAction; occurredAt: string; reason: string }
  | { action: 'change'; entryId: string; kind: ClockAction; occurredAt: string; reason: string }
  | { action: 'void'; entryId: string; reason: string };

export async function correct(db: Db, tenantId: string, staffRecordId: string, input: CorrectionInput): Promise<Answer<null>> {
  const { error } = await db.rpc('correct_staff_time_v1', {
    p_tenant_id: tenantId, p_staff_record_id: staffRecordId, p_action: input.action,
    p_entry_id: input.action === 'add' ? null : input.entryId, p_kind: input.action === 'void' ? null : input.kind,
    p_occurred_at: input.action === 'void' ? null : input.occurredAt, p_reason: input.reason.trim(), p_source: 'admin_ui',
  });
  return error ? { ok: false, error: correctionErrorMessage(error) } : { ok: true, data: null };
}

export type PinStatus = { staffRecordId: string; setAt: string; lockedUntil: string | null };

export async function loadPins(db: Db, tenantId: string): Promise<PinStatus[] | null> {
  const { data, error } = await db.rpc('staff_time_pins_v1', { p_tenant_id: tenantId, p_source: 'admin_ui' });
  if (error || !Array.isArray(data)) return null;
  return data.filter((p: any) => typeof p?.staffRecordId === 'string')
    .map((p: any) => ({ staffRecordId: p.staffRecordId, setAt: String(p.setAt ?? ''), lockedUntil: typeof p.lockedUntil === 'string' ? p.lockedUntil : null }));
}

// pin null removes the PIN (the employee can no longer clock in).
export async function setPin(db: Db, tenantId: string, staffRecordId: string, pin: string | null): Promise<Answer<null>> {
  const { error } = await db.rpc('set_staff_time_pin_v1', { p_tenant_id: tenantId, p_staff_record_id: staffRecordId, p_pin: pin, p_source: 'admin_ui' });
  return error ? { ok: false, error: pinErrorMessage(error) } : { ok: true, data: null };
}
