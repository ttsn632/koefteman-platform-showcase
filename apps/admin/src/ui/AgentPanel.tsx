import type { DraftEdit } from '../ustaMailClient';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { AgentAction } from '../agentAnswer';
import type { GuideLink } from '../ustaGuides';
import type { ReceiptAction } from '../kitchenAgentModel';
import type { HoursAction } from '../hoursAgentModel';
import type { StaffHaccpAction } from '../staffHaccpAgentModel';
import type { ChangeAction } from '../changeAgentModel';
import { AGENT_FOOTER, AGENT_INACTIVE_TEXT, AGENT_PLACEHOLDER, AGENT_STATUS, type AgentMessage, type AgentPanelMode, type Approval } from '../agentModel';
import { AgentAvatar, AgentMessageView, ApprovalCard } from './AgentMessages';
import EmptyState from './EmptyState';
import Icon from './Icon';
import Tabs, { tabPanelProps } from './Tabs';

// The agent panel (UX v2), one per page: its own 384 px column from 1200 px on, floating over the page with a scrim on
// an iPad, a bottom sheet on phones. Head "Agent" with its status and "Neuer Chat", tabs Chat / Freigaben (n) /
// Verlauf, and the foot: what the agent sees ("Sieht: …", can be switched off), two prompt chips of the page, the
// composer (attach, voice, send) and the rule line. While the agent is not active (active=false) the chat shows one
// explanatory line, the composer and the chips are disabled, Freigaben is empty, and Verlauf shows the human change
// history (history). Nothing is sent anywhere. A live agent (Usta in the kitchen, kitchenAgentModel.ts) brings its
// name, status, texts and handlers: onSend gets the question and whether the page may be shared, the approval cards
// call onApprove / onReject, the card of a new order onAcceptOrder ("Annehmen") and onOpenOrder ("Öffnen"), "Neuer
// Chat" onNewChat, a button under an answer onAction; voice stays off. Attach is on only for Usta in Sortiment (onAttach, S3): it picks the menu as a photo
// or PDF and sends it with the composer's text as a note. A proposal of Usta in Sortiment (approval.discuss) also has
// "Darüber chatten": it puts „Zu „<title>“: “ into the composer; the bar under several proposals calls onAcceptAll /
// onRejectAll; the draft of a menu (one table) onDraftDecide (a section or all), onDraftItem and onDraftTax.
export type AgentContextValue = { available: boolean; open: () => void };
export const AgentContext = createContext<AgentContextValue>({ available: false, open: () => {} });
export const useAgent = () => useContext(AgentContext);

type Tab = 'chat' | 'approvals' | 'history';

export type LiveAgent = {
  name: string; status: string; emptyText: string; footer: string; placeholder: string; busyText: string; busy: boolean;
  onSend: (text: string, sharePage: boolean) => void; onApprove: (id: string) => void; onReject: (id: string) => void; onNewChat: () => void;
  // The VAT choice (7 or 19) of a proposal card whose VAT is open (by the card's id).
  onCardTax?: (id: string, rate: 7 | 19) => void;
  onCardChoice?: (id: string, value: string) => void;
  // A description with allergen information: as it is, or without the marked part (card or draft row).
  onCardDescription?: (id: string, useShort: boolean) => void;
  onDraftDescription?: (draftId: string, cardId: string, useShort: boolean) => void;
  // The card of a new order: accept it (by the card's id) and open the order (by its id).
  onAcceptOrder?: (id: string) => void; onOpenOrder?: (orderId: string) => void;
  // The bar under several proposals of one answer (by the bar's id).
  onAcceptAll?: (batchId: string) => void; onRejectAll?: (batchId: string) => void;
  // The draft of a menu (by the draft's id): a section or all, one row, the VAT choice of a row.
  onDraftDecide?: (draftId: string, section: string | null, accept: boolean) => void; onDraftItem?: (draftId: string, cardId: string, accept: boolean) => void;
  onDraftTax?: (draftId: string, cardId: string, rate: 7 | 19) => void;
  // The menu as a file (Usta in Sortiment, S3): the picker's types, its button label, and the file with the composer's text.
  onAttach?: (file: File, note: string) => void; attachAccept?: string; attachLabel?: string;
  // Several files at once (Usta in Belege): the pages of one document; with it the picker takes more than one file.
  onAttachPages?: (files: File[]) => void;
  // A button under an answer (agentAnswer.ts): opens the order or Bestellungen; nothing runs by itself.
  onAction?: (action: AgentAction) => void;
  // A guided flow (Geführter Ablauf): a step ticked off or opened again (by the card's id), a link into the admin.
  onGuideStep?: (id: string, stepId: string, done: boolean) => void;
  onGuideLink?: (link: Extract<GuideLink, { kind: 'admin' }>) => void;
  // A receipt card (Usta in Belege): its buttons and fields (by the card's id), and "In Belege" (by the document's id).
  onReceipt?: (id: string, action: ReceiptAction) => void; onOpenReceipt?: (documentId: string) => void;
  // A card of Usta in Öffnungszeiten: "Bestätigen" or "Verwerfen" (by the card's id).
  onHours?: (id: string, action: HoursAction) => void;
  // A card of Usta in Arbeitszeiten or HACCP: a field typed, "Bestätigen" or "Verwerfen" (by the card's id).
  onStaffHaccp?: (id: string, action: StaffHaccpAction) => void;
  // A card of Usta in Angebote, Treueprogramm or Liefergebiet: "Bestätigen" or "Verwerfen" (by the card's id).
  onChange?: (id: string, action: ChangeAction) => void;
  // A mail draft of Usta (docs/USTA_MAIL.md): "Senden" (the person's click), the person's changes, "Verwerfen".
  onMailSend?: (id: string) => void; onMailSave?: (id: string, edit: DraftEdit) => Promise<boolean>; onMailDiscard?: (id: string) => void;
};

