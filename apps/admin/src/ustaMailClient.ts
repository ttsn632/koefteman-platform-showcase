import { parseDraft, parseOverview, refusalText, type MailDraft, type MailOverview } from './ustaMailModel';

// The browser side of Usta's mailbox (docs/USTA_MAIL.md): the RPCs under the person's own login (owners and admins,
// the area E-Mails switched on) and the Worker's two routes. "Senden" is the only way a mail leaves, and only from here,
// on the person's click (source admin_ui); Usta's drafts are saved, never sent.

export type MailResult<T> = { ok: true; value: T } | { ok: false; error: string; code?: string };

const hintOf = (error: unknown): string | undefined => {
  const hint = (error as { hint?: unknown } | null)?.hint;
  return typeof hint === 'string' ? hint : undefined;
};
async function rpc<T>(db: any, name: string, args: Record<string, unknown>, parse: (v: unknown) => T | null): Promise<MailResult<T>> {
  try {
    const { data, error } = await db.rpc(name, args);
    if (error) return { ok: false, error: refusalText(hintOf(error)), code: hintOf(error) };
    const value = parse(data);
    return value === null ? { ok: false, error: refusalText(null) } : { ok: true, value };
  } catch {
    return { ok: false, error: refusalText(null) };
  }
}
async function route(db: any, path: string, body: Record<string, unknown>): Promise<{ ok: boolean; status: number; data: any }> {
  const { data } = await db.auth.getSession();
  const token = data?.session?.access_token;
  if (!token) return { ok: false, status: 401, data: null };
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  return { ok: res.ok, status: res.status, data: await res.json().catch(() => null) };
}

export const loadMailOverview = (db: any, tenantId: string) => rpc<MailOverview>(db, 'usta_mail_overview_v1', { p_tenant_id: tenantId }, parseOverview);

export type MailText = { text: string | null; analysis: string | null };
export const loadMailText = (db: any, tenantId: string, mailId: string) => rpc<MailText>(db, 'usta_mail_text_v1', { p_tenant_id: tenantId, p_mail_id: mailId },
  v => v && typeof v === 'object' ? { text: typeof (v as any).text === 'string' ? (v as any).text : null, analysis: typeof (v as any).analysis === 'string' ? (v as any).analysis : null } : null);

// What the person changes on the card ("Bearbeiten"); attachments: Belege of the business by their ids.
export type DraftEdit = { to: string[]; cc: string[]; subject: string; body: string; attachments: string[] };
export const saveMailDraft = (db: any, tenantId: string, draftId: string | null, mailId: string | null, edit: DraftEdit) =>
  rpc<MailDraft>(db, 'save_usta_mail_draft_v1', { p_tenant_id: tenantId, p_draft_id: draftId, p_mail_id: mailId, p_to: edit.to, p_cc: edit.cc,
    p_subject: edit.subject, p_body: edit.body, p_attachments: edit.attachments, p_source: 'admin_ui' }, parseDraft);

export const discardMailDraft = (db: any, tenantId: string, draftId: string) =>
  rpc<MailDraft>(db, 'discard_usta_mail_draft_v1', { p_tenant_id: tenantId, p_draft_id: draftId, p_source: 'admin_ui' }, parseDraft);

export const setMailDone = (db: any, tenantId: string, mailId: string, done: boolean) =>
  rpc<true>(db, 'set_usta_mail_status_v1', { p_tenant_id: tenantId, p_mail_id: mailId, p_done: done, p_source: 'admin_ui' }, () => true);

// "Senden": the person's click. The Worker claims the draft under this login and sends it; the answer is the stored draft
// (sent, or failed with its reason).
export async function sendMailDraft(db: any, tenantId: string, draftId: string): Promise<MailResult<MailDraft> & { draft?: MailDraft | null }> {
  try {
    const { ok, data } = await route(db, '/api/usta/mail/send', { tenantId, draftId, source: 'admin_ui' });
    const draft = parseDraft(data?.draft);
    if (ok && draft) return { ok: true, value: draft };
    return { ok: false, error: typeof data?.error === 'string' ? data.error : refusalText(data?.code), code: data?.code, draft };
  } catch {
    return { ok: false, error: refusalText(null) };
  }
}

// "Antwort entwerfen" (Mail page, Usta app) or a new mail from an instruction: Usta's draft, or its question back.
export async function composeMail(db: any, tenantId: string, input: { mailId?: string; instruction?: string }): Promise<MailResult<{ draft: MailDraft | null; answer: string }>> {
  try {
    const { ok, data } = await route(db, '/api/usta/mail/compose', { tenantId, ...input });
    if (!ok) return { ok: false, error: typeof data?.error === 'string' ? data.error : refusalText(data?.code), code: data?.code };
    return { ok: true, value: { draft: parseDraft(data?.mailDraft), answer: typeof data?.answer === 'string' ? data.answer : '' } };
  } catch {
    return { ok: false, error: refusalText(null) };
  }
}

// Belege of the business to attach (the newest; list_accounting_documents_v1, owners and admins).
export type AttachableDocument = { id: string; fileName: string; sizeBytes: number };
export const loadAttachableDocuments = (db: any, tenantId: string) => rpc<AttachableDocument[]>(db, 'list_accounting_documents_v1',
  { p_tenant_id: tenantId, p_status: null, p_limit: 30, p_before: null, p_before_id: null },
  v => Array.isArray((v as any)?.documents) ? ((v as any).documents as any[]).flatMap(d => typeof d?.id === 'string' ? [{ id: d.id,
    fileName: typeof d.fileName === 'string' ? d.fileName : typeof d.originalFileName === 'string' ? d.originalFileName : 'Beleg',
    sizeBytes: Number(d.sizeBytes ?? d.fileSize) || 0 }] : []) : null);
