import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Icon, { type IconName } from './Icon';

// A button that opens a small panel next to it (the business switcher under the brand, the user menu above the
// sidebar foot). The panel is laid over the page at the button (fixed position, in a portal, so the sidebar's own
// overflow never cuts it off). A tap outside the button and panel, Escape (focus back on the button) or a choice
// inside (children get `close`) closes it.
export type PopoverPlacement = 'below' | 'above';
const GAP = 4;
const EDGE = 8;

export default function Popover({ className = '', buttonClassName = '', label, ariaLabel, title, panelLabel, panelClassName = '', placement = 'below', children }: {
  className?: string; buttonClassName?: string; label: ReactNode; ariaLabel?: string; title?: string; panelLabel: string; panelClassName?: string;
  placement?: PopoverPlacement; children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [style, setStyle] = useState<CSSProperties>({});
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const close = () => setOpen(false);
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = button.current?.getBoundingClientRect();
      if (!r) return;
      const width = panel.current?.offsetWidth ?? 0;
      const left = Math.max(EDGE, Math.min(r.left, window.innerWidth - width - EDGE));
      setStyle(placement === 'above' ? { left, bottom: window.innerHeight - r.top + GAP } : { left, top: r.bottom + GAP });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open, placement]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!button.current?.contains(target) && !panel.current?.contains(target)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.cmdk')) { e.stopPropagation(); setOpen(false); button.current?.focus(); } };
    document.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('pointerdown', onDown); window.removeEventListener('keydown', onKey, true); };
  }, [open]);
  return <div className={`popover ${className}`.trim()}>
    <button ref={button} type="button" className={buttonClassName} aria-expanded={open} aria-controls={open ? panelId : undefined} aria-label={ariaLabel} title={title}
      onClick={() => setOpen(o => !o)}>{label}</button>
    {open && createPortal(<div ref={panel} id={panelId} className={`popover-panel ${panelClassName}`.trim()} role="region" aria-label={panelLabel} style={style}>
      {children(close)}
    </div>, document.body)}
  </div>;
}

// One line of a popover menu: an icon, the label and, at the end, an optional mark (the chosen business) or shortcut.
export function MenuItem({ icon, lead, end, danger = false, current = false, onClick, children }: {
  icon?: IconName; lead?: ReactNode; end?: ReactNode; danger?: boolean; current?: boolean; onClick: () => void; children: ReactNode;
}) {
  return <button type="button" className={`menu-item${danger ? ' menu-item-danger' : ''}`} aria-current={current || undefined} onClick={onClick}>
    {icon && <Icon name={icon} size={16} />}{lead}<span className="menu-item-label">{children}</span>{end}
  </button>;
}
