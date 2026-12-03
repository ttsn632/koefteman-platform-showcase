import type { KeyboardEvent } from 'react';
import Icon, { type IconName } from './Icon';

// One choice out of a few (filters, theme). A radio group: arrow keys move the choice, only the chosen option is a
// tab stop. With iconOnly the labels stay the accessible names and tooltips. A count is shown beside the label (red with
// alert, e.g. a list with something waiting).
export type SegmentOption<T extends string> = { value: T; label: string; icon?: IconName; count?: number; alert?: boolean };

export default function Segmented<T extends string>({ label, options, value, onChange, iconOnly = false, className = '' }:
  { label: string; options: readonly SegmentOption<T>[]; value: T; onChange: (value: T) => void; iconOnly?: boolean; className?: string }) {
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const index = options.findIndex(o => o.value === value);
    const next = options[(index + step + options.length) % options.length];
    onChange(next.value);
    (e.currentTarget.querySelector(`[data-value="${next.value}"]`) as HTMLButtonElement | null)?.focus();
  }
  return <div className={`segmented${iconOnly ? ' segmented-icons' : ''} ${className}`.trim()} role="radiogroup" aria-label={label} onKeyDown={onKeyDown}>
    {options.map(o => <button key={o.value} type="button" role="radio" data-value={o.value} aria-checked={o.value === value} tabIndex={o.value === value ? 0 : -1}
      aria-label={iconOnly ? o.label : undefined} title={iconOnly ? o.label : undefined} onClick={() => onChange(o.value)}>
      {o.icon && <Icon name={o.icon} size={18} />}{!iconOnly && <span>{o.label}</span>}{o.count != null && <span className={`segmented-count${o.alert ? ' alert' : ''}`}>{o.count}</span>}
    </button>)}
  </div>;
}
