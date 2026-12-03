// Forgotten-password recovery with Supabase Auth, shared by every app that signs people in (shop and admin).
// Each app asks Supabase to mail a link back to its own origin (never a fixed tenant domain), recognises that
// link when it boots, and lets the person set a new password on its own page. Requesting a link never tells
// whether an account exists: every answer from Supabase ends in the same confirmation. See docs/AUTH_RECOVERY.md.

// The page the recovery e-mail links back to, on whichever host the request was made from.
export const PASSWORD_RECOVERY_PATH = '/passwort-neu';
// Same rule as the admin invitation page; 72 is the bcrypt limit Supabase Auth applies.
export const NEW_PASSWORD_MIN_LENGTH = 8;
export const NEW_PASSWORD_MAX_LENGTH = 72;

export const RECOVERY_TEXTS = {
  sent: 'Wenn ein Konto mit dieser E-Mail-Adresse existiert, haben wir dir einen Link zum Zurücksetzen geschickt. '
    + 'Bitte prüfe auch deinen Spam-Ordner.',
  invalidEmail: 'Bitte gib eine gültige E-Mail-Adresse ein.',
  offline: 'Keine Verbindung. Bitte prüfe deine Internetverbindung und versuche es erneut.',
  tooShort: `Das neue Passwort muss mindestens ${NEW_PASSWORD_MIN_LENGTH} Zeichen haben.`,
  tooLong: `Das neue Passwort darf höchstens ${NEW_PASSWORD_MAX_LENGTH} Zeichen haben.`,
  mismatch: 'Die Passwörter stimmen nicht überein.',
  samePassword: 'Bitte wähle ein anderes Passwort als bisher.',
  weakPassword: 'Dieses Passwort ist zu unsicher. Bitte wähle ein längeres Passwort mit Buchstaben und Ziffern.',
  expired: 'Dieser Link ist abgelaufen oder wurde schon benutzt. Bitte fordere einen neuen Link an.',
  missing: 'Diese Seite öffnest du über den Link aus der E-Mail zum Zurücksetzen des Passworts.',
  failed: 'Das Passwort konnte gerade nicht gespeichert werden. Bitte versuche es erneut.',
} as const;

// How the app was opened, read once at boot before the Supabase client consumes the URL.
// session: Supabase verified the e-mail link and put a recovery session into the URL hash (default template).
// token:   the e-mail links straight here with a token hash (recommended template); it is verified only when the
//          person saves the new password, so mail scanners that open links cannot use it up.
// expired: Supabase rejected the link (expired, already used or invalid).
// missing: the recovery page was opened without a link.
export type RecoveryReturn =
  | { kind: 'session' }
  | { kind: 'token'; tokenHash: string }
  | { kind: 'expired' }
  | { kind: 'missing' };

type UrlParts = { pathname: string; search: string; hash: string };

export function recoveryRedirectUrl(origin: string) {
  return new URL(PASSWORD_RECOVERY_PATH, origin).toString();
}

export function isRecoveryPath(pathname: string) {
  return pathname.replace(/\/+$/, '').toLowerCase() === PASSWORD_RECOVERY_PATH;
}

