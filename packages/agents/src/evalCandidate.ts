// Usta-Testküche, learning from operation (docs/USTA_TESTKUECHE.md "Lernen aus dem Betrieb"): a failed real Usta
// answer becomes a CANDIDATE for a new eval case. The Worker records it (record_usta_eval_candidate_v1, migration
// 202611031701) only through this module:
//   * which answers count (candidateOutcome): an error of the answer (model_refused, model_truncated,
//     model_invalid_response, model_rejected, answer_check_failed), the budget (budget_exhausted,
//     daily_budget_exhausted; the database keeps one of these per business and day), proposals the checks left out
//     (dropped), rows of a table not taken over (rows_missing). Never Art. 9 data (special_category),
//     never a refused gate or a provider outage (nothing to learn about Usta there).
//   * what is kept (scrubCandidateText): the request and at most the last four turns, each first through the
//     pseudonymisation layer (@koefteman/privacy: names, phones, e-mails, IBANs, addresses, customer numbers) and then
//     a second scrub for what a chat adds: names after "Name:", "Kunde", "bei …" or a salutation, street addresses,
//     postcode and town, order notes ("Notiz: …"), card or account numbers, URLs. The mapping of that session is thrown
//     away: placeholders stay, real values never come back. Codes and counts only besides (detail).
// The business is stored as a salted hash by the database; this module never sees or writes it.
import { createPseudonymSession } from '@koefteman/privacy/session';
import type { AgentUsage } from './model';

export const CANDIDATE_AREAS = ['orders', 'sortiment', 'import'] as const;
export type CandidateArea = typeof CANDIDATE_AREAS[number];
export const MAX_CANDIDATE_TEXT = 8000;
export const MAX_CANDIDATE_TURN = 600;
export const MAX_CANDIDATE_TURNS = 4;
export const CANDIDATE_RETENTION_DAYS = 30;

// Failure codes of an answer that make a candidate (see the header).
export const CANDIDATE_FAILURES: ReadonlySet<string> = new Set(['model_refused', 'model_truncated', 'model_invalid_response', 'model_rejected',
  'answer_check_failed', 'budget_exhausted', 'daily_budget_exhausted']);

const REPLACEMENTS: Array<[RegExp, string]> = [
  // Order notes and other free text a guest typed: the label stays, the text goes.
  [/\b(Notiz|Notizen|Anmerkung|Bemerkung|Hinweis des Gastes|Kommentar|Lieferhinweis|Nachricht des Gastes)\s*:\s*[^\n]*/giu, '$1: [entfernt]'],
  // Names after a label or a salutation the name layer may miss ("Name: Lena Fiktiv", "klingeln bei Mustermann").
  [/\b(Name|Kunde|Kundin|Gast|Besteller(?:in)?|Empfänger(?:in)?)\s*:\s*[\p{Lu}][\p{L}'-]+(?:\s+[\p{Lu}][\p{L}'-]+){0,2}/gu, '$1: NAME'],
  [/\b(Herrn?|Frau|Familie|Fam\.|Hr\.|Fr\.)\s+[\p{Lu}][\p{L}'-]+(?:\s+[\p{Lu}][\p{L}'-]+)?/gu, '$1 NAME'],
  [/\b(klingeln bei|Klingel|bei Familie|z\. ?Hd\.?)\s+[\p{Lu}][\p{L}'-]+(?:[\s-]+[\p{Lu}][\p{L}'-]+)?/gu, '$1 NAME'],
  // E-mail addresses, phone numbers, IBANs and card numbers in any spelling the patterns may have left.
  [/[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu, 'EMAIL'],
  [/(?<![\p{L}\p{N}])(?:\+|00)\d{1,3}[\s/().-]*(?:\d[\s/().-]*){6,13}\d(?![\p{N}])/gu, 'TELEFON'],
  [/(?<![\p{L}\p{N},.])0\d{2,5}[\s/-]?\d{3,}(?:[\s-]?\d{2,})*(?![\p{N},.])/gu, 'TELEFON'],
  [/\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?\b/g, 'IBAN'],
  [/(?<![\p{N}])\d(?:[\s-]?\d){12,18}(?![\p{N}])/gu, 'NUMMER'],
  // Street and house number, postcode and town.
  [/[\p{Lu}][\p{L}.-]*(?:straße|strasse|str\.|weg|gasse|allee|platz|ring|damm|ufer|chaussee|steig|pfad|markt)\s+\d{1,4}\s?[a-zA-Z]?\b/gu, 'ADRESSE'],
  [/\b\d{5}\s+[\p{Lu}][\p{L}-]+(?:\s+(?:am|an der|im)\s+[\p{Lu}][\p{L}-]+)?/gu, 'ORT'],
  [/https?:\/\/\S+/giu, 'LINK'],
];

// A text as it may be kept: pseudonymised (a session of its own, never restored), then scrubbed, cut to max.
export function scrubCandidateText(text: unknown, max = MAX_CANDIDATE_TEXT): string {
  if (typeof text !== 'string') return '';
  const session = createPseudonymSession();
  let out = session.pseudonymize(text.replace(/\r/g, ''));
  for (const [pattern, replacement] of REPLACEMENTS) out = out.replace(pattern, replacement);
  out = out.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}

