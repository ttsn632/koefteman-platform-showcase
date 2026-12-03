// Usta in Belege, Stufe 2 "Briefe und Dokumente" (docs/USTA_BELEGE.md, migration 202612031301_usta_letters.sql): the
// admin Worker's part of a letter photographed in Usta's chat. The photo is filed and read as every chat upload
// (/api/agent/belege/upload, the receipt AI); when the reading (or the person) says it is a letter or another document,
// the chat asks here:
//   POST /api/agent/belege/letter {tenantId, documentId}: Usta briefs the owner. The document's recognized text
//     (read under the person's login, get_accounting_document_v1) goes to Usta's model, pseudonymised
//     (@koefteman/agents/letters); never a sensitive letter (marked, or its head reads like one), never one with access
//     data, never in the Vorführ-Modus. The reading is stored under the person's login (record_usta_letter_v1: the
//     document becomes a letter or document with sender, date, category). When it needs an answer and the letter gives
//     the sender's mail address and Usta's mail is on, the reply is a draft of Usta's mail (save_usta_mail_draft_v1 after the
//     reading is stored, linked with set_usta_letter_v1; sent only by the person's "Senden" on its card); otherwise it is
//     a letter text the owner sends by post. A letter Usta read already is answered from the database (no model call, no
//     second draft).
//   POST /api/agent/belege/letter/pdf {tenantId, documentId}: the reply by post as an A4 PDF (letterPdf.ts) for the owner
//     to print and send. Nothing is stored or sent.
// Filing ("Ablegen") is the person's approve_accounting_document_v1 on the card, as for a receipt; nothing here files or
// sends. Gates: owner or admin, Usta's area Belege open for the caller (usta_belege_access_v1). Usage: agent.belege. Log
// lines carry ids and codes only: no sender, text, summary or address.
import { readLetter, type LetterReading } from '@koefteman/agents/letters';
import type { MailUsage } from '@koefteman/agents/mail';
import type { AgentModel } from '@koefteman/agents/model';
import { buildReplyLetterPdf, germanDate, replyLetterFileName } from '@koefteman/documents/letter-pdf';
import { looksSensitive } from '@koefteman/documents/sensitive';
import { credentialIn } from './ustaGuides';
import { ONE_TIME_CODE } from './ustaMailApi';
import { parseDraft } from './ustaMailModel';

