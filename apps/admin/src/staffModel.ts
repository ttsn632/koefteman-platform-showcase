// The fields of the Personalbogen (docs/PERSONALBOGEN.md "Felder"), their validation, the missing-field list, the masked
// display for the employee and the CSV for the tax advisor. Pure functions, no I/O: the admin Worker (staffApi.ts) uses
// them before it encrypts and after it decrypts, the admin UI can reuse the validators.
//
// Owner decisions of 05.11.2026 that shape the list: religion only as the optional church-tax code (1), no health data
// in V1 (5); bank account, residence title, church-tax code, children and emergency contact live in the envelope that is
// deleted 3 months after exit (4).
import type { StaffSection } from './staffCrypto';

export type StaffFieldKind = 'text' | 'date' | 'enum' | 'bool' | 'number' | 'country' | 'postalCode' | 'phone' | 'taxId' | 'svNumber' | 'iban' | 'dates';
// Where a value is stored: one of the three envelopes, or a plain column of staff_records.
export type StaffStore = StaffSection | 'plain';
// Who enters it: the employee on "Mein Personalbogen" or the owner/admin on Verwaltung → Personal.
export type StaffWho = 'employee' | 'employer';
export type StaffValue = string | number | boolean | string[] | null;
export type StaffValues = Record<string, StaffValue>;

export type StaffField = {
  name: string;
  label: string;
  store: StaffStore;
  who: StaffWho;
  kind: StaffFieldKind;
  // true: counted as missing while empty; 'nonEu': only for a nationality outside the EU, the EEA and Switzerland;
  // 'children': only while childrenCount is above 0.
  required: boolean | 'nonEu' | 'children';
  options?: Record<string, string>;
  min?: number;
  max?: number;
  step?: number;
  maxLength?: number;
  // Shown to the employee only as the last 4 characters after a save (shared tablet hardening).
  masked?: boolean;
  pastOnly?: boolean;
  // Shown under the input on the owner's sheet.
  hint?: string;
};

const SEX = { m: 'männlich', w: 'weiblich', d: 'divers', x: 'unbestimmt' };
const TAX_CLASS = { '1': 'I', '2': 'II', '3': 'III', '4': 'IV', '5': 'V', '6': 'VI' };
const HEALTH_TYPE = { gesetzlich: 'gesetzlich', privat: 'privat' };
const OTHER_JOBS = { keine: 'keine', minijob: 'Minijob', versicherungspflichtig: 'versicherungspflichtige Beschäftigung', sonstige: 'sonstige' };
// Tätigkeitsschlüssel of the SV registration, digit 6 (Schulabschluss) and digit 7 (Berufsausbildung).
const SCHOOL = { '1': 'ohne Schulabschluss', '2': 'Haupt-/Volksschulabschluss', '3': 'Mittlere Reife oder gleichwertig', '4': 'Abitur/Fachabitur', '9': 'unbekannt' };
const VOCATIONAL = {
  '1': 'ohne beruflichen Ausbildungsabschluss', '2': 'anerkannte Berufsausbildung', '3': 'Meister/Techniker oder Fachschulabschluss',
  '4': 'Bachelor', '5': 'Diplom/Magister/Master/Staatsexamen', '6': 'Promotion', '9': 'unbekannt',
};
// Kirchensteuermerkmal as ELStAM delivers it (Steuerberater prüfen), plus "keine" and "weiß nicht".
const CHURCH_TAX = {
  keine: 'nicht kirchensteuerpflichtig', unbekannt: 'weiß nicht', ak: 'ak (altkatholisch)', ev: 'ev (evangelisch)', fa: 'fa (freie Religionsgemeinschaft Alzey)',
  fb: 'fb (freireligiöse Landesgemeinde Baden)', fg: 'fg (freireligiöse Landesgemeinde Pfalz)', fm: 'fm (freireligiöse Gemeinde Mainz)',
  fr: 'fr (französisch reformiert)', fs: 'fs (freireligiöse Gemeinde Offenbach/M.)', ib: 'ib (israelitische Religionsgemeinschaft Baden)',
  ih: 'ih (jüdische Kultussteuer Hessen)', il: 'il (israelitische Kultussteuer der kultusberechtigten Gemeinden)', is: 'is (israelitisch/jüdisch)',
  iw: 'iw (israelitische Religionsgemeinschaft Württembergs)', jd: 'jd (jüdische Kultussteuer)', jh: 'jh (jüdische Kultussteuer Hamburg)',
  lt: 'lt (evangelisch-lutherisch)', rf: 'rf (evangelisch-reformiert)', rk: 'rk (römisch-katholisch)',
};
const EMPLOYMENT_TYPE = { vollzeit: 'Vollzeit', teilzeit: 'Teilzeit', minijob: 'Minijob' };
const PAY_TYPE = { stunde: 'Stundenlohn', monat: 'Monatslohn' };
// The optional late-shift clause of the employment contract (§ 3, staffContract.ts): "in Spätschichten bis 22:00 Uhr".
const LATE_SHIFT: Record<string, string> = Object.fromEntries(Array.from({ length: 13 }, (_, i) => {
  const t = `${String(18 + Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`;
  return [t, `${t} Uhr`];
}));

