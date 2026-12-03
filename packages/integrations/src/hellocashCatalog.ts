// Online articles between the platform catalog and HelloCash (docs/HELLOCASH.md "Artikel"). Pure functions shared by
// the admin Worker (endpoints and runner) and the tests; no I/O.
// * Our admin is the master for online articles. An online order is always take-away (pickup or delivery), so our
//   price and rate go into HelloCash's take-away fields; the in-house (counter) price and rate stay HelloCash's own.
// * The fields we manage form an ArticleState: name, take-away gross price in cents, take-away rate, HelloCash
//   category id and status. A link stores the state last pushed or accepted (the baseline) plus the article's
//   updated_at; a later read with another updated_at and other values in these fields is a deviation.
// * Proposals for the one-time matching: article number (our SKU), EAN (leading zeros ignored, as HelloCash strips
//   them), then the name. A proposal is only made when exactly one article fits; a human confirms it, except that the
//   bulk link takes an unambiguous article number or EAN match (autoLinks) and leaves differing values to a human.
// * Bulk create looks for the product's article first (existingArticle), so it never creates a second one.
import type { ArticleStatus, HelloCashArticle, HelloCashArticleCreate, HelloCashArticleSummary, HelloCashArticleUpdate, HelloCashCategory } from './hellocash';

export const NAME_MAX = 150;
export type StateField = 'name' | 'takeAwayGrossCents' | 'takeAwayTaxRate' | 'categoryId' | 'status';
export const STATE_FIELDS: StateField[] = ['name', 'takeAwayGrossCents', 'takeAwayTaxRate', 'categoryId', 'status'];
export const FIELD_LABELS: Record<StateField, string> = {
  name: 'Name', takeAwayGrossCents: 'Außer-Haus-Preis', takeAwayTaxRate: 'Außer-Haus-Steuersatz', categoryId: 'Kategorie', status: 'Status',
};

export interface ArticleState {
  name: string;
  takeAwayGrossCents: number;
  takeAwayTaxRate: number;
  categoryId: string | null;
  status: ArticleStatus;
}

// Our side of a product, as the platform stores it.
export interface CatalogProduct {
  id: string;
  name: string;
  grossCents: number;
  taxRate: number | string;
  categoryId: string | null;
  sku?: string | null;
  ean?: string | null;
  // A menu (docs/MENUES.md) is its own article (decision M1); its stock is the stock of the products chosen in it.
  isMenu?: boolean;
  // Archived in the platform (migration 202611030401): out of the shop; HelloCash keeps the article as it is.
  isArchived?: boolean;
  // "Bald verfügbar" today (migration 202611032001): not sold before its day, so its article is inactive at the till.
  comingSoon?: boolean;
}

export const toCents = (amount: number) => Math.round(amount * 100);
const fromCents = (cents: number) => Math.round(cents) / 100;
const rate = (value: number | string) => Math.round(Number(value) * 100) / 100;
// The net price HelloCash derives from a gross price and rate (four decimal places). HelloCash refuses a sent net
// price more than 0.01 off, and with take_away_price_differs on it requires the take-away net price to be present
// (422 take_away_required, documented in the MCP create/update-article-tool schemas), so we send the derived one.
export const netPrice = (gross: number, taxRate: number) => Math.round((gross / (1 + taxRate / 100)) * 10000) / 10000;

// The fields we manage as HelloCash holds them. Without a separate take-away price the counter price applies to
// take-away sales too; without a separate take-away rate the in-house rate does (HelloCash's own rule).
export function articleState(article: HelloCashArticle): ArticleState {
  return {
    name: article.name,
    takeAwayGrossCents: toCents(article.takeAwayPriceDiffers && article.takeAwayGrossSellingPrice !== null ? article.takeAwayGrossSellingPrice : article.grossSellingPrice),
    takeAwayTaxRate: rate(article.takeAwayTaxRate ?? article.taxRate),
    categoryId: article.categoryId === null ? null : String(article.categoryId),
    status: article.status,
  };
}

// What HelloCash should hold for a linked product. categoryExternalId undefined: the product has no category, so
// the article keeps whatever category it has. An archived product is treated like a hidden one: its article's status
// is left as it is (never set active again by a push). A coming-soon product ("Bald verfügbar") is inactive until its
// day, so the till does not sell it; from that day on it is active again: pushArticle sets it active without a click
// only while HelloCash still holds the state our coming-soon push left (`comingSoonInactive`), otherwise the
// reactivation guard (`reactivates`) leaves it to an owner's or admin's decision.
export function desiredState(product: CatalogProduct, categoryExternalId: string | null | undefined): Partial<ArticleState> {
  return {
    name: product.name.trim().slice(0, NAME_MAX),
    takeAwayGrossCents: Math.round(product.grossCents),
    takeAwayTaxRate: rate(product.taxRate),
    ...(categoryExternalId === undefined ? {} : { categoryId: categoryExternalId }),
    ...(product.isArchived ? {} : { status: product.comingSoon ? 'inactive' as const : 'active' as const }),
  };
}

