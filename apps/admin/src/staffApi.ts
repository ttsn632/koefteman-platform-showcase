// The Personalbogen in the admin Worker (docs/PERSONALBOGEN.md), PR 2 of the plan the owner approved on 05.11.2026
// ("alles wie empfohlen"). Every route calls exactly one of the service-role RPCs of migrations 202611051001 and
// 202611053001 (/api/staff/mine-status) for each database step; those RPCs check the caller again and write the access log in the same transaction.
//
//   owners and admins (Verwaltung → Personal)
//     POST /api/staff/list              the list: plain fields only (names, status, dates, missing field names), nothing decrypted
//     POST /api/staff/create            a new record, with the team invitation (e-mail, role default Kasse) or for an existing member
//     POST /api/staff/get               one record with every value decrypted (logged as viewed with the field names)
//     POST /api/staff/events            the access log of one record (Verlauf)
//     POST /api/staff/save-employment   the owner's part (Tätigkeit, pay, Urlaub, ...) and the plain owner fields
//     POST /api/staff/check             Geprüft (from abgegeben)
//     POST /api/staff/reopen            hands a submitted or checked record back to the employee
//     POST /api/staff/exit              Austrittsdatum; sets both deletion due dates
//     POST /api/staff/delete-sensitive  "Sensible Daten löschen" once due (bank, residence title, church tax, children, emergency contact)
//     POST /api/staff/delete            "Endgültig löschen" once due (owner only)
//     POST /api/staff/export            CSV for the tax advisor (download, never stored, never mailed)
//     POST /api/staff/contract          the values of the employment contract (staffContract.ts CONTRACT_FIELDS) decrypted,
//                                       logged as viewed with those field names and the marker 'contract' (the same RPC
//                                       as /get), and the employer's details (migration 202611231901)
//     POST /api/staff/save-employer     the owner's name the contract prints as employer
//   every role, only the record linked to the signed-in account ("Mein Personalbogen")
//     POST /api/staff/mine-status       {linked:false} without a record (the shared counter tablet), else {linked:true, status}:
//                                       what the navigation and the start page need, nothing decrypted and not logged
//     POST /api/staff/mine              {linked:false} without a record, else the own values, masked (logged as viewed;
//                                       only when "Mein Personalbogen" is opened)
//     POST /api/staff/save-self         draft or submit
//
// Source 'ai' is refused with 403 before anything else, even before the role check (owner decision 3: Usta never gets
// access); none of these routes is in any agent tool list. Values are encrypted with STAFF_DATA_KEY (staffCrypto.ts)
// before they reach an RPC; responses carry decrypted values only where the RPC logged a view, and log lines carry codes
// only (the Worker's request log writes allowlisted fields).
import { CONTRACT_FIELDS, toEmployer } from './staffContract';
import { StaffCryptoError, decryptEnvelope, encryptEnvelope, envelopeKeyId, staffKeyring, type StaffCryptoCode, type StaffKeyring, type StaffSection } from './staffCrypto';
import {
  ALL_FIELD_NAMES, CSV_FIELD_NAMES, EMPLOYEE_VISIBLE, EMPLOYEE_WRITABLE, EMPLOYER_WRITABLE, FIELD_BY_NAME, FIELD_ERRORS, checkFields, employeeView,
  fieldsOf, missingFields, sectionValues, staffCsv, todayIso, validDate, type StaffCsvRow, type StaffValues,
} from './staffModel';

export type StaffEnv = { VITE_SUPABASE_URL?: string; SUPABASE_SERVICE_ROLE_KEY?: string; STAFF_DATA_KEY?: string };
type Access = { token: string; tenantId: string; userId: string; role: string; source: string; body: Record<string, unknown> };
export type StaffInvitation = { invitation: Record<string, unknown> & { id: string }; send: () => Promise<string> };
export type StaffDeps = {
  json: (body: unknown, status?: number, errorClass?: string, reason?: string) => Response;
  authorizeTenant: (req: Request, env: StaffEnv, roles: string[]) => Promise<Access | Response>;
  serviceRpcJson: <T>(env: StaffEnv, name: string, args: Record<string, unknown>) => Promise<T>;
  // The team invitation of worker.ts (address and role checked there, token never returned): the visible invitation and
  // the mail to send once the record exists; or the refusal to answer with.
  invite: (req: Request, env: StaffEnv, access: Access, email: unknown, role: unknown) => Promise<StaffInvitation | Response>;
  // Best effort: withdraws an invitation whose record could not be created.
  revokeInvitation: (env: StaffEnv, access: Access, invitationId: string) => Promise<void>;
  today?: () => string;
};