export default function AgentPanel({ mode, open, onClose, label, prompts, active = false, messages = [], approvals = [], history, takeFocus, live, seesPage = true, pinned, onPalette }: {
  mode: AgentPanelMode; open: boolean; onClose: () => void; label: string; prompts: string[]; active?: boolean;
  // false: the agent never sees this page; no "Sieht: …" chip.
  seesPage?: boolean;
  messages?: AgentMessage[]; approvals?: Approval[]; history?: ReactNode;
  // Asked once when the panel appears: true when the person just opened it (not when a wide screen shows it by default).
  takeFocus?: () => boolean;
  // A connected agent (only together with active).
  live?: LiveAgent;
  // Above the conversation, also while the agent is not active: Usta's first message of the day (the Chef-Briefing,
  // OwnerBriefing.tsx), read from the database, never sent to a model.
  pinned?: ReactNode;
  // "Seiten und Befehle": the palette of pages, commands and records.
  onPalette?: () => void;
}) {
  const [tab, setTab] = useState<Tab>('chat');
  const [sharing, setSharing] = useState(true);
  const [draft, setDraft] = useState('');
  const ref = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // "Darüber chatten": the card's title into the composer, the cursor at its end.
  const discuss = (a: Approval) => {
    setDraft(`Zu „${a.title}“: `);
    setTab('chat');
    setTimeout(() => { const t = composerRef.current; if (t) { t.focus(); t.setSelectionRange?.(t.value.length, t.value.length); } }, 0);
  };
  const pendingIds = new Set(messages.flatMap(m => m.kind === 'approval' && (!m.approval.state || m.approval.state === 'pending') ? [m.id] : []));
  const connected = active && live ? live : null;
  const canSend = !!connected && !connected.busy;
  const submit = (text: string) => {
    if (!connected || connected.busy || !text.trim()) return;
    connected.onSend(text, seesPage ? sharing : true);
    setDraft('');
  };
  const attach = (list: FileList | null | undefined) => {
    const files = Array.from(list ?? []);
    if (fileRef.current) fileRef.current.value = '';
    if (!files.length || !connected?.onAttach || connected.busy) return;
    if (files.length > 1 && connected.onAttachPages) connected.onAttachPages(files);
    else connected.onAttach(files[0], draft);
    setDraft('');
  };
  // The newest message in view.
  // An answer streaming in (its message grows) keeps the chat at the bottom too.
  const last = messages.at(-1);
  const streamed = last?.kind === 'agent' && last.streaming ? last.text.length : 0;
  useEffect(() => { const body = bodyRef.current; body?.scrollTo?.({ top: body.scrollHeight }); }, [messages.length, connected?.busy, streamed]);
  const overlay = mode !== 'column';
  const overlayRef = useRef(overlay);
  overlayRef.current = overlay;
  // Focus moves into the panel when the person opens it and, from an overlay, back to where it was when it closes.
  useEffect(() => {
    if (!open || !takeFocus?.()) return;
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => { if (overlayRef.current) opener?.focus?.(); };
  }, [open]);
  useEffect(() => {
    if (!open || !overlay) return;
    // Escape closes only the topmost layer: a dialog, menu or the ⌘K palette open over the panel handles it itself; otherwise the panel
    // consumes it in the window capture phase, so the iPad sidebar overlay underneath stays open (like Sheet).
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.sheet-backdrop, .modal-backdrop, .popover-panel, .cmdk')) return;
      e.stopPropagation(); onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, overlay, onClose]);
  if (!open) return null;
  const pending = approvals.filter(a => !a.state || a.state === 'pending').length;
  const tabs = [{ id: 'chat', label: 'Chat' }, { id: 'approvals', label: 'Freigaben', count: pending }, { id: 'history', label: 'Verlauf' }] as const;
  return <>
    {mode === 'floating' && <div className="agent-scrim" onClick={onClose} />}
    <aside ref={ref} className={`agent-panel agent-panel-${mode}`} aria-label="Agent" tabIndex={-1}
      role={overlay ? 'dialog' : undefined} aria-modal={overlay || undefined}>
      <header className="agent-head">
        <div className="agent-head-who"><AgentAvatar size="md" /><div><b>{connected?.name ?? 'Agent'}</b>
          <small className="agent-status"><i className={`agent-dot${active ? ' agent-dot-live' : ''}`} aria-hidden="true" />{connected?.status ?? (active ? 'Bereit · EU-Hosting' : AGENT_STATUS)}</small></div></div>
        <div className="agent-head-actions">
          {onPalette && <button type="button" className="icon-btn icon-btn-sm" aria-label="Seiten und Befehle" title="Seiten und Befehle (⇧⌘K)"
            onClick={onPalette}><Icon name="search" size={16} /></button>}
          <button type="button" className="icon-btn icon-btn-sm" aria-label="Neuer Chat" title="Neuer Chat" disabled={!active || !!connected?.busy}
            onClick={connected?.onNewChat}><Icon name="newChat" size={16} /></button>
          <button type="button" className="icon-btn icon-btn-sm" aria-label="Agent schließen" title="Schließen" onClick={onClose}><Icon name={mode === 'sheet' ? 'caret' : 'close'} size={16} /></button>
        </div>
      </header>
      <Tabs label="Agent" className="agent-tabs" tabs={tabs} value={tab} onChange={setTab} panelId="agent-tabpanel" />
      <div ref={bodyRef} className="agent-body" {...tabPanelProps('agent-tabpanel', tab)}>
        {tab === 'chat' && pinned}
        {tab === 'chat' && (active && messages.length
          ? messages.map(m => <AgentMessageView key={m.id} message={m} disabled={!active || !!connected?.busy} onReply={connected ? (r => connected.onSend(r, seesPage ? sharing : true)) : undefined}
            onApprove={connected?.onApprove} onReject={connected?.onReject} onCardTax={connected?.onCardTax} onCardChoice={connected?.onCardChoice} onCardDescription={connected?.onCardDescription} onAction={connected?.onAction} onAcceptOrder={connected?.onAcceptOrder} onOpenOrder={connected?.onOpenOrder}
            onDiscuss={connected ? discuss : undefined} onAcceptAll={connected?.onAcceptAll} onRejectAll={connected?.onRejectAll}
            onDraftDecide={connected?.onDraftDecide} onDraftItem={connected?.onDraftItem} onDraftTax={connected?.onDraftTax} onDraftDescription={connected?.onDraftDescription}
            onGuideStep={connected?.onGuideStep} onGuideLink={connected?.onGuideLink} onReceipt={connected?.onReceipt} onOpenReceipt={connected?.onOpenReceipt} onHours={connected?.onHours} onStaffHaccp={connected?.onStaffHaccp} onChange={connected?.onChange}
            onMailSend={connected?.onMailSend} onMailSave={connected?.onMailSave} onMailDiscard={connected?.onMailDiscard}
            openInBatch={m.kind === 'batch' ? m.batch.cardIds.filter(id => pendingIds.has(id)).length : 0} />)
          : <div className="agent-empty"><AgentAvatar size="md" /><p>{connected?.emptyText ?? AGENT_INACTIVE_TEXT}</p></div>)}
        {tab === 'chat' && connected?.busy && !streamed && <p className="agent-note agent-busy" role="status">{connected.busyText}</p>}
        {tab === 'approvals' && (approvals.length
          ? <div className="agent-stack">{approvals.map(a => <ApprovalCard key={a.id} approval={a}
            onApprove={canSend && connected && (!a.state || a.state === 'pending') ? () => connected.onApprove(a.id) : undefined}
            onReject={canSend && connected && (!a.state || a.state === 'pending') ? () => connected.onReject(a.id) : undefined}
            onTax={canSend && connected?.onCardTax && (!a.state || a.state === 'pending') ? rate => connected.onCardTax!(a.id, rate) : undefined}
            onChoice={canSend && connected?.onCardChoice && (!a.state || a.state === 'pending') ? value => connected.onCardChoice!(a.id, value) : undefined}
            onDescription={canSend && connected?.onCardDescription && (!a.state || a.state === 'pending') ? useShort => connected.onCardDescription!(a.id, useShort) : undefined}
            onEdit={canSend && connected && a.discuss && (!a.state || a.state === 'pending') ? () => discuss(a) : undefined} />)}</div>
          : <EmptyState compact icon="approval" title="Keine offenen Freigaben.">Was der Agent ändern will, legt er dir hier zur Freigabe vor.</EmptyState>)}
        {tab === 'history' && (history ?? <p className="agent-note">Den Verlauf sehen Inhaber und Admins.</p>)}
      </div>
      <footer className="agent-foot">
        <div className="agent-ctx-row">
          {seesPage && <button type="button" className={`agent-ctx${sharing ? '' : ' agent-ctx-off'}`} aria-pressed={sharing}
            title="Seitenkontext teilen ein/aus" onClick={() => setSharing(s => !s)}><Icon name={sharing ? 'seen' : 'hidden'} size={14} /><span>Sieht: {label}</span></button>}
          {tab === 'chat' && prompts.slice(0, 2).map(p => <button key={p} type="button" className="agent-prompt" disabled={!active || (!!connected && !canSend)}
            onClick={() => submit(p)}>{p}</button>)}
        </div>
        <div className="agent-composer">
          <textarea ref={composerRef} rows={2} placeholder={connected?.placeholder ?? AGENT_PLACEHOLDER} aria-label="Nachricht an den Agenten" disabled={!active}
            value={draft} onChange={e => setDraft(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit(draft); } }} />
          <div className="agent-composer-bar">
            <span className="agent-composer-tools">
              {connected?.onAttach && <input ref={fileRef} type="file" accept={connected.attachAccept} multiple={!!connected.onAttachPages} hidden onChange={e => attach(e.target.files)} />}
              <button type="button" className="icon-btn icon-btn-sm" aria-label={connected?.attachLabel ?? 'Datei anhängen'} title={connected?.attachLabel ?? 'Datei anhängen'}
                disabled={!active || (!!connected && (!connected.onAttach || !canSend))} onClick={() => fileRef.current?.click()}><Icon name="attach" size={16} /></button>
              <button type="button" className="icon-btn icon-btn-sm" aria-label="Spracheingabe" title="Spracheingabe" disabled={!active || !!connected}><Icon name="mic" size={16} /></button>
            </span>
            <button type="button" className="btn btn-primary btn-sm agent-send" aria-label="Senden" disabled={!active || (!!connected && (!canSend || !draft.trim()))}
              onClick={() => submit(draft)}><Icon name="up" size={16} /></button>
          </div>
        </div>
        <p className="agent-legal">{connected?.footer ?? AGENT_FOOTER}</p>
      </footer>
    </aside>
  </>;
}

// Phones: the bar at the bottom of a page ("Frag den Agenten zu „Sortiment“ …") opens the panel as a sheet.
export function AgentBar({ label, onOpen, name }: { label: string; onOpen: () => void; name?: string }) {
  return <div className="agent-bar">
    <button type="button" onClick={onOpen}><Icon name="sparkles" size={16} /><span className="agent-bar-text">Frag {name ?? 'den Agenten'} zu „{label}“ …</span>
      <span className="agent-bar-send" aria-hidden="true"><Icon name="up" size={16} /></span></button>
  </div>;
}
