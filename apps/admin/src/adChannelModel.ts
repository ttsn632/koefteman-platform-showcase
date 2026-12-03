// Werbe-Tracking (docs/WERBE_TRACKING.md): the channels Meta, TikTok, Google Ads and Google Analytics of a restaurant as
// the admin shows them, with the same member RPCs (get_/set_ad_channel_v1, clear_ad_channel_token_v1) and admin Worker
// endpoints (/api/ads/token, /api/ads/test) an API client calls. Only owners and admins change a channel; a caller that
// declares itself as AI may read but not set one. A token is never part of the state, only whether one is stored.
export type AdProvider = 'meta' | 'tiktok' | 'google_ads' | 'google_analytics';
export type AdChannel = {
  provider: AdProvider; status: string; enabled: boolean; pixelId: string | null; conversionLabel: string | null;
  browserEvents: boolean; serverEvents: boolean; advancedMatching: boolean; testMode: boolean; testEventCode: string | null;
  tokenStored: boolean; tokenUpdatedAt: string | null; tokenVerifiedAt: string | null; lastTestAt: string | null; lastTestOk: boolean | null;
  lastError: string | null; supportsToken: boolean; supportsTestCode: boolean;
};
export type AdChannelsState = { channels: AdChannel[]; canEdit: boolean };
export type AdForm = {
  pixelId: string; conversionLabel: string; enabled: boolean; browserEvents: boolean; serverEvents: boolean;
  advancedMatching: boolean; testMode: boolean; testEventCode: string;
};

export const AD_PROVIDERS: AdProvider[] = ['meta', 'tiktok', 'google_ads', 'google_analytics'];
// Google Ads and Google Analytics: Google tag in the browser only (no token, no server events, no test code).
export const isGoogle = (provider: AdProvider) => provider === 'google_ads' || provider === 'google_analytics';
export const AD_NAMES: Record<AdProvider, { name: string; description: string }> = {
  meta: { name: 'Meta (Facebook/Instagram)', description: 'Werbung messen: Meta Pixel und Conversions API' },
  tiktok: { name: 'TikTok', description: 'Werbung messen: TikTok Pixel und Events API' },
  google_ads: { name: 'Google Ads', description: 'Werbung messen: Conversion-Tracking mit Consent Mode' },
  google_analytics: { name: 'Google Analytics', description: 'Statistik: Google Analytics 4 mit Consent Mode' },
};
// What the ID is called at the provider.
export const PIXEL_LABELS: Record<AdProvider, string> = { meta: 'Dataset-ID (Pixel-ID)', tiktok: 'Pixel-Code', google_ads: 'Conversion-ID', google_analytics: 'Mess-ID' };
const PIXEL_PATTERNS: Record<AdProvider, RegExp> = { meta: /^[0-9]{6,20}$/, tiktok: /^[A-Za-z0-9]{8,40}$/, google_ads: /^AW-[0-9]{6,20}$/, google_analytics: /^G-[A-Z0-9]{4,20}$/ };
const PIXEL_HINTS: Record<AdProvider, string> = {
  meta: 'Die Dataset-ID besteht nur aus Ziffern (Events Manager → Datenquellen → Einstellungen).',
  tiktok: 'Der Pixel-Code besteht aus Buchstaben und Ziffern (Events Manager → Web-Ereignisse).',
  google_ads: 'Die Conversion-ID beginnt mit „AW-“ und Ziffern (Ziele → Conversions → Tag einrichten).',
  google_analytics: 'Die Mess-ID beginnt mit „G-“, dann Großbuchstaben und Ziffern (Verwaltung → Datenstreams → Web).',
};
const LABEL_PATTERN = /^[A-Za-z0-9_-]{4,64}$/;
const TEST_CODE_PATTERN = /^[A-Za-z0-9_-]{4,64}$/;
const ERROR_LABELS: Record<string, string> = {
  token_invalid: 'Zugriffsschlüssel abgelehnt', pixel_unknown: 'ID unbekannt oder nicht freigegeben', rejected: 'Testereignis abgelehnt',
};
const REFUSALS: Record<string, string> = {
  invalid_pixel_id: 'Diese ID hat nicht das richtige Format.',
  invalid_conversion_label: 'Das Conversion-Label hat nicht das richtige Format.',
  invalid_test_event_code: 'Der Test-Code hat nicht das richtige Format.',
  test_code_missing: 'Für den Testmodus bitte den Test-Code eintragen.',
  pixel_id_missing: 'Zum Einschalten bitte zuerst die ID eintragen.',
  not_supported: 'Google Ads und Google Analytics haben keine Server-Ereignisse und keinen Testmodus.',
  ai_not_allowed: 'Werbe- und Statistik-Kanäle ändern nur Inhaber und Admins selbst im Admin.',
};

// The card label: not set up, an error from the last test, switched off, a token missing for server events, or on.
export function adCardStatus(channel: AdChannel | null | undefined): string {
  if (!channel?.pixelId) return 'Nicht verbunden';
  if (channel.lastError) return 'Fehler';
  if (!channel.enabled) return 'Ausgeschaltet';
  if (channel.supportsToken && channel.serverEvents && !channel.tokenStored) return 'Aktion erforderlich';
  return 'Verbunden';
}

