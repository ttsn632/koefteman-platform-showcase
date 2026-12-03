import type { ReactNode } from 'react';

// An inline message in the flow of the page. "danger" is announced at once (role=alert), the others politely.
export type NoticeTone = 'info' | 'ok' | 'warn' | 'danger';

export default function Notice({ tone = 'info', title, children, action, className = '' }:
  { tone?: NoticeTone; title?: ReactNode; children?: ReactNode; action?: ReactNode; className?: string }) {
  return <div className={`notice notice-${tone} ${className}`.trim()} role={tone === 'danger' ? 'alert' : 'status'}>
    <div className="notice-body">{title && <strong>{title}</strong>}{title && children ? ' ' : null}{children}</div>
    {action && <div className="notice-action">{action}</div>}
  </div>;
}
