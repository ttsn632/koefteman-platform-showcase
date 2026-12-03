import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

// Underline tabs (v2): text tabs on a hairline, the chosen one with a 2 px accent line under it; an optional count
// sits next to the label. A tablist: arrow keys, Home and End move the choice, only the chosen tab is a tab stop.
// panelId names the element with role="tabpanel" that shows the chosen tab (tabPanelProps gives its attributes).
// On a narrow screen (a phone) the row scrolls sideways: the chosen tab is scrolled into view and each edge with tabs
// behind it fades out, so tabs further along (e.g. "Mediathek") are visibly there.
export type TabItem<T extends string> = { id: T; label: string; count?: number | null };

export const tabId = (panelId: string, id: string) => `${panelId}-tab-${id}`;
export const tabPanelProps = (panelId: string, value: string) => ({ id: panelId, role: 'tabpanel', 'aria-labelledby': tabId(panelId, value) });

// Room left before a tab scrolled into view, so the faded edge does not cover it (the fade is var(--space-8)).
export const TAB_EDGE = 32;

// The scroll position that shows a tab (offsetLeft/offsetWidth inside the row) whole, moving as little as possible.
export function tabScrollLeft(row: { scrollLeft: number; clientWidth: number; scrollWidth: number }, tab: { offsetLeft: number; offsetWidth: number }) {
  const max = Math.max(0, row.scrollWidth - row.clientWidth);
  let left = row.scrollLeft;
  if (tab.offsetLeft - TAB_EDGE < left) left = tab.offsetLeft - TAB_EDGE;
  else if (tab.offsetLeft + tab.offsetWidth + TAB_EDGE > left + row.clientWidth) left = tab.offsetLeft + tab.offsetWidth + TAB_EDGE - row.clientWidth;
  return Math.min(max, Math.max(0, left));
}

// Which edges of the row have tabs scrolled out of view behind them.
export function tabsMore(row: { scrollLeft: number; clientWidth: number; scrollWidth: number }) {
  return { start: row.scrollLeft > 1, end: row.scrollLeft + row.clientWidth < row.scrollWidth - 1 };
}

export default function Tabs<T extends string>({ label, tabs, value, onChange, panelId, className = '' }:
  { label: string; tabs: readonly TabItem<T>[]; value: T; onChange: (value: T) => void; panelId: string; className?: string }) {
  const row = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ start: false, end: false });
  const measure = () => { const el = row.current; if (el) setMore(m => { const n = tabsMore(el); return n.start === m.start && n.end === m.end ? m : n; }); };
  useLayoutEffect(() => {
    const el = row.current, tab = el?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (el && tab) el.scrollLeft = tabScrollLeft(el, tab);
  }, [value]);
  // After every render: counts arriving change the row's width.
  useLayoutEffect(measure);
  useEffect(() => {
    const el = row.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const index = tabs.findIndex(t => t.id === value);
    const next = e.key === 'ArrowRight' ? index + 1 : e.key === 'ArrowLeft' ? index - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? tabs.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    const tab = tabs[(next + tabs.length) % tabs.length];
    onChange(tab.id);
    (e.currentTarget.querySelector(`[data-value="${tab.id}"]`) as HTMLButtonElement | null)?.focus();
  }
  const classes = ['tabs', more.start && 'tabs-more-start', more.end && 'tabs-more-end', className].filter(Boolean).join(' ');
  return <div ref={row} className={classes} role="tablist" aria-label={label} onKeyDown={onKeyDown} onScroll={measure}>
    {tabs.map(t => <button key={t.id} type="button" role="tab" className="tab" id={tabId(panelId, t.id)} data-value={t.id} aria-controls={panelId}
      aria-selected={t.id === value} tabIndex={t.id === value ? 0 : -1} onClick={() => onChange(t.id)}>
      {t.label}{t.count != null && <span className="tab-count">{t.count}</span>}
    </button>)}
  </div>;
}
