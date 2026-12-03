import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { buttonClass, type ButtonSize, type ButtonVariant } from './Button';
import Icon, { type IconName } from './Icon';

// A floating panel anchored to its trigger. It is fixed to the viewport, so a scrolling table does not clip it, and
// opens below the trigger, or above when there is no room below, and stays inside the viewport sideways. A tap outside, Escape (focus back to the trigger),
// scrolling and resizing close it.
function usePopover() {
  const [open, setOpen] = useState(false);
  // Fixed and hidden until placed, so the first frame does not push the trigger's row apart while it is measured.
  const hidden: CSSProperties = { position: 'fixed', top: 0, right: 0, visibility: 'hidden' };
  const [style, setStyle] = useState<CSSProperties>(hidden);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = () => { setOpen(false); trigger.current?.focus(); };
  useLayoutEffect(() => {
    if (!open || !trigger.current) { setStyle(hidden); return; }
    const r = trigger.current.getBoundingClientRect();
    const height = panel.current?.offsetHeight ?? 0;
    const width = panel.current?.offsetWidth ?? 0;
    const below = r.bottom + 4 + height <= window.innerHeight || r.top < height + 4;
    // Aligned to the trigger's right edge; a trigger near the left edge (row cards on phones) aligns the menu's left
    // edge instead, always at least 8 px inside the viewport.
    const side = r.right - width >= 8 ? { right: Math.max(8, window.innerWidth - r.right) } : { left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)) };
    setStyle({ position: 'fixed', ...side, ...(below ? { top: r.bottom + 4 } : { bottom: window.innerHeight - r.top + 4 }) });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { const t = e.target as Node; if (!panel.current?.contains(t) && !trigger.current?.contains(t)) setOpen(false); };
    const onKey = (e: KeyboardEvent | globalThis.KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close(); } };
    const onMove = (e: Event) => { if (!panel.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  }, [open]);
  return { open, setOpen, style, trigger, panel, close };
}

type Trigger = { label: string; icon?: IconName; showLabel?: boolean; variant?: ButtonVariant; size?: ButtonSize; className?: string };
function TriggerButton({ label, icon, showLabel = false, variant = 'ghost', size = 'sm', className = '', popup, popover, controls }:
  Trigger & { popup: 'menu'; popover: ReturnType<typeof usePopover>; controls: string }) {
  return <button ref={popover.trigger} type="button" className={showLabel ? buttonClass({ variant, size }, className) : `icon-btn ${className}`.trim()}
    aria-label={showLabel ? undefined : label} title={showLabel ? undefined : label} aria-haspopup={popup} aria-expanded={popover.open}
    aria-controls={popover.open ? controls : undefined} onClick={() => popover.setOpen(o => !o)}>
    {icon && <Icon name={icon} size={size === 'sm' ? 14 : 16} />}{showLabel && label}
  </button>;
}

// A menu of actions behind a button, e.g. "Mehr" in a table row. An item with `checked` is a check item that keeps
// the menu open (e.g. which columns a table shows); the others close it and run their action. Arrow keys move
// between the items.
export type MenuItem = { label: string; onSelect: () => void; danger?: boolean; disabled?: boolean; title?: string; checked?: boolean } | 'separator';

export default function Menu({ items, icon = 'more', ...trigger }: Trigger & { items: readonly MenuItem[] }) {
  const popover = usePopover();
  const id = useId();
  useEffect(() => {
    if (popover.open && popover.style.visibility !== 'hidden') popover.panel.current?.querySelector<HTMLButtonElement>('.menu-item:not(:disabled)')?.focus();
  }, [popover.open, popover.style.visibility]);
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const enabled = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('.menu-item:not(:disabled)')];
    const index = enabled.indexOf(document.activeElement as HTMLButtonElement);
    enabled[(index + step + enabled.length) % enabled.length]?.focus();
  }
  return <>
    <TriggerButton {...trigger} icon={icon} popup="menu" popover={popover} controls={id} />
    {popover.open && <div ref={popover.panel} id={id} className="menu-pop" role="menu" aria-label={trigger.label} style={popover.style} onKeyDown={onKeyDown}>
      {items.map((item, i) => item === 'separator' ? <hr key={`sep-${i}`} className="menu-sep" /> :
        <button key={item.label} type="button" role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={item.checked}
          className={`menu-item${item.danger ? ' menu-item-danger' : ''}`} disabled={item.disabled} title={item.title}
          onClick={() => { if (item.checked === undefined) popover.close(); item.onSelect(); }}>
          {item.checked !== undefined && <span className="menu-check" aria-hidden="true">{item.checked && <Icon name="check" size={14} />}</span>}
          {item.label}
        </button>)}
    </div>}
  </>;
}