// Our state would set an article that is inactive in HelloCash active again. The sync never does that on its own:
// someone switched the article off at the till (or our deleted product did), and only an owner's or admin's explicit
// decision in the admin may switch it back on (hellocashSync.ts pushArticle, the link's `reactivate` approval).
export const reactivates = (desired: Partial<ArticleState>, remote: ArticleState) => desired.status === 'active' && remote.status === 'inactive';

// Fields whose values differ, among the fields `wanted` sets.
export function changedFields(wanted: Partial<ArticleState>, actual: Partial<ArticleState>): StateField[] {
  return STATE_FIELDS.filter(field => field in wanted && wanted[field] !== undefined && wanted[field] !== actual[field]);
}

// The PUT body that brings `remote` to `desired`, or null when nothing differs. Price, rate and the net price derived
// from them always go together into the take-away fields, with the switch for a separate take-away price on: HelloCash
// checks that all three are set against the merged (sent and stored) values. The in-house fields stay untouched.
export function articleUpdate(desired: Partial<ArticleState>, remote: ArticleState): HelloCashArticleUpdate | null {
  const fields = changedFields(desired, remote);
  if (!fields.length) return null;
  const change: HelloCashArticleUpdate = {};
  if (fields.includes('name')) change.name = desired.name;
  if (fields.includes('takeAwayGrossCents') || fields.includes('takeAwayTaxRate')) {
    const gross = fromCents(desired.takeAwayGrossCents ?? remote.takeAwayGrossCents);
    const taxRate = desired.takeAwayTaxRate ?? remote.takeAwayTaxRate;
    change.take_away_price_differs = true;
    change.take_away_gross_selling_price = gross;
    change.take_away_tax_rate = taxRate;
    change.take_away_net_selling_price = netPrice(gross, taxRate);
  }
  if (fields.includes('categoryId')) change.category_id = desired.categoryId == null ? null : Number(desired.categoryId);
  if (fields.includes('status')) change.status = desired.status;
  return change;
}

// A new article for a product without a counterpart in HelloCash. HelloCash requires an in-house price, rate and net
// price; they start equal to the online ones and the restaurant adjusts them at the counter if they differ (tax
// questions go to the tax adviser). Our price and rate go into the take-away fields with their net price.
// A menu article does not track stock (stock_status 2); the receipts list its components, which do. A coming-soon
// product's article is created inactive.
export function articleCreate(product: CatalogProduct, categoryExternalId: string | null): HelloCashArticleCreate {
  const gross = fromCents(product.grossCents);
  const taxRate = rate(product.taxRate);
  const net = netPrice(gross, taxRate);
  return {
    name: product.name.trim().slice(0, NAME_MAX),
    tax_rate: taxRate,
    gross_selling_price: gross,
    net_selling_price: net,
    take_away_price_differs: true,
    take_away_gross_selling_price: gross,
    take_away_tax_rate: taxRate,
    take_away_net_selling_price: net,
    category_id: categoryExternalId === null ? null : Number(categoryExternalId),
    status: product.comingSoon ? 'inactive' : 'active',
    ...(product.sku?.trim() ? { code: product.sku.trim().slice(0, 20) } : {}),
    ...(product.ean?.trim() ? { ean_code: product.ean.trim().slice(0, 40) } : {}),
    ...(product.isMenu ? { stock_status: 2 as const } : {}),
  };
}

// Fields HelloCash changed since the baseline was taken, or [] when it did not touch our fields. A link without a
// baseline has nothing to compare; an unchanged updated_at means nothing changed at all.
export function deviationFields(baseline: Partial<ArticleState> | null | undefined, baselineUpdatedAt: string | null | undefined,
  remote: ArticleState, remoteUpdatedAt: string | null): StateField[] {
  if (!baseline || typeof baseline !== 'object') return [];
  if (baselineUpdatedAt && remoteUpdatedAt && Date.parse(baselineUpdatedAt) === Date.parse(remoteUpdatedAt)) return [];
  return changedFields(baseline, remote);
}

