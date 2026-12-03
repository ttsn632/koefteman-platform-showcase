// The Personalbogen in the admin UI (docs/PERSONALBOGEN.md, plan PR 3): the sections of the form, how a value is shown
// and typed, which fields a save sends, the due dates of the deletion, the lines of the Verlauf and the calls to the
// admin Worker (/api/staff/*, staffApi.ts). Pure apart from the calls; the field list itself, its checks and the masking
// are staffModel.ts, the same module the Worker uses. Every call goes with source 'admin_ui'; the Worker and the RPCs
// check the caller again and refuse 'ai' (Usta never gets access, owner decision 3).
import { FIELD_BY_NAME, FREE_MOVEMENT, STAFF_FIELDS, todayIso, type StaffField, type StaffValue, type StaffValues } from './staffModel';
import { ROLE_LABELS, isRole } from './roleModel';

export type StaffStatus = 'invited' | 'in_progress' | 'submitted' | 'checked' | 'exited';
// The plain part of a record as the list and the detail get it (MANAGER_KEYS of staffApi.ts).
export type StaffRecord = {
  id: string; firstName: string; lastName: string; status: StaffStatus; linked: boolean; userId: string | null; email: string | null;
  invitationId: string | null; startDate: string | null; exitDate: string | null; weeklyHours: number | null; missingFields: string[];
  submittedAt: string | null; checkedAt: string | null; exportedAt: string | null; sensitiveDeletedAt: string | null;
  sensitiveDeleteDue: string | null; deleteDue: string | null; createdAt: string | null; updatedAt: string | null;
};
// The employee's own record (SELF_KEYS) with his values as the Worker shows them to him (Steuer-ID, SV-Nummer and IBAN
// masked) and the names of his own missing fields.
export type OwnStaffRecord = {
  record: Pick<StaffRecord, 'id' | 'firstName' | 'lastName' | 'status' | 'startDate' | 'exitDate' | 'submittedAt' | 'checkedAt' | 'updatedAt'>;
  values: StaffValues; missingFields: string[]; unreadable: string[];
};
// What the app keeps of the own record for the navigation and the start page (POST /api/staff/mine-status): the status
// only, never a value. The values are loaded by "Mein Personalbogen" itself when it opens (POST /api/staff/mine).
export type OwnStaffStatus = { status: StaffStatus };
export type StaffEvent = { id: string; action: string; fields: string[]; actorEmail: string | null; actorRole: string | null; createdAt: string };

export const STATUS_LABELS: Record<StaffStatus, string> = {
  invited: 'Eingeladen', in_progress: 'In Bearbeitung', submitted: 'Abgegeben', checked: 'Geprüft', exited: 'Ausgetreten',
};
export const STATUS_TONES: Record<StaffStatus, 'neutral' | 'warn' | 'confirmed' | 'ok'> = {
  invited: 'neutral', in_progress: 'warn', submitted: 'confirmed', checked: 'ok', exited: 'neutral',
};
const STATUSES = Object.keys(STATUS_LABELS) as StaffStatus[];
export const isStaffStatus = (v: unknown): v is StaffStatus => typeof v === 'string' && (STATUSES as string[]).includes(v);
// The employee still has to fill in his form: his start page is "Mein Personalbogen" until he sends it.
export const formOpen = (status: StaffStatus | null | undefined) => status === 'invited' || status === 'in_progress';