// One line under the card: the ID, test mode, and what needs a human.
export function adCardDetail(channel: AdChannel | null | undefined): string | null {
  if (!channel?.pixelId) return null;
  const parts = [`${PIXEL_LABELS[channel.provider]} ${channel.pixelId}`];
  if (channel.testMode) parts.push('Testmodus an');
  if (channel.lastError) parts.push(ERROR_LABELS[channel.lastError] ?? channel.lastError);
  else if (channel.enabled && channel.supportsToken && channel.serverEvents && !channel.tokenStored) parts.push('Zugriffsschlüssel fehlt');
  return parts.join(' · ');
}

export function formOf(channel: AdChannel): AdForm {
  return {
    pixelId: channel.pixelId ?? '', conversionLabel: channel.conversionLabel ?? '', enabled: channel.enabled, browserEvents: channel.browserEvents,
    serverEvents: channel.serverEvents, advancedMatching: channel.advancedMatching, testMode: channel.testMode, testEventCode: channel.testEventCode ?? '',
  };
}

// What keeps the form from saving, in German; the database checks the same again.
export function formProblem(provider: AdProvider, form: AdForm): string | null {
  const pixelId = form.pixelId.trim();
  if (pixelId && !PIXEL_PATTERNS[provider].test(pixelId)) return PIXEL_HINTS[provider];
  if (provider === 'google_ads' && form.conversionLabel.trim() && !LABEL_PATTERN.test(form.conversionLabel.trim())) return REFUSALS.invalid_conversion_label;
  if (form.enabled && (!pixelId || (provider === 'google_ads' && !form.conversionLabel.trim()))) {
    return provider === 'google_ads' ? 'Zum Einschalten bitte Conversion-ID und Conversion-Label eintragen.' : REFUSALS.pixel_id_missing;
  }
  if (!isGoogle(provider)) {
    if (form.testEventCode.trim() && !TEST_CODE_PATTERN.test(form.testEventCode.trim())) return REFUSALS.invalid_test_event_code;
    if (form.testMode && !form.testEventCode.trim()) return REFUSALS.test_code_missing;
  }
  return null;
}

// The arguments of set_ad_channel_v1 for the whole form ('' clears a text). Google Ads and Google Analytics send no
// server or test fields; Google Analytics no label and no advanced matching either.
export function setArgs(tenantId: string, provider: AdProvider, form: AdForm) {
  const google = isGoogle(provider);
  return {
    p_tenant_id: tenantId, p_provider: provider, p_pixel_id: form.pixelId.trim(), p_enabled: form.enabled, p_browser: form.browserEvents,
    p_server: google ? null : form.serverEvents, p_advanced_matching: provider === 'google_analytics' ? null : form.advancedMatching, p_test_mode: google ? null : form.testMode,
    p_test_event_code: google ? null : form.testEventCode.trim(), p_conversion_label: provider === 'google_ads' ? form.conversionLabel.trim() : null, p_source: 'admin_ui',
  };
}

// Why "Testereignis senden" is not possible yet, or null when it is.
export function testBlocker(channel: AdChannel): string | null {
  if (!channel.supportsTestCode) return `${AD_NAMES[channel.provider].name} hat keinen Test-Code. Geprüft wird im Browser mit dem Google Tag Assistant.`;
  if (!channel.pixelId) return `Bitte zuerst die ${PIXEL_LABELS[channel.provider]} speichern.`;
  if (!channel.tokenStored) return 'Bitte zuerst den Zugriffsschlüssel hinterlegen.';
  if (!channel.testMode || !channel.testEventCode) return 'Bitte zuerst den Testmodus mit dem Test-Code aus „Ereignisse testen“ speichern.';
  return null;
}

export function refusalMessage(error: { hint?: string | null; code?: string | null; message?: string } | null | undefined, fallback: string): string {
  if (error?.hint === 'ai_not_allowed') return REFUSALS.ai_not_allowed;
  if (error?.code === '42501') return 'Für diesen Betrieb fehlt die Berechtigung.';
  return (error?.hint && REFUSALS[error.hint]) || fallback;
}

export function formatTime(value: string | null | undefined): string {
  if (!value) return '–';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '–' : date.toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
}

export async function loadAdChannels(db: any, tenantId: string): Promise<AdChannelsState> {
  const { data, error } = await db.rpc('get_ad_channels_v1', { p_tenant_id: tenantId, p_source: 'admin_ui' });
  if (error) throw new Error(refusalMessage(error, 'Werbe-Kanäle konnten nicht geladen werden.'));
  return data as AdChannelsState;
}

export async function saveAdChannel(db: any, tenantId: string, provider: AdProvider, form: AdForm): Promise<AdChannel> {
  const { data, error } = await db.rpc('set_ad_channel_v1', setArgs(tenantId, provider, form));
  if (error) throw new Error(refusalMessage(error, 'Speichern fehlgeschlagen.'));
  return data as AdChannel;
}

export async function clearAdToken(db: any, tenantId: string, provider: AdProvider): Promise<AdChannel> {
  const { data, error } = await db.rpc('clear_ad_channel_token_v1', { p_tenant_id: tenantId, p_provider: provider, p_source: 'admin_ui' });
  if (error) throw new Error(refusalMessage(error, 'Zugriffsschlüssel konnte nicht entfernt werden.'));
  return data as AdChannel;
}

// The state with one channel replaced.
export function withChannel(state: AdChannelsState, channel: AdChannel): AdChannelsState {
  return { ...state, channels: state.channels.map(c => (c.provider === channel.provider ? channel : c)) };
}
