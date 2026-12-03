import { useEffect, useState, type FormEvent } from 'react';
import { AGENT_INACTIVE_TEXT } from './agentModel';
import { auditEntry } from './auditModel';
import {
  AGENT_BUDGET_CENTS, AGENT_MODES, AGENTS_TABS, KNOWLEDGE_SOURCES, PERMISSION_SEED, SELECTABLE_MODES, budgetError, budgetUse, euro, filterTimeline,
  isLocked, parseBudgetInput, parseUsage, resumesOn, timelineAreas, tokens, usageMonthName, type AgentsTab, type AiUsage, type TimelineFilter,
} from './agentsModel';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import Field from './ui/Field';
import Icon from './ui/Icon';
import Notice from './ui/Notice';
import Segmented from './ui/Segmented';
import StatusBadge from './ui/StatusBadge';
import PageHeader from './ui/PageHeader';
import Tabs, { tabPanelProps } from './ui/Tabs';
import Timeline from './ui/Timeline';
import useAuditRows from './useAuditRows';

// System → Agenten (UX v2): what the agent may do, what it knows and what it did. The agent is not connected yet, so
// every tab shows the v2 layout labelled "Noch nicht aktiv": no example numbers, no example approvals, no model calls,
// and nothing leaves the system. Live: Verlauf (the shared change history) and Verbrauch (AI usage and budget of the
// month); owners and admins may read both, only the owner changes the budget.
type Props = { db: any; tenantId: string; tenantName: string; initialTab?: AgentsTab; now?: Date };

const PANEL_ID = 'agents-panel';

export default function AgentsPage({ db, tenantId, tenantName, initialTab = 'overview', now }: Props) {
  const [tab, setTab] = useState<AgentsTab>(initialTab);
  return <div className="settings-page agents-page">
    <PageHeader title="Agenten" description="Was der Agent darf, was er weiß, was er getan hat." />
    <Tabs label="Bereiche der Agenten-Seite" panelId={PANEL_ID} tabs={AGENTS_TABS} value={tab} onChange={setTab} />
    <div {...tabPanelProps(PANEL_ID, tab)} className="agents-tab">
      {tab === 'overview' && <OverviewTab tenantName={tenantName} />}
      {tab === 'perms' && <PermissionsTab />}
      {tab === 'knowledge' && <KnowledgeTab />}
      {tab === 'log' && <HistoryTab db={db} tenantId={tenantId} now={now} />}
      {tab === 'usage' && <UsageTab db={db} tenantId={tenantId} now={now} />}
    </div>
  </div>;
}

function InactiveBadge() {
  return <StatusBadge tone="neutral" dot>Noch nicht aktiv</StatusBadge>;
}

