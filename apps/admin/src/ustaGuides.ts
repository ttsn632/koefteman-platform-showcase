// "Geführter Ablauf" (docs/USTA_BEREICHE.md): critical things Usta never does itself (owner's word of 03.11.2026: "er
// soll bei kritischen sachen den user durchführen"): payment providers, legal texts, later domains and large price
// changes. Usta shows a card with the steps in order, each with links into the admin (and the provider's own help);
// the person ticks a step off (usta_guide_progress, per person). A guide never carries an action: no button connects
// an account, sets a key, a token or a password, or changes a setting. The steps are fixed here, never written by a
// model; the Worker only names the guide (guideForQuestion), the admin renders it from this catalog.

// Admin pages a step may open (the person does the step there, by hand, under their own login).
export const GUIDE_ADMIN_VIEWS = ['integrations', 'legal', 'orders', 'settings'] as const;
export type GuideAdminView = typeof GUIDE_ADMIN_VIEWS[number];
export const GUIDE_INTEGRATIONS = ['stripe', 'paypal', 'sumup'] as const;
export type GuideIntegration = typeof GUIDE_INTEGRATIONS[number];
// The providers' own help pages a step may link to (https only, these hosts only).
export const GUIDE_DOC_HOSTS = ['support.stripe.com', 'www.paypal.com', 'help.sumup.com', 'www.it-recht-kanzlei.de'] as const;

export type GuideLink =
  | { kind: 'admin'; label: string; view: GuideAdminView; integration?: GuideIntegration }
  | { kind: 'docs'; label: string; url: string };
export type GuideStep = { id: string; title: string; text: string; links: GuideLink[] };
export type Guide = { id: GuideId; title: string; intro: string; steps: GuideStep[]; note: string };

export const GUIDE_IDS = ['payment_providers', 'legal_texts'] as const;
export type GuideId = typeof GUIDE_IDS[number];

const SELF = 'Zugänge, Schlüssel und Passwörter gibst du nur selbst ein, auf der Seite des Anbieters oder in der Integration; Usta sieht und setzt sie nie.';