export const USTA_LETTER_PATHS = ['/api/agent/belege/letter', '/api/agent/belege/letter/pdf'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// How much of the letter the sensitive rule reads: its head (sender, subject, first lines), not the small print.
const SENSITIVE_HEAD = 2000;
const SENDABLE = ['invoice', 'receipt', 'credit_note'];
// Access data as letters print them ("Ihr Initialpasswort lautet: …", "Aktivierungscode: …", "Freischaltcode …"): next to
// the chat's own check (credentialIn) and the one-time codes of mails (ONE_TIME_CODE).
const LETTER_SECRET = /(?<![\p{L}\d])(initial-?)?(passw(?:ort|ört)|kennwort|zugangs-?(?:code|daten)|aktivierungs-?(?:code|id|schlüssel)|freischalt(?:ungs)?-?code|benutzerkennung|pin|puk)(?![\p{L}\d])[^\n]{0,24}?[:=]?\s+\S*\d\S*/iu;
export const letterHasSecret = (text: string) => !!credentialIn(text)?.pasted || ONE_TIME_CODE.test(text) || LETTER_SECRET.test(text);

export type UstaLettersEnv = { VITE_SUPABASE_URL: string; SUPABASE_SERVICE_ROLE_KEY: string };
type Access = { token: string; tenantId: string; userId: string; role: string; body: Record<string, unknown> };
export type UstaLettersDeps = {
  json: (body: unknown, status?: number, errorClass?: string, reason?: string) => Response;
  authorizeTenant: (req: Request, env: never, roles: string[]) => Promise<Access | Response>;
  supabaseRequest: (env: never, path: string, token: string, init?: RequestInit) => Promise<Response>;
  logEvent: (level: 'info' | 'warn' | 'error', event: string, fields?: Record<string, unknown>) => void;
  // Usta's model when the platform switched it on (AGENT_AI_PROVIDER), else null; the AI budget (agent.belege).
  model: (env: never, tenantId: string) => AgentModel | null;
  usage: (env: never, tenantId: string) => MailUsage;
  // The Vorführ-Modus for the caller (fails closed: true when it cannot be read).
  masked: (env: never, access: Access) => Promise<boolean>;
  now?: () => Date;
};

class CallError extends Error {
  constructor(readonly status: number, readonly hint: string | undefined) { super(`rpc ${status}`); }
}
const hintOf = (error: unknown) => (error instanceof CallError ? error.hint : undefined);
const errorName = (error: unknown) => (error instanceof Error ? error.name : typeof error);

// Why Usta did not brief: the card says so and still lets the person file the letter.
export type LetterSkip = 'sensitive' | 'no_text' | 'credentials' | 'model_off';
export const LETTER_SKIPS: Record<LetterSkip, string> = {
  sensitive: 'Das sieht nach einem sensiblen Brief aus (z. B. Gesundheit, Krankenkasse, Strafsache). Usta liest ihn nicht weiter; bitte selbst ansehen und ablegen.',
  no_text: 'Vom Brief ist noch kein Text erkannt. Usta kann ihn erst zusammenfassen, wenn der Text da ist (unter Belege: „Jetzt auf diesem Gerät erkennen“).',
  credentials: 'Im Brief stehen Zugangsdaten oder ein Code. Usta gibt ihn nicht an die KI; bitte selbst ansehen und ablegen.',
  model_off: 'Usta liest Briefe, sobald die KI für Usta auf der Plattform eingeschaltet ist. Ablegen geht schon.',
};

const FAILURES: Record<string, [number, string]> = {
  agent_off: [403, 'Usta ist für Belege in diesem Betrieb nicht eingeschaltet.'],
  role_not_released: [403, 'Usta ist in Belege nur für Inhaber und Admin freigegeben.'],
  read_only: [403, 'Usta ist in Belege nur für Inhaber und Admin freigegeben.'],
  not_found: [404, 'Diesen Beleg gibt es nicht (mehr).'],
  document_not_found: [404, 'Diesen Beleg gibt es nicht (mehr).'],
  not_a_letter: [409, 'Das ist ein Beleg für die Buchhaltung, kein Brief. Bitte erst unter „Korrigieren“ die Art ändern.'],
  demo_mode: [403, 'Im Vorführ-Modus liest Usta keine Briefe.'],
  invalid_letter: [422, 'Usta hat den Brief nicht sauber lesen können. Bitte selbst ansehen und ablegen.'],
  no_reply: [409, 'Zu diesem Brief gibt es keinen Antworttext.'],
  invalid_input: [400, 'Bitte einen Beleg angeben.'],
  budget_exhausted: [429, 'Das KI-Budget dieses Monats ist aufgebraucht.'],
  daily_budget_exhausted: [429, 'Usta hat sein Tagesbudget aufgebraucht. Morgen geht es weiter.'],
  answer_check_failed: [502, 'Usta konnte den Brief nicht sicher zusammenfassen (Datenschutzprüfung). Bitte selbst ansehen und ablegen.'],
  model_rate_limited: [429, 'Usta ist gerade ausgelastet. Bitte gleich noch einmal.'],
};
const failure = (code: string): [number, string] => FAILURES[code] ?? [502, 'Usta hat gerade einen technischen Fehler, wir sind informiert.'];

// The document as the chat's card shows it (as belegeCard in worker.ts, plus Usta's reading): never a path or a link.
export function letterDocument(document: Record<string, unknown>) {
  const pick = (k: string) => document[k] ?? null;
  return { id: pick('id'), fileName: pick('fileName'), status: pick('status'), documentType: pick('documentType'), extractionStatus: pick('extractionStatus'),
    supplierName: pick('supplierName'), documentDate: pick('documentDate'), totalCents: pick('totalCents'), vatCents: pick('vatCents'),
    currency: pick('currency'), category: pick('category'), sensitive: pick('sensitive'), hints: Array.isArray(document.hints) ? document.hints : [],
    extraction: document.extraction && typeof document.extraction === 'object' ? { documentType: (document.extraction as Record<string, unknown>).documentType ?? null } : null,
    letter: pick('letter') };
}

// YYYY-MM-DD in a time zone.
const dayIn = (now: Date, timeZone: string) => {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  }
};

