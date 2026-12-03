// Special categories (Art. 9 GDPR, and criminal matters under Art. 10; docs/PSEUDONYMISIERUNG.md): health, religion,
// union membership and the like never go to a cloud model, pseudonymised or not. Pseudonymisation does not make such
// data harmless. The guard reads tags only: a source marked `sensitive: true` (the flag on sensitive letters, see
// docs/BELEGE.md) or carrying `specialCategories` blocks the whole context for a cloud destination. It fails closed: an
// unknown category or destination counts as sensitive or cloud.

export const SPECIAL_CATEGORIES = [
  'health', 'religion', 'union', 'ethnic_origin', 'political_opinion', 'sexual_life', 'genetic', 'biometric', 'criminal',
] as const;

export type SpecialCategory = typeof SPECIAL_CATEGORIES[number];
export type ModelDestination = 'cloud' | 'local';

export interface SpecialCategoryHit {
  path: string;
  categories: string[];
}

export class SpecialCategoryError extends Error {
  readonly hits: SpecialCategoryHit[];
  constructor(hits: SpecialCategoryHit[]) {
    // The message names paths and categories only, never content.
    super(`privacy: special category data must not go to a cloud model (${hits.map(h => `${h.path || '(root)'}: ${h.categories.join(', ')}`).join('; ')})`);
    this.name = 'SpecialCategoryError';
    this.hits = hits;
  }
}

const TAG_KEYS = ['specialCategories', 'special_categories'];

// Every tagged place in a context (objects and arrays, any depth).
export function findSpecialCategories(context: unknown): SpecialCategoryHit[] {
  const hits: SpecialCategoryHit[] = [];
  const seen = new WeakSet<object>();
  const visit = (value: unknown, path: string) => {
    if (typeof value !== 'object' || value === null || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) { value.forEach((v, i) => visit(v, `${path}[${i}]`)); return; }
    const record = value as Record<string, unknown>;
    const categories = new Set<string>();
    if (record.sensitive === true) categories.add('sensitive');
    for (const key of TAG_KEYS) {
      const tag = record[key];
      if (Array.isArray(tag)) tag.forEach(c => categories.add(String(c)));
      else if (typeof tag === 'string' && tag.trim() !== '') categories.add(tag);
      else if (tag === true) categories.add('unspecified');
    }
    if (categories.size > 0) hits.push({ path, categories: [...categories] });
    for (const [key, child] of Object.entries(record)) visit(child, path ? `${path}.${key}` : key);
  };
  visit(context, '');
  return hits;
}

// Throws SpecialCategoryError when tagged data would go to a cloud model; a local (self-hosted) model may see it.
export function assertModelAllowed(context: unknown, destination: ModelDestination = 'cloud'): void {
  if (destination === 'local') return;
  const hits = findSpecialCategories(context);
  if (hits.length > 0) throw new SpecialCategoryError(hits);
}

// The context without tagged parts for a cloud model: any object with a tagged descendant is dropped from arrays and
// objects (sibling content next to a nested tag goes with it); a root tag yields undefined. withheld lists what was cut.
export function withoutSpecialCategories<T>(context: T): { context: T | undefined; withheld: SpecialCategoryHit[] } {
  const withheld = findSpecialCategories(context);
  if (withheld.length === 0) return { context, withheld };
  const tagged = (v: unknown) => typeof v === 'object' && v !== null && !Array.isArray(v) && findSpecialCategories(v).length > 0;
  const strip = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.filter(v => !tagged(v)).map(strip);
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(Object.entries(value).filter(([, v]) => !tagged(v)).map(([k, v]) => [k, strip(v)]));
  };
  return { context: withheld.some(h => h.path === '') ? undefined : strip(context) as T, withheld };
}
