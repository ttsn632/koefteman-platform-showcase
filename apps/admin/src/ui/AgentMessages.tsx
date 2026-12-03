import type { DraftEdit } from '../ustaMailClient';
import MailDraftCard from './MailDraftCard';
import { useState, type ReactNode } from 'react';
import { DESCRIPTION_ALLERGEN_HINT, riskTone, type AgentDraft, type AgentMessage, type AgentSource, type Approval, type DescriptionChoice, type OrderCard } from '../agentModel';
import { draftOpenRow, draftRow, draftSections } from '../sortimentAgentModel';
import { answerPlainText, type AgentAction } from '../agentAnswer';
import { guideOf, type GuideLink } from '../ustaGuides';
import {
  canSendReceipt, confirmBlocked, fileBlocked, isLetterCard, LETTER_CATEGORIES_HINT, letterBadge, letterNote, letterRows, letterTitle, RECEIPT_TYPES, receiptNote,
  receiptRows, replyNote, type LetterForm, type ReceiptCard, type ReceiptForm,
} from '../belegeAgentModel';
import { TYPE_LABELS } from '../documentsModel';
import type { ReceiptAction } from '../kitchenAgentModel';
import { hoursCardNote, hoursCardRows, hoursCardTitle, type HoursAction, type HoursCard } from '../hoursAgentModel';
import {
  alarmActionShown, alarmCardNote, alarmCardRows, alarmCardTitle, timeCardNote, timeCardRows, timeCardTitle, timeReasonShown, type AlarmCard, type CardState, type StaffHaccpAction, type TimeCard,
} from '../staffHaccpAgentModel';
import { CHANGE_AREA_ICON, CHANGE_AREA_LABEL, changeCardNote, type ChangeAction, type ChangeCard, type ChangeState } from '../changeAgentModel';
import AgentAnswer from './AgentAnswer';
import Button from './Button';
import Icon from './Icon';
import StatusBadge from './StatusBadge';

// The agent's messages (UX v2): the person's bubble, the agent's text with numbered sources, a tool line ("17 Produkte
// gelesen"), the summary card of table suggestions, the approval card and the card of a new order. Pure presentation; the panel decides what
// to show (nothing but the inactive line while the agent is not connected).
export function AgentAvatar({ size = 'sm' }: { size?: 'sm' | 'md' }) {
  return <span className={`agent-av agent-av-${size}`} aria-hidden="true"><Icon name="sparkles" size={size === 'sm' ? 12 : 14} /></span>;
}

export function UserBubble({ text }: { text: string }) {
  return <div className="agent-msg agent-msg-user"><div className="agent-bubble">{text}</div></div>;
}

// An answer: its text through the one renderer of the answer format (AgentAnswer) with the buttons of its actions.
export function AgentText({ text, sources = [], replies = [], onReply, actions = [], onAction, disabled = false }:
  { text: string; sources?: AgentSource[]; replies?: string[]; onReply?: (reply: string) => void; actions?: AgentAction[];
    onAction?: (action: AgentAction) => void; disabled?: boolean }) {
  const [rated, setRated] = useState<'up' | 'down' | null>(null);
  const clipboard = typeof navigator !== 'undefined' ? navigator.clipboard : undefined;
  return <div className="agent-msg agent-msg-agent">
    <AgentAvatar />
    <div className="agent-msg-body">
      <AgentAnswer text={text} actions={actions} onAction={onAction} />
      {sources.length > 0 && <ul className="agent-sources" aria-label="Quellen">{sources.map((s, i) =>
        <li key={i} className="agent-source"><Icon name={s.icon ?? 'documents'} size={12} /><span><sup>{i + 1}</sup> {s.label}</span></li>)}</ul>}
      {replies.length > 0 && <div className="agent-replies">{replies.map(r =>
        <Button key={r} variant="secondary" size="sm" disabled={disabled || !onReply} onClick={() => onReply?.(r)}>{r}</Button>)}</div>}
      <div className="agent-msg-actions">
        {clipboard && <button type="button" className="icon-btn icon-btn-sm" aria-label="Kopieren" title="Kopieren" onClick={() => void clipboard.writeText(answerPlainText(text))}><Icon name="copy" size={14} /></button>}
        <button type="button" className="icon-btn icon-btn-sm" aria-label="Hilfreich" title="Hilfreich" aria-pressed={rated === 'up'} onClick={() => setRated(r => r === 'up' ? null : 'up')}><Icon name="helpful" size={14} /></button>
        <button type="button" className="icon-btn icon-btn-sm" aria-label="Nicht hilfreich" title="Nicht hilfreich" aria-pressed={rated === 'down'} onClick={() => setRated(r => r === 'down' ? null : 'down')}><Icon name="unhelpful" size={14} /></button>
      </div>
    </div>
  </div>;
}

export function ToolLine({ text }: { text: string }) {
  return <div className="agent-msg agent-msg-tool"><Icon name="toolDone" size={14} /><span>{text}</span></div>;
}

export function SuggestionCard({ title, detail, onShow }: { title: string; detail: string; onShow?: () => void }) {
  return <div className="agent-msg"><div className="agent-sugg-card">
    <Icon name="suggestions" size={16} />
    <div className="agent-grow"><b>{title}</b><small>{detail}</small></div>
    <Button variant="secondary" size="sm" disabled={!onShow} onClick={onShow}>In Tabelle</Button>
  </div></div>;
}

