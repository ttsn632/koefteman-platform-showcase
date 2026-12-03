import { useEffect, useState } from 'react';
import { supabase } from './main';
import { loadCalculation } from './calculationModel';
import { useUstaChanged } from './useUstaChanged';
import { CardCostLines, CostPreview } from './LoyaltyCostPreview';
import Notice from './ui/Notice';
import PageHeader from './ui/PageHeader';
import Panel from './ui/Panel';
import Button from './ui/Button';
import Icon from './ui/Icon';
import StatusBadge from './ui/StatusBadge';
import KeyFigure from './ui/KeyFigure';
import EmptyState from './ui/EmptyState';
import Sheet from './ui/Sheet';
import Field from './ui/Field';
import SaveBar from './ui/SaveBar';
import { formatEuro } from '@koefteman/database/product-labels';
import { budget, budgetHint, cardsAfterSave, costRows, rateText } from './loyaltyCostModel';
import {
  CARD_TEMPLATES, cardForm, cardProblem, cardRuleText, formCard, loadLoyaltyCards, loyaltyDraftNotice, MAX_STAMPS, MIN_STAMPS, newCardForm, ORDER_TYPE_LABELS, ORDER_TYPES,
  PAYMENT_LABELS, PAYMENT_METHODS, productPickerLabel, saveLoyaltyCard, saveLoyaltySettings, settingsForm, settingsPayload, templateForm,
  type CatalogCategory, type CatalogProduct, type LoyaltyState, type SettingsForm, type StampCardForm,
} from './loyaltyModel';