// The last turns of the chat, scrubbed: [{role, content}], at most MAX_CANDIDATE_TURNS, each at most MAX_CANDIDATE_TURN.
export function scrubHistory(history: unknown): Array<{ role: 'user' | 'assistant'; content: string }> {
  if (!Array.isArray(history)) return [];
  return history.filter(t => t && typeof t === 'object')
    .map(t => ({ role: (t as { role?: unknown }).role, content: (t as { content?: unknown }).content }))
    .filter((t): t is { role: 'user' | 'assistant'; content: string } => (t.role === 'user' || t.role === 'assistant') && typeof t.content === 'string')
    .slice(-MAX_CANDIDATE_TURNS)
    .map(t => ({ role: t.role, content: scrubCandidateText(t.content, MAX_CANDIDATE_TURN) }))
    .filter(t => t.content);
}

// The outcome of an answer worth a candidate, or null. result: what answerKitchenQuestion, answerSortimentQuestion or
// importMenu returned (only its codes and counts are read).
export function candidateOutcome(result: unknown): string | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as { ok?: unknown; code?: unknown; dropped?: unknown; coverage?: { rows?: unknown; taken?: unknown } };
  if (r.ok !== true) return typeof r.code === 'string' && CANDIDATE_FAILURES.has(r.code) ? r.code : null;
  if (r.coverage && typeof r.coverage.rows === 'number' && typeof r.coverage.taken === 'number' && r.coverage.taken < r.coverage.rows) return 'rows_missing';
  if (typeof r.dropped === 'number' ? r.dropped > 0 : Array.isArray(r.dropped) && r.dropped.length > 0) return 'dropped';
  return null;
}

// Codes and counts of an answer for the reviewer: why proposals were left out, the coverage of a table, the kinds
// proposed, how many prices stayed open, the kind of an attached file. Never a name or a value.
export function candidateDetail(result: unknown, extra: { file?: 'image' | 'pdf' | 'docx'; pages?: number } = {}): Record<string, unknown> {
  const r = (result && typeof result === 'object' ? result : {}) as { code?: unknown; issues?: unknown; dropped?: unknown; proposals?: unknown;
    open?: unknown; coverage?: { rows?: unknown; taken?: unknown }; questions?: unknown };
  const count = (list: unknown, key: (x: any) => unknown) => Array.isArray(list)
    ? Object.fromEntries(Object.entries(list.reduce((m: Record<string, number>, x) => { const k = String(key(x) ?? ''); if (/^[a-z_.]{1,40}$/.test(k)) m[k] = (m[k] ?? 0) + 1; return m; }, {})).slice(0, 20))
    : undefined;
  const detail: Record<string, unknown> = {
    ...(typeof r.code === 'string' ? { code: r.code } : {}),
    ...(Array.isArray(r.issues) ? { issues: r.issues.filter(i => typeof i === 'string' && /^[a-z_]{1,40}$/.test(i)).slice(0, 5) } : {}),
    ...(Array.isArray(r.dropped) && r.dropped.length ? { dropped: count(r.dropped, d => d?.reason) } : typeof r.dropped === 'number' && r.dropped ? { dropped: { total: r.dropped } } : {}),
    ...(Array.isArray(r.proposals) && r.proposals.length ? { proposals: count(r.proposals, p => p?.kind ?? p?.action) } : {}),
    ...(Array.isArray(r.open) && r.open.length ? { openPrices: r.open.length } : {}),
    ...(Array.isArray(r.questions) && r.questions.length ? { questions: r.questions.length } : {}),
    ...(r.coverage && typeof r.coverage.rows === 'number' && typeof r.coverage.taken === 'number' ? { coverage: { rows: r.coverage.rows, taken: r.coverage.taken } } : {}),
    ...(extra.file ? { file: extra.file } : {}), ...(extra.pages ? { pages: extra.pages } : {}),
  };
  return detail;
}

// The usage of every model call of one answer, summed (the Worker wraps its meter with it).
export function usageTotals(calls: AgentUsage[]): { model: string | null; inputTokens: number; outputTokens: number; cacheWriteTokens: number; cacheReadTokens: number } {
  return calls.reduce((s, c) => ({ model: s.model ?? c.model, inputTokens: s.inputTokens + c.inputTokens, outputTokens: s.outputTokens + c.outputTokens,
    cacheWriteTokens: s.cacheWriteTokens + c.cacheWriteTokens, cacheReadTokens: s.cacheReadTokens + c.cacheReadTokens }),
  { model: null as string | null, inputTokens: 0, outputTokens: 0, cacheWriteTokens: 0, cacheReadTokens: 0 });
}

export interface EvalCandidate {
  area: CandidateArea; outcome: string; model: string | null; inputTokens: number; outputTokens: number; cacheWriteTokens: number; cacheReadTokens: number;
  requestText: string; history: Array<{ role: 'user' | 'assistant'; content: string }>; detail: Record<string, unknown>;
}

// The candidate of one answer, or null when it is not one (or nothing of the request is left after the scrub).
export function evalCandidateOf(input: { area: CandidateArea; result: unknown; question: unknown; history?: unknown; calls: AgentUsage[];
  file?: 'image' | 'pdf' | 'docx'; pages?: number }): EvalCandidate | null {
  const outcome = candidateOutcome(input.result);
  if (!outcome) return null;
  const requestText = scrubCandidateText(input.question) || (input.file ? `[${input.file === 'docx' ? 'Word-Datei' : input.file === 'pdf' ? 'PDF' : 'Foto'} ohne Nachricht]` : '');
  if (!requestText) return null;
  return { area: input.area, outcome, ...usageTotals(input.calls), requestText, history: scrubHistory(input.history),
    detail: candidateDetail(input.result, { file: input.file, pages: input.pages }) };
}
