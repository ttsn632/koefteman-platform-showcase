// Age rule for new customer accounts and the parent/guardian confirmation (docs/KUNDENKONTO_ALTER.md). Every sign-up
// form asks for the age in years (a number from 10 to 110, owner 01.12.2026: "bitte frage nach seinem alter … und nicht
// nach einer range"; no birth date) and a checkbox; the age goes to the account as user metadata and the database derives
// the group from it (14_15, 16_17, 18_plus; 16_plus: accounts from before 25.11.2026, not split). Under 14 there is no
// account. An account of a 14/15-year-old (or one without an age, e.g. from Google/Apple) is not active until the age
// step is done and, at 14/15, a parent or guardian confirmed by e-mail link. It does not count for the raffle on
// /schueler (in person only). Under Mein Konto → Daten an account adds or corrects its age with the same rules. The
// database decides (get_my_account_status_v1, set_my_age_v1); the ordering Worker mails the link (/api/guardian/mail)
// and takes the guardian's click (/api/guardian/confirm on the page /eltern/bestaetigen).

// The group an age gives (customer_age_group_for_years in the database); under_14 gets no account.
export type AgeBand = 'under_14' | '14_15' | '16_17' | '18_plus';
// The age group stored for an account; 16_plus only on accounts that declared it before 25.11.2026.
export type AccountAgeGroup = '14_15' | '16_17' | '18_plus' | '16_plus';
const ACCOUNT_AGE_GROUPS: AccountAgeGroup[] = ['14_15', '16_17', '18_plus', '16_plus'];
export type AgeCheck = 'not_needed' | 'undeclared' | 'awaiting_guardian' | 'active';
export type GuardianInfo = {
  name: string; email: string; forAccount: boolean; forRaffle: boolean; requestedAt: string | null; linkExpired: boolean;
  accountConfirmedAt: string | null; raffleConfirmedAt: string | null;
};
// ageYears: the age the customer gave (null: given as a group only, or not yet); ageRule: the restaurant has the age rule.
export type AccountStatus = { ageCheck: AgeCheck; ageGroup: AccountAgeGroup | null; ageYears: number | null; ageRule: boolean; guardian: GuardianInfo | null };
export type GuardianMailResult = { ok: true } | { ok: false; error: string; retryAfterSeconds?: number };
export type GuardianConfirmStatus = 'confirmed' | 'already_confirmed' | 'raffle_onsite' | 'expired' | 'closed' | 'invalid' | 'unavailable';
export type GuardianConfirmResult = { status: GuardianConfirmStatus; customerName: string | null; tenantName: string | null; confirmed: { account: boolean; raffle: boolean } };

// The plausible ages the forms accept (whole years), as set_my_age_v1 checks them.
export const AGE_MIN = 10;
export const AGE_MAX = 110;
export const AGE_QUESTION = 'Wie alt bist du?';
export const AGE_CONSENT_LABEL = 'Ich bin mindestens 16 oder meine Eltern sind einverstanden.';
export const UNDER_14_TEXT = 'Ein Kundenkonto gibt es erst ab 14 Jahren.';
export const AGE_14_15_TEXT = 'Mit 14 oder 15 bestätigen deine Eltern dein Konto per E-Mail. Erst dann kannst du damit bestellen.';
export const GUARDIAN_UNAVAILABLE = 'Das hat gerade nicht geklappt. Bitte versuche es später erneut.';
export const ACCOUNT_INACTIVE = 'Dein Kundenkonto ist noch nicht aktiv. Bitte schließe unter „Mein Konto“ den Schritt zu deinem Alter ab (mit 14 oder 15 bestätigen deine Eltern per E-Mail).';

export const AGE_MISSING_TEXT = 'Bitte gib dein Alter an.';
export const AGE_INVALID_TEXT = `Bitte gib dein Alter in ganzen Jahren an (${AGE_MIN} bis ${AGE_MAX}).`;

