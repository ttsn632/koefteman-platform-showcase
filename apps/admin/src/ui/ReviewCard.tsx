import type { ReactNode } from 'react';
import Icon from './Icon';

// A case that waits for a decision (v2 review card, Empfehlungen and Prüfliste): the title with its status on the
// right, a muted line under it, the signals (why it waits) as chips, then a foot with the note field and the decision
// buttons (the primary one last).
export default function ReviewCard({ title, meta, status, signals = [], children, actions }:
  { title: ReactNode; meta?: ReactNode; status?: ReactNode; signals?: readonly ReactNode[]; children?: ReactNode; actions?: ReactNode }) {
  return <section className="review-card">
    <div className="review-card-body">
      <div className="review-card-head">
        <div className="review-card-text"><div className="review-card-title">{title}</div>{meta && <div className="review-card-meta">{meta}</div>}</div>
        {status}
      </div>
      {signals.length > 0 && <ul className="review-signals" aria-label="Prüfen">
        {signals.map((s, i) => <li key={i} className="review-signal"><Icon name="warn" size={14} />{s}</li>)}
      </ul>}
      {children}
    </div>
    {actions && <div className="review-card-foot">{actions}</div>}
  </section>;
}
