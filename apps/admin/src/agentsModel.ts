import type { TimelineEntry } from './auditModel';

// System → Agenten (UX v2, binding): tabs, the start configuration of the rights, the knowledge sources, the budget and
// the change history. The agent is not connected yet: everything here is the v2 layout in the state "Noch nicht aktiv",
// without numbers or examples the system does not have. Live data: Verlauf (the audit trail) and Verbrauch (AI usage).

export type AgentsTab = 'overview' | 'perms' | 'knowledge' | 'log' | 'usage';
export const AGENTS_TABS: readonly { id: AgentsTab; label: string }[] = [
  { id: 'overview', label: 'Übersicht' }, { id: 'perms', label: 'Berechtigungen' }, { id: 'knowledge', label: 'Wissen' },
  { id: 'log', label: 'Verlauf' }, { id: 'usage', label: 'Verbrauch' },
];

// Modes from strict to loose (concept "Bereiche, Agenten und Rechte", section 3). "off" rows are locked: they cannot be
// unlocked in the admin, only by Tostech after a review.
export type AgentMode = 'off' | 'read' | 'approve' | 'auto';
export const AGENT_MODES: Record<AgentMode, { label: string }> = {
  auto: { label: 'Automatisch' }, approve: { label: 'Mit Freigabe' }, read: { label: 'Nur lesen' }, off: { label: 'Gesperrt' },
};
// The choices of the level select, loosest first as in v2; "Gesperrt" is never a choice.
export const SELECTABLE_MODES: readonly AgentMode[] = ['auto', 'approve', 'read'];

export type PermissionRow = { area: string; allowed: string; mode: AgentMode };
// Start configuration (concept section 4, "Standard-Matrix"): read-only seed until the rights backend exists.
export const PERMISSION_SEED: readonly PermissionRow[] = [
  { area: 'Bestellungen', allowed: 'Lesen, Status vorschlagen, Kunden per SMS informieren (nur feste Textvorlagen; der Agent sieht keine Nummer)', mode: 'approve' },
  { area: 'Sortiment', allowed: 'Preise, Texte und Verfügbarkeit vorschlagen; Allergene nur als Vorschlag, Freigabe durch Admin oder Küchenleitung', mode: 'approve' },
  { area: 'Belege (Eingang)', allowed: 'Eingang sortieren, Felder auslesen, ablegen; nie löschen', mode: 'auto' },
  { area: 'Belege (Buchen, Export)', allowed: 'Übergabe an Lexware Office oder Export vorbereiten; keine Zahlungen', mode: 'approve' },
  { area: 'Aktionen & Coupons', allowed: 'Entwürfe anlegen; aktiv erst nach Freigabe', mode: 'approve' },
  { area: 'Newsletter', allowed: 'Entwürfe schreiben; Versand nur mit Freigabe und nur an Empfänger mit Einwilligung', mode: 'approve' },
  { area: 'Statistiken', allowed: 'Lesen und zusammenfassen; sehr kleine Gruppen werden unterdrückt', mode: 'read' },
  { area: 'Kunden', allowed: 'Nur pseudonymisiert lesen; kein Export, kein Löschen', mode: 'read' },
  { area: 'Team & Rollen', allowed: 'Gesperrt (DSGVO-kritisch)', mode: 'off' },
  { area: 'Zahlungsanbieter & Zugangsdaten', allowed: 'Gesperrt; Bankdaten, Auszahlungen, API-Schlüssel und Webhooks stehen nie im Modellkontext', mode: 'off' },
  { area: 'Stornos & Erstattungen', allowed: 'Vorschlag mit Begründung; zum Start gesperrt', mode: 'off' },
  { area: 'Kasse & Kassenbuchungen', allowed: 'Nur lesen, Auffälligkeiten melden; nie ändern oder stornieren', mode: 'read' },
  { area: 'Lexware Office', allowed: 'Lesen, Entwurf anlegen, Übergabe mit Freigabe; keine Zahlungen', mode: 'approve' },
  { area: 'Einkauf & Lager', allowed: 'Bestand lesen, Preise vergleichen, Bestellung vorschlagen; bestellen nur mit Freigabe', mode: 'approve' },
  { area: 'Lieferung & Fahrer', allowed: 'Zuordnung vorschlagen, Verspätungen melden; Standortdaten nur zusammengefasst', mode: 'approve' },
  { area: 'Laden pausieren, Öffnungszeiten', allowed: 'Vorschlag, Ausführung mit Freigabe', mode: 'approve' },
  { area: 'Werbebudget & Anzeigen', allowed: 'Paket vorbereiten, Schalten mit Freigabe', mode: 'approve' },
  { area: 'Bewertungen', allowed: 'Antwortentwürfe, Veröffentlichen mit Freigabe', mode: 'approve' },
  { area: 'Datenschutzanfragen', allowed: 'Vorbereiten (Fristen, Unterlagen); ein Mensch führt aus', mode: 'approve' },
  { area: 'IT & Systemkonfiguration', allowed: 'Diagnose; Änderungen nur über vordefinierte Runbooks, nie freie Befehle', mode: 'approve' },
  { area: 'Briefe & Dokumente', allowed: 'Einordnen, Fristen, Dossier; berät nicht rechtlich', mode: 'approve' },
];
export const isLocked = (row: PermissionRow) => row.mode === 'off';