// The age typed into the number field: a whole number from 10 to 110, else null.
export function parseAgeYears(value: string | number | null | undefined): number | null {
  const text = typeof value === 'number' ? String(value) : (value ?? '').trim();
  if (!/^[0-9]{1,3}$/.test(text)) return null;
  const years = Number(text);
  return years >= AGE_MIN && years <= AGE_MAX ? years : null;
}
// The group an age gives (null for an invalid age): 10-13 under_14, 14/15, 16/17, from 18 18_plus.
export function ageBandForYears(years: number | null): AgeBand | null {
  if (years === null || !Number.isInteger(years) || years < AGE_MIN || years > AGE_MAX) return null;
  return years < 14 ? 'under_14' : years < 16 ? '14_15' : years < 18 ? '16_17' : '18_plus';
}
// The band of the typed age, or null while it is empty or invalid.
export const ageBandOf = (value: string) => ageBandForYears(parseAgeYears(value));
// The age field's own check: null when the age may have an account (14 to 110).
export function ageYearsProblem(value: string): string | null {
  if (!value.trim()) return AGE_MISSING_TEXT;
  const band = ageBandOf(value);
  if (!band) return AGE_INVALID_TEXT;
  if (band === 'under_14') return UNDER_14_TEXT;
  return null;
}
// The sign-up form's check before signUp: null when the account may be created.
export function signupAgeProblem(value: string, consent: boolean): string | null {
  const problem = ageYearsProblem(value);
  if (problem) return problem;
  if (!consent) return `Bitte bestätige: ${AGE_CONSENT_LABEL}`;
  return null;
}
// User metadata of signUp: the age as the database reads it (customer_age_check_on_insert derives the group from
// age_years). The group goes along only for a database from before 202612011001, which reads age_group.
export function signupAgeMetadata(value: string): { age_years?: number; age_group?: Exclude<AgeBand, 'under_14'> } {
  const years = parseAgeYears(value);
  const band = ageBandForYears(years);
  return years !== null && band && band !== 'under_14' ? { age_years: years, age_group: band } : {};
}
// Under 18 by the account's declared group (14/15 or 16/17): no online raffle sign-up, no automatic entry.
export const isMinorAgeGroup = (group: AccountAgeGroup | null | undefined) => group === '14_15' || group === '16_17';

const AGE_CHECKS: AgeCheck[] = ['not_needed', 'undeclared', 'awaiting_guardian', 'active'];
const textOrNull = (value: unknown) => (typeof value === 'string' && value ? value : null);
export function toGuardianInfo(raw: any): GuardianInfo | null {
  if (!raw || typeof raw.name !== 'string' || typeof raw.email !== 'string') return null;
  return {
    name: raw.name, email: raw.email, forAccount: raw.forAccount === true, forRaffle: raw.forRaffle === true,
    requestedAt: textOrNull(raw.requestedAt), linkExpired: raw.linkExpired === true,
    accountConfirmedAt: textOrNull(raw.accountConfirmedAt), raffleConfirmedAt: textOrNull(raw.raffleConfirmedAt),
  };
}
export function toAccountStatus(raw: any): AccountStatus | null {
  if (!raw || !AGE_CHECKS.includes(raw.ageCheck)) return null;
  return { ageCheck: raw.ageCheck, ageGroup: ACCOUNT_AGE_GROUPS.includes(raw.ageGroup) ? raw.ageGroup : null,
    ageYears: parseAgeYears(typeof raw.ageYears === 'number' ? raw.ageYears : null), ageRule: raw.ageRule === true, guardian: toGuardianInfo(raw.guardian) };
}
// Whether the account may be used. An unreadable status (e.g. before the migration is applied) blocks nothing: the
// database's order guard decides in the end.
export const accountActive = (status: AccountStatus | null) => !status || status.ageCheck === 'not_needed' || status.ageCheck === 'active';

export async function loadAccountStatus(supabase: any, tenantId: string): Promise<AccountStatus | null> {
  try {
    const { data, error } = await supabase.rpc('get_my_account_status_v1', { p_tenant_id: tenantId });
    return error ? null : toAccountStatus(data);
  } catch { return null; }
}

export function guardianProblemText(field: unknown) {
  if (field === 'name') return 'Bitte gib den Namen deiner Mutter, deines Vaters oder deines Erziehungsberechtigten an.';
  if (field === 'same_email') return 'Bitte gib die E-Mail-Adresse deiner Eltern an, nicht deine eigene.';
  return 'Bitte gib eine gültige E-Mail-Adresse deiner Eltern an.';
}

export const AGE_LOCKED_TEXT = 'Du hast 14 oder 15 angegeben. Dein Konto wird aktiv, sobald deine Eltern bestätigen.';
export type DeclareResult = { ok: true; status: AccountStatus } | { ok: false; error: string };
// Adds or corrects the signed-in customer's age (the age step and Mein Konto → Daten). The guardian's details go along
// only at 14/15 and only when given (empty: the guardian on file stays).
export async function setMyAge(supabase: any, tenantId: string, years: number, guardianName = '', guardianEmail = ''): Promise<DeclareResult> {
  const band = ageBandForYears(years);
  if (!band) return { ok: false, error: AGE_INVALID_TEXT };
  if (band === 'under_14') return { ok: false, error: UNDER_14_TEXT };
  const guardian = band === '14_15' && (guardianName.trim() !== '' || guardianEmail.trim() !== '');
  try {
    const { data, error } = await supabase.rpc('set_my_age_v1', { p_tenant_id: tenantId, p_age_years: years,
      p_guardian_name: guardian ? guardianName.trim() : null, p_guardian_email: guardian ? guardianEmail.trim() : null });
    if (error) return { ok: false, error: error.code === '22023' ? AGE_INVALID_TEXT : GUARDIAN_UNAVAILABLE };
    if (data?.status === 'invalid_guardian') return { ok: false, error: guardianProblemText(data.field) };
    if (data?.status === 'under_14') return { ok: false, error: UNDER_14_TEXT };
    if (data?.status === 'age_locked') return { ok: false, error: AGE_LOCKED_TEXT };
    const status = toAccountStatus(data);
    return status ? { ok: true, status } : { ok: false, error: GUARDIAN_UNAVAILABLE };
  } catch { return { ok: false, error: GUARDIAN_UNAVAILABLE }; }
}