// EU, EEA and Switzerland: no residence title needed (ISO 3166-1 alpha-2).
export const FREE_MOVEMENT = new Set(['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL',
  'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'IS', 'LI', 'NO', 'CH']);

const f = (name: string, label: string, store: StaffStore, who: StaffWho, kind: StaffFieldKind, required: StaffField['required'], extra: Partial<StaffField> = {}): StaffField =>
  ({ name, label, store, who, kind, required, ...extra });

// Every field, in the order of the form and of the CSV columns.
export const STAFF_FIELDS: readonly StaffField[] = [
  f('lastName', 'Nachname', 'plain', 'employee', 'text', true, { maxLength: 100 }),
  f('firstName', 'Vorname', 'plain', 'employee', 'text', true, { maxLength: 100 }),
  f('birthName', 'Geburtsname', 'employee', 'employee', 'text', false, { maxLength: 100 }),
  f('birthDate', 'Geburtsdatum', 'employee', 'employee', 'date', true, { pastOnly: true }),
  f('birthPlace', 'Geburtsort', 'employee', 'employee', 'text', true, { maxLength: 100 }),
  f('birthCountry', 'Geburtsland', 'employee', 'employee', 'country', true),
  f('sex', 'Geschlecht', 'employee', 'employee', 'enum', true, { options: SEX }),
  f('nationality', 'Staatsangehörigkeit', 'employee', 'employee', 'country', true),
  f('street', 'Straße und Hausnummer', 'employee', 'employee', 'text', true, { maxLength: 120 }),
  f('postalCode', 'PLZ', 'employee', 'employee', 'postalCode', true),
  f('city', 'Ort', 'employee', 'employee', 'text', true, { maxLength: 100 }),
  f('phone', 'Telefon', 'employee', 'employee', 'phone', true),
  f('emergencyName', 'Notfallkontakt Name', 'employee_sensitive', 'employee', 'text', false, { maxLength: 100 }),
  f('emergencyPhone', 'Notfallkontakt Telefon', 'employee_sensitive', 'employee', 'phone', false),
  f('taxId', 'Steuer-ID', 'employee', 'employee', 'taxId', true, { masked: true }),
  f('taxClass', 'Steuerklasse', 'employee', 'employee', 'enum', true, { options: TAX_CLASS }),
  f('childAllowance', 'Kinderfreibeträge', 'employee', 'employee', 'number', false, { min: 0, max: 20, step: 0.5 }),
  f('mainEmployer', 'Hauptarbeitgeber', 'employee', 'employee', 'bool', true),
  f('churchTax', 'Kirchensteuer', 'employee_sensitive', 'employee', 'enum', false, { options: CHURCH_TAX }),
  f('svNumber', 'Sozialversicherungsnummer', 'employee', 'employee', 'svNumber', true, { masked: true }),
  f('healthInsurer', 'Krankenkasse', 'employee', 'employee', 'text', true, { maxLength: 100 }),
  f('healthInsuranceType', 'Krankenversicherung', 'employee', 'employee', 'enum', true, { options: HEALTH_TYPE }),
  f('childrenCount', 'Kinder unter 25 (Anzahl)', 'employee_sensitive', 'employee', 'number', true, { min: 0, max: 20, step: 1 }),
  f('childrenBirthDates', 'Geburtsdaten der Kinder', 'employee_sensitive', 'employee', 'dates', 'children', { max: 20, pastOnly: true }),
  f('otherEmployment', 'Weitere Beschäftigungen', 'employee', 'employee', 'enum', true, { options: OTHER_JOBS }),
  f('iban', 'IBAN', 'employee_sensitive', 'employee', 'iban', true, { masked: true }),
  f('accountHolder', 'Kontoinhaber', 'employee_sensitive', 'employee', 'text', true, { maxLength: 100 }),
  f('residenceType', 'Aufenthaltstitel', 'employee_sensitive', 'employee', 'text', 'nonEu', { maxLength: 100 }),
  f('residenceValidUntil', 'Aufenthaltstitel gültig bis', 'employee_sensitive', 'employee', 'date', 'nonEu'),
  f('workPermitted', 'Erwerbstätigkeit erlaubt', 'employee_sensitive', 'employee', 'bool', 'nonEu'),
  f('residenceCopyOnFile', 'Kopie Aufenthaltstitel liegt vor', 'plain', 'employer', 'bool', 'nonEu'),
  f('schoolEducation', 'Höchster Schulabschluss', 'employee', 'employee', 'enum', true, { options: SCHOOL }),
  f('vocationalEducation', 'Höchste Berufsausbildung', 'employee', 'employee', 'enum', true, { options: VOCATIONAL }),
  f('ifsgCertificateDate', 'Bescheinigung Gesundheitsamt (§ 43 IfSG) vom', 'plain', 'employee', 'date', true, { pastOnly: true }),
  f('ifsgBriefingDate', 'Belehrung durch den Arbeitgeber vom', 'plain', 'employer', 'date', true, { pastOnly: true }),
  f('startDate', 'Eintrittsdatum', 'plain', 'employer', 'date', true),
  f('fixedTermUntil', 'Befristet bis', 'employment', 'employer', 'date', false),
  f('probationMonths', 'Probezeit (Monate)', 'employment', 'employer', 'number', false, { min: 0, max: 6, step: 1 }),
  f('jobTitle', 'Tätigkeit', 'employment', 'employer', 'text', true, { maxLength: 100 }),
  f('employmentType', 'Beschäftigungsart', 'employment', 'employer', 'enum', true, { options: EMPLOYMENT_TYPE }),
  f('weeklyHours', 'Wochenstunden', 'plain', 'employer', 'number', true, { min: 0, max: 99.9, step: 0.1 }),
  f('workDaysPerWeek', 'Arbeitstage pro Woche', 'employment', 'employer', 'number', true, { min: 0.5, max: 7, step: 0.5 }),
  f('workplace', 'Arbeitsort', 'employment', 'employer', 'text', true, { maxLength: 120,
    hint: 'Steht so im Arbeitsvertrag („Arbeitsort ist …“), z. B. „der Imbiss Muster, Musterstraße 1, 12345 Musterstadt“.' }),
  f('payType', 'Lohnart', 'employment', 'employer', 'enum', true, { options: PAY_TYPE }),
  f('payAmount', 'Lohn (EUR)', 'employment', 'employer', 'number', true, { min: 0.01, max: 100000, step: 0.01 }),
  f('vacationDays', 'Urlaubstage pro Jahr', 'employment', 'employer', 'number', true, { min: 0, max: 60, step: 0.5 }),
  // Optional clauses of the employment contract (§ 3): readiness to work on weekends, on public holidays and late shifts.
  f('weekendWork', 'Arbeit an Wochenenden', 'employment', 'employer', 'bool', false, { hint: 'Optional, für den Arbeitsvertrag (§ 3).' }),
  f('holidayWork', 'Arbeit an Feiertagen', 'employment', 'employer', 'bool', false, { hint: 'Optional, für den Arbeitsvertrag (§ 3).' }),
  f('lateShiftUntil', 'Spätschichten bis', 'employment', 'employer', 'enum', false, { options: LATE_SHIFT, hint: 'Optional, für den Arbeitsvertrag (§ 3).' }),
];

export const FIELD_BY_NAME = new Map(STAFF_FIELDS.map(field => [field.name, field]));
export const fieldsOf = (store: StaffStore) => STAFF_FIELDS.filter(field => field.store === store);
// The names the employee may write; firstName/lastName are also correctable by the owner.
export const EMPLOYEE_WRITABLE = new Set(STAFF_FIELDS.filter(field => field.who === 'employee').map(field => field.name));
export const EMPLOYER_WRITABLE = new Set([...STAFF_FIELDS.filter(field => field.who === 'employer').map(field => field.name), 'firstName', 'lastName']);
// What the employee is shown of his own record (never the owner's part).
export const EMPLOYEE_VISIBLE = STAFF_FIELDS.filter(field => field.who === 'employee' || field.name === 'startDate').map(field => field.name);
export const ALL_FIELD_NAMES = STAFF_FIELDS.map(field => field.name);

// ---------------------------------------------------------------------------------------------
// Checks of single values
// ---------------------------------------------------------------------------------------------

// Steuerliche Identifikationsnummer: 11 digits, the first not 0; in the first 10 digits exactly one digit appears twice
// or three times (three times never directly in a row), the others at most once; digit 11 is the ISO 7064 MOD 11,10
// check digit.
export function validTaxId(value: string): boolean {
  if (!/^[1-9]\d{10}$/.test(value)) return false;
  const counts = new Map<string, number>();
  for (const c of value.slice(0, 10)) counts.set(c, (counts.get(c) ?? 0) + 1);
  const repeated = [...counts.entries()].filter(([, n]) => n > 1);
  if (repeated.length !== 1 || repeated[0][1] > 3) return false;
  if (repeated[0][1] === 3 && value.slice(0, 10).includes(repeated[0][0].repeat(3))) return false;
  let product = 10;
  for (const c of value.slice(0, 10)) {
    let sum = (Number(c) + product) % 10;
    if (sum === 0) sum = 10;
    product = (sum * 2) % 11;
  }
  const check = (11 - product) % 10;
  return check === Number(value[10]);
}

// Versicherungsnummer der Rentenversicherung: 2 digits area, 6 digits birth date, the initial of the birth name, 2 digits
// serial, 1 check digit (the letter counts as its 2-digit position in the alphabet; weights 2,1,2,5,7,1,2,1,2,1,2,1,
// cross sums of the products, modulo 10).
export function validSvNumber(value: string): boolean {
  if (!/^\d{8}[A-Z]\d{3}$/.test(value)) return false;
  const digits = `${value.slice(0, 8)}${String(value.charCodeAt(8) - 64).padStart(2, '0')}${value.slice(9, 11)}`;
  const weights = [2, 1, 2, 5, 7, 1, 2, 1, 2, 1, 2, 1];
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const p = Number(digits[i]) * weights[i];
    sum += Math.floor(p / 10) + (p % 10);
  }
  return sum % 10 === Number(value[11]);
}

// IBAN: country code, 2 check digits, 11-30 characters, modulo 97 = 1 (ISO 13616); German IBANs have 22 characters.
export function validIban(value: string): boolean {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(value)) return false;
  if (value.startsWith('DE') && value.length !== 22) return false;
  const moved = `${value.slice(4)}${value.slice(0, 4)}`.replace(/[A-Z]/g, c => String(c.charCodeAt(0) - 55));
  let rest = 0;
  for (const c of moved) rest = (rest * 10 + Number(c)) % 97;
  return rest === 1;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
export function validDate(value: string): boolean {
  const m = ISO_DATE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3])
    && Number(m[1]) >= 1900 && Number(m[1]) <= 2200;
}

