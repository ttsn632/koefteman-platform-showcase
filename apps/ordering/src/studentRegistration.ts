// The registration form on koefteman.de/schueler (docs/SCHUELERANGEBOT.md, stage 2): customer account (sign-up or
// login, no phone number needed), "Ich bin Schüler/in", the age in years (no birth date), the parent's name and e-mail only
// where the ACCOUNT of a 14/15-year-old still needs the guardian's confirmation (docs/KUNDENKONTO_ALTER.md), the
// mandatory privacy checkbox and, from 16, the voluntary newsletter box. register_as_student_v1 sets the student mark
// only: the raffle is /gewinnspiel, for everyone from 18 (202611172001, raffle.ts). The guardian's link goes out through
// the shared confirmation (guardian.ts); the newsletter uses its own double opt-in with source "account". Answers wait
// in localStorage while the student confirms the e-mail address of a new account and are sent once the page is opened
// again signed in. The raffle types and the raffle box's lines live here too (Mein Konto, /schueler, /gewinnspiel).
import { AGE_LOCKED_TEXT, UNDER_14_TEXT, ageBandForYears, ageBandOf, ageYearsProblem, parseAgeYears, toAccountStatus, type AccountStatus, type AgeBand } from './guardian';

// Online only from 14 (owner, 13.11.2026): under 14 creates no account (owner, 25.11.2026: every new account states its
// age; 01.12.2026: in years, not as a range).
// awaiting_adult: an entry from /schueler whose "Ich bin mindestens 18 Jahre alt" is not confirmed yet (202611172001).
export type RaffleStatus = 'active' | 'awaiting_guardian' | 'awaiting_adult' | 'excluded';
export type StudentSelf = {
  student: { source: 'self' | 'admin'; since: string; validUntil: string } | null; removed: boolean; raffleOpen: boolean; termsVersion: string;
  raffle: StudentRaffle | null; account: AccountStatus | null;
};
// The raffle entry of the signed-in account: "stamps" are the Köfte im Brot in its paid online orders (also inside a
// menu; one extra lot each, no maximum, 202611201801), lots = 1 + stamps; guardianOnsite only under 18 (consentedOn null until a parent consented at the food
// truck); source: where the entry came from (online = /gewinnspiel, onsite = at the food truck, schueler = /schueler,
// order = automatically with a paid online Köfte-im-Brot order, 202611251901). The Köfte im Brot count from the
// account's creation.
export type StudentRaffle = {
  participantNumber: number; underEighteen: boolean; status: RaffleStatus; stamps: number; lots: number;
  adultConfirmed: boolean; source: 'online' | 'onsite' | 'schueler' | 'order'; guardianOnsite: { consentedOn: string | null } | null;
};
export type StudentAnswers = { ageYears: number; guardianName: string; guardianEmail: string; newsletter: boolean; termsVersion: string };
// age: the text of the age field; lockedBand: '14_15' when the account declared 14/15 (only 14 or 15 goes on).
export type StudentForm = { age: string; lockedBand?: '14_15' | null; isStudent: boolean; terms: boolean; guardianName: string; guardianEmail: string; needsGuardian: boolean };
export type RegisterResult = { ok: true; self: StudentSelf } | { ok: false; error: string; code?: string };

// The version of /teilnahme the raffle's mandatory checkbox refers to (student_raffle_terms_version in the database).
export const RAFFLE_TERMS_VERSION = 'teilnahme-2026-11-25';
// The owner's wording of the voluntary newsletter box (13.11.2026), word for word.
export const NEWSLETTER_BOX = {
  title: 'Keine Aktion mehr verpassen?',
  text: 'Freiwillig – für das Gewinnspiel brauchst du das nicht. Aber wenn du willst, sagen wir dir per E-Mail Bescheid, sobald es neue Schüler-Angebote und Aktionen gibt. Abmelden geht jederzeit mit einem Klick.',
  label: 'Ja, informiert mich über neue Angebote (Newsletter).',
} as const;
export const STUDENT_UNAVAILABLE = 'Die Registrierung ist gerade nicht möglich. Bitte versuche es später erneut.';

// An account that declared 14 or 15 registers as 14/15 (register_as_student_v1 treats it so whatever is sent).
export const declaredAgeBand = (self: StudentSelf | null): '14_15' | null => self?.account?.ageGroup === '14_15' ? '14_15' : null;
// The age the signed-in account already gave (to fill the field), as text.
export const declaredAgeText = (self: StudentSelf | null) => self?.account?.ageYears != null ? String(self.account.ageYears) : '';
export const isMinorBand = (band: AgeBand | null) => band === '14_15' || band === '16_17';
// Whether the form asks for the parent's name and e-mail: only at 14/15 and only while the account still needs the
// guardian's confirmation (a new account, one signing in whose state is not known yet, an undeclared one or one
// waiting). Accounts from before the age rule and confirmed accounts need nothing.
export function needsAccountGuardian(band: AgeBand | null, self: StudentSelf | null, signedIn: boolean): boolean {
  if (band !== '14_15') return false;
  if (!signedIn || !self?.account) return true;
  return self.account.ageCheck === 'undeclared' || self.account.ageCheck === 'awaiting_guardian';
}
// The newsletter box only from 16 (Art. 8 DSGVO: a minor's own consent from 16).
export const showsNewsletter = (band: AgeBand | null) => band === '16_17' || band === '18_plus';

