import { useEffect, useMemo, useRef, useState } from 'react';
import { SCOPE_LABELS, isQuestion, paletteView, type CustomerHit, type PaletteAccess, type PaletteAction, type PalettePage, type PaletteRecords, type PaletteScope } from './commandPaletteModel';
import type { PaletteSource } from './commandSearch';
import Button from './ui/Button';
import CommandPalette, { type CommandRow } from './ui/CommandPalette';
import EmptyState from './ui/EmptyState';
import Icon from './ui/Icon';
import StatusBadge from './ui/StatusBadge';

// The admin's ⌘K palette: pages, commands and records of the role (commandPaletteModel.ts) in the generic palette.
// Records are read when it opens (commandSearch.ts); customers are searched on the server as you type. The Wissen scope
// and the answer card are in place but "Noch nicht aktiv": nothing is sent to a model, ⌘↵ only opens the agent panel.
export const KNOWLEDGE_INACTIVE_TEXT = 'Die Wissenssuche wird gerade angebunden. Dann antwortet sie hier mit Quellen aus deinen Belegen, Rechtstexten und dem Sortiment. Bis dahin verlässt keine Frage das System.';

const CUSTOMER_DELAY_MS = 300;

export default function AdminCommandPalette({ open, onClose, access, pages, source, tenantName, onAction, onAsk }: {
  open: boolean; onClose: () => void; access: PaletteAccess; pages: readonly PalettePage[]; source?: PaletteSource; tenantName: string;
  onAction: (action: Exclude<PaletteAction, { kind: 'ask' }>) => void; onAsk?: (question: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<PaletteScope>('all');
  const [records, setRecords] = useState<PaletteRecords>({});
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState<string[]>([]);
  const [customers, setCustomers] = useState<{ query: string; hits: CustomerHit[] }>({ query: '', hits: [] });

  const latestSource = useRef(source);
  latestSource.current = source;

  // A fresh palette on every open (v2): reset while rendering the open, so its first frame never shows the old query
  // and keys typed right after ⌘K do not land behind it.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) { setQuery(''); setScope('all'); setFailed([]); setCustomers({ query: '', hits: [] }); }
  }

  // The records as they are now, read on every open.
  useEffect(() => {
    if (!open) return;
    const current = latestSource.current;
    if (!current) return;
    let live = true;
    setLoading(true);
    current.loadRecords().then(r => { if (live) { setRecords(r.records); setFailed(r.failed); } }, () => { if (live) setFailed(['Datensätze']); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [open]);

  const q = query.trim();
  const wantsCustomers = open && !!source?.searchCustomers && q.length >= 2 && !isQuestion(q) && (scope === 'all' || scope === 'customers');
  useEffect(() => {
    const searchCustomers = latestSource.current?.searchCustomers;
    if (!wantsCustomers || !searchCustomers) return;
    let live = true;
    const timer = setTimeout(() => {
      searchCustomers(q).then(hits => { if (live) setCustomers({ query: q, hits }); }, () => { if (live) setCustomers({ query: q, hits: [] }); });
    }, CUSTOMER_DELAY_MS);
    return () => { live = false; clearTimeout(timer); };
  }, [wantsCustomers, q]);

  const view = useMemo(() => paletteView({ query, scope, access, pages,
    records: { ...records, customers: wantsCustomers && customers.query === q ? customers.hits : [] } }), [query, scope, access, pages, records, customers, wantsCustomers, q]);
  const entries = new Map(view.sections.flatMap(s => s.entries).map(e => [e.key, e]));
  const choose = (row: CommandRow) => {
    const action = entries.get(row.key)?.action;
    if (!action) return;
    if (action.kind === 'ask') { setQuery(action.question); setScope('knowledge'); return; }
    onClose();
    onAction(action);
  };
  // Without an agent on this page (the boards) the answer card has no hand-over and ⌘↵ does nothing.
  const ask = onAsk ? (question: string) => { onClose(); onAsk(question); } : undefined;
  const note = `Suche nur in ${tenantName}-Daten`;
  return <CommandPalette open={open} onClose={onClose} query={query} onQueryChange={setQuery} question={view.question}
    scopes={view.scopes.map(id => ({ id, label: SCOPE_LABELS[id], icon: id === 'knowledge' ? 'sparkles' as const : undefined }))}
    scope={view.scopes.includes(scope) ? scope : 'all'} onScopeChange={id => setScope(id as PaletteScope)}
    groups={view.sections.map(s => ({ label: s.label, rows: s.entries.map(e => ({ key: e.key, icon: e.icon, title: e.title, meta: e.meta, disabled: !e.action })) }))}
    onChoose={choose} onAsk={ask} note={note}
    answer={view.answer && <KnowledgeAnswer tenantName={tenantName} onAsk={ask && (() => ask(q))} />}
    status={q && loading ? 'Datensätze werden geladen …' : failed.length ? `${failed.join(', ')} konnten nicht durchsucht werden.` : null}
    empty={view.empty && <EmptyState icon="search" title="Nichts gefunden">Versuch einen anderen Begriff oder frag den Agenten.</EmptyState>} />;
}

// v2's answer card "Antwort aus deinen Unternehmensdaten", without an answer until the knowledge search is switched on.
export function KnowledgeAnswer({ tenantName, onAsk }: { tenantName: string; onAsk?: () => void }) {
  return <section className="cmd-answer" aria-label="Antwort aus deinen Unternehmensdaten">
    <div className="cmd-answer-head"><Icon name="sparkles" size={14} /><strong>Antwort aus deinen Unternehmensdaten</strong><StatusBadge tone="neutral" dot>Noch nicht aktiv</StatusBadge></div>
    <p className="cmd-answer-text">{KNOWLEDGE_INACTIVE_TEXT}</p>
    <div className="cmd-answer-foot">
      {onAsk && <Button variant="secondary" size="sm" icon="chat" onClick={onAsk}>Im Agent weiterfragen<kbd className="kbd">⌘↵</kbd></Button>}
      <span className="cmd-answer-note">Nur Daten von {tenantName}</span>
    </div>
  </section>;
}