// Today in the restaurant's time zone (the dates of the form are calendar days in Germany).
export const todayIso = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);

// Why a value was refused; the German text per code is in FIELD_ERRORS.
export type StaffFieldError = 'unknown_field' | 'not_allowed' | 'required' | 'too_long' | 'invalid_text' | 'invalid_date' | 'future_date' | 'invalid_option'
  | 'invalid_bool' | 'invalid_number' | 'invalid_country' | 'invalid_postal_code' | 'invalid_phone' | 'invalid_tax_id' | 'invalid_sv_number' | 'invalid_iban'
  | 'invalid_dates';
export const FIELD_ERRORS: Record<StaffFieldError, string> = {
  unknown_field: 'Dieses Feld gibt es im Personalbogen nicht.',
  not_allowed: 'Dieses Feld trägt die andere Seite ein.',
  required: 'Bitte ausfüllen.',
  too_long: 'Der Text ist zu lang.',
  invalid_text: 'Bitte ohne Zeilenumbrüche und Steuerzeichen eingeben.',
  invalid_date: 'Bitte ein gültiges Datum eingeben.',
  future_date: 'Das Datum darf nicht in der Zukunft liegen.',
  invalid_option: 'Bitte einen Eintrag aus der Liste wählen.',
  invalid_bool: 'Bitte Ja oder Nein wählen.',
  invalid_number: 'Bitte eine gültige Zahl im erlaubten Bereich eingeben.',
  invalid_country: 'Bitte das Land aus der Liste wählen.',
  invalid_postal_code: 'Bitte eine gültige Postleitzahl eingeben.',
  invalid_phone: 'Bitte eine gültige Telefonnummer eingeben.',
  invalid_tax_id: 'Die Steuer-ID hat 11 Ziffern und eine Prüfziffer. Bitte noch einmal vom Steuerbescheid oder der Lohnsteuerbescheinigung abschreiben.',
  invalid_sv_number: 'Die Sozialversicherungsnummer hat 12 Zeichen (z. B. 15 070649 C 103) und eine Prüfziffer. Bitte noch einmal vom Ausweis abschreiben.',
  invalid_iban: 'Die IBAN stimmt nicht (Prüfziffer oder Länge). Bitte noch einmal abschreiben.',
  invalid_dates: 'Bitte für jedes Kind ein gültiges Geburtsdatum eingeben.',
};