// ---------------------------------------------------------------------------------------------
// Matching proposals
// ---------------------------------------------------------------------------------------------
export type MatchReason = 'sku' | 'ean' | 'name';
export const MATCH_LABELS: Record<MatchReason, string> = { sku: 'Artikelnummer', ean: 'EAN', name: 'Name' };
export type MatchStatus = 'linked' | 'proposal' | 'ambiguous' | 'none';
export interface Match {
  status: MatchStatus;
  externalId?: string;
  reason?: MatchReason;
  candidates: Array<{ externalId: string; reason: MatchReason }>;
}

export const normalizeSku = (value: string | null | undefined) => (value ?? '').trim().toLowerCase();
export const normalizeEan = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, '').replace(/^0+/, '');
export function normalizeName(value: string | null | undefined) {
  return (value ?? '').toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

const KEYS: Array<[MatchReason, (p: CatalogProduct) => string, (a: HelloCashArticleSummary) => string]> = [
  ['sku', p => normalizeSku(p.sku), a => normalizeSku(a.code)],
  ['ean', p => normalizeEan(p.ean), a => normalizeEan(a.ean)],
  ['name', p => normalizeName(p.name), a => normalizeName(a.name)],
];

// Proposals for the products that are not linked yet, among the articles that are not linked yet. The first key
// with any hit decides: one article for one product is a proposal; several articles for a product, or one article
// wanted by several products, is ambiguous (a human picks). Articles proposed by a stronger key are not offered
// again by a weaker one.
export function proposeArticleMatches(products: CatalogProduct[], articles: HelloCashArticleSummary[],
  links: Array<{ productId: string; externalId: string }>): Map<string, Match> {
  const result = new Map<string, Match>();
  const linkedArticles = new Set(links.map(l => l.externalId));
  for (const link of links) result.set(link.productId, { status: 'linked', externalId: link.externalId, candidates: [] });
  let open = products.filter(p => !result.has(p.id));
  const taken = new Set<string>();
  for (const [reason, productKey, articleKey] of KEYS) {
    const index = new Map<string, string[]>();
    for (const a of articles) {
      const id = String(a.id);
      const key = articleKey(a);
      if (!key || linkedArticles.has(id) || taken.has(id)) continue;
      index.set(key, [...(index.get(key) ?? []), id]);
    }
    const hits = new Map<string, string[]>();
    const wanted = new Map<string, number>();
    for (const p of open) {
      const key = productKey(p);
      const ids = key ? index.get(key) : undefined;
      if (!ids?.length) continue;
      hits.set(p.id, ids);
      for (const id of ids) wanted.set(id, (wanted.get(id) ?? 0) + 1);
    }
    for (const [productId, ids] of hits) {
      const candidates = ids.map(externalId => ({ externalId, reason }));
      if (ids.length === 1 && wanted.get(ids[0]) === 1) {
        result.set(productId, { status: 'proposal', externalId: ids[0], reason, candidates });
        taken.add(ids[0]);
      } else {
        result.set(productId, { status: 'ambiguous', reason, candidates });
      }
    }
    open = open.filter(p => !hits.has(p.id));
  }
  for (const p of open) result.set(p.id, { status: 'none', candidates: [] });
  return result;
}

// Category proposals by name, same rules; the categories are flat in HelloCash.
export function proposeCategoryMatches(categories: Array<{ id: string; name: string }>, remote: HelloCashCategory[],
  links: Array<{ categoryId: string; externalId: string }>): Map<string, Match> {
  const result = new Map<string, Match>();
  const linked = new Set(links.map(l => l.externalId));
  for (const link of links) result.set(link.categoryId, { status: 'linked', externalId: link.externalId, candidates: [] });
  const index = new Map<string, string[]>();
  for (const c of remote) {
    const key = normalizeName(c.name);
    if (key && !linked.has(String(c.id))) index.set(key, [...(index.get(key) ?? []), String(c.id)]);
  }
  const wanted = new Map<string, number>();
  const open = categories.filter(c => !result.has(c.id));
  for (const c of open) for (const id of index.get(normalizeName(c.name)) ?? []) wanted.set(id, (wanted.get(id) ?? 0) + 1);
  for (const c of open) {
    const ids = index.get(normalizeName(c.name)) ?? [];
    const candidates = ids.map(externalId => ({ externalId, reason: 'name' as const }));
    if (!ids.length) result.set(c.id, { status: 'none', candidates });
    else if (ids.length === 1 && wanted.get(ids[0]) === 1) result.set(c.id, { status: 'proposal', externalId: ids[0], reason: 'name', candidates });
    else result.set(c.id, { status: 'ambiguous', reason: 'name', candidates });
  }
  return result;
}

// The active HelloCash categories with this (normalized) name.
export function categoriesNamed(remote: HelloCashCategory[], name: string): HelloCashCategory[] {
  const key = normalizeName(name);
  return remote.filter(c => c.status === 'active' && normalizeName(c.name) === key);
}

// ---------------------------------------------------------------------------------------------
// Bulk actions
// ---------------------------------------------------------------------------------------------
export interface AutoLinks {
  products: Array<{ productId: string; externalId: string; reason: 'sku' | 'ean' }>;
  categories: Array<{ categoryId: string; externalId: string; externalName: string }>;
}

// What "automatisch verknüpfen" links without asking: products whose article number or EAN points to exactly one
// free article (and no other product wants it), and categories with exactly one active HelloCash category of the
// same name. A proposal by name or several candidates stays for a human.
export function autoLinks(
  products: CatalogProduct[], articles: HelloCashArticleSummary[], links: Array<{ productId: string; externalId: string }>,
  categories: Array<{ id: string; name: string }>, remoteCategories: HelloCashCategory[], categoryLinks: Array<{ categoryId: string; externalId: string }>,
): AutoLinks {
  const result: AutoLinks = { products: [], categories: [] };
  for (const [productId, match] of proposeArticleMatches(products, articles, links)) {
    if (match.status === 'proposal' && match.externalId && (match.reason === 'sku' || match.reason === 'ean')) {
      result.products.push({ productId, externalId: match.externalId, reason: match.reason });
    }
  }
  const active = remoteCategories.filter(c => c.status === 'active');
  for (const [categoryId, match] of proposeCategoryMatches(categories, active, categoryLinks)) {
    if (match.status !== 'proposal' || !match.externalId) continue;
    result.categories.push({ categoryId, externalId: match.externalId, externalName: active.find(c => String(c.id) === match.externalId)?.name ?? '' });
  }
  return result;
}

export type ExistingArticle =
  | { kind: 'match'; article: HelloCashArticleSummary; reason: 'sku' | 'ean' }
  | { kind: 'unclear'; article: HelloCashArticleSummary };

// Before an article is created for a product: is it already in HelloCash? Among the articles not linked to another
// product, exactly one with our article number or EAN is the product's article (also the one an interrupted earlier
// attempt created); several such articles or one with our name are for a human to sort out. null: none, create it.
export function existingArticle(product: CatalogProduct, articles: HelloCashArticleSummary[], linkedExternalIds: Iterable<string>): ExistingArticle | null {
  const linked = new Set(linkedExternalIds);
  const free = articles.filter(a => !linked.has(String(a.id)));
  for (const [reason, productKey, articleKey] of KEYS) {
    const key = productKey(product);
    if (!key) continue;
    const hits = free.filter(a => articleKey(a) === key);
    if (!hits.length) continue;
    return hits.length === 1 && reason !== 'name' ? { kind: 'match', article: hits[0], reason } : { kind: 'unclear', article: hits[0] };
  }
  return null;
}

// Our fields that differ between a product and an article HelloCash holds, for linking a found article: none means
// it is linked as it is, otherwise a human decides. categoryExternalId undefined: our category has no HelloCash link
// (or the product none), so the category is not compared.
export function linkDifferences(product: CatalogProduct, categoryExternalId: string | null | undefined, remote: ArticleState): StateField[] {
  return changedFields(desiredState(product, categoryExternalId ?? undefined), remote);
}

// Our fields whose current values never reached HelloCash: the product differs from the state last pushed or
// accepted (the baseline). The category counts only while it has a HelloCash link.
export function driftFields(product: CatalogProduct, categoryExternalId: string | null | undefined, baseline: Partial<ArticleState> | null | undefined): StateField[] {
  if (!baseline || typeof baseline !== 'object') return [];
  return changedFields(desiredState(product, product.categoryId ? categoryExternalId ?? undefined : undefined), baseline);
}

// Tax rates our products use that HelloCash does not offer as an active rate; pushing such a product would fail.
export function missingTaxRates(products: CatalogProduct[], remoteRates: Array<{ taxRate: number; status: ArticleStatus }>): number[] {
  const offered = new Set(remoteRates.filter(r => r.status === 'active').map(r => rate(r.taxRate)));
  return [...new Set(products.map(p => rate(p.taxRate)))].filter(r => !offered.has(r)).sort((a, b) => a - b);
}