export const GUIDES: Record<GuideId, Guide> = {
  payment_providers: {
    id: 'payment_providers',
    title: 'Zahlungsanbieter verbinden',
    intro: 'Das verbindest du selbst. Ich zeige dir die Schritte; hak sie ab, wenn sie erledigt sind.',
    steps: [
      { id: 'stripe', title: 'Stripe verbinden (Karte, Apple Pay, Google Pay)',
        text: 'In Integrationen → Stripe auf „Verbinden“ klicken und bei Stripe anmelden. Bank- und Firmendaten gibst du nur bei Stripe ein.',
        links: [{ kind: 'admin', label: 'Stripe öffnen', view: 'integrations', integration: 'stripe' },
          { kind: 'docs', label: 'Hilfe von Stripe', url: 'https://support.stripe.com/' }] },
      { id: 'paypal', title: 'PayPal verbinden',
        text: 'In Integrationen → PayPal auf „Verbinden“ klicken und dich bei PayPal mit deinem Geschäftskonto anmelden.',
        links: [{ kind: 'admin', label: 'PayPal öffnen', view: 'integrations', integration: 'paypal' },
          { kind: 'docs', label: 'PayPal für Unternehmen', url: 'https://www.paypal.com/de/business' }] },
      { id: 'sumup', title: 'SumUp-Kartenterminal (optional)',
        text: 'Nur wenn du an der Theke mit einem SumUp-Terminal kassierst: in Integrationen → SumUp verbinden und das Terminal koppeln.',
        links: [{ kind: 'admin', label: 'SumUp öffnen', view: 'integrations', integration: 'sumup' },
          { kind: 'docs', label: 'Hilfe von SumUp', url: 'https://help.sumup.com/de-DE' }] },
      { id: 'test_order', title: 'Mit einer Testbestellung prüfen',
        text: 'Im Shop eine kleine Bestellung online bezahlen und in Bestellungen nachsehen, dass sie als bezahlt ankommt.',
        links: [{ kind: 'admin', label: 'Bestellungen öffnen', view: 'orders' }] },
    ],
    note: SELF,
  },
  legal_texts: {
    id: 'legal_texts',
    title: 'Rechtstexte einrichten',
    intro: 'Rechtstexte richtest du selbst ein; ich schreibe und prüfe sie nicht. Die Schritte:',
    steps: [
      { id: 'provider', title: 'Anbieter wählen',
        text: 'In Rechtstexte wählen, ob die Texte von der IT-Recht Kanzlei kommen oder du eigene Texte einträgst.',
        links: [{ kind: 'admin', label: 'Rechtstexte öffnen', view: 'legal' }] },
      { id: 'connect_or_enter', title: 'Texte verbinden oder eintragen',
        text: 'IT-Recht Kanzlei: die Schnittstelle im Mandantenportal der Kanzlei einrichten und den Zugang selbst in Rechtstexte eintragen. Eigene Texte: Impressum, Datenschutzerklärung, AGB und Widerrufsbelehrung eintragen.',
        links: [{ kind: 'admin', label: 'Rechtstexte öffnen', view: 'legal' },
          { kind: 'docs', label: 'IT-Recht Kanzlei', url: 'https://www.it-recht-kanzlei.de/' }] },
      { id: 'shop_check', title: 'Im Shop prüfen',
        text: 'Im Shop Impressum, Datenschutz, AGB und Widerruf öffnen. Ohne Rechtstexte nimmt der Shop keine Bestellungen an.',
        links: [{ kind: 'admin', label: 'Rechtstexte öffnen', view: 'legal' }] },
      { id: 'review', title: 'Inhalt selbst verantworten',
        text: 'Ob die Texte für deinen Betrieb passen, klärst du mit der Kanzlei oder deiner Beratung; Usta gibt keine Rechtsberatung.',
        links: [] },
    ],
    note: SELF,
  },
};

export const isGuideId = (value: unknown): value is GuideId => typeof value === 'string' && (GUIDE_IDS as readonly string[]).includes(value);
export const guideOf = (value: unknown): Guide | null => isGuideId(value) ? GUIDES[value] : null;

// The topic a short question is about (a payment provider, a legal text), or null. A menu pasted as text (Sortiment, up
// to 8,000 characters) that mentions PayPal is a menu.
const TOPICS: ReadonlyArray<[GuideId, RegExp]> = [
  ['payment_providers', /(zahlungsanbieter|zahlungsdienst|zahlungsart|online-?zahlung|kartenzahlung|kartenterminal|stripe|paypal|sumup)/],
  ['legal_texts', /(rechtstext|impressum|datenschutzerkl|datenschutz-?text|\bagb\b|widerruf|it-recht)/],
];
export const GUIDE_QUESTION_MAX = 300;
const normalized = (question: unknown) => typeof question === 'string' && question.length <= GUIDE_QUESTION_MAX
  ? question.toLocaleLowerCase('de').normalize('NFC') : null;
export function guideTopic(question: unknown): GuideId | null {
  const q = normalized(question);
  return q === null ? null : TOPICS.find(([, topic]) => topic.test(q))?.[0] ?? null;
}
// A clear request to set it up ("Wie verbinde ich PayPal?", "Rechtstexte einrichten"): the guide instead of a model
// call. Never a message that names an order number or asks why or about something ("warum", "was ist mit"): that one
// the model answers, with the guide offered as a chip (guideChip).
const SET_UP = /\b(verbinde|verbinden|anbinde|anbinden|einrichte|einrichten|hinterlege|hinterlegen)\b/;
const NOT_SET_UP = /\d{2,}|\bwarum\b|\bwas ist mit\b/;
export function guideForQuestion(question: unknown): GuideId | null {
  const id = guideTopic(question);
  const q = normalized(question)!;
  return id && SET_UP.test(q) && !NOT_SET_UP.test(q) ? id : null;
}
// The chip under an answer that offers the guide; sent as the question, it is a clear request (guideForQuestion).
export const guideChip = (id: GuideId) => `Anleitung: ${GUIDES[id].title}`;

