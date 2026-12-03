// Star PassPRNT URL scheme for iPad Safari → Bluetooth mPOP (docs/THEKE.md).
// Fiscal path: https URL of our short-lived print-file endpoint (narrow HTML from HelloCash invoice JSON).
// Kitchen tickets for unpaid online cash/card use html= (non-fiscal). PassPRNT talks to the printer. Spec:
// https://star-m.jp/products/s_print/sdk/passprnt/manual/ios/en/data_specifications.html
//
// back= (required, RFC3986-encoded) is the callback after print — for the web admin that is the current
// https page (window.location.href). Works with url= / html= and nopreview. iOS may open the callback in a
// new Safari tab rather than restoring the same one; no custom app scheme is required for https admin.

export type PassPrntPayload =
  | { kind: 'url'; url: string }
  | { kind: 'html'; html: string };

const HTTPS = /^https:\/\/\S{1,1990}$/;
const FALLBACK_ADMIN_BACK = 'https://admin.koefteman.example/';

/** mPOP / 58 mm paper: Star size `2` = 384 dots (48 mm printable). `2w7` is not defined for mPOP. */
export const PASSPRNT_SIZE_MPOP = '2';

export type PassPrntCallback = { code: number | null; message: string | null };

const DRAWER_ONLY_MARKER = 'passprnt_drawer';
const CALLBACK_PARAMS = ['passprnt_code', 'passprnt_message', DRAWER_ONLY_MARKER];

/**
 * Reads Star PassPRNT callback query params (`passprnt_code` / `passprnt_message`, §3.4). A return from a
 * drawer-only call (back= marked with passprnt_drawer) is not a print result and reads as no callback.
 */
export function readPassPrntCallback(href: string): PassPrntCallback {
  try {
    const u = new URL(href);
    if (u.searchParams.has(DRAWER_ONLY_MARKER)) return { code: null, message: null };
    const raw = u.searchParams.get('passprnt_code');
    const message = u.searchParams.get('passprnt_message');
    const code = raw != null && raw !== '' && Number.isFinite(Number(raw)) ? Number(raw) : null;
    return { code, message: message && message.trim() ? message : null };
  } catch {
    return { code: null, message: null };
  }
}

/**
 * True only when the PassPRNT message itself names empty paper / Rolle leer.
 * Generic offline (codes 5/7) is not treated as paper empty — cover open and other faults look the same.
 */
export function isPassPrntPaperEmpty(callback: PassPrntCallback): boolean {
  const m = (callback.message ?? '').toLowerCase();
  if (!m) return false;
  return /paper\s*(empty|end)|out\s*of\s*paper|no\s*paper|receipt\s*paper\s*empty|rolle\s*leer|papier\s*(leer|ende|fehlt)|kein\s*papier/.test(m);
}

/** User-facing hint only for a known paper-empty callback; otherwise null (do not invent causes). */
export function passPrntPaperEmptyHint(callback: PassPrntCallback): string | null {
  if (!isPassPrntPaperEmpty(callback)) return null;
  return 'Rolle leer — bitte Papier nachlegen und erneut drucken.';
}

/** Removes passprnt_* from the current URL via history.replaceState (keeps path/other query). */
export function clearPassPrntCallbackFromLocation(): void {
  if (typeof window === 'undefined' || !window.location?.href || !window.history?.replaceState) return;
  try {
    const u = new URL(window.location.href);
    if (!CALLBACK_PARAMS.some(p => u.searchParams.has(p))) return;
    for (const p of CALLBACK_PARAMS) u.searchParams.delete(p);
    window.history.replaceState(window.history.state, '', u.toString());
  } catch { /* ignore */ }
}

/**
 * Current admin page for PassPRNT `back=` (Star §3.3.16). Strips prior passprnt_* callback params so they
 * do not accumulate across reprints. Falls back to the admin origin when window is unavailable.
 */
export function currentAdminPassPrntBackUrl(): string {
  if (typeof window === 'undefined' || !window.location?.href) return FALLBACK_ADMIN_BACK;
  try {
    const u = new URL(window.location.href);
    for (const p of CALLBACK_PARAMS) u.searchParams.delete(p);
    return u.toString();
  } catch {
    return window.location.href || FALLBACK_ADMIN_BACK;
  }
}

/**
 * Cash drawer of the mPOP (Star §3.3.5 `drawer`): `after` opens it after printing, `off` keeps it shut. Always sent,
 * because without it PassPRNT falls back to its own Configuration setting and opens the drawer on every bon.
 */
export type PassPrntDrawer = 'off' | 'after';

/** Builds `starpassprnt://v1/print/nopreview?...`. Always sets size for mPOP and the drawer (default shut). Only one of url/html. */
export function buildStarPassPrntUri(payload: PassPrntPayload, backUrl: string, size = PASSPRNT_SIZE_MPOP, drawer: PassPrntDrawer = 'off'): string {
  const back = encodeURIComponent(backUrl);
  const sizeQ = `&size=${encodeURIComponent(size)}&drawer=${drawer === 'after' ? 'after' : 'off'}`;
  if (payload.kind === 'url') {
    if (!HTTPS.test(payload.url)) throw new Error('passprnt_url_invalid');
    return `starpassprnt://v1/print/nopreview?back=${back}&url=${encodeURIComponent(payload.url)}${sizeQ}`;
  }
  if (typeof payload.html !== 'string' || !payload.html.trim()) throw new Error('passprnt_html_invalid');
  return `starpassprnt://v1/print/nopreview?back=${back}&html=${encodeURIComponent(payload.html)}${sizeQ}`;
}

/**
 * Drawer-only call (Star §3.3.5 / §3.3.22-24 *1): `drawer=ahead` without html, pdf or url opens the mPOP cash drawer and
 * prints nothing; `cut=nocut` (§3.3.20) also keeps the paper from feeding. No sale, no receipt (Theke "Kassenlade öffnen").
 */
export function buildStarPassPrntDrawerUri(backUrl: string): string {
  let back = backUrl;
  try {
    const u = new URL(backUrl);
    u.searchParams.set(DRAWER_ONLY_MARKER, '1');
    back = u.toString();
  } catch { /* keep backUrl */ }
  return `starpassprnt://v1/print/nopreview?back=${encodeURIComponent(back)}&drawer=ahead&cut=nocut`;
}

/** Opens PassPRNT via the custom URL scheme (same browsing context). Caller must handle missing app / cancel. */
export function openStarPassPrnt(uri: string): void {
  if (typeof window === 'undefined') return;
  window.location.href = uri;
}
