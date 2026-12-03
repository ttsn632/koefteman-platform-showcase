import { useEffect, useState } from 'react';
import { parseRecipients, refusalText, senderLine, sizeLabel, MAX_ATTACHMENTS, type MailDraft } from '../ustaMailModel';
import type { AttachableDocument, DraftEdit } from '../ustaMailClient';
import Button from './Button';
import Icon from './Icon';
import StatusBadge from './StatusBadge';

// The draft card of a mail (docs/USTA_MAIL.md), in Usta's chat (admin and Usta app) and on the page E-Mails: from (the
// business's sender), to and cc, the copy to the sent log, subject, text and attachments, all visible before anything
// leaves; "Senden" / "Bearbeiten" / "Verwerfen". Nothing is sent without "Senden"; Usta itself never sends.

const STATUS: Record<MailDraft['status'], { label: string; tone: 'agent' | 'warn' | 'ok' | 'danger' | 'neutral' }> = {
  draft: { label: 'Entwurf', tone: 'agent' }, sending: { label: 'Wird gesendet', tone: 'warn' }, sent: { label: 'Gesendet', tone: 'ok' },
  failed: { label: 'Nicht gesendet', tone: 'danger' }, discarded: { label: 'Verworfen', tone: 'neutral' },
};
export const MAIL_SEND_NOTE = 'Gesendet wird erst mit deinem Klick auf „Senden“, vom Absender des Betriebs.';
export const MAIL_MASKED_NOTE = 'Vorführ-Modus: Empfänger, Betreff und Text sind ausgeblendet. Senden und Bearbeiten gehen erst nach dem Ausschalten.';
const dateTime = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
};

export type MailDraftCardProps = {
  draft: MailDraft; busy?: boolean; error?: string | null;
  // onSave resolves true once the change is stored; until then the form stays open with the person's input.
  onSend?: () => void; onSave?: (edit: DraftEdit) => Promise<boolean>; onDiscard?: () => void;
  // Belege of the business to attach in "Bearbeiten" (page E-Mails); without it attachments can only be removed.
  attachable?: readonly AttachableDocument[];
  // A new mail written by hand: the card opens as the form, and "Abbrechen" is "Verwerfen" (nothing stored yet).
  startEditing?: boolean;
};