// The credential guard, before every model call of Usta (orders, Sortiment, a menu file's name and note): a key, token
// or password never goes to a model and is never kept in the chat. It fires on
// - a value that looks like a secret: a Stripe key (sk_/pk_/rk_ live/test), "Bearer …", a JWT, a hex run of 32+ or an
//   unbroken alphanumeric run of 24+ with mixed case and letters and digits, outside a link ('_' and '-' split words, so
//   file and product names pass);
// - a clear credential word (Passwort, Kennwort, API-Key, Token, Zugangsdaten, Client-Secret, PIN) with ":", "=",
//   "lautet" or "heißt" and a value of 4+ characters, letters only too ("Passwort: Sommerwind", "Die PIN lautet 4711"),
//   unless the value is one word ending with "?" or "!" ("Passwort: vergessen?"); "ist" is no such introducer;
// - any credential word, "Secret" and "Schlüssel" included, with ":"/"=", "ist" or "lautet" and a value of 6+ characters
//   that has a digit or a symbol before its end ("Mein Kennwort ist sommer2026!"; not "Das Passwort ist falsch!");
// - in a short question (GUIDE_QUESTION_MAX), any credential word with a payment provider or legal text ("Trag mir den
//   SumUp API-Key ein").
// pasted: a value was in the text (the person should replace that key at the provider).
const SECRET_VALUES = [/\b(sk|pk|rk)_(live|test)_[a-z0-9]{6,}/i, /\bbearer\s+[a-z0-9._~+/=-]{8,}/i, /\beyJ[a-z0-9_-]{8,}\.[a-z0-9_-]{6,}\.[a-z0-9_-]{4,}/i];
const URLS = /\b(?:https?:\/\/|www\.)\S+/gi;
const LONG_TOKEN = /[a-z0-9]{24,}/gi;
const secretShape = (t: string) => /^[0-9a-f]{32,}$/i.test(t)
  || /[a-z]/.test(t) && /[A-Z]/.test(t.slice(1)) && (t.match(/[a-z][0-9]|[0-9][a-z]/gi)?.length ?? 0) >= 3;
