import { menuComponents, plainOptions, type StoredOption } from '@koefteman/orders/menus';
import { groupedOptions, optionLabel } from './productOptions';

type Shown = { id: string; name: string; price_delta_cents: number };
// A menu cart line's components for display: each chosen product with its surcharge and its options (grouped like
// options); the same product several times without options of its own is one row ("2× Extra Fleisch").
export type ShownComponent = { id: string; name: string; count: number; cents: number; options: { id: string; name: string; count: number; cents: number }[] };
export function cartComponents(line: { options: readonly Shown[]; component_options?: readonly (readonly Shown[])[] }): ShownComponent[] {
  const rows: ShownComponent[] = [];
  line.options.forEach((o, i) => {
    const options = groupedOptions(line.component_options?.[i] ?? []);
    const same = !options.length ? rows.find(r => r.id === o.id && !r.options.length) : undefined;
    if (same) { same.count += 1; same.cents += Number(o.price_delta_cents) || 0; }
    else rows.push({ id: o.id, name: o.name, count: 1, cents: Number(o.price_delta_cents) || 0, options });
  });
  return rows;
}

function money(cents: number, currency: string) { return new Intl.NumberFormat('de-DE', { style: 'currency', currency }).format(cents / 100); }

// The options of a line as rows (cart, checkout, confirmations): "+ Käse · 1,00 €". A menu line (component_options
// set, docs/MENUES.md) lists its chosen products instead, each with its surcharge and its options indented under it.
export function LineOptions({ line, currency }: { line: { options: readonly Shown[]; component_options?: readonly (readonly Shown[])[] }; currency: string }) {
  if (!Array.isArray(line.component_options)) return <>{groupedOptions(line.options).map(option => <span key={option.id}>+ {optionLabel(option)}{option.cents !== 0 ? ` · ${money(option.cents, currency)}` : ''}</span>)}</>;
  return <>{cartComponents(line).map((c, i) => <span className="line-component" key={`${c.id}-${i}`}>
    <span className="line-component-name">{optionLabel(c)}{c.cents !== 0 ? ` · +${money(c.cents, currency)}` : ''}</span>
    {c.options.map(o => <span className="line-component-option" key={o.id}>+ {optionLabel(o)}{o.cents !== 0 ? ` · ${money(o.cents, currency)}` : ''}</span>)}
  </span>)}</>;
}

// A placed line's stored options (order_items.options) in the shape LineOptions takes: a menu's components with their
// options, otherwise the plain options.
export function storedLine(options: unknown): { options: Shown[]; component_options?: Shown[][] } {
  const shown = (o: StoredOption): Shown => ({ id: String(o.id ?? ''), name: String(o.name ?? ''), price_delta_cents: Number(o.price_delta_cents) || 0 });
  const components = menuComponents<StoredOption>(options);
  if (components.length) return { options: components.map(c => shown(c.component)), component_options: components.map(c => c.options.map(shown)) };
  return { options: plainOptions<StoredOption>(options).map(shown) };
}