const CONTROL = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]');

// One value from the browser: null/'' clears it, otherwise the normalized value or the error code.
export function checkValue(field: StaffField, raw: unknown, today = todayIso()): { value: StaffValue } | { error: StaffFieldError } {
  if (raw === null || raw === undefined || raw === '' || (Array.isArray(raw) && raw.length === 0 && field.kind === 'dates')) {
    return field.store === 'plain' && (field.name === 'firstName' || field.name === 'lastName') ? { error: 'required' }
      : { value: field.kind === 'bool' && field.store === 'plain' ? false : null };
  }
  const text = (max: number) => {
    if (typeof raw !== 'string') return { error: 'invalid_text' as const };
    const v = raw.trim().replace(/\s+/g, ' ');
    if (!v) return { value: null };
    if (CONTROL.test(raw.replace(/[\t ]/g, ''))) return { error: 'invalid_text' as const };
    return v.length > max ? { error: 'too_long' as const } : { value: v };
  };
  const date = (v: unknown): StaffFieldError | null => {
    if (typeof v !== 'string' || !validDate(v)) return 'invalid_date';
    return field.pastOnly && v > today ? 'future_date' : null;
  };
  switch (field.kind) {
    case 'text': return text(field.maxLength ?? 100);
    case 'date': { const e = date(raw); return e ? { error: e } : { value: raw as string }; }
    case 'dates': {
      if (!Array.isArray(raw) || raw.length > (field.max ?? 20)) return { error: 'invalid_dates' };
      for (const v of raw) { const e = date(v); if (e) return { error: e === 'future_date' ? e : 'invalid_dates' }; }
      return { value: [...raw as string[]] };
    }
    case 'enum': return typeof raw === 'string' && field.options && Object.hasOwn(field.options, raw) ? { value: raw } : { error: 'invalid_option' };
    case 'bool': return typeof raw === 'boolean' ? { value: raw } : { error: 'invalid_bool' };
    case 'number': {
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d{1,6}([.,]\d{1,2})?$/.test(raw.trim()) ? Number(raw.trim().replace(',', '.')) : NaN;
      const step = field.step ?? 1;
      if (!Number.isFinite(n) || n < (field.min ?? 0) || n > (field.max ?? 1e6)) return { error: 'invalid_number' };
      const scaled = n / step;
      if (Math.abs(scaled - Math.round(scaled)) > 1e-6) return { error: 'invalid_number' };
      return { value: Number((Math.round(scaled) * step).toFixed(2)) };
    }
    case 'country': {
      const v = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
      return /^[A-Z]{2}$/.test(v) ? { value: v } : { error: 'invalid_country' };
    }
    case 'postalCode': {
      const v = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
      return /^[0-9A-Z][0-9A-Z -]{1,8}[0-9A-Z]$/.test(v) ? { value: v } : { error: 'invalid_postal_code' };
    }
    case 'phone': {
      const v = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
      return /^\+?[0-9][0-9 ()/-]{4,28}[0-9]$/.test(v) ? { value: v } : { error: 'invalid_phone' };
    }
    case 'taxId': {
      const v = typeof raw === 'string' ? raw.replace(/[\s/.-]/g, '') : '';
      return validTaxId(v) ? { value: v } : { error: 'invalid_tax_id' };
    }
    case 'svNumber': {
      const v = typeof raw === 'string' ? raw.replace(/[\s/.-]/g, '').toUpperCase() : '';
      return validSvNumber(v) ? { value: v } : { error: 'invalid_sv_number' };
    }
    case 'iban': {
      const v = typeof raw === 'string' ? raw.replace(/\s/g, '').toUpperCase() : '';
      return validIban(v) ? { value: v } : { error: 'invalid_iban' };
    }
  }
}