// The subject of a reply when Usta gave none.
export const replySubjectFor = (reading: Pick<LetterReading, 'letterDate'>) =>
  reading.letterDate ? `Ihr Schreiben vom ${germanDate(reading.letterDate)}` : 'Ihr Schreiben';

export function createUstaLetterRoutes(deps: UstaLettersDeps) {
  const now = () => deps.now?.() ?? new Date();
  async function userCall<T>(env: UstaLettersEnv, token: string, name: string, args: Record<string, unknown>): Promise<T> {
    const res = await deps.supabaseRequest(env as never, `rpc/${name}`, token, { method: 'POST', body: JSON.stringify(args) });
    const text = await res.text();
    if (!res.ok) {
      let hint: unknown;
      try { hint = JSON.parse(text).hint; } catch { hint = undefined; }
      throw new CallError(res.status, typeof hint === 'string' && /^[a-z_]{1,40}$/.test(hint) ? hint : undefined);
    }
    return (text ? JSON.parse(text) : null) as T;
  }
  const refuse = (code: string, tenantId?: string) => {
    const [status, error] = failure(code);
    deps.logEvent(status >= 500 ? 'error' : 'warn', 'usta_letter', { outcome: 'refused', tenantId, reason: code });
    return deps.json({ error, code }, status, status === 400 ? 'invalid_input' : status === 403 ? 'forbidden' : status === 429 ? 'rate_limited' : status === 404 || status === 409 ? 'invalid_input' : 'upstream_error', code);
  };

  // Owner or admin with the area Belege open, and the document under the person's login; or the refusal.
  async function open(req: Request, env: UstaLettersEnv): Promise<{ access: Access; documentId: string; document: Record<string, unknown> } | Response> {
    const access = await deps.authorizeTenant(req, env as never, ['owner', 'admin']);
    if (access instanceof Response) return access;
    const documentId = typeof access.body.documentId === 'string' && UUID.test(access.body.documentId) ? access.body.documentId : null;
    if (!documentId) return refuse('invalid_input', access.tenantId);
    try {
      const gate = await userCall<{ enabled?: unknown; released?: unknown } | null>(env, access.token, 'usta_belege_access_v1', { p_tenant_id: access.tenantId });
      if (gate?.enabled !== true) return refuse('agent_off', access.tenantId);
      if (gate.released !== true) return refuse('role_not_released', access.tenantId);
      const document = await userCall<Record<string, unknown> | null>(env, access.token, 'get_accounting_document_v1', { p_tenant_id: access.tenantId, p_document_id: documentId });
      if (!document || typeof document !== 'object') return refuse('not_found', access.tenantId);
      return { access, documentId, document };
    } catch (error) {
      const hint = hintOf(error);
      if (hint && FAILURES[hint]) return refuse(hint, access.tenantId);
      deps.logEvent('error', 'usta_letter', { outcome: 'failed', tenantId: access.tenantId, errorName: errorName(error), reason: hint });
      return deps.json({ error: 'Der Beleg konnte gerade nicht gelesen werden. Bitte gleich noch einmal.', code: 'unavailable' }, 503, 'upstream_error', 'usta_letter_read');
    }
  }

  // The business's name and today in its time zone (for the reply and the deadline).
  async function business(env: UstaLettersEnv, access: Access): Promise<{ name: string | null; today: string }> {
    let name: string | null = null, timeZone = 'Europe/Berlin';
    try {
      const res = await deps.supabaseRequest(env as never, `tenants?id=eq.${encodeURIComponent(access.tenantId)}&select=name,timezone&limit=1`, access.token);
      const row = res.ok ? (await res.json() as Array<{ name?: string | null; timezone?: string | null }>)[0] : null;
      name = typeof row?.name === 'string' && row.name.trim() ? row.name.trim() : null;
      if (typeof row?.timezone === 'string' && row.timezone.trim()) timeZone = row.timezone.trim();
    } catch { /* the reply then greets without the name */ }
    return { name, today: dayIn(now(), timeZone) };
  }

  // Whether Usta's mail is open for this person (a reply by mail is then a draft there).
  async function mailOpen(env: UstaLettersEnv, access: Access): Promise<boolean> {
    try {
      const a = await userCall<{ areas?: Array<{ area?: string; enabled?: boolean; access?: string | null }> } | null>(env, access.token, 'usta_access_v1', { p_tenant_id: access.tenantId });
      const area = a?.areas?.find(x => x.area === 'mail');
      return area?.enabled === true && area.access === 'propose';
    } catch {
      return false;
    }
  }

  // POST /api/agent/belege/letter {tenantId, documentId}
  async function letter(req: Request, env: UstaLettersEnv): Promise<Response> {
    const opened = await open(req, env);
    if (opened instanceof Response) return opened;
    const { access, documentId, document } = opened;
    const tenantId = access.tenantId;
    const answer = (body: Record<string, unknown>) => deps.json({ document: letterDocument(document), ...body });
    if (document.letter) return answer({ letter: document.letter });
    if (document.sensitive === true) return answer({ letter: null, skipped: 'sensitive', message: LETTER_SKIPS.sensitive });
    if (document.status === 'rejected' || SENDABLE.includes(String(document.documentType ?? '')) || document.mimeType === 'application/xml') {
      return refuse('not_a_letter', tenantId);
    }
    const text = typeof document.text === 'string' ? document.text.trim() : '';
    const skip = (why: LetterSkip) => {
      deps.logEvent('info', 'usta_letter', { outcome: 'skipped', tenantId, reason: why });
      return answer({ letter: null, skipped: why, message: LETTER_SKIPS[why] });
    };
    if (!text) return skip('no_text');
    if (looksSensitive(text.slice(0, SENSITIVE_HEAD))) return skip('sensitive');
    if (letterHasSecret(text)) return skip('credentials');
    if (await deps.masked(env as never, access)) return refuse('demo_mode', tenantId);
    const model = deps.model(env as never, tenantId);
    if (!model) return skip('model_off');
    const { name, today } = await business(env, access);
    const read = await readLetter({ text, today, businessName: name, model, usage: deps.usage(env as never, tenantId) });
    if (!read.ok) {
      const response = refuse(read.code, tenantId);
      if (read.retryAfterSeconds) response.headers.set('retry-after', String(read.retryAfterSeconds));
      return response;
    }
    const reading = read.letter;
    try {
      let stored = await userCall<Record<string, unknown>>(env, access.token, 'record_usta_letter_v1', {
        p_tenant_id: tenantId, p_document_id: documentId, p_source: 'ai',
        p_letter: { kind: reading.needsReply ? 'reply' : 'file', summary: reading.summary, proposal: reading.proposal, deadline: reading.deadline,
          letterDate: reading.letterDate, sender: reading.sender, category: reading.category,
          ...(reading.needsReply ? { replyChannel: 'letter', replyTo: reading.reply?.to ?? null,
            replySubject: reading.reply?.subject || replySubjectFor(reading), replyBody: reading.reply?.body ?? null } : {}) },
      });
      // The reply by mail, when the letter gave the address and Usta's mail is open: a draft only, sent by "Senden".
      let mailDraft: ReturnType<typeof parseDraft> = null;
      if (reading.needsReply && reading.reply?.to && await mailOpen(env, access)) {
        try {
          mailDraft = parseDraft(await userCall<unknown>(env, access.token, 'save_usta_mail_draft_v1', {
            p_tenant_id: tenantId, p_draft_id: null, p_mail_id: null, p_to: [reading.reply.to], p_cc: [],
            p_subject: reading.reply.subject || replySubjectFor(reading), p_body: reading.reply.body, p_attachments: [], p_source: 'ai',
          }));
        } catch (error) {
          // No sender set up, the area just switched off, the Vorführ-Modus: the reply stays a letter for the post.
          deps.logEvent('warn', 'usta_letter', { outcome: 'draft_failed', tenantId, reason: hintOf(error) ?? errorName(error) });
          mailDraft = null;
        }
      }
      if (mailDraft) {
        try {
          stored = await userCall<Record<string, unknown>>(env, access.token, 'set_usta_letter_v1', {
            p_tenant_id: tenantId, p_document_id: documentId, p_fields: { mailDraftId: mailDraft.id }, p_source: 'ai' });
        } catch (error) {
          // A draft no letter knows is never left to be sent: it is discarded and the reply stays a letter for the post.
          deps.logEvent('warn', 'usta_letter', { outcome: 'draft_unlinked', tenantId, reason: hintOf(error) ?? errorName(error) });
          await userCall<unknown>(env, access.token, 'discard_usta_mail_draft_v1', { p_tenant_id: tenantId, p_draft_id: mailDraft.id, p_source: 'ai' })
            .catch(discardError => deps.logEvent('warn', 'usta_letter', { outcome: 'draft_discard_failed', tenantId, reason: hintOf(discardError) ?? errorName(discardError) }));
          mailDraft = null;
        }
      }
      const fresh = await userCall<Record<string, unknown> | null>(env, access.token, 'get_accounting_document_v1', { p_tenant_id: tenantId, p_document_id: documentId })
        .catch(() => null);
      deps.logEvent('info', 'usta_letter', { outcome: 'read', tenantId, reason: reading.needsReply ? `reply:${mailDraft ? 'mail' : 'letter'}` : 'file',
        deadline: Boolean(reading.deadline) });
      return deps.json({ document: letterDocument(fresh ?? document), letter: stored, ...(mailDraft ? { mailDraft } : {}) });
    } catch (error) {
      const hint = hintOf(error);
      if (hint && FAILURES[hint]) return refuse(hint, tenantId);
      deps.logEvent('error', 'usta_letter', { outcome: 'not_recorded', tenantId, errorName: errorName(error), reason: hint });
      return deps.json({ error: 'Usta konnte den Brief gerade nicht ablegen. Bitte gleich noch einmal.', code: 'unavailable' }, 503, 'upstream_error', 'usta_letter_record');
    }
  }

  // POST /api/agent/belege/letter/pdf {tenantId, documentId}: the reply by post as a PDF.
  async function pdf(req: Request, env: UstaLettersEnv): Promise<Response> {
    const opened = await open(req, env);
    if (opened instanceof Response) return opened;
    const { access, document } = opened;
    const stored = document.letter as Record<string, unknown> | null;
    const body = typeof stored?.replyBody === 'string' ? stored.replyBody.trim() : '';
    if (!stored || stored.kind !== 'reply' || !body) return refuse(stored?.masked === true ? 'demo_mode' : 'no_reply', access.tenantId);
    const { name, today } = await business(env, access);
    const bytes = await buildReplyLetterPdf({ businessName: name ?? 'Betrieb', recipient: typeof document.supplierName === 'string' ? document.supplierName : null,
      date: today, subject: typeof stored.replySubject === 'string' ? stored.replySubject : null, body });
    deps.logEvent('info', 'usta_letter', { outcome: 'pdf', tenantId: access.tenantId });
    return new Response(bytes as Uint8Array<ArrayBuffer>, { status: 200, headers: { 'content-type': 'application/pdf', 'cache-control': 'no-store',
      'content-disposition': `attachment; filename="${replyLetterFileName(today)}"` } });
  }

  return {
    routes: { '/api/agent/belege/letter': letter, '/api/agent/belege/letter/pdf': pdf } as Record<(typeof USTA_LETTER_PATHS)[number], (req: Request, env: UstaLettersEnv) => Promise<Response>>,
  };
}
