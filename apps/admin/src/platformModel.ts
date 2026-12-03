// Platform console (superadmin ship A, migration 202611012341, docs/PLATTFORM_KONSOLE.md). The console is its own area
// of the admin under /plattform (PlatformShell.tsx), with its own sidebar and without a business: no business picker,
// no business navigation, no business data or live updates. Only users in platform_admins get into it, and its pages
// open only after the second factor (TOTP, Supabase MFA): the database answers the console RPCs only for a platform
// admin whose session is at aal2. The console reads the list of businesses and the platform health (counts, no
// customer data); it never opens a business's data. Every call is audited in platform_audit_events (source admin_ui).

// The pages of the platform area and their addresses (reload and deep links: the Worker answers every path that is
// not a file with the app, wrangler.jsonc not_found_handling).
export const PLATFORM_VIEWS = ['platformTenants', 'platformHealth', 'platformUsta'] as const;
export type PlatformView = typeof PLATFORM_VIEWS[number];
export const isPlatformView = (value: unknown): value is PlatformView => (PLATFORM_VIEWS as readonly unknown[]).includes(value);
export const PLATFORM_LABELS: Record<PlatformView, string> = { platformTenants: 'Betriebe', platformHealth: 'Systemzustand', platformUsta: 'Usta-Testküche' };
export const PLATFORM_PATH = '/plattform';
const PLATFORM_PATHS: Record<PlatformView, string> = { platformTenants: PLATFORM_PATH, platformHealth: `${PLATFORM_PATH}/systemzustand`,
  platformUsta: `${PLATFORM_PATH}/usta-testkueche` };
export const platformPathOf = (view: PlatformView) => PLATFORM_PATHS[view];
// "/plattform", "/plattform/" and everything below it belong to the platform area; "/plattformx" does not.
export const isPlatformPath = (pathname: string) => /^\/plattform(\/|$)/i.test(pathname);
// The page for an address in the area; an unknown sub-path opens Betriebe.
export function platformViewOf(pathname: string): PlatformView {
  const path = pathname.replace(/\/+$/, '').toLowerCase();
  return PLATFORM_VIEWS.find(view => PLATFORM_PATHS[view] === path) ?? 'platformTenants';
}

// The signed-in user's own state (platform_admin_status_v1): listed = a platform_admins row; active = listed and aal2.
export type PlatformStatus = { listed: boolean; aal: string; active: boolean };
export const NOT_LISTED: PlatformStatus = { listed: false, aal: 'aal1', active: false };

type RpcError = { code?: string; message?: string } | null;
type Db = { rpc(name: string, args?: Record<string, unknown>): PromiseLike<{ data: unknown; error: RpcError }> };

export async function loadPlatformStatus(db: Db): Promise<PlatformStatus> {
  try {
    const { data, error } = await db.rpc('platform_admin_status_v1');
    const v = data as Partial<PlatformStatus> | null;
    if (error || !v || typeof v !== 'object') return NOT_LISTED;
    return { listed: v.listed === true, aal: typeof v.aal === 'string' ? v.aal : 'aal1', active: v.active === true };
  } catch { return NOT_LISTED; }
}

// What the platform area shows for the signed-in user: 'checking' while the own state loads, 'console' for a platform
// admin (the console itself still asks for the second factor), 'refused' for everybody else, who is sent to the business
// area instead and never sees platform UI.
export type PlatformAccess = 'checking' | 'console' | 'refused';
export function platformAccess(status: PlatformStatus, checked: boolean): PlatformAccess {
  if (!checked) return 'checking';
  return status.listed ? 'console' : 'refused';
}

// ---------------------------------------------------------------------------------------------
// Second factor. The step the console shows before it opens: ready (aal2), verify (a TOTP factor exists: enter the
// code), enrol (no factor yet: scan the QR code, then enter the code).
// ---------------------------------------------------------------------------------------------
export type MfaStep = 'ready' | 'verify' | 'enrol';
export type MfaFactor = { id: string; factor_type?: string; status?: string; friendly_name?: string };
export function mfaStep(status: PlatformStatus, factors: readonly MfaFactor[]): MfaStep {
  if (status.active) return 'ready';
  return factors.some(f => f.factor_type === 'totp' && f.status === 'verified') ? 'verify' : 'enrol';
}
export const verifiedTotp = (factors: readonly MfaFactor[]) => factors.find(f => f.factor_type === 'totp' && f.status === 'verified') ?? null;
// Factors of an enrolment that was never finished; removed before a new one, since Supabase refuses a second factor with
// the same name.
export const unfinishedTotp = (factors: readonly MfaFactor[]) => factors.filter(f => f.factor_type === 'totp' && f.status !== 'verified');
export const MFA_FRIENDLY_NAME = 'Köfteman Plattform';

