import type { HTMLAttributes, ReactNode } from 'react';

// A white surface for one topic: optional title, description and actions in the head, content below.
export default function Panel({ title, description, actions, children, className = '', ...rest }:
  { title?: ReactNode; description?: ReactNode; actions?: ReactNode; children?: ReactNode } & Omit<HTMLAttributes<HTMLElement>, 'title'>) {
  return <section className={`panel ${className}`.trim()} {...rest}>
    {(title || actions) && <header className="panel-head">
      <div>{title && <h2 className="panel-title">{title}</h2>}{description && <p className="panel-description">{description}</p>}</div>
      {actions && <div className="panel-actions">{actions}</div>}
    </header>}
    {children}
  </section>;
}
