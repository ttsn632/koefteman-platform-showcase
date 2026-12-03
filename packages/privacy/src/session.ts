// Pseudonymisation session (docs/PSEUDONYMISIERUNG.md). One session per model request or chat session: it replaces
// people and identifiers by placeholders before the call, checks the answer and puts the real values back afterwards.
// The mapping (placeholder -> real value) lives only inside the session object: it is never part of the model input,
// it does not serialise (JSON.stringify and util.inspect show only a count) and a log line can only ever carry the
// pseudonymised form (see log.ts).
import { DEFAULT_NAME_DETECTORS, nameRegex, type Detector, type Span } from './names';
import { PATTERN_DETECTORS } from './detectors';
import { drawPlaceholder, placeholderTokens, secureRandom, type PlaceholderKind, type Random } from './placeholders';
import { maskedValue } from './mask';

export type EntityType = 'customer' | 'driver' | 'staff' | 'person';

// A person the backend already knows, by id from the database layer (customer, driver, staff member). The id is only
// the key that keeps one person on one placeholder; it never reaches the placeholder or the model.
export interface KnownEntity {
  type: EntityType;
  id: string | number;
  name?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  aliases?: Array<string | null | undefined>;
  email?: string | null;
  phone?: string | null;
  iban?: string | null;
  address?: string | null;
  customerNumber?: string | number | null;
  // Someone who yields (a former employee): a name or name part shared with exactly one person who does not yield goes
  // to that person; it stays hidden either way.
  yields?: boolean;
}

export interface SessionOptions {
  entities?: KnownEntity[];
  // The optional name layer for names nobody told us about. Default: salutations and common first names. `false`
  // switches it off; known entities and the patterns always run.
  nameDetectors?: Detector[] | false;
  // Also replace the first and the last name on their own ("Herr Müller", "Tolga hat angerufen"). Default true.
  nameParts?: boolean;
  // Structured context: keys whose whole value is one placeholder of a kind (see FIELD_KINDS), merged over the defaults;
  // null drops a default.
  fieldKinds?: Record<string, PlaceholderKind | null>;
  random?: Random;
}

export type IssueKind = 'unknown_placeholder' | 'clear_value' | 'invented_name';

// What the check found in a model answer. Never carries the real value: a clear value is named by its kind and position.
export interface Issue {
  kind: IssueKind;
  start: number;
  end: number;
  placeholder?: string;
  detector?: string;
}

// mask: the Vorführ-Modus (docs/VORFUEHRMODUS.md): a placeholder becomes the masked shape of its value ("M***",
// "+49 *** ** 12", "***@***"), never the value itself. The answer is checked the same way.
export interface RestoreOptions {
  mask?: boolean;
}

export interface RestoreResult {
  ok: boolean;
  text?: string;
  issues: Issue[];
}

interface Entry {
  placeholder: string;
  kind: PlaceholderKind;
  value: string;
}

const ENTITY_KIND: Record<EntityType, PlaceholderKind> = { customer: 'customer', driver: 'driver', staff: 'staff', person: 'person' };

// Keys in structured context whose whole string value is personal, normalised (lower case, no "_" or "-").
const FIELD_KINDS: Record<string, PlaceholderKind> = {
  customername: 'person', drivername: 'person', staffname: 'person', employeename: 'person', contactname: 'person',
  recipientname: 'person', sendername: 'person', fullname: 'person', firstname: 'person', lastname: 'person', surname: 'person',
  givenname: 'person', vorname: 'person', nachname: 'person',
  email: 'email', emailaddress: 'email', mail: 'email', replyto: 'email',
  phone: 'phone', phonenumber: 'phone', mobile: 'phone', mobilephone: 'phone', telephone: 'phone', tel: 'phone', telefon: 'phone', handy: 'phone',
  iban: 'iban',
  street: 'address', streetaddress: 'address', address: 'address', addressline: 'address', addressline1: 'address', addressline2: 'address',
  strasse: 'address', straße: 'address', anschrift: 'address', adresse: 'address',
  customernumber: 'customerNumber', kundennummer: 'customerNumber',
  customerid: 'reference', userid: 'reference', driverid: 'reference', staffid: 'reference',
  employeeid: 'reference', memberid: 'reference', contactid: 'reference', personid: 'reference',
};

