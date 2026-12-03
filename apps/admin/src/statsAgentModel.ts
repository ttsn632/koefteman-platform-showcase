// Usta in Statistiken (docs/USTA_OEFFNUNGSZEITEN_STATISTIKEN.md, Stufe 2): the pure part of the chat. Questions about
// revenue, orders, average order value, top products and busy hours go to /api/agent/stats/chat (owner and admin); the
// answer is text only, read only, counted as the Statistiken page counts revenue. No browser, no network here.

export const STATS_AGENT_STATUS = 'Bereit · Statistiken';
export const STATS_AGENT_EMPTY = 'Frag nach Umsatz, Bestellungen, Durchschnittsbestellwert, Bestsellern oder Stoßzeiten, z. B. „Wie lief der November?“. Ich lese nur Summen und ändere nichts.';
export const STATS_AGENT_PLACEHOLDER = 'Frag z. B. „Wie lief letzte Woche?“ oder „Was verkaufen wir am meisten?“';
export const STATS_AGENT_FOOTER = 'Usta liest nur Summen · Gezählt wie unter Statistiken';
export const STATS_AGENT_BUSY = 'Usta rechnet die Statistik …';
export const STATS_AGENT_PROMPTS = ['Wie lief letzte Woche im Vergleich zur Woche davor?', 'Was sind unsere meistverkauften Produkte diesen Monat?'];
export const STATS_QUESTIONS_OFF = 'Fragen zu Statistiken beantwortet Usta erst, wenn die KI auf der Plattform eingeschaltet ist.';

// A question about revenue and sales over a period, asked on a page where another Usta answers. A question naming an
// order (#1234, Nr. 1234, Bestellung, Bestellungen) stays with Usta for the orders.
const STATS_WORDS = /(umsatz(?!steuer)|umsätze|meistverkauft|bestseller|top[- ]?(produkt|artikel|seller)|verkaufen wir|verkauft (wurde|haben)|bestellwert|warenkorb|stoßzeit|am meisten los|statistik|wie (lief|liefen|läuft)\b[^?]{0,30}\b(woche|monat|jahr|tag|januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember|wochenende))/i;
const ORDER_REF = /(#\s*\d+|\bnr\.?\s*\d+|\bbestellung(en)?\b)/i;
export const isStatsQuestion = (text: string) => STATS_WORDS.test(text) && !ORDER_REF.test(text);

export type StatsStatus = { active: boolean; questions: boolean };
export function parseStatsStatus(data: unknown): StatsStatus {
  const d = data as { active?: unknown; questions?: unknown } | null;
  return d?.active === true ? { active: true, questions: d.questions === true } : { active: false, questions: false };
}
