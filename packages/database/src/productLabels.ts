// Product names as people read them in a list (stamp-card rules, product pickers). A catalogue can hold several
// products with the same name, e.g. two sizes priced differently. Each product keeps its plain name while that name
// is unique among the products shown together; otherwise the category, the price or both are added, whichever tells
// the most of them apart (the shortest on a tie). Products that stay indistinguishable share one label and are listed once.
export type LabelProduct = { id: string; name: string; categoryName?: string | null; priceCents?: number | null };

export function formatEuro(cents: number) { return `${(cents / 100).toFixed(2).replace('.', ',')} €`; }

const category = (p: LabelProduct) => p.categoryName?.trim() || '';
const price = (p: LabelProduct) => (Number.isInteger(p.priceCents) ? formatEuro(p.priceCents as number) : '');
const VARIANTS = [(p: LabelProduct) => [category(p)], (p: LabelProduct) => [price(p)], (p: LabelProduct) => [category(p), price(p)]];
const withDetails = (p: LabelProduct, details: string[]) => { const shown = details.filter(Boolean); return shown.length ? `${p.name} (${shown.join(', ')})` : p.name; };

// Label per product id.
export function productLabels(products: LabelProduct[]): Map<string, string> {
  const unique = [...new Map(products.map(p => [p.id, p])).values()];
  const groups = new Map<string, LabelProduct[]>();
  for (const p of unique) groups.set(p.name, [...(groups.get(p.name) ?? []), p]);
  const labels = new Map<string, string>();
  for (const group of groups.values()) {
    const best = VARIANTS.map(v => ({ v, distinct: new Set(group.map(p => withDetails(p, v(p)))).size })).reduce((a, b) => (b.distinct > a.distinct ? b : a));
    for (const p of group) labels.set(p.id, best.distinct > 1 ? withDetails(p, best.v(p)) : p.name);
  }
  return labels;
}

// The labels of these products in order, each distinct label once.
export function distinctLabels(ids: string[], labels: Map<string, string>, fallback = 'Unbekanntes Produkt') {
  return [...new Set(ids.map(id => labels.get(id) ?? fallback))];
}