// "name" and "displayName" are personal only inside a person ({customer: {name}}), not on a product ({items: [{name}]}).
const GENERIC_NAME_KEYS = new Set(['name', 'displayname']);
// Bare "id" inside a person container becomes a REF_ placeholder; outside (product.id, order id) it stays clear.
const GENERIC_ID_KEYS = new Set(['id']);
const PERSON_CONTAINERS = /^(customers?|drivers?|staff|employees?|persons?|people|contacts?|recipients?|senders?|users?|members?|kunden?|fahrer|mitarbeiter(innen)?|personen?|absender|empfänger|empfaenger)$/;
const FLEXIBLE_ID_KINDS = new Set<PlaceholderKind>(['iban', 'customerNumber', 'identifier']);
// Contact kinds replaced in free text outbound; reference stays out so bare DB ids never rewrite business amounts.
const KNOWN_CONTACT_KINDS = new Set<PlaceholderKind>(['email', 'phone', 'iban', 'address', 'customerNumber', 'identifier']);
// Answer clear-value scan: contacts plus issued references (outbound replace does not use this set).
const CLEAR_SCAN_KINDS = new Set<PlaceholderKind>([...KNOWN_CONTACT_KINDS, 'reference']);
// Person kinds whose clear values (and name parts) must not appear in a model answer.
const PERSON_CLEAR_KINDS = new Set<PlaceholderKind>(['person', 'customer', 'driver', 'staff']);

// Parts of a name that are ordinary words on their own ("Ludwig van der Berg", "Ali bin Hassan", "Dr."): never replaced alone.
const NAME_PARTICLES = new Set(['von', 'vom', 'van', 'der', 'den', 'die', 'das', 'dem', 'des', 'del', 'della', 'dos', 'zum', 'zur', 'und',
  'ten', 'ter', 'bin', 'ibn', 'binti', 'oğlu', 'dr.', 'prof.', 'frau', 'herr']);

const normalizeKey = (key: string) => key.toLowerCase().replace(/[_\-\s]/g, '');