// Knowledge sources of the search (⌘K) and the agent. Counts and dates come from the knowledge store once it is active.
export type KnowledgeSourceKey = 'documents' | 'menu' | 'legal' | 'mailbox' | 'orders' | 'handbook';
export type KnowledgeSource = { key: KnowledgeSourceKey; label: string; icon: 'documents' | 'products' | 'legal' | 'newsletter' | 'orders' | 'knowledge' };
export const KNOWLEDGE_SOURCES: readonly KnowledgeSource[] = [
  { key: 'documents', label: 'Belege & Verträge', icon: 'documents' },
  { key: 'menu', label: 'Speisekarte & Allergene', icon: 'products' },
  { key: 'legal', label: 'Rechtstexte', icon: 'legal' },
  { key: 'mailbox', label: 'E-Mail-Postfach für Belege', icon: 'newsletter' },
  { key: 'orders', label: 'Bestellungen (nur Kennzahlen)', icon: 'orders' },
  { key: 'handbook', label: 'Handbuch & Rezepturen', icon: 'knowledge' },
];

// Monthly AI budget per business (owner decision 31.10.2026): 30 € a month by default; at 100 % the agent pauses until
// the month ends or the owner raises the budget. The live figures come from get_ai_usage_month_v1 (docs/KI_VERBRAUCH.md).
export const AGENT_BUDGET_CENTS = 3000;
export const MAX_BUDGET_CENTS = 1_000_000;
const amount = (cents: number) => (cents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const euro = (cents: number) => `${amount(cents)} €`;
// "12,00 von 30,00 €" as in v2; the bar in whole percent, capped at 100 % (a budget of 0 € is full at once).
export function budgetUse(spentCents: number, budgetCents = AGENT_BUDGET_CENTS) {
  const percent = budgetCents > 0 ? Math.min(100, Math.max(0, Math.round((spentCents / budgetCents) * 100))) : 100;
  return { percent, label: `${amount(spentCents)} von ${euro(budgetCents)}` };
}
export const monthName = (now: Date) => now.toLocaleDateString('de-DE', { month: 'long' });

export type AiFeature = { feature: string; label: string; calls: number; inputTokens: number; outputTokens: number; cacheWriteTokens: number; cacheReadTokens: number; costCents: number };
export type AiUsage = {
  month: string; usedCents: number; budgetCents: number; remainingCents: number; paused: boolean; canChangeBudget: boolean;
  calls: number; byFeature: AiFeature[];
};
// Usta by area since 202611031301; 'agent' holds Usta's calls recorded before the split (orders and Sortiment together);
// 'banner.photo' the banner image from OpenAI (202611032601, docs/MENU_BANNER.md "KI-Bild").
const FEATURE_LABELS: Record<string, string> = { chat: 'Wissenssuche (Antworten)', embedding: 'Wissen einlesen (Embeddings)', receipt: 'Belege auslesen',
  'agent.orders': 'Usta – Bestellungen', 'agent.sortiment': 'Usta – Sortiment', 'agent.import': 'Usta – Import (Foto, PDF, Word)', 'agent.belege': 'Usta – Belege', 'agent.hours': 'Usta – Öffnungszeiten', 'agent.stats': 'Usta – Statistiken',
  'agent.staff': 'Usta – Arbeitszeiten', 'agent.haccp': 'Usta – HACCP',
  'agent.promotions': 'Usta – Angebote', 'agent.loyalty': 'Usta – Treueprogramm', 'agent.delivery': 'Usta – Liefergebiet',
  'agent.mail': 'Usta – E-Mails',
  agent: 'Usta (Bestellungen und Sortiment, bis 03.11.2026)', 'banner.photo': 'Banner – KI-Bild (OpenAI)' };
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const cents = (eur: unknown) => Math.round(num(eur) * 100);
// The answer of get_ai_usage_month_v1 / set_ai_budget_v1 in cents; byFeature only when the RPC returns it.
export function parseUsage(data: any): AiUsage | null {
  if (!data || typeof data !== 'object' || data.usedEur === undefined || data.budgetEur === undefined) return null;
  const byFeature: AiFeature[] = (Array.isArray(data.byFeature) ? data.byFeature : []).map((f: any) => ({
    feature: String(f?.feature ?? ''), label: FEATURE_LABELS[f?.feature] ?? String(f?.feature ?? 'Sonstiges'),
    calls: num(f?.calls), inputTokens: num(f?.inputTokens), outputTokens: num(f?.outputTokens),
    cacheWriteTokens: num(f?.cacheWriteTokens), cacheReadTokens: num(f?.cacheReadTokens), costCents: cents(f?.costEur),
  }));
  const usedCents = cents(data.usedEur), budgetCents = cents(data.budgetEur);
  return {
    month: typeof data.month === 'string' ? data.month : '', usedCents, budgetCents,
    remainingCents: data.remainingEur === undefined ? Math.max(budgetCents - usedCents, 0) : cents(data.remainingEur),
    paused: data.paused === true, canChangeBudget: data.canChangeBudget === true,
    calls: byFeature.reduce((sum, f) => sum + f.calls, 0), byFeature,
  };
}
// "2026-11" → "November"; the budget month starts again on the 1st of the following month ("1. Dezember").
const monthDate = (month: string, offset = 0) => {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1 + offset, 1) : null;
};
export const usageMonthName = (month: string, fallback: Date) => monthName(monthDate(month) ?? fallback);
export function resumesOn(month: string) {
  const next = monthDate(month, 1);
  return next ? next.toLocaleDateString('de-DE', { day: 'numeric', month: 'long' }) : null;
}
export const tokens = (n: number) => n.toLocaleString('de-DE');

