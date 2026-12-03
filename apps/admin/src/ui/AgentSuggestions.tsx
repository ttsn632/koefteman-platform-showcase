import type { ReactNode } from 'react';
import { suggestionsTitle, type AgentSuggestion } from '../agentModel';
import Button from './Button';
import Icon from './Icon';

// Suggestions of the agent inside a table (UX v2, Sortiment): the bar above the table ("Agent schlägt 4 Änderungen
// vor · Alle verwerfen · Alle übernehmen"), the row with the accent edge, the old value struck through and the new one
// in the accent, the reason under the name, and ✓ / ✗ per row. Nothing shows while there are no suggestions.
export function SuggestionBar({ count, reason, onAcceptAll, onRejectAll }:
  { count: number; reason?: string; onAcceptAll?: () => void; onRejectAll?: () => void }) {
  if (count <= 0) return null;
  return <div className="sug-bar" role="status">
    <Icon name="sparkles" size={16} />
    <div className="agent-grow"><b>{suggestionsTitle(count)}</b>{reason && <span className="sug-bar-reason"> · {reason}</span>}</div>
    <Button variant="ghost" size="sm" disabled={!onRejectAll} onClick={onRejectAll}>Alle verwerfen</Button>
    <Button size="sm" icon="check" disabled={!onAcceptAll} onClick={onAcceptAll}>Alle übernehmen</Button>
  </div>;
}

export function SuggestedChange({ from, to }: { from: string; to: string }) {
  return <span className="sug-change"><s className="sug-old"><span className="sr-only">bisher </span>{from}</s> <span className="sug-new"><span className="sr-only">neu </span>{to}</span></span>;
}

export function SuggestionReason({ children }: { children: ReactNode }) {
  return <span className="sug-why"><Icon name="sparkles" size={12} />{children}</span>;
}

export function SuggestionActions({ onAccept, onReject }: { onAccept?: () => void; onReject?: () => void }) {
  return <div className="sug-acts">
    <button type="button" className="sug-yes" aria-label="Vorschlag übernehmen" title="Übernehmen" disabled={!onAccept} onClick={onAccept}><Icon name="check" size={16} /></button>
    <button type="button" className="sug-no" aria-label="Vorschlag verwerfen" title="Verwerfen" disabled={!onReject} onClick={onReject}><Icon name="close" size={16} /></button>
  </div>;
}

// A table row carrying a suggestion: the page's cells, then the ✓ / ✗ cell in place of the row actions.
export function SuggestionRow({ suggestion, onAccept, onReject, children }:
  { suggestion: AgentSuggestion; onAccept?: () => void; onReject?: () => void; children: ReactNode }) {
  return <tr className="sug" data-suggestion={suggestion.id}>{children}<td className="w0"><SuggestionActions onAccept={onAccept} onReject={onReject} /></td></tr>;
}