const STRICT_WORD = 'api-?keys?|api-?schlüssel[ns]?|zugangsdaten|passw(?:ort|örter)|kennw(?:ort|örter)|tokens?|client.?secrets?|pins?';
const word = (words: string) => `(?<![\\p{L}\\d])(?:${words})(?![\\p{L}\\d])`;
const CREDENTIAL_WORDS = new RegExp(word(`${STRICT_WORD}|schlüssel[ns]?|secrets?`), 'iu');
const STRICT_VALUE = new RegExp(`${word(STRICT_WORD)}\\s*(?:[:=]\\s*|\\s(?:lautet|heißt)\\s+)(\\S{4,})`, 'giu');
const ANY_VALUE = new RegExp(`${word(`${STRICT_WORD}|schlüssel[ns]?|secrets?`)}\\s*(?:[:=]\\s*|\\s(?:ist|lautet)\\s+)(\\S{6,})`, 'giu');
const valueAfter = (q: string) => [...q.matchAll(STRICT_VALUE)].some(([, v]) => !/^\p{L}+[?!]+$/u.test(v))
  || [...q.matchAll(ANY_VALUE)].some(([, v]) => /\d/.test(v) || /[!#$%&*+?@_~]/.test(v.replace(/[?!.,;:]+$/, '')));
export const CREDENTIAL_PLACEHOLDER = '[Zugangsdaten entfernt]';
export const CREDENTIAL_ASK = 'Bitte keine Zugangsdaten in den Chat schreiben.';
export const CREDENTIAL_NOTE = `${CREDENTIAL_ASK} So trägst du sie selbst sicher ein:`;
export const CREDENTIAL_ROTATE = 'Den eingefügten Schlüssel bitte beim Anbieter löschen und einen neuen anlegen: er gilt jetzt als bekannt.';
export function credentialIn(text: unknown): { guide: GuideId; pasted: boolean } | null {
  if (typeof text !== 'string' || !text) return null;
  const q = text.normalize('NFC');
  const pasted = SECRET_VALUES.some(r => r.test(q)) || valueAfter(q)
    || [...q.replace(URLS, ' ').matchAll(LONG_TOKEN)].some(([t]) => secretShape(t));
  const lower = q.toLocaleLowerCase('de');
  const topic = TOPICS.find(([, r]) => r.test(lower))?.[0] ?? null;
  if (!pasted && !(topic && q.length <= GUIDE_QUESTION_MAX && CREDENTIAL_WORDS.test(q))) return null;
  return { guide: topic ?? 'payment_providers', pasted };
}

// Who sets these up (the pages are owners' and admins'); anyone else gets one line instead of the card.
export const GUIDE_ROLES: readonly string[] = ['owner', 'admin'];
export const GUIDE_OTHER_ROLE = 'Zahlungsanbieter und Rechtstexte richten Inhaber oder Admin ein. Usta setzt dafür nie Zugänge.';
export const guideAnswer = (guide: Guide) => `${guide.title}: ${guide.intro}`;

// The catalog's rules (tests): ids as the database stores them, at most 12 steps, links only into the allowed admin
// pages or to the providers' help over https, and nothing but text and links (no action of any kind).
const ID = /^[a-z][a-z0-9_]{1,40}$/;
export function guideProblems(guide: Guide): string[] {
  const problems: string[] = [];
  const keys = (o: object, allowed: string[], where: string) => {
    for (const k of Object.keys(o)) if (!allowed.includes(k)) problems.push(`${where}: unexpected field ${k}`);
  };
  keys(guide, ['id', 'title', 'intro', 'steps', 'note'], guide.id);
  if (!ID.test(guide.id)) problems.push(`${guide.id}: id`);
  if (!guide.steps.length || guide.steps.length > 12) problems.push(`${guide.id}: 1 to 12 steps`);
  const ids = new Set<string>();
  for (const step of guide.steps) {
    const where = `${guide.id}.${step.id}`;
    keys(step, ['id', 'title', 'text', 'links'], where);
    if (!ID.test(step.id) || ids.has(step.id)) problems.push(`${where}: id`);
    ids.add(step.id);
    if (!step.title.trim() || !step.text.trim()) problems.push(`${where}: text`);
    for (const link of step.links) {
      if (link.kind === 'admin') {
        keys(link, ['kind', 'label', 'view', 'integration'], where);
        if (!(GUIDE_ADMIN_VIEWS as readonly string[]).includes(link.view)) problems.push(`${where}: view ${link.view}`);
        if (link.integration !== undefined && (link.view !== 'integrations' || !(GUIDE_INTEGRATIONS as readonly string[]).includes(link.integration))) {
          problems.push(`${where}: integration ${link.integration}`);
        }
      } else if (link.kind === 'docs') {
        keys(link, ['kind', 'label', 'url'], where);
        let url: URL | null = null;
        try { url = new URL(link.url); } catch { url = null; }
        if (!url || url.protocol !== 'https:' || !(GUIDE_DOC_HOSTS as readonly string[]).includes(url.host) || url.username || url.password || url.search) {
          problems.push(`${where}: docs ${link.url}`);
        }
      } else problems.push(`${where}: link kind`);
      if (!link.label.trim()) problems.push(`${where}: link label`);
    }
  }
  return problems;
}