// A six-digit code from the authenticator app; spaces are ignored ("123 456").
export const normalizeTotpCode = (value: string) => value.replace(/\s+/g, '');
export const isTotpCode = (value: string) => /^\d{6}$/.test(normalizeTotpCode(value));

// German text for an error of supabase.auth.mfa (enrol, challenge, verify).
export function mfaErrorMessage(error: { code?: string; message?: string; status?: number } | null | undefined): string {
  const code = error?.code ?? '';
  const message = error?.message ?? '';
  if (/not_enabled|enroll_not_enabled|disabled/i.test(code) || /disabled|not enabled/i.test(message))
    return 'Die Zwei-Faktor-Anmeldung (TOTP) ist im Supabase-Projekt nicht eingeschaltet. Das ist ein Betriebsschritt, siehe docs/PLATTFORM_KONSOLE.md.';
  if (code === 'mfa_verification_failed' || /invalid totp|verification failed|invalid code/i.test(message))
    return 'Der Code stimmt nicht. Bitte den aktuellen Code aus der Authenticator-App eingeben.';
  if (code === 'mfa_challenge_expired' || /expired/i.test(message)) return 'Der Code ist abgelaufen. Bitte den aktuellen Code eingeben.';
  if (code === 'over_request_rate_limit' || error?.status === 429) return 'Zu viele Versuche. Bitte kurz warten und erneut versuchen.';
  return 'Die Bestätigung hat nicht geklappt. Bitte erneut versuchen.';
}

// ---------------------------------------------------------------------------------------------
// Console data.
// ---------------------------------------------------------------------------------------------
// shopTheme: the shop design preset (ship C, migration 202611021201, docs/SHOP_DESIGN.md).
export type PlatformTenant = { id: string; name: string; slug: string; domain: string | null; isActive: boolean; createdAt: string; shopTheme?: ShopTheme };

// The shop designs a platform admin can choose for a business: presets defined in the shop's code
// (apps/ordering/src/themes), no free colours. Same values as the check on tenants.shop_theme.
export const SHOP_THEMES = [
  { value: 'papier', label: 'Papier' },
  { value: 'mint', label: 'Mint' },
] as const;
export type ShopTheme = typeof SHOP_THEMES[number]['value'];
export const isShopTheme = (value: unknown): value is ShopTheme => SHOP_THEMES.some(t => t.value === value);
// A business without the column (migration not applied yet) shows the default.
export const shopThemeOf = (t: PlatformTenant): ShopTheme => isShopTheme(t.shopTheme) ? t.shopTheme : 'papier';
// The label of a business's shop design ("Papier", "Mint"), e.g. in the "Was fehlt" sheet.
export const shopDesignLabel = (t: PlatformTenant): string => SHOP_THEMES.find(o => o.value === shopThemeOf(t))!.label;
export type HealthCounts = {
  checkoutStuck: number; checkoutNeedsReview: number; paymentAlertsOpen: number; outboxFailed: number; outboxStuck: number;
  ordersUnacknowledged: number; reconciliationOverdue: number;
};
export type HealthTenant = HealthCounts & { tenantId: string; name: string; isActive: boolean; lastReconciledAt?: string | null };
export type HealthJobs = {
  notificationSweeperLastRunAt: string | null; opsAlertsLastRunAt: string | null; opsAlertsLastFinishedAt: string | null;
  opsAlertsMailFailed: number; lastReconciledAt: string | null;
};
export type PlatformHealth = { generatedAt: string; thresholds: Record<string, number>; jobs: HealthJobs | null; tenants: HealthTenant[] };
export type ConsoleResult<T> = { data: T | null; error: string | null; locked: boolean };

export function consoleErrorMessage(error: RpcError): string {
  if (error?.code === '42501') return 'Die Plattform-Konsole braucht die Bestätigung mit dem zweiten Faktor.';
  return 'Die Daten konnten nicht geladen werden. Bitte erneut versuchen.';
}