// Treueprogramm (v2): page head with "+ Stempelkarte", the key figures, the stamp cards with their cost preview and,
// on the side, the plan values and how stamps are counted. A card opens in the right panel: what counts (pieces or
// orders, products, categories, conditions), how many a reward needs and which products are the reward, with a cost
// preview and the budget of all active cards.
// Same audited RPCs an API client or AI agent would call (get_loyalty_cards_v1, save_loyalty_card_v1,
// save_loyalty_settings_v1). Owners and admins only; other roles do not see this section.
export default function LoyaltySettings({ tenantId }: { tenantId: string }) {
  const db = supabase as any;
  const [state, setState] = useState<LoyaltyState | null>(null);
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [categories, setCategories] = useState<CatalogCategory[]>([]);
  const [rows, setRows] = useState<ReturnType<typeof costRows> | null>(null);
  const [form, setForm] = useState<StampCardForm | null>(null);
  // The form as it opened, so closing with changes asks first.
  const [formStart, setFormStart] = useState('');
  const [template, setTemplate] = useState('');
  const [settings, setSettings] = useState<SettingsForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [settingsMessage, setSettingsMessage] = useState('');
  const [productsError, setProductsError] = useState('');
  const [costError, setCostError] = useState('');

  useEffect(() => {
    setState(null); setForm(null); setMessage(''); setSettingsMessage(''); setProductsError(''); setCostError(''); setProducts([]); setCategories([]); setRows(null); setSettings(null);
    void loadLoyaltyCards(db, tenantId).then(s => { setState(s); if (s) setSettings(settingsForm(s.settings)); });
    void db.from('products').select('id,name,is_available,price_cents,selling_price_gross_cents,category_id,categories!products_category_same_tenant_fk(name)').eq('tenant_id', tenantId).order('sort_order').order('name')
      .then(({ data, error }: { data: CatalogProduct[] | null; error: { message: string } | null }) => {
        if (error) setProductsError(`Produkte konnten nicht geladen werden: ${error.message}`); else setProducts(data ?? []);
      });
    void db.from('categories').select('id,name,parent_id,sort_order').eq('tenant_id', tenantId).order('sort_order').order('name')
      .then(({ data, error }: { data: CatalogCategory[] | null; error: { message: string } | null }) => {
        if (error) setProductsError(`Kategorien konnten nicht geladen werden: ${error.message}`); else setCategories(data ?? []);
      });
    void loadCalculation(db, tenantId).then(result => {
      if ('error' in result) setCostError(`Kosten konnten nicht geladen werden, die Kostenvorschau fehlt: ${result.error}`); else setRows(costRows(result.input));
    });
  }, [tenantId]);
  // A card of Usta confirmed in the chat (docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md): cards and plan values show it.
  const ustaChanged = useUstaChanged('loyalty');
  useEffect(() => { if (ustaChanged) void loadLoyaltyCards(db, tenantId).then(s => { if (s) { setState(s); setSettings(settingsForm(s.settings)); } }); }, [ustaChanged]);

  async function save() {
    if (!form || !state) return;
    const problem = cardProblem(form, state.cards);
    if (problem) { setMessage(problem); return; }
    setSaving(true); setMessage('');
    try { setState(await saveLoyaltyCard(db, tenantId, form)); setForm(null); setMessage('Stempelkarte gespeichert.'); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Speichern fehlgeschlagen.'); }
    finally { setSaving(false); }
  }
  async function saveSettings() {
    if (!settings || !state) return;
    const checked = settingsPayload(settings, state.settings);
    if (!checked.ok) { setSettingsMessage(checked.error); return; }
    setSaving(true); setSettingsMessage('');
    try { const next = await saveLoyaltySettings(db, tenantId, checked.payload); setState(next); setSettings(settingsForm(next.settings)); setSettingsMessage('Gespeichert.'); }
    catch (error) { setSettingsMessage(error instanceof Error ? error.message : 'Speichern fehlgeschlagen.'); }
    finally { setSaving(false); }
  }

  const pageHead = (canAdd: boolean) => <PageHeader title="Treueprogramm" description="Stempelkarten für Stammkunden mit Kundenkonto: was zählt, was es kostet und was Gäste im Shop sehen."
    actions={canAdd && <Button icon="plus" disabled={saving} onClick={() => { setForm(newCardForm()); setFormStart(JSON.stringify(newCardForm())); setTemplate(''); setMessage(''); }}>Stempelkarte</Button>} />;
  if (!state) return <div className="settings-page loyalty-page">{pageHead(false)}</div>;
  const edit = (patch: Partial<StampCardForm>) => setForm(current => (current ? { ...current, ...patch } : current));
  const toggle = <T extends string>(list: T[], id: T, on: boolean) => (on ? [...list.filter(x => x !== id), id] : list.filter(x => x !== id));
  const setCategory = (categoryId: string, value: string) => form && edit({ qualifyingCategories: [...form.qualifyingCategories.filter(x => x.categoryId !== categoryId),
    ...(value ? [{ categoryId, exclude: value === 'exclude' }] : [])] });
  const categoryLabel = (c: CatalogCategory) => { const parent = categories.find(p => p.id === c.parent_id); return parent ? `${parent.name} › ${c.name}` : c.name; };
  const locked = !state.canEdit || saving;
  const editing = form && formCard(form);
  const hint = form?.id === null ? CARD_TEMPLATES.find(t => t.key === template)?.hint : undefined;
  const unitWord = form?.countUnit === 'order' ? 'Bestellungen' : 'Stück';
  const active = state.cards.filter(c => c.isActive);
  const redeemed = state.cards.reduce((sum, c) => sum + c.redeemed, 0);
  const total = rows ? budget(state.cards, rows, categories, state.settings) : null;
  const close = () => { setForm(null); setMessage(''); };
  return <div className="settings-page loyalty-page">
    {pageHead(state.canEdit)}
    {productsError && <Notice tone="danger">{productsError}</Notice>}
    {costError && <Notice tone="danger">{costError}</Notice>}
    <div className="key-figures">
      <KeyFigure icon="loyalty" label="Aktive Karten" value={active.length} hint={state.cards.length > active.length ? `${state.cards.length - active.length} deaktiviert` : state.cards.length ? 'alle aktiv' : 'noch keine Karte'} />
      <KeyFigure icon="toolDone" label="Eingelöste Prämien" value={redeemed.toLocaleString('de-DE')} hint="seit Start der Karten" />
      <KeyFigure icon="statistics" label="Treuekosten je Monat" value={total ? formatEuro(Math.round(total.monthCents)) : '–'} tone={total?.overBudget ? 'danger' : 'neutral'}
        hint={total ? budgetHint(total) : 'Kosten nicht geladen'} />
      <KeyFigure icon="check" label="Einlösequote q" value={rateText(state.settings.plannedRedemptionRate)} hint="Planwert der Kostenvorschau" />
    </div>
    <Notice tone="warn">{loyaltyDraftNotice(state.settings)}</Notice>
    <div className="page-split loyalty-layout">
      <Panel className="panel-card" title="Stempelkarten" description={`Kostenvorschau mit q = ${rateText(state.settings.plannedRedemptionRate)} (q = 1: jede Prämie wird eingelöst).`}>
        {state.cards.length ? <ul className="loyalty-cards">{state.cards.map(c => <li className="loyalty-card" key={c.id}>
          <span className="thumb" aria-hidden="true"><Icon name="loyalty" /></span>
          <div className="loyalty-card-text">
            <div className="loyalty-card-title"><strong>{c.name}</strong><StatusBadge tone={c.isActive ? 'ok' : 'neutral'}>{c.isActive ? 'aktiv' : 'deaktiviert'}</StatusBadge></div>
            <small>{cardRuleText(c, products, categories)} · {c.redeemed}× eingelöst</small>
            {rows && <small className="loyalty-card-cost"><CardCostLines card={c} rows={rows} categories={categories} settings={state.settings} /></small>}
          </div>
          {state.canEdit && <Button size="sm" variant="ghost" disabled={saving || form !== null} onClick={() => { const f = cardForm(c); setForm(f); setFormStart(JSON.stringify(f)); setMessage(''); }}>Bearbeiten</Button>}
        </li>)}</ul>
          : <EmptyState icon="loyalty" title="Noch keine Stempelkarte">Lege eine Karte an, z. B. 10 × Köfte im Brot = 1 × gratis.</EmptyState>}
        {!form && message && <p className="panel-body loyalty-result" role="status">{message}</p>}
      </Panel>
      <div className="page-stack">
        {settings && <Panel className="panel-card" title="Planwerte" description="Grundlage der Kostenvorschau und der Budget-Prüfung.">
          <div className="panel-body loyalty-plan">
            <Field label="Einlösequote q (Planwert)" hint="Anteil der Prämien, die eingelöst werden; Empfehlung 0,8 mit monatlicher Ist-Kontrolle.">{(id, d) =>
              <input id={id} aria-describedby={d} inputMode="decimal" value={settings.rateText} disabled={locked} onChange={e => setSettings({ ...settings, rateText: e.target.value })} />}</Field>
            <Field label="Kostenbudget (% vom Netto-Umsatz)">{id =>
              <input id={id} inputMode="decimal" value={settings.budgetText} disabled={locked} onChange={e => setSettings({ ...settings, budgetText: e.target.value })} />}</Field>
            <Field label="Netto-Umsatz je Monat (€, alle Kanäle, Planwert)">{id =>
              <input id={id} inputMode="decimal" value={settings.revenueText} disabled={locked} placeholder="z. B. 52.196,65" onChange={e => setSettings({ ...settings, revenueText: e.target.value })} />}</Field>
            {state.canEdit && <SaveBar message={settingsMessage} saving={saving} label="Planwerte speichern" onSave={() => void saveSettings()} />}
          </div>
        </Panel>}
        <Panel className="panel-card" title="So wird gezählt">
          <p className="panel-body loyalty-rules">Kunden mit Kundenkonto sammeln mit Bestellungen, die sie selbst über die Webseite aufgeben, sobald die Bestellung abgeholt oder geliefert ist.
            Ist die Karte voll, lösen sie die Prämie im Warenkorb ein und bekommen sie einmal gratis. Gast-, Theke- und Telefonbestellungen sowie stornierte und erstattete Bestellungen zählen nie.
            Gezählt werden Bestellungen ab dem Anlegen der Karte. Eine Prämie kostet uns ihre variablen Kosten (Wareneinsatz und Verpackung, Sortiment → Kalkulation).</p>
        </Panel>
      </div>
    </div>
    <Sheet open={!!(form && editing)} onClose={close} side="right" wide title={form?.id === null ? 'Neue Stempelkarte' : form?.name || 'Stempelkarte'}
      leading={<Icon name="loyalty" size={20} />}
      dirty={!!form && JSON.stringify(form) !== formStart} error={form && message ? message : undefined}
      onSubmit={e => { e.preventDefault(); void save(); }}
      footer={requestClose => <>
        <Button variant="secondary" disabled={saving} onClick={requestClose}>Abbrechen</Button>
        <Button type="submit" busy={saving} disabled={locked}>Stempelkarte speichern</Button>
      </>}>
      {form && editing && <>
        <div className="form-grid loyalty-form">
          {form.id === null && <label className="span-2">Vorlage<select value={template} disabled={locked}
            onChange={e => { setTemplate(e.target.value); setForm(e.target.value ? templateForm(e.target.value) : newCardForm()); }}>
            <option value="">Ohne Vorlage</option>{CARD_TEMPLATES.map(t => <option key={t.key} value={t.key}>{t.label}</option>)}</select>
            {hint && <small>{hint}</small>}</label>}
          <label className="span-2">Name<input value={form.name} maxLength={80} disabled={locked} placeholder="z. B. Köfte-Karte" onChange={e => edit({ name: e.target.value })} /></label>
          <label className="span-2">Beschreibung (im Shop)<input value={form.description} maxLength={200} disabled={locked} placeholder="z. B. 5× Latte vor 11 Uhr, 1× Latte gratis" onChange={e => edit({ description: e.target.value })} /></label>
          <label>Was zählt<select value={form.countUnit} disabled={locked} onChange={e => edit({ countUnit: e.target.value === 'order' ? 'order' : 'item' })}>
            <option value="item">Stück (jedes gezählte Produkt ist ein Stempel)</option><option value="order">Bestellung (eine Bestellung ist ein Stempel)</option></select></label>
          <label>{unitWord} bis zur Prämie<input type="number" min={MIN_STAMPS} max={MAX_STAMPS} value={form.stampsRequired} disabled={locked} onChange={e => edit({ stampsRequired: Number(e.target.value) })} /></label>
          <label className="checkbox-label span-2"><input type="checkbox" checked={form.allProducts} disabled={locked} onChange={e => edit({ allProducts: e.target.checked, qualifyingCategories: e.target.checked ? form.qualifyingCategories.filter(x => x.exclude) : form.qualifyingCategories })} /> Alle Produkte zählen (ausgeschlossene Kategorien nie)</label>
          {!form.allProducts && <fieldset className="span-2" style={{ border: 0, padding: 0, margin: 0 }}><legend className="checkbox-label">{form.countUnit === 'order' ? 'Bestellung zählt, wenn sie eines dieser Produkte enthält' : 'Produkte, die je einen Stempel bringen'}</legend>
            <div style={{ maxHeight: 240, overflow: 'auto', display: 'grid', gap: 6, marginTop: 8 }}>{products.map(p => <label className="checkbox-label" key={p.id}><input type="checkbox" disabled={locked}
              checked={form.qualifyingProductIds.includes(p.id)} onChange={e => edit({ qualifyingProductIds: toggle(form.qualifyingProductIds, p.id, e.target.checked) })} /> {productPickerLabel(p)}</label>)}</div></fieldset>}
          {categories.length > 0 && <fieldset className="span-2" style={{ border: 0, padding: 0, margin: 0 }}><legend className="checkbox-label">Kategorien (mit Unterkategorien; „zählt nie“ gewinnt)</legend>
            <div style={{ maxHeight: 240, overflow: 'auto', display: 'grid', gap: 6, marginTop: 8 }}>{categories.map(c => {
              const chosen = form.qualifyingCategories.find(x => x.categoryId === c.id);
              return <label key={c.id} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto', gap: 8, alignItems: 'center' }}>{categoryLabel(c)}
                <select value={chosen ? (chosen.exclude ? 'exclude' : 'include') : ''} disabled={locked} onChange={e => setCategory(c.id, e.target.value)}>
                  <option value="">–</option>{!form.allProducts && <option value="include">zählt</option>}<option value="exclude">zählt nie</option></select></label>;
            })}</div></fieldset>}
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}><legend className="checkbox-label">Bestellart</legend>
            {ORDER_TYPES.map(t => <label className="checkbox-label" key={t}><input type="checkbox" disabled={locked} checked={form.orderTypes.includes(t)}
              onChange={e => edit({ orderTypes: toggle(form.orderTypes, t, e.target.checked) })} /> {ORDER_TYPE_LABELS[t]}</label>)}</fieldset>
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}><legend className="checkbox-label">Zahlart</legend>
            {PAYMENT_METHODS.map(m => <label className="checkbox-label" key={m}><input type="checkbox" disabled={locked} checked={form.paymentMethods.includes(m)}
              onChange={e => edit({ paymentMethods: toggle(form.paymentMethods, m, e.target.checked) })} /> {PAYMENT_LABELS[m]}</label>)}</fieldset>
          <label>Mindestwarenwert (€, vor Rabatten)<input inputMode="decimal" value={form.minOrderText} disabled={locked} placeholder="leer = keiner" onChange={e => edit({ minOrderText: e.target.value })} /></label>
          <label className="checkbox-label"><input type="checkbox" checked={form.oneOrderPerDay} disabled={locked} onChange={e => edit({ oneOrderPerDay: e.target.checked })} /> Höchstens 1 Bestellung pro Tag zählt</label>
          <label>Bestellzeit ab (einschließlich)<input type="time" value={form.timeFrom} disabled={locked} onChange={e => edit({ timeFrom: e.target.value })} /></label>
          <label>Bestellzeit bis (ausschließlich)<input type="time" value={form.timeUntil} disabled={locked} onChange={e => edit({ timeUntil: e.target.value })} />
            <small>Zeitzone des Restaurants; „bis 11:00“ zählt 10:59, nicht 11:00.</small></label>
          <label>Prämie (1× gratis)<select value={form.rewardProductId} disabled={locked} onChange={e => edit({ rewardProductId: e.target.value })}>
            <option value="">Produkt wählen</option>{products.map(p => <option key={p.id} value={p.id}>{productPickerLabel(p)}</option>)}</select></label>
          <label>Erwartet je Monat ({unitWord}, Planwert)<input inputMode="numeric" value={form.plannedUnitsText} disabled={locked} placeholder="z. B. 900" onChange={e => edit({ plannedUnitsText: e.target.value })} />
            <small>Gezählte {unitWord} von Kundenkonten über die Webseite; Basis der Monatskosten.</small></label>
          <fieldset className="span-2" style={{ border: 0, padding: 0, margin: 0 }}><legend className="checkbox-label">Weitere Prämien zur Wahl (optional)</legend>
            <div style={{ maxHeight: 180, overflow: 'auto', display: 'grid', gap: 6, marginTop: 8 }}>{products.filter(p => p.id !== form.rewardProductId).map(p => <label className="checkbox-label" key={p.id}><input type="checkbox" disabled={locked}
              checked={form.rewardChoiceProductIds.includes(p.id)} onChange={e => edit({ rewardChoiceProductIds: toggle(form.rewardChoiceProductIds, p.id, e.target.checked) })} /> {productPickerLabel(p)}</label>)}</div></fieldset>
          <label className="checkbox-label span-2"><input type="checkbox" checked={form.isActive} disabled={locked} onChange={e => edit({ isActive: e.target.checked })} /> Karte aktiv (im Shop sichtbar und einlösbar)</label>
          <p className="span-2" style={{ margin: 0 }}><strong>Regel:</strong> {cardRuleText(editing, products, categories)}<br />
            <small>Gezählt und eingelöst wird nur, was Kunden selbst über die Webseite mit Kundenkonto bestellen. Bestellungen an der Theke und am Telefon zählen nie.</small></p>
          {rows && <CostPreview card={editing} activeCards={cardsAfterSave(state.cards, editing)} rows={rows} categories={categories} settings={state.settings} />}
        </div>
      </>}
    </Sheet>
  </div>;
}
