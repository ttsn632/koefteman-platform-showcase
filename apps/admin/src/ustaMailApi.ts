// The admin Worker's part of "Usta liest und schreibt E-Mails" (docs/USTA_MAIL.md, migration 202612030231_usta_mail.sql).
//
// Inbound (email(), Cloudflare Email Routing for the business's own addresses, e.g. info@, bestellung@ and the
// catch-all of koefteman.de): the mail is FIRST forwarded unchanged to the owner's mailbox (USTA_MAIL_FORWARD), and
// only then a copy is read for Usta. Nothing of the copy can stop or change the delivery: every step after the forward
// is caught and logged. The copy, when the business has Usta and its area E-Mails on:
//   * bulk (newsletter, advertising, lists, automatic answers by their headers) or an unauthenticated sender (DMARC
//     fail): stored silently (no text, no event, no push, no model);
//   * a supplier invoice (a document attachment, an authenticated sender, the sender on the Belege list or an invoice
//     word): the attachments go to the existing Belege intake ("zu prüfen", docs/BELEGE.md), the mail is stored silently
//     (the Beleg brings its own event);
//   * anything else: read by Usta's model (pseudonymised, no links; never a mail with access data or a sensitive
//     letter), stored with category and a short summary, an event in the owner app (pushed by the app's cron) and, when
//     it asks for one, Usta's reply draft.
// Outbound: POST /api/usta/mail/compose {tenantId, mailId?, instruction?} (owners and admins) lets Usta write a draft
// (a reply to a received mail, or a new mail from the chat); POST /api/usta/mail/send {tenantId, draftId} sends one
// draft on the person's own click: claim_usta_mail_send_v1 under the person's login (refuses the source 'ai'), then the
// mail service (Resend) with the business's sender, In-Reply-To/References for a reply and a BCC to the business's
// sent-log address, then finish_usta_mail_send_v1. A chat question that asks for a mail (mailIntent) is answered here
// with the draft card instead of the orders' answer. Drafts are changed, discarded and listed by RPCs from the screens.
// Hourly in the cron: the retention purge (purge_usta_mail_v1). Log lines carry ids and codes only: no address,
// subject, text or summary.
import { authorizeSender, MAX_INBOUND_MAIL_BYTES, parseInboundMail, type InboundMail } from '@koefteman/documents/inbound';
import { sniffDocument, toBase64 } from '@koefteman/documents/files';
import { looksSensitive } from '@koefteman/documents/sensitive';
import { composeMail, readMail, replySubject, type MailFailureCode, type MailUsage, type RecentMail } from '@koefteman/agents/mail';
import type { AgentModel } from '@koefteman/agents/model';
import { credentialIn } from './ustaGuides';
import {
  answersQuestion, DRAFT_READY, forwardTarget, isMailCategory, looksLikeInvoice, MAIL_DEMO_MODE, mailEvent, mailIntent, parseDraft, refusalText,
  SILENT_CATEGORIES,
  type MailAnalysis, type MailCategory,
} from './ustaMailModel';

