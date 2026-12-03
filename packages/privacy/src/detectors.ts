// Pattern detection (docs/PSEUDONYMISIERUNG.md): contact data and identifiers in free text (order notes, receipts,
// letters, mails) that the known people from the database did not already cover. Each detector errs on the side of
// replacing: a false hit only hides a harmless number from the model and comes back unchanged in the answer.
import type { Detector, Span } from './names';

const BEFORE = '(?<![\\p{L}\\p{N}_])';
const AFTER = '(?![\\p{L}\\p{N}_])';

// Every match the adjust step accepts. A rejected candidate is retried one character later, so a long false match
// ("01.11.2026 0221 123456" is no phone number as a whole) cannot hide a real one inside it.
function scan(regex: RegExp, text: string, adjust: (match: RegExpExecArray) => Span | null = m => ({ start: m.index, end: m.index + m[0].length })): Span[] {
  const out: Span[] = [];
  const re = new RegExp(regex.source, regex.flags.includes('g') ? regex.flags : regex.flags + 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const span = adjust(m);
    if (span && span.end > span.start) {
      out.push(span);
      re.lastIndex = span.end;
    } else {
      re.lastIndex = m.index + 1;
    }
  }
  return out;
}

// max.mustermann@example.de, ayşe.öztürk@örnek.com.tr, and the spelt-out "max (at) example (punkt) de".
export const emailDetector: Detector = {
  name: 'email',
  kind: 'email',
  find(text) {
    const plain = new RegExp(`(?<![\\p{L}\\p{N}._%+-])[\\p{L}\\p{N}._%+-]+@[\\p{L}\\p{N}-]+(?:\\.[\\p{L}\\p{N}-]+)*\\.\\p{L}{2,}${AFTER}`, 'gu');
    const spelt = new RegExp(`${BEFORE}[\\p{L}\\p{N}._%+-]+[ \\t]*(?:\\(at\\)|\\[at\\]|\\{at\\}|\\(ät\\))[ \\t]*[\\p{L}\\p{N}-]+(?:[ \\t]*(?:\\.|\\(dot\\)|\\[dot\\]|\\(punkt\\)|\\[punkt\\])[ \\t]*[\\p{L}\\p{N}-]+)+${AFTER}`, 'giu');
    return [...scan(plain, text), ...scan(spelt, text)];
  },
};

// ISO 13616 check digits.
export function validIban(iban: string): boolean {
  const s = iban.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const digits = (s.slice(4) + s.slice(0, 4)).replace(/[A-Z]/g, c => String(c.charCodeAt(0) - 55));
  let rest = 0;
  for (const d of digits) rest = (rest * 10 + Number(d)) % 97;
  return rest === 1;
}

// DE89 3704 0044 0532 0130 00, also without spaces, lower case or followed by more capitals ("... 00 BIC COBADEFFXXX").
// The longest prefix with valid check digits wins; a German IBAN with a typo (22 characters, digits only) still counts.
export const ibanDetector: Detector = {
  name: 'iban',
  kind: 'iban',
  find(text) {
    const regex = new RegExp(`${BEFORE}[A-Za-z]{2}\\d{2}(?:[ \\t]?[A-Za-z0-9]){11,32}`, 'gu');
    return scan(regex, text, m => {
      const raw = m[0];
      const positions: number[] = [];
      [...raw].forEach((c, i) => { if (!/\s/.test(c)) positions.push(i); });
      const compact = raw.replace(/\s+/g, '').toUpperCase();
      for (let len = Math.min(34, compact.length); len >= 15; len--) {
        const candidate = compact.slice(0, len);
        const end = m.index + positions[len - 1] + 1;
        const boundary = !/[\p{L}\p{N}_]/u.test(text[end] ?? '');
        if (validIban(candidate) && boundary) return { start: m.index, end };
      }
      if (/^DE\d{20}/.test(compact)) {
        const end = m.index + positions[21] + 1;
        if (!/[\p{N}]/u.test(text[end] ?? '')) return { start: m.index, end };
      }
      return null;
    });
  },
};

const DATE = /^\d{1,2}\.\d{1,2}\.(?:\d{2}|\d{4})$/;