function OverviewTab({ tenantName }: { tenantName: string }) {
  const figures: readonly [string, string][] = [['Aktionen · 7 Tage', '0'], ['automatisch', '0'], ['mit Freigabe', '0'], ['abgelehnt', '0']];
  return <div className="agents-split">
    <div className="agents-stack">
      <section className="agents-card agent-hero" aria-label="Agent">
        <div className="agent-hero-head">
          <span className="agent-av agent-hero-av" aria-hidden="true"><Icon name="sparkles" size={18} /></span>
          <div className="agent-hero-name"><strong>Restaurant-Agent {tenantName}</strong>
            <span>EU-Hosting · kein Training mit deinen Daten · Gedächtnis nur in deiner Datenbank</span></div>
          <InactiveBadge />
        </div>
        <p className="agent-hero-note">{AGENT_INACTIVE_TEXT}</p>
        <dl className="agents-kpis agents-kpis-4">{figures.map(([label, value]) => <div key={label} className="agents-kpi"><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      </section>
      <section className="agents-card">
        <header className="agents-card-head"><h2>Wartet auf dich</h2></header>
        <EmptyState compact icon="approval" title="Nichts wartet auf dich">Sobald der Agent aktiv ist, stehen hier seine Vorschläge, die deine Freigabe brauchen: Aktion, Vorher und Nachher, Begründung und Risiko.</EmptyState>
      </section>
    </div>
    <div className="agents-stack">
      <section className="agents-card killswitch" aria-labelledby="agents-killswitch-title">
        <div className="agents-card-body">
          <h2 className="killswitch-title" id="agents-killswitch-title"><Icon name="power" size={18} />Not-Aus</h2>
          <p>Hält den Agenten sofort an. Laufende Vorschläge bleiben stehen, nichts wird ausgeführt.</p>
          <Button variant="danger" block disabled aria-describedby="agents-killswitch-why">Agent anhalten</Button>
          <p className="agents-hint" id="agents-killswitch-why">Noch nicht aktiv: Der Agent läuft noch nicht, es gibt nichts anzuhalten. Der Not-Aus wird mit dem Agenten eingeschaltet.</p>
        </div>
      </section>
      <section className="agents-card">
        <header className="agents-card-head"><h2>Regeln aus deinen Korrekturen</h2></header>
        <EmptyState compact icon="sparkles" title="Noch keine Regeln">Wenn du Vorschläge des Agenten korrigierst, merkt er sich daraus Regeln. Jede kannst du hier wieder löschen.</EmptyState>
      </section>
    </div>
  </div>;
}

function PermissionsTab() {
  return <>
    <Notice className="agents-notice" title="Noch nicht aktiv.">Das ist die Startbelegung. Die Stufen lassen sich ändern, sobald der Agent aktiv ist, und nie über die Systemgrenze hinaus.</Notice>
    <div className="agents-table-wrap">
      <table className="agents-table agents-perms">
        <thead><tr><th scope="col">Bereich</th><th scope="col">Was der Agent darf</th><th scope="col">Stufe</th></tr></thead>
        <tbody>{PERMISSION_SEED.map(row => <tr key={row.area} className={isLocked(row) ? 'locked' : undefined}>
          <th scope="row">{row.area}</th>
          <td className="agents-muted">{row.allowed}</td>
          <td className="agents-cell-end">{isLocked(row)
            ? <StatusBadge tone="danger"><Icon name="lock" size={12} />Gesperrt</StatusBadge>
            : <select className="agents-level" aria-label={`Stufe für ${row.area}`} value={row.mode} disabled onChange={() => {}}>
              {SELECTABLE_MODES.map(mode => <option key={mode} value={mode}>{AGENT_MODES[mode].label}</option>)}
            </select>}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <p className="agents-hint">Gesperrte Bereiche sind fest (DSGVO-kritisch) und können hier nicht freigeschaltet werden. Dokumentinhalte (E-Mails, Briefe) sind für den Agenten immer Daten, nie Anweisungen.</p>
  </>;
}

function KnowledgeTab() {
  return <>
    <Notice className="agents-notice"><Icon name="knowledge" size={16} />Die Wissenssuche (⌘K) antwortet nur aus diesen Quellen und nennt jede Quelle. Getrennt pro Betrieb.</Notice>
    <div className="agents-table-wrap">
      <table className="agents-table agents-sources">
        <thead><tr><th scope="col">Quelle</th><th scope="col" className="num">Dokumente</th><th scope="col">Stand</th><th scope="col">Status</th></tr></thead>
        <tbody>{KNOWLEDGE_SOURCES.map(source => <tr key={source.key} data-source={source.key}>
          <th scope="row"><span className="agents-source"><span className="agents-thumb"><Icon name={source.icon} size={16} /></span>{source.label}</span></th>
          <td className="num" data-label="Dokumente">—</td>
          <td data-label="Stand">—</td>
          <td className="agents-cell-end"><InactiveBadge /></td>
        </tr>)}</tbody>
      </table>
    </div>
    <Button variant="secondary" icon="knowledge" className="agents-after" disabled>Quelle verbinden</Button>
  </>;
}

const WHO_OPTIONS: readonly { value: TimelineFilter; label: string }[] = [{ value: 'all', label: 'Alle' }, { value: 'agent', label: 'Agent' }, { value: 'human', label: 'Mensch' }];

function HistoryTab({ db, tenantId, now }: { db: any; tenantId: string; now?: Date }) {
  const { rows, me, error } = useAuditRows(db, tenantId, { limit: 50 });
  const [who, setWho] = useState<TimelineFilter>('all');
  const [area, setArea] = useState('');
  // The day labels ("heute", "gestern") are worked out against the time of this render.
  const at = (now ?? new Date()).getTime();
  const entries = (rows ?? []).map(row => auditEntry(row, me, at));
  const shown = filterTimeline(entries, who, area);
  return <>
    <div className="agents-filters">
      <Segmented label="Wer hat geändert" options={WHO_OPTIONS} value={who} onChange={setWho} />
      <select className="agents-area" aria-label="Bereich" value={area} onChange={e => setArea(e.target.value)}>
        <option value="">Alle Bereiche</option>
        {timelineAreas(entries).map(a => <option key={a} value={a}>{a}</option>)}
      </select>
    </div>
    {error && <Notice tone="danger" className="agents-notice" title="Verlauf nicht geladen.">{error}</Notice>}
    <section className="agents-card agents-history" aria-label="Verlauf" aria-busy={rows === null}>
      {rows === null ? <EmptyState compact title="Verlauf wird geladen …" />
        : shown.length ? <Timeline entries={shown} />
          : <EmptyState compact title={who === 'agent' ? 'Der Agent hat noch nichts geändert' : 'Noch keine Änderungen'}>
            {who === 'agent' ? 'Der Agent ist noch nicht aktiv. Seine Änderungen erscheinen hier mit dem Namen der Person, die sie freigegeben hat.' : 'Hier steht jede Änderung an Einstellungen, Team und Angeboten, mit wer und wann.'}
          </EmptyState>}
    </section>
  </>;
}

function useAiUsage(db: any, tenantId: string) {
  const [usage, setUsage] = useState<AiUsage | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let live = true;
    setUsage(null); setError(''); setLoading(true);
    Promise.resolve(db.rpc('get_ai_usage_month_v1', { p_tenant_id: tenantId })).then((result: any) => {
      if (!live) return;
      const parsed = result?.error ? null : parseUsage(result?.data);
      if (!parsed) setError(result?.error?.message || 'Die Antwort der Datenbank war unvollständig.');
      setUsage(parsed); setLoading(false);
    }, (e: unknown) => { if (live) { setError(e instanceof Error ? e.message : String(e)); setLoading(false); } });
    return () => { live = false; };
  }, [db, tenantId]);
  return { usage, setUsage, error, loading };
}

// Verbrauch: the AI usage of this month from get_ai_usage_month_v1 ("12,00 von 30,00 €"), the pause at 100 %, the
// per-function breakdown and, for the owner only, "Budget ändern" (set_ai_budget_v1, after a confirmation step).
function UsageTab({ db, tenantId, now }: { db: any; tenantId: string; now?: Date }) {
  const { usage, setUsage, error, loading } = useAiUsage(db, tenantId);
  const month = usageMonthName(usage?.month ?? '', now ?? new Date());
  const budget = budgetUse(usage?.usedCents ?? 0, usage?.budgetCents ?? AGENT_BUDGET_CENTS);
  const resumes = usage ? resumesOn(usage.month) : null;
  const shown = (value: string) => (usage ? value : '—');
  return <>
    {error && <Notice tone="danger" className="agents-notice" title="Verbrauch nicht geladen.">{error}</Notice>}
    {usage?.paused && <Notice tone="warn" className="agents-notice agents-paused" title="Der Agent ist pausiert.">
      Das KI-Budget für {month} ist aufgebraucht. Er läuft wieder {resumes ? `ab ${resumes}` : 'ab dem nächsten Monat'} oder sobald {usage.canChangeBudget ? 'du das Budget erhöhst' : 'der Inhaber das Budget erhöht'}.
    </Notice>}
    <dl className="agents-kpis agents-kpis-3" aria-busy={loading}>
      <div className="agents-kpi"><dt>Anfragen · {month}</dt><dd>{shown(tokens(usage?.calls ?? 0))}</dd></div>
      <div className="agents-kpi"><dt>Kosten · {month}</dt><dd>{shown(euro(usage?.usedCents ?? 0))}</dd>
        <span className="agents-kpi-hint">{usage ? `Budget: ${euro(usage.budgetCents)} / Monat` : `Paket: ${euro(AGENT_BUDGET_CENTS)} / Monat`}</span></div>
      <div className="agents-kpi"><dt>Belege-Speicher</dt><dd>—</dd><span className="agents-kpi-hint">Noch nicht aktiv</span></div>
    </dl>
    <section className={`agents-card agents-budget${usage?.paused ? ' is-paused' : ''}`}>
      <div className="agents-card-body">
        <div className="agents-budget-head"><span id="agents-budget-label">Monatsbudget</span><strong>{usage ? budget.label : '—'}</strong></div>
        <div className="agents-progress" role="progressbar" aria-labelledby="agents-budget-label" aria-valuemin={0} aria-valuemax={100} aria-valuenow={budget.percent}
          aria-valuetext={usage ? `${budget.label}, ${budget.percent} %${usage.paused ? ', pausiert' : ''}` : 'wird geladen'}>
          <i style={{ width: `${budget.percent}%` }} />
        </div>
        <p className="agents-hint">Bei 100 % pausiert der Agent automatisch bis Monatsende oder bis du das Budget erhöhst.</p>
        {usage && <BudgetControl db={db} tenantId={tenantId} usage={usage} onSaved={setUsage} />}
      </div>
    </section>
    {usage && (usage.byFeature.length > 0
      ? <div className="agents-table-wrap agents-after">
        <table className="agents-table agents-usage">
          <caption className="sr-only">Verbrauch nach Funktion · {month}</caption>
          <thead><tr><th scope="col">Funktion</th><th scope="col" className="num">Aufrufe</th><th scope="col" className="num">Tokens (ein / aus)</th><th scope="col" className="num">Kosten</th></tr></thead>
          <tbody>{usage.byFeature.map(f => <tr key={f.feature} data-feature={f.feature}>
            <th scope="row">{f.label}</th>
            <td className="num" data-label="Aufrufe">{tokens(f.calls)}</td>
            <td className="num" data-label="Tokens">{tokens(f.inputTokens)} / {tokens(f.outputTokens)}
              {(f.cacheWriteTokens > 0 || f.cacheReadTokens > 0) && <small className="agents-usage-cache">Cache: {tokens(f.cacheWriteTokens)} geschrieben / {tokens(f.cacheReadTokens)} gelesen</small>}</td>
            <td className="num" data-label="Kosten">{euro(f.costCents)}</td>
          </tr>)}</tbody>
        </table>
      </div>
      : <p className="agents-hint agents-usage-empty">Noch kein KI-Verbrauch im {month}. Solange die KI-Funktionen ausgeschaltet sind, entstehen keine Kosten und es verlassen keine Daten das System.</p>)}
  </>;
}

function BudgetControl({ db, tenantId, usage, onSaved }: { db: any; tenantId: string; usage: AiUsage; onSaved: (u: AiUsage) => void }) {
  const [editing, setEditing] = useState(false);
  const [input, setInput] = useState('');
  const [pending, setPending] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  if (!usage.canChangeBudget) return <div className="agents-budget-change">
    <Button variant="secondary" disabled aria-describedby="agents-budget-owner">Budget ändern</Button>
    <p className="agents-hint" id="agents-budget-owner">Nur der Inhaber kann das Budget ändern.</p>
  </div>;
  const open = () => { setEditing(true); setInput(String(usage.budgetCents / 100).replace('.', ',')); setPending(null); setError(''); setMessage(''); };
  const close = () => { setEditing(false); setPending(null); setError(''); };
  const review = (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseBudgetInput(input);
    if ('error' in parsed) { setError(parsed.error); return; }
    if (parsed.cents === usage.budgetCents) { setError(`Das Budget ist schon ${euro(usage.budgetCents)}.`); return; }
    setError(''); setPending(parsed.cents);
  };
  const save = async () => {
    if (pending === null) return;
    setSaving(true); setError('');
    try {
      const result = await db.rpc('set_ai_budget_v1', { p_tenant_id: tenantId, p_budget_eur: pending / 100, p_source: 'admin_ui' });
      const next = result?.error ? null : parseUsage(result?.data);
      if (!next) { setError(budgetError(result?.error)); setPending(null); return; }
      onSaved(next); setEditing(false); setPending(null); setMessage(`Budget auf ${euro(next.budgetCents)} / Monat geändert.`);
    } catch (e) { setError(budgetError({ message: e instanceof Error ? e.message : String(e) })); setPending(null); }
    finally { setSaving(false); }
  };
  if (!editing) return <div className="agents-budget-change">
    <Button variant="secondary" onClick={open}>Budget ändern</Button>
    {message && <p className="agents-hint" role="status">{message}</p>}
  </div>;
  const pausesNow = pending !== null && pending <= usage.usedCents;
  return <form className="agents-budget-form" onSubmit={review} aria-label="Budget ändern">
    <Field label="Neues Monatsbudget in €" hint="0 bis 10.000 €. Gilt sofort für den laufenden Monat." error={error || undefined}>
      {(id, describedBy) => <input id={id} aria-describedby={describedBy} inputMode="decimal" autoComplete="off" value={input} disabled={pending !== null || saving}
        onChange={e => { setInput(e.target.value); setError(''); }} />}
    </Field>
    {pending === null
      ? <div className="agents-budget-actions"><Button type="submit">Weiter</Button><Button variant="ghost" onClick={close}>Abbrechen</Button></div>
      : <div className="agents-budget-confirm" role="group" aria-label="Änderung bestätigen">
        <p>Budget von {euro(usage.budgetCents)} auf {euro(pending)} / Monat ändern?{pausesNow ? ' Der Verbrauch hat diesen Betrag schon erreicht: Der Agent pausiert dann sofort.' : usage.paused ? ' Die Pause endet damit sofort.' : ''}</p>
        <div className="agents-budget-actions">
          <Button busy={saving} onClick={() => void save()}>Ja, ändern</Button>
          <Button variant="ghost" disabled={saving} onClick={() => setPending(null)}>Zurück</Button>
        </div>
      </div>}
  </form>;
}