// A recovery session or token is honoured on any path, because Supabase falls back to the project's Site URL
// when a redirect target is not on its allow list. Error details are only read on the recovery page itself.
export function readRecoveryReturn({ pathname, search, hash }: UrlParts): RecoveryReturn | null {
  const query = new URLSearchParams(search);
  const fragment = new URLSearchParams(hash.replace(/^#/, ''));
  if (fragment.get('type') === 'recovery' && fragment.get('access_token')) return { kind: 'session' };
  const tokenHash = query.get('token_hash');
  if (query.get('type') === 'recovery' && tokenHash) return { kind: 'token', tokenHash };
  if (!isRecoveryPath(pathname)) return null;
  if (fragment.get('error') || fragment.get('error_code') || query.get('error') || query.get('error_code')) return { kind: 'expired' };
  return { kind: 'missing' };
}

type AuthError = { name?: string; message?: string; code?: string; status?: number } | null;
type AuthResult = Promise<{ data?: unknown; error: AuthError }>;
// The part of SupabaseClient['auth'] this module uses.
export type RecoveryAuth = {
  resetPasswordForEmail(email: string, options: { redirectTo: string }): AuthResult;
  verifyOtp(params: { token_hash: string; type: 'recovery' }): AuthResult;
  getSession(): Promise<{ data: { session: unknown | null } }>;
  updateUser(attributes: { password: string }): AuthResult;
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// Only a failed connection is reported; it says nothing about the address.
const isOffline = (error: AuthError) => error?.name === 'AuthRetryableFetchError' || error?.status === 0;

export type RecoveryRequestResult = { ok: boolean; message: string };

// Sends the recovery e-mail. Supabase answers differently for unknown addresses, a failed mail delivery or the
// per-address resend limit; all of them end in the same neutral confirmation, so the page leaks nothing.
export async function requestPasswordReset(auth: RecoveryAuth, email: string, origin: string): Promise<RecoveryRequestResult> {
  const address = email.trim();
  if (!EMAIL_PATTERN.test(address)) return { ok: false, message: RECOVERY_TEXTS.invalidEmail };
  let error: AuthError = null;
  try {
    ({ error } = await auth.resetPasswordForEmail(address, { redirectTo: recoveryRedirectUrl(origin) }));
  } catch (thrown) {
    error = { name: 'AuthRetryableFetchError', message: thrown instanceof Error ? thrown.message : String(thrown) };
  }
  if (isOffline(error)) return { ok: false, message: RECOVERY_TEXTS.offline };
  if (error) console.warn('Passwort-Link angefordert, Supabase meldet:', error.code ?? error.status ?? error.message);
  return { ok: true, message: RECOVERY_TEXTS.sent };
}

export function newPasswordProblem(password: string, repeat: string) {
  if (password.length < NEW_PASSWORD_MIN_LENGTH) return RECOVERY_TEXTS.tooShort;
  if (password.length > NEW_PASSWORD_MAX_LENGTH) return RECOVERY_TEXTS.tooLong;
  if (password !== repeat) return RECOVERY_TEXTS.mismatch;
  return null;
}

// next: the recovery state to keep for another attempt (a verified token becomes a session).
export type NewPasswordResult = { ok: true } | { ok: false; message: string; next: RecoveryReturn };

// Verifies the link if that has not happened yet, then sets the password on the recovery session. The person
// stays signed in with that session; their tenant memberships and roles are untouched.
export async function saveNewPassword(auth: RecoveryAuth, recovery: RecoveryReturn, password: string, repeat: string): Promise<NewPasswordResult> {
  const problem = newPasswordProblem(password, repeat);
  if (problem) return { ok: false, message: problem, next: recovery };
  if (recovery.kind === 'expired' || recovery.kind === 'missing') return { ok: false, message: RECOVERY_TEXTS[recovery.kind], next: recovery };
  try {
    if (recovery.kind === 'token') {
      const { error } = await auth.verifyOtp({ token_hash: recovery.tokenHash, type: 'recovery' });
      if (isOffline(error)) return { ok: false, message: RECOVERY_TEXTS.offline, next: recovery };
      if (error) return { ok: false, message: RECOVERY_TEXTS.expired, next: { kind: 'expired' } };
    } else if (!(await auth.getSession()).data.session) {
      return { ok: false, message: RECOVERY_TEXTS.expired, next: { kind: 'expired' } };
    }
    const session: RecoveryReturn = { kind: 'session' };
    const { error } = await auth.updateUser({ password });
    if (!error) return { ok: true };
    if (isOffline(error)) return { ok: false, message: RECOVERY_TEXTS.offline, next: session };
    if (error.code === 'same_password') return { ok: false, message: RECOVERY_TEXTS.samePassword, next: session };
    if (error.code === 'weak_password') return { ok: false, message: RECOVERY_TEXTS.weakPassword, next: session };
    if (error.status === 401 || error.status === 403 || error.code === 'session_not_found' || error.code === 'session_expired') {
      return { ok: false, message: RECOVERY_TEXTS.expired, next: { kind: 'expired' } };
    }
    return { ok: false, message: RECOVERY_TEXTS.failed, next: session };
  } catch {
    return { ok: false, message: RECOVERY_TEXTS.offline, next: recovery };
  }
}
