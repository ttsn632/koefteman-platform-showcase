// HelloCash in the admin (docs/HELLOCASH.md): the pure part of the integration page, i.e. what the connection,
// matching, sync status and bulk actions mean for the screen. Labels, tones, counts and the rows of a deviation. No
// browser, no network.
import { FIELD_LABELS, MATCH_LABELS, type ArticleState, type Match, type StateField } from '@koefteman/integrations/hellocash-catalog';
import type { StatusTone } from './ui/StatusBadge';

// The scopes the token needs for all planned steps (report section 6.8); exports:read is optional.
export const HELLOCASH_SCOPES = [
  'company:read', 'articles:read', 'articles:write', 'article_categories:read', 'article_categories:write', 'tax_rates:read',
  'payment_methods:read', 'payment_methods:write', 'employees:read', 'invoices:read', 'invoices:write', 'parked_invoices:read',
  'parked_invoices:write', 'reports:read',
];

export interface HelloCashState {
  status: string;
  connected: boolean;
  companyId: string | null;
  companyName: string | null;
  testMode: boolean;
  verifiedAt: string | null;
  missingScopes: string[];
  lastError: string | null;
  attention?: HelloCashAttention;
  sync?: SyncStatus | null;
  // Whether the scheduled run works through jobs and reconciles without anybody on the page.
  background?: boolean;
  // Receipts (docs/BELEGE_KASSE.md): switched on by the restaurant, and which the platform lets through.
  receiptsEnabled?: boolean;
  receiptGate?: 'off' | 'test' | 'live';
}

// How far HelloCash is in sync (hellocash_sync_status_v1): each linked product counts once.
export interface SyncStatus {
  linked: number;
  inSync: number;
  pending: number;
  failed: number;
  deviations: number;
  products: number;
  categories: number;
  unlinkedProducts: number;
  unlinkedCategories: number;
  openJobs: number;
  failedJobs: number;
  heldJobs: number;
  lastPushAt: string | null;
  reconcile: { at: string; articles?: number; missing?: number; deviations?: number; drift?: number } | null;
}

// What needs a human (hellocash_attention_v1): the alarm on the overview and the integration card.
export interface HelloCashAttention {
  tokenRejected: boolean;
  failedJobs: number;
  heldJobs: number;
  deviations: number;
  // Receipts: nothing booked (e.g. no TSE, a missing scope), and unclear (sent with an unknown outcome, or booked with
  // a warning).
  failedReceipts?: number;
  unclearReceipts?: number;
}

export interface ProductLink {
  productId: string;
  externalId: string;
  externalCode: string | null;
  syncStatus: 'pending' | 'synced' | 'deviation' | 'error' | string;
  lastSyncedAt: string | null;
  lastError: string | null;
  baseline: ArticleState | null;
  deviation: { detectedAt: string; remoteUpdatedAt: string | null; remote: ArticleState; fields: StateField[]; origin?: 'link' | 'inactive' } | null;
  checkedAt: string | null;
}

// An open or failed job of a bulk action for a product or category (create, link).
export interface BulkJob { subjectId: string; kind: string; status: string; error: string | null }

export interface CatalogView {
  importedAt: string | null;
  products: Array<{ id: string; name: string; sku: string | null; ean: string | null; grossCents: number; taxRate: number | string; categoryId: string | null;
    isAvailable: boolean; isMenu?: boolean; mapping: ProductLink | null; match?: Match; bulkJob?: BulkJob | null }>;
  categories: Array<{ id: string; name: string; isActive: boolean; mapping: { externalId: string; externalName: string | null } | null; match?: Match; bulkJob?: BulkJob | null }>;
  articles: Array<{ id: number; name: string; code: string; ean: string; grossSellingPrice: number; taxRate: number; status: string; linkedProductId: string | null }>;
  remoteCategories: Array<{ id: number; name: string; status: string }>;
  counterOnlyCount: number;
  missingTaxRates: number[];
  imported?: { articles: number; categories: number; taxRates: number };
}

export interface SyncJob {
  id: string; kind: string; status: string; subject_id: string | null; payload: Record<string, unknown>; attempts: number; max_attempts: number;
  retry_safe: boolean; next_attempt_at: string; last_error_code: string | null; last_error: string | null; updated_at: string;
}
export interface SyncEvent { id: number; kind: string; outcome: string; subject_id: string | null; error_code: string | null; message: string | null; created_at: string }

