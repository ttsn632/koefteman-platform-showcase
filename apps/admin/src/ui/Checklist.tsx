import type { ReactNode } from 'react';
import Icon from './Icon';

// Steps towards a goal (e.g. going live), each done or open with what is missing and the way to fix it. Open steps
// are plain list entries with their action, not warnings: the list says what is left, the action leads there.
export type ChecklistEntry = { id: string; label: ReactNode; detail?: ReactNode; done: boolean; action?: ReactNode };

export default function Checklist({ items, label }: { items: ChecklistEntry[]; label: string }) {
  return <ul className="checklist" aria-label={label}>
    {items.map(item => <li key={item.id} className={`checklist-item${item.done ? ' done' : ''}`}>
      <span className="checklist-mark" aria-hidden="true">{item.done && <Icon name="check" size={14} />}</span>
      <span className="checklist-body">
        <span className="checklist-label">{item.label}<span className="sr-only">{item.done ? ' (erledigt)' : ' (offen)'}</span></span>
        {item.detail && <span className="checklist-detail">{item.detail}</span>}
      </span>
      {!item.done && item.action && <span className="checklist-action">{item.action}</span>}
    </li>)}
  </ul>;
}