// The owner's input for a new budget: euros with comma or point, at most two decimals, 0 to 10.000 €.
export function parseBudgetInput(input: string): { cents: number } | { error: string } {
  const raw = input.trim().replace(/\s|€/g, '');
  const normal = /^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(raw) ? raw.replace(/\./g, '').replace(',', '.') : raw.replace(',', '.');
  if (!/^\d+(\.\d{1,2})?$/.test(normal)) return { error: 'Bitte einen Betrag in Euro eingeben, z. B. 30 oder 45,50.' };
  const value = Math.round(Number(normal) * 100);
  if (value > MAX_BUDGET_CENTS) return { error: 'Das Budget darf höchstens 10.000 € betragen.' };
  return { cents: value };
}
// Errors of set_ai_budget_v1 in the owner's words (hints from the migration 202611011501).
export function budgetError(error: { hint?: string; message?: string } | null | undefined) {
  if (error?.hint === 'owner_role') return 'Nur der Inhaber kann das Budget ändern.';
  if (error?.hint === 'invalid_budget') return 'Bitte einen Betrag zwischen 0 und 10.000 € eingeben.';
  return error?.message || 'Keine Verbindung zur Datenbank.';
}

// Verlauf: the shared change history (auditModel: person, agent or automatic), filtered as in v2 by who changed it
// (Alle · Agent · Mensch) and by the area of the record ("Alle Bereiche").
export type TimelineFilter = 'all' | 'agent' | 'human';
export function filterTimeline(entries: readonly TimelineEntry[], who: TimelineFilter, area: string) {
  return entries.filter(e => (who === 'all' || e.who === who) && (area === '' || e.object === area));
}
export const timelineAreas = (entries: readonly TimelineEntry[]) =>
  [...new Set(entries.map(e => e.object).filter((a): a is string => !!a))].sort((a, b) => a.localeCompare(b, 'de'));
