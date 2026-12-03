import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import Icon, { type IconName } from './Icon';

// The ⌘K palette (UX v2 "Suchen oder fragen"): a glass dialog with the input, the scope pills, grouped rows and a
// keyboard footer; on phones a full-screen sheet. ↑/↓ move through the rows, ↵ opens one, ⌘↵ (Ctrl+↵) hands the
// query to the agent, Esc or ⌘K closes. The input is a combobox over the rows (aria-activedescendant), so focus stays
// in the field while choosing (a clicked row hands focus back to it). Pointer presses stop at the scrim, so a click in the
// palette never reaches the outside-tap handlers of a popover underneath (the Bestellannahme chip stays open). answer is the slot above the rows (the knowledge answer card).
export type CommandRow = { key: string; icon: IconName; title: string; meta?: string; disabled?: boolean };
export type CommandGroup = { label: string; rows: CommandRow[] };
export type CommandScope = { id: string; label: string; icon?: IconName };

export default function CommandPalette({ open, onClose, query, onQueryChange, scopes, scope, onScopeChange, groups, onChoose, onAsk, question = false,
  answer, empty, status, note }: {
  open: boolean; onClose: () => void; query: string; onQueryChange: (query: string) => void;
  scopes: CommandScope[]; scope: string; onScopeChange: (scope: string) => void; groups: CommandGroup[]; onChoose: (row: CommandRow) => void;
  onAsk?: (query: string) => void; question?: boolean; answer?: ReactNode; empty?: ReactNode; status?: ReactNode; note: ReactNode;
}) {
  const ids = useId();
  const input = useRef<HTMLInputElement>(null);
  const [active, setActive] = useState(0);
  const rows = groups.flatMap(g => g.rows).filter(r => !r.disabled);
  const current = rows[Math.min(active, rows.length - 1)];
  const optionId = (row: CommandRow) => `${ids}-${row.key.replace(/[^\w-]/g, '_')}`;
  const close = useRef(onClose);
  close.current = onClose;

  useEffect(() => { setActive(0); }, [query, scope, open]);
  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    input.current?.focus();
    // Esc and ⌘K belong to the palette while it is open: consumed in the capture phase, so the shell does not also
    // close the phone drawer underneath or reopen the palette.
    const onKey = (e: globalThis.KeyboardEvent) => {
      const toggle = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k';
      if (e.key !== 'Escape' && !toggle) return;
      e.preventDefault(); e.stopPropagation(); close.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      const focused = document.activeElement;
      if (!focused || focused === document.body || focused.closest('.cmdk')) opener?.focus?.();
    };
  }, [open]);
  useEffect(() => {
    if (open && current) document.getElementById(optionId(current))?.scrollIntoView?.({ block: 'nearest' });
  }, [open, current?.key]);
  if (!open) return null;

  const move = (by: number) => { if (rows.length) setActive(Math.max(0, Math.min(rows.length - 1, Math.min(active, rows.length - 1) + by))); };
  const onInputKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); move(e.key === 'ArrowDown' ? 1 : -1); return; }
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (e.metaKey || e.ctrlKey) { if (query.trim() && onAsk) onAsk(query.trim()); return; }
    if (current) onChoose(current);
  };
  const listId = `${ids}-list`;
  return <div className="cmdk-scrim" onClick={onClose} onPointerDown={e => e.stopPropagation()}>
    <div className="cmdk" role="dialog" aria-modal="true" aria-label="Suchen oder fragen" onClick={e => e.stopPropagation()}>
      <div className="cmd-in">
        <Icon name={question ? 'sparkles' : 'search'} size={18} />
        <input ref={input} type="text" role="combobox" aria-label="Suchbegriff oder Frage" aria-expanded="true" aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={current ? optionId(current) : undefined} placeholder="Suchen oder eine Frage stellen …" autoComplete="off" spellCheck={false}
          enterKeyHint="search" value={query} onChange={e => onQueryChange(e.target.value)} onKeyDown={onInputKey} />
        <button type="button" className="cmd-esc" aria-label="Schließen" onClick={onClose}><kbd className="kbd">esc</kbd><span className="cmd-cancel">Abbrechen</span></button>
      </div>
      {scopes.length > 1 && <div className="cmd-scope" role="group" aria-label="Bereich">
        {scopes.map(s => <button key={s.id} type="button" aria-pressed={s.id === scope} onClick={() => { onScopeChange(s.id); input.current?.focus(); }}>
          {s.icon && <Icon name={s.icon} size={12} />}{s.label}</button>)}
      </div>}
      <div className="cmd-b">
        {answer}
        <div id={listId} role="listbox" aria-label="Treffer">
          {groups.map((g, n) => <div className="cmd-g" key={g.label} role="group" aria-labelledby={`${ids}-g${n}`}>
            <div className="cmd-gh" id={`${ids}-g${n}`}>{g.label}</div>
            {g.rows.map(row => {
              const selected = row.key === current?.key;
              return <div key={row.key} id={optionId(row)} role="option" aria-selected={selected} aria-disabled={row.disabled || undefined}
                className={`cmd-i${selected ? ' hl' : ''}`} onMouseMove={() => { if (!row.disabled && !selected) setActive(rows.indexOf(row)); }}
                onClick={() => { if (!row.disabled) { input.current?.focus(); onChoose(row); } }}>
                <Icon name={row.icon} size={16} /><span className="cmd-t">{row.title}</span>{row.meta && <span className="cmd-s">{row.meta}</span>}
                <span className="cmd-enter"><Icon name="enter" size={14} /></span>
              </div>;
            })}
          </div>)}
        </div>
        {status && <p className="cmd-status" role="status">{status}</p>}
        {empty}
      </div>
      <div className="cmd-f">
        <span><kbd className="kbd">↑</kbd><kbd className="kbd">↓</kbd> wählen</span>
        <span><kbd className="kbd">↵</kbd> öffnen</span>
        <span><kbd className="kbd">⌘</kbd><kbd className="kbd">↵</kbd> an Agent</span>
        <span className="cmd-note"><Icon name="lock" size={12} />{note}</span>
      </div>
    </div>
  </div>;
}
