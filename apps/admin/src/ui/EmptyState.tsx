import type { ReactNode } from 'react';
import Icon, { type IconName } from './Icon';

// Shown where a list or board has nothing yet: what is missing and, if there is one, the next step. v2 look: a
// 40 px icon tile in the accent, the title 14/600, the text and the button; no box around it.
export default function EmptyState({ title, children, action, icon, compact = false }:
  { title: ReactNode; children?: ReactNode; action?: ReactNode; icon?: IconName; compact?: boolean }) {
  return <div className={`empty-state${compact ? ' empty-state-compact' : ''}`}>
    {icon && <span className="empty-state-icon" aria-hidden="true"><Icon name={icon} size={20} /></span>}
    <strong>{title}</strong>{children && <p>{children}</p>}{action}
  </div>;
}