// The label the integration card shows (its tone follows the label).
export function cardStatus(state: HelloCashState | null): string {
  if (state?.status === 'error') return 'Token abgelehnt';
  if (state?.connected) return attentionReasons(state.attention).length ? 'Handlungsbedarf' : 'Verbunden';
  return 'Nicht verbunden';
}

// "1 Artikel", "2 Kategorien": a number with the singular or plural noun.
export const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// The answer to "all deviations at once": how many were resolved and how many articles inactive in HelloCash stayed
// open (the bulk run never takes them over nor switches them back on; that is a decision per product).
export function resolveAllMessage(resolution: 'push' | 'pull', result: { resolved?: number; skipped?: number } | null | undefined) {
  const resolved = result?.resolved ?? 0, skipped = result?.skipped ?? 0;
  const done = resolution === 'push' ? `${resolved} Artikel: unser Stand wird an HelloCash übertragen.` : `${resolved} Artikel: Stand aus HelloCash übernommen.`;
  if (!skipped) return done;
  return resolution === 'push'
    ? `${done} ${skipped} Artikel ${skipped === 1 ? 'ist' : 'sind'} in HelloCash ausgeschaltet und ${skipped === 1 ? 'wurde' : 'wurden'} nicht wieder aktiviert - einzeln prüfen.`
    : `${done} ${skipped} in HelloCash inaktive Artikel bleiben offen (unseren Stand übertragen oder Verknüpfung lösen).`;
}

// "2 Kategorien und 1 Produkt", leaving out what is zero; empty when both are.
export function categoriesAndProducts(categories: number, products: number) {
  return [categories && count(categories, 'Kategorie', 'Kategorien'), products && count(products, 'Produkt', 'Produkte')].filter(Boolean).join(' und ');
}

// Each thing that needs a human, as a short German phrase; empty when nothing does.
export function attentionReasons(attention: HelloCashAttention | null | undefined): string[] {
  if (!attention) return [];
  return [
    attention.tokenRejected && 'Token abgelehnt',
    attention.deviations > 0 && count(attention.deviations, 'Abweichung', 'Abweichungen'),
    attention.failedJobs > 0 && count(attention.failedJobs, 'fehlgeschlagene Übertragung', 'fehlgeschlagene Übertragungen'),
    attention.heldJobs > 0 && count(attention.heldJobs, 'Übertragung wartet auf Entscheidung', 'Übertragungen warten auf Entscheidung'),
    (attention.failedReceipts ?? 0) > 0 && count(attention.failedReceipts!, 'Beleg nicht gebucht', 'Belege nicht gebucht'),
    (attention.unclearReceipts ?? 0) > 0 && count(attention.unclearReceipts!, 'Beleg zu prüfen', 'Belege zu prüfen'),
  ].filter((reason): reason is string => Boolean(reason));
}

// The "Jetzt zu tun" entry of the overview, or null when HelloCash needs nothing.
export function attentionTodo(attention: HelloCashAttention | null | undefined): { title: string; detail: string } | null {
  const reasons = attentionReasons(attention);
  return reasons.length ? { title: 'HelloCash prüfen', detail: reasons.join(' · ') } : null;
}

export function connectionBadge(state: HelloCashState | null): { label: string; tone: StatusTone } {
  if (state?.connected) return { label: 'Verbunden', tone: 'ok' };
  if (state?.status === 'error') return { label: state.lastError === 'token_invalid' ? 'Token abgelehnt' : 'Fehler', tone: 'danger' };
  return { label: 'Nicht verbunden', tone: 'neutral' };
}

const LINK_LABELS: Record<string, { label: string; tone: StatusTone }> = {
  pending: { label: 'Wird übertragen', tone: 'warn' },
  synced: { label: 'Abgeglichen', tone: 'ok' },
  deviation: { label: 'Abweichung', tone: 'danger' },
  error: { label: 'Fehler', tone: 'danger' },
};