export default function MailDraftCard({ draft, busy = false, error, onSend, onSave, onDiscard, attachable, startEditing = false }: MailDraftCardProps) {
  const [editing, setEditing] = useState(startEditing);
  const [to, setTo] = useState(draft.to.join(', '));
  const [cc, setCc] = useState(draft.cc.join(', '));
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body ?? '');
  const [attachments, setAttachments] = useState(draft.attachments.map(a => a.documentId));
  const [problem, setProblem] = useState('');
  useEffect(() => {
    if (editing) return;
    setTo(draft.to.join(', ')); setCc(draft.cc.join(', ')); setSubject(draft.subject); setBody(draft.body ?? '');
    setAttachments(draft.attachments.map(a => a.documentId));
  }, [draft, editing]);

  const open = !draft.masked && (draft.status === 'draft' || draft.status === 'failed');
  // The mail service did not confirm the send: it may have left. Only "Senden" again (the same attempt) is safe.
  const unconfirmed = draft.status === 'failed' && draft.errorCode === 'send_unconfirmed';
  const status = unconfirmed ? { label: 'Unbestätigt', tone: 'warn' as const } : STATUS[draft.status];
  const bcc = draft.bcc ?? draft.sentCopyTo;
  const shownError = error || (draft.status === 'failed' && draft.errorCode ? refusalText(draft.errorCode) : null);
  const save = async () => {
    const t = parseRecipients(to), c = parseRecipients(cc);
    if (t.invalid.length || c.invalid.length) { setProblem(`Keine gültige Adresse: ${[...t.invalid, ...c.invalid].join(', ')}`); return; }
    if (!t.addresses.length) { setProblem('Bitte mindestens einen Empfänger eintragen.'); return; }
    if (!subject.trim()) { setProblem('Bitte einen Betreff eintragen.'); return; }
    if (!body.trim()) { setProblem('Bitte einen Text eintragen.'); return; }
    setProblem('');
    const saved = await onSave?.({ to: t.addresses, cc: c.addresses, subject: subject.trim(), body, attachments });
    if (saved && !startEditing) setEditing(false);
  };
  const names = new Map([...draft.attachments.map(a => [a.documentId, `${a.fileName} · ${sizeLabel(a.sizeBytes)}`] as const),
    ...(attachable ?? []).map(d => [d.id, d.sizeBytes ? `${d.fileName} · ${sizeLabel(d.sizeBytes)}` : d.fileName] as const)]);

  return <div className="approval mail-card" role="group" aria-label={`E-Mail-Entwurf: ${draft.subject}`}>
    <div className="approval-head"><Icon name="inbox" size={16} /><b>{draft.inReplyTo ? 'Antwort' : 'Neue E-Mail'}</b>
      <span className="approval-risk"><StatusBadge tone={status.tone}>{status.label}</StatusBadge></span></div>
    {editing ? <div className="mail-card-form">
      <label><span>An</span><input value={to} onChange={e => setTo(e.target.value)} placeholder="name@beispiel.de, …" autoComplete="off" /></label>
      <label><span>Cc</span><input value={cc} onChange={e => setCc(e.target.value)} autoComplete="off" /></label>
      <label><span>Betreff</span><input value={subject} maxLength={300} onChange={e => setSubject(e.target.value)} /></label>
      <label><span>Text</span><textarea value={body} rows={8} maxLength={20000} onChange={e => setBody(e.target.value)} /></label>
      <div className="mail-card-files"><span>Anhänge</span>
        {attachments.length ? <ul>{attachments.map(id => <li key={id}><Icon name="attach" size={14} /><span>{names.get(id) ?? 'Beleg'}</span>
          <button type="button" className="text-link" onClick={() => setAttachments(a => a.filter(x => x !== id))}>Entfernen</button></li>)}</ul> : <small>Keine</small>}
        {attachable && attachments.length < MAX_ATTACHMENTS && <select value="" onChange={e => e.target.value && setAttachments(a => [...a, e.target.value])} aria-label="Beleg anhängen">
          <option value="">Beleg anhängen …</option>
          {attachable.filter(d => !attachments.includes(d.id)).map(d => <option key={d.id} value={d.id}>{names.get(d.id)}</option>)}
        </select>}
      </div>
      {problem && <p className="approval-why approval-blocked" role="alert"><Icon name="warn" size={14} /><span>{problem}</span></p>}
    </div> : <>
      <dl className="mail-card-head">
        <dt>Von</dt><dd>{senderLine(draft)}</dd>
        <dt>An</dt><dd>{draft.to.join(', ')}</dd>
        {draft.cc.length > 0 && <><dt>Cc</dt><dd>{draft.cc.join(', ')}</dd></>}
        {bcc && <><dt>Kopie</dt><dd>{bcc} <small>(Gesendet-Ablage)</small></dd></>}
        <dt>Betreff</dt><dd><b>{draft.subject}</b></dd>
      </dl>
      {draft.masked ? <p className="approval-meta">{MAIL_MASKED_NOTE}</p>
        : draft.body !== null ? <pre className="mail-card-body">{draft.body}</pre> : <p className="approval-meta">Der Text ist nach 30 Tagen gelöscht.</p>}
      {draft.attachments.length > 0 && <ul className="mail-card-attachments" aria-label="Anhänge">{draft.attachments.map(a =>
        <li key={a.documentId}><Icon name="attach" size={14} /><span>{a.fileName}</span><small>{sizeLabel(a.sizeBytes)}</small></li>)}</ul>}
    </>}
    {draft.status === 'sent' && <p className="approval-meta">Gesendet {dateTime(draft.sentAt)}{bcc ? ` · Kopie an ${bcc}` : ''}</p>}
    {draft.status === 'discarded' && <p className="approval-meta">Verworfen. Nichts wurde gesendet.</p>}
    {shownError && <p className="approval-why approval-blocked" role="alert"><Icon name="warn" size={14} /><span>{shownError}</span></p>}
    {open && !editing && <p className="approval-why"><Icon name="info" size={14} /><span>{MAIL_SEND_NOTE}</span></p>}
    {open && <div className="approval-buttons">
      {editing ? <>
        <Button size="sm" icon="check" className="approval-approve" busy={busy} disabled={busy || !onSave} onClick={() => void save()}>{startEditing ? 'Als Entwurf speichern' : 'Speichern'}</Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setProblem(''); if (startEditing) onDiscard?.(); else setEditing(false); }}>Abbrechen</Button>
      </> : <>
        <Button size="sm" icon="send" className="approval-approve" busy={busy} disabled={busy || !onSend} onClick={onSend}>Senden</Button>
        {!unconfirmed && <Button variant="secondary" size="sm" icon="edit" disabled={busy || !onSave} onClick={() => setEditing(true)}>Bearbeiten</Button>}
        <Button variant="ghost" size="sm" disabled={busy || !onDiscard} onClick={onDiscard}>Verwerfen</Button>
      </>}
    </div>}
  </div>;
}