// The sections of the form (plan section 1), in the order of STAFF_FIELDS. Aufenthalt only applies to a nationality
// outside the EU, the EEA and Switzerland.
export type StaffSectionId = 'person' | 'tax' | 'social' | 'bank' | 'residence' | 'education' | 'ifsg' | 'employment';
export const STAFF_SECTIONS: readonly { id: StaffSectionId; title: string; fields: readonly string[]; hint?: string }[] = [
  { id: 'person', title: 'Person', fields: ['lastName', 'firstName', 'birthName', 'birthDate', 'birthPlace', 'birthCountry', 'sex', 'nationality', 'street', 'postalCode', 'city', 'phone', 'emergencyName', 'emergencyPhone'],
    hint: 'Geschlecht wie im Sozialversicherungsausweis. Der Notfallkontakt ist freiwillig.' },
  { id: 'tax', title: 'Steuer', fields: ['taxId', 'taxClass', 'childAllowance', 'mainEmployer', 'churchTax'],
    hint: 'Die Steuer-ID steht auf dem Steuerbescheid oder der Lohnsteuerbescheinigung. Die Angabe zur Kirchensteuer ist freiwillig; das Finanzamt meldet sie dem Steuerberater ohnehin.' },
  { id: 'social', title: 'Sozialversicherung', fields: ['svNumber', 'healthInsurer', 'healthInsuranceType', 'childrenCount', 'childrenBirthDates', 'otherEmployment'],
    hint: 'Kinder: nur Kinder unter 25 Jahren (für die Pflegeversicherung).' },
  { id: 'bank', title: 'Bankverbindung', fields: ['iban', 'accountHolder'] },
  { id: 'residence', title: 'Aufenthalt', fields: ['residenceType', 'residenceValidUntil', 'workPermitted', 'residenceCopyOnFile'],
    hint: 'Nur bei einer Staatsangehörigkeit außerhalb von EU, EWR und Schweiz.' },
  { id: 'education', title: 'Ausbildung', fields: ['schoolEducation', 'vocationalEducation'] },
  { id: 'ifsg', title: 'Infektionsschutz', fields: ['ifsgCertificateDate', 'ifsgBriefingDate'],
    hint: 'Die Bescheinigung vom Gesundheitsamt („Rote Karte“) darf bei Arbeitsbeginn nicht älter als 3 Monate sein.' },
  { id: 'employment', title: 'Beschäftigung', fields: ['startDate', 'fixedTermUntil', 'probationMonths', 'jobTitle', 'employmentType', 'weeklyHours', 'workDaysPerWeek', 'workplace', 'payType', 'payAmount', 'vacationDays',
    'weekendWork', 'holidayWork', 'lateShiftUntil'] },
];

const field = (name: string) => FIELD_BY_NAME.get(name)!;
export const EMPLOYEE_FIELDS = STAFF_FIELDS.filter(f => f.who === 'employee').map(f => f.name);
// What the owner/admin enters (the Worker's EMPLOYER_WRITABLE): his own fields and the names.
export const EMPLOYER_FIELDS = ['firstName', 'lastName', ...STAFF_FIELDS.filter(f => f.who === 'employer').map(f => f.name)];
export const fieldLabel = (name: string) => FIELD_BY_NAME.get(name)?.label ?? name;
export const isMasked = (name: string) => FIELD_BY_NAME.get(name)?.masked === true;

// A nationality outside the EU, the EEA and Switzerland: the residence title is needed.
export const needsResidence = (nationality: unknown) => typeof nationality === 'string' && /^[A-Z]{2}$/.test(nationality) && !FREE_MOVEMENT.has(nationality);
export function sectionShown(id: StaffSectionId, nationality: unknown) {
  return id !== 'residence' || needsResidence(nationality);
}

// The titles of the sections on the employee's form with a field in one of the given stores (an unreadable envelope).
export function sectionsOfStores(stores: readonly string[], nationality: unknown): string[] {
  return STAFF_SECTIONS.filter(s => sectionShown(s.id, nationality)
    && s.fields.some(name => { const f = FIELD_BY_NAME.get(name); return f?.who === 'employee' && stores.includes(f.store); }))
    .map(s => s.title);
}

// ---------------------------------------------------------------------------------------------
// Countries (ISO 3166-1 alpha-2, plus XK Kosovo), named in German by the browser; Deutschland first.
// ---------------------------------------------------------------------------------------------
const CODES = ('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM '
  + 'CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN '
  + 'HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN '
  + 'MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE '
  + 'SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT '
  + 'ZA ZM ZW').split(' ');
let regionNames: Intl.DisplayNames | null | undefined;
export function countryName(code: string): string {
  if (regionNames === undefined) { try { regionNames = new Intl.DisplayNames(['de'], { type: 'region' }); } catch { regionNames = null; } }
  if (code === 'XK') return 'Kosovo';
  try { return regionNames?.of(code) ?? code; } catch { return code; }
}
let countries: { code: string; name: string }[] | null = null;
export function countryOptions() {
  if (!countries) {
    const all = CODES.map(code => ({ code, name: countryName(code) })).sort((a, b) => a.name.localeCompare(b.name, 'de'));
    countries = [...all.filter(c => c.code === 'DE'), ...all.filter(c => c.code !== 'DE')];
  }
  return countries;
}

// ---------------------------------------------------------------------------------------------
// Display (owner/admin detail, print view)
// ---------------------------------------------------------------------------------------------
export const germanDate = (v: string | null | undefined) => (v && /^\d{4}-\d{2}-\d{2}/.test(v) ? `${v.slice(8, 10)}.${v.slice(5, 7)}.${v.slice(0, 4)}` : v ?? '');
// A timestamp (submittedAt, checkedAt) as its calendar day in Berlin.
export const germanDay = (v: string | null | undefined) => (v && !Number.isNaN(Date.parse(v)) ? germanDate(todayIso(new Date(v))) : germanDate(v));
const empty = (v: StaffValue | undefined) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

