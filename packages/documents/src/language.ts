// The main language of a recognized text (docs/BELEGE.md "Text erkennen"), as an ISO 639-1 code, for a later knowledge
// store (chunking, search per language) and for readers that do not report it themselves (the device). A
// count of very common words: cheap, offline, good enough for business letters and receipts; undefined when the text is
// too short or no language stands out.
const STOPWORDS: Record<string, readonly string[]> = {
  de: ['der', 'die', 'das', 'und', 'nicht', 'mit', 'für', 'ist', 'sie', 'ihr', 'ihre', 'wir', 'bei', 'auf', 'von', 'den', 'dem', 'des', 'eine', 'einer', 'zum',
    'zur', 'bitte', 'rechnung', 'betrag', 'summe', 'datum', 'seite', 'gesamt', 'mwst', 'ust', 'netto', 'brutto', 'sehr', 'geehrte', 'freundlichen', 'grüßen'],
  en: ['the', 'and', 'of', 'to', 'for', 'is', 'you', 'your', 'with', 'on', 'this', 'are', 'we', 'from', 'by', 'please', 'invoice', 'total', 'amount', 'date',
    'page', 'dear', 'regards', 'thank', 'payment', 'due'],
  tr: ['ve', 'bir', 'bu', 'için', 'ile', 'da', 'de', 'çok', 'olarak', 'fatura', 'tutar', 'toplam', 'tarih', 'sayın', 'saygılarımızla', 'kdv', 'ödeme', 'adet'],
  fr: ['le', 'la', 'les', 'et', 'des', 'du', 'une', 'pour', 'avec', 'est', 'vous', 'votre', 'nous', 'sur', 'facture', 'montant', 'date', 'madame', 'monsieur', 'tva'],
  it: ['il', 'lo', 'gli', 'e', 'di', 'che', 'per', 'con', 'una', 'sono', 'del', 'della', 'fattura', 'importo', 'totale', 'gentile', 'cordiali', 'saluti', 'iva'],
  es: ['el', 'los', 'las', 'y', 'que', 'para', 'con', 'una', 'por', 'del', 'su', 'factura', 'importe', 'total', 'fecha', 'estimado', 'saludos', 'iva'],
  nl: ['de', 'het', 'een', 'en', 'van', 'voor', 'met', 'niet', 'zijn', 'wij', 'u', 'uw', 'factuur', 'bedrag', 'totaal', 'datum', 'geachte', 'groeten', 'btw'],
  pl: ['i', 'w', 'na', 'z', 'do', 'nie', 'się', 'jest', 'dla', 'oraz', 'faktura', 'kwota', 'razem', 'data', 'szanowni', 'pozdrowieniami', 'vat'],
};
const LOOKUP = new Map<string, string[]>();
for (const [language, words] of Object.entries(STOPWORDS)) for (const word of words) LOOKUP.set(word, [...(LOOKUP.get(word) ?? []), language]);

export function detectLanguage(text: string | null | undefined): string | undefined {
  const words = (text ?? '').toLowerCase().match(/\p{L}+/gu) ?? [];
  if (words.length < 8) return undefined;
  const score = new Map<string, number>();
  // A word of several languages counts for each of them a little less.
  for (const word of words) for (const language of LOOKUP.get(word) ?? []) score.set(language, (score.get(language) ?? 0) + 1 / (LOOKUP.get(word)!.length));
  const [best, second] = [...score.entries()].sort((a, b) => b[1] - a[1]);
  if (!best || best[1] < 3 || best[1] < words.length * 0.04) return undefined;
  return !second || best[1] >= second[1] * 1.5 ? best[0] : undefined;
}

// A language code as stored: ISO 639-1, lower case; anything else is dropped.
export const languageCode = (value: unknown) => typeof value === 'string' && /^[a-z]{2}$/.test(value.trim().toLowerCase()) ? value.trim().toLowerCase() : undefined;