// The state of a product row: its link, a bulk job working on it, or the proposal for it.
export function productBadge(product: CatalogView['products'][number]): { label: string; tone: StatusTone } {
  if (product.mapping) return LINK_LABELS[product.mapping.syncStatus] ?? { label: product.mapping.syncStatus, tone: 'neutral' };
  const job = product.bulkJob;
  if (job) {
    const creating = job.kind === 'article.create';
    if (job.status === 'failed') return { label: creating ? 'Anlegen fehlgeschlagen' : 'Verknüpfen fehlgeschlagen', tone: 'danger' };
    return { label: creating ? 'Wird angelegt' : 'Wird verknüpft', tone: 'warn' };
  }
  if (product.match?.status === 'proposal') return { label: `Vorschlag (${MATCH_LABELS[product.match.reason!]})`, tone: 'warn' };
  if (product.match?.status === 'ambiguous') return { label: 'Mehrere Treffer', tone: 'warn' };
  return { label: 'Nicht verknüpft', tone: 'neutral' };
}

export const JOB_STATUS: Record<string, { label: string; tone: StatusTone }> = {
  pending: { label: 'Wartet', tone: 'neutral' },
  running: { label: 'Läuft', tone: 'warn' },
  held: { label: 'Wartet auf Entscheidung', tone: 'warn' },
  succeeded: { label: 'Erledigt', tone: 'ok' },
  failed: { label: 'Fehlgeschlagen', tone: 'danger' },
  cancelled: { label: 'Verworfen', tone: 'neutral' },
};

export const JOB_KINDS: Record<string, string> = {
  'article.push': 'Artikel übertragen', 'article.deactivate': 'Artikel deaktivieren', 'article.create': 'Artikel anlegen', 'article.link': 'Artikel verknüpfen',
  'category.create': 'Kategorie anlegen', 'receipt.sale': 'Beleg', 'receipt.cancel': 'Storno',
};

export const EVENT_KINDS: Record<string, string> = {
  'article.push': 'Artikel übertragen', 'article.deactivate': 'Artikel deaktivieren', 'catalog.import': 'Katalog eingelesen',
  'mapping.linked': 'Verknüpft', 'mapping.unlinked': 'Verknüpfung gelöst', 'mapping.category': 'Kategorie', 'deviation.detected': 'Abweichung erkannt',
  'deviation.resolved': 'Abweichung gelöst', 'connection.saved': 'Verbunden', 'connection.cleared': 'Getrennt', 'connection.error': 'Verbindungsfehler',
  'connection.test_mode': 'Testmodus', 'connection.company_changed': 'Andere Firma verbunden',
  'article.create': 'Artikel anlegen', 'article.link': 'Artikel verknüpfen', 'category.create': 'Kategorie anlegen', 'bulk.started': 'Alles auf einmal',
  'catalog.reconcile': 'Abgleich', 'article.missing': 'Artikel fehlt in HelloCash',
  'receipt.sale': 'Beleg', 'receipt.cancel': 'Storno', 'receipt.cancellation': 'Storno', 'receipt.setting': 'Belege', 'receipt.queue': 'Beleg vormerken',
  'receipt.retry': 'Belege erneut buchen',
};

export function jobCounts(jobs: SyncJob[]) {
  return {
    waiting: jobs.filter(j => j.status === 'pending' || j.status === 'running').length,
    held: jobs.filter(j => j.status === 'held').length,
    failed: jobs.filter(j => j.status === 'failed').length,
  };
}

// Open and failed jobs first (newest first), then the rest.
export function sortJobs(jobs: SyncJob[]) {
  const rank = (j: SyncJob) => (j.status === 'failed' || j.status === 'held' ? 0 : j.status === 'pending' || j.status === 'running' ? 1 : 2);
  return [...jobs].sort((a, b) => rank(a) - rank(b) || b.updated_at.localeCompare(a.updated_at));
}

export const formatEuro = (cents: number) => `${(cents / 100).toFixed(2).replace('.', ',')} €`;
export const formatRate = (rate: number | string) => `${Number(rate).toLocaleString('de-DE', { maximumFractionDigits: 2 })} %`;
// The line under a product in the matching list. A menu (docs/MENUES.md) is its own article with the menu price and its
// main dish's rate, without stock; the receipts list its components with their shares (decision M1).
export function productFacts(product: Pick<CatalogView['products'][number], 'sku' | 'grossCents' | 'taxRate' | 'isMenu'>) {
  return [product.isMenu && 'Menü: eigener Artikel ohne Bestand', product.sku && `Nr. ${product.sku}`, formatEuro(product.grossCents), formatRate(product.taxRate)]
    .filter(Boolean).join(' · ');
}
export function formatTime(iso: string | null | undefined) {
  if (!iso) return '–';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '–' : date.toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
}

