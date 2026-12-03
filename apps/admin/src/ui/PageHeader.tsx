import type { ReactNode, Ref } from 'react';
import { createPortal } from 'react-dom';
import Icon from './Icon';

// The head of a page (v2): title 20/600, a muted description, the page actions on the right (secondary first, the one
// primary action last). No eyebrow above the title. On phones the actions move under the text at full width.
// actionsRef hands the actions box to a part of the page that renders its own actions there (PageActions), e.g. the
// tab of Sortiment that owns "+ Produkt". back is the small link above the title of a detail page (v2 "‹ Integrationen").
export default function PageHeader({ title, description, actions, actionsRef, back }:
  { title: ReactNode; description?: ReactNode; actions?: ReactNode; actionsRef?: Ref<HTMLDivElement>; back?: { label: string; onClick: () => void } }) {
  return <header className="page-header">
    <div className="page-header-text">
      {back && <button type="button" className="page-header-back" onClick={back.onClick}><Icon name="back" size={14} />{back.label}</button>}
      <h1>{title}</h1>{description && <p>{description}</p>}
    </div>
    {(actions || actionsRef) && <div className="page-header-actions" ref={actionsRef}>{actions}</div>}
  </header>;
}

// Actions of a page part shown in the page head: slot is the head's actions box (null while it mounts, then nothing
// is shown); without a page head around it (slot undefined) the actions stay in place.
export function PageActions({ slot, children }: { slot?: HTMLElement | null; children: ReactNode }) {
  if (slot === undefined) return <div className="page-header-actions page-actions-inline">{children}</div>;
  return slot ? createPortal(children, slot) : null;
}
