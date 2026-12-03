import { useEffect, useState } from 'react';
import { supabase } from './main';
import { formatEuro } from '@koefteman/database/product-labels';
import {
  DEFAULT_HEADLINES, MISSING_DEFAULTS_HINT, STEP_HINTS, STEP_LABELS, UPSELL_STEPS, deleteUpsellRule, loadUpsell, newRuleForm, ruleForm, ruleProblem,
  saveUpsellRule, savedText, setUpsellEnabled, statsText, suggestionText, totals, triggerText, type CatalogItem, type UpsellRule, type UpsellRuleForm, type UpsellState, type UpsellStep,
} from './upsellModel';
import Switch from './ui/Switch';
import KeyFigure from './ui/KeyFigure';
import Button from './ui/Button';
import Field, { Select } from './ui/Field';
import EmptyState from './ui/EmptyState';
import PageHeader from './ui/PageHeader';
import Sheet from './ui/Sheet';
import Icon from './ui/Icon';
import Menu from './ui/Menu';
import Notice from './ui/Notice';

type Trigger = 'all' | 'product' | 'category';
const triggerOf = (form: UpsellRuleForm): Trigger => (form.triggerProductId ? 'product' : form.triggerCategoryId ? 'category' : 'all');

// Marketing -> Upselling: the shop's suggestions in the product window ("Zum Menü machen"), on adding, in the cart and
// before paying. At most one suggestion per step; the switch for everything, one per rule, and per rule how often it was
// shown, taken and what it brought. Same audited RPCs an API client or AI agent calls (upsellModel.ts).
export default function UpsellSettings({ tenantId }: { tenantId: string }) {
  const db = supabase as any;
  const [state, setState] = useState<UpsellState | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [products, setProducts] = useState<CatalogItem[]>([]);
  const [categories, setCategories] = useState<CatalogItem[]>([]);
  const [menuIds, setMenuIds] = useState<ReadonlySet<string>>(new Set());
  const [form, setForm] = useState<UpsellRuleForm | null>(null);
  const [openedForm, setOpenedForm] = useState<UpsellRuleForm | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  useEffect(() => {
    setState(null); setLoadFailed(false); setForm(null); setOpenedForm(null); setMessage(''); setError('');
    void loadUpsell(db, tenantId).then(s => { setState(s); setLoadFailed(s === null); });
    void Promise.all([
      db.from('products').select('id,name').eq('tenant_id', tenantId).order('sort_order').order('name'),
      db.from('categories').select('id,name').eq('tenant_id', tenantId).order('sort_order').order('name'),
      db.from('product_bundles').select('product_id').eq('tenant_id', tenantId),
    ]).then(([p, c, b]: { data: any[] | null; error: { message: string } | null }[]) => {
      if (p.error || c.error || b.error) setError(`Sortiment konnte nicht geladen werden: ${(p.error ?? c.error ?? b.error)!.message}`);
      setProducts(p.data ?? []); setCategories(c.data ?? []); setMenuIds(new Set((b.data ?? []).map(row => row.product_id)));
    });
  }, [tenantId]);

  async function run<S extends UpsellState>(action: () => Promise<S>, done: string | ((next: S) => string)) {
    setBusy(true); setMessage(''); setError('');
    try { const next = await action(); setState(next); setMessage(typeof done === 'string' ? done : done(next)); return true; }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Speichern fehlgeschlagen.'); return false; }
    finally { setBusy(false); }
  }
  async function save() {
    if (!form || !state) return;
    const problem = ruleProblem(form, state.rules, menuIds);
    if (problem) { setError(problem); return; }
    if (await run(() => saveUpsellRule(db, tenantId, form), next => savedText(next.saved))) open(null);
  }
  const open = (next: UpsellRuleForm | null) => { setForm(next); setOpenedForm(next); setMessage(''); setError(''); };
  const toggleRule = (r: UpsellRule) => run(() => saveUpsellRule(db, tenantId, { ...ruleForm(r), isActive: !r.isActive }), r.isActive ? `„${r.name}“ ausgeschaltet.` : `„${r.name}“ eingeschaltet.`);
  const removeRule = (r: UpsellRule) => { if (window.confirm(`Regel „${r.name}“ mit ihren Zahlen löschen?`)) void run(() => deleteUpsellRule(db, tenantId, r.id), 'Regel gelöscht.'); };

  const description = 'Vorschläge im Shop: im Produktfenster („Zum Menü machen“), beim Hinzufügen, im Warenkorb und vor dem Bezahlen. Je Schritt sieht der Kunde höchstens einen Vorschlag; Preise rechnet immer der Server.';
  if (loadFailed) return <div className="settings-page"><PageHeader title="Upselling" description={description} />
    <EmptyState icon="upselling" title="Upselling konnte nicht geladen werden.">Bitte die Seite neu laden.</EmptyState></div>;
  if (!state) return null;
  const locked = !state.canEdit || busy;
  const sum = totals(state.rules);
  const edit = (patch: Partial<UpsellRuleForm>) => setForm(current => (current ? { ...current, ...patch } : current));
  const choices = (step: UpsellStep) => products.filter(p => (step === 'product' ? menuIds.has(p.id) : !menuIds.has(p.id)));

  const editor = <Sheet open={form !== null} onClose={() => open(null)} side="right" className="upsell-sheet"
    dirty={JSON.stringify(form) !== JSON.stringify(openedForm)} error={error || undefined}
    title={form?.id ? 'Regel bearbeiten' : 'Neue Regel'} subtitle={form ? `${STEP_LABELS[form.step]} · ${STEP_HINTS[form.step]}` : undefined}
    footer={close => <><Button variant="secondary" disabled={busy} onClick={close}>Abbrechen</Button>
      <Button busy={busy} disabled={!state.canEdit} onClick={() => void save()}>Regel speichern</Button></>}>
    {form && <>
    <div className="form-grid">
      <Field label="Name" className="span-2">{id => <input id={id} value={form.name} maxLength={80} disabled={locked} placeholder="z. B. Ayran zur Köfte" onChange={e => edit({ name: e.target.value })} />}</Field>
      <Field label="Wann" hint="Eine Regel für ein Produkt geht vor einer für seine Kategorie, die vor einer für jedes Produkt.">{id => <Select id={id} value={triggerOf(form)} disabled={locked}
        onChange={e => edit({ triggerProductId: e.target.value === 'product' ? products.find(p => !(form.step === 'product' && menuIds.has(p.id)))?.id ?? null : null, triggerCategoryId: e.target.value === 'category' ? categories[0]?.id ?? null : null })}>
        <option value="all">{form.step === 'product' || form.step === 'add' ? 'Bei jedem Produkt' : 'Bei jedem Warenkorb'}</option>
        <option value="product">{form.step === 'product' ? 'Im Fenster dieses Produkts' : form.step === 'add' ? 'Nach diesem Produkt' : 'Wenn dieses Produkt im Warenkorb ist'}</option>
        <option value="category">{form.step === 'product' ? 'Bei Produkten dieser Kategorie' : form.step === 'add' ? 'Nach einem Produkt dieser Kategorie' : 'Wenn ein Produkt dieser Kategorie im Warenkorb ist'}</option>
      </Select>}</Field>
      {triggerOf(form) === 'product' && <Field label="Produkt">{id => <Select id={id} value={form.triggerProductId ?? ''} disabled={locked} onChange={e => edit({ triggerProductId: e.target.value })}>
        {products.filter(p => !(form.step === 'product' && menuIds.has(p.id))).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>}</Field>}
      {triggerOf(form) === 'category' && <Field label="Kategorie">{id => <Select id={id} value={form.triggerCategoryId ?? ''} disabled={locked} onChange={e => edit({ triggerCategoryId: e.target.value })}>
        {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>}</Field>}
      <Field label={form.step === 'product' ? 'Menü' : 'Vorschlag'} hint={form.step === 'product' ? 'Ohne Auswahl das Menü mit der größten Ersparnis, das mit dem Produkt beginnt.' : 'Nur was im Shop steht, nicht ausverkauft und nicht schon im Warenkorb ist, wird vorgeschlagen. Ein Produkt mit Pflichtoptionen braucht in jeder Pflichtgruppe eine Vorauswahl.'}>{id =>
        <Select id={id} value={form.suggestProductId ?? ''} disabled={locked} onChange={e => edit({ suggestProductId: e.target.value || null })}>
          <option value="">{form.step === 'product' ? 'Bestes Menü automatisch' : 'Produkt wählen'}</option>
          {choices(form.step).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>}</Field>
      <Field label="Überschrift (optional)" className="span-2" hint={`Leer: „${DEFAULT_HEADLINES[form.step]}“ mit dem Produktnamen.`}>{id =>
        <input id={id} value={form.headline ?? ''} maxLength={120} disabled={locked} placeholder={form.step === 'add' ? 'Dazu ein Ayran?' : ''} onChange={e => edit({ headline: e.target.value || null })} />}</Field>
      <Switch className="span-2" label="Regel aktiv" checked={form.isActive} disabled={locked} onChange={e => edit({ isActive: e.target.checked })} />
    </div>
    </>}
  </Sheet>;

  const rate = (r: UpsellRule) => (r.shown > 0 ? Math.round((r.accepted / r.shown) * 100) : 0);
  return <div className="settings-page upsell-page">
    <PageHeader title="Upselling" description={description}
      actions={<Switch label={state.isEnabled ? 'Eingeschaltet' : 'Ausgeschaltet'} title="Schaltet alle Vorschläge auf einmal ein oder aus. Die Regeln und ihre Zahlen bleiben erhalten."
        checked={state.isEnabled} disabled={locked}
        onChange={e => void run(() => setUpsellEnabled(db, tenantId, e.target.checked), e.target.checked ? 'Upselling eingeschaltet.' : 'Upselling ausgeschaltet.')} />} />
    <div className="key-figures">
      <KeyFigure label="Angezeigt" value={sum.shown} hint="Vorschläge, die der Shop bekommen hat" />
      <KeyFigure label="Angenommen" value={sum.accepted} hint={sum.shown ? `${Math.round((sum.accepted / sum.shown) * 100)} % der angezeigten` : 'noch keine'} />
      <KeyFigure label="Mehrumsatz" value={formatEuro(sum.extraCents)} hint="Serverpreis der angenommenen Vorschläge" />
    </div>
    {form === null && error && <Notice tone="danger">{error}</Notice>}
    {form === null && message && <Notice tone="ok">{message}</Notice>}
    {!state.isEnabled && <Notice tone="warn">Upselling ist ausgeschaltet: Der Shop zeigt keinen Vorschlag. Die Regeln und ihre Zahlen bleiben erhalten.</Notice>}
    <div className="journey">
      {UPSELL_STEPS.map((step, i) => {
        const rules = state.rules.filter(r => r.step === step);
        return <section key={step} className="journey-step" aria-labelledby={`upsell-step-${step}`}>
          <header className="journey-head"><span className="journey-number" aria-hidden="true">{i + 1}</span>
            <div><h2 id={`upsell-step-${step}`}>{STEP_LABELS[step]}</h2><p>{STEP_HINTS[step]}</p></div></header>
          <div className="journey-rules">
            {rules.length ? rules.map(r => <article key={r.id} className={`journey-rule${r.isActive ? '' : ' off'}`}>
              <div className="journey-rule-head"><strong>{r.name}</strong>
                <Switch className="switch-bare" label={<span className="sr-only">{r.name} {r.isActive ? 'ausschalten' : 'einschalten'}</span>} checked={r.isActive} disabled={locked} onChange={() => void toggleRule(r)} /></div>
              {r.headline && <span className="journey-rule-line">„{r.headline}“</span>}
              <span className="journey-rule-line">{triggerText(r, products, categories)} → {suggestionText(r, products)}</span>
              {r.missingDefaults && <span className="journey-rule-line upsell-warning">{MISSING_DEFAULTS_HINT}</span>}
              <span className="journey-rule-stats" title={statsText(r)}><span>{r.shown}× gezeigt</span><span>{rate(r)} % angenommen</span><span>{formatEuro(r.extraCents)}</span></span>
              <span className={`journey-progress${r.isActive ? ' on' : ''}`} aria-hidden="true"><i style={{ width: `${rate(r)}%` }} /></span>
              {state.canEdit && <div className="journey-rule-actions">
                <button type="button" className="icon-btn" aria-label={`${r.name} bearbeiten`} title="Bearbeiten" disabled={busy} onClick={() => open(ruleForm(r))}><Icon name="edit" size={16} /></button>
                <Menu label={`Mehr: ${r.name}`} items={[{ label: 'Löschen', danger: true, onSelect: () => removeRule(r) }]} />
              </div>}
            </article>) : <div className="journey-rule journey-empty">Noch keine Regel</div>}
            {state.canEdit && <Button variant="ghost" size="sm" icon="plus" disabled={busy} onClick={() => open(newRuleForm(step))}>Regel</Button>}
          </div>
        </section>;
      })}
    </div>
    {editor}
  </div>;
}