export const USTA_MAIL_PATHS = ['/api/usta/mail/status', '/api/usta/mail/compose', '/api/usta/mail/send'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_TEXT = 20000;
const RECENT_MAILS = 10;
// One-time codes ("Ihr Code lautet 483920", "TAN: 123456"): access data too.
export const ONE_TIME_CODE = /\b(code|bestätigungscode|sicherheitscode|verifizierungscode|einmalcode|einmalpasswort|tan|otp|pin)\b[^\n]{0,24}?\b\d{4,8}\b/i;
const NOT_FORWARDED = 'Diese Adresse ist nicht eingerichtet.';

export type UstaMailEnv = {
  VITE_SUPABASE_URL: string; SUPABASE_SERVICE_ROLE_KEY: string; RESEND_API_KEY?: string; USTA_MAIL_FORWARD?: string;
};
type Access = { token: string; tenantId: string; userId: string; role: string; body: Record<string, unknown> };
export interface ForwardableEmail {
  readonly from: string;
  readonly to: string;
  readonly raw: ReadableStream;
  readonly rawSize: number;
  setReject(reason: string): void;
  forward(rcptTo: string, headers?: Headers): Promise<void>;
}
type Route = { tenantId: string; enabled: boolean; businessName?: string | null; fromAddress?: string | null; ownAddresses?: string[];
  documents?: boolean; documentSenders?: string[] };

export type UstaMailDeps = {
  json: (body: unknown, status?: number, errorClass?: string, reason?: string) => Response;
  authorizeTenant: (req: Request, env: never, roles: string[]) => Promise<Access | Response>;
  serviceRpcJson: <T>(env: never, name: string, args: Record<string, unknown>) => Promise<T>;
  supabaseRequest: (env: never, path: string, token: string, init?: RequestInit) => Promise<Response>;
  logEvent: (level: 'info' | 'warn' | 'error', event: string, fields?: Record<string, unknown>) => void;
  // Usta's model when the platform switched it on (AGENT_AI_PROVIDER), else null; the AI budget (agent.mail).
  model: (env: never, tenantId: string) => AgentModel | null;
  usage: (env: never, tenantId: string) => MailUsage;
  // The Belege intake of the business's inbound address (docs/BELEGE.md): stores the mail's document attachments
  // "zu prüfen" and returns their ids. Throws on a failure.
  storeDocuments: (env: never, tenantId: string, mail: InboundMail, sender: string, messageId: string) => Promise<string[]>;
  // The original of a Beleg in Storage (an attachment of a mail to send).
  readOriginal: (env: never, path: string) => Promise<Uint8Array | null>;
  fetcher?: typeof fetch;
};

class CallError extends Error {
  constructor(readonly status: number, readonly hint: string | undefined) { super(`rpc ${status}`); }
}
const errorName = (error: unknown) => (error instanceof Error ? error.name : typeof error);
const hintOf = (error: unknown) => (error instanceof CallError ? error.hint : undefined);

// Answers for the chat and the compose route, in German.
const COMPOSE_FAILURES: Partial<Record<MailFailureCode | 'agent_off' | 'platform_off' | 'not_found' | 'role' | 'demo_mode', [number, string]>> = {
  platform_off: [503, 'Usta ist auf der Plattform noch nicht eingeschaltet.'],
  demo_mode: [403, MAIL_DEMO_MODE],
  agent_off: [403, 'E-Mails mit Usta sind für diesen Betrieb noch ausgeschaltet. Einschalten macht die Plattform auf Wort des Inhabers.'],
  role: [403, 'E-Mails schreibt Usta nur für Inhaber und Admins.'],
  not_found: [404, 'Diese E-Mail gibt es nicht (mehr). Bitte die Liste neu laden.'],
  invalid_input: [400, 'Bitte sag Usta kurz, was in der E-Mail stehen soll (höchstens 2.000 Zeichen).'],
  budget_exhausted: [429, 'Das KI-Budget dieses Monats ist aufgebraucht.'],
  daily_budget_exhausted: [429, 'Usta hat sein Tagesbudget aufgebraucht. Morgen geht es weiter.'],
  answer_check_failed: [502, 'Usta konnte keinen sicheren Entwurf schreiben (unbekannte Adresse oder Name im Text). Bitte genauer sagen, an wen und was.'],
  no_draft: [502, 'Usta konnte daraus keinen Entwurf machen. Bitte genauer sagen, an wen und was.'],
  model_rate_limited: [429, 'Usta ist gerade ausgelastet. Bitte gleich noch einmal.'],
};
const failure = (code: string): [number, string] => COMPOSE_FAILURES[code as keyof typeof COMPOSE_FAILURES]
  ?? [502, 'Usta hat gerade einen technischen Fehler, wir sind informiert.'];

export function createUstaMailRoutes(deps: UstaMailDeps) {
  const fetcher = () => deps.fetcher ?? fetch;
  function rpc<T>(env: UstaMailEnv, name: string, args: Record<string, unknown>): Promise<T> {
    return deps.serviceRpcJson<T>(env as never, name, args);
  }
  // An RPC under the person's own login; a refusal throws CallError with the RPC's hint.
  async function userCall<T>(env: UstaMailEnv, token: string, name: string, args: Record<string, unknown>): Promise<T> {
    const res = await deps.supabaseRequest(env as never, `rpc/${name}`, token, { method: 'POST', body: JSON.stringify(args) });
    const text = await res.text();
    if (!res.ok) {
      let hint: unknown;
      try { hint = JSON.parse(text).hint; } catch { hint = undefined; }
      throw new CallError(res.status, typeof hint === 'string' && /^[a-z_]{1,40}$/.test(hint) ? hint : undefined);
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  // ---------------------------------------------------------------------------------------------
  // Inbound
  // ---------------------------------------------------------------------------------------------
  async function receive(message: ForwardableEmail, env: UstaMailEnv): Promise<void> {
    const target = forwardTarget(env.USTA_MAIL_FORWARD, message.to);
    if (!target) {
      // Better a bounce the sender sees than a mail nobody gets.
      deps.logEvent('warn', 'usta_mail', { outcome: 'rejected', reason: 'no_forward_target' });
      message.setReject(NOT_FORWARDED);
      return;
    }
    // Delivery first and on its own: a failed forward is thrown back to Cloudflare (the mail is not taken), and nothing
    // after it can undo it.
    await message.forward(target);
    try {
      await copyToUsta(message, env);
    } catch (error) {
      deps.logEvent('error', 'usta_mail', { outcome: 'copy_failed', errorName: errorName(error), reason: hintOf(error) });
    }
  }

  async function copyToUsta(message: ForwardableEmail, env: UstaMailEnv): Promise<void> {
    if (message.rawSize > MAX_INBOUND_MAIL_BYTES) {
      deps.logEvent('info', 'usta_mail', { outcome: 'skipped', reason: 'too_large' });
      return;
    }
    const route = await rpc<Route | null>(env, 'usta_mail_route_v1', { p_address: message.to.trim().toLowerCase() });
    if (!route?.tenantId || !route.enabled) {
      deps.logEvent('info', 'usta_mail', { outcome: 'skipped', reason: route?.tenantId ? 'area_off' : 'unknown_address', tenantId: route?.tenantId });
      return;
    }
    const tenantId = route.tenantId;
    const mail = await parseInboundMail(new Uint8Array(await new Response(message.raw).arrayBuffer()));
    const sender = (mail.headerFrom ?? message.from ?? '').toLowerCase();
    const own = new Set([...(route.ownAddresses ?? []), route.fromAddress ?? ''].filter(a => a && !a.startsWith('@')));
    if (sender && own.has(sender)) {
      deps.logEvent('info', 'usta_mail', { outcome: 'skipped', reason: 'own_mail', tenantId });
      return;
    }
    const messageId = mail.messageId ?? `<no-id-${crypto.randomUUID()}@usta.invalid>`;
    const documents = mail.attachments.filter(a => sniffDocument(a.content).ok);
    const base = {
      messageId, to: message.to.trim().toLowerCase().slice(0, 254), from: sender.slice(0, 254) || null, fromName: mail.fromName?.slice(0, 200) ?? null,
      replyTo: mail.replyTo && mail.replyTo !== sender ? mail.replyTo.slice(0, 254) : null, subject: mail.subject?.slice(0, 300) ?? null,
      date: mail.date, references: mail.references ?? null, attachmentNames: mail.attachments.map(a => (a.filename ?? 'Anhang').slice(0, 200)).slice(0, 10),
    };
    const store = async (fields: { category: MailCategory; analysis: MailAnalysis; summary?: string | null; text?: string | null; documentIds?: string[] },
      reply?: string | null) => {
      const silent = SILENT_CATEGORIES.includes(fields.category) || fields.analysis === 'invoice';
      const event = silent ? null : mailEvent(fields.category, fields.summary ?? null, base.subject);
      const stored = await rpc<{ id: string; duplicate: boolean }>(env, 'record_usta_mail_v1', {
        p_tenant_id: tenantId,
        p_mail: { ...base, category: fields.category, analysis: fields.analysis, summary: fields.summary?.slice(0, 600) ?? null,
          text: fields.text ? fields.text.slice(0, MAX_TEXT) : null, silent, documentIds: fields.documentIds ?? [] },
        p_event: event,
        p_reply: reply ? { subject: replySubject(base.subject), body: reply } : null,
      });
      deps.logEvent('info', 'usta_mail', { outcome: stored.duplicate ? 'duplicate' : 'stored', tenantId, reason: `${fields.category}:${fields.analysis}`,
        draft: Boolean(reply) });
    };

    // Unauthenticated (DMARC fail) or bulk: silent, nothing read.
    if (mail.authentication?.dmarc === 'fail') return store({ category: 'spam', analysis: 'spam' });
    if (mail.bulk) return store({ category: 'newsletter', analysis: 'bulk' });

    // A supplier invoice: the Belege intake, when the business's Belege address takes mail.
    const fileNames = documents.map(a => a.filename);
    if (documents.length && route.documents) {
      const listed = authorizeSender({ envelopeFrom: message.from, headerFrom: mail.headerFrom, authentication: mail.authentication,
        senders: route.documentSenders ?? [] });
      const authenticated = listed.ok || (sender ? authorizeSender({ envelopeFrom: message.from, headerFrom: mail.headerFrom,
        authentication: mail.authentication, senders: [sender] }).ok : false);
      if (authenticated && (listed.ok || looksLikeInvoice(mail.subject, fileNames, mail.text))) {
        const documentIds = await deps.storeDocuments(env as never, tenantId, mail, listed.ok ? listed.sender : sender, messageId);
        return store({ category: 'invoice', analysis: 'invoice', summary: `${documentIds.length} Beleg${documentIds.length === 1 ? '' : 'e'} unter Belege zu prüfen.`,
          text: mail.text, documentIds });
      }
    }

    // Everything else: Usta reads it, unless it holds access data or is a sensitive letter. Those keep no text here at
    // all (the owner reads them in the mailbox they were forwarded to).
    const text = mail.text ?? '';
    if (looksSensitive(mail.subject, ...mail.attachedSubjects, ...fileNames)) return store({ category: 'other', analysis: 'sensitive', text: null });
    if (credentialIn(`${mail.subject ?? ''}\n${text}`) || ONE_TIME_CODE.test(`${mail.subject ?? ''}\n${text}`)) {
      return store({ category: 'other', analysis: 'credentials', text: null });
    }
    const model = deps.model(env as never, tenantId);
    if (!model) return store({ category: 'other', analysis: 'no_model', text });
    const read = await readMail({ mail: { fromName: mail.fromName, fromAddress: sender || null, subject: mail.subject, text, attachmentNames: base.attachmentNames },
      businessName: route.businessName ?? null, model, usage: deps.usage(env as never, tenantId) });
    if (!read.ok) {
      deps.logEvent('warn', 'usta_mail', { outcome: 'not_read', tenantId, reason: read.code });
      const noModel = read.code === 'budget_exhausted' || read.code === 'daily_budget_exhausted';
      return store({ category: 'other', analysis: noModel ? 'no_model' : 'failed', text });
    }
    const category = isMailCategory(read.category) ? read.category : 'other';
    return store({ category, analysis: SILENT_CATEGORIES.includes(category) ? 'bulk' : 'model', summary: read.summary,
      text: SILENT_CATEGORIES.includes(category) ? null : text }, SILENT_CATEGORIES.includes(category) ? null : read.reply);
  }

  // ---------------------------------------------------------------------------------------------
  // Drafts by Usta
  // ---------------------------------------------------------------------------------------------
  type ComposeOutcome = { ok: true; draft: unknown } | { ok: true; question: string } | { ok: false; code: string };

  // The area E-Mails for this person: off for the business (agent_off), on but not for this role (role), or open.
  async function areaState(env: UstaMailEnv, access: Access): Promise<'open' | 'agent_off' | 'role'> {
    const a = await userCall<{ areas?: Array<{ area?: string; enabled?: boolean; access?: string | null }> } | null>(env, access.token, 'usta_access_v1',
      { p_tenant_id: access.tenantId });
    const area = a?.areas?.find(x => x.area === 'mail');
    if (area?.enabled !== true) return 'agent_off';
    return area.access === 'propose' ? 'open' : 'role';
  }

  async function draftFor(env: UstaMailEnv, access: Access, instruction: string, mailId: string | null): Promise<ComposeOutcome> {
    if (access.role !== 'owner' && access.role !== 'admin') return { ok: false, code: 'role' };
    const state = await areaState(env, access);
    if (state !== 'open') return { ok: false, code: state };
    const model = deps.model(env as never, access.tenantId);
    if (!model) return { ok: false, code: 'platform_off' };
    const overview = await userCall<{ masked?: boolean; mails?: Array<Record<string, unknown>> } | null>(env, access.token, 'usta_mail_overview_v1', { p_tenant_id: access.tenantId });
    if (overview?.masked === true) return { ok: false, code: 'demo_mode' };
    const mails = (overview?.mails ?? []).filter(m => m.silent !== true);
    let answering: Record<string, unknown> | null = null;
    if (mailId) {
      try {
        answering = await userCall<Record<string, unknown>>(env, access.token, 'usta_mail_text_v1', { p_tenant_id: access.tenantId, p_mail_id: mailId });
      } catch (error) {
        if (hintOf(error) === 'not_found') return { ok: false, code: 'not_found' };
        throw error;
      }
      // A mail with access data or a sensitive letter is answered by the person, not drafted by the model.
      if (answering?.analysis === 'credentials' || answering?.analysis === 'sensitive') answering = { ...answering, text: null };
    }
    const list = [...(answering ? [answering] : []), ...mails.filter(m => m.id !== mailId)].slice(0, RECENT_MAILS);
    const recent: RecentMail[] = list.map((m, i) => ({ ref: `M${i + 1}`, id: String(m.id), fromName: (m.fromName as string) ?? null,
      fromAddress: (m.from as string) ?? null, replyTo: (m.replyTo as string) ?? null, subject: (m.subject as string) ?? null,
      summary: (m.summary as string) ?? null, receivedAt: (m.receivedAt as string) ?? null, text: m === answering ? (m.text as string) ?? null : null }));
    const result = await composeMail({ instruction: instruction || 'Schreib eine passende, kurze Antwort.', recent, answering: mailId,
      model, usage: deps.usage(env as never, access.tenantId) });
    if (!result.ok) return { ok: false, code: result.code };
    if ('question' in result) return { ok: true, question: result.question };
    const draft = await userCall<unknown>(env, access.token, 'save_usta_mail_draft_v1', {
      p_tenant_id: access.tenantId, p_draft_id: null, p_mail_id: result.draft.replyTo, p_to: result.draft.to, p_cc: result.draft.cc,
      p_subject: result.draft.subject, p_body: result.draft.body, p_attachments: [], p_source: 'ai',
    });
    return { ok: true, draft };
  }

  function answer(outcome: ComposeOutcome, tenantId: string): Response {
    if (outcome.ok && 'question' in outcome) return deps.json({ answer: outcome.question, proposals: [], actions: [] });
    if (outcome.ok) {
      deps.logEvent('info', 'usta_mail', { outcome: 'drafted', tenantId });
      return deps.json({ answer: DRAFT_READY, proposals: [], actions: [], mailDraft: parseDraft(outcome.draft) });
    }
    const [status, text] = failure(outcome.code);
    deps.logEvent('warn', 'usta_mail', { outcome: 'draft_failed', tenantId, reason: outcome.code });
    return deps.json({ error: text, code: outcome.code }, status, status === 400 ? 'invalid_input' : status === 403 ? 'forbidden' : status === 429 ? 'rate_limited' : 'upstream_error', outcome.code);
  }

  // The outcome of a draft, or the Response for a failure that is no outcome (no sender, a technical error).
  async function settle(access: Access, run: () => Promise<ComposeOutcome>): Promise<ComposeOutcome | Response> {
    try {
      return await run();
    } catch (error) {
      const hint = hintOf(error);
      if (hint === 'agent_off' || hint === 'role_not_released' || hint === 'read_only') return { ok: false, code: 'agent_off' };
      if (hint === 'demo_mode') return { ok: false, code: 'demo_mode' };
      if (hint === 'mail_not_configured') return deps.json({ error: 'Für diesen Betrieb ist noch kein Absender eingerichtet.', code: hint }, 409, 'invalid_input', hint);
      deps.logEvent('error', 'usta_mail', { outcome: 'draft_failed', tenantId: access.tenantId, errorName: errorName(error), reason: hint });
      return deps.json({ error: 'Usta hat gerade einen technischen Fehler, wir sind informiert.', code: 'unavailable' }, 503, 'upstream_error', 'usta_mail_draft');
    }
  }
  async function guarded(access: Access, run: () => Promise<ComposeOutcome>): Promise<Response> {
    const outcome = await settle(access, run);
    return outcome instanceof Response ? outcome : answer(outcome, access.tenantId);
  }

  // POST /api/usta/mail/status {tenantId}: whether Usta's chat writes mails for this person (area open, model on); the
  // chat keeps mail requests with the orders' Usta only then (useKitchenAgent).
  async function status(req: Request, env: UstaMailEnv): Promise<Response> {
    const access = await deps.authorizeTenant(req, env as never, ['owner', 'admin']);
    if (access instanceof Response) return access;
    try {
      return deps.json({ active: await areaState(env, access) === 'open' && !!deps.model(env as never, access.tenantId) });
    } catch {
      return deps.json({ active: false });
    }
  }

  // POST /api/usta/mail/compose {tenantId, mailId?, instruction?}: Usta's draft (reply or new mail) as a card.
  async function compose(req: Request, env: UstaMailEnv): Promise<Response> {
    const access = await deps.authorizeTenant(req, env as never, ['owner', 'admin']);
    if (access instanceof Response) return access;
    const mailId = typeof access.body.mailId === 'string' && UUID.test(access.body.mailId) ? access.body.mailId : null;
    const instruction = typeof access.body.instruction === 'string' ? access.body.instruction.trim() : '';
    if (!mailId && !instruction) return answer({ ok: false, code: 'invalid_input' }, access.tenantId);
    return guarded(access, () => draftFor(env, access, instruction, mailId));
  }

  // The mail request and the answers to Usta's own questions back since, ending with the new answer; null when the
  // history does not end in that chain.
  function followUpOf(history: Array<{ role?: unknown; content?: unknown }>, question: string): string[] | null {
    const parts = [question];
    for (let i = history.length - 1; i >= 1; i -= 2) {
      const asked = history[i], said = history[i - 1];
      if (asked?.role !== 'assistant' || said?.role !== 'user' || typeof asked.content !== 'string' || typeof said.content !== 'string') return null;
      if (!answersQuestion(asked.content.trim(), parts[0]!)) return null;
      if (mailIntent(said.content)) return [said.content, ...parts];
      parts.unshift(said.content.trim());
    }
    return null;
  }

  // The chat of Usta (kitchenAgentChat): a question that asks for a mail is answered with a draft card, also the answer
  // to Usta's own question back ("… An wen soll die E-Mail gehen?"). Null: not a mail question, or the area E-Mails off
  // for the business or Usta's model off on the platform (the orders answer it, as without the area).
  async function chat(env: UstaMailEnv, access: Access): Promise<Response | null> {
    const question = typeof access.body.question === 'string' ? access.body.question.trim() : '';
    const history = Array.isArray(access.body.history) ? access.body.history as Array<{ role?: unknown; content?: unknown }> : [];
    const chain = mailIntent(question) ? [question] : followUpOf(history, question);
    if (!chain) return null;
    if (access.role !== 'owner' && access.role !== 'admin') return null;
    const instruction = chain.join('\n');
    const outcome = await settle(access, () => draftFor(env, access, instruction.slice(0, 2000), null));
    if (!(outcome instanceof Response) && !outcome.ok && (outcome.code === 'agent_off' || outcome.code === 'platform_off')) return null;
    return outcome instanceof Response ? outcome : answer(outcome, access.tenantId);
  }

  // ---------------------------------------------------------------------------------------------
  // Sending (the person's click only)
  // ---------------------------------------------------------------------------------------------
  type Claimed = { id: string; from: string; fromName: string | null; to: string[]; cc: string[]; bcc: string | null; subject: string; body: string;
    attempt: number; inReplyTo: string | null; references: string | null; files: Array<{ path: string; fileName: string; mimeType: string }> };

  async function finish(env: UstaMailEnv, tenantId: string, draftId: string, ok: boolean, providerId: string | null, errorCode: string | null) {
    return rpc<unknown>(env, 'finish_usta_mail_send_v1', { p_tenant_id: tenantId, p_draft_id: draftId, p_ok: ok, p_provider_id: providerId, p_error_code: errorCode });
  }

  // POST /api/usta/mail/send {tenantId, draftId, source}: owners and admins, on their own click ("Senden").
  async function send(req: Request, env: UstaMailEnv): Promise<Response> {
    const access = await deps.authorizeTenant(req, env as never, ['owner', 'admin']);
    if (access instanceof Response) return access;
    const draftId = typeof access.body.draftId === 'string' && UUID.test(access.body.draftId) ? access.body.draftId : null;
    if (!draftId) return deps.json({ error: 'Diese E-Mail gibt es nicht (mehr).', code: 'not_found' }, 400, 'invalid_input', 'draft_id');
    if (!env.RESEND_API_KEY) return deps.json({ error: 'Der Versand ist auf der Plattform noch nicht eingerichtet.', code: 'not_configured' }, 503, 'config_missing', 'resend');
    // Usta never sends: a request that says it comes from the AI is refused by the database, too.
    const source = access.body.source === 'api' ? 'api' : access.body.source === 'ai' ? 'ai' : 'admin_ui';
    let claimed: Claimed;
    try {
      claimed = await userCall<Claimed>(env, access.token, 'claim_usta_mail_send_v1', { p_tenant_id: access.tenantId, p_draft_id: draftId, p_source: source });
    } catch (error) {
      const hint = hintOf(error);
      if (hint) return deps.json({ error: refusalText(hint), code: hint }, hint === 'not_found' ? 404 : hint === 'confirm_required' || hint === 'agent_off' || hint === 'role_not_released' || hint === 'demo_mode' ? 403 : 409, 'invalid_input', hint);
      return deps.json({ error: refusalText('send_failed'), code: 'unavailable' }, 503, 'upstream_error', 'usta_mail_claim');
    }
    const tenantId = access.tenantId;
    const attachments: Array<{ filename: string; content: string }> = [];
    for (const file of claimed.files ?? []) {
      const bytes = await deps.readOriginal(env as never, file.path).catch(() => null);
      if (!bytes) {
        const draft = await finish(env, tenantId, draftId, false, null, 'attachment_unavailable');
        return deps.json({ error: refusalText('attachment_unavailable'), code: 'attachment_unavailable', draft: parseDraft(draft) }, 502, 'upstream_error', 'attachment_unavailable');
      }
      attachments.push({ filename: file.fileName, content: toBase64(bytes) });
    }
    const from = claimed.fromName ? `"${claimed.fromName.replace(/["\\]/g, '')}" <${claimed.from}>` : claimed.from;
    const headers = claimed.inReplyTo ? { 'In-Reply-To': claimed.inReplyTo, References: (claimed.references || claimed.inReplyTo).slice(0, 2000) } : undefined;
    let res: Response | null = null;
    try {
      res = await fetcher()('https://api.resend.com/emails', {
        method: 'POST',
        headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json', 'idempotency-key': `usta-mail-${claimed.id}-${claimed.attempt}` },
        body: JSON.stringify({ from, to: claimed.to, ...(claimed.cc.length ? { cc: claimed.cc } : {}), ...(claimed.bcc ? { bcc: [claimed.bcc] } : {}),
          subject: claimed.subject, text: claimed.body, ...(headers ? { headers } : {}), ...(attachments.length ? { attachments } : {}) }),
      });
    } catch {
      res = null;
    }
    let providerId: string | null = null;
    if (res?.ok) {
      const body = await res.json().catch(() => null) as { id?: unknown } | null;
      providerId = typeof body?.id === 'string' && /^[A-Za-z0-9._:-]{1,120}$/.test(body.id) ? body.id : null;
    }
    // A 4xx: the mail service refused it (it did not leave). A timeout or 5xx: unknown; the next "Senden" uses the same
    // idempotency key, so it leaves at most once.
    const code = res?.ok ? null : res && res.status >= 400 && res.status < 500 && res.status !== 429 ? 'provider_rejected' : 'send_unconfirmed';
    let draft: unknown;
    try {
      draft = await finish(env, tenantId, draftId, !code, providerId, code);
    } catch (error) {
      deps.logEvent('error', 'usta_mail', { outcome: 'not_recorded', tenantId, errorName: errorName(error), reason: hintOf(error) });
      draft = null;
    }
    deps.logEvent(code ? 'warn' : 'info', 'usta_mail', { outcome: code ? 'send_failed' : 'sent', tenantId, reason: code ?? undefined, providerStatus: res?.status });
    if (code) return deps.json({ error: refusalText(code), code, draft: parseDraft(draft) }, 502, 'upstream_error', code);
    return deps.json({ draft: parseDraft(draft) });
  }

  // ---------------------------------------------------------------------------------------------
  // Cron: the retention purge, once an hour
  // ---------------------------------------------------------------------------------------------
  const due = (tick: Date | null) => !!tick && tick.getUTCMinutes() < 5;
  async function scheduled(env: UstaMailEnv): Promise<void> {
    try {
      const purged = await rpc<{ texts?: number; mails?: number; drafts?: number }>(env, 'purge_usta_mail_v1', {});
      deps.logEvent('info', 'cron_job', { job: 'usta_mail_purge', outcome: 'ok', count: (purged?.texts ?? 0) + (purged?.mails ?? 0) + (purged?.drafts ?? 0) });
    } catch (error) {
      deps.logEvent('error', 'cron_job', { job: 'usta_mail_purge', outcome: 'failed', errorName: errorName(error) });
    }
  }

  return {
    routes: { '/api/usta/mail/status': status, '/api/usta/mail/compose': compose, '/api/usta/mail/send': send } as Record<(typeof USTA_MAIL_PATHS)[number], (req: Request, env: UstaMailEnv) => Promise<Response>>,
    receive, chat, due, scheduled,
  };
}
