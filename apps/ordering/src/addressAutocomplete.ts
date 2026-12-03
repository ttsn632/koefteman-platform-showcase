// Address autocomplete in the checkout (docs/ADRESS_AUTOVERVOLLSTAENDIGUNG.md). The browser only talks to the shop's
// own /api/address/* routes; the Worker asks Google. Nothing is stored in the browser: the Places session token
// lives in component state for one address entry. Every failure ends in the plain fields the customer types into.
export type AddressSuggestion = { placeId: string; mainText: string; secondaryText: string };
export type LookedUpAddress = { street: string; houseNumber: string; postalCode: string; city: string };
type Fetcher = typeof fetch;

export const ADDRESS_INPUT_MIN = 3;
export const ADDRESS_INPUT_MAX = 120;
export const ADDRESS_ATTRIBUTION = 'Adressvorschläge von Google Maps';

// Asked once per page load; an error counts as switched off.
let enabledOnce: Promise<boolean> | null = null;
export function addressLookupEnabled(fetcher: Fetcher = fetch): Promise<boolean> {
  enabledOnce ??= fetcher('/api/address/status').then(async res => res.ok && (await res.json())?.enabled === true).catch(() => false);
  return enabledOnce;
}
export function resetAddressLookupStatus() { enabledOnce = null; }

// One token per address entry, ended by the selection (Google bills the suggestions and the details as one session).
export function newPlacesSession(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_');
}

async function post(fetcher: Fetcher, path: string, body: unknown, signal?: AbortSignal) {
  const res = await fetcher(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal });
  const data = await res.json().catch(() => null) as Record<string, unknown> | null;
  return { ok: res.ok && data?.enabled === true, data };
}

// null: no suggestions to show (switched off, limited, unavailable). The customer goes on typing by hand.
export async function suggestAddresses(tenantId: string, input: string, sessionToken: string, signal?: AbortSignal,
  fetcher: Fetcher = fetch): Promise<AddressSuggestion[] | null> {
  const text = input.trim();
  if (text.length < ADDRESS_INPUT_MIN || text.length > ADDRESS_INPUT_MAX) return [];
  const { ok, data } = await post(fetcher, '/api/address/autocomplete', { tenantId, input: text, sessionToken }, signal);
  if (!ok || !Array.isArray(data?.suggestions)) return null;
  return (data.suggestions as AddressSuggestion[]).filter(s => typeof s?.placeId === 'string' && typeof s.mainText === 'string')
    .map(s => ({ placeId: s.placeId, mainText: s.mainText, secondaryText: typeof s.secondaryText === 'string' ? s.secondaryText : '' }));
}

export async function lookUpAddress(tenantId: string, placeId: string, sessionToken: string,
  fetcher: Fetcher = fetch): Promise<LookedUpAddress | null> {
  const { ok, data } = await post(fetcher, '/api/address/details', { tenantId, placeId, sessionToken });
  const a = data?.address as Partial<LookedUpAddress> | null | undefined;
  if (!ok || !a || typeof a !== 'object') return null;
  const text = (value: unknown) => typeof value === 'string' ? value.trim() : '';
  return { street: text(a.street), houseNumber: text(a.houseNumber), postalCode: text(a.postalCode), city: text(a.city) };
}

// The checkout keeps street and house number in one field ("Straße & Hausnummer").
export function addressLine(address: Pick<LookedUpAddress, 'street' | 'houseNumber'>): string {
  return [address.street, address.houseNumber].filter(Boolean).join(' ');
}

// A part Google does not know never clears what the customer typed: a long street spanning several postal codes
// comes back without one.
export type PostalPlace = Pick<LookedUpAddress, 'postalCode' | 'city'>;
export function fillPostalPlace(typed: PostalPlace, address: PostalPlace): PostalPlace {
  return { postalCode: address.postalCode || typed.postalCode, city: address.city || typed.city };
}

// Names every part still missing after a selection; empty when the address is complete.
export function addressHint(address: LookedUpAddress, filled: PostalPlace): string {
  const missing = [!address.street && 'Straße', !address.houseNumber && 'Hausnummer', !filled.postalCode && 'PLZ', !filled.city && 'Ort']
    .filter((part): part is string => Boolean(part));
  if (!missing.length) return '';
  return `Bitte ergänze ${missing.length > 1 ? `${missing.slice(0, -1).join(', ')} und ${missing.at(-1)}` : missing[0]}.`;
}
