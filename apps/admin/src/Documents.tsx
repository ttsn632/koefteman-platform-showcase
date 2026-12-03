import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { supabase } from './main';
import { useCommandIntent } from './commandIntent';
import { preparePhoto } from './documentImage';
import { ocrSupported, recognizable, recognizeFile, type RecognizedText } from './documentOcr';
import {
  QUICK_TYPES, TYPE_LABELS, UPLOAD_KINDS, type UploadKind, typeOpen, actionsFor, agentRecognition, aiState, asksForType, blocksApproval, canRecognizeHere, isFiledOnly, isSendable, changes, documentErrorMessage, extractionNote, filterOptions, formFrom, formatCents,
  formatDate, formatDateTime, formatSize, hintTone, historyLine, isSuggested, rowMeta, rowTitle, severest, savedMessage, statusBadge, textNote, visibleHints,
  attachmentCount, isMailUpload, mailMeta, mailSender, mailTextNote, mailTitle, mailUploadMessage, zReportState,
  type AccountingDocument, type DocumentCounts, type DocumentMail, type DocumentSettings, type Filter, type FormState, type MailUpload,
} from './documentsModel';
import DocumentScanner, { type ScanResult } from './DocumentScanner';
import DocumentSettingsSheet from './DocumentSettings';
import { splitPageTexts } from './scanModel';
import { useMediaQuery } from './ui/useMediaQuery';
import { AgentInline } from './ui/AgentMessages';
import { deadlineText, parseLetter } from './belegeAgentModel';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import Field, { Select } from './ui/Field';
import Icon from './ui/Icon';
import ListRow from './ui/ListRow';
import Notice from './ui/Notice';
import Panel from './ui/Panel';
import PageHeader from './ui/PageHeader';
import Segmented from './ui/Segmented';
import Sheet from './ui/Sheet';
import StatusBadge from './ui/StatusBadge';
import Switch from './ui/Switch';

// "Belege" (docs/BELEGE.md): receipts, supplier invoices and letters of the business. Upload, scan with the phone's camera
// (several pages become one PDF) or forward them by mail; the text of each PDF or photo is recognized right away (with
// the platform's AI when it is set up and on, otherwise on this device) for filing; check and correct the
// fields (AI suggestions when switched on), approve or reject, and send approved documents to the receipt address of
// Lexware Office, one mail each. Owners and admins only. Same member RPCs and Worker
// endpoints an API or AI client with a member token uses; nothing is sent without a human's approval. "E-Mails" lists
// the mails themselves (forwarded to the inbound address or uploaded as an Outlook .msg) with their text and the
// documents they brought; a mail is only filed.
const SPLIT_QUERY = '(min-width: 900px)';
const PAGE_SIZE = 100;
const FILE_ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp,.xml,application/xml,text/xml,.msg,application/vnd.ms-outlook';
// While a send or an AI read is open, the list is read again every few seconds.
const ACTIVE_REFRESH_MS = 5000;

type Db = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: any; error: { code?: string; hint?: string; message?: string } | null }>;
  storage: { from(bucket: string): { download(path: string): Promise<{ data: Blob | null; error: unknown }> } } };

async function accessToken() {
  const { data } = await supabase!.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Bitte melde dich erneut an.');
  return token;
}
async function api<T>(path: string, body: Record<string, unknown> | FormData): Promise<T> {
  const form = body instanceof FormData;
  const response = await fetch(path, { method: 'POST', headers: { authorization: `Bearer ${await accessToken()}`, ...(form ? {} : { 'content-type': 'application/json' }) },
    body: form ? body : JSON.stringify({ ...body, source: 'admin_ui' }) });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? 'Das hat nicht geklappt. Bitte erneut versuchen.');
  return payload as T;
}
async function rpc<T>(db: Db, name: string, args: Record<string, unknown>, fallback?: string): Promise<T> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(documentErrorMessage(error, fallback));
  return data as T;
}

