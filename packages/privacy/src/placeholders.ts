// Placeholders (docs/PSEUDONYMISIERUNG.md): what the model sees instead of a person or an identifier. A placeholder is
// PREFIX_CODE, e.g. KUNDE_Q, PERSON_B, IBAN_17. The code is drawn at random per session from the codes still free, so it
// says nothing about the database id, the order of the people in the question or another chat.

export type PlaceholderKind =
  | 'customer' | 'driver' | 'staff' | 'person'
  | 'email' | 'phone' | 'iban' | 'address' | 'customerNumber' | 'identifier' | 'reference';

type Style = 'letter' | 'number';

export const PLACEHOLDER_KINDS: Record<PlaceholderKind, { prefix: string; style: Style }> = {
  customer: { prefix: 'KUNDE', style: 'letter' },
  driver: { prefix: 'FAHRER', style: 'letter' },
  staff: { prefix: 'MITARBEITER', style: 'letter' },
  person: { prefix: 'PERSON', style: 'letter' },
  email: { prefix: 'EMAIL', style: 'number' },
  phone: { prefix: 'TELEFON', style: 'number' },
  iban: { prefix: 'IBAN', style: 'number' },
  address: { prefix: 'ADRESSE', style: 'number' },
  customerNumber: { prefix: 'KUNDENNR', style: 'number' },
  identifier: { prefix: 'KENNUNG', style: 'number' },
  reference: { prefix: 'REF', style: 'number' },
};

// The prefix in any case ("Kunde_Q" is still ours), the code upper case only. No `i` flag: with it, \p{Lu} would also
// match lower-case letters and the genitive below would be read as part of the code.
const PREFIXES = Object.values(PLACEHOLDER_KINDS).map(k => k.prefix).sort((a, b) => b.length - a.length)
  .map(prefix => prefix.split('').map(c => `[${c}${c.toLowerCase()}]`).join('')).join('|');

// Any token shaped like one of our placeholders, issued or not. A trailing lower-case letter is allowed so the German
// genitive survives ("KUNDE_Qs Bestellung" -> "Max Müllers Bestellung"). Group 1 is the token.
export function placeholderTokens(): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}_])((?:${PREFIXES})_(?:[A-Z]{1,2}|\\d{1,4}))(?![\\p{Lu}\\p{N}_])`, 'gu');
}

export type Random = () => number;

// A uniform number in [0, 1) from the platform's CSPRNG (Workers and Node both have globalThis.crypto).
export const secureRandom: Random = () => {
  const crypto = (globalThis as { crypto?: { getRandomValues(a: Uint32Array): Uint32Array } }).crypto;
  if (!crypto) throw new Error('privacy: no crypto.getRandomValues on this platform');
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return a[0] / 2 ** 32;
};

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
// Codes in tiers: a session first uses short codes and only moves on once a tier is used up.
const TIERS: Record<Style, string[][]> = {
  letter: [LETTERS, LETTERS.flatMap(a => LETTERS.map(b => a + b))],
  number: [Array.from({ length: 99 }, (_, i) => String(i + 1)), Array.from({ length: 900 }, (_, i) => String(i + 100))],
};

// Draws a free code for a kind at random. `taken` holds tokens already issued or seen in the input, upper case.
export function drawPlaceholder(kind: PlaceholderKind, taken: Set<string>, random: Random): string {
  const { prefix, style } = PLACEHOLDER_KINDS[kind];
  for (const tier of TIERS[style]) {
    const free = tier.filter(code => !taken.has(`${prefix}_${code}`));
    if (free.length === 0) continue;
    const index = Math.min(free.length - 1, Math.floor(random() * free.length));
    return `${prefix}_${free[index]}`;
  }
  throw new Error(`privacy: no free placeholder left for ${kind}`);
}
