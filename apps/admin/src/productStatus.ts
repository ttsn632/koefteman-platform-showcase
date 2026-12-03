// The two switches of a product (docs/OPTION_RULES.md): "Im Shop" (is_available: listed on its own; off = sold only as
// an option of other products) and "Ausverkauft" (is_sold_out: orderable nowhere, neither on its own nor as an option).
// Staff may flip both, for a menu too. Pure functions, so the texts and updates are unit-testable without a browser.

export type ProductStatus = { is_available: boolean; is_sold_out: boolean };
export type StatusToggle = { label: string; on: boolean; title: string; update: Partial<ProductStatus>; disabled?: boolean };

// A menu (docs/MENUES.md) is never an option of another product: off means only "Nicht im Shop".
export function listingToggle(p: ProductStatus, isMenu = false): StatusToggle {
  if (isMenu) return p.is_available
    ? { label: 'Im Shop', on: true, title: 'Im Shop gelistet. Klicken: aus dem Shop nehmen.', update: { is_available: false } }
    : { label: 'Nicht im Shop', on: false, title: 'Nicht im Shop. Klicken: im Shop listen.', update: { is_available: true } };
  return p.is_available
    ? { label: 'Im Shop', on: true, title: 'Einzeln im Shop gelistet. Klicken: nur noch als Option anbieten.', update: { is_available: false } }
    : { label: 'Nur als Option', on: false, title: 'Nicht einzeln im Shop, als Option weiter bestellbar. Klicken: einzeln listen.', update: { is_available: true } };
}

export function soldOutToggle(p: ProductStatus): StatusToggle {
  return p.is_sold_out
    ? { label: 'Ausverkauft', on: false, title: 'Nirgends bestellbar, auch nicht als Option. Klicken: wieder lieferbar.', update: { is_sold_out: false } }
    : { label: 'Lieferbar', on: true, title: 'Klicken: als ausverkauft markieren (auch als Option gesperrt).', update: { is_sold_out: true } };
}

// The note next to an option's product in the option group editor.
export function optionProductNote(p: ProductStatus | undefined): string {
  if (!p) return '';
  if (p.is_sold_out) return ' · ausverkauft, im Shop nicht wählbar';
  return p.is_available ? '' : ' · nicht einzeln im Shop';
}
