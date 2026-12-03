// Client for the tenant-scoped, audited abuse-protection RPCs (migration 202610191701, docs/MISSBRAUCHSSCHUTZ.md).
// The admin UI uses exactly these calls, so an API or AI client with a member's JWT has the same capabilities.

export type OrderLimitRule = { subject: 'ip'; maxHits: number; windowSeconds: number };
export type AbuseProtectionState = {
  custom: boolean;
  rules: OrderLimitRule[];
  defaults: OrderLimitRule[];
  denied: { last24h: number; last7d: number };
  expiredUnpaidOrders7d: number;
  canEdit: boolean;
};
type RpcClient = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> };

export const MAX_RULES = 3;
export const MAX_HITS = 1000;
export const WINDOW_OPTIONS = [600, 1800, 3600, 21600, 86400];

export function windowLabel(seconds: number) {
  if (seconds % 86400 === 0) return seconds === 86400 ? '24 Std.' : `${seconds / 86400} Tage`;
  if (seconds % 3600 === 0) return seconds === 3600 ? '1 Std.' : `${seconds / 3600} Std.`;
  if (seconds % 60 === 0) return `${seconds / 60} Min.`;
  return `${seconds} Sek.`;
}

// The window choices for a rule: the fixed options plus the rule's own value when it was set through the API.
export function windowChoices(current: number) {
  return WINDOW_OPTIONS.includes(current) ? WINDOW_OPTIONS : [...WINDOW_OPTIONS, current].sort((a, b) => a - b);
}

const count = (value: unknown) => (Number.isInteger(value) ? value as number : 0);
function rule(raw: any): OrderLimitRule | null {
  if (!raw || raw.subject !== 'ip') return null;
  return { subject: raw.subject, maxHits: count(raw.maxHits), windowSeconds: count(raw.windowSeconds) };
}
const rules = (raw: unknown) => (Array.isArray(raw) ? raw.map(rule).filter((r): r is OrderLimitRule => r !== null) : []);

export function toAbuseProtectionState(raw: any): AbuseProtectionState {
  return {
    custom: raw?.orderCreate?.custom === true,
    rules: rules(raw?.orderCreate?.rules),
    defaults: rules(raw?.orderCreate?.defaults),
    denied: { last24h: count(raw?.denied?.last24h), last7d: count(raw?.denied?.last7d) },
    expiredUnpaidOrders7d: count(raw?.expiredUnpaidOrders7d),
    canEdit: raw?.canEdit === true,
  };
}

// The first problem of the edited rules in German, or null. Same bounds as set_abuse_protection_v1.
export function ruleProblem(list: OrderLimitRule[]): string | null {
  if (list.length > MAX_RULES) return `Höchstens ${MAX_RULES} Regeln.`;
  if (new Set(list.map(r => r.windowSeconds)).size !== list.length) return 'Jeder Zeitraum darf nur einmal vorkommen.';
  for (const r of list) {
    if (!Number.isInteger(r.maxHits) || r.maxHits < 1 || r.maxHits > MAX_HITS) return `Die Anzahl muss zwischen 1 und ${MAX_HITS} liegen.`;
    if (!Number.isInteger(r.windowSeconds) || r.windowSeconds < 60 || r.windowSeconds > 86400) return 'Der Zeitraum muss zwischen 1 Minute und 24 Stunden liegen.';
  }
  return null;
}

export function abuseProtectionError(error: { code?: string; message?: string }) {
  if (error.code === '42501') return 'Nur Inhaber und Admins eines aktiven Betriebs dürfen das ändern.';
  if (error.code === '22023') return 'Die Regeln sind ungültig. Bitte Anzahl und Zeitraum prüfen.';
  return error.message ?? 'Speichern fehlgeschlagen. Bitte erneut versuchen.';
}

export async function loadAbuseProtection(db: RpcClient, tenantId: string): Promise<AbuseProtectionState | null> {
  const { data, error } = await db.rpc('get_abuse_protection_v1', { p_tenant_id: tenantId });
  return error ? null : toAbuseProtectionState(data);
}

const sameRules = (a: OrderLimitRule[], b: OrderLimitRule[]) => {
  const key = (list: OrderLimitRule[]) => JSON.stringify(list.map(r => [r.windowSeconds, r.maxHits]).sort((x, y) => x[0] - y[0]));
  return key(a) === key(b);
};

// What saving the edited rules writes: undefined when nothing was edited (nothing is written, so a restaurant on the
// platform default keeps following later changes of it), null when no rule is left (back to the platform default),
// otherwise the restaurant's own rules.
export function rulesToSave(state: AbuseProtectionState, edited: OrderLimitRule[]): OrderLimitRule[] | null | undefined {
  if (sameRules(edited, state.rules)) return undefined;
  return edited.length ? edited : null;
}

// rules null: back to the platform defaults.
export async function saveAbuseProtection(db: RpcClient, tenantId: string, list: OrderLimitRule[] | null) {
  const { data, error } = await db.rpc('set_abuse_protection_v1', {
    p_tenant_id: tenantId,
    p_settings: { orderCreate: list && list.map(({ subject, maxHits, windowSeconds }) => ({ subject, maxHits, windowSeconds })) },
    p_source: 'admin_ui',
  });
  if (error) throw new Error(abuseProtectionError(error));
  return toAbuseProtectionState(data);
}
