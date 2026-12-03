// The raffle for everyone from 18 on koefteman.de/gewinnspiel (docs/GEWINNSPIEL.md, migrations 202611172001 and
// 202611251901: a paid online Köfte im Brot also makes an account a participant on its own): the public
// facts (deadline, student offer live), the sign-up with "Ich bin mindestens 18 Jahre alt", the 18+ confirmation of an
// older /schueler entry, the countdown and the advertising source. The source is read from the page's address
// (utm_source, utm_medium, utm_campaign) and kept only in the page's memory: no cookie, no localStorage. For a new
// account it rides along in the address of the confirmation e-mail's link, and it is stored only with the entry.
import { RAFFLE_CLOSES_AT, RAFFLE_PATH } from './schueler';
import { RAFFLE_TERMS_VERSION, toStudentSelf, type StudentSelf } from './studentRegistration';

export type Utm = { source: string | null; medium: string | null; campaign: string | null };
export type RafflePublic = { closesAt: string; open: boolean; termsVersion: string; studentOfferLive: boolean };
export type RaffleResult = { ok: true; self: StudentSelf } | { ok: false; error: string; code?: string };

// The owner's wording (16.11.2026) for anyone under 18, on the page and in the form.
export const RAFFLE_MINOR_NOTE = 'Du bist unter 18? Dann kannst du nur teilnehmen, wenn du dich am Wagen verifizierst – mit einem Elternteil (Einverständniserklärung).';
export const RAFFLE_TIKTOK_DISCLAIMER = 'Dieses Gewinnspiel steht in keiner Verbindung zu TikTok und wird von TikTok weder gesponsert noch unterstützt oder organisiert.';
export const RAFFLE_UNAVAILABLE = 'Die Anmeldung ist gerade nicht möglich. Bitte versuche es später erneut.';
// The voluntary newsletter box on /gewinnspiel: the /schueler wording without "Schüler" (everyone from 18 here).
export const RAFFLE_NEWSLETTER_BOX = {
  title: 'Keine Aktion mehr verpassen?',
  text: 'Freiwillig – für das Gewinnspiel brauchst du das nicht. Aber wenn du willst, sagen wir dir per E-Mail Bescheid, sobald es neue Angebote und Aktionen gibt. Abmelden geht jederzeit mit einem Klick.',
  label: 'Ja, informiert mich über neue Angebote (Newsletter).',
} as const;

const UTM_VALUE = /^[A-Za-z0-9._-]{1,100}$/;
const utmValue = (value: string | null) => { const v = value?.trim() ?? ''; return UTM_VALUE.test(v) ? v : null; };
// utm_source, utm_medium and utm_campaign of the address; anything else (click ids such as ttclid) is ignored, and a
// value with other characters or longer than 100 is dropped.
export function readUtm(search: string): Utm {
  const params = new URLSearchParams(search);
  return { source: utmValue(params.get('utm_source')), medium: utmValue(params.get('utm_medium')), campaign: utmValue(params.get('utm_campaign')) };
}
// /gewinnspiel with the source, for the confirmation e-mail of a new account.
export function raffleReturnUrl(origin: string, utm: Utm): string {
  const params = new URLSearchParams();
  if (utm.source) params.set('utm_source', utm.source);
  if (utm.medium) params.set('utm_medium', utm.medium);
  if (utm.campaign) params.set('utm_campaign', utm.campaign);
  const query = params.toString();
  return `${origin}${RAFFLE_PATH}${query ? `?${query}` : ''}`;
}

export const DEFAULT_RAFFLE_PUBLIC: RafflePublic = { closesAt: RAFFLE_CLOSES_AT, open: true, termsVersion: RAFFLE_TERMS_VERSION, studentOfferLive: false };
export function toRafflePublic(raw: any): RafflePublic | null {
  if (!raw || typeof raw !== 'object' || typeof raw.closesAt !== 'string' || Number.isNaN(Date.parse(raw.closesAt))) return null;
  return { closesAt: raw.closesAt, open: raw.open === true, termsVersion: typeof raw.termsVersion === 'string' ? raw.termsVersion : RAFFLE_TERMS_VERSION,
    studentOfferLive: raw.studentOfferLive === true };
}
export async function loadRafflePublic(supabase: any, tenantId: string): Promise<RafflePublic | null> {
  try {
    const { data, error } = await supabase.rpc('raffle_public_v1', { p_tenant_id: tenantId });
    return error ? null : toRafflePublic(data);
  } catch { return null; }
}

// "Noch 28 Tage 14:03:22" until the deadline; null once it has passed.
export function countdownText(now: number, closesAt: string): string | null {
  const left = Math.floor((Date.parse(closesAt) - now) / 1000);
  if (!(left > 0)) return null;
  const days = Math.floor(left / 86400), rest = left % 86400;
  const two = (n: number) => String(n).padStart(2, '0');
  const clock = `${two(Math.floor(rest / 3600))}:${two(Math.floor(rest % 3600 / 60))}:${two(rest % 60)}`;
  return `Noch ${days === 1 ? '1 Tag' : `${days} Tage`} ${clock}`;
}

