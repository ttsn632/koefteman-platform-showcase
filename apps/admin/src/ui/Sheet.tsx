import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import Button from './Button';
import Icon from './Icon';

// A modal surface: a sheet from the bottom on phones; on larger screens a centred dialog or, with side="right", the
// v2 editor panel along the right edge (full height, head and foot fixed, the body scrolls). Escape and a tap on the
// backdrop close it; focus moves to the dialog (or an [autofocus] field) on open and returns to the opener on close.
// An edit dialog passes dirty (unsaved changes): every close path (✕, Escape, backdrop and the footer's Abbrechen, which
// gets the guarded close when footer is a function) then asks "Änderungen verwerfen?" first. error (a refused save)
// shows in the fixed footer next to its buttons, so it is in view whatever the body is scrolled to.
// The head can carry a leading visual (a product photo) and a subtitle; note is a muted line at the start of the
// footer (e.g. what happens on save). With onSubmit the panel is a <form>, so its footer's submit button saves.
export default function Sheet({ open, onClose, title, children, footer, dirty = false, error, wide = false, side = 'center', subtitle, leading, note,
  onSubmit, className = '' }:
  { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode | ((close: () => void) => ReactNode);
    dirty?: boolean; error?: ReactNode; wide?: boolean; side?: 'center' | 'right'; subtitle?: ReactNode; leading?: ReactNode; note?: ReactNode;
    onSubmit?: (event: FormEvent<HTMLFormElement>) => void; className?: string }) {
  const ref = useRef<HTMLElement>(null);
  const titleId = useId();
  const { requestClose, dismiss, prompt } = useDiscardGuard(open, dirty, onClose);
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    (ref.current?.querySelector<HTMLElement>('[autofocus]') ?? ref.current)?.focus();
    return () => { opener?.focus?.(); };
  }, [open]);
  if (!open) return null;
  const actions = typeof footer === 'function' ? footer(requestClose) : footer;
  const right = side === 'right';
  const Surface = onSubmit ? 'form' : 'div';
  return <div className={`sheet-backdrop${right ? ' sheet-backdrop-right' : ''}`} onClick={dismiss}>
    <Surface ref={ref as never} className={['sheet', wide && 'sheet-wide', right && 'sheet-right', className].filter(Boolean).join(' ')} role="dialog" aria-modal="true"
      aria-labelledby={titleId} tabIndex={-1} onClick={e => e.stopPropagation()} onSubmit={onSubmit as never}>
      <header className="sheet-head">
        {leading && <span className="sheet-leading">{leading}</span>}
        <div className="sheet-title"><h2 id={titleId}>{title}</h2>{subtitle && <p className="sheet-subtitle">{subtitle}</p>}</div>
        <button type="button" className="icon-btn" aria-label="Schließen" onClick={requestClose}><Icon name="close" /></button>
      </header>
      <div className="sheet-body">{children}</div>
      {(actions || error || prompt || note) && <footer className="sheet-foot">
        {prompt ?? <>{error && <p className="sheet-error" role="alert">{error}</p>}{note && <span className="sheet-note">{note}</span>}{actions}</>}
      </footer>}
    </Surface>
  </div>;
}

// The close guard of an edit dialog, for Sheet and dialogs of their own: requestClose (✕, Abbrechen) asks first when
// dirty, dismiss (Escape, backdrop) also answers an open question with "Weiter bearbeiten"; prompt is the question to
// show in place of the dialog's footer actions, null when none is open. While open and dirty it also answers
// confirmDiscard: a navigation from outside the dialog (the ⌘K palette) runs only after "Verwerfen".
const dirtyGuards: ((then: () => void) => void)[] = [];
export function confirmDiscard(then: () => void) {
  const guard = dirtyGuards[dirtyGuards.length - 1];
  if (guard) guard(then); else then();
}

export function useDiscardGuard(open: boolean, dirty: boolean, onClose: () => void) {
  const [confirming, setConfirming] = useState(false);
  const after = useRef<(() => void) | null>(null);
  const requestClose = () => { after.current = null; if (dirty) setConfirming(true); else onClose(); };
  const keepEditing = () => { after.current = null; setConfirming(false); };
  const close = useRef(requestClose);
  close.current = confirming ? keepEditing : requestClose;
  useEffect(() => {
    if (!open || !dirty) { after.current = null; setConfirming(false); return; }
    const guard = (then: () => void) => { after.current = then; setConfirming(true); };
    dirtyGuards.push(guard);
    return () => { dirtyGuards.splice(dirtyGuards.indexOf(guard), 1); };
  }, [open, dirty]);
  useEffect(() => {
    if (!open) return;
    // Escape closes only the topmost layer: like Popover, consume it in the window capture phase so AppShell's
    // document handler does not also close the overlay sidebar or phone drawer underneath.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.cmdk')) { e.stopPropagation(); close.current(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);
  const discard = () => { const then = after.current; after.current = null; setConfirming(false); onClose(); then?.(); };
  const prompt = confirming ? <div className="sheet-discard" role="alert"><strong>Änderungen verwerfen?</strong><span>Was du geändert hast, ist noch nicht gespeichert.</span>
    <span className="sheet-discard-actions"><Button variant="ghost" autoFocus onClick={keepEditing}>Weiter bearbeiten</Button>
      <Button variant="danger" onClick={discard}>Verwerfen</Button></span></div> : null;
  return { requestClose, dismiss: () => close.current(), prompt };
}