// The fields of one save: every name must exist and be writable by who; the normalized values or the errors per field.
export function checkFields(input: unknown, writable: Set<string>, today = todayIso()): { values: StaffValues } | { errors: Record<string, StaffFieldError> } {
  const values: StaffValues = {}, errors: Record<string, StaffFieldError> = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { values };
  for (const [name, raw] of Object.entries(input as Record<string, unknown>)) {
    const field = FIELD_BY_NAME.get(name);
    if (!field) { errors[name.slice(0, 64)] = 'unknown_field'; continue; }
    if (!writable.has(name)) { errors[name] = 'not_allowed'; continue; }
    const checked = checkValue(field, raw, today);
    if ('error' in checked) errors[name] = checked.error;
    else values[name] = checked.value;
  }
  return Object.keys(errors).length ? { errors } : { values };
}

// Only the known fields of one envelope, with values of the right type (what a decrypted envelope may contain).
export function sectionValues(store: StaffSection, raw: Record<string, unknown> | null | undefined): StaffValues {
  const out: StaffValues = {};
  if (!raw) return out;
  for (const field of fieldsOf(store)) {
    const v = raw[field.name];
    if (v === null || v === undefined) continue;
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || (Array.isArray(v) && v.every(x => typeof x === 'string'))) out[field.name] = v as StaffValue;
  }
  return out;
}