// German and international numbers: +49 221 1234567, +49 (0) 176 12345678, 0049 30 123456, (0221) 123 45 67,
// 0176/12345678, 0221-12 34 56, +90 532 123 45 67; and any number after "Tel.", "Handy", "Mobil", "Fax", "WhatsApp".
export const phoneDetector: Detector = {
  name: 'phone',
  kind: 'phone',
  find(text) {
    // Each digit group takes all its digits (no backtracking into a run of digits), which keeps long numbers linear.
    const number = new RegExp(`(?<![\\p{L}\\p{N}_+])(?:(?:\\+|00)[1-9]\\d{0,2}(?:[ \\t\\-./]{0,2}\\(0\\))?|\\(?0\\d{1,5}\\)?)(?:[ \\t\\-./]{0,2}\\d{1,10}(?!\\d)){1,6}(?![\\p{N}])`, 'gu');
    const labelled = new RegExp(`(?<=(?:Tel|Telefon|Telefonnr|Telefonnummer|Tel\\.-Nr|Rufnummer|Handy|Handynummer|Mobil|Mobilnummer|Fax|WhatsApp|Phone|Mobile)\\.?[ \\t]*:?[ \\t]*)\\+?\\(?\\d[\\d \\t\\-./()]{3,22}\\d(?![\\p{N}])`, 'giu');
    const valid = (m: RegExpExecArray, min: number): Span | null => {
      const digits = m[0].replace(/\D/g, '').replace(/^00/, '');
      if (digits.length < min || digits.length > 15 || DATE.test(m[0].trim())) return null;
      // A trailing separator belongs to the sentence, not to the number.
      const trimmed = m[0].replace(/[ \t\-./]+$/, '');
      return { start: m.index, end: m.index + trimmed.length };
    };
    return [...scan(number, text, m => valid(m, 7)), ...scan(labelled, text, m => valid(m, 5))];
  },
};

const STREET_WORDS = 'Straße|Strasse|Str\\.|Str|Weg|Allee|Platz|Gasse|Ring|Damm|Ufer|Chaussee|Steig|Pfad|Markt|Wall|Graben|Promenade|Kai';
const STREET_SUFFIX = 'straße|strasse|str\\.|str|weg|allee|platz|gasse|ring|damm|ufer|chaussee|steig|stieg|pfad|markt|berg|hof|park|kamp|wall|graben|feld|garten|höhe|hoehe|grund|aue|zeile|promenade|brücke|bruecke|kai|tor|anger|acker|wiese|siedlung';
const LEADING = 'Am|An der|An den|Auf der|Auf dem|Auf den|Im|In der|In den|Zum|Zur|Hinter der|Hinter dem|Unter den|Vor dem|Alte|Alter|Altes|Neue|Neuer|Große|Großer|Kleine|Kleiner';
const CAPITAL_WORD = '\\p{Lu}[\\p{L}ß\\-]*';
const HOUSE_NUMBER = '[ \\t]*\\d{1,4}[ \\t]?[a-zA-Z]?(?:[ \\t]?[-/][ \\t]?\\d{1,4}[a-zA-Z]?)?(?![\\p{L}\\p{N}_])';
const CITY = `\\p{Lu}[\\p{L}ß.\\-]+(?:[ \\t](?:am|an der|im|ob der|in der|bei|vor der)[ \\t]\\p{Lu}[\\p{L}ß\\-]+)?`;
const PLZ_CITY = `(?:D-)?\\d{5}[ \\t]+${CITY}`;

// Words that follow a five-digit number without it being a postcode ("12500 Euro", "20000 Bestellungen").
const NOT_A_CITY = new Set(['euro', 'eur', 'stück', 'stk', 'bestellungen', 'bestellung', 'kunden', 'artikel', 'mal', 'tage', 'punkte',
  'gramm', 'kilo', 'kg', 'liter', 'meter', 'kilometer', 'km', 'minuten', 'sekunden', 'stunden', 'besucher', 'klicks', 'aufrufe',
  'mitarbeiter', 'umsatz', 'einwohner', 'portionen', 'teller', 'menüs', 'gäste', 'mails', 'nachrichten', 'belege', 'zeichen', 'seiten',
  'lieferungen', 'lieferung']);

// After a leading preposition these are months, weekdays or business nouns, never street names ("Im Oktober 412", "Zum Menü 2").
const NOT_A_STREET_NAME = new Set([
  'januar', 'februar', 'märz', 'maerz', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'dezember',
  'montag', 'dienstag', 'mittwoch', 'donnerstag', 'freitag', 'samstag', 'sonntag', 'wochenende',
  'menü', 'menu', 'kasse', 'tisch', 'theke', 'jahr', 'monat', 'abend', 'morgen', 'mittag', 'nacht', 'woche', 'quartal', 'saison',
]);

const LEADING_RE = new RegExp(`^(?:${LEADING})[ \\t]+(${CAPITAL_WORD})`, 'u');

