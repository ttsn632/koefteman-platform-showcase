import Icon, { type IconName } from './Icon';

// The section list of a page with many settings (v2 Einstellungen): a column of icon + label buttons left of the
// content, the chosen one marked with aria-current; under 900 px a row that scrolls sideways above the content.
export type SubNavItem<T extends string> = { id: T; label: string; icon: IconName };

export default function SubNav<T extends string>({ label, items, value, onChange }:
  { label: string; items: readonly SubNavItem<T>[]; value: T; onChange: (value: T) => void }) {
  return <nav className="subnav" aria-label={label}>
    {items.map(item => <button key={item.id} type="button" className="subnav-item" aria-current={item.id === value ? 'page' : undefined} onClick={() => onChange(item.id)}>
      <Icon name={item.icon} />{item.label}
    </button>)}
  </nav>;
}