export function displayValue(name: string, value: StaffValue | undefined): string {
  const f = FIELD_BY_NAME.get(name);
  if (!f || empty(value)) return '';
  switch (f.kind) {
    case 'bool': return value ? 'ja' : 'nein';
    case 'date': return germanDate(String(value));
    case 'dates': return (value as string[]).map(germanDate).join(', ');
    case 'enum': return f.options?.[String(value)] ?? String(value);
    case 'country': return countryName(String(value));
    case 'number': return `${String(value).replace('.', ',')}${name === 'payAmount' ? ' €' : ''}`;
    default: return String(value);
  }
}

export const missingLabels = (names: readonly string[]) => names.map(fieldLabel);
export const missingText = (names: readonly string[]) => (names.length === 0 ? 'Vollständig' : names.length === 1 ? '1 Angabe fehlt' : `${names.length} Angaben fehlen`);

// ---------------------------------------------------------------------------------------------
// Form: what an input shows and what a save sends
// ---------------------------------------------------------------------------------------------
// One input's state: text for nearly every field, the list of dates for the children, a checkbox for the owner's
// plain yes/no fields ("Kopie Aufenthaltstitel liegt vor"); yes/no of the employee is a select ('', 'true', 'false').
export type StaffInput = string | string[] | boolean;
export type StaffDraft = Record<string, StaffInput>;
const checkbox = (f: StaffField) => f.kind === 'bool' && f.store === 'plain';

// The inputs of a form from stored values. A masked field (Steuer-ID, SV-Nummer, IBAN on the employee's own form)
// starts empty: its value comes back from the Worker only as the last 4 characters, which are never sent back.
export function draftOf(names: readonly string[], values: StaffValues, { masked = false }: { masked?: boolean } = {}): StaffDraft {
  const out: StaffDraft = {};
  for (const name of names) {
    const f = field(name), v = values[name];
    if (checkbox(f)) out[name] = v === true;
    else if (f.kind === 'dates') out[name] = Array.isArray(v) ? [...v] : [];
    else if (masked && f.masked) out[name] = '';
    else if (empty(v)) out[name] = '';
    else if (f.kind === 'bool') out[name] = v ? 'true' : 'false';
    else if (f.kind === 'number') out[name] = String(v).replace('.', ',');
    else out[name] = String(v);
  }
  return out;
}

// How many date inputs the children get: the typed count, 0 to 20.
export function childrenOf(draft: StaffDraft) {
  const n = Number(String(draft.childrenCount ?? '').trim().replace(',', '.'));
  return Number.isInteger(n) && n > 0 ? Math.min(n, 20) : 0;
}

function inputValue(f: StaffField, input: StaffInput, draft: StaffDraft): unknown {
  if (checkbox(f)) return input === true;
  if (f.kind === 'dates') return (Array.isArray(input) ? input : []).slice(0, childrenOf(draft)).filter(Boolean);
  const text = typeof input === 'string' ? input.trim() : '';
  if (!text) return null;
  if (f.kind === 'bool') return text === 'true';
  return text;
}