// Street and house number, optionally followed by postcode and town ("Musterstraße 12a, 50667 Köln", "Kölner Str. 5",
// "Am Neumarkt 3", "Bergisch Gladbacher Straße 120-122"), and a postcode with its town on its own ("50667 Köln").
export const addressDetector: Detector = {
  name: 'address',
  kind: 'address',
  find(text) {
    const street = `(?:${CAPITAL_WORD}(?:${STREET_SUFFIX})|${CAPITAL_WORD}-(?:${STREET_WORDS})|(?:${CAPITAL_WORD}[ \\t]+){1,2}(?:${STREET_WORDS})|(?:${LEADING})[ \\t]+${CAPITAL_WORD}(?:[ \\t]+${CAPITAL_WORD})?)`;
    const full = new RegExp(`${BEFORE}${street}${HOUSE_NUMBER}(?:[ \\t]*,?[ \\t]*(?:\\r?\\n[ \\t]*)?${PLZ_CITY})?`, 'gu');
    const plz = new RegExp(`(?<![\\p{L}\\p{N}_]|\\d[.,])${PLZ_CITY}`, 'gu');
    const cityWord = (m: string) => (m.replace(/^(?:D-)?\d{5}[ \t]+/, '').split(/[ \t]/)[0] ?? '').replace(/\.$/, '').toLowerCase();
    const accept = (m: RegExpExecArray): Span | null => {
      const raw = m[0].replace(/(?<=\p{L}{2})\.$/u, '');
      const leading = raw.match(LEADING_RE);
      if (leading && NOT_A_STREET_NAME.has(leading[1].toLocaleLowerCase('de'))) return null;
      return { start: m.index, end: m.index + raw.length };
    };
    return [
      ...scan(full, text, accept),
      ...scan(plz, text, m => NOT_A_CITY.has(cityWord(m[0])) ? null : { start: m.index, end: m.index + m[0].replace(/\.$/, '').length }),
    ];
  },
};

// A number after a label that says what it is. Customer numbers are their own kind (the model may need to tell two
// customers apart); everything else that identifies a person is an "identifier". Optional letter infix covers German
// SV/RVNR forms ("12 150385 M 123").
const ID_VALUE = '[A-Za-z]{0,4}-?\\d(?:[\\d\\-/]|[ \\t](?=[\\dA-Za-z])|[A-Za-z](?=[\\d \\t\\-/])){2,28}';
function labelled(name: string, kind: Detector['kind'], labels: string): Detector {
  const regex = new RegExp(`(?<=(?:^|[^\\p{L}\\p{N}_])(?:${labels})[ \\t]*[:#.]?[ \\t]*)${ID_VALUE}(?![\\p{L}\\p{N}_])`, 'giu');
  return { name, kind, find: text => scan(regex, text) };
}

export const customerNumberDetector = labelled('customer-number', 'customerNumber',
  'Kundennummer|Kundennr\\.?|Kunden-Nr\\.?|Kd\\.?[ \\t]?-?[ \\t]?Nr\\.?|KdNr\\.?|Kunden-ID|Kundenkonto|Customer[ \\t]?(?:No\\.?|Number|ID)|Müşteri[ \\t]?(?:No|Numarası)');

export const identifierDetector = labelled('identifier', 'identifier',
  'Personalnummer|Personal-Nr\\.?|Pers\\.?-?Nr\\.?|Mitgliedsnummer|Mitglieds-Nr\\.?|Steuer-?ID|Steuer-?IdNr\\.?|Steuer-Identifikationsnummer|Identifikationsnummer|IdNr\\.?|Steuernummer|St\\.?-?Nr\\.?|Sozialversicherungsnummer|SV-Nummer|SV-Nr\\.?|Rentenversicherungsnummer|Versichertennummer|Krankenversichertennummer|Ausweisnummer|Personalausweisnummer|Reisepassnummer|Passnummer|Führerscheinnummer|Kartennummer|Vertragsnummer|TC[ \\t]?Kimlik[ \\t]?(?:No)?');

// Database ids (UUIDs): never derived into a placeholder, never handed to the model.
export const uuidDetector: Detector = {
  name: 'uuid',
  kind: 'reference',
  find: text => scan(/(?<![0-9a-fA-F-])[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?![0-9a-fA-F-])/g, text),
};

// In the order they run: the most specific first, so an e-mail is not half taken by the phone rule, an IBAN not by a
// customer number.
export const PATTERN_DETECTORS: Detector[] = [
  emailDetector, ibanDetector, uuidDetector, customerNumberDetector, identifierDetector, phoneDetector, addressDetector,
];
