import { useEffect, useState } from 'react';
import { supabase } from './main';
import {
  MAX_HITS, MAX_RULES, loadAbuseProtection, ruleProblem, rulesToSave, saveAbuseProtection, windowChoices, windowLabel,
  type AbuseProtectionState, type OrderLimitRule,
} from './abuseProtectionModel';

// Abuse protection of the shop's orders: the limits per client address, how many order attempts they refused and
// how many unpaid online orders expired. Same audited RPCs an API client or AI agent would call
// (get_/set_abuse_protection_v1). Owners and admins only; other roles do not see this section.
export default function AbuseProtectionSettings({ tenantId }: { tenantId: string }) {
  const db = supabase as any;
  const [state, setState] = useState<AbuseProtectionState | null>(null);
  const [rules, setRules] = useState<OrderLimitRule[]>([]);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');

  function apply(next: AbuseProtectionState) { setState(next); setRules(next.rules); }
  useEffect(() => { setState(null); void loadAbuseProtection(db, tenantId).then(next => { if (next) apply(next); }); }, [tenantId]);

  async function save(list: OrderLimitRule[] | null) {
    const problem = list && ruleProblem(list);
    if (problem) { setMessage(problem); return; }
    setSaving(true); setMessage('');
    try { apply(await saveAbuseProtection(db, tenantId, list)); setMessage(list ? 'Eigene Grenzen gespeichert.' : 'Plattform-Standard wiederhergestellt.'); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Speichern fehlgeschlagen.'); }
    finally { setSaving(false); }
  }

  if (!state) return null;
  const edit = (index: number, patch: Partial<OrderLimitRule>) => setRules(rules.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  const add = () => {
    const used = new Set(rules.map(r => r.windowSeconds));
    setRules([...rules, { subject: 'ip', maxHits: 10, windowSeconds: windowChoices(600).find(w => !used.has(w)) ?? 86400 }]);
  };
  const pending = rulesToSave(state, rules);
  const defaults = state.defaults.map(r => `${r.maxHits} in ${windowLabel(r.windowSeconds)}`).join(', ');
  const locked = !state.canEdit || saving;
  return <section className="settings-card"><h2>Schutz vor Missbrauch</h2>
    <p>Der Shop bremst Bestellungen, die in kurzer Zeit massenhaft vom selben Anschluss (IP-Adresse) kommen.
      So lassen sich keine Fake-Bestellungen in großer Zahl anlegen. Stammkunden mit normalen Bestellungen merken davon nichts.
      Wer gebremst wird, sieht einen neutralen Hinweis und kann es nach Ablauf des Zeitraums erneut versuchen.</p>
    <p>{state.custom ? 'Dein Betrieb nutzt eigene Grenzen.' : 'Dein Betrieb nutzt den Plattform-Standard.'}</p>
    <div className="limit-subject"><h3>Pro Anschluss (IP-Adresse)</h3>
      {rules.length ? rules.map((r, index) => <div className="limit-rule" key={index}>
        <label>Höchstens<input type="number" min={1} max={MAX_HITS} value={r.maxHits} disabled={locked}
          onChange={e => edit(index, { maxHits: Number(e.target.value) })} /></label>
        <label>Bestellungen in<select value={r.windowSeconds} disabled={locked} onChange={e => edit(index, { windowSeconds: Number(e.target.value) })}>
          {windowChoices(r.windowSeconds).map(w => <option key={w} value={w}>{windowLabel(w)}</option>)}</select></label>
        {state.canEdit && <button type="button" className="secondary" disabled={locked} onClick={() => setRules(rules.filter((_, i) => i !== index))}>Entfernen</button>}
      </div>) : <p>Keine eigene Grenze. Nach dem Speichern gilt der Plattform-Standard{defaults ? ` (${defaults})` : ''}.</p>}
      {state.canEdit && rules.length < MAX_RULES && <button type="button" className="secondary" disabled={locked} onClick={add}>Grenze hinzufügen</button>}
    </div>
    <div className="settings-actions"><span>{message}</span>
      {state.canEdit && state.custom && <button type="button" className="secondary" disabled={locked} onClick={() => void save(null)}>Plattform-Standard verwenden</button>}
      <button type="button" disabled={locked || pending === undefined} onClick={() => { if (pending !== undefined) void save(pending); }}>{saving ? 'Bitte warten …' : 'Grenzen speichern'}</button></div>
    <h3 style={{ marginTop: 24 }}>Abgewiesene Bestellversuche</h3>
    <ul className="limit-stats">
      <li>Letzte 24 Std.: <strong>{state.denied.last24h}</strong></li>
      <li>Letzte 7 Tage: <strong>{state.denied.last7d}</strong></li>
      <li>Unbezahlte Online-Bestellungen automatisch storniert (7 Tage): <strong>{state.expiredUnpaidOrders7d}</strong></li>
    </ul>
  </section>;
}