const MESSAGES: Record<string, string> = {
  adult_required: 'Bitte bestätige: Ich bin mindestens 18 Jahre alt.',
  outdated_terms: 'Die Teilnahmebedingungen haben sich geändert. Bitte lade die Seite neu.',
  email_unconfirmed: 'Bitte bestätige zuerst deine E-Mail-Adresse über den Link in unserer E-Mail.',
  closed: 'Der Teilnahmeschluss (05.12.2026, 17 Uhr) ist vorbei.',
  under_18: RAFFLE_MINOR_NOTE,
  excluded: 'Dein Konto ist vom Gewinnspiel ausgeschlossen. Sprich uns am Wagen an.',
  not_registered: 'Du bist noch nicht angemeldet.',
};
function answer(data: any, done: string[]): RaffleResult {
  const status = data?.status;
  if (typeof status === 'string' && !done.includes(status)) return { ok: false, code: status, error: MESSAGES[status] ?? RAFFLE_UNAVAILABLE };
  const self = toStudentSelf(data);
  return self && done.includes(status) ? { ok: true, self } : { ok: false, error: RAFFLE_UNAVAILABLE };
}

// The sign-up of the signed-in account: "mind. 18" and the terms are ticked in the form (checked there).
export async function registerForRaffle(supabase: any, tenantId: string, termsVersion: string, utm: Utm): Promise<RaffleResult> {
  try {
    const { data, error } = await supabase.rpc('register_for_raffle_v1', { p_tenant_id: tenantId, p_adult: true, p_terms_version: termsVersion,
      p_utm_source: utm.source, p_utm_medium: utm.medium, p_utm_campaign: utm.campaign });
    return error ? { ok: false, error: RAFFLE_UNAVAILABLE } : answer(data, ['registered']);
  } catch { return { ok: false, error: RAFFLE_UNAVAILABLE }; }
}
// An older entry from /schueler confirms "Ich bin mindestens 18 Jahre alt" and the current terms.
export async function confirmRaffleAdult(supabase: any, tenantId: string, termsVersion = RAFFLE_TERMS_VERSION): Promise<RaffleResult> {
  try {
    const { data, error } = await supabase.rpc('confirm_raffle_adult_v1', { p_tenant_id: tenantId, p_terms_version: termsVersion });
    return error ? { ok: false, error: RAFFLE_UNAVAILABLE } : answer(data, ['confirmed']);
  } catch { return { ok: false, error: RAFFLE_UNAVAILABLE }; }
}

// The form's own check before anything is sent: null when fine.
export function raffleFormProblem(form: { adult: boolean; terms: boolean }): string | null {
  if (!form.adult) return 'Bitte bestätige: Ich bin mindestens 18 Jahre alt. ' + RAFFLE_MINOR_NOTE;
  if (!form.terms) return 'Bitte akzeptiere die Teilnahmebedingungen und die Datenschutzhinweise.';
  return null;
}

// Answers kept on this device while the e-mail address of a new account is confirmed, only for that address and at
// most a week (listed on /cookies). Never the source: that travels in the link's address.
export type RafflePending = { termsVersion: string; newsletter: boolean };
const PENDING_KEY = 'koefteman.gewinnspiel.pending.v1';
const sameEmail = (a: unknown, b: unknown) => typeof a === 'string' && typeof b === 'string' && a.trim() !== '' && a.trim().toLowerCase() === b.trim().toLowerCase();
export function saveRafflePending(storage: Pick<Storage, 'setItem'>, pending: RafflePending, email: string) {
  try { storage.setItem(PENDING_KEY, JSON.stringify({ ...pending, email: email.trim().toLowerCase(), savedAt: Date.now() })); } catch { /* storage blocked: the form asks again */ }
}
export function readRafflePending(storage: Pick<Storage, 'getItem'>, email: string | null | undefined, now = Date.now()): RafflePending | null {
  try {
    const raw = JSON.parse(storage.getItem(PENDING_KEY) ?? 'null');
    if (!raw || typeof raw.termsVersion !== 'string' || !sameEmail(raw.email, email)) return null;
    if (typeof raw.savedAt !== 'number' || now - raw.savedAt > 7 * 24 * 3600 * 1000) return null;
    return { termsVersion: raw.termsVersion, newsletter: raw.newsletter === true };
  } catch { return null; }
}
export function clearRafflePending(storage: Pick<Storage, 'removeItem'>) {
  try { storage.removeItem(PENDING_KEY); } catch { /* nothing to clear */ }
}