// The key that makes two spellings of one value the same value.
function valueKey(kind: PlaceholderKind, value: string): string {
  const v = value.normalize('NFC').trim();
  switch (kind) {
    case 'email': return v.toLowerCase().replace(/\s*(?:\(at\)|\[at\]|\{at\}|\(ät\))\s*/g, '@').replace(/\s*(?:\(dot\)|\[dot\]|\(punkt\)|\[punkt\])\s*/g, '.');
    case 'phone': {
      const digits = v.replace(/\(0\)/g, '').replace(/[^\d+]/g, '');
      const normalized = digits.replace(/^\+49|^0049/, '0').replace(/^\+/, '00');
      // Domestic forms without a leading 0 ("176…", numeric 176…) share the key with 0/+49/0049.
      return /^[1-9]/.test(normalized) ? `0${normalized}` : normalized;
    }
    case 'iban': return v.replace(/\s+/g, '').toUpperCase();
    case 'customerNumber': case 'identifier': return v.replace(/[\s\-/]/g, '').toUpperCase();
    default: return v.toLocaleLowerCase('de').replace(/\s+/g, ' ');
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export class PseudonymSession {
  readonly id: string;
  #random: Random;
  #byPlaceholder = new Map<string, Entry>();
  #byKey = new Map<string, string>();
  #taken = new Set<string>();
  #surfaces: Array<{ text: string; placeholder: string }> = [];
  #ambiguous = new Set<string>();
  #yielding = new Set<string>();
  #winner = new Map<string, string>();
  #knownContacts = new Set<string>();
  #nameDetectors: Detector[];
  #nameParts: boolean;
  #fieldKinds: Record<string, PlaceholderKind>;

  constructor(options: SessionOptions = {}) {
    this.#random = options.random ?? secureRandom;
    this.#nameDetectors = options.nameDetectors === false ? [] : options.nameDetectors ?? DEFAULT_NAME_DETECTORS;
    this.#nameParts = options.nameParts ?? true;
    const kinds: Record<string, PlaceholderKind> = { ...FIELD_KINDS };
    for (const [key, kind] of Object.entries(options.fieldKinds ?? {})) {
      if (kind === null) delete kinds[normalizeKey(key)];
      else kinds[normalizeKey(key)] = kind;
    }
    this.#fieldKinds = kinds;
    this.id = drawSessionId(this.#random);
    this.addEntities(options.entities ?? []);
  }

  // Registers known people. Each gets one placeholder for the whole session; their name in every spelling, their name
  // parts and their contact data map to it (contact data to placeholders of its own kind).
  addEntities(entities: KnownEntity[]): void {
    for (const entity of entities) {
      const kind = Object.hasOwn(ENTITY_KIND, entity.type) ? ENTITY_KIND[entity.type] : undefined;
      if (!kind) throw new TypeError(`privacy: unknown entity type ${String(entity.type)}`);
      const full = (entity.name ?? [entity.firstName, entity.lastName].filter(Boolean).join(' ')).trim();
      const surfaces = [full, ...(entity.aliases ?? [])].filter((s): s is string => typeof s === 'string' && s.trim() !== '');
      const placeholder = this.#placeholder(kind, `entity:${entity.type}:${String(entity.id)}`, full || surfaces[0] || '');
      if (entity.yields === true) this.#yielding.add(placeholder);
      const parts = this.#nameParts
        ? [entity.firstName, entity.lastName, ...surfaces.flatMap(s => s.split(/\s+/))]
          .filter((p): p is string => typeof p === 'string' && [...p.trim()].length >= 3 && !NAME_PARTICLES.has(p.trim().toLocaleLowerCase('de')))
        : [];
      for (const text of [...surfaces, ...parts].map(t => t.trim())) {
        if (!this.#surfaces.some(s => s.placeholder === placeholder && valueKey('person', s.text) === valueKey('person', text))) {
          this.#surfaces.push({ text, placeholder });
        }
      }
      const contacts: Array<[PlaceholderKind, unknown]> = [
        ['email', entity.email], ['phone', entity.phone], ['iban', entity.iban], ['address', entity.address], ['customerNumber', entity.customerNumber],
      ];
      for (const [contactKind, value] of contacts) {
        if (value != null && String(value).trim() !== '') this.#register(contactKind, String(value));
      }
    }
    // A name or name part two people share ("Tolga" for Tolga Yılmaz and Tolga Kaya, or two customers both called
    // "Ayşe Demir") says nothing about which one is meant: it is still hidden, as a placeholder of its own, but never
    // pinned on either of them.
    const owners = new Map<string, Set<string>>();
    for (const s of this.#surfaces) {
      const key = valueKey('person', s.text);
      if (!owners.has(key)) owners.set(key, new Set());
      owners.get(key)!.add(s.placeholder);
    }
    this.#ambiguous.clear();
    this.#winner.clear();
    for (const [key, set] of owners) {
      if (set.size < 2) continue;
      const staying = [...set].filter(p => !this.#yielding.has(p));
      if (staying.length === 1) this.#winner.set(key, staying[0]);
      else this.#ambiguous.add(key);
    }
  }

  // Pseudonymises a text: known people's contact data, the patterns, known people's names, then the optional name layer.
  pseudonymize(text: string): string {
    let out = String(text).normalize('NFC');
    // Placeholder-shaped text in the input (a customer note saying "KUNDE_Q") must not be read back as one of ours: an
    // issued one becomes a reference to the literal text, any other is never issued in this session.
    out = out.replace(placeholderTokens(), (token: string) => {
      if (this.#byPlaceholder.has(token.toUpperCase())) return this.#register('reference', token);
      this.#taken.add(token.toUpperCase());
      return token;
    });
    // Contact data before names, so "tolga.yilmaz@example.de" goes as one e-mail address and not as two name parts.
    out = this.#replaceKnownContacts(out);
    for (const detector of PATTERN_DETECTORS) out = this.#apply(out, detector);
    out = this.#replaceKnownContacts(out);
    out = this.#replaceKnownNames(out);
    for (const detector of this.#nameDetectors) out = this.#apply(out, detector);
    return out;
  }

  // Pseudonymises structured context (objects, arrays, strings; other values pass unchanged) into a new value. Keys stay;
  // personal fields (FIELD_KINDS) become one placeholder each even when no pattern recognises their value.
  // Two passes: first registers every detection and personal field anywhere in the tree (output discarded), second
  // replaces so free-text leaves see contacts found in later keys (order-independent).
  pseudonymizeContext<T>(value: T): T {
    this.#walk(value, [], undefined);
    return this.#walk(value, [], undefined) as T;
  }

  // Finds what must not be in a model answer: placeholders this session never issued, real values of known people and
  // contact data or names in clear text (the model invented or guessed them).
  check(text: string): Issue[] {
    const answer = String(text).normalize('NFC');
    const issues: Issue[] = [];
    const tokens: Span[] = [];
    for (const m of answer.matchAll(placeholderTokens())) {
      const span = { start: m.index!, end: m.index! + m[1].length };
      tokens.push(span);
      if (!this.#byPlaceholder.has(m[1].toUpperCase())) issues.push({ kind: 'unknown_placeholder', placeholder: m[1], ...span });
    }
    const free = (s: Span) => !tokens.some(t => s.start < t.end && t.start < s.end) && !issues.some(i => s.start < i.end && i.start < s.end);
    const personClear: string[] = [];
    for (const entry of this.#byPlaceholder.values()) {
      if (!PERSON_CLEAR_KINDS.has(entry.kind)) continue;
      const full = entry.value.trim();
      if (full) personClear.push(full);
      if (!this.#nameParts) continue;
      for (const part of full.split(/\s+/)) {
        const p = part.trim();
        if ([...p].length >= 3 && !NAME_PARTICLES.has(p.toLocaleLowerCase('de'))) personClear.push(p);
      }
    }
    const known = nameRegex([...this.#surfaces.map(s => s.text), ...personClear]);
    if (known) for (const m of answer.matchAll(known)) {
      const span = { start: m.index!, end: m.index! + m[0].length };
      if (free(span)) issues.push({ kind: 'clear_value', detector: 'known-entity', ...span });
    }
    for (const entry of this.#byPlaceholder.values()) {
      if (!CLEAR_SCAN_KINDS.has(entry.kind)) continue;
      if (entry.kind === 'phone') {
        const want = valueKey('phone', entry.value);
        if (want.replace(/\D/g, '').length < 3) continue;
        for (const m of answer.matchAll(/(?<![\p{L}\p{N}_])(\+?\d[\d\s\-/().]{1,}\d)(?![\p{L}\p{N}_])/gu)) {
          if (valueKey('phone', m[1]) !== want) continue;
          const span = { start: m.index!, end: m.index! + m[1].length };
          if (free(span)) issues.push({ kind: 'clear_value', detector: 'phone', ...span });
        }
        continue;
      }
      if (entry.kind === 'reference' && /^\d+$/.test(entry.value)) continue;
      if (entry.value.length < 3) continue;
      const body = FLEXIBLE_ID_KINDS.has(entry.kind)
        ? flexibleIdBody(entry.kind, entry.value)
        : escapeRegex(entry.value).replace(/\s+/g, '[\\s\\u00a0]+');
      for (const m of answer.matchAll(new RegExp(knownContactPattern(body), 'giu'))) {
        const span = { start: m.index!, end: m.index! + m[0].length };
        if (free(span)) issues.push({ kind: 'clear_value', detector: entry.kind, ...span });
      }
    }
    for (const detector of PATTERN_DETECTORS) for (const span of detector.find(answer)) {
      if (free(span)) issues.push({ kind: 'clear_value', detector: detector.name, ...span });
    }
    for (const detector of this.#nameDetectors) for (const span of detector.find(answer)) {
      if (free(span)) issues.push({ kind: 'invented_name', detector: detector.name, ...span });
    }
    return issues.sort((a, b) => a.start - b.start);
  }

  // Checks a model answer and puts the real values back (with mask: their masked shapes). Any issue returns ok false
  // and no text; the caller asks again or reports an error. Use check() to inspect issues without restoring.
  restore(text: string, options: RestoreOptions = {}): RestoreResult {
    const issues = this.check(text);
    if (issues.length > 0) return { ok: false, issues };
    const restored = String(text).normalize('NFC').replace(placeholderTokens(), (token: string) => {
      const entry = this.#byPlaceholder.get(token.toUpperCase());
      if (!entry) return token;
      return options.mask ? maskedValue(entry.kind, entry.value) : entry.value;
    });
    return { ok: true, text: restored, issues };
  }

  // The placeholders issued so far and their kinds, without the real values (for tests, prompts and audit).
  placeholders(): Array<{ placeholder: string; kind: PlaceholderKind }> {
    return [...this.#byPlaceholder.values()].map(({ placeholder, kind }) => ({ placeholder, kind }));
  }

  // The real value behind a placeholder, for the backend only (e.g. to attach a customer's phone number to the answer).
  resolve(placeholder: string): string | undefined {
    return this.#byPlaceholder.get(placeholder.toUpperCase())?.value;
  }

  toJSON() {
    return { session: 'pseudonym', placeholders: this.#byPlaceholder.size };
  }

  [Symbol.for('nodejs.util.inspect.custom')]() {
    return `PseudonymSession { placeholders: ${this.#byPlaceholder.size} }`;
  }

  #placeholder(kind: PlaceholderKind, key: string, value: string): string {
    const existing = this.#byKey.get(key);
    if (existing) return existing;
    const placeholder = drawPlaceholder(kind, this.#taken, this.#random);
    this.#taken.add(placeholder);
    this.#byKey.set(key, placeholder);
    this.#byPlaceholder.set(placeholder, { placeholder, kind, value });
    return placeholder;
  }

  #register(kind: PlaceholderKind, value: string): string {
    const placeholder = this.#placeholder(kind, `${kind}:${valueKey(kind, value)}`, value.normalize('NFC').trim());
    if (KNOWN_CONTACT_KINDS.has(kind)) this.#knownContacts.add(placeholder);
    return placeholder;
  }

  #replaceKnownNames(text: string): string {
    // Longest first, so "Tolga Yılmaz" goes before "Tolga".
    const surfaces = [...this.#surfaces].sort((a, b) => b.text.length - a.text.length);
    let out = text;
    for (const { text: surface, placeholder } of surfaces) {
      const regex = nameRegex([surface]);
      if (!regex) continue;
      const key = valueKey('person', surface);
      const winner = this.#winner.get(key);
      if (winner && winner !== placeholder) continue;
      const ambiguous = this.#ambiguous.has(key);
      out = this.#replace(out, regex, matched => ambiguous ? this.#register('person', matched) : placeholder);
    }
    return out;
  }

  // Contact data of known people: IBAN / customer numbers / identifiers match across separators (spaces, hyphens);
  // known phones also match without a leading 0 or with +49/0049 (patterns still do not invent phones from bare digit runs).
  #replaceKnownContacts(text: string): string {
    let out = text;
    const entries = [...this.#knownContacts].map(p => this.#byPlaceholder.get(p)!).sort((a, b) => b.value.length - a.value.length);
    for (const entry of entries) {
      if (entry.kind === 'phone') {
        if (valueKey('phone', entry.value).replace(/\D/g, '').length < 3) continue;
        out = this.#replace(out, new RegExp(`(?<![\\p{L}\\p{N}_])${flexiblePhoneBody(entry.value)}(?![\\p{L}\\p{N}_])`, 'giu'), () => entry.placeholder);
        continue;
      }
      if (entry.value.length < 3) continue;
      const body = FLEXIBLE_ID_KINDS.has(entry.kind)
        ? flexibleIdBody(entry.kind, entry.value)
        : escapeRegex(entry.value).replace(/\s+/g, '[\\s\\u00a0]+');
      out = this.#replace(out, new RegExp(knownContactPattern(body), 'giu'), () => entry.placeholder);
    }
    return out;
  }

  #apply(text: string, detector: Detector): string {
    const spans = detector.find(text);
    return this.#replaceSpans(text, spans, matched => this.#register(detector.kind, matched));
  }

  #replace(text: string, regex: RegExp, to: (matched: string) => string): string {
    const spans: Span[] = [];
    for (const m of text.matchAll(regex)) spans.push({ start: m.index!, end: m.index! + m[0].length });
    return this.#replaceSpans(text, spans, to);
  }

  // Replaces spans left to right, skipping any that overlap a placeholder already in the text or an earlier span.
  #replaceSpans(text: string, spans: Span[], to: (matched: string) => string): string {
    if (spans.length === 0) return text;
    const blocked: Span[] = [];
    for (const m of text.matchAll(placeholderTokens())) blocked.push({ start: m.index!, end: m.index! + m[1].length });
    let out = '', at = 0;
    for (const span of [...spans].sort((a, b) => a.start - b.start || b.end - a.end)) {
      if (span.start < at || blocked.some(b => span.start < b.end && b.start < span.end)) continue;
      out += text.slice(at, span.start) + to(text.slice(span.start, span.end));
      at = span.end;
    }
    return out + text.slice(at);
  }

  #fieldKindFor(key: string, parentKey: string): PlaceholderKind | undefined {
    const k = normalizeKey(key);
    return (Object.hasOwn(this.#fieldKinds, k) ? this.#fieldKinds[k] : undefined)
      ?? (GENERIC_NAME_KEYS.has(k) && PERSON_CONTAINERS.test(parentKey) ? 'person' : undefined)
      ?? (GENERIC_ID_KEYS.has(k) && PERSON_CONTAINERS.test(parentKey) ? 'reference' : undefined);
  }

  #walk(value: unknown, path: string[], fieldKind: PlaceholderKind | undefined): unknown {
    if (typeof value === 'string') {
      const pseudonymized = this.pseudonymize(value);
      if (fieldKind && value.trim() !== '' && /[\p{L}\p{N}]/u.test(pseudonymized.replace(placeholderTokens(), ''))) {
        return this.#register(fieldKind, value);
      }
      return pseudonymized;
    }
    if ((typeof value === 'number' || typeof value === 'bigint') && fieldKind != null) {
      const asString = String(value);
      if (asString.trim() !== '') return this.#register(fieldKind, asString);
    }
    if (Array.isArray(value)) return value.map(item => this.#walk(item, path, fieldKind));
    if (isRecord(value)) {
      const out: Record<string, unknown> = {};
      const parent = normalizeKey(path[path.length - 1] ?? '');
      for (const [key, child] of Object.entries(value)) {
        out[key] = this.#walk(child, [...path, key], this.#fieldKindFor(key, parent));
      }
      return out;
    }
    return value;
  }
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Compact form from valueKey with optional separators between characters (IBAN spaces; customer numbers also hyphen/slash).
function flexibleIdBody(kind: PlaceholderKind, value: string): string {
  const compact = valueKey(kind, value);
  const sep = kind === 'iban' ? '[ \\t]?' : '[\\s\\-/]?';
  return [...compact].map(escapeRegex).join(sep);
}

function knownContactPattern(body: string): string {
  return `(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])`;
}

// Known phone digits with flexible separators; domestic numbers also match without the leading 0 or with +49/0049.
function flexiblePhoneBody(value: string): string {
  const digits = valueKey('phone', value).replace(/\D/g, '');
  const sep = '[\\s\\-/().]?';
  if (digits.startsWith('00')) {
    return `(?:\\+|00)${[...digits.slice(2)].map(escapeRegex).join(sep)}`;
  }
  const national = digits.startsWith('0') ? digits.slice(1) : digits;
  return `(?:(?:\\+|00)49${sep}(?:\\(0\\)${sep})?|0)?${[...national].map(escapeRegex).join(sep)}`;
}

function drawSessionId(random: Random): string {
  return Array.from({ length: 16 }, () => Math.floor(random() * 256).toString(16).padStart(2, '0')).join('');
}

export function createPseudonymSession(options: SessionOptions = {}): PseudonymSession {
  return new PseudonymSession(options);
}

// One-shot form: pseudonymises a text or structured context with the known people and returns the result together with
// the session that holds the mapping (keep it to check and restore the answer).
export function pseudonymize<T>(input: T, options: SessionOptions & { session?: PseudonymSession } = {}): { output: T; session: PseudonymSession } {
  const session = options.session ?? new PseudonymSession(options);
  if (options.session && options.entities) session.addEntities(options.entities);
  const output = (typeof input === 'string' ? session.pseudonymize(input) : session.pseudonymizeContext(input)) as T;
  return { output, session };
}