// The form's own check before anything is sent: null when fine.
export function studentFormProblem(form: StudentForm): string | null {
  const ageProblem = ageYearsProblem(form.age);
  if (ageProblem) return ageProblem;
  if (form.lockedBand === '14_15' && ageBandOf(form.age) !== '14_15') return AGE_LOCKED_TEXT;
  if (!form.isStudent) return 'Das Angebot gibt es nur für Schülerinnen und Schüler. Bitte bestätige: Ich bin Schüler/in.';
  if (form.needsGuardian) {
    if (!form.guardianName.trim()) return 'Bitte gib den Namen deiner Mutter, deines Vaters oder deines Erziehungsberechtigten an.';
    if (!/^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/.test(form.guardianEmail.trim())) return 'Bitte gib eine gültige E-Mail-Adresse deiner Eltern an.';
  }
  if (!form.terms) return 'Bitte bestätige, dass du die Datenschutzhinweise gelesen hast.';
  return null;
}

const RAFFLE_STATUSES: RaffleStatus[] = ['active', 'awaiting_guardian', 'awaiting_adult', 'excluded'];
const SOURCES = ['online', 'onsite', 'schueler', 'order'] as const;
const count = (value: unknown) => typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0;
export function toStudentSelf(raw: any): StudentSelf | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw.student, r = raw.raffle;
  return {
    student: s && (s.source === 'self' || s.source === 'admin') && typeof s.validUntil === 'string' ? { source: s.source, since: String(s.since ?? ''), validUntil: s.validUntil } : null,
    removed: raw.removed === true, raffleOpen: raw.raffleOpen === true, termsVersion: typeof raw.termsVersion === 'string' ? raw.termsVersion : RAFFLE_TERMS_VERSION,
    raffle: r && Number.isInteger(r.participantNumber) && RAFFLE_STATUSES.includes(r.status) ? {
      participantNumber: r.participantNumber, underEighteen: r.underEighteen === true, status: r.status,
      stamps: count(r.stamps), lots: Math.max(1, count(r.lots)),
      adultConfirmed: r.adultConfirmed === true, source: SOURCES.includes(r.source) ? r.source : 'schueler',
      guardianOnsite: r.underEighteen === true ? { consentedOn: typeof r.guardianOnsite?.consentedOn === 'string' ? r.guardianOnsite.consentedOn : null } : null,
    } : null,
    account: toAccountStatus(raw.account),
  };
}

export async function loadStudentSelf(supabase: any, tenantId: string): Promise<StudentSelf | null> {
  try {
    const { data, error } = await supabase.rpc('get_my_student_status_v1', { p_tenant_id: tenantId });
    return error ? null : toStudentSelf(data);
  } catch { return null; }
}

const GUARDIAN_FIELDS: Record<string, string> = {
  name: 'Bitte gib den Namen deiner Mutter, deines Vaters oder deines Erziehungsberechtigten an.',
  email: 'Bitte gib eine gültige E-Mail-Adresse deiner Eltern an.',
  same_email: 'Bitte gib die E-Mail-Adresse deiner Eltern an, nicht deine eigene.',
};
export async function registerStudent(supabase: any, tenantId: string, answers: StudentAnswers): Promise<RegisterResult> {
  try {
    // The parent's details go along only at 14/15 (the database ignores them where the account needs no confirmation).
    const guardian = ageBandForYears(answers.ageYears) === '14_15' && answers.guardianName.trim() !== '';
    const { data, error } = await supabase.rpc('register_as_student_v2', { p_tenant_id: tenantId, p_age_years: answers.ageYears,
      p_guardian_name: guardian ? answers.guardianName.trim() : null, p_guardian_email: guardian ? answers.guardianEmail.trim() : null,
      p_terms_version: answers.termsVersion });
    if (error) return { ok: false, error: STUDENT_UNAVAILABLE };
    const status = data?.status;
    if (status === 'outdated_terms') return { ok: false, code: status, error: 'Die Teilnahmebedingungen haben sich geändert. Bitte lade die Seite neu.' };
    if (status === 'email_unconfirmed') return { ok: false, code: status, error: 'Bitte bestätige zuerst deine E-Mail-Adresse über den Link in unserer E-Mail.' };
    if (status === 'under_14') return { ok: false, code: status, error: UNDER_14_TEXT };
    if (status === 'invalid_guardian') return { ok: false, code: status, error: GUARDIAN_FIELDS[data.field] ?? GUARDIAN_FIELDS.email };
    const self = toStudentSelf(data);
    if ((status !== 'registered' && status !== 'removed') || !self) return { ok: false, error: STUDENT_UNAVAILABLE };
    return { ok: true, self };
  } catch { return { ok: false, error: STUDENT_UNAVAILABLE }; }
}

