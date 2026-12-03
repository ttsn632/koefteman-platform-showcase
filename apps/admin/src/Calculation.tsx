// Sortiment → Kalkulation (docs/KALKULATION.md): per product the net price, the variable costs, the average payment fee
// and the contribution margin I against the target, with the loyalty share, the margin after it and a price proposal
// in 10-ct steps. Owners and admins only (Assortment shows the tab to them; the cost RPCs answer nobody else). The
// numbers come from calculationModel.ts and loyaltyShareModel.ts; without the loyalty share the view shows DB I only.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { supabase } from './main';
import { CalculationTable } from './CalculationTable';
import {
  calculationRows, calculationSummary, formulaPayload, loadCalculation, percentText, saveFormula, saveSettings, settingsPayload,
  type CalculationCategory, type CalculationInput,
} from './calculationModel';
import {
  allocationNotes, coverageLine, isForTenant, loadLoyaltyAllocation, loyaltyPlanForTenant,
  type LoyaltyAllocation,
} from './loyaltyShareModel';

type LoadedCalculation = { tenantId: string; input: CalculationInput; categories: CalculationCategory[] };
type LoadedAllocation = { tenantId: string; value: LoyaltyAllocation | { error: string } };

export default function Calculation({ tenantId }: { tenantId: string }) {
  const db = supabase as any;
  const [data, setData] = useState<LoadedCalculation | null>(null);
  const [error, setError] = useState('');
  const [allocation, setAllocation] = useState<LoadedAllocation | null>(null);
  const [fee, setFee] = useState(''); const [target, setTarget] = useState(''); const [saving, setSaving] = useState(false); const [message, setMessage] = useState('');
  const [factor, setFactor] = useState(''); const [formulaFee, setFormulaFee] = useState('');
  const request = useRef(0);
  const tenantRef = useRef(tenantId);
  tenantRef.current = tenantId;
  // Always the tenant currently on screen — a stale save/load closure must not bump the request generation for another Betrieb.
  async function load() {
    const forTenant = tenantRef.current;
    const id = ++request.current;
    // The loyalty share is optional: when it fails, the view keeps DB I and says why the share is missing.
    void loadLoyaltyAllocation(db, forTenant).then(
      next => { if (id === request.current && forTenant === tenantRef.current) setAllocation({ tenantId: forTenant, value: next }); },
      () => { if (id === request.current && forTenant === tenantRef.current) setAllocation({ tenantId: forTenant, value: { error: 'Der Treueanteil konnte nicht geladen werden.' } }); });
    const result = await loadCalculation(db, forTenant);
    if (id !== request.current || forTenant !== tenantRef.current) return;
    if ('error' in result) { setError(result.error); return; }
    setError(''); setData({ tenantId: forTenant, input: result.input, categories: result.categories });
    setFee(percentText(result.input.settings.paymentFeePercent)); setTarget(percentText(result.input.settings.targetMarginPercent));
    setFactor(percentText(result.formula.factor)); setFormulaFee(percentText(result.formula.feePercent));
  }
  // Another tenant's numbers never stay on screen while the new ones load (same idea as MarketingStats).
  useEffect(() => {
    setData(null); setAllocation(null); setFee(''); setTarget(''); setFactor(''); setFormulaFee(''); setError(''); setMessage(''); setSaving(false);
    void load();
  }, [tenantId]);
  async function save(event: FormEvent) {
    event.preventDefault();
    if (!isForTenant(tenantId, data)) return;
    const savedFor = tenantId;
    setMessage('');
    const checked = settingsPayload(fee, target);
    if (!checked.ok) { setError(checked.error); return; }
    const formula = formulaPayload(factor, formulaFee);
    if (!formula.ok) { setError(formula.error); return; }
    setSaving(true);
    const problem = await saveSettings(db, savedFor, checked.payload) ?? await saveFormula(db, savedFor, formula.payload);
    if (tenantRef.current !== savedFor) return;
    setSaving(false);
    if (problem) setError(problem); else { setMessage('Gespeichert.'); await load(); }
  }
  const ready = isForTenant(tenantId, data);
  const rows = ready ? calculationRows(data!.input) : [];
  const summary = calculationSummary(rows);
  const boundAllocation = isForTenant(tenantId, allocation) ? allocation!.value : null;
  const share = boundAllocation && !('error' in boundAllocation) ? boundAllocation : null;
  const plan = loyaltyPlanForTenant(tenantId, data, allocation);
  return <div className="catalog">
    <div className="tab-intro"><div>
      <p>Deckungsbeitrag I je Produkt: Netto-Verkaufspreis minus Wareneinsatz, Verpackung und Ø Zahlungsgebühr. Wareneinsatz und Verpackung pflegst du im Produkt; ohne eigenen Wareneinsatz zählt der Einkaufspreis. Menüs rechnen mit ihrer Standard-Auswahl.</p>
      <p>Treueanteil: was jedes Produkt für die Gratis-Prämien der Stempelkarten tragen muss (Prämien zu variablen Kosten, verteilt auf den Absatz aller Kanäle der letzten 90 Tage). „DB nach Treue“ zieht ihn ab; der Preisvorschlag rundet ihn auf 10-ct-Schritte und prüft die Deckung über das Sortiment. Vorschläge ändern keinen Preis.</p></div></div>
    <form className="calculation-settings" onSubmit={save}>
      <label>Ø Zahlungsgebühr (% vom Bruttopreis)<input inputMode="decimal" value={fee} onChange={e => setFee(e.target.value)} placeholder="z. B. 1,2"/>
        <small>Mittel über alle Zahlarten, bar zählt 0 %.</small></label>
      <label>Ziel-Deckungsbeitrag I (%)<input inputMode="decimal" value={target} onChange={e => setTarget(e.target.value)} placeholder="z. B. 65"/>
        <small>Leer = kein Ziel.</small></label>
      <label>Preisformel: Faktor auf den Einkaufspreis<input inputMode="decimal" value={factor} onChange={e => setFactor(e.target.value)} placeholder="3"/>
        <small>Usta schlägt Preise so vor: Einkaufspreis brutto × Faktor + Zahlungskosten, aufgerundet auf ,00 / ,50 / ,90. Die MwSt. steckt schon im Brutto-Einkaufspreis und kommt nicht noch einmal dazu; einen Netto-Einkaufspreis rechnet Usta zuerst mit der MwSt. des Produkts auf brutto. Gespeichert wird der Einkaufspreis netto.</small></label>
      <label>Preisformel: Zahlungskosten (%)<input inputMode="decimal" value={formulaFee} onChange={e => setFormulaFee(e.target.value)} placeholder="7"/>
        <small>Aufschlag nach dem Faktor; nur für die Preisvorschläge von Usta.</small></label>
      <div><button disabled={saving || !ready}>{saving ? 'Speichern …' : 'Speichern'}</button>{message && <span role="status">{message}</span>}</div>
    </form>
    {error && <div className="error-banner" role="alert">{error}</div>}
    {!ready ? <div className="catalog-empty">Lade Kalkulation …</div> : rows.length === 0 ? <div className="catalog-empty"><strong>Noch keine Produkte.</strong></div> : <>
      <p className="calculation-summary">{summary.total} Produkte · {summary.incomplete} mit fehlenden Kosten · {summary.below} unter dem Ziel</p>
      {boundAllocation && 'error' in boundAllocation && <p className="calculation-summary">{boundAllocation.error}</p>}
      {share && allocationNotes(share).map(note => <p key={note} className="calculation-missing">{note}</p>)}
      <CalculationTable rows={rows} categories={data!.categories} loyalty={plan} coverage={plan && share ? coverageLine(plan, share) : null}/>
    </>}
  </div>;
}
