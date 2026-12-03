// Mobile number verification by SMS code (docs/HANDYNUMMER_BESTAETIGUNG.md). The shop asks its own Worker to send a
// code (POST /api/phone/send-code with the customer's access token; the Worker holds the SMS key) and checks the code
// with verify_phone_code_v1 directly. get_phone_verification_v1 says whether the operator requires a confirmed number
// for new-customer offers and referral rewards, and what this account has confirmed. Nothing is stored in the browser.
type Fetcher = typeof fetch;
type Rpc = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: unknown }> };

export type PhoneVerificationStatus = { required: boolean; verified: boolean; phone: string | null; pendingPhone: string | null; pendingExpiresAt: number | null };
export type SendResult = { ok: true; phone: string; expiresInSeconds: number } | { ok: false; message: string; retryAfterSeconds: number | null };
export type VerifyResult = { ok: true; phone: string } | { ok: false; message: string; codeEnded: boolean };

export const PHONE_UNAVAILABLE = 'Die Bestätigung per SMS ist gerade nicht verfügbar. Bitte versuche es später erneut.';
export const PHONE_REQUIRED_HINT = 'Bestätige deine Handynummer, damit du Neukunden-Angebote und Prämien bekommst. Pro Person gibt es ein Kundenkonto.';
// How long the shop waits before it offers to send another code (the server's limits stay the authority).
export const RESEND_SECONDS = 60;

// A German mobile number in E.164, or null; the same rule as normalize_mobile_e164 in the database.
export function normalizeMobile(input: string): string | null {
  if (input.length > 40) return null;
  const s = input.replace(/[\s()./-]/g, '');
  const n = (s.startsWith('+') ? s : s.startsWith('00') ? `+${s.slice(2)}` : s.startsWith('0') ? `+49${s.slice(1)}` : '').replace(/^\+490/, '+49');
  return /^\+491[5-7][0-9]{8,9}$/.test(n) ? n : null;
}

// +4915123456789 -> +49 1512 3456789 (prefix of four digits, then the rest).
export function formatMobile(e164: string): string {
  const m = /^\+49(1[5-7][0-9]{2})([0-9]+)$/.exec(e164);
  return m ? `+49 ${m[1]} ${m[2]}` : e164;
}

// Asked once per page load; an error counts as switched off.
let enabledOnce: Promise<boolean> | null = null;
export function phoneVerificationEnabled(fetcher: Fetcher = fetch): Promise<boolean> {
  enabledOnce ??= fetcher('/api/phone/status').then(async res => res.ok && (await res.json())?.enabled === true).catch(() => false);
  return enabledOnce;
}
export function resetPhoneVerificationStatus() { enabledOnce = null; }

export async function loadPhoneVerification(supabase: Rpc, tenantId: string): Promise<PhoneVerificationStatus | null> {
  try {
    const { data, error } = await supabase.rpc('get_phone_verification_v1', { p_tenant_id: tenantId });
    const v = data as Record<string, unknown> | null;
    if (error || !v || typeof v.required !== 'boolean') return null;
    const text = (x: unknown) => (typeof x === 'string' && x ? x : null);
    const expires = text(v.pendingExpiresAt);
    return { required: v.required, verified: v.verified === true, phone: text(v.phone), pendingPhone: text(v.pendingPhone),
      pendingExpiresAt: expires && Number.isFinite(Date.parse(expires)) ? Date.parse(expires) : null };
  } catch {
    return null;
  }
}

export async function sendPhoneCode(tenantId: string, phone: string, accessToken: string, fetcher: Fetcher = fetch): Promise<SendResult> {
  if (!normalizeMobile(phone)) return { ok: false, message: 'Bitte gib eine deutsche Handynummer an, z. B. 0151 23456789.', retryAfterSeconds: null };
  try {
    const res = await fetcher('/api/phone/send-code', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({ tenantId, phone }) });
    const data = await res.json().catch(() => null) as Record<string, unknown> | null;
    if (res.ok && data?.sent === true && typeof data.phone === 'string')
      return { ok: true, phone: data.phone, expiresInSeconds: Number.isInteger(data.expiresInSeconds) ? data.expiresInSeconds as number : 600 };
    const retry = Number(res.headers.get('retry-after'));
    return { ok: false, message: typeof data?.error === 'string' ? data.error : PHONE_UNAVAILABLE, retryAfterSeconds: Number.isInteger(retry) && retry > 0 ? retry : null };
  } catch {
    return { ok: false, message: PHONE_UNAVAILABLE, retryAfterSeconds: null };
  }
}

// German text for verify_phone_code_v1's answers.
export function verifyText(status: string, attemptsLeft: number | null): string {
  switch (status) {
    case 'invalid_code': return 'Bitte gib den 6-stelligen Code aus der SMS ein.';
    case 'wrong_code': return attemptsLeft === 1 ? 'Der Code stimmt nicht. Du hast noch einen Versuch.' : `Der Code stimmt nicht. Du hast noch ${attemptsLeft ?? 'einige'} Versuche.`;
    case 'too_many_attempts': return 'Der Code wurde zu oft falsch eingegeben. Bitte fordere einen neuen Code an.';
    case 'no_code': return 'Der Code ist abgelaufen. Bitte fordere einen neuen Code an.';
    case 'phone_taken': return 'Diese Handynummer ist bereits mit einem anderen Kundenkonto bestätigt. Pro Person ist nur ein Kundenkonto möglich.';
    case 'no_customer': return 'Dein Kundenkonto wurde nicht gefunden. Bitte melde dich erneut an.';
    default: return 'Der Code konnte nicht geprüft werden. Bitte versuche es erneut.';
  }
}

export async function verifyPhoneCode(supabase: Rpc, tenantId: string, code: string): Promise<VerifyResult> {
  const digits = code.replace(/\s/g, '');
  if (!/^[0-9]{6}$/.test(digits)) return { ok: false, message: verifyText('invalid_code', null), codeEnded: false };
  try {
    const { data, error } = await supabase.rpc('verify_phone_code_v1', { p_tenant_id: tenantId, p_code: digits });
    const v = data as Record<string, unknown> | null;
    if (error || !v || typeof v.status !== 'string') return { ok: false, message: verifyText('', null), codeEnded: false };
    if (v.status === 'verified' && typeof v.phone === 'string') return { ok: true, phone: v.phone };
    return { ok: false, message: verifyText(v.status, Number.isInteger(v.attemptsLeft) ? v.attemptsLeft as number : null),
      codeEnded: ['too_many_attempts', 'no_code', 'phone_taken'].includes(v.status) };
  } catch {
    return { ok: false, message: verifyText('', null), codeEnded: false };
  }
}

// The hint of the cart and the checkout when a new-customer offer waits for the confirmed number (quote reason
// needs_verified_phone), or null.
export function phoneOfferHint(notApplied: readonly { reason: string; label: string; source: string }[] | undefined): string | null {
  const waiting = (notApplied ?? []).filter(n => n.reason === 'needs_verified_phone');
  if (!waiting.length) return null;
  const label = waiting.find(n => n.source === 'automatic')?.label ?? waiting[0].label;
  return `„${label}“ gibt es mit bestätigter Handynummer: Mein Konto → Daten → Handynummer bestätigen.`;
}