// Our current values next to HelloCash's for every field that deviates. HelloCash categories are shown by name.
export function deviationRows(product: CatalogView['products'][number], view: Pick<CatalogView, 'categories' | 'remoteCategories'>) {
  const deviation = product.mapping?.deviation;
  if (!deviation) return [];
  // By the HelloCash name from the last import, else the name stored with our category's link.
  const remoteCategory = (id: string | null) => (id === null ? 'Ohne Kategorie' : view.remoteCategories.find(c => String(c.id) === id)?.name
    ?? view.categories.find(c => c.mapping?.externalId === id)?.mapping?.externalName ?? `Kategorie ${id}`);
  const ourCategory = view.categories.find(c => c.id === product.categoryId);
  const ours: Record<StateField, string> = {
    name: product.name,
    takeAwayGrossCents: formatEuro(product.grossCents),
    takeAwayTaxRate: formatRate(product.taxRate),
    categoryId: ourCategory ? ourCategory.mapping ? remoteCategory(ourCategory.mapping.externalId) : ourCategory.name : 'Ohne Kategorie',
    status: 'aktiv',
  };
  const theirs: Record<StateField, string> = {
    name: deviation.remote.name,
    takeAwayGrossCents: formatEuro(deviation.remote.takeAwayGrossCents),
    takeAwayTaxRate: formatRate(deviation.remote.takeAwayTaxRate),
    categoryId: remoteCategory(deviation.remote.categoryId),
    status: deviation.remote.status === 'active' ? 'aktiv' : 'inaktiv',
  };
  return deviation.fields.map(field => ({ field, label: FIELD_LABELS[field], ours: ours[field], hellocash: theirs[field] }));
}

// HelloCash's state can be taken over only while the article is active there.
export const canTakeOver = (link: ProductLink | null) => link?.deviation?.remote.status === 'active';

// The same rule when linking: only an active article can be linked with HelloCash's state.
export const canPullArticle = (view: Pick<CatalogView, 'articles'>, externalId: string) =>
  view.articles.some(a => String(a.id) === externalId && a.status === 'active');

// The HelloCash articles a product can be linked to: not linked to another product; the proposal first.
export function articleChoices(view: CatalogView, productId: string) {
  const product = view.products.find(p => p.id === productId);
  const preferred = new Set([product?.match?.externalId, ...(product?.match?.candidates ?? []).map(c => c.externalId)].filter(Boolean) as string[]);
  return view.articles.filter(a => !a.linkedProductId || a.linkedProductId === productId)
    .sort((a, b) => Number(preferred.has(String(b.id))) - Number(preferred.has(String(a.id))) || a.name.localeCompare(b.name, 'de'));
}

// ---------------------------------------------------------------------------------------------
// Sync status and bulk actions
// ---------------------------------------------------------------------------------------------
// The second line of the integration card: how far HelloCash is in sync and when it was last compared.
export function cardDetail(state: HelloCashState | null): string | null {
  const sync = state?.sync;
  if (!state?.companyId || !sync) return null;
  const parts = [sync.linked ? `${sync.inSync} von ${sync.products} Produkten abgeglichen` : `${count(sync.products, 'Produkt', 'Produkte')}, noch keins verknüpft`];
  if (sync.reconcile?.at) parts.push(`verglichen ${formatTime(sync.reconcile.at)}`);
  return parts.join(' · ');
}

