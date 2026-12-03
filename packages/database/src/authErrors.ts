// Supabase Auth errors shown at sign-in and sign-up, shared by every app that signs people in (shop and admin).
// Supabase limits sign-ins, sign-ups and recovery mails per client address and per e-mail address
// (docs/MISSBRAUCHSSCHUTZ.md); a request over that limit is answered with HTTP 429.

export const AUTH_TEXTS = {
  rateLimited: 'Zu viele Versuche in kurzer Zeit. Bitte warte ein paar Minuten und versuche es dann erneut.',
  // Says nothing about whether the address has an account.
  invalidCredentials: 'E-Mail-Adresse oder Passwort ist falsch.',
} as const;

type AuthError = { message?: string; code?: string; status?: number } | null | undefined;

const RATE_LIMIT_CODES = new Set(['over_request_rate_limit', 'over_email_send_rate_limit', 'over_sms_send_rate_limit']);

export function isAuthRateLimited(error: AuthError) {
  return Boolean(error && (error.status === 429 || (error.code && RATE_LIMIT_CODES.has(error.code))));
}

// The German text for a sign-in or sign-up error; other errors keep Supabase's own message.
export function authErrorText(error: AuthError) {
  if (isAuthRateLimited(error)) return AUTH_TEXTS.rateLimited;
  if (error?.code === 'invalid_credentials') return AUTH_TEXTS.invalidCredentials;
  return error?.message || 'Anmeldung fehlgeschlagen. Bitte erneut versuchen.';
}