export const STAFF_PATHS = ['/api/staff/list', '/api/staff/create', '/api/staff/get', '/api/staff/events', '/api/staff/mine-status', '/api/staff/mine', '/api/staff/save-self',
  '/api/staff/save-employment', '/api/staff/check', '/api/staff/reopen', '/api/staff/exit', '/api/staff/delete-sensitive', '/api/staff/delete',
  '/api/staff/export', '/api/staff/contract', '/api/staff/save-employer'] as const;
type StaffPath = (typeof STAFF_PATHS)[number];

const MANAGERS = ['owner', 'admin'];
const EVERY_ROLE = ['owner', 'admin', 'staff', 'cashier', 'kitchen', 'driver'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_EXPORT = 200;

export const AI_REFUSED = 'Usta hat keinen Zugriff auf Personalbögen.';
const KEY_MESSAGES: Record<StaffCryptoCode, string> = {
  key_missing: 'Die Verschlüsselung des Personalbogens ist noch nicht eingerichtet (Worker-Secret STAFF_DATA_KEY, siehe docs/PERSONALBOGEN.md).',
  key_invalid: 'Das Worker-Secret STAFF_DATA_KEY hat nicht das erwartete Format (siehe docs/PERSONALBOGEN.md).',
  envelope_invalid: 'Ein verschlüsselter Teil des Personalbogens ist beschädigt. Bitte den Betreiber informieren.',
  unknown_key: 'Ein verschlüsselter Teil des Personalbogens gehört zu einem Schlüssel, den der Worker nicht mehr hat.',
  decrypt_failed: 'Ein verschlüsselter Teil des Personalbogens lässt sich mit dem eingestellten Schlüssel nicht öffnen. Bitte den Betreiber informieren; es wird nichts gespeichert.',
};
// Refusals of the RPCs by their hint.
const STAFF_REFUSALS: Record<string, [number, string]> = {
  ai_refused: [403, AI_REFUSED],
  owner_only: [403, 'Endgültig löschen darf nur der Inhaber.'],
  record_not_found: [404, 'Diesen Personalbogen gibt es nicht (mehr). Bitte die Seite neu laden.'],
  invalid_name: [400, 'Bitte Vor- und Nachnamen eingeben (höchstens 100 Zeichen).'],
  invalid_hours: [400, 'Bitte die Wochenstunden zwischen 0 und 99,9 eingeben.'],
  invalid_link: [400, 'Bitte entweder eine E-Mail für die Einladung angeben oder ein vorhandenes Teammitglied wählen.'],
  invitation_invalid: [404, 'Diese Einladung gilt nicht mehr.'],
  already_has_record: [409, 'Für diese Person gibt es schon einen Personalbogen.'],
  member_not_found: [404, 'Dieses Teammitglied gibt es nicht (mehr).'],
  sensitive_deleted: [409, 'Die sensiblen Daten sind gelöscht. Der Personalbogen ist geschlossen.'],
  invalid_start_date: [400, 'Das Eintrittsdatum liegt nach dem Austrittsdatum.'],
  invalid_status: [400, 'Unbekannter Status.'],
  invalid_status_change: [409, 'Das geht in diesem Status nicht: „Geprüft“ erst nach dem Absenden, „Zurückgeben“ nur bei abgegebenen oder geprüften Bögen.'],
  invalid_exit_date: [400, 'Bitte ein Austrittsdatum eingeben, das nicht vor dem Eintrittsdatum liegt.'],
  not_exited: [409, 'Löschen geht erst ab dem Austrittsdatum.'],
  not_due: [409, 'Das Löschen ist noch nicht fällig.'],
  invalid_records: [400, `Bitte 1 bis ${MAX_EXPORT} Personalbögen wählen.`],
  record_exited: [409, 'Der Personalbogen ist nach dem Austritt geschlossen. Änderungen bitte beim Inhaber melden.'],
  invalid_owner_name: [400, 'Bitte den Namen des Inhabers mit höchstens 100 Zeichen eingeben.'],
};

// The record's envelope per section in the RPCs' answer.
const ENVELOPE_KEY: Record<StaffSection, 'employeeCt' | 'employeeSensitiveCt' | 'employmentCt'> = {
  employee: 'employeeCt', employee_sensitive: 'employeeSensitiveCt', employment: 'employmentCt',
};
const ALL_SECTIONS: StaffSection[] = ['employee', 'employee_sensitive', 'employment'];
const EMPLOYEE_SECTIONS: StaffSection[] = ['employee', 'employee_sensitive'];
// The contract needs the address and birth date (employee) and the owner's part (employment), never the short-retention envelope.
const CONTRACT_SECTIONS: StaffSection[] = ['employee', 'employment'];
// Logged with the contract's field names, so the Verlauf shows "Arbeitsvertrag erstellt" (staffUiModel.ts CONTRACT_EVENT_FIELD).
const CONTRACT_LOG_FIELDS = [...CONTRACT_FIELDS, 'contract'];
const CONTROL_CHARS = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]');