const empty = (v: StaffValue | undefined) => v === null || v === undefined || v === '' || (Array.isArray(v) && v.length === 0);

// The names of the fields still missing, in form order. values: every known value of the record (plain and decrypted);
// a field of a store listed in unknownStores is taken from previousMissing instead (the caller could not read it).
export function missingFields(values: StaffValues, unknownStores: StaffStore[] = [], previousMissing: string[] = []): string[] {
  const nationality = typeof values.nationality === 'string' ? values.nationality : null;
  const nonEu = nationality !== null && !FREE_MOVEMENT.has(nationality);
  const children = typeof values.childrenCount === 'number' ? values.childrenCount : 0;
  const out: string[] = [];
  for (const field of STAFF_FIELDS) {
    if (unknownStores.includes(field.store)) {
      if (previousMissing.includes(field.name)) out.push(field.name);
      continue;
    }
    const needed = field.required === true || (field.required === 'nonEu' && nonEu) || (field.required === 'children' && children > 0);
    if (!needed) continue;
    const v = values[field.name];
    if (field.kind === 'bool' && field.store === 'plain' ? v !== true : empty(v)) out.push(field.name);
    else if (field.kind === 'dates' && Array.isArray(v) && v.length < children) out.push(field.name);
  }
  return out;
}

// The employee's own view after a save: Steuer-ID, SV-Nummer and IBAN only as their last 4 characters.
export function maskValue(value: StaffValue): string | null {
  if (typeof value !== 'string' || !value) return null;
  return `${'•'.repeat(Math.max(value.length - 4, 3))}${value.slice(-4)}`;
}
export function employeeView(values: StaffValues): StaffValues {
  const out: StaffValues = {};
  for (const name of EMPLOYEE_VISIBLE) {
    const field = FIELD_BY_NAME.get(name)!;
    if (empty(values[name])) continue;
    out[name] = field.masked ? maskValue(values[name]) : values[name];
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// CSV for the tax advisor: UTF-8 with BOM, ";" separated, CRLF, German column names and formats (Excel-friendly)
// ---------------------------------------------------------------------------------------------
const STATUS_LABELS: Record<string, string> = { invited: 'eingeladen', in_progress: 'in Bearbeitung', submitted: 'abgegeben', checked: 'geprüft', exited: 'ausgetreten' };
export type StaffCsvRow = { values: StaffValues; status: string; exitDate: string | null; email: string | null; missing: string[] };

const germanDate = (v: string) => (ISO_DATE.test(v) ? `${v.slice(8, 10)}.${v.slice(5, 7)}.${v.slice(0, 4)}` : v);
function cellText(field: StaffField, v: StaffValue | undefined): string {
  if (empty(v)) return '';
  if (field.kind === 'bool') return v ? 'ja' : 'nein';
  if (field.kind === 'date') return germanDate(String(v));
  if (field.kind === 'dates') return (v as string[]).map(germanDate).join(', ');
  if (field.kind === 'enum') return field.options?.[String(v)] ?? String(v);
  if (field.kind === 'number') return String(v).replace('.', ',');
  return String(v);
}

// A cell as Excel reads it: quoted when needed; a leading = + - @ (or tab/CR) gets an apostrophe so no cell runs as a formula.
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[;"\r\n]|^\s|\s$/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export const CSV_FIELD_NAMES = [...ALL_FIELD_NAMES, 'status', 'exitDate', 'email', 'missingFields'];

export function staffCsv(rows: StaffCsvRow[]): string {
  const header = [...STAFF_FIELDS.map(field => field.label), 'Status', 'Austrittsdatum', 'E-Mail', 'Fehlende Angaben'];
  const lines = [header.map(csvCell).join(';')];
  for (const row of rows) {
    lines.push([
      ...STAFF_FIELDS.map(field => cellText(field, row.values[field.name])),
      STATUS_LABELS[row.status] ?? row.status, row.exitDate ? germanDate(row.exitDate) : '', row.email ?? '',
      row.missing.map(name => FIELD_BY_NAME.get(name)?.label ?? name).join(', '),
    ].map(csvCell).join(';'));
  }
  return `﻿${lines.join('\r\n')}\r\n`;
}