async function consoleCall<T>(db: Db, name: string, args?: Record<string, unknown>): Promise<ConsoleResult<T>> {
  try {
    const { data, error } = args ? await db.rpc(name, args) : await db.rpc(name);
    if (error) return { data: null, error: consoleErrorMessage(error), locked: error.code === '42501' };
    return { data: data as T, error: null, locked: false };
  } catch { return { data: null, error: 'Keine Verbindung. Bitte erneut versuchen.', locked: false }; }
}
export const loadPlatformTenants = (db: Db) => consoleCall<PlatformTenant[]>(db, 'platform_tenants_v1');
export const loadPlatformHealth = (db: Db) => consoleCall<PlatformHealth>(db, 'platform_health_v1');

// Sets a business's shop design (platform_set_tenant_shop_theme_v1, audited). 42501 locks the console again.
export async function setTenantShopTheme(db: Db, tenantId: string, theme: ShopTheme): Promise<ConsoleResult<{ id: string; shopTheme: ShopTheme }>> {
  try {
    const { data, error } = await db.rpc('platform_set_tenant_shop_theme_v1', { p_tenant_id: tenantId, p_theme: theme });
    if (error) return { data: null, locked: error.code === '42501',
      error: error.code === '42501' ? consoleErrorMessage(error) : 'Das Shop-Design konnte nicht gespeichert werden. Bitte erneut versuchen.' };
    return { data: data as { id: string; shopTheme: ShopTheme }, error: null, locked: false };
  } catch { return { data: null, error: 'Keine Verbindung. Bitte erneut versuchen.', locked: false }; }
}

// The signals of ops_health_snapshot in the order of the tenant's own Systemstatus (OpsAlertSettings).
export const HEALTH_SIGNALS: readonly [keyof HealthCounts, string][] = [
  ['checkoutStuck', 'Online-Zahlungen ohne Abschluss'],
  ['checkoutNeedsReview', 'Zahlungen, die geprüft werden müssen'],
  ['paymentAlertsOpen', 'Zahlungshinweise ohne Entscheidung'],
  ['outboxFailed', 'Fehlgeschlagene Bestell-E-Mails (24 Std.)'],
  ['outboxStuck', 'Hängende Bestell-E-Mails'],
  ['ordersUnacknowledged', 'Nicht angenommene Bestellungen'],
  ['reconciliationOverdue', 'Überfälliger Zahlungsabgleich'],
];
// The open signals of one business: [label, count] for every count above 0.
export function openSignals(t: HealthCounts): [string, number][] {
  return HEALTH_SIGNALS.filter(([key]) => Number(t[key]) > 0).map(([key, label]) => [label, Number(t[key])]);
}
export const openSignalTotal = (t: HealthCounts) => HEALTH_SIGNALS.reduce((sum, [key]) => sum + (Number(t[key]) || 0), 0);

// A job heartbeat is stale when its last run is older than jobStaleMinutes (or it never ran).
export type JobRow = { key: string; label: string; at: string | null; stale: boolean };
export function jobRows(health: PlatformHealth, now = Date.now()): JobRow[] {
  const staleMs = (Number(health.thresholds?.jobStaleMinutes) || 20) * 60_000;
  const j = health.jobs;
  const stale = (at: string | null | undefined) => !at || now - Date.parse(at) > staleMs;
  return [
    { key: 'sweeper', label: 'Bestell-E-Mails (Sweeper)', at: j?.notificationSweeperLastRunAt ?? null, stale: stale(j?.notificationSweeperLastRunAt) },
    { key: 'alerts', label: 'Betriebsalarme', at: j?.opsAlertsLastRunAt ?? null, stale: stale(j?.opsAlertsLastRunAt) },
    { key: 'reconcile', label: 'Zahlungsabgleich', at: j?.lastReconciledAt ?? null, stale: stale(j?.lastReconciledAt) },
  ];
}