type Row = Record<string, unknown> & { id: string; linked?: boolean; status?: string; missingFields?: string[] };
// The plain part of a record as owner/admin see it: an allowlist, so an envelope never leaves the Worker.
const MANAGER_KEYS = ['id', 'firstName', 'lastName', 'status', 'linked', 'userId', 'email', 'invitationId', 'startDate', 'exitDate', 'weeklyHours',
  'ifsgCertificateDate', 'ifsgBriefingDate', 'residenceCopyOnFile', 'missingFields', 'submittedAt', 'checkedAt', 'exportedAt', 'sensitiveDeletedAt',
  'sensitiveDeleteDue', 'deleteDue', 'createdAt', 'updatedAt'];
const SELF_KEYS = ['id', 'firstName', 'lastName', 'status', 'startDate', 'exitDate', 'ifsgCertificateDate', 'submittedAt', 'checkedAt', 'updatedAt'];
const pick = (row: Row, keys: string[]) => Object.fromEntries(keys.filter(k => k in row).map(k => [k, row[k] ?? null]));
const names = (row: Row) => (Array.isArray(row.missingFields) ? row.missingFields.filter((n): n is string => typeof n === 'string') : []);
const employeeMissing = (missing: string[]) => missing.filter(n => EMPLOYEE_WRITABLE.has(n));

// The values of the plain columns, in the field names of the form.
function plainValues(row: Row): StaffValues {
  const out: StaffValues = {};
  for (const field of fieldsOf('plain')) {
    const v = row[field.name];
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') out[field.name] = v;
  }
  return out;
}

