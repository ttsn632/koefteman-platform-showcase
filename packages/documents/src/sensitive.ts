// Sensitive letters (docs/BELEGE.md "Sensible Briefe"): post about health, religion, trade union membership or
// criminal matters (Art. 9 and 10 GDPR), e.g. a sick note, a health insurer's letter, payroll with the church tax
// feature or a fine notice, never goes to the AI. A human marks a document as sensitive on upload or in the review;
// this rule is the automatic hook for what arrives unseen (inbound mail): it reads only the mail's subject and the file
// name, never the content, and errs on the side of caution. A match only keeps the document away from the AI; it is
// filed like any other and a human can lift the mark. A later classifier (EU-hosted or self-run) can set the same flag
// through the same RPCs.

// Word stems, matched anywhere in a word after folding umlauts and ß, so compounds match too ("Betriebskrankenkasse",
// "Monatslohnabrechnung").
const STEMS = [
  // health
  'krank', 'arbeitsunfaehig', 'attest', 'diagnose', 'befund', 'klinik',
  'berufsgenossenschaft', 'unfallanzeige', 'unfallmeldung', 'schwerbehind', 'behinderung', 'gesundheitsamt', 'mutterschutz', 'schwanger',
  'barmer',
  // religion and union membership
  'kirchensteuer', 'konfession', 'religion', 'gewerkschaft',
  // criminal matters and enforcement
  'bussgeld', 'strafbefehl', 'strafanzeige', 'staatsanwalt', 'ermittlungsverfahren', 'polizei', 'anhoerungsbogen', 'ordnungswidrigkeit',
  'vorladung', 'fuehrungszeugnis', 'pfaendung',
  // payroll and personnel files (carry the church tax feature and health data)
  'lohnabrechnung', 'gehaltsabrechnung', 'entgeltabrechnung', 'lohnsteuerbescheinigung', 'personalakte', 'sozialversicherungsausweis',
];

// Stems that would hit ordinary words inside a compound, matched only at the start of a word ("AU Bescheinigung",
// not "Bau Bescheinigung"; "ELStAM", not "Artikelstammdaten").
const WORD_STEMS = ['au-bescheinigung', 'elstam', 'reha', 'aok', 'dak', 'ikk', 'bkk'];

// "arzt" and "ärzt" inside a compound ("Zahnarztrechnung", "Betriebsärztliche"), but not "schwarz" ("Schwarztee", "geschwärzt").
const ARZT = /(?<!w)arzt|(?<!schw)aerzt/;

function fold(text: string) {
  return text.normalize('NFC').toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss')
    .replace(/[_.]+/g, ' ').replace(/\s+/g, ' ');
}

// Whether the subject or a file name points at a sensitive letter.
export function looksSensitive(...texts: Array<string | null | undefined>): boolean {
  const folded = texts.filter((t): t is string => typeof t === 'string' && t.trim() !== '').map(fold).join(' | ');
  if (!folded) return false;
  // A hyphen in a stem also matches a space or nothing ("AU Bescheinigung", "AUBescheinigung").
  return STEMS.some(stem => folded.includes(stem))
    || ARZT.test(folded)
    || WORD_STEMS.some(stem => new RegExp(`(^|[^a-z0-9])${stem.replace(/-/g, '[\\s-]?')}`).test(folded));
}