// Whether the guardian still has the account to confirm, so the page asks the Worker for the e-mail. The raffle's
// consent is given in person, never by e-mail.
export const needsGuardianMail = (self: StudentSelf) => self.account?.ageCheck === 'awaiting_guardian';

// The owner's wording for a minor whose lots wait (16.11.2026).
export const ONSITE_CONSENT_NEEDED = 'Für die Verlosung: Eltern-Zustimmung vor Ort am Wagen nötig';
export const ADULT_CONFIRMATION_NEEDED = 'Bitte bestätige: Ich bin mindestens 18 Jahre alt.';
// The lines of the raffle box (/gewinnspiel, /schueler and Mein Konto → Verlosung): what counts and what is still open.
export function raffleSummary(raffle: StudentRaffle): { stamps: string; lots: string; status: string; hint: string | null; ok: boolean } {
  const stamps = raffle.stamps === 1 ? '1 Extra-Los' : `${raffle.stamps} Extra-Lose`;
  const lots = raffle.lots === 1 ? '1 Los' : `${raffle.lots} Lose`;
  if (raffle.status === 'excluded') return { stamps, lots, ok: false, status: 'Deine Lose zählen gerade nicht.', hint: 'Sprich uns am Wagen an.' };
  if (raffle.status === 'awaiting_adult') return { stamps, lots, ok: false, status: ADULT_CONFIRMATION_NEEDED,
    hint: 'Das Gewinnspiel ist für alle ab 18. Mit deiner Bestätigung zählen deine Lose, auch die schon gesammelten – oder du bestellst ein Köfte im Brot online, dann bist du automatisch dabei. Du bist unter 18? Dann komm mit einem Elternteil zum Wagen.' };
  if (raffle.status === 'awaiting_guardian') return { stamps, lots, ok: false, status: ONSITE_CONSENT_NEEDED,
    hint: 'Komm mit Mama, Papa oder deinem Erziehungsberechtigten zum Wagen (Am Eleonorenring 45). Sie unterschreiben dort die Einverständniserklärung. Deine Lose sammelst du bis dahin schon.' };
  const on = raffle.guardianOnsite?.consentedOn;
  return { stamps, lots, ok: true, status: 'Deine Lose zählen in der Ziehung am 05.12.2026.',
    hint: on ? `Eltern-Zustimmung vor Ort erteilt am ${germanDate(on)}.` : null };
}

// Answers kept on this device while the e-mail address of a new account is confirmed, only for that address.
const PENDING_KEY = 'koefteman.schueler.pending.v1';
const sameEmail = (a: unknown, b: unknown) => typeof a === 'string' && typeof b === 'string' && a.trim() !== '' && a.trim().toLowerCase() === b.trim().toLowerCase();
export function savePendingAnswers(storage: Pick<Storage, 'setItem'>, answers: StudentAnswers, email: string) {
  try { storage.setItem(PENDING_KEY, JSON.stringify({ ...answers, email: email.trim().toLowerCase(), savedAt: Date.now() })); } catch { /* storage blocked: the form asks again */ }
}
export function readPendingAnswers(storage: Pick<Storage, 'getItem'>, email: string | null | undefined, now = Date.now()): StudentAnswers | null {
  try {
    const raw = JSON.parse(storage.getItem(PENDING_KEY) ?? 'null');
    const ageYears = parseAgeYears(typeof raw?.ageYears === 'number' ? raw.ageYears : null);
    const band = ageBandForYears(ageYears);
    if (!raw || ageYears === null || !band || band === 'under_14' || typeof raw.termsVersion !== 'string') return null;
    if (!sameEmail(raw.email, email)) return null;
    // A week is enough to confirm the e-mail address; older answers are not used.
    if (typeof raw.savedAt !== 'number' || now - raw.savedAt > 7 * 24 * 3600 * 1000) return null;
    return { ageYears, guardianName: String(raw.guardianName ?? ''), guardianEmail: String(raw.guardianEmail ?? ''),
      newsletter: raw.newsletter === true && showsNewsletter(band), termsVersion: raw.termsVersion };
  } catch { return null; }
}
export function clearPendingAnswers(storage: Pick<Storage, 'removeItem'>) {
  try { storage.removeItem(PENDING_KEY); } catch { /* nothing to clear */ }
}

// "31.07.2027" from "2027-07-31".
export const germanDate = (iso: string) => /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}` : iso;