// The key figures of the sync status, in the order the page shows them.
export function syncFigures(sync: SyncStatus): Array<{ key: string; label: string; value: number; hint: string; tone: 'neutral' | 'danger' }> {
  return [
    { key: 'inSync', label: 'Abgeglichen', value: sync.inSync, hint: `von ${count(sync.linked, 'verknüpften Produkt', 'verknüpften Produkten')}`, tone: 'neutral' },
    { key: 'pending', label: 'Wird übertragen', value: sync.pending, hint: 'läuft im Hintergrund', tone: 'neutral' },
    { key: 'deviations', label: 'Abweichungen', value: sync.deviations, hint: 'warten auf deine Entscheidung', tone: sync.deviations ? 'danger' : 'neutral' },
    { key: 'failed', label: 'Fehler', value: sync.failed, hint: 'Grund im Verlauf', tone: sync.failed ? 'danger' : 'neutral' },
    { key: 'unlinked', label: 'Nicht verknüpft', value: sync.unlinkedProducts,
      hint: sync.unlinkedCategories ? `Produkte, dazu ${count(sync.unlinkedCategories, 'Kategorie', 'Kategorien')}` : 'Produkte', tone: 'neutral' },
  ];
}

export interface BatchItem {
  jobId: string; kind: string; subjectType: string; subjectId: string | null; status: string; attempts: number; nextAttemptAt: string;
  errorCode: string | null; error: string | null; outcome: string | null; message: string | null; action: string | null; updatedAt: string;
}
export interface Batch { id: string; kind: string; total: number; detail: Record<string, number>; createdAt: string; items: BatchItem[] }

// What became of one item of a bulk action. 'unclear': left to a human (several or same-named matches); 'review':
// linked, but the values differ and wait for a decision; 'skipped': nothing to do (already linked, deleted).
export type BatchResult = 'open' | 'created' | 'linked' | 'review' | 'unclear' | 'skipped' | 'failed' | 'cancelled';

export function batchResult(item: BatchItem): BatchResult {
  if (item.status === 'pending' || item.status === 'running' || item.status === 'held') return 'open';
  if (item.status === 'failed') return 'failed';
  if (item.status === 'cancelled') return 'cancelled';
  if (item.action === 'created') return 'created';
  if (item.action === 'review') return 'review';
  if (item.action === 'linked') return 'linked';
  if (item.action === 'unclear') return 'unclear';
  return 'skipped';
}

export const BATCH_RESULTS: Record<BatchResult, { label: string; tone: StatusTone }> = {
  open: { label: 'offen', tone: 'neutral' },
  created: { label: 'angelegt', tone: 'ok' },
  linked: { label: 'verknüpft', tone: 'ok' },
  review: { label: 'zu entscheiden', tone: 'warn' },
  unclear: { label: 'selbst zuordnen', tone: 'warn' },
  skipped: { label: 'übersprungen', tone: 'neutral' },
  failed: { label: 'fehlgeschlagen', tone: 'danger' },
  cancelled: { label: 'verworfen', tone: 'neutral' },
};

export const BATCH_KINDS: Record<string, string> = { 'catalog.create': 'Fehlende in HelloCash anlegen', 'catalog.link': 'Einlesen und automatisch verknüpfen' };

// Progress and result of a bulk action: counts per result, the items that need a human (failed, to decide, to
// assign) with their reason, and whether it waits for HelloCash (a job deferred into the future, e.g. rate limit).
export function batchSummary(batch: Batch | null, now = Date.now()) {
  const counts = Object.fromEntries(Object.keys(BATCH_RESULTS).map(k => [k, 0])) as Record<BatchResult, number>;
  if (!batch) return { total: 0, done: 0, open: 0, finished: true, waiting: false, percent: 100, counts, attention: [] as Array<BatchItem & { result: BatchResult }> };
  const items = batch.items.map(item => ({ ...item, result: batchResult(item) }));
  for (const item of items) counts[item.result]++;
  const open = counts.open;
  const total = items.length;
  return {
    total, done: total - open, open, finished: open === 0, counts,
    waiting: items.some(i => i.result === 'open' && i.status === 'pending' && Date.parse(i.nextAttemptAt) > now + 1000),
    percent: total ? Math.round(((total - open) / total) * 100) : 100,
    attention: items.filter(i => i.result === 'failed' || i.result === 'review' || i.result === 'unclear'),
  };
}

// The sentence for one finished item: the handler's message (or the job's error), never empty.
export function batchItemText(item: BatchItem & { result: BatchResult }): string {
  return (item.result === 'failed' ? item.error ?? item.message : item.message ?? item.error) ?? BATCH_RESULTS[item.result].label;
}