// The original, read with the member's session (Storage policy: owners and admins of the tenant) and shown from a
// local blob: an image as <img>, a PDF in the browser's PDF viewer, an e-invoice as plain text. Never as HTML.
function Preview({ document }: { document: AccountingDocument }) {
  const [state, setState] = useState<{ url?: string; text?: string; error?: string } | null>(null);
  useEffect(() => {
    let live = true, url: string | undefined;
    setState(null);
    (supabase as unknown as Db).storage.from('accounting-documents').download(document.path).then(async ({ data, error }) => {
      if (!live) return;
      if (error || !data) { setState({ error: 'Die Datei konnte nicht geladen werden.' }); return; }
      if (document.mimeType === 'application/xml') { const text = await data.text(); if (live) setState({ text: text.slice(0, 20000) }); return; }
      url = URL.createObjectURL(new Blob([data], { type: document.mimeType }));
      setState({ url });
    }, () => { if (live) setState({ error: 'Die Datei konnte nicht geladen werden.' }); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [document.id, document.path, document.mimeType]);
  if (!state) return <div className="document-preview document-preview-empty">Vorschau wird geladen …</div>;
  if (state.error) return <div className="document-preview document-preview-empty">{state.error}</div>;
  if (state.text !== undefined) return <div className="document-preview"><p className="document-preview-label">E-Rechnung (XML)</p><pre className="document-xml">{state.text}</pre></div>;
  return <div className="document-preview">
    {document.mimeType === 'application/pdf'
      ? <iframe className="document-pdf" title={`Vorschau ${document.fileName}`} src={state.url} />
      : <img className="document-image" src={state.url} alt={`Beleg ${document.fileName}`} />}
    <a className="document-open" href={state.url} target="_blank" rel="noopener noreferrer">In neuem Tab öffnen</a>
  </div>;
}

// The document's text (docs/BELEGE.md "Text erkennen"): its state, the pages to read and copy, and recognition on this
// device when the text waits for the AI or failed.
function TextSection({ document, settings, device, readOnly, onRecognize }: { document: AccountingDocument; settings: DocumentSettings | null;
  device: { progress: string | null; failed?: boolean } | null; readOnly: boolean; onRecognize: () => void }) {
  const note = textNote(document, settings, device);
  if (!note) return null;
  const pages = document.textStatus === 'done' && document.text ? splitPageTexts(document.text) : [];
  const running = Boolean(device && !device.failed);
  return <section className="document-text" aria-label="Text">
    <div className="document-text-head"><h3>Text</h3><span className={`document-text-state document-text-${note.tone}`}>{note.text}</span></div>
    {pages.length > 0 && <details className="document-text-body"><summary>Text anzeigen</summary>
      {pages.map((page, i) => <div key={i} className="document-text-page">{pages.length > 1 && <p>Seite {i + 1}</p>}<pre>{page || '(kein Text)'}</pre></div>)}
      {navigator.clipboard && <Button variant="ghost" size="sm" onClick={() => void navigator.clipboard.writeText(document.text!.replace(/\f/g, '\n\n'))}>Text kopieren</Button>}
    </details>}
    {!readOnly && !running && canRecognizeHere(document) && ocrSupported() && <Button variant="secondary" size="sm" icon="scan" onClick={onRecognize}>
      Jetzt auf diesem Gerät erkennen</Button>}
  </section>;
}

function SuggestedMark({ show }: { show: boolean }) {
  return show ? <span className="document-suggested" title="Vorschlag aus dem Auslesen, bitte prüfen">Vorschlag</span> : null;
}

type DetailAction = 'approve' | 'approveAndSend' | 'reject' | 'reopen' | 'send' | 'resend' | 'readAgain';
type ActionOptions = { reason?: string; ignoreDuplicate?: boolean; fields?: Record<string, unknown> };

function DocumentDetail({ document, settings, readOnly, busy, inSheet, onSave, onAction, onOpen, onOpenMail, device, onRecognize }: {
  document: AccountingDocument; settings: DocumentSettings | null; readOnly: boolean; busy: string | null; inSheet: boolean;
  onSave: (fields: Record<string, unknown>) => Promise<boolean>;
  onAction: (action: DetailAction, options?: ActionOptions) => void;
  onOpen: (id: string) => void;
  onOpenMail: (id: string) => void;
  device: { progress: string | null; failed?: boolean } | null; onRecognize: () => void;
}) {
  const [form, setForm] = useState<FormState>(() => formFrom(document));
  const [formError, setFormError] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [duplicateChecked, setDuplicateChecked] = useState(false);
  const [confirmResend, setConfirmResend] = useState(false);
  useEffect(() => { setForm(formFrom(document)); setFormError(''); setRejecting(false); setReason(''); setDuplicateChecked(false); setConfirmResend(false); },
    [document.id, document.updatedAt]);
  // The kind chosen in the form counts right away (approving saves it first).
  const can = actionsFor({ ...document, documentType: (form.documentType || null) as AccountingDocument['documentType'] }, Boolean(settings?.sendingEnabled));
  const editable = can.edit && !readOnly;
  const pending = changes(document, form);
  const dirty = 'fields' in pending && Object.keys(pending.fields).length > 0;
  const duplicate = blocksApproval(document.hints);
  const badge = statusBadge(document);
  const filed = isFiledOnly((form.documentType || null) as AccountingDocument['documentType']);
  const ai = aiState(settings);
  const note = extractionNote(document, ai);
  const recognized = agentRecognition(document);
  const hints = visibleHints(document, ai);
  const set = (key: keyof FormState) => (e: { target: { value: string } }) => setForm(f => ({ ...f, [key]: e.target.value }));
  const categories = settings?.platform.categories ?? [];

  // Approving saves open edits first, so what was approved is what is stored.
  function approve(send: boolean) {
    if ('error' in pending) { setFormError(pending.error); return; }
    onAction(send ? 'approveAndSend' : 'approve', { ignoreDuplicate: duplicate && duplicateChecked, fields: dirty ? pending.fields : undefined });
  }
  function save(next = pending) {
    if ('error' in next) { setFormError(next.error); return; }
    setFormError('');
    void onSave(next.fields);
  }

  return <div className="document-detail-body">
    <header className="document-detail-head">
      <div>{!inSheet && <h2>{rowTitle(document)}</h2>}<span>{document.fileName} · {formatSize(document.sizeBytes)} · {document.source === 'email' ? `per E-Mail von ${document.emailFrom ?? 'unbekannt'}` : document.source === 'hellocash' ? 'Z-Bericht aus HelloCash, automatisch freigegeben' : `hochgeladen${document.createdBy ? ` von ${document.createdBy}` : ''}`} · {formatDateTime(document.createdAt)}</span></div>
      <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
    </header>

    {document.sendState === 'failed' && <Notice tone="danger" title="Nicht gesendet.">{document.sendError ?? 'Der Beleg konnte nicht gesendet werden.'}</Notice>}
    {document.sendState === 'queued' && <Notice tone="info">{document.sendError ? `Wird erneut versucht: ${document.sendError}` : 'Wird an Lexware gesendet …'}</Notice>}
    {document.status === 'sent' && document.sendState === null && <Notice tone="ok">Am {formatDateTime(document.sentAt)} an {document.sentTo} gesendet{document.sentNo > 1 ? ` (${document.sentNo}. Versand)` : ''}.</Notice>}
    {document.status === 'rejected' && <Notice tone="info" title="Abgelehnt.">{document.rejectReason ?? 'Ohne Begründung.'}{document.reviewedBy ? ` (${document.reviewedBy})` : ''}</Notice>}
    {document.status === 'approved' && document.sendState === null && <Notice tone="info">{isFiledOnly(document.documentType)
      ? <>Abgelegt am {formatDateTime(document.approvedAt)}{document.reviewedBy ? ` von ${document.reviewedBy}` : ''}. Wird nicht an Lexware gesendet.</>
      : <>Freigegeben am {formatDateTime(document.approvedAt)}{document.reviewedBy ? ` von ${document.reviewedBy}` : ''}, noch nicht gesendet.</>}</Notice>}

    {(() => {
      // Usta's briefing of a letter from the chat: what it says, the deadline, the proposal; the reply stays in the chat.
      const letter = parseLetter(document.letter);
      if (!letter) return null;
      const today = new Date().toLocaleDateString('en-CA');
      const state = letter.status === 'answered' ? 'beantwortet' : letter.status === 'done' ? 'erledigt' : letter.kind === 'reply' ? 'Antwort offen' : null;
      return <Notice tone={letter.kind === 'reply' && letter.status === 'open' ? 'warn' : 'info'} title="Usta hat den Brief gelesen.">
        {letter.summary ?? (letter.masked ? 'Im Vorführ-Modus ausgeblendet.' : '')}
        {letter.deadline ? ` Frist: ${deadlineText(letter.deadline, today)}.` : ''}
        {letter.proposal ? ` Vorschlag: ${letter.proposal}` : ''}{state ? ` (${state})` : ''}
      </Notice>;
    })()}

    {document.mail && <section className="document-mail" aria-label="E-Mail">
      <Icon name="newsletter" size={18} />
      <div><strong>Aus der E-Mail „{mailTitle(document.mail)}“</strong>
        <span>{mailSender(document.mail)} · {formatDateTime(document.mail.sentAt ?? document.mail.createdAt)} · {attachmentCount(document.mail.attachments.length)}</span></div>
      <Button variant="ghost" size="sm" onClick={() => onOpenMail(document.mail!.id)}>E-Mail öffnen</Button>
    </section>}
    <Preview document={document} />
    <TextSection document={document} settings={settings} device={device} readOnly={readOnly} onRecognize={onRecognize} />

    {hints.length > 0 && (document.status === 'review' || document.status === 'approved') && <div className="document-hints">{hints.map(h => <Notice key={h.code} tone={hintTone(h.severity)}>{h.message}</Notice>)}</div>}
    {(document.duplicates?.length ?? 0) > 0 && <div className="document-duplicates"><strong>Ähnliche Belege</strong>
      {document.duplicates!.map(d => <button type="button" key={d.id} className="text-link" onClick={() => onOpen(d.id)}>
        {d.supplierName ?? d.fileName} · {formatDate(d.documentDate ?? d.createdAt)} · {formatCents(d.totalCents)} · {statusBadge({ status: d.status, sendState: null }).label}
      </button>)}</div>}

    <section className="document-fields" aria-label="Angaben">
      {recognized !== null && <AgentInline><b>Vom Agenten erkannt</b> · Sicherheit {recognized} %</AgentInline>}
      {note && <p className="document-extraction-note">{note}</p>}
      <div className="document-field-grid">
        <Field label={<>Art <SuggestedMark show={isSuggested(document, 'documentType')} /></>} className="span-2"
          hint={form.documentType && !typeOpen(form.documentType as AccountingDocument['documentType']) ? (isSendable(form.documentType as AccountingDocument['documentType']) ? 'Geht nach der Freigabe an Lexware.' : 'Wird nur abgelegt, nicht an Lexware gesendet.')
            : 'Rechnungen, Kassenbons und Gutschriften gehen an Lexware; Briefe und Dokumente werden nur abgelegt.'}>
          {id => <Select id={id} value={form.documentType} disabled={!editable} onChange={set('documentType')}>
            <option value="">Bitte wählen</option>{Object.entries(TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</Select>}</Field>
        <Field label={<>{filed ? 'Absender' : 'Lieferant'} <SuggestedMark show={isSuggested(document, 'supplierName')} /></>} className="span-2">
          {id => <input id={id} value={form.supplierName} disabled={!editable} maxLength={200} onChange={set('supplierName')} />}</Field>
        <Field label={<>Rechnungsnummer <SuggestedMark show={isSuggested(document, 'invoiceNumber')} /></>}>
          {id => <input id={id} value={form.invoiceNumber} disabled={!editable} maxLength={100} onChange={set('invoiceNumber')} />}</Field>
        <Field label={<>Belegdatum <SuggestedMark show={isSuggested(document, 'documentDate')} /></>}>
          {id => <input id={id} type="date" value={form.documentDate} disabled={!editable} onChange={set('documentDate')} />}</Field>
        <Field label={<>Gesamtbetrag (brutto) <SuggestedMark show={isSuggested(document, 'totalCents')} /></>}>
          {id => <input id={id} inputMode="decimal" placeholder="0,00" value={form.total} disabled={!editable} onChange={set('total')} />}</Field>
        <Field label={<>Umsatzsteuer <SuggestedMark show={isSuggested(document, 'vatCents')} /></>}
          hint={document.extraction?.vatRates?.length ? `Sätze laut Beleg: ${document.extraction.vatRates.join(' %, ')} %` : undefined}>
          {id => <input id={id} inputMode="decimal" placeholder="0,00" value={form.vat} disabled={!editable} onChange={set('vat')} />}</Field>
        <Field label="Währung">{id => <input id={id} value={form.currency} disabled={!editable} maxLength={3} onChange={set('currency')} />}</Field>
        <Field label={<>{filed ? 'Kategorie / Anlass' : 'Kategorie'} <SuggestedMark show={isSuggested(document, 'category')} /></>} className="span-2">
          {id => <><input id={id} list={`${id}-categories`} value={form.category} disabled={!editable} maxLength={60} onChange={set('category')} />
            <datalist id={`${id}-categories`}>{categories.map(c => <option key={c} value={c} />)}</datalist></>}</Field>
        <Field label="Notiz" className="span-2">{id => <textarea id={id} rows={2} value={form.note} disabled={!editable} maxLength={1000} onChange={set('note')} />}</Field>
        <div className="span-2"><Switch label="Sensibel" checked={form.sensitive} disabled={!editable} onChange={e => setForm(f => ({ ...f, sensitive: e.target.checked }))}
          description="Gesundheit, Religion, Gewerkschaft, Strafsachen (z. B. Krankmeldung, Krankenkasse, Bußgeldbescheid, Lohnabrechnung): wird nie mit KI ausgelesen, nur abgelegt." /></div>
      </div>
      {formError && <Notice tone="danger">{formError}</Notice>}
      {editable && dirty && <div className="document-save"><Button variant="secondary" busy={busy === 'save'} onClick={() => save()}>Änderungen speichern</Button></div>}
    </section>

    {!readOnly && <section className="document-actions" aria-label="Aktionen">
      {can.approve && duplicate && <label className="document-confirm"><input type="checkbox" checked={duplicateChecked} onChange={e => setDuplicateChecked(e.target.checked)} />
        Geprüft: Das ist kein Duplikat, trotzdem freigeben.</label>}
      {can.approve && !rejecting && <div className="document-action-row">
        {can.approveAndSend && <Button icon="check" busy={busy === 'approveAndSend'} disabled={busy !== null || (duplicate && !duplicateChecked)} onClick={() => approve(true)}>Freigeben und senden</Button>}
        <Button variant={can.approveAndSend ? 'secondary' : 'primary'} busy={busy === 'approve'} disabled={busy !== null || (duplicate && !duplicateChecked)} onClick={() => approve(false)}>
          {filed ? 'Ablegen' : can.approveAndSend ? 'Nur freigeben' : 'Freigeben'}</Button>
        <Button variant="danger" disabled={busy !== null} onClick={() => setRejecting(true)}>Ablehnen</Button>
      </div>}
      {editable && !rejecting && typeOpen((form.documentType || null) as AccountingDocument['documentType']) && asksForType(document, ai, Boolean(settings?.sendingEnabled)) && <div className="document-type-choice">
        <p className="document-hint">Zum Senden an Lexware bitte die Art wählen (Rechnung, Quittung, Gutschrift).</p>
        <div className="document-action-row">{QUICK_TYPES.map(type => <Button key={type} variant="secondary" size="sm" disabled={busy !== null} onClick={() => { setForm(f => ({ ...f, documentType: type })); save(changes(document, { ...form, documentType: type })); }}>{TYPE_LABELS[type]}</Button>)}</div>
      </div>}
      {rejecting && <div className="document-reject">
        <Field label="Grund (optional)">{id => <input id={id} autoFocus value={reason} maxLength={500} placeholder="z. B. privat, doppelt, unlesbar" onChange={e => setReason(e.target.value)} />}</Field>
        <div className="document-action-row"><Button variant="danger" busy={busy === 'reject'} onClick={() => onAction('reject', { reason })}>Beleg ablehnen</Button>
          <Button variant="ghost" onClick={() => setRejecting(false)}>Abbrechen</Button></div>
      </div>}
      {can.send && <Button icon="send" busy={busy === 'send'} disabled={busy !== null} onClick={() => onAction('send')}>{document.sendState === 'failed' ? 'Erneut versuchen' : 'An Lexware senden'}</Button>}
      {can.resend && (confirmResend
        ? <div className="document-reject"><Notice tone="warn">Lexware bekommt diesen Beleg dann ein weiteres Mal. Nur senden, wenn er dort fehlt.</Notice>
          <div className="document-action-row"><Button variant="danger" busy={busy === 'resend'} onClick={() => onAction('resend')}>Ja, erneut senden</Button>
            <Button variant="ghost" onClick={() => setConfirmResend(false)}>Abbrechen</Button></div></div>
        : <Button variant="secondary" disabled={busy !== null} onClick={() => setConfirmResend(true)}>Erneut senden …</Button>)}
      {(can.approve || can.send) && !filed && !settings?.sendingEnabled && <p className="document-hint">Senden ist aus, bis die Belegempfang-Adresse von Lexware Office in den Einstellungen steht. Prüfen und freigeben geht schon.</p>}
      <div className="document-action-row document-secondary-actions">
        {can.reopen && <Button variant="ghost" size="sm" busy={busy === 'reopen'} disabled={busy !== null} onClick={() => onAction('reopen')}>Wieder auf „Zu prüfen“</Button>}
        {can.readAgain && settings?.aiExtraction && settings.platform.aiConfigured && <Button variant="ghost" size="sm" icon="sparkles" busy={busy === 'readAgain'} disabled={busy !== null} onClick={() => onAction('readAgain')}>Mit KI neu auslesen</Button>}
      </div>
    </section>}

    {(document.history?.length ?? 0) > 0 && <section className="document-history" aria-label="Verlauf"><h3>Verlauf</h3>
      <ol>{document.history!.map((e, i) => <li key={i}><time>{formatDateTime(e.at)}</time><span>{historyLine(e)}</span></li>)}</ol></section>}
  </div>;
}

// An e-mail (docs/BELEGE.md "E-Mails"): sender, date, its text (none when sensitive) and the documents it brought, each
// opening its own review. A mail is only filed; the one action is the sensitive mark, which deletes the text for good.
function MailDetail({ mail, readOnly, busy, inSheet, onOpenDocument, onSensitive }: {
  mail: DocumentMail; readOnly: boolean; busy: string | null; inSheet: boolean; onOpenDocument: (id: string) => void; onSensitive: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  useEffect(() => setConfirming(false), [mail.id, mail.sensitive]);
  const note = mailTextNote(mail);
  return <div className="document-detail-body">
    <header className="document-detail-head">
      <div>{!inSheet && <h2>{mailTitle(mail)}</h2>}<span>Von {mailSender(mail)} · {formatDateTime(mail.sentAt ?? mail.createdAt)} · {mail.source === 'upload'
        ? `als Outlook-Datei hochgeladen${mail.createdBy ? ` von ${mail.createdBy}` : ''}` : 'an die Belege-Adresse weitergeleitet'}</span></div>
      <StatusBadge tone={mail.sensitive ? 'danger' : 'neutral'}>{mail.sensitive ? 'Sensibel' : 'E-Mail'}</StatusBadge>
    </header>
    <section className="document-text" aria-label="Text der E-Mail">
      <div className="document-text-head"><h3>Text</h3>{note && <span className="document-text-state document-text-info">{note}</span>}</div>
      {mail.text && <pre className="mail-text">{mail.text}</pre>}
      {mail.text && navigator.clipboard && <Button variant="ghost" size="sm" onClick={() => void navigator.clipboard.writeText(mail.text!)}>Text kopieren</Button>}
    </section>
    <section className="mail-attachments" aria-label="Belege im Anhang">
      <h3>Belege im Anhang</h3>
      {mail.attachments.length ? <ul>{mail.attachments.map(a => {
        const badge = statusBadge(a);
        return <li key={a.id}><button type="button" className="text-link" onClick={() => onOpenDocument(a.id)}>{a.supplierName ?? a.fileName}</button>
          <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge></li>;
      })}</ul> : <p className="document-hint">Kein Beleg im Anhang (nur PDF, Foto oder E-Rechnung werden zu Belegen).</p>}
    </section>
    <p className="document-hint">Eine E-Mail wird nur abgelegt: nicht an Lexware gesendet, nicht mit KI gelesen. Ihre Belege werden jeweils für sich geprüft.</p>
    {!readOnly && <section className="document-actions" aria-label="Aktionen">
      {!mail.sensitive && (confirming
        ? <div className="document-reject"><Notice tone="warn">Der Text dieser E-Mail wird gelöscht und lässt sich nicht wiederherstellen. Ihre Belege bleiben, wie sie sind.</Notice>
          <div className="document-action-row"><Button variant="danger" busy={busy === 'mailSensitive'} onClick={() => onSensitive()}>Als sensibel markieren</Button>
            <Button variant="ghost" onClick={() => setConfirming(false)}>Abbrechen</Button></div></div>
        : <Button variant="secondary" size="sm" disabled={busy !== null} onClick={() => setConfirming(true)}>Sensibel (Gesundheit, Religion, Strafsachen) …</Button>)}
    </section>}
    {(mail.history?.length ?? 0) > 0 && <section className="document-history" aria-label="Verlauf"><h3>Verlauf</h3>
      <ol>{mail.history!.map((e, i) => <li key={i}><time>{formatDateTime(e.at)}</time><span>{historyLine(e)}</span></li>)}</ol></section>}
  </div>;
}

export default function Documents({ tenantId, readOnly, onSettings }: { tenantId: string; readOnly: boolean; onSettings?: (settings: DocumentSettings) => void }) {
  const db = supabase as unknown as Db;
  const split = useMediaQuery(SPLIT_QUERY);
  const [filter, setFilter] = useState<Filter>('review');
  const [documents, setDocuments] = useState<AccountingDocument[]>([]);
  const [counts, setCounts] = useState<DocumentCounts | null>(null);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<AccountingDocument | null>(null);
  // The "E-Mails" filter: the mails, the one shown and its detail.
  const [mails, setMails] = useState<DocumentMail[]>([]);
  const [selectedMail, setSelectedMail] = useState<string | null>(null);
  const [mailDetail, setMailDetail] = useState<DocumentMail | null>(null);
  const showingMails = filter === 'mails';
  const [settings, setSettings] = useState<DocumentSettings | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // The Lexware card under Integrationen follows the settings saved here, without a reload.
  useEffect(() => { if (settings) onSettings?.(settings); }, [settings, onSettings]);
  const [busy, setBusy] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  // ⌘K "Beleg scannen" opens the scanner.
  useCommandIntent('scanReceipt', () => setScannerOpen(true), { ready: !readOnly && uploading === null });
  const [message, setMessage] = useState<{ tone: 'ok' | 'danger' | 'warn'; text: string } | null>(null);
  const [dragging, setDragging] = useState(false);
  // The next upload is a sensitive letter: never read by the AI (reset after each upload).
  const [uploadSensitive, setUploadSensitive] = useState(false);
  // What the next upload is: a Beleg (read by the AI when it is on) or a Brief (never read by the AI); reset to Beleg.
  const [uploadKind, setUploadKind] = useState<UploadKind>('receipt_unspecified');
  const [scannerOpen, setScannerOpen] = useState(false);
  // Text recognition on this device, per document: running (with progress) or failed here.
  const [deviceText, setDeviceText] = useState<Record<string, { progress: string | null; failed?: boolean }>>({});
  const textQueue = useRef<Promise<unknown>>(Promise.resolve());
  const fileInput = useRef<HTMLInputElement>(null);

  const loadMails = useCallback(async (before: DocumentMail | null = null) => {
    const result = await rpc<{ mails: DocumentMail[]; count: number }>(db, 'list_accounting_document_mails_v1',
      { p_tenant_id: tenantId, p_limit: PAGE_SIZE, p_before: before?.createdAt ?? null, p_before_id: before?.id ?? null }, 'Die E-Mails konnten nicht geladen werden.');
    setMails(list => before ? [...list, ...result.mails] : result.mails);
    setCounts(c => c ? { ...c, mails: result.count } : c);
    setMore(result.mails.length === PAGE_SIZE);
  }, [db, tenantId]);
  // The first page of the filter, or (with the last row shown) the next older page appended to the list.
  const loadList = useCallback(async (before: AccountingDocument | null = null) => {
    if (filter === 'mails') return loadMails();
    const result = await rpc<{ documents: AccountingDocument[]; counts: DocumentCounts }>(db, 'list_accounting_documents_v1',
      { p_tenant_id: tenantId, p_status: filter === 'all' ? null : filter, p_limit: PAGE_SIZE, p_before: before?.createdAt ?? null, p_before_id: before?.id ?? null },
      'Die Belege konnten nicht geladen werden.');
    setDocuments(list => before ? [...list, ...result.documents] : result.documents);
    setCounts(result.counts);
    setMore(result.documents.length === PAGE_SIZE);
  }, [db, tenantId, filter, loadMails]);
  const loadMailDetail = useCallback(async (id: string) => {
    setMailDetail(await rpc<DocumentMail>(db, 'get_accounting_document_mail_v1', { p_tenant_id: tenantId, p_mail_id: id }, 'Die E-Mail konnte nicht geladen werden.'));
  }, [db, tenantId]);
  const loadDetail = useCallback(async (id: string) => {
    setDetail(await rpc<AccountingDocument>(db, 'get_accounting_document_v1', { p_tenant_id: tenantId, p_document_id: id }, 'Der Beleg konnte nicht geladen werden.'));
  }, [db, tenantId]);
  const loadSettings = useCallback(async () => { setSettings(await api<DocumentSettings>('/api/documents/status', { tenantId })); }, [tenantId]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    loadList().catch(e => live && setMessage({ tone: 'danger', text: e.message })).finally(() => live && setLoading(false));
    return () => { live = false; };
  }, [loadList]);
  useEffect(() => { loadSettings().catch(e => setMessage({ tone: 'danger', text: e.message })); }, [loadSettings]);
  useEffect(() => { if (selected) loadDetail(selected).catch(e => setMessage({ tone: 'danger', text: e.message })); else setDetail(null); }, [selected, loadDetail]);
  useEffect(() => { if (selectedMail) loadMailDetail(selectedMail).catch(e => setMessage({ tone: 'danger', text: e.message })); else setMailDetail(null); },
    [selectedMail, loadMailDetail]);
  // On a wide screen the first document (or mail) opens beside the list.
  useEffect(() => { if (split && !showingMails && !selected && documents.length) setSelected(documents[0].id); }, [split, showingMails, selected, documents]);
  useEffect(() => { if (split && showingMails && !selectedMail && mails.length) setSelectedMail(mails[0].id); }, [split, showingMails, selectedMail, mails]);
  // From a mail to one of its documents and back.
  const openDocument = (id: string) => { setFilter('all'); setSelected(id); };
  const openMail = (id: string) => { setFilter('mails'); setSelectedMail(id); };

  const active = documents.some(d => d.sendState === 'queued' || d.extractionStatus === 'pending' || d.textStatus === 'pending')
    || detail?.sendState === 'queued' || detail?.extractionStatus === 'pending' || detail?.textStatus === 'pending';
  useEffect(() => {
    if (!active) return;
    const t = window.setInterval(() => { void loadList().catch(() => {}); if (selected) void loadDetail(selected).catch(() => {}); }, ACTIVE_REFRESH_MS);
    return () => window.clearInterval(t);
  }, [active, loadList, loadDetail, selected]);

  async function refresh(id = selected) {
    await loadList();
    if (id) await loadDetail(id);
  }
  // The latest loaders for work that finishes later (text recognition).
  const latest = useRef({ loadList, loadDetail, selected });
  latest.current = { loadList, loadDetail, selected };

  // Recognizes a document's text on this device and stores it: one document at a time, the page stays usable. source:
  // the uploaded file (else the original is read from Storage), or the text the scanner already recognized.
  const recognizeHere = useCallback((document: Pick<AccountingDocument, 'id' | 'path' | 'mimeType'>, source: { file?: Blob; text?: Promise<RecognizedText | null> } = {}) => {
    if (!ocrSupported() || !recognizable(document.mimeType)) return;
    const id = document.id;
    setDeviceText(t => ({ ...t, [id]: { progress: null } }));
    textQueue.current = textQueue.current.then(async () => {
      try {
        const progress = (done: number, total: number) => setDeviceText(t => ({ ...t, [id]: { progress: total > 1 ? `Seite ${Math.min(done + 1, total)} von ${total}` : null } }));
        let result: RecognizedText | null;
        if (source.text) result = await source.text;
        else {
          const file = source.file ?? (await db.storage.from('accounting-documents').download(document.path)).data;
          if (!file) throw new Error('original missing');
          result = await recognizeFile(file, document.mimeType, progress);
        }
        if (!result) throw new Error('no text');
        await rpc(db, 'set_accounting_document_text_v1', { p_tenant_id: tenantId, p_document_id: id, p_text: result.text, p_pages: result.pages,
          p_method: result.method, p_source: 'admin_ui', p_language: result.language ?? null, p_engine: result.engine ?? null });
        setDeviceText(({ [id]: _done, ...rest }) => rest);
        await latest.current.loadList().catch(() => {});
        if (latest.current.selected === id) await latest.current.loadDetail(id).catch(() => {});
      } catch {
        setDeviceText(t => ({ ...t, [id]: { progress: null, failed: true } }));
      }
    });
  }, [db, tenantId]);

  async function sendFile(file: File, sensitive: boolean, kind: UploadKind) {
    const form = new FormData();
    form.set('tenantId', tenantId); form.set('source', 'admin_ui'); form.set('file', file, file.name); form.set('documentType', kind);
    if (sensitive) form.set('sensitive', 'true');
    return api<AccountingDocument | MailUpload>('/api/documents/upload', form);
  }
  // After an upload or scan the list shows the new document; no form opens on a phone (nothing has to be typed: the AI
  // fills in the fields). On a wide screen it is shown beside the list.
  async function showUploaded(last: string | null) {
    if (filter !== 'review' && filter !== 'all') setFilter('review'); else await loadList().catch(() => {});
    if (last && split) setSelected(last);
  }
  // A text the platform's AI does not read right away is recognized here (never for a sensitive letter).
  const recognizeAfterUpload = (document: AccountingDocument) => document.textStatus === 'waiting_ai' && !document.sensitive;

  async function upload(files: FileList | File[] | null | undefined) {
    const list = Array.from(files ?? []);
    if (!list.length || readOnly) return;
    setMessage(null);
    let added = 0, last: string | null = null;
    const problems: string[] = [];
    // An Outlook mail's documents have no file here: their originals are read from Storage for the text.
    const uploaded: Array<{ document: AccountingDocument; file?: File }> = [];
    const mailNotes: string[] = [];
    for (const [index, original] of list.entries()) {
      setUploading(list.length > 1 ? `${index + 1} von ${list.length}` : original.name);
      try {
        const file = await preparePhoto(original);
        const result = await sendFile(file, uploadSensitive, uploadKind);
        if (isMailUpload(result)) {
          added += 1; last = result.documents[0]?.id ?? last;
          uploaded.push(...result.documents.map(document => ({ document })));
          mailNotes.push(`${original.name}: ${mailUploadMessage(result)}`);
          continue;
        }
        const document = result;
        added += 1; last = document.id;
        uploaded.push({ document, file });
        if (document.hints?.some(h => h.code === 'duplicate_file')) problems.push(`${original.name}: Diese Datei gibt es schon als Beleg.`);
      } catch (error) {
        problems.push(`${original.name}: ${error instanceof Error ? error.message : 'nicht hochgeladen'}`);
      }
    }
    setUploading(null);
    setUploadSensitive(false);
    setUploadKind('receipt_unspecified');
    if (fileInput.current) fileInput.current.value = '';
    const single = uploaded.filter(u => u.file).map(u => u.document);
    setMessage(problems.length ? { tone: added ? 'warn' : 'danger', text: `${added ? `${added} hochgeladen. ` : ''}${[...mailNotes, ...problems].join(' ')}` }
      : { tone: 'ok', text: [single.length ? savedMessage(single, aiState(settings)) : null, ...mailNotes].filter(Boolean).join(' ') });
    for (const { document, file } of uploaded) if (recognizeAfterUpload(document)) recognizeHere(document, { file });
    await showUploaded(last);
  }

  // A scan from the scanner: one PDF; its text was recognized while scanning. Answers why it failed (the scanner keeps
  // the pages then), or null.
  async function uploadScan(result: ScanResult): Promise<string | null> {
    setMessage(null);
    setUploading(result.file.name);
    try {
      // The scanner always makes a PDF, never an Outlook mail.
      const document = await sendFile(result.file, result.sensitive, result.documentType) as AccountingDocument;
      setMessage({ tone: 'ok', text: savedMessage([document], aiState(settings), { scan: true }) });
      if (recognizeAfterUpload(document)) recognizeHere(document, { text: result.text });
      await showUploaded(document.id);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : 'Der Scan wurde nicht hochgeladen. Bitte erneut versuchen.';
    } finally {
      setUploading(null);
    }
  }

  async function save(fields: Record<string, unknown>) {
    if (!detail) return false;
    setBusy('save'); setMessage(null);
    try {
      setDetail(await rpc<AccountingDocument>(db, 'update_accounting_document_v1', { p_tenant_id: tenantId, p_document_id: detail.id, p_fields: fields, p_source: 'admin_ui' }));
      await loadList();
      setMessage({ tone: 'ok', text: 'Gespeichert.' });
      return true;
    } catch (error) { setMessage({ tone: 'danger', text: error instanceof Error ? error.message : 'Nicht gespeichert.' }); return false; }
    finally { setBusy(null); }
  }

  async function act(action: DetailAction, options: ActionOptions = {}) {
    if (!detail) return;
    const id = detail.id, base = { p_tenant_id: tenantId, p_document_id: id, p_source: 'admin_ui' };
    setBusy(action); setMessage(null);
    try {
      if (options.fields) await rpc(db, 'update_accounting_document_v1', { ...base, p_fields: options.fields });
      let done = '';
      let run = false;
      switch (action) {
        case 'approve': case 'approveAndSend':
          await rpc(db, 'approve_accounting_document_v1', { ...base, p_send: action === 'approveAndSend', p_ignore_duplicate: options.ignoreDuplicate ?? false });
          done = action === 'approveAndSend' ? 'Freigegeben. Der Beleg wird an Lexware gesendet.'
            : isFiledOnly((options.fields?.documentType ?? detail.documentType) as AccountingDocument['documentType']) ? 'Abgelegt.' : 'Freigegeben.';
          run = action === 'approveAndSend'; break;
        case 'reject':
          await rpc(db, 'reject_accounting_document_v1', { ...base, p_reason: options.reason?.trim() || null }); done = 'Abgelehnt. Der Beleg wird nicht gesendet.'; break;
        case 'reopen':
          await rpc(db, 'reopen_accounting_document_v1', base); done = 'Wieder auf „Zu prüfen“ gesetzt.'; break;
        case 'send': case 'resend':
          await rpc(db, 'send_accounting_document_v1', { ...base, p_resend: action === 'resend' }); done = 'Wird an Lexware gesendet.'; run = true; break;
        case 'readAgain':
          await rpc(db, 'request_accounting_document_extraction_v1', base); done = 'Die KI liest den Beleg neu aus.'; run = true; break;
      }
      setMessage({ tone: 'ok', text: done });
      if (run) await api('/api/documents/run', { tenantId }).catch(() => null);
    } catch (error) {
      setMessage({ tone: 'danger', text: error instanceof Error ? error.message : 'Das hat nicht geklappt.' });
    } finally {
      setBusy(null);
      await refresh(id).catch(() => {});
    }
  }

  async function markMail() {
    if (!mailDetail) return;
    setBusy('mailSensitive'); setMessage(null);
    try {
      setMailDetail(await rpc<DocumentMail>(db, 'set_accounting_document_mail_sensitive_v1',
        { p_tenant_id: tenantId, p_mail_id: mailDetail.id, p_source: 'admin_ui' }));
      await loadMails().catch(() => {});
      setMessage({ tone: 'ok', text: 'Als sensibel markiert. Der Text der E-Mail ist gelöscht.' });
    } catch (error) {
      setMessage({ tone: 'danger', text: error instanceof Error ? error.message : 'Das hat nicht geklappt.' });
    } finally {
      setBusy(null);
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault(); setDragging(false);
    void upload(e.dataTransfer.files);
  }

  const options = useMemo(() => filterOptions(counts), [counts]);
  const detailView = detail && <DocumentDetail document={detail} settings={settings} readOnly={readOnly} busy={busy} inSheet={!split} onSave={save}
    onAction={(a, o) => void act(a, o)} onOpen={id => setSelected(id)} onOpenMail={openMail} device={deviceText[detail.id] ?? null} onRecognize={() => recognizeHere(detail)} />;
  const mailView = mailDetail && <MailDetail mail={mailDetail} readOnly={readOnly} busy={busy} inSheet={!split} onOpenDocument={openDocument} onSensitive={() => void markMail()} />;
  const sendingOff = settings && !settings.sendingEnabled;
  // Z-Berichte aus HelloCash that need a look: the last morning run failed, or some wait unsent for a Lexware address.
  const zState = zReportState(settings);
  const zNotice = zState && (zState.tone === 'danger' || (zState.tone === 'warn' && Boolean(settings?.zReports?.unsent))) ? zState : null;

  return <div className="documents-page" onDragOver={e => { if (!readOnly) { e.preventDefault(); setDragging(true); } }} onDragLeave={() => setDragging(false)} onDrop={onDrop}>
    <PageHeader title="Belege" description="Rechnungen, Kassenbons, Briefe und Dokumente sammeln, scannen und prüfen. Rechnungen gehen nach der Freigabe an Lexware, alles andere wird abgelegt."
      actions={<>
        <button type="button" className="icon-btn documents-settings" aria-label="Einstellungen" title="Einstellungen" onClick={() => setSettingsOpen(true)}><Icon name="settings" /></button>
        {!readOnly && <>
          <input ref={fileInput} type="file" accept={FILE_ACCEPT} multiple hidden onChange={e => void upload(e.target.files)} />
          <Button variant="secondary" icon="scan" disabled={uploading !== null} onClick={() => setScannerOpen(true)}>Scannen</Button>
          <Button icon="upload" busy={uploading !== null} disabled={uploading !== null} onClick={() => fileInput.current?.click()}>Hochladen</Button>
        </>}
      </>} />
    {uploading && <Notice tone="info">Wird hochgeladen: {uploading} …</Notice>}
    {message && <Notice tone={message.tone}>{message.text}</Notice>}
    {readOnly && <Notice tone="danger">Dieser Betrieb ist gesperrt. Belege können nur angesehen werden.</Notice>}
    {settings?.platform.storageReady === false && <Notice tone="danger" title="Hochladen geht noch nicht.">
      Der Speicher für Belege ist auf dem Server noch nicht angelegt (Datenbank-Update der Plattform fehlt). Bitte die Plattform informieren; danach geht es ohne weitere Schritte.</Notice>}
    {sendingOff && <Notice tone="warn" title="Senden ist noch aus." action={<Button variant="secondary" size="sm" onClick={() => setSettingsOpen(true)}>Adresse eintragen</Button>}>
      Hochladen, prüfen und freigeben geht schon. Gesendet wird, sobald die Belegempfang-Adresse von Lexware Office eingetragen ist.</Notice>}
    {zNotice && <Notice tone={zNotice.tone} title="Z-Berichte aus HelloCash:" action={<Button variant="secondary" size="sm" onClick={() => setSettingsOpen(true)}>Einstellungen</Button>}>{zNotice.text}</Notice>}
    {settings && settings.sendingEnabled && !settings.platform.mailConfigured && <Notice tone="warn">Der Mailversand ist auf der Plattform noch nicht eingerichtet. Freigegebene Belege warten, bis er eingerichtet ist.</Notice>}
    {dragging && <div className="documents-drop" aria-hidden="true"><Icon name="upload" size={28} />Zum Hochladen hier loslassen</div>}

    <div className="documents-filters">
      <Segmented label="Belege filtern" options={options} value={filter} onChange={f => { setFilter(f); if (!split) { setSelected(null); setSelectedMail(null); } }} />
      <div className="documents-filters-end">
        {settings?.inbound?.enabled && settings.inboundAddress && <span className="documents-inbound"><Icon name="newsletter" size={14} />Weiterleiten an <code>{settings.inboundAddress}</code></span>}
        {!readOnly && <Segmented label="Nächster Upload ist" options={UPLOAD_KINDS} value={uploadKind} onChange={setUploadKind} />}
        {!readOnly && <label className="documents-sensitive" title="Gesundheit, Religion, Gewerkschaft, Strafsachen: kein Text, nicht mit KI auslesen">
          <input type="checkbox" checked={uploadSensitive} disabled={uploading !== null} onChange={e => setUploadSensitive(e.target.checked)} />Nächster Upload sensibel</label>}
      </div>
    </div>

    <div className={`documents-split${split ? ' is-split' : ''}`}>
      <Panel className="documents-list">
        {loading ? <EmptyState compact title="Wird geladen …" />
          : showingMails ? (mails.length ? <div role="list">{mails.map(m => <div role="listitem" key={m.id}>
            <ListRow selected={split && selectedMail === m.id} onClick={() => setSelectedMail(m.id)}
              leading={<span className="document-icon document-icon-mail"><Icon name="newsletter" size={18} /></span>}
              title={mailTitle(m)} meta={mailMeta(m)} trailing={m.sensitive ? <StatusBadge tone="danger">Sensibel</StatusBadge> : undefined} /></div>)}
            {more && <div className="documents-more"><Button variant="ghost" size="sm" onClick={() => void loadMails(mails[mails.length - 1]).catch(() => {})}>Ältere laden</Button></div>}
          </div>
          : <EmptyState icon="newsletter" title="Keine E-Mails.">An die Belege-Adresse weitergeleitete E-Mails und hochgeladene Outlook-Dateien (.msg) stehen hier mit ihrem Text und ihren Belegen.</EmptyState>)
          : documents.length ? <div role="list">{documents.map(d => {
            const badge = statusBadge(d), hint = severest(d.hints);
            return <div role="listitem" key={d.id}><ListRow selected={split && selected === d.id} onClick={() => setSelected(d.id)}
              leading={<span className={`document-icon document-icon-${d.mimeType.split('/')[1]}`}><Icon name={d.mimeType.startsWith('image/') ? 'camera' : 'documents'} size={18} /></span>}
              title={rowTitle(d)} meta={rowMeta(d)}
              trailing={<>{hint && <span className={`document-flag document-flag-${hint.severity}`} title={hint.message}>!</span>}<StatusBadge tone={badge.tone}>{badge.label}</StatusBadge></>} /></div>;
          })}
            {more && <div className="documents-more"><Button variant="ghost" size="sm" onClick={() => void loadList(documents[documents.length - 1]).catch(() => {})}>Ältere laden</Button></div>}
          </div>
          : <EmptyState icon={filter === 'review' ? 'ok' : 'documents'} title={filter === 'review' ? 'Nichts zu prüfen.' : 'Keine Belege.'}>
            {readOnly ? null : 'Rechnung oder Brief hochladen, mit dem Handy scannen (auch mehrseitige Briefe) oder an die Belege-Adresse weiterleiten.'}</EmptyState>}
      </Panel>
      {split && <div className="document-detail">{showingMails
        ? mailView ?? <EmptyState compact title="E-Mail wählen">Links eine E-Mail antippen.</EmptyState>
        : detailView ?? <EmptyState compact title="Beleg wählen">Links einen Beleg antippen.</EmptyState>}</div>}
    </div>
    {!split && (showingMails
      ? <Sheet open={Boolean(selectedMail && mailDetail)} onClose={() => setSelectedMail(null)} title={mailDetail ? mailTitle(mailDetail) : 'E-Mail'} wide>{mailView}</Sheet>
      : <Sheet open={Boolean(selected && detail)} onClose={() => setSelected(null)} title={detail ? rowTitle(detail) : 'Beleg'} wide>{detailView}</Sheet>)}
    {!readOnly && <DocumentScanner open={scannerOpen} onClose={() => setScannerOpen(false)} onUpload={uploadScan} />}
    <DocumentSettingsSheet open={settingsOpen} onClose={() => setSettingsOpen(false)} tenantId={tenantId} settings={settings} readOnly={readOnly}
      onChange={next => setSettings(next)} />
  </div>;
}