// The fields a save sends: only what changed against the form as it was opened, so the Worker keeps everything else.
// A masked field is sent only when something new was typed into it (an empty one keeps the stored value).
export function changedFields(names: readonly string[], opened: StaffDraft, draft: StaffDraft): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const name of names) {
    const f = field(name);
    const before = inputValue(f, opened[name] ?? '', opened), after = inputValue(f, draft[name] ?? '', draft);
    if (f.masked && after === null) continue;
    if (JSON.stringify(before) !== JSON.stringify(after)) out[name] = after;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Austritt and deletion (owner decision 4; the Worker and the RPCs check the dates again)
// ---------------------------------------------------------------------------------------------
export function deletionState(record: Pick<StaffRecord, 'status' | 'exitDate' | 'sensitiveDeleteDue' | 'sensitiveDeletedAt' | 'deleteDue'>, today = todayIso()) {
  const sensitiveDue = record.status === 'exited' && !record.sensitiveDeletedAt && !!record.sensitiveDeleteDue && record.sensitiveDeleteDue <= today;
  const finalDue = !!record.deleteDue && record.deleteDue <= today;
  // "Endgültig löschen" any time while nothing was entered yet (still eingeladen), otherwise from delete_due on.
  return { sensitiveDue, finalDue, canDelete: record.status === 'invited' || finalDue, due: sensitiveDue || finalDue };
}

// ---------------------------------------------------------------------------------------------
// Verlauf (staff_record_events: who, when, which action, which field names; never values)
// ---------------------------------------------------------------------------------------------
const ACTIONS: Record<string, string> = {
  created: 'Angelegt', viewed: 'Angesehen', events_viewed: 'Verlauf angesehen', edited: 'Geändert', submitted: 'Abgeschickt', checked: 'Geprüft',
  exported: 'Exportiert', exited: 'Austritt eingetragen', sensitive_deleted: 'Sensible Daten gelöscht', deleted: 'Gelöscht',
};
const COLUMN_LABELS: Record<string, string> = {
  exit_date: 'Austrittsdatum', status: 'Status', employee_sensitive_ct: 'Bank, Aufenthalt, Kirchensteuer, Kinder, Notfallkontakt',
  residence_copy_on_file: 'Kopie Aufenthaltstitel liegt vor', email: 'E-Mail', missingFields: 'Fehlende Angaben', exitDate: 'Austrittsdatum',
};
// The view for the employment contract (POST /api/staff/contract) is a 'viewed' row whose field names carry the marker
// CONTRACT_EVENT_FIELD next to the contract's fields.
export const CONTRACT_EVENT_FIELD = 'contract';
export function eventLine(event: StaffEvent) {
  const who = [event.actorEmail ?? 'Unbekannt', isRole(event.actorRole) ? ROLE_LABELS[event.actorRole] : ''].filter(Boolean).join(' · ');
  const labels = event.fields.map(name => COLUMN_LABELS[name] ?? FIELD_BY_NAME.get(name)?.label ?? null).filter((l): l is string => !!l);
  const fields = labels.length > 6 ? `${labels.length} Angaben` : labels.join(', ');
  const contract = event.action === 'viewed' && event.fields.includes(CONTRACT_EVENT_FIELD);
  return { what: contract ? 'Arbeitsvertrag erstellt' : ACTIONS[event.action] ?? event.action, fields, who, at: new Date(event.createdAt).toLocaleString('de-DE') };
}

// ---------------------------------------------------------------------------------------------
// Answers of the Worker
// ---------------------------------------------------------------------------------------------
const str = (v: unknown) => (typeof v === 'string' ? v : null);
export function toRecord(raw: unknown): StaffRecord | null {
  const r = raw as Record<string, unknown> | null;
  if (!r || typeof r.id !== 'string' || !isStaffStatus(r.status)) return null;
  return {
    id: r.id, firstName: str(r.firstName) ?? '', lastName: str(r.lastName) ?? '', status: r.status, linked: r.linked === true, userId: str(r.userId),
    email: str(r.email), invitationId: str(r.invitationId), startDate: str(r.startDate), exitDate: str(r.exitDate),
    weeklyHours: typeof r.weeklyHours === 'number' ? r.weeklyHours : typeof r.weeklyHours === 'string' ? Number(r.weeklyHours) : null,
    missingFields: Array.isArray(r.missingFields) ? r.missingFields.filter((n): n is string => typeof n === 'string') : [],
    submittedAt: str(r.submittedAt), checkedAt: str(r.checkedAt), exportedAt: str(r.exportedAt), sensitiveDeletedAt: str(r.sensitiveDeletedAt),
    sensitiveDeleteDue: str(r.sensitiveDeleteDue), deleteDue: str(r.deleteDue), createdAt: str(r.createdAt), updatedAt: str(r.updatedAt),
  };
}
export const sortRecords = (list: StaffRecord[]) => [...list].sort((a, b) => a.lastName.localeCompare(b.lastName, 'de') || a.firstName.localeCompare(b.firstName, 'de'));
export const fullName = (r: Pick<StaffRecord, 'firstName' | 'lastName'>) => `${r.firstName} ${r.lastName}`.trim();
export function filterRecords(list: StaffRecord[], query: string) {
  const q = query.trim().toLocaleLowerCase('de-DE');
  return q ? list.filter(r => `${r.firstName} ${r.lastName} ${r.email ?? ''}`.toLocaleLowerCase('de-DE').includes(q)) : list;
}

export function toOwnStatus(raw: unknown): OwnStaffStatus | null {
  const r = raw as Record<string, unknown> | null;
  return r && r.linked === true && isStaffStatus(r.status) ? { status: r.status } : null;
}

export function toOwn(raw: unknown): OwnStaffRecord | null {
  const r = raw as Record<string, unknown> | null;
  const rec = r?.record as Record<string, unknown> | undefined;
  if (!r || r.linked !== true || !rec || typeof rec.id !== 'string' || !isStaffStatus(rec.status)) return null;
  const values: StaffValues = {};
  const v = (r.values ?? {}) as Record<string, unknown>;
  for (const name of Object.keys(v)) if (FIELD_BY_NAME.has(name)) values[name] = v[name] as StaffValue;
  const names = (x: unknown) => (Array.isArray(x) ? x.filter((n): n is string => typeof n === 'string') : []);
  return {
    record: { id: rec.id, firstName: str(rec.firstName) ?? '', lastName: str(rec.lastName) ?? '', status: rec.status, startDate: str(rec.startDate),
      exitDate: str(rec.exitDate), submittedAt: str(rec.submittedAt), checkedAt: str(rec.checkedAt), updatedAt: str(rec.updatedAt) },
    values, missingFields: names(r.missingFields), unreadable: names(r.unreadable),
  };
}

// ---------------------------------------------------------------------------------------------
// Calls to the admin Worker
// ---------------------------------------------------------------------------------------------
export type StaffAnswer = { ok: boolean; status: number; data: Record<string, any>; error: string; fields: Record<string, string> };
const NETWORK = 'Keine Verbindung. Bitte erneut versuchen.';
type AuthDb = { auth: { getSession(): PromiseLike<{ data: { session: { access_token?: string } | null } }> } };

async function token(db: AuthDb) {
  try { return (await db.auth.getSession()).data.session?.access_token ?? null; } catch { return null; }
}

async function request(db: AuthDb, path: string, tenantId: string, body: Record<string, unknown>) {
  const bearer = await token(db);
  if (!bearer) return null;
  return fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
    body: JSON.stringify({ ...body, tenantId, source: 'admin_ui' }) });
}

