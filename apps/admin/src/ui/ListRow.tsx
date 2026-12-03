import type { ReactNode } from 'react';

// One row of a list or table-like listing: leading visual, title with meta line, trailing status or actions. With
// onClick the whole row is one button (open the item); actions in `trailing` then sit outside that button.
export default function ListRow({ leading, title, meta, trailing, onClick, selected = false }:
  { leading?: ReactNode; title: ReactNode; meta?: ReactNode; trailing?: ReactNode; onClick?: () => void; selected?: boolean }) {
  const body = <>{leading && <span className="list-row-leading">{leading}</span>}
    <span className="list-row-body"><span className="list-row-title">{title}</span>{meta && <span className="list-row-meta">{meta}</span>}</span></>;
  return <div className={`list-row${selected ? ' selected' : ''}`}>
    {onClick ? <button type="button" className="list-row-main" aria-pressed={selected} onClick={onClick}>{body}</button> : <div className="list-row-main">{body}</div>}
    {trailing && <div className="list-row-trailing">{trailing}</div>}
  </div>;
}
