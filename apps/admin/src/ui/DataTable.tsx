import { useEffect, useRef, type ReactNode } from 'react';
import Icon from './Icon';

// A table in a bordered card (v2): a toolbar row on top (search, filters, column choice), optional banner rows under
// it (a bulk bar, later the agent's suggestions), the scrolling table and a foot line with counts. The table itself is
// a plain <table className="tbl"> with these cell classes:
// - num: right-aligned with tabular figures (prices, amounts, stock).
// - w0: as narrow as its content (checkbox and actions columns).
// - Row actions in <div className="acts"> appear on hover and keyboard focus; on touch screens they always show.
// With "tbl-stack" the rows become cards on phones. Cells then stack, with these extra classes:
// - hide-m: hidden on phones.
// - m-inline: a short muted fact in one line with the others.
// - m-right: placed top right of the card.
export default function DataTable({ toolbar, banner, foot, children, className = '' }:
  { toolbar?: ReactNode; banner?: ReactNode; foot?: ReactNode; children: ReactNode; className?: string }) {
  return <div className={`tbl-wrap ${className}`.trim()}>
    {toolbar && <div className="tbl-tools">{toolbar}</div>}
    {banner}
    <div className="tbl-scroll">{children}</div>
    {foot && <div className="tbl-foot">{foot}</div>}
  </div>;
}

// The search field of a table toolbar: a magnifier in front, the placeholder doubles as the accessible name.
export function TableSearch({ value, onChange, placeholder }: { value: string; onChange: (value: string) => void; placeholder: string }) {
  return <label className="tbl-search"><Icon name="search" size={16} />
    <input type="search" value={value} placeholder={placeholder} aria-label={placeholder} onChange={e => onChange(e.target.value)} />
  </label>;
}

// The checkbox of a row or, with some (part of the rows chosen), the "choose all" box in the head.
export function RowCheck({ label, checked, some = false, onChange }: { label: string; checked: boolean; some?: boolean; onChange: (checked: boolean) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => { if (ref.current) ref.current.indeterminate = some && !checked; }, [some, checked]);
  return <label className="tbl-check"><input ref={ref} type="checkbox" aria-label={label} checked={checked} onChange={e => onChange(e.target.checked)} /></label>;
}
