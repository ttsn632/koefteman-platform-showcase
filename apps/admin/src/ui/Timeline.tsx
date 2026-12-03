import type { TimelineEntry } from '../auditModel';
import Icon from './Icon';

// The change history "Mensch oder Agent" (UX v2): an avatar per entry (initials for a person, sparkles for the agent, a
// gear for automatic entries),
// what happened, old → new where it is a value, who did it, and when; a line joins the entries.
export default function Timeline({ entries, label = 'Verlauf' }: { entries: TimelineEntry[]; label?: string }) {
  return <ul className="timeline" aria-label={label}>
    {entries.map(e => <li key={e.id} className={`timeline-item timeline-${e.who}`}>
      {e.who === 'agent'
        ? <span className="agent-av agent-av-sm" aria-hidden="true"><Icon name="sparkles" size={12} /></span>
        : e.who === 'system' ? <span className="avatar avatar-sm" aria-hidden="true"><Icon name="settings" size={12} /></span>
        : <span className="avatar avatar-sm" aria-hidden="true">{e.avatar}</span>}
      <div className="timeline-what">
        <b>{e.what}</b>{e.object && <> · {e.object}</>}
        {e.diffs.map(d => <div key={d.label} className="timeline-diff">{d.label}: <s className="sug-old">{d.from}</s>{' '}<Icon name="arrow" size={12} />{' '}<span className="sug-new">{d.to}</span></div>)}
        <div className="timeline-by">{e.by}</div>
      </div>
      <time>{e.at}</time>
    </li>)}
  </ul>;
}