export function formatDateTime(value: string | null | undefined) {
  if (!value) return 'noch nie';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// ---------------------------------------------------------------------------------------------
// Betrieb anlegen (ship B, migration 202611020111). The form goes to the admin Worker (POST /api/platform/tenants),
// which checks the second factor under the caller's JWT and creates everything in one transaction: the business with its
// start settings (closed, delivery off, legal texts 'none', AI budget), Usta with the workers (off), optionally the
// assortment of another business (without photos and videos) and the owner invitation, mailed after the commit.
// ---------------------------------------------------------------------------------------------
export const SLUG_MAX = 40;
export const SLUG_PATTERN = /^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/;
const DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const EMAIL_PATTERN = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;

// A slug suggested from the name: lower case, German and Turkish letters spelled out, other characters as dashes.
const SPELLED: Record<string, string> = { ä: 'ae', ö: 'oe', ü: 'ue', ß: 'ss', ç: 'c', ğ: 'g', ı: 'i', ş: 's' };
export function slugFromName(name: string): string {
  return name.toLocaleLowerCase('de-DE').replace(/[äöüßçğış]/g, c => SPELLED[c]).normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, SLUG_MAX).replace(/-+$/g, '');
}
// What the browser sends as the domain: lower case, without scheme, path or trailing dot.
export const normalizeDomain = (value: string) => value.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/\.$/, '');

export type NewTenant = { name: string; slug: string; domain: string; locale: string; ownerEmail: string; copyFrom: string; designPreset: ShopTheme };
export type NewTenantField = keyof NewTenant;
export const EMPTY_NEW_TENANT: NewTenant = { name: '', slug: '', domain: '', locale: 'de', ownerEmail: '', copyFrom: '', designPreset: 'papier' };

// Field errors before sending (the database checks again, e.g. whether a slug or domain is taken).
export function newTenantProblems(form: NewTenant): Partial<Record<NewTenantField, string>> {
  const problems: Partial<Record<NewTenantField, string>> = {};
  const name = form.name.trim();
  if (!name || name.length > 120) problems.name = 'Bitte einen Namen eingeben (höchstens 120 Zeichen).';
  if (!SLUG_PATTERN.test(form.slug.trim())) problems.slug = 'Nur Kleinbuchstaben, Ziffern und Bindestriche, höchstens 40 Zeichen.';
  const domain = normalizeDomain(form.domain);
  if (domain && (domain.length > 253 || !DOMAIN_PATTERN.test(domain))) problems.domain = 'Bitte nur die Domain eingeben, z. B. bestellen.beispiel.de.';
  const email = form.ownerEmail.trim();
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) problems.ownerEmail = 'Bitte eine gültige E-Mail-Adresse eingeben.';
  if (!form.locale) problems.locale = 'Bitte eine Sprache wählen.';
  return problems;
}

// The logo as the form holds it after logoImage.ts prepared it (PNG, JPEG or WebP of at most 512 KB).
export type NewTenantLogo = { type: string; data: string };
export function newTenantPayload(form: NewTenant, logo: NewTenantLogo | null) {
  return {
    name: form.name.trim(), slug: form.slug.trim(), domain: normalizeDomain(form.domain) || null, locale: form.locale,
    ownerEmail: form.ownerEmail.trim(), copyFrom: form.copyFrom || null, designPreset: form.designPreset,
    ...(logo ? { logo } : {}),
  };
}

export type CreatedTenant = {
  tenant: { id: string; name: string; slug: string; domain: string | null };
  copied: { categories: number; products: number; optionGroups: number; menus: number } | null;
  invitation: { id: string; email: string; expiresAt: string; sendCount: number };
  sent: boolean; mailError?: string;
};
export type PlatformPost = (path: string, body: Record<string, unknown>) => Promise<{ ok: boolean; status: number; payload: any }>;
export type CreateResult = { data: CreatedTenant | null; error: string | null; locked: boolean };

// The admin Worker's answer: the business was created (or the link sent again) when it carries a tenant, even if the
// mail failed (then sent is false and mailError explains it).
function platformResult(r: Awaited<ReturnType<PlatformPost>>, fallback: string): CreateResult {
  if (r.payload && typeof r.payload === 'object' && r.payload.tenant && r.payload.invitation) return { data: r.payload as CreatedTenant, error: null, locked: false };
  if (r.status === 0) return { data: null, error: 'Keine Verbindung. Bitte erneut versuchen.', locked: false };
  const locked = r.payload?.code === 'platform_locked';
  return { data: null, error: typeof r.payload?.error === 'string' ? r.payload.error : fallback, locked };
}
export async function createTenant(post: PlatformPost, form: NewTenant, logo: NewTenantLogo | null): Promise<CreateResult> {
  return platformResult(await post('/api/platform/tenants', newTenantPayload(form, logo)), 'Der Betrieb konnte nicht angelegt werden.');
}
export async function resendOwnerInvitation(post: PlatformPost, tenantId: string): Promise<CreateResult> {
  return platformResult(await post('/api/platform/tenants/invitation', { tenantId }), 'Die Einladung konnte nicht erneut gesendet werden.');
}