// Asks the Worker to mail the confirmation link to the guardian on file (needs the customer's session).
export async function requestGuardianMail(fetchImpl: typeof fetch, tenantId: string, accessToken: string): Promise<GuardianMailResult> {
  try {
    const response = await fetchImpl('/api/guardian/mail', { method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` }, body: JSON.stringify({ tenantId }) });
    const payload = await response.json().catch(() => null) as { status?: unknown; error?: unknown; retryAfterSeconds?: unknown } | null;
    if (response.ok && payload?.status === 'sent') return { ok: true };
    return { ok: false, error: typeof payload?.error === 'string' ? payload.error : GUARDIAN_UNAVAILABLE,
      ...(Number.isInteger(payload?.retryAfterSeconds) ? { retryAfterSeconds: payload!.retryAfterSeconds as number } : {}) };
  } catch { return { ok: false, error: GUARDIAN_UNAVAILABLE }; }
}

// The guardian's page: /eltern/bestaetigen#token=… on every shop host.
export const GUARDIAN_CONFIRM_PATH = '/eltern/bestaetigen';
export const isGuardianConfirmRoute = (pathname: string) => pathname.replace(/\/+$/, '').toLowerCase() === GUARDIAN_CONFIRM_PATH;
export function guardianToken(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, '')).get('token');
  return token && /^[0-9a-f]{64}$/.test(token) ? token : null;
}
const CONFIRM_STATUSES: GuardianConfirmStatus[] = ['confirmed', 'already_confirmed', 'raffle_onsite', 'expired', 'closed', 'invalid'];
export async function confirmGuardian(fetchImpl: typeof fetch, token: string): Promise<GuardianConfirmResult> {
  const empty = { customerName: null, tenantName: null, confirmed: { account: false, raffle: false } };
  try {
    const response = await fetchImpl('/api/guardian/confirm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }) });
    const payload = await response.json().catch(() => null) as any;
    const status = CONFIRM_STATUSES.includes(payload?.status) ? payload.status as GuardianConfirmStatus : 'unavailable';
    return { status, customerName: textOrNull(payload?.customerName), tenantName: textOrNull(payload?.tenantName),
      confirmed: { account: payload?.confirmed?.account === true, raffle: payload?.confirmed?.raffle === true } };
  } catch { return { status: 'unavailable', ...empty }; }
}
// The page's answer after the click.
export function guardianConfirmText(result: GuardianConfirmResult): { title: string; text: string } {
  const child = result.customerName ?? 'Ihr Kind';
  const what = result.confirmed.account ? `kann ${child} mit dem Kundenkonto bestellen` : '';
  switch (result.status) {
    case 'confirmed': return { title: 'Danke!', text: `Ihr Einverständnis ist gespeichert. Jetzt ${what || 'ist alles bestätigt'}.` };
    case 'already_confirmed': return { title: 'Schon bestätigt.', text: `Sie haben bereits bestätigt.${what ? ` Jetzt ${what}.` : ''}` };
    case 'raffle_onsite': return { title: 'Keine Bestätigung per E-Mail nötig.', text: 'Für die Verlosung ist keine Bestätigung per E-Mail mehr nötig. Die Zustimmung geben Eltern persönlich bei uns am Wagen (Am Eleonorenring 45) mit der Einverständniserklärung.' };
    case 'expired': return { title: 'Link abgelaufen.', text: `${child} kann im Kundenkonto einen neuen Link an Sie schicken.` };
    case 'closed': return { title: 'Teilnahmeschluss vorbei.', text: 'Die Verlosung ist geschlossen; eine Bestätigung ist nicht mehr möglich.' };
    case 'invalid': return { title: 'Link ungültig.', text: 'Dieser Link gilt nicht (mehr). Vielleicht wurde inzwischen ein neuer Link verschickt.' };
    default: return { title: 'Das hat nicht geklappt.', text: 'Bitte versuchen Sie es später erneut.' };
  }
}

// The order guard of the database (orders_require_active_account): an account that is not active yet.
export function isAccountInactiveError(error: unknown) {
  const e = error as { code?: unknown; hint?: unknown } | null;
  return Boolean(e && typeof e === 'object' && e.code === '22023' && e.hint === 'account_inactive');
}