// "Freigabe nötig": the action, its area and risk, before → after, the reason and what follows; Freigeben, Ändern,
// Ablehnen. A proposal of Usta in Sortiment (discuss) says Annehmen, Darüber chatten, Ablehnen, and a 7 % / 19 % choice
// (onTax) where its VAT is open, or what happens to the products of a category to delete (onChoice). Once decided it shrinks to its outcome (with "Rückgängig" after an approval).
export function ApprovalCard({ approval, onApprove, onEdit, onReject, onUndo, onTax, onChoice, onDescription }:
  { approval: Approval; onApprove?: () => void; onEdit?: () => void; onReject?: () => void; onUndo?: () => void; onTax?: (rate: 7 | 19) => void;
    onChoice?: (value: string) => void; onDescription?: (useShort: boolean) => void }) {
  const a = approval;
  if (a.state === 'approved') return <div className="approval approval-done">
    <div className="approval-head"><Icon name="ok" size={16} /><b>{a.discuss ? 'Angenommen' : 'Freigegeben'}</b>{' '}<span className="approval-muted">· {a.title}</span></div>
    <div className="approval-meta">Von {a.decidedBy ?? 'dir'}{a.decidedAt ? ` · ${a.decidedAt}` : ''}{a.approvedNote ? ` · ${a.approvedNote}` : ''}{onUndo && <> · <button type="button" className="text-link" onClick={onUndo}>Rückgängig</button></>}</div>
  </div>;
  if (a.state === 'rejected') return <div className="approval approval-done approval-rejected">
    <div className="approval-head"><Icon name="rejected" size={16} /><b>{a.rejectedLabel ?? 'Abgelehnt'}</b>{' '}<span className="approval-muted">· {a.title}</span></div>
    <div className="approval-meta">{a.rejectedNote ?? 'Der Agent merkt sich den Grund, wenn du einen nennst.'}</div>
  </div>;
  return <div className="approval" role="group" aria-label={`Freigabe nötig: ${a.title}`}>
    <div className="approval-head"><Icon name="approval" size={16} /><b>Freigabe nötig</b><span className="approval-risk"><StatusBadge tone={riskTone(a.risk)}>Risiko: {a.risk}</StatusBadge></span></div>
    <div className="approval-action"><small>Aktion</small><div className="approval-title">{a.title}</div><small>{a.area}</small></div>
    <table className="approval-diff"><thead><tr><th><span className="sr-only">Was</span></th><th>Vorher</th><th>Nachher</th></tr></thead>
      <tbody>{a.rows.map(r => <tr key={r.label}><td>{r.label}</td><td className="approval-before">{r.before}</td><td className="approval-after">{r.after}</td></tr>)}</tbody></table>
    {a.basis && <p className="approval-why"><Icon name="info" size={14} /><span>Begründung: {a.basis}</span></p>}
    {a.calculation && <p className="approval-why"><Icon name="info" size={14} /><span>Kalkulation: {a.calculation}</span></p>}
    {a.taxChoice && <span className="draft-tax" role="group" aria-label={`MwSt. für ${a.title}`}>
      {([7, 19] as const).map(r => <button key={r} type="button" className="draft-tax-btn" aria-pressed={a.taxChoice!.rate === r} disabled={!onTax}
        onClick={() => onTax?.(r)}>{r} %</button>)}</span>}
    {a.categoryChoice && <label className="approval-choice"><span>{a.categoryChoice.label}</span>
      <select value={a.categoryChoice.value ?? ''} disabled={!onChoice} onChange={e => onChoice?.(e.target.value)}>
        <option value="" disabled>Bitte wählen</option>
        {a.categoryChoice.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select></label>}
    {a.descriptionChoice && <DescriptionChoiceView choice={a.descriptionChoice} label={a.title} onChange={onDescription} />}
    <p className="approval-why"><Icon name="warn" size={14} /><span>{a.consequences}</span></p>
    {a.acceptBlocked && <p className="approval-why approval-blocked"><Icon name="info" size={14} /><span>{a.acceptBlocked}</span></p>}
    <div className="approval-buttons">
      <Button size="sm" icon="check" className="approval-approve" disabled={!onApprove || !!a.acceptBlocked} onClick={onApprove}>{a.discuss ? 'Annehmen' : 'Freigeben'}</Button>
      {a.discuss ? <Button variant="ghost" size="sm" disabled={!onReject} onClick={onReject}>Ablehnen</Button> : null}
      <Button variant="secondary" size="sm" icon={a.discuss ? 'sparkles' : 'edit'} disabled={!onEdit} onClick={onEdit}>{a.discuss ? 'Darüber chatten' : 'Ändern'}</Button>
      {a.discuss ? null : <Button variant="ghost" size="sm" disabled={!onReject} onClick={onReject}>Ablehnen</Button>}
    </div>
  </div>;
}

// A description that seems to carry allergen information (card or draft row): the hint and "So übernehmen" (default) /
// "Ohne den markierten Teil übernehmen" (only when the part can be cut; the shortened text shows on the card or row).
export function DescriptionChoiceView({ choice, label, onChange }: { choice: DescriptionChoice; label: string; onChange?: (useShort: boolean) => void }) {
  return <span className="approval-choice" role="group" aria-label={`Beschreibung für ${label}`}>
    <small>{DESCRIPTION_ALLERGEN_HINT}</small>
    {choice.short !== undefined && <span className="draft-tax">
      <button type="button" className="draft-tax-btn" aria-pressed={!choice.useShort} disabled={!onChange} onClick={() => onChange?.(false)}>So übernehmen</button>
      <button type="button" className="draft-tax-btn" aria-pressed={choice.useShort} disabled={!onChange} onClick={() => onChange?.(true)}>Ohne den markierten Teil übernehmen</button>
    </span>}
  </span>;
}

// "Neue Bestellung" (v2: the approval card's frame): number and type, channel and time, the items, total and payment;
// "Annehmen" (the person's click accepts it) and "Öffnen" (the order in Bestellungen). Once decided it shrinks to its
// outcome: accepted here, or no longer new because someone accepted it elsewhere; "Öffnen" stays.
export function OrderCardView({ order, onAccept, onOpen }: { order: OrderCard; onAccept?: () => void; onOpen?: () => void }) {
  const o = order;
  const open = <Button variant="secondary" size="sm" icon="arrow" disabled={!onOpen} onClick={onOpen}>Öffnen</Button>;
  if (o.state !== 'pending') return <div className={`approval approval-done order-card${o.state === 'gone' ? ' approval-rejected' : ''}`}>
    <div className="approval-head"><Icon name={o.state === 'accepted' ? 'ok' : 'info'} size={16} /><b>{o.state === 'accepted' ? 'Angenommen' : 'Nicht mehr neu'}</b>{' '}
      <span className="approval-muted">· {o.title}</span></div>
    <div className="approval-meta order-card-meta"><span>{o.state === 'accepted' ? `Von ${o.decidedBy ?? 'dir'}${o.decidedAt ? ` · ${o.decidedAt}` : ''}` : o.note ?? 'Jemand hat sie schon angenommen.'}</span>{open}</div>
  </div>;
  return <div className="approval order-card" role="group" aria-label={`Neue Bestellung: ${o.title}`}>
    <div className="approval-head"><Icon name="alarm" size={16} /><b>Neue Bestellung</b><span className="approval-risk"><StatusBadge tone="new">Neu</StatusBadge></span></div>
    <div className="approval-action"><small>Bestellung</small><div className="approval-title">{o.title}</div><small>{o.meta}</small></div>
    {o.items.length > 0 && <ul className="order-card-items" aria-label="Positionen">{o.items.map((item, i) => <li key={i}>{item}</li>)}</ul>}
    <p className="approval-why"><Icon name="euro" size={14} /><span>{o.total} · {o.payment}</span></p>
    <div className="approval-buttons">
      <Button size="sm" icon="check" className="approval-approve" disabled={!onAccept} onClick={onAccept}>Annehmen</Button>
      {open}
    </div>
  </div>;
}

// A receipt attached in the chat (Usta in Belege, belegeAgentModel.ts): the file, what the receipt AI read (supplier,
// date, gross, net, VAT with its rates, category, kind) and the line of its state. "Bestätigen" approves it (not sent),
// "Korrigieren" opens the fields; a duplicate is confirmed only once the person ticks it off. "In Belege" opens the
// receipt there (sending to Lexware, rejecting, deleting stay in Belege). Once confirmed it shrinks to its outcome.
const RECEIPT_BADGE: Record<ReceiptCard['phase'], [string, 'agent' | 'warn' | 'ok' | 'neutral']> = {
  reading: ['Liest …', 'agent'], review: ['Zu bestätigen', 'warn'], editing: ['Korrigieren', 'warn'], confirmed: ['Bestätigt', 'ok'], closed: ['Erledigt', 'neutral'],
};
const RECEIPT_FIELDS: ReadonlyArray<{ field: keyof ReceiptForm; label: string; type?: string; mode?: 'decimal' }> = [
  { field: 'supplierName', label: 'Lieferant' }, { field: 'documentDate', label: 'Datum', type: 'date' }, { field: 'total', label: 'Brutto (€)', mode: 'decimal' },
  { field: 'vat', label: 'Umsatzsteuer (€)', mode: 'decimal' }, { field: 'category', label: 'Kategorie' },
];
export function ReceiptCardView({ card, onAction, onOpen }: { card: ReceiptCard; onAction?: (action: ReceiptAction) => void; onOpen?: () => void }) {
  const c = card;
  if (isLetterCard(c)) return <LetterCardView card={c} onAction={onAction} onOpen={onOpen} />;
  const title = c.supplierName ?? c.fileName;
  const open = onOpen ? <Button variant="ghost" size="sm" icon="arrow" onClick={onOpen}>In Belege</Button> : null;
  if (c.phase === 'confirmed' || c.phase === 'closed') return <div className={`approval approval-done receipt-card${c.phase === 'closed' ? ' approval-rejected' : ''}`}>
    <div className="approval-head"><Icon name={c.phase === 'confirmed' ? 'ok' : 'info'} size={16} /><b>{c.phase === 'confirmed' ? 'Beleg bestätigt' : 'Beleg'}</b>{' '}
      <span className="approval-muted">· {title}{c.totalCents !== null ? ` · ${receiptRows(c)[2].value}` : ''}</span></div>
    <div className="approval-meta order-card-meta"><span>{c.phase === 'confirmed' && c.decidedAt ? `Von dir · ${c.decidedAt} · ` : ''}{receiptNote(c)}</span>{open}</div>
  </div>;
  const [badge, tone] = RECEIPT_BADGE[c.phase];
  const blocked = confirmBlocked(c);
  const act = (action: ReceiptAction) => onAction?.(action);
  return <div className="approval receipt-card" role="group" aria-label={`Beleg: ${title}`}>
    <div className="approval-head"><Icon name="documents" size={16} /><b>Beleg</b><span className="approval-risk"><StatusBadge tone={tone}>{badge}</StatusBadge></span></div>
    <div className="approval-action"><small>Abgelegt unter Belege</small><div className="approval-title">{title}</div>{c.supplierName && <small>{c.fileName}</small>}</div>
    <p className="approval-why" role="status"><Icon name={c.phase === 'reading' ? 'sparkles' : 'info'} size={14} /><span>{receiptNote(c)}</span></p>
    {c.phase === 'editing' && c.form
      ? <div className="receipt-form">
        {RECEIPT_FIELDS.map(f => <label key={f.field} className="receipt-field"><span>{f.label}</span>
          <input type={f.type ?? 'text'} inputMode={f.mode} value={c.form![f.field]} disabled={!onAction}
            onChange={e => act({ type: 'field', field: f.field, value: e.target.value })} /></label>)}
        <label className="receipt-field"><span>Art</span>
          <select value={c.form.documentType} disabled={!onAction} onChange={e => act({ type: 'field', field: 'documentType', value: e.target.value })}>
            {RECEIPT_TYPES.map(t => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}</select></label>
      </div>
      : <table className="approval-diff receipt-rows"><tbody>{receiptRows(c).map(r =>
        <tr key={r.label}><td>{r.label}</td><td className={r.value === '–' ? 'approval-before receipt-empty' : 'receipt-value'}>{r.value}</td></tr>)}</tbody></table>}
    {c.duplicate && c.phase === 'review' && <label className="approval-why receipt-duplicate"><input type="checkbox" checked={c.ignoreDuplicate} disabled={!onAction}
      onChange={e => act({ type: 'duplicate', on: e.target.checked })} /><span>{c.duplicate} Trotzdem als eigenen Beleg bestätigen.</span></label>}
    {c.error && <p className="approval-why receipt-error" role="alert"><Icon name="warn" size={14} /><span>{c.error}</span></p>}
    <div className="approval-buttons">
      {c.phase === 'editing'
        ? <><Button size="sm" icon="check" className="approval-approve" disabled={!onAction} onClick={() => act({ type: 'save' })}>Speichern</Button>
          <Button variant="ghost" size="sm" disabled={!onAction} onClick={() => act({ type: 'cancel' })}>Abbrechen</Button></>
        : <><Button size="sm" icon="check" className="approval-approve" disabled={!onAction || !!blocked} title={blocked ?? undefined}
            onClick={() => act({ type: 'confirm' })}>Bestätigen</Button>
          {canSendReceipt(c) && <Button variant="secondary" size="sm" icon="send" disabled={!onAction || !!blocked} title={blocked ?? undefined}
            onClick={() => act({ type: 'confirm', send: true })}>Freigeben und an Lexware senden</Button>}
          <Button variant="secondary" size="sm" icon="edit" disabled={!onAction || c.phase !== 'review'} onClick={() => act({ type: 'edit' })}>Korrigieren</Button>
          {c.documentType === 'receipt_unspecified' && c.phase === 'review' && <Button variant="ghost" size="sm" disabled={!onAction}
            onClick={() => act({ type: 'asLetter' })}>Ist ein Brief</Button>}</>}
      {open}
    </div>
  </div>;
}

// A letter or other document photographed in the chat (Stufe 2 "Briefe und Dokumente", docs/USTA_BELEGE.md): what
// Usta read (sender, date, category, deadline), its summary and proposal, and the reply (by mail: the draft card below,
// sent only with "Senden"; by post: the text, copy and PDF). "Ablegen" files it (approve, never sent anywhere),
// "Erledigt" closes the deadline. Nothing goes out from this card.
const LETTER_FIELDS: ReadonlyArray<{ field: keyof LetterForm; label: string; type?: string }> = [
  { field: 'supplierName', label: 'Absender' }, { field: 'documentDate', label: 'Datum', type: 'date' }, { field: 'category', label: 'Kategorie' },
  { field: 'deadline', label: 'Frist', type: 'date' },
];
const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export function LetterCardView({ card, onAction, onOpen, today = localDay() }: { card: ReceiptCard; onAction?: (action: ReceiptAction) => void; onOpen?: () => void; today?: string }) {
  const c = card, l = c.letter ?? null;
  const kind = letterTitle(c);
  const title = c.supplierName ?? c.fileName;
  const act = (action: ReceiptAction) => onAction?.(action);
  const open = onOpen ? <Button variant="ghost" size="sm" icon="arrow" onClick={onOpen}>In Belege</Button> : null;
  const [badge, tone] = letterBadge(c);
  const blocked = fileBlocked(c);
  const reply = replyNote(c);
  const fields = (l ? LETTER_FIELDS : LETTER_FIELDS.filter(f => f.field !== 'deadline'));
  return <div className="approval receipt-card letter-card" role="group" aria-label={`${kind}: ${title}`}>
    <div className="approval-head"><Icon name="documents" size={16} /><b>{kind}</b><span className="approval-risk"><StatusBadge tone={tone}>{badge}</StatusBadge></span></div>
    <div className="approval-action"><small>Abgelegt unter Belege</small><div className="approval-title">{title}</div>{c.supplierName && <small>{c.fileName}</small>}</div>
    <p className="approval-why" role="status"><Icon name={c.phase === 'reading' || c.letterState === 'reading' ? 'sparkles' : 'info'} size={14} /><span>{letterNote(c)}</span></p>
    {l?.summary && <div className="letter-brief"><b>Worum es geht</b><p>{l.summary}</p>
      {l.proposal && <><b>Mein Vorschlag</b><p>{l.proposal}</p></>}</div>}
    {c.phase === 'editing' && c.letterForm
      ? <div className="receipt-form">
        {fields.map(f => <label key={f.field} className="receipt-field"><span>{f.label}</span>
          <input type={f.type ?? 'text'} value={c.letterForm![f.field]} disabled={!onAction} list={f.field === 'category' ? 'letter-categories' : undefined}
            onChange={e => act({ type: 'letterField', field: f.field, value: e.target.value })} /></label>)}
        <datalist id="letter-categories">{LETTER_CATEGORIES_HINT.map(x => <option key={x} value={x} />)}</datalist>
      </div>
      : <table className="approval-diff receipt-rows"><tbody>{letterRows(c, today).map(r =>
        <tr key={r.label}><td>{r.label}</td><td className={r.value === '–' ? 'approval-before receipt-empty' : 'receipt-value'}>{r.value}</td></tr>)}</tbody></table>}
    {reply && <p className="approval-why letter-reply-note"><Icon name="mail" size={14} /><span>{reply}</span></p>}
    {l?.kind === 'reply' && l.replyChannel !== 'mail' && l.status === 'open' && !l.masked && (c.replyDraft !== undefined
      ? <div className="receipt-form"><label className="receipt-field receipt-field-wide"><span>Antwort{l.replySubject ? ` · ${l.replySubject}` : ''}</span>
        <textarea rows={10} value={c.replyDraft} disabled={!onAction} onChange={e => act({ type: 'replyField', value: e.target.value })} /></label></div>
      : l.replyBody && <div className="letter-reply">{l.replySubject && <b>{l.replySubject}</b>}<p>{l.replyBody}</p></div>)}
    {c.duplicate && c.phase === 'review' && <label className="approval-why receipt-duplicate"><input type="checkbox" checked={c.ignoreDuplicate} disabled={!onAction}
      onChange={e => act({ type: 'duplicate', on: e.target.checked })} /><span>{c.duplicate} Trotzdem als eigenes Dokument ablegen.</span></label>}
    {c.error && <p className="approval-why receipt-error" role="alert"><Icon name="warn" size={14} /><span>{c.error}</span></p>}
    <div className="approval-buttons">
      {c.phase === 'editing'
        ? <><Button size="sm" icon="check" className="approval-approve" disabled={!onAction} onClick={() => act({ type: 'save' })}>Speichern</Button>
          <Button variant="ghost" size="sm" disabled={!onAction} onClick={() => act({ type: 'cancel' })}>Abbrechen</Button></>
        : c.replyDraft !== undefined
          ? <><Button size="sm" icon="check" className="approval-approve" disabled={!onAction} onClick={() => act({ type: 'replySave' })}>Antwort speichern</Button>
            <Button variant="ghost" size="sm" disabled={!onAction} onClick={() => act({ type: 'replyCancel' })}>Abbrechen</Button></>
          : <>
            {c.phase === 'review' && <Button size="sm" icon="check" className="approval-approve" disabled={!onAction || !!blocked} title={blocked ?? undefined}
              onClick={() => act({ type: 'file' })}>Ablegen</Button>}
            {l?.kind === 'reply' && l.replyChannel !== 'mail' && l.status === 'open' && l.replyBody && !l.masked && <>
              <Button variant="secondary" size="sm" icon="download" disabled={!onAction} onClick={() => act({ type: 'replyPdf' })}>Antwort als PDF</Button>
              <Button variant="ghost" size="sm" icon="copy" disabled={!onAction} onClick={() => act({ type: 'replyCopy' })}>Text kopieren</Button>
              <Button variant="ghost" size="sm" icon="edit" disabled={!onAction} onClick={() => act({ type: 'replyEdit' })}>Antwort ändern</Button></>}
            {c.phase === 'review' && <Button variant="secondary" size="sm" icon="edit" disabled={!onAction} onClick={() => act({ type: 'edit' })}>Korrigieren</Button>}
            {l && l.status !== 'answered' && (l.kind === 'reply' || l.deadline) && <Button variant="ghost" size="sm" disabled={!onAction}
              onClick={() => act({ type: 'done', done: l.status !== 'done' })}>{l.status === 'done' ? 'Wieder offen' : 'Erledigt'}</Button>}
            {c.letterState === 'failed' && <Button variant="ghost" size="sm" icon="sparkles" disabled={!onAction} onClick={() => act({ type: 'asLetter' })}>Nochmal lesen</Button>}
          </>}
      {open}
    </div>
  </div>;
}

// A change of the opening hours Usta drafted (Usta in Öffnungszeiten, hoursAgentModel.ts): what changes, each row
// "Vorher → Nachher", and the line of its state. "Bestätigen" writes it (under the person's own login, source ai),
// "Verwerfen" changes nothing. Once decided it shrinks to its outcome.
const HOURS_BADGE: Record<HoursCard['state'], [string, 'agent' | 'warn' | 'ok' | 'neutral']> = {
  pending: ['Zu bestätigen', 'warn'], confirmed: ['Bestätigt', 'ok'], rejected: ['Verworfen', 'neutral'], stale: ['Veraltet', 'neutral'],
};
export function HoursCardView({ card, onAction }: { card: HoursCard; onAction?: (action: HoursAction) => void }) {
  const title = hoursCardTitle(card.proposal);
  const rows = hoursCardRows(card.proposal);
  if (card.state !== 'pending') return <div className={`approval approval-done hours-card${card.state === 'confirmed' ? '' : ' approval-rejected'}`}>
    <div className="approval-head"><Icon name={card.state === 'confirmed' ? 'ok' : 'info'} size={16} /><b>{title}</b>{' '}
      <span className="approval-muted">· {rows.map(r => `${r.label}: ${r.after}`).join(' · ')}</span></div>
    <div className="approval-meta order-card-meta"><span>{card.state === 'confirmed' && card.decidedAt ? `Von dir · ${card.decidedAt} · ` : ''}{hoursCardNote(card)}</span></div>
  </div>;
  const [badge, tone] = HOURS_BADGE[card.state];
  return <div className="approval hours-card" role="group" aria-label={`Vorschlag: ${title}`}>
    <div className="approval-head"><Icon name="clock" size={16} /><b>Öffnungszeiten</b><span className="approval-risk"><StatusBadge tone={tone}>{badge}</StatusBadge></span></div>
    <div className="approval-action"><small>Usta schlägt vor</small><div className="approval-title">{title}</div></div>
    <table className="approval-diff"><thead><tr><th><span className="sr-only">Was</span></th><th>Vorher</th><th>Nachher</th></tr></thead>
      <tbody>{rows.map(r => <tr key={r.label}><td>{r.label}</td><td className="approval-before">{r.before}</td><td className="approval-after">{r.after}</td></tr>)}</tbody></table>
    <p className="approval-why" role="status"><Icon name="info" size={14} /><span>{hoursCardNote(card)}</span></p>
    {card.error && <p className="approval-why receipt-error" role="alert"><Icon name="warn" size={14} /><span>{card.error}</span></p>}
    <div className="approval-buttons">
      <Button size="sm" icon="check" className="approval-approve" disabled={!onAction} onClick={() => onAction?.('confirm')}>Bestätigen</Button>
      <Button variant="ghost" size="sm" disabled={!onAction} onClick={() => onAction?.('reject')}>Verwerfen</Button>
    </div>
  </div>;
}
// The cards of Usta in Arbeitszeiten and HACCP (staffHaccpAgentModel.ts): a shift or entry of the time clock with
// "Vorher → Nachher" and the reason (the person may change it), and an alarm with the corrective action and the
// person's initials. "Bestätigen" runs the audited RPC under the person's own login (source ai), "Verwerfen" nothing.
// Once decided a card shrinks to its outcome.
const CARD_BADGE: Record<CardState, [string, 'agent' | 'warn' | 'ok' | 'neutral']> = {
  pending: ['Zu bestätigen', 'warn'], confirmed: ['Bestätigt', 'ok'], rejected: ['Verworfen', 'neutral'], stale: ['Veraltet', 'neutral'],
};
function DecidedCard({ state, title, line, note, decidedAt, className }: { state: CardState; title: string; line: string; note: string; decidedAt?: string; className: string }) {
  return <div className={`approval approval-done ${className}${state === 'confirmed' ? '' : ' approval-rejected'}`}>
    <div className="approval-head"><Icon name={state === 'confirmed' ? 'ok' : 'info'} size={16} /><b>{title}</b>{' '}<span className="approval-muted" title={line}>· {line}</span></div>
    <div className="approval-meta order-card-meta"><span>{state === 'confirmed' && decidedAt ? `Von dir · ${decidedAt} · ` : ''}{note}</span></div>
  </div>;
}
function CardButtons({ onAction }: { onAction?: (action: StaffHaccpAction) => void }) {
  return <div className="approval-buttons">
    <Button size="sm" icon="check" className="approval-approve" disabled={!onAction} onClick={() => onAction?.({ type: 'confirm' })}>Bestätigen</Button>
    <Button variant="ghost" size="sm" disabled={!onAction} onClick={() => onAction?.({ type: 'reject' })}>Verwerfen</Button>
  </div>;
}
export function TimeCardView({ card, onAction }: { card: TimeCard; onAction?: (action: StaffHaccpAction) => void }) {
  const title = timeCardTitle(card.proposal);
  const rows = timeCardRows(card.proposal);
  if (card.state !== 'pending') return <DecidedCard state={card.state} title={title} line={rows.map(r => `${r.label}: ${r.after}`).join(' · ')}
    note={timeCardNote(card)} decidedAt={card.decidedAt} className="time-card" />;
  const [badge, tone] = CARD_BADGE[card.state];
  const note = 'note' in card.proposal ? card.proposal.note : undefined;
  return <div className="approval time-card" role="group" aria-label={`Vorschlag: ${title}`}>
    <div className="approval-head"><Icon name="clock" size={16} /><b>Arbeitszeiten</b><span className="approval-risk"><StatusBadge tone={tone}>{badge}</StatusBadge></span></div>
    <div className="approval-action"><small>Usta schlägt vor</small><div className="approval-title">{title}</div></div>
    <table className="approval-diff"><thead><tr><th><span className="sr-only">Was</span></th><th>Vorher</th><th>Nachher</th></tr></thead>
      <tbody>{rows.map((r, i) => <tr key={`${r.label}-${i}`}><td>{r.label}</td><td className="approval-before">{r.before}</td><td className="approval-after">{r.after}</td></tr>)}</tbody></table>
    {note && <p className="approval-why"><Icon name="warn" size={14} /><span>{note}</span></p>}
    <div className="receipt-form"><label className="receipt-field receipt-field-wide"><span>Begründung (Pflicht)</span>
      <input type="text" value={timeReasonShown(card)} maxLength={300} disabled={!onAction} onChange={e => onAction?.({ type: 'edit', field: 'reason', value: e.target.value })} /></label></div>
    <p className="approval-why" role="status"><Icon name="info" size={14} /><span>{timeCardNote(card)}</span></p>
    {card.error && <p className="approval-why receipt-error" role="alert"><Icon name="warn" size={14} /><span>{card.error}</span></p>}
    <CardButtons onAction={onAction} />
  </div>;
}
export function AlarmCardView({ card, onAction }: { card: AlarmCard; onAction?: (action: StaffHaccpAction) => void }) {
  const title = alarmCardTitle(card.proposal);
  if (card.state !== 'pending') return <DecidedCard state={card.state} title={title} line={alarmActionShown(card).trim() || 'ohne Maßnahme'}
    note={alarmCardNote(card)} decidedAt={card.decidedAt} className="alarm-card" />;
  const [badge, tone] = CARD_BADGE[card.state];
  return <div className="approval alarm-card" role="group" aria-label={`Vorschlag: ${title}`}>
    <div className="approval-head"><Icon name="haccp" size={16} /><b>HACCP</b><span className="approval-risk"><StatusBadge tone={tone}>{badge}</StatusBadge></span></div>
    <div className="approval-action"><small>Alarm schließen</small><div className="approval-title">{title}</div></div>
    <table className="approval-diff receipt-rows"><tbody>{alarmCardRows(card.proposal).map(r =>
      <tr key={r.label}><td>{r.label}</td><td className="receipt-value">{r.value}</td></tr>)}</tbody></table>
    <div className="receipt-form">
      <label className="receipt-field receipt-field-wide"><span>Maßnahme{card.proposal.actionRequired ? ' (Pflicht)' : ''}</span>
        <textarea rows={2} value={alarmActionShown(card)} maxLength={500} disabled={!onAction} onChange={e => onAction?.({ type: 'edit', field: 'action', value: e.target.value })} /></label>
      <label className="receipt-field"><span>Dein Kürzel</span>
        <input type="text" value={card.initials} maxLength={40} autoComplete="off" disabled={!onAction} onChange={e => onAction?.({ type: 'edit', field: 'initials', value: e.target.value })} /></label>
    </div>
    <p className="approval-why" role="status"><Icon name="info" size={14} /><span>{alarmCardNote(card)}</span></p>
    {card.error && <p className="approval-why receipt-error" role="alert"><Icon name="warn" size={14} /><span>{card.error}</span></p>}
    <CardButtons onAction={onAction} />
  </div>;
}
// The card of Usta in Angebote, Treueprogramm or Liefergebiet (changeAgentModel.ts): what changes with "Vorher" and
// "Nachher". "Bestätigen" runs the card's one call under the person's own login (source ai), "Verwerfen" nothing; a
// delete shows no "Bestätigen" to anyone but the owner. Once decided the card shrinks to its outcome.
const CHANGE_BADGE: Record<ChangeState, [string, 'warn' | 'ok' | 'neutral']> = {
  pending: ['Zu bestätigen', 'warn'], confirmed: ['Bestätigt', 'ok'], rejected: ['Verworfen', 'neutral'], stale: ['Veraltet', 'neutral'],
};
export function ChangeCardView({ card, onAction }: { card: ChangeCard; onAction?: (action: ChangeAction) => void }) {
  const p = card.proposal;
  const title = `${p.title} · ${p.subject}`;
  if (card.state !== 'pending') {
    const line = p.rows.map(r => `${r.label}: ${r.after}`).join(' · ');
    return <div className={`approval approval-done change-card${card.state === 'confirmed' ? '' : ' approval-rejected'}`}>
      <div className="approval-head"><Icon name={card.state === 'confirmed' ? 'ok' : 'info'} size={16} /><b>{title}</b>{' '}<span className="approval-muted" title={line}>· {line}</span></div>
      <div className="approval-meta order-card-meta"><span>{card.state === 'confirmed' && card.decidedAt ? `Von dir · ${card.decidedAt} · ` : ''}{changeCardNote(card)}</span></div>
    </div>;
  }
  const [badge, tone] = CHANGE_BADGE[card.state];
  const destructive = p.kind.endsWith('.delete');
  return <div className="approval change-card" role="group" aria-label={`Vorschlag: ${title}`}>
    <div className="approval-head"><Icon name={CHANGE_AREA_ICON[p.area]} size={16} /><b>{CHANGE_AREA_LABEL[p.area]}</b><span className="approval-risk"><StatusBadge tone={tone}>{badge}</StatusBadge></span></div>
    <div className="approval-action"><small>Usta schlägt vor</small><div className="approval-title">{title}</div></div>
    <table className="approval-diff"><thead><tr><th><span className="sr-only">Was</span></th><th>Vorher</th><th>Nachher</th></tr></thead>
      <tbody>{p.rows.map((r, i) => <tr key={`${r.label}-${i}`}><td>{r.label}</td><td className="approval-before">{r.before}</td><td className="approval-after">{r.after}</td></tr>)}</tbody></table>
    <p className="approval-why" role="status"><Icon name={card.locked || destructive ? 'warn' : 'info'} size={14} /><span>{changeCardNote(card)}</span></p>
    {card.error && <p className="approval-why receipt-error" role="alert"><Icon name="warn" size={14} /><span>{card.error}</span></p>}
    <div className="approval-buttons">
      {!card.locked && <Button size="sm" icon={destructive ? 'trash' : 'check'} variant={destructive ? 'danger' : undefined} className="approval-approve" disabled={!onAction}
        onClick={() => onAction?.({ type: 'confirm' })}>{destructive ? 'Löschen bestätigen' : 'Bestätigen'}</Button>}
      <Button variant="ghost" size="sm" disabled={!onAction} onClick={() => onAction?.({ type: 'reject' })}>Verwerfen</Button>
    </div>
  </div>;
}

// "Geführter Ablauf" (ustaGuides.ts): a critical thing the person does themself. Title, why, the steps
// in order, each to tick off (onStep: stored per person) with its links: into the admin (onLink opens the page) or to the
// provider's own help (a new tab). No other button: nothing here connects an account or sets a key, token or password.
export function GuideCardView({ guideId, done, onStep, onLink }: { guideId: string; done: readonly string[]; onStep?: (stepId: string, done: boolean) => void;
  onLink?: (link: Extract<GuideLink, { kind: 'admin' }>) => void }) {
  const guide = guideOf(guideId);
  if (!guide) return null;
  const finished = guide.steps.filter(st => done.includes(st.id)).length;
  return <div className="approval guide" role="group" aria-label={`Geführter Ablauf: ${guide.title}`}>
    <div className="approval-head"><Icon name="info" size={16} /><b>Geführter Ablauf</b>
      <span className="approval-risk"><StatusBadge tone={finished === guide.steps.length ? 'ok' : 'agent'}>{finished} von {guide.steps.length} erledigt</StatusBadge></span></div>
    <div className="approval-action"><div className="approval-title">{guide.title}</div><small>{guide.intro}</small></div>
    <ol className="guide-steps">{guide.steps.map(st => {
      const checked = done.includes(st.id);
      return <li key={st.id} className={`guide-step${checked ? ' guide-step-done' : ''}`}>
        <label className="guide-step-head"><input type="checkbox" checked={checked} disabled={!onStep} onChange={e => onStep?.(st.id, e.target.checked)} />
          <b>{st.title}</b></label>
        <small>{st.text}</small>
        {st.links.length > 0 && <span className="guide-links">{st.links.map(l => l.kind === 'admin'
          ? <Button key={l.label} variant="secondary" size="sm" icon="arrow" disabled={!onLink} onClick={() => onLink?.(l)}>{l.label}</Button>
          : <a key={l.label} className="text-link" href={l.url} target="_blank" rel="noopener noreferrer">{l.label}</a>)}</span>}
      </li>;
    })}</ol>
    <p className="approval-why"><Icon name="warn" size={14} /><span>{guide.note}</span></p>
  </div>;
}

// The bar under several proposals of one answer: how many are still open, "Alle annehmen" and "Alle ablehnen".
export function BatchBar({ title, open, onAcceptAll, onRejectAll }: { title: string; open: number; onAcceptAll?: () => void; onRejectAll?: () => void }) {
  return <div className="agent-msg agent-msg-card"><div className="agent-sugg-card agent-batch" role="group" aria-label={title}>
    <Icon name="suggestions" size={16} />
    <div className="agent-grow"><b>{title}</b><small>{open ? `${open} offen` : 'Alle entschieden'}</small></div>
    <Button size="sm" icon="check" disabled={!open || !onAcceptAll} onClick={onAcceptAll}>Alle annehmen</Button>
    <Button variant="ghost" size="sm" disabled={!open || !onRejectAll} onClick={onRejectAll}>Alle ablehnen</Button>
  </div></div>;
}

// The draft of a menu (Usta in Sortiment, S2): open questions, then one section per category (and "Bestehende
// Produkte", "Größen & Extras", "Alte Speisekarte archivieren") with "Annehmen" for the section; each row shows what
// it is (price, VAT, "Allergene offen", the calculation of a price from the EK), a 7 % / 19 % choice where the VAT is
// open, its outcome once decided, and "Ablehnen" (an archive row also "Archivieren"); "Preis offen" rows (no price and
// no EK) stand in their category without buttons; at the foot "Alle annehmen" and "Alle ablehnen".
export function DraftView({ draft, onDecide, onItem, onTax, onDescription }: { draft: AgentDraft; onDecide?: (section: string | null, accept: boolean) => void;
  onItem?: (cardId: string, accept: boolean) => void; onTax?: (cardId: string, rate: 7 | 19) => void; onDescription?: (cardId: string, useShort: boolean) => void }) {
  const items = draft.cardIds.flatMap(cardId => draft.proposals[cardId] ? [{ cardId, proposal: draft.proposals[cardId] }] : []);
  const stateOf = (cardId: string) => draft.items[cardId] ?? { state: 'pending' as const };
  const open = (ids: readonly string[]) => ids.filter(id => stateOf(id).state === 'pending').length;
  const total = open(draft.cardIds);
  return <div className="approval draft" role="group" aria-label={draft.title}>
    <div className="approval-head"><Icon name="suggestions" size={16} /><b>{draft.title}</b>
      <span className="approval-risk"><StatusBadge tone={total ? 'agent' : 'ok'}>{total ? `${total} offen` : 'Alle entschieden'}</StatusBadge></span></div>
    {draft.questions.length > 0 && <ul className="draft-questions" aria-label="Offene Fragen">{draft.questions.map((q, i) =>
      <li key={i}><Icon name="warn" size={14} /><span>{q}</span></li>)}</ul>}
    {draftSections(items, draft.open ?? []).map(section => {
      const n = open(section.cardIds);
      return <section key={section.key} className="draft-sec" aria-label={section.title}>
        <div className="draft-sec-head"><div className="agent-grow"><b>{section.title}</b><small>{section.hint} · {n ? `${n} offen` : 'entschieden'}</small></div>
          {n > 0 && <Button size="sm" variant="secondary" icon="check" disabled={!onDecide} onClick={() => onDecide?.(section.key, true)}>Annehmen</Button>}</div>
        <ul className="draft-rows">{section.cardIds.map(cardId => {
          const p = draft.proposals[cardId];
          const st = stateOf(cardId);
          const row = draftRow(p, st.taxRate, st.shortDescription === true);
          return <li key={cardId} className={`draft-row draft-${st.state}`}>
            <div className="draft-row-main">
              <span className="draft-row-title">{row.title}{row.badges.map(b => <StatusBadge key={b} tone={b === 'Allergene offen' ? 'warn' : b === 'Archivieren' ? 'neutral' : 'agent'}>{b}</StatusBadge>)}</span>
              <small>{row.detail}</small>
              {row.note && <small className="draft-note">{row.note}</small>}
              {row.calculation && <small className="draft-calc">Kalkulation: {row.calculation}</small>}
              {row.taxNote && <small className="draft-note">{row.taxNote}</small>}
              {row.taxOpen && st.state === 'pending' && <span className="draft-tax" role="group" aria-label={`MwSt. für ${row.title}`}>
                {([7, 19] as const).map(r => <button key={r} type="button" className="draft-tax-btn" aria-pressed={st.taxRate === r} disabled={!onTax}
                  onClick={() => onTax?.(cardId, r)}>{r} %</button>)}</span>}
              {row.descriptionChoice && st.state === 'pending' && <DescriptionChoiceView choice={row.descriptionChoice} label={row.title}
                onChange={onDescription ? useShort => onDescription(cardId, useShort) : undefined} />}
              {st.state !== 'pending' && <small className="draft-outcome"><Icon name={st.state === 'approved' ? 'ok' : 'rejected'} size={12} />
                {st.state === 'approved' ? 'Angenommen' : st.label ?? 'Abgelehnt'}{st.note ? ` · ${st.note}` : ''}</small>}
            </div>
            {st.state === 'pending' && <div className="draft-row-acts">
              {p.kind === 'product.archive' && <Button size="sm" variant="secondary" disabled={!onItem} onClick={() => onItem?.(cardId, true)}>Archivieren</Button>}
              <button type="button" className="icon-btn icon-btn-sm" aria-label={`${row.title} ablehnen`} title="Ablehnen" disabled={!onItem}
                onClick={() => onItem?.(cardId, false)}><Icon name="close" size={14} /></button>
            </div>}
          </li>;
        })}{(section.open ?? []).map((o, i) => {
          const row = draftOpenRow(o);
          return <li key={`open-${i}`} className="draft-row draft-open">
            <div className="draft-row-main">
              <span className="draft-row-title">{row.title}<StatusBadge tone="warn">Preis offen</StatusBadge></span>
              <small>{row.detail}</small>
              {row.taxNote && <small className="draft-note">{row.taxNote}</small>}
            </div>
          </li>;
        })}</ul>
      </section>;
    })}
    <p className="approval-why"><Icon name="warn" size={14} /><span>Ausgeführt wird erst mit deinem Klick, unter deinem Konto, wie von Hand im Sortiment. Allergene trägst du danach im Produkt ein; ohne sie ist ein Produkt im Shop nicht bestellbar. Nichts wird gelöscht.</span></p>
    <div className="approval-buttons">
      <Button size="sm" icon="check" className="approval-approve" disabled={!total || !onDecide} onClick={() => onDecide?.(null, true)}>Alle annehmen</Button>
      <Button variant="ghost" size="sm" disabled={!total || !onDecide} onClick={() => onDecide?.(null, false)}>Alle ablehnen</Button>
    </div>
  </div>;
}

export function AgentMessageView({ message, onReply, onAction, onShowSuggestions, onApprove, onReject, onCardTax, onCardChoice, onCardDescription, onDiscuss, onAcceptOrder, onOpenOrder, onAcceptAll, onRejectAll, onDraftDecide, onDraftItem, onDraftTax, onDraftDescription, onGuideStep, onGuideLink, onReceipt, onOpenReceipt, onHours, onStaffHaccp, onChange, onMailSend, onMailSave, onMailDiscard, openInBatch = 0, disabled }:
  { message: AgentMessage; onReply?: (reply: string) => void; onAction?: (action: AgentAction) => void; onShowSuggestions?: () => void; onApprove?: (id: string) => void; onReject?: (id: string) => void;
    onCardTax?: (id: string, rate: 7 | 19) => void; onCardChoice?: (id: string, value: string) => void; onCardDescription?: (id: string, useShort: boolean) => void;
    onDiscuss?: (approval: Approval) => void; onAcceptOrder?: (id: string) => void; onOpenOrder?: (orderId: string) => void;
    onAcceptAll?: (batchId: string) => void; onRejectAll?: (batchId: string) => void;
    onDraftDecide?: (draftId: string, section: string | null, accept: boolean) => void; onDraftItem?: (draftId: string, cardId: string, accept: boolean) => void;
    onDraftTax?: (draftId: string, cardId: string, rate: 7 | 19) => void; onDraftDescription?: (draftId: string, cardId: string, useShort: boolean) => void;
    onGuideStep?: (messageId: string, stepId: string, done: boolean) => void; onGuideLink?: (link: Extract<GuideLink, { kind: 'admin' }>) => void;
    onReceipt?: (messageId: string, action: ReceiptAction) => void; onOpenReceipt?: (documentId: string) => void;
    onHours?: (messageId: string, action: HoursAction) => void;
    onStaffHaccp?: (messageId: string, action: StaffHaccpAction) => void;
    onChange?: (messageId: string, action: ChangeAction) => void;
    onMailSend?: (id: string) => void; onMailSave?: (id: string, edit: DraftEdit) => Promise<boolean>; onMailDiscard?: (id: string) => void;
    openInBatch?: number; disabled?: boolean }) {
  switch (message.kind) {
    case 'user': return <UserBubble text={message.text} />;
    case 'agent': return <AgentText text={message.text} sources={message.sources} replies={message.replies} onReply={onReply} actions={message.actions} onAction={onAction} disabled={disabled} />;
    case 'tool': return <ToolLine text={message.text} />;
    case 'suggestions': return <SuggestionCard title={message.title} detail={message.detail} onShow={onShowSuggestions} />;
    case 'approval': return <div className="agent-msg agent-msg-card"><ApprovalCard approval={message.approval}
      onApprove={onApprove && !disabled ? () => onApprove(message.approval.id) : undefined}
      onReject={onReject && !disabled ? () => onReject(message.approval.id) : undefined}
      onTax={onCardTax && !disabled ? rate => onCardTax(message.approval.id, rate) : undefined}
      onChoice={onCardChoice && !disabled ? value => onCardChoice(message.approval.id, value) : undefined}
      onDescription={onCardDescription && !disabled ? useShort => onCardDescription(message.approval.id, useShort) : undefined}
      onEdit={message.approval.discuss && onDiscuss && !disabled ? () => onDiscuss(message.approval) : undefined} /></div>;
    case 'order': return <div className="agent-msg agent-msg-card"><OrderCardView order={message.order}
      onAccept={onAcceptOrder && !disabled && message.order.state === 'pending' ? () => onAcceptOrder(message.id) : undefined}
      onOpen={onOpenOrder ? () => onOpenOrder(message.order.orderId) : undefined} /></div>;
    case 'draft': return <div className="agent-msg agent-msg-card"><DraftView draft={message.draft}
      onDecide={onDraftDecide && !disabled ? (section, accept) => onDraftDecide(message.id, section, accept) : undefined}
      onItem={onDraftItem && !disabled ? (cardId, accept) => onDraftItem(message.id, cardId, accept) : undefined}
      onTax={onDraftTax && !disabled ? (cardId, rate) => onDraftTax(message.id, cardId, rate) : undefined}
      onDescription={onDraftDescription && !disabled ? (cardId, useShort) => onDraftDescription(message.id, cardId, useShort) : undefined} /></div>;
    case 'guide': return <div className="agent-msg agent-msg-card"><GuideCardView guideId={message.guide} done={message.done}
      onStep={onGuideStep ? (stepId, done) => onGuideStep(message.id, stepId, done) : undefined} onLink={onGuideLink} /></div>;
    case 'receipt': return <div className="agent-msg agent-msg-card"><ReceiptCardView card={message.receipt}
      onAction={onReceipt && !disabled ? action => onReceipt(message.id, action) : undefined}
      onOpen={onOpenReceipt ? () => onOpenReceipt(message.receipt.documentId) : undefined} /></div>;
    case 'hours': return <div className="agent-msg agent-msg-card"><HoursCardView card={message.hours}
      onAction={onHours && !disabled && message.hours.state === 'pending' ? action => onHours(message.id, action) : undefined} /></div>;
    // A mail draft (docs/USTA_MAIL.md): nothing leaves without "Senden"; its buttons work while Usta answers something else.
    case 'mailDraft': return <div className="agent-msg agent-msg-card"><MailDraftCard draft={message.draft} busy={!!message.busy} error={message.error}
      onSend={onMailSend ? () => onMailSend(message.id) : undefined} onSave={onMailSave ? edit => onMailSave(message.id, edit) : undefined}
      onDiscard={onMailDiscard ? () => onMailDiscard(message.id) : undefined} /></div>;
    case 'timeFix': return <div className="agent-msg agent-msg-card"><TimeCardView card={message.time}
      onAction={onStaffHaccp && !disabled && message.time.state === 'pending' ? action => onStaffHaccp(message.id, action) : undefined} /></div>;
    case 'alarmAction': return <div className="agent-msg agent-msg-card"><AlarmCardView card={message.alarm}
      onAction={onStaffHaccp && !disabled && message.alarm.state === 'pending' ? action => onStaffHaccp(message.id, action) : undefined} /></div>;
    case 'change': return <div className="agent-msg agent-msg-card"><ChangeCardView card={message.change}
      onAction={onChange && !disabled && message.change.state === 'pending' ? action => onChange(message.id, action) : undefined} /></div>;
    case 'batch': return <BatchBar title={message.batch.title} open={openInBatch}
      onAcceptAll={onAcceptAll && !disabled ? () => onAcceptAll(message.id) : undefined}
      onRejectAll={onRejectAll && !disabled ? () => onRejectAll(message.id) : undefined} />;
  }
}

// A hint of the agent inside a page (order detail, Belege): sparkles, the text, an optional action.
export function AgentInline({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return <div className="agent-inline"><Icon name="sparkles" size={14} /><span className="agent-grow">{children}</span>{action}</div>;
}