const hintOf = (e: unknown) => (e && typeof e === 'object' && typeof (e as { hint?: unknown }).hint === 'string' ? (e as { hint: string }).hint : undefined);
const codeOf = (e: unknown) => (e && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : undefined);
const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function createStaffRoutes(deps: StaffDeps) {
  const { json } = deps;
  const today = () => deps.today?.() ?? todayIso();
  const serviceReady = (env: StaffEnv) => !!env.VITE_SUPABASE_URL && !!env.SUPABASE_SERVICE_ROLE_KEY;
  const aiRefused = () => json({ error: AI_REFUSED, code: 'ai_refused' }, 403, 'forbidden', 'ai_refused');
  const keyFailure = (code: StaffCryptoCode) => json({ error: KEY_MESSAGES[code], code: `staff_${code}` }, 503, 'config_missing', `staff_${code}`);

  // AI first (before the token or the role is even looked at), then the one authorization gate of the admin Worker.
  async function gate(req: Request, env: StaffEnv, roles: string[]): Promise<Access | Response> {
    const peek = await req.clone().json().catch(() => null) as { source?: unknown } | null;
    if (peek && typeof peek === 'object' && peek.source === 'ai') return aiRefused();
    const access = await deps.authorizeTenant(req, env, roles);
    if (access instanceof Response) return access;
    if (access.source === 'ai') return aiRefused();
    if (!serviceReady(env)) return json({ error: 'Serverkonfiguration fehlt.' }, 503, 'config_missing', 'service_role');
    return access;
  }

  async function keyring(env: StaffEnv): Promise<StaffKeyring | Response> {
    try { return await staffKeyring(env.STAFF_DATA_KEY); }
    catch (error) { return keyFailure(error instanceof StaffCryptoError ? error.code : 'key_invalid'); }
  }

  function failure(error: unknown, fallback: string): Response {
    if (error instanceof StaffCryptoError) return keyFailure(error.code);
    const hint = hintOf(error), refusal = hint ? STAFF_REFUSALS[hint] : undefined;
    if (refusal) return json({ error: refusal[1], code: hint }, refusal[0], refusal[0] === 403 ? 'forbidden' : 'invalid_input', hint);
    if (codeOf(error) === '42501') return json({ error: 'Für diesen Betrieb fehlt die Berechtigung.' }, 403, 'forbidden');
    return json({ error: fallback }, 502, 'upstream_error', codeOf(error) ?? 'rpc_failed');
  }

  function rpc<T>(env: StaffEnv, name: string, access: Access, args: Record<string, unknown>): Promise<T> {
    return deps.serviceRpcJson<T>(env, name, { p_actor_user_id: access.userId, p_tenant_id: access.tenantId, ...args, p_source: access.source });
  }

  function recordId(access: Access): string | Response {
    const id = access.body.recordId;
    return typeof id === 'string' && UUID.test(id) ? id.toLowerCase() : json({ error: 'Personalbogen fehlt.', code: 'invalid_input' }, 400, 'invalid_input', 'record');
  }

  function fieldErrors(errors: Record<string, string>) {
    const fields = Object.fromEntries(Object.entries(errors).map(([name, code]) => [name, FIELD_ERRORS[code as keyof typeof FIELD_ERRORS] ?? code]));
    return json({ error: 'Bitte die markierten Felder prüfen.', code: 'invalid_fields', fields }, 400, 'invalid_input', 'invalid_fields');
  }

  // Decrypts the given sections of a row. A section whose key id STAFF_DATA_KEY no longer holds counts as empty
  // ("unknown": a lost key, the values must be entered again); one that does not open with a known key is "broken".
  async function open(ring: StaffKeyring, tenantId: string, row: Row, sections: StaffSection[]) {
    const values: StaffValues = {}, unknown: StaffSection[] = [], broken: StaffSection[] = [];
    const keyIds: Partial<Record<StaffSection, string | null>> = {};
    for (const section of sections) {
      const envelope = row[ENVELOPE_KEY[section]];
      if (typeof envelope !== 'string' || !envelope) continue;
      keyIds[section] = envelopeKeyId(envelope);
      try {
        Object.assign(values, sectionValues(section, await decryptEnvelope(ring, { tenantId, recordId: row.id, section }, envelope)));
      } catch (error) {
        (error instanceof StaffCryptoError && error.code === 'unknown_key' ? unknown : broken).push(section);
      }
    }
    return { values, unknown, broken, keyIds };
  }

  // The envelopes of one save: a section is written when one of its fields changed, or when it was readable but written
  // with an older key (rotation: every save moves it to the current key). null keeps the stored envelope.
  async function seal(ring: StaffKeyring, tenantId: string, id: string, sections: StaffSection[], after: StaffValues, changed: string[],
    opened: { unknown: StaffSection[]; keyIds: Partial<Record<StaffSection, string | null>> }) {
    const out: Partial<Record<StaffSection, string | null>> = {};
    for (const section of sections) {
      const touched = changed.some(name => FIELD_BY_NAME.get(name)?.store === section);
      const stale = section in opened.keyIds && !opened.unknown.includes(section) && opened.keyIds[section] !== ring.current.id;
      if (!touched && !stale) { out[section] = null; continue; }
      const values: StaffValues = {};
      for (const field of fieldsOf(section)) {
        const v = after[field.name];
        if (v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)) values[field.name] = v;
      }
      out[section] = await encryptEnvelope(ring, { tenantId, recordId: id, section }, values);
    }
    return out;
  }

  const changedNames = (before: StaffValues, values: StaffValues) => Object.keys(values).filter(name => !same(before[name], values[name]));
  const decryptRefused = () => keyFailure('decrypt_failed');

  // ---------------------------------------------------------------------------------------------
  // Owner/admin
  // ---------------------------------------------------------------------------------------------
  async function list(req: Request, env: StaffEnv): Promise<Response> {
    const access = await gate(req, env, MANAGERS);
    if (access instanceof Response) return access;
    try {
      const rows = await rpc<Row[]>(env, 'list_staff_records_v1', access, {});
      return json({ records: (Array.isArray(rows) ? rows : []).map(row => pick(row, MANAGER_KEYS)) });
    } catch (error) { return failure(error, 'Die Personalliste konnte nicht geladen werden.'); }
  }

  async function create(req: Request, env: StaffEnv): Promise<Response> {
    const access = await gate(req, env, MANAGERS);
    if (access instanceof Response) return access;
    const body = access.body;
    const checked = checkFields(body.fields, EMPLOYER_WRITABLE, today());
    if ('errors' in checked) return fieldErrors(checked.errors);
    const values = checked.values;
    if (typeof values.firstName !== 'string' || typeof values.lastName !== 'string') {
      return fieldErrors({ ...(typeof values.firstName === 'string' ? {} : { firstName: 'required' }), ...(typeof values.lastName === 'string' ? {} : { lastName: 'required' }) });
    }
    const email = typeof body.email === 'string' && body.email.trim() ? body.email : null;
    const userId = typeof body.userId === 'string' && body.userId ? body.userId : null;
    if (email && userId) return failure({ hint: 'invalid_link' }, '');
    if (userId && !UUID.test(userId)) return failure({ hint: 'member_not_found' }, '');
    const employment = Object.keys(values).filter(name => FIELD_BY_NAME.get(name)?.store === 'employment');
    let ring: StaffKeyring | null = null;
    if (employment.length) {
      const r = await keyring(env);
      if (r instanceof Response) return r;
      ring = r;
    }

    let invite: StaffInvitation | null = null;
    if (email) {
      const opened = await deps.invite(req, env, access, email, body.role ?? 'cashier');
      if (opened instanceof Response) return opened;
      invite = opened;
    }
    let created: Row;
    try {
      created = await rpc<Row>(env, 'create_staff_record_v1', access, {
        p_first_name: values.firstName, p_last_name: values.lastName, p_invitation_id: invite?.invitation.id ?? null, p_user_id: userId,
        p_start_date: values.startDate ?? null, p_weekly_hours: values.weeklyHours ?? null,
      });
    } catch (error) {
      if (invite) await deps.revokeInvitation(env, access, invite.invitation.id).catch(() => undefined);
      return failure(error, 'Der Personalbogen konnte nicht angelegt werden.');
    }

    // The owner's part and the first missing-field list (everything the employee still has to enter).
    let record: Row = created, saved = true;
    try {
      const sealed = ring ? await seal(ring, access.tenantId, created.id, ['employment'], values, employment, { unknown: [], keyIds: {} }) : { employment: null };
      const save = () => rpc<Row>(env, 'save_staff_record_employment_v1', access, {
        p_record_id: created.id, p_first_name: values.firstName, p_last_name: values.lastName, p_start_date: values.startDate ?? null,
        p_weekly_hours: values.weeklyHours ?? null, p_ifsg_briefing_date: values.ifsgBriefingDate ?? null,
        p_residence_copy_on_file: values.residenceCopyOnFile ?? false, p_employment_ct: sealed.employment ?? null,
        p_missing_fields: missingFields({ ...plainValues(created), ...values }),
        p_fields: Object.keys(values).filter(name => !['firstName', 'lastName', 'startDate', 'weeklyHours'].includes(name)),
      });
      record = await save().catch(() => save());
    } catch { saved = false; }
    const sent = invite ? await invite.send() : null;
    const answer = { record: pick(record, MANAGER_KEYS), invitation: invite?.invitation ?? null, sent: sent === null ? null : sent === 'sent' };
    if (!saved) {
      return json({ ...answer, error: 'Der Personalbogen ist angelegt, aber die Angaben zur Beschäftigung konnten nicht gespeichert werden. Bitte im Bogen erneut speichern.' },
        502, 'upstream_error', 'employment_not_saved');
    }
    if (sent !== null && sent !== 'sent') {
      return json({ ...answer, error: 'Der Personalbogen und die Einladung sind gespeichert, aber die E-Mail konnte nicht verschickt werden. Bitte unter Team erneut senden.' },
        502, 'upstream_error', sent);
    }
    return json(answer);
  }

  async function get(req: Request, env: StaffEnv): Promise<Response> {
    const access = await gate(req, env, MANAGERS);
    if (access instanceof Response) return access;
    const id = recordId(access);
    if (id instanceof Response) return id;
    const ring = await keyring(env);
    if (ring instanceof Response) return ring;
    try {
      const row = await rpc<Row>(env, 'staff_record_for_manager_v1', access, { p_record_id: id, p_fields: ALL_FIELD_NAMES });
      const opened = await open(ring, access.tenantId, row, ALL_SECTIONS);
      return json({ record: pick(row, MANAGER_KEYS), values: { ...plainValues(row), ...opened.values }, unreadable: [...opened.unknown, ...opened.broken] });
    } catch (error) { return failure(error, 'Der Personalbogen konnte nicht geladen werden.'); }
  }

  async function events(req: Request, env: StaffEnv): Promise<Response> {
    const access = await gate(req, env, MANAGERS);
    if (access instanceof Response) return access;
    const id = recordId(access);
    if (id instanceof Response) return id;
    try { return json({ events: await rpc<unknown[]>(env, 'staff_record_events_v1', access, { p_record_id: id }) }); }
    catch (error) { return failure(error, 'Der Verlauf konnte nicht geladen werden.'); }
  }

  // The owner's part. The record is read first (logged as viewed without field names: nothing is shown) to keep what
  // the request does not change and to recompute the missing fields; the answer carries the plain part only.
  async function saveEmployment(req: Request, env: StaffEnv): Promise<Response> {
    const access = await gate(req, env, MANAGERS);
    if (access instanceof Response) return access;
    const id = recordId(access);
    if (id instanceof Response) return id;
    const checked = checkFields(access.body.fields, EMPLOYER_WRITABLE, today());
    if ('errors' in checked) return fieldErrors(checked.errors);
    const ring = await keyring(env);
    if (ring instanceof Response) return ring;
    try {
      const row = await rpc<Row>(env, 'staff_record_for_manager_v1', access, { p_record_id: id, p_fields: [] });
      const opened = await open(ring, access.tenantId, row, ALL_SECTIONS);
      if (opened.broken.length) return decryptRefused();
      const before = { ...plainValues(row), ...opened.values }, after = { ...before, ...checked.values };
      const changed = changedNames(before, checked.values);
      const sealed = await seal(ring, access.tenantId, row.id, ['employment'], after, changed, opened);
      const saved = await rpc<Row>(env, 'save_staff_record_employment_v1', access, {
        p_record_id: row.id, p_first_name: after.firstName, p_last_name: after.lastName, p_start_date: after.startDate ?? null,
        p_weekly_hours: after.weeklyHours ?? null, p_ifsg_briefing_date: after.ifsgBriefingDate ?? null,
        p_residence_copy_on_file: after.residenceCopyOnFile ?? false, p_employment_ct: sealed.employment ?? null,
        p_missing_fields: missingFields(after), p_fields: changed,
      });
      return json({ record: pick(saved, MANAGER_KEYS) });
    } catch (error) { return failure(error, 'Der Personalbogen konnte nicht gespeichert werden.'); }
  }

  function simple(rpcName: string, extra: (access: Access) => Record<string, unknown> | Response, fallback: string) {
    return async (req: Request, env: StaffEnv): Promise<Response> => {
      const access = await gate(req, env, MANAGERS);
      if (access instanceof Response) return access;
      const id = recordId(access);
      if (id instanceof Response) return id;
      const args = extra(access);
      if (args instanceof Response) return args;
      try {
        const result = await rpc<Row>(env, rpcName, access, { p_record_id: id, ...args });
        return json(result && result.deleted === true ? { id: result.id, deleted: true } : { record: pick(result, MANAGER_KEYS) });
      } catch (error) { return failure(error, fallback); }
    };
  }

  const exitDate = (access: Access) => {
    const date = access.body.exitDate;
    return typeof date === 'string' && validDate(date) ? { p_exit_date: date }
      : json({ error: STAFF_REFUSALS.invalid_exit_date[1], code: 'invalid_exit_date' }, 400, 'invalid_input', 'invalid_exit_date');
  };

  async function exportCsv(req: Request, env: StaffEnv): Promise<Response> {
    const access = await gate(req, env, MANAGERS);
    if (access instanceof Response) return access;
    const ids = access.body.recordIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > MAX_EXPORT || !ids.every(id => typeof id === 'string' && UUID.test(id))) {
      return failure({ hint: 'invalid_records' }, '');
    }
    const ring = await keyring(env);
    if (ring instanceof Response) return ring;
    let rows: Row[];
    try {
      rows = await rpc<Row[]>(env, 'export_staff_records_v1', access, { p_record_ids: [...new Set(ids.map(id => (id as string).toLowerCase()))], p_fields: CSV_FIELD_NAMES });
    } catch (error) { return failure(error, 'Der Export konnte nicht erstellt werden.'); }
    const lines: StaffCsvRow[] = [];
    for (const row of Array.isArray(rows) ? rows : []) {
      const opened = await open(ring, access.tenantId, row, ALL_SECTIONS);
      if (opened.broken.length) return decryptRefused();
      const values = { ...plainValues(row), ...opened.values };
      lines.push({ values, status: String(row.status ?? ''), exitDate: typeof row.exitDate === 'string' ? row.exitDate : null,
        email: typeof row.email === 'string' ? row.email : null, missing: missingFields(values) });
    }
    return new Response(staffCsv(lines), {
      headers: {
        'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="personalbogen-${today()}.csv"`,
        'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
      },
    });
  }

  // The employment contract: only the values it prints, decrypted here and logged as a view by the same RPC as /get;
  // then the employer's details of the restaurant. The browser builds and prints the document; nothing is stored.
  async function contract(req: Request, env: StaffEnv): Promise<Response> {
    const access = await gate(req, env, MANAGERS);
    if (access instanceof Response) return access;
    const id = recordId(access);
    if (id instanceof Response) return id;
    const ring = await keyring(env);
    if (ring instanceof Response) return ring;
    try {
      const row = await rpc<Row>(env, 'staff_record_for_manager_v1', access, { p_record_id: id, p_fields: CONTRACT_LOG_FIELDS });
      const opened = await open(ring, access.tenantId, row, CONTRACT_SECTIONS);
      const all = { ...plainValues(row), ...opened.values };
      const values = Object.fromEntries(CONTRACT_FIELDS.filter(name => name in all).map(name => [name, all[name]]));
      const employer = toEmployer(await rpc<unknown>(env, 'staff_employer_v1', access, {}));
      return json({ record: pick(row, MANAGER_KEYS), values, employer, unreadable: [...opened.unknown, ...opened.broken] });
    } catch (error) { return failure(error, 'Der Arbeitsvertrag konnte nicht erstellt werden.'); }
  }

  async function saveEmployer(req: Request, env: StaffEnv): Promise<Response> {
    const access = await gate(req, env, MANAGERS);
    if (access instanceof Response) return access;
    const raw = access.body.ownerName;
    const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : raw === null || raw === undefined ? '' : null;
    if (name === null || name.length > 100 || CONTROL_CHARS.test(name)) return failure({ hint: 'invalid_owner_name' }, '');
    try { return json({ employer: toEmployer(await rpc<unknown>(env, 'save_staff_employer_v1', access, { p_owner_name: name || null })) }); }
    catch (error) { return failure(error, 'Der Name des Inhabers konnte nicht gespeichert werden.'); }
  }

  // ---------------------------------------------------------------------------------------------
  // The employee: only the record linked to the signed-in account
  // ---------------------------------------------------------------------------------------------
  const selfAnswer = (row: Row, values: StaffValues, missing: string[], unreadable: StaffSection[]) =>
    ({ linked: true, record: pick(row, SELF_KEYS), values: employeeView(values), missingFields: employeeMissing(missing), unreadable });

  // The navigation and the start page on every app start (and switch of restaurant or role): linked and the status only.
  // Needs no key and reads no envelope, so the access log gets no 'viewed' row for a form nobody opened.
  async function mineStatus(req: Request, env: StaffEnv): Promise<Response> {
    const access = await gate(req, env, EVERY_ROLE);
    if (access instanceof Response) return access;
    try {
      const row = await rpc<Row>(env, 'staff_record_status_for_self_v1', access, {});
      return json(row && row.linked === true && typeof row.status === 'string' ? { linked: true, status: row.status } : { linked: false });
    } catch (error) { return failure(error, 'Dein Personalbogen konnte nicht geladen werden.'); }
  }

  async function mine(req: Request, env: StaffEnv): Promise<Response> {
    const access = await gate(req, env, EVERY_ROLE);
    if (access instanceof Response) return access;
    const ring = await keyring(env);
    if (ring instanceof Response) return ring;
    try {
      const row = await rpc<Row>(env, 'staff_record_for_self_v1', access, { p_fields: EMPLOYEE_VISIBLE });
      if (!row || row.linked !== true) return json({ linked: false });
      const opened = await open(ring, access.tenantId, row, EMPLOYEE_SECTIONS);
      return json(selfAnswer(row, { ...plainValues(row), ...opened.values }, names(row), [...opened.unknown, ...opened.broken]));
    } catch (error) { return failure(error, 'Dein Personalbogen konnte nicht geladen werden.'); }
  }

  // Draft or submit. The record is read first to keep what the request does not change (the employee sees Steuer-ID,
  // SV-Nummer and IBAN only masked, so he never sends them back) and to recompute the missing fields; the read is
  // logged as viewed with the fields the answer shows (masked).
  async function saveSelf(req: Request, env: StaffEnv): Promise<Response> {
    const access = await gate(req, env, EVERY_ROLE);
    if (access instanceof Response) return access;
    const checked = checkFields(access.body.fields, EMPLOYEE_WRITABLE, today());
    if ('errors' in checked) return fieldErrors(checked.errors);
    const ring = await keyring(env);
    if (ring instanceof Response) return ring;
    try {
      const row = await rpc<Row>(env, 'staff_record_for_self_v1', access, { p_fields: EMPLOYEE_VISIBLE });
      if (!row || row.linked !== true) return json({ error: 'Für dein Konto gibt es keinen Personalbogen.', code: 'not_linked' }, 404, 'invalid_input', 'not_linked');
      if (row.status === 'exited') return failure({ hint: 'record_exited' }, '');
      const opened = await open(ring, access.tenantId, row, EMPLOYEE_SECTIONS);
      if (opened.broken.length) return decryptRefused();
      const before = { ...plainValues(row), ...opened.values }, after = { ...before, ...checked.values };
      const changed = changedNames(before, checked.values);
      const sealed = await seal(ring, access.tenantId, row.id, EMPLOYEE_SECTIONS, after, changed, opened);
      // The owner's envelope is not read here: its missing names are kept from the stored list.
      const missing = missingFields(after, ['employment'], names(row));
      const saved = await rpc<Row>(env, 'save_staff_record_self_v1', access, {
        p_first_name: after.firstName, p_last_name: after.lastName, p_employee_ct: sealed.employee ?? null,
        p_employee_sensitive_ct: sealed.employee_sensitive ?? null, p_ifsg_certificate_date: after.ifsgCertificateDate ?? null,
        p_missing_fields: missing, p_fields: changed, p_submit: access.body.submit === true,
      });
      return json(selfAnswer(saved, after, missing, opened.unknown));
    } catch (error) { return failure(error, 'Dein Personalbogen konnte nicht gespeichert werden.'); }
  }

  const routes: Record<StaffPath, (req: Request, env: StaffEnv) => Promise<Response>> = {
    '/api/staff/list': list,
    '/api/staff/create': create,
    '/api/staff/get': get,
    '/api/staff/events': events,
    '/api/staff/mine-status': mineStatus,
    '/api/staff/mine': mine,
    '/api/staff/save-self': saveSelf,
    '/api/staff/save-employment': saveEmployment,
    '/api/staff/check': simple('set_staff_record_status_v1', () => ({ p_status: 'checked' }), 'Der Status konnte nicht geändert werden.'),
    '/api/staff/reopen': simple('set_staff_record_status_v1', () => ({ p_status: 'in_progress' }), 'Der Status konnte nicht geändert werden.'),
    '/api/staff/exit': simple('staff_record_exit_v1', exitDate, 'Das Austrittsdatum konnte nicht gespeichert werden.'),
    '/api/staff/delete-sensitive': simple('delete_staff_record_sensitive_v1', () => ({}), 'Die sensiblen Daten konnten nicht gelöscht werden.'),
    '/api/staff/delete': simple('delete_staff_record_v1', () => ({}), 'Der Personalbogen konnte nicht gelöscht werden.'),
    '/api/staff/export': exportCsv,
    '/api/staff/contract': contract,
    '/api/staff/save-employer': saveEmployer,
  };
  return routes;
}
