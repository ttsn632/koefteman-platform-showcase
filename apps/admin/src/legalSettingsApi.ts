// Client for the tenant-scoped, audited legal-text RPCs (migration 202610151601). The admin UI uses
// exactly these calls, so an API or AI client with a member's JWT has the same capabilities. The database
// refuses to create a provider token for a caller that declares source 'ai'; the source is self-declared
// audit metadata, so this only stops an AI client that labels itself (docs/LEGAL_TEXTS.md).
export type LegalTextType = 'impressum' | 'datenschutz' | 'agb' | 'widerruf';
export type LegalProvider = 'none' | 'manual' | 'itrk';
export type LegalTextInfo = { type: LegalTextType; source: 'manual' | 'itrk'; title: string; receivedAt: string; characters: number };
export type LegalSettings = {
  provider: LegalProvider;
  itrk: { paired: boolean; tokenHint: string | null; tokenCreatedAt: string | null };
  texts: LegalTextInfo[];
  missing: LegalTextType[];
  goLiveReady: boolean;
};

export const LEGAL_TEXT_LABELS: Record<LegalTextType, string> = {
  impressum: 'Impressum', datenschutz: 'Datenschutzerklärung', agb: 'AGB', widerruf: 'Widerrufsbelehrung',
};
export const LEGAL_TEXT_TYPES = Object.keys(LEGAL_TEXT_LABELS) as LegalTextType[];
export const LEGAL_PROVIDER_LABELS: Record<LegalProvider, string> = {
  none: 'Noch nicht eingerichtet', manual: 'Manuell einfügen', itrk: 'IT-Recht Kanzlei München',
};
// The platform endpoint the IT-Recht Kanzlei pushes to (admin Worker, /api/legal/itrk).
export const itrkEndpoint = (origin: string) => `${origin}/api/legal/itrk`;

export function normalizeLegalSettings(raw: any): LegalSettings {
  const provider: LegalProvider = raw?.provider === 'manual' || raw?.provider === 'itrk' ? raw.provider : 'none';
  const types = (value: unknown) => (Array.isArray(value) ? value : []).filter((t): t is LegalTextType => LEGAL_TEXT_TYPES.includes(t));
  return {
    provider,
    itrk: { paired: raw?.itrk?.paired === true, tokenHint: raw?.itrk?.tokenHint ?? null, tokenCreatedAt: raw?.itrk?.tokenCreatedAt ?? null },
    texts: (Array.isArray(raw?.texts) ? raw.texts : []).filter((t: any) => LEGAL_TEXT_TYPES.includes(t?.type)).map((t: any) => ({
      type: t.type, source: t.source === 'itrk' ? 'itrk' : 'manual', title: String(t.title ?? ''), receivedAt: String(t.receivedAt ?? ''), characters: Number(t.characters) || 0,
    })),
    missing: raw ? types(raw.missing) : [...LEGAL_TEXT_TYPES],
    goLiveReady: raw?.goLiveReady === true,
  };
}

// The go-live guard shown in the admin: null when the shop may go live, otherwise why not.
export function legalGoLiveWarning(settings: LegalSettings | null): string | null {
  if (!settings) return null;
  if (settings.goLiveReady) return null;
  if (settings.provider === 'none') return 'Rechtstexte fehlen: Es ist noch keine Quelle für Impressum, Datenschutzerklärung, AGB und Widerrufsbelehrung eingerichtet. Der Shop darf so nicht live gehen.';
  const missing = settings.missing.map(type => LEGAL_TEXT_LABELS[type]).join(', ');
  if (settings.provider === 'itrk' && !settings.itrk.paired) return `IT-Recht Kanzlei ist noch nicht verbunden. Es fehlen: ${missing}. Der Shop darf so nicht live gehen.`;
  return `Es fehlen noch: ${missing}. Der Shop darf so nicht live gehen.`;
}

export function textFor(settings: LegalSettings, type: LegalTextType, source: 'manual' | 'itrk') {
  return settings.texts.find(t => t.type === type && t.source === source) ?? null;
}

async function call(db: any, fn: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw new Error(error.code === '42501' ? 'Nur Inhaber und Admins eines aktiven Betriebs können die Rechtstexte ändern.' : error.message);
  return data;
}

export async function loadLegalSettings(db: any, tenantId: string) {
  return normalizeLegalSettings(await call(db, 'get_tenant_legal_settings_v1', { p_tenant_id: tenantId }));
}
export async function setLegalProvider(db: any, tenantId: string, provider: LegalProvider) {
  return normalizeLegalSettings(await call(db, 'set_tenant_legal_provider_v1', { p_tenant_id: tenantId, p_provider: provider, p_source: 'admin_ui' }));
}
export async function saveManualLegalText(db: any, tenantId: string, type: LegalTextType, title: string, html: string) {
  return normalizeLegalSettings(await call(db, 'save_tenant_legal_text_v1', { p_tenant_id: tenantId, p_type: type, p_title: title, p_html: html, p_source: 'admin_ui' }));
}
export async function createItrkToken(db: any, tenantId: string): Promise<{ token: string; settings: LegalSettings }> {
  const data = await call(db, 'create_legal_provider_token_v1', { p_tenant_id: tenantId, p_provider: 'itrk', p_source: 'admin_ui' });
  return { token: String(data?.token ?? ''), settings: normalizeLegalSettings(data?.settings) };
}
export async function revokeItrkToken(db: any, tenantId: string) {
  return normalizeLegalSettings(await call(db, 'revoke_legal_provider_token_v1', { p_tenant_id: tenantId, p_provider: 'itrk', p_source: 'admin_ui' }));
}