export async function staffCall(db: AuthDb, path: string, tenantId: string, body: Record<string, unknown> = {}): Promise<StaffAnswer> {
  try {
    const res = await request(db, path, tenantId, body);
    if (!res) return { ok: false, status: 401, data: {}, error: 'Bitte melde dich erneut an.', fields: {} };
    const data = await res.json().catch(() => ({})) as Record<string, any>;
    const fields = data && typeof data.fields === 'object' && data.fields ? data.fields as Record<string, string> : {};
    return { ok: res.ok, status: res.status, data: data ?? {}, error: res.ok ? '' : typeof data?.error === 'string' ? data.error : NETWORK, fields };
  } catch {
    return { ok: false, status: 0, data: {}, error: NETWORK, fields: {} };
  }
}

// The navigation and the start page on every app start (and switch of restaurant or role): only whether the account has
// its own record and its status (POST /api/staff/mine-status). Nothing is decrypted and the Verlauf gets no 'viewed' row;
// the values are loaded by MyStaffForm when the page is opened. null without a record or when the call fails.
export async function loadOwnStaffStatus(db: AuthDb, tenantId: string): Promise<OwnStaffStatus | null> {
  const answer = await staffCall(db, '/api/staff/mine-status', tenantId);
  return answer.ok ? toOwnStatus(answer.data) : null;
}

// The CSV for the tax advisor (POST /api/staff/export): fetched and handed to the browser as a download; never stored
// or mailed. keep: false only logs the export (the print view), the file is dropped. Returns the error text or ''.
export async function staffExport(db: AuthDb, tenantId: string, recordIds: string[], { keep = true }: { keep?: boolean } = {}): Promise<string> {
  try {
    const res = await request(db, '/api/staff/export', tenantId, { recordIds });
    if (!res) return 'Bitte melde dich erneut an.';
    if (!res.ok) { const data = await res.json().catch(() => ({})) as { error?: unknown }; return typeof data.error === 'string' ? data.error : NETWORK; }
    const blob = await res.blob();
    if (!keep) return '';
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? `personalbogen-${todayIso()}.csv`;
    const url = URL.createObjectURL(blob);
    const link = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return '';
  } catch {
    return NETWORK;
  }
}

// Shown next to the export buttons (plan section 7, docs/PERSONALBOGEN.md "Export für den Steuerberater").
export const TRANSFER_HINT = 'Bitte über das Portal des Steuerberaters schicken (z. B. DATEV Unternehmen online) oder persönlich übergeben, nicht als normale E-Mail.';
export const EXCEL_HINT = 'Die CSV in Excel nicht per Doppelklick öffnen, sondern über Daten → Aus Text/CSV und dabei die Spalten „PLZ“, „Telefon“ und „Notfallkontakt Telefon“ als Text einstellen. Sonst verschwinden führende Nullen, und das Hochkomma vor +49-Nummern ist sichtbar.';