// The admin UI's PlatformPost: the Worker with the signed-in session's token.
type SessionAuth = { getSession(): PromiseLike<{ data: { session: { access_token?: string } | null } }> };
export function platformPoster(auth: () => SessionAuth | null | undefined, fetcher: typeof fetch = (...args) => fetch(...args)): PlatformPost {
  return async (path, body) => {
    try {
      const session = auth();
      const token = session ? (await session.getSession()).data.session?.access_token : undefined;
      if (!token) return { ok: false, status: 401, payload: { error: 'Bitte melde dich erneut an.' } };
      const res = await fetcher(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      return { ok: res.ok, status: res.status, payload: await res.json().catch(() => ({})) };
    } catch { return { ok: false, status: 0, payload: {} }; }
  };
}

// Base64 of a prepared logo file (browser: Blob.arrayBuffer).
export async function logoPayload(image: Blob, type: string): Promise<NewTenantLogo> {
  const bytes = new Uint8Array(await image.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { type, data: btoa(binary) };
}

// The languages of the owner's invitation and messages (get_my_message_locale_v1 lists the offered ones).
export type MessageLocale = { code: string; nativeName: string };
export const FALLBACK_LOCALES: readonly MessageLocale[] = [{ code: 'de', nativeName: 'Deutsch' }];
export async function loadMessageLocales(db: Db): Promise<MessageLocale[]> {
  try {
    const { data, error } = await db.rpc('get_my_message_locale_v1');
    const list = (data as { available?: unknown } | null)?.available;
    if (error || !Array.isArray(list)) return [...FALLBACK_LOCALES];
    const locales = list.filter((l): l is MessageLocale => typeof l?.code === 'string' && typeof l?.nativeName === 'string');
    return locales.length ? locales : [...FALLBACK_LOCALES];
  } catch { return [...FALLBACK_LOCALES]; }
}

// ---------------------------------------------------------------------------------------------
// Was fehlt (ship D, migration 202611021501): the readiness checklist of one business, read-only and audited. Only
// states come back (done or not, a status word), never secrets; nothing is fixed from here. Usta is information only
// (required: false) and does not count towards done/total.
// ---------------------------------------------------------------------------------------------
export type ReadinessItem = {
  id: string; done: boolean; required: boolean; state: string; domain?: string | null; openDays?: number;
  providers?: Record<string, string>; workersOn?: number; workersTotal?: number; superagentAreas?: number; kitchenAgent?: string;
};
export type TenantReadiness = { tenantId: string; name: string; isActive: boolean; done: number; total: number; items: ReadinessItem[] };
export const loadTenantReadiness = (db: Db, tenantId: string) =>
  consoleCall<TenantReadiness>(db, 'platform_tenant_readiness_v1', { p_tenant_id: tenantId });

// Usta-Bereiche (migration 202611031801): the area switches of one business, read-only and audited
// (platform_tenant_usta_areas_v1). Switching stays SQL on the owner's word (set_usta_area_v1, docs/USTA_BEREICHE.md).
export type UstaAreaState = { area: string; label: string; enabled: boolean; roles: Array<{ role: string; access: 'propose' | 'read' }> };
export type TenantUstaAreas = { tenantId: string; ustaOn: boolean; areas: UstaAreaState[] };
export const loadTenantUstaAreas = (db: Db, tenantId: string) =>
  consoleCall<TenantUstaAreas>(db, 'platform_tenant_usta_areas_v1', { p_tenant_id: tenantId });
const USTA_ROLE_LABEL: Record<string, string> = { owner: 'Inhaber', admin: 'Admin', staff: 'Service', kitchen: 'Küche', cashier: 'Kasse', driver: 'Fahrer' };
// "Usta: an. Sortiment an (Inhaber, Admin) · Bestellungen an (Küche; Kasse lesend) · Öffnungszeiten aus · …"
export function ustaAreasLine(state: TenantUstaAreas): string {
  const areas = (state.areas ?? []).map(a => {
    if (!a.enabled) return `${a.label} aus`;
    const roles = a.roles.map(r => `${USTA_ROLE_LABEL[r.role] ?? r.role}${r.access === 'read' ? ' lesend' : ''}`);
    return `${a.label} an (${roles.length ? roles.join(', ') : 'niemand'})`;
  });
  return `Usta ${state.ustaOn ? 'an' : 'aus'}${state.ustaOn ? '' : ' (alle Bereiche zu)'}. ${areas.join(' · ')}. Schalten nur per SQL auf Wort des Inhabers.`;
}

const INTEGRATION_STATE: Record<string, string> = {
  connected: 'verbunden', pending: 'wird verbunden', error: 'Fehler', disabled: 'abgeschaltet', not_connected: 'nicht verbunden',
};
const integrationState = (state: string | undefined) => INTEGRATION_STATE[state ?? ''] ?? 'nicht verbunden';
const PROVIDER_LABEL: readonly [string, string][] = [['stripe', 'Stripe'], ['paypal', 'PayPal'], ['sumup', 'SumUp']];

// One checklist line per item, German, in the order the database returns them. Unknown items are left out.
export type ReadinessLine = { id: string; label: string; detail: string; done: boolean; required: boolean };
export function readinessLines(readiness: TenantReadiness): ReadinessLine[] {
  const lines: ReadinessLine[] = [];
  for (const item of readiness.items ?? []) {
    const line = (label: string, detail: string) => lines.push({ id: item.id, label, detail, done: item.done === true, required: item.required !== false });
    switch (item.id) {
      case 'owner': line('Inhaber hat die Einladung angenommen', {
        accepted: 'Der Betrieb hat einen Inhaber.', pending: 'Die Einladung ist verschickt und noch offen.',
        expired: 'Die Einladung ist abgelaufen. Bitte eine neue senden.',
      }[item.state] ?? 'Es gibt keine offene Einladung an einen Inhaber.'); break;
      case 'logo': line('Logo hinterlegt', item.done ? 'Das Logo ist gesetzt.' : 'Noch kein Logo. Der Betrieb lädt es unter Einstellungen hoch.'); break;
      case 'icon': line('App-Icon hinterlegt', item.done ? 'Das Icon ist gesetzt.' : 'Noch kein Icon für Browser-Tab und Startbildschirm.'); break;
      case 'domain': line('Domain eingetragen', item.done && item.domain ? item.domain : 'Keine Domain eingetragen: Der Shop ist nicht live. Geprüft wird nur der eingetragene Wert.'); break;
      case 'legal': line('Rechtstexte verbunden', {
        itrk: 'Über IT-Recht Kanzlei verbunden.', manual: 'Eigene Texte eingetragen.',
      }[item.state] ?? 'Noch keine Rechtstexte: Der Shop nimmt keine Bestellungen an.'); break;
      case 'hours': line('Öffnungszeiten eingetragen', item.done ? `An ${item.openDays ?? 0} von 7 Tagen geöffnet.` : 'An allen Tagen geschlossen.'); break;
      case 'payment': line('Zahlungsart verbunden', PROVIDER_LABEL.map(([key, label]) => `${label}: ${integrationState(item.providers?.[key])}`).join(' · ')); break;
      case 'pos': line('Kasse (HelloCash) verbunden', `HelloCash: ${integrationState(item.state)}`); break;
      case 'email': line('E-Mail-Absender bestätigt', {
        verified: 'Die Absenderdomain ist bestätigt.', pending: 'Die Absenderdomain wartet auf die Bestätigung (DNS).',
        error: 'Die Bestätigung der Absenderdomain ist fehlgeschlagen.',
      }[item.state] ?? 'Keine eigene Absenderdomain eingerichtet.'); break;
      case 'usta': line('Usta', `${item.done ? 'An' : 'Aus, solange die KI aus ist'}. Worker an: ${item.workersOn ?? 0} von ${item.workersTotal ?? 0}. `
        + `Küchen-Agent: ${item.kitchenAgent === 'on' ? 'an' : 'aus'}. `
        + `Für den Superagenten freigegeben: ${item.superagentAreas ?? 0} ${item.superagentAreas === 1 ? 'Bereich (IT)' : 'Bereiche (IT immer)'}.`); break;
    }
  }
  return lines;
}

// ---------------------------------------------------------------------------------------------
// Usta-Testküche: candidates from operation (migration 202611031701, docs/USTA_TESTKUECHE.md "Lernen aus dem Betrieb").
// Failed Usta answers, scrubbed by the Worker (no customer data), the business only as a hash, 30 days. The console
// lists them, exports one as the draft of an eval case (packages/agents/evals/cases/<area>/…) and marks it promoted or
// discarded; promotion is the reviewed file in the repository, never an automatic change. Per business the collection
// can be switched off (which deletes that business's candidates).
// ---------------------------------------------------------------------------------------------
export type CandidateStatus = 'new' | 'promoted' | 'discarded';
export type UstaCandidate = {
  id: string; createdAt: string; expiresAt: string; area: 'orders' | 'sortiment' | 'import'; outcome: string; status: CandidateStatus; model: string | null;
  inputTokens: number; outputTokens: number; cacheWriteTokens: number; cacheReadTokens: number; requestText: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>; detail: Record<string, unknown>; reviewedAt?: string | null;
};
export type CandidateTenant = { id: string; name: string; usta: boolean; collecting: boolean };
export type UstaCandidates = { candidates: UstaCandidate[]; counts: Record<CandidateStatus, number>; tenants: CandidateTenant[] };
export const CANDIDATE_STATUS_LABELS: Record<CandidateStatus, string> = { new: 'Neu', promoted: 'Übernommen', discarded: 'Verworfen' };
export const CANDIDATE_AREA_LABELS: Record<UstaCandidate['area'], string> = { orders: 'Bestellungen', sortiment: 'Sortiment', import: 'Import (Foto, PDF, Word)' };
const OUTCOME_LABELS: Record<string, string> = {
  model_refused: 'Modell hat abgelehnt', model_truncated: 'Antwort abgeschnitten', model_invalid_response: 'Unerwartete Antwort', model_rejected: 'Anfrage abgelehnt',
  answer_check_failed: 'Datenschutzprüfung der Antwort', budget_exhausted: 'Monatsbudget erreicht', daily_budget_exhausted: 'Tagesbudget erreicht',
  dropped: 'Vorschläge ausgelassen', rows_missing: 'Zeilen fehlen',
};
export const candidateOutcomeLabel = (outcome: string) => OUTCOME_LABELS[outcome] ?? outcome;

export const loadUstaCandidates = (db: Db, status: CandidateStatus) => consoleCall<UstaCandidates>(db, 'platform_usta_eval_candidates_v1', { p_status: status, p_limit: 100 });
export const reviewUstaCandidate = (db: Db, id: string, status: CandidateStatus) =>
  consoleCall<{ id: string; status: CandidateStatus }>(db, 'platform_review_usta_eval_candidate_v1', { p_id: id, p_status: status });
export const setUstaCandidateCollection = (db: Db, tenantId: string, enabled: boolean) =>
  consoleCall<{ tenantId: string; enabled: boolean; deleted: number }>(db, 'platform_set_usta_eval_candidates_v1', { p_tenant_id: tenantId, p_enabled: enabled });

// The eval area a candidate belongs to by default (the reviewer may move it): the area folder of the catalogue.
const CASE_AREA: Record<UstaCandidate['area'], string> = { orders: 'orders', sortiment: 'sortiment-proposals', import: 'menu-photo-pdf' };
// A candidate as the draft of an eval case (the catalogue's JSON format, packages/agents/evals): the scrubbed question
// and history, the outcome as a note, and expectations still to be written ("expect" holds a placeholder check the
// catalogue refuses until the reviewer replaces it). For an import, the file itself was never kept: the reviewer adds
// an invented fixture.
export function candidateCaseDraft(c: UstaCandidate): Record<string, unknown> {
  const area = CASE_AREA[c.area];
  return {
    id: `${area}.candidate-${c.id.slice(0, 8)}`,
    title: `Aus dem Betrieb: ${candidateOutcomeLabel(c.outcome)} (${c.createdAt.slice(0, 10)})`,
    _candidate: { id: c.id, outcome: c.outcome, model: c.model, detail: c.detail, recordedAt: c.createdAt,
      note: 'Pseudonymisiert und bereinigt. Erwartung (expect) festlegen, Fall im Katalog prüfen und erst dann committen.' },
    ...(c.area === 'import' ? { attachments: [{ pdfText: 'ERSETZEN-erfundene-Karte.txt' }], note: c.requestText }
      : { question: c.requestText, ...(c.history.length ? { history: c.history } : {}) }),
    expect: [{ ok: true }, { TODO_ERWARTUNG_FESTLEGEN: true }],
  };
}
export const candidateFileName = (c: UstaCandidate) => `${CASE_AREA[c.area]}-candidate-${c.id.slice(0, 8)}.json`;
export const candidatesExport = (list: UstaCandidate[]) => `${JSON.stringify(list.map(candidateCaseDraft), null, 1)}\n`;
