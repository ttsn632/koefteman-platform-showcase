import { useEffect, useId, useRef, useState } from 'react';
import { supabase } from './main';
import { useCommandIntent } from './commandIntent';
import { useUstaChanged } from './useUstaChanged';
import {
  BUNDLE_RULE_LABELS, EDITABLE_TYPES, MAX_PRIORITY, TYPE_LABELS, bxgyPick, codeProblem, creditMeta, isEditable, withBxgyPick, codeUsesText, deleteCouponCode,
  deletePromotion, loadCustomerCredit, loadPromotions, loadRedemptions, newPromotionForm,
  normalizeCode, promotionForm, promotionProblem, promotionStatus, redemptionAmount, redemptionNote, redemptionText, rulesText, saveCouponCode,
  savePromotion, setPromotionActive, targetText, totals, usesText, valueText, type CatalogItem, type CouponCode, type Promotion, type PromotionForm,
  type CreditState, type PromotionState, type PromotionTrigger, type Redemption,
} from './promotionModel';
import { euro } from './optionGroupModel';
import Switch from './ui/Switch';
import KeyFigure from './ui/KeyFigure';
import ListRow from './ui/ListRow';
import Button from './ui/Button';
import Field, { Select } from './ui/Field';
import EmptyState from './ui/EmptyState';
import StatusBadge from './ui/StatusBadge';
import PageHeader from './ui/PageHeader';
import Tabs, { tabPanelProps } from './ui/Tabs';
import DataTable, { TableSearch } from './ui/DataTable';
import Sheet from './ui/Sheet';
import Menu from './ui/Menu';
import Icon from './ui/Icon';
import Notice from './ui/Notice';

type CodeDraft = { id: string | null; code: string; maxUses: string };
const emptyDraft: CodeDraft = { id: null, code: '', maxUses: '' };
// The tabs of the page (v2): the rules (all, without code, with code), then the uses and the credit balances.
type Tab = 'all' | PromotionTrigger | 'uses' | 'credit';
const TAB_LABELS: Record<Tab, string> = { all: 'Alle', automatic: 'Aktionen', coupon: 'Coupons', uses: 'Einlösungen', credit: 'Guthaben' };
const TAB_HINTS: Partial<Record<Tab, string>> = {
  automatic: 'Aktionen gelten ohne Code für jede passende Bestellung, z. B. 10 % ab 20 € oder Gratis-Lieferung.',
  coupon: 'Coupons gelten nur mit einem ihrer Codes, den der Kunde an der Kasse eingibt. Höchstens ein Code je Bestellung.',
  uses: 'Welche Bestellung welchen Rabatt bekommen hat, neueste zuerst. Bezeichnung und Code wie zum Bestellzeitpunkt.',
  credit: 'Guthaben der Kundenkonten. Es wird an der Kasse automatisch nach allen Rabatten angerechnet und kommt bei Storno (auch unbezahlt abgelaufen) oder Erstattung zurück; bei fehlgeschlagener Zahlung bleibt es reserviert. Nur lesen.',
};
const day = (iso: string) => (iso ? new Date(iso).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '—');
const signedEuro = (cents: number) => (cents < 0 ? `−${euro(-cents)}` : euro(cents));

// Marketing -> Aktionen & Coupons: automatic promotions and coupons with their codes, every rule of the price run
// (docs/AKTIONEN_COUPONS.md), switched on and off here, and the list of uses. Same audited RPCs an API client or AI agent
// calls (promotionModel.ts); the server applies the discounts, this page only keeps the rules. The customers' credit
// balances (docs/GUTHABEN_PUNKTE.md) are shown read-only.
export default function PromotionSettings({ tenantId, onOpenOrder }: { tenantId: string; onOpenOrder?: (orderId: string) => void }) {
  const db = supabase as any;
  const [state, setState] = useState<PromotionState | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [products, setProducts] = useState<CatalogItem[]>([]);
  const [categories, setCategories] = useState<CatalogItem[]>([]);
  const [menuIds, setMenuIds] = useState<ReadonlySet<string>>(new Set());
  const [form, setForm] = useState<PromotionForm | null>(null);
  // The form as it was opened (or last saved), so closing the panel asks before dropping changes.
  const [openedForm, setOpenedForm] = useState<PromotionForm | null>(null);
  const [tab, setTab] = useState<Tab>('all');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [error, setError] = useState('');
  const panelId = useId();
  const [draft, setDraft] = useState<CodeDraft>(emptyDraft);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [filter, setFilter] = useState('');
  const [uses, setUses] = useState<{ rows: Redemption[]; hasMore: boolean; failed: boolean; loading: boolean } | null>(null);
  const usesRequest = useRef(0);
  const [credit, setCredit] = useState<CreditState | null | 'failed'>(null);

  useEffect(() => {
    setState(null); setLoadFailed(false); setForm(null); setOpenedForm(null); setMessage(''); setError(''); setFilter('');
    void loadPromotions(db, tenantId).then(s => { setState(s); setLoadFailed(s === null); });
    setCredit(null);
    void loadCustomerCredit(db, tenantId).then(c => setCredit(c ?? 'failed'));
    void Promise.all([
      db.from('products').select('id,name').eq('tenant_id', tenantId).order('sort_order').order('name'),
      db.from('categories').select('id,name').eq('tenant_id', tenantId).order('sort_order').order('name'),
      db.from('product_bundles').select('product_id').eq('tenant_id', tenantId),
    ]).then(([p, c, b]: { data: any[] | null; error: { message: string } | null }[]) => {
      if (p.error || c.error || b.error) setError(`Sortiment konnte nicht geladen werden: ${(p.error ?? c.error ?? b.error)!.message}`);
      setProducts(p.data ?? []); setCategories(c.data ?? []); setMenuIds(new Set((b.data ?? []).map(row => row.product_id)));
    });
  }, [tenantId]);
  useEffect(() => { void showUses(0); }, [tenantId, filter]);
  // A card of Usta confirmed in the chat (docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md): the list shows it; an open form stays.
  const ustaChanged = useUstaChanged('promotions');
  useEffect(() => { if (ustaChanged) void loadPromotions(db, tenantId).then(s => { if (s) setState(s); }); }, [ustaChanged]);

  async function showUses(offset: number) {
    const request = offset ? usesRequest.current : ++usesRequest.current;
    setUses(current => (offset && current ? { ...current, loading: true } : null));
    try {
      const page = await loadRedemptions(db, tenantId, filter || null, offset);
      if (request !== usesRequest.current) return;
      setUses(current => (!offset ? { rows: page.redemptions, hasMore: page.hasMore, failed: false, loading: false }
        : current && current.rows.length === offset ? { rows: [...current.rows, ...page.redemptions], hasMore: page.hasMore, failed: false, loading: false } : current));
    } catch { if (request === usesRequest.current) setUses(current => ({ rows: current?.rows ?? [], hasMore: false, failed: true, loading: false })); }
  }
  async function run(action: () => Promise<PromotionState>, done: string) {
    setBusy(true); setMessage(''); setError('');
    try { setState(await action()); setMessage(done); return true; }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Speichern fehlgeschlagen.'); return false; }
    finally { setBusy(false); }
  }
  // Opens the right panel with a rule (or a new one); closing it drops the code being typed.
  const open = (next: PromotionForm | null) => { setForm(next); setOpenedForm(next); setMessage(''); setError(''); setDraft(emptyDraft); };
  async function save() {
    if (!form || !state) return;
    const problem = promotionProblem(form, state);
    if (problem) { setError(problem); return; }
    setBusy(true); setMessage(''); setError('');
    try {
      const saved = await savePromotion(db, tenantId, form);
      setState(saved);
      if (form.id === null && form.trigger === 'coupon' && saved.savedId) {
        // The first code of a new coupon; the coupon stays open so further codes can be added.
        try {
          setState(await saveCouponCode(db, tenantId, { id: null, promotionId: saved.savedId, code: form.firstCode, maxUses: '', isActive: true }));
          setMessage(`Coupon gespeichert, Code ${normalizeCode(form.firstCode)} angelegt.`);
        } catch (failure) { setError(`Coupon gespeichert, aber der Code wurde nicht angelegt: ${failure instanceof Error ? failure.message : ''}`); }
        const created = saved.promotions.find(p => p.id === saved.savedId);
        const next = created ? promotionForm(created) : null;
        setForm(next); setOpenedForm(next); setDraft(emptyDraft);
      } else { setForm(null); setOpenedForm(null); setMessage(form.id ? 'Änderungen gespeichert.' : form.trigger === 'coupon' ? 'Coupon gespeichert.' : 'Aktion gespeichert.'); }
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Speichern fehlgeschlagen.'); }
    finally { setBusy(false); }
  }
  async function saveCode(promotionId: string) {
    if (!state) return;
    const problem = codeProblem(draft.code, draft.maxUses, state, draft.id);
    if (problem) { setError(problem); return; }
    const current = draft.id ? state.promotions.flatMap(p => p.codes).find(c => c.id === draft.id) : null;
    if (await run(() => saveCouponCode(db, tenantId, { id: draft.id, promotionId, code: draft.code, maxUses: draft.maxUses, isActive: current?.isActive ?? true }),
      draft.id ? 'Code gespeichert.' : `Code ${normalizeCode(draft.code)} angelegt.`)) setDraft(emptyDraft);
  }
  const toggleCode = (promotionId: string, c: CouponCode) => run(() => saveCouponCode(db, tenantId,
    { id: c.id, promotionId, code: c.code, maxUses: c.maxUses == null ? '' : String(c.maxUses), isActive: !c.isActive }),
    c.isActive ? `Code ${c.code} ausgeschaltet.` : `Code ${c.code} eingeschaltet.`);
  const removeCode = (c: CouponCode) => { if (window.confirm(`Code ${c.code} löschen?`)) void run(() => deleteCouponCode(db, tenantId, c.id), `Code ${c.code} gelöscht.`); };
  const toggle = (p: Promotion) => run(() => setPromotionActive(db, tenantId, p.id, !p.isActive), p.isActive ? `„${p.name}“ ausgeschaltet.` : `„${p.name}“ eingeschaltet.`);
  const remove = (p: Promotion) => {
    if (window.confirm(`„${p.name}“${p.codes.length ? ' mit ihren Codes' : ''} löschen?`)) void run(() => deletePromotion(db, tenantId, p.id), 'Gelöscht.').then(ok => { if (ok && form?.id === p.id) open(null); });
  };

  // ⌘K "Coupon erstellen": a new coupon form once the promotions have loaded.
  useCommandIntent('newCoupon', () => open(newPromotionForm('coupon')), { ready: !!state?.canEdit && form === null && !busy });
  const description = 'Rabatte ohne Code (Aktionen) und mit Code (Coupons). Den Rabatt rechnet immer der Server, an der Kasse und in der Bestellung; hier stehen nur die Regeln.';
  if (loadFailed) return <div className="settings-page">
    <PageHeader title="Aktionen & Coupons" description={description} />
    <EmptyState icon="promotions" title="Aktionen konnten nicht geladen werden.">Bitte die Seite neu laden.</EmptyState></div>;
  if (!state) return null;
  const locked = !state.canEdit || busy;
  const sum = totals(state.promotions);
  const edit = (patch: Partial<PromotionForm>) => setForm(current => (current ? { ...current, ...patch } : current));
  const label = (id: string) => state.promotions.find(p => p.id === id)?.name ?? '—';

  const targetPicker = (exclude: boolean) => {
    const chosen = form!.targets.filter(t => t.exclude === exclude && t.role === 'qualifier');
    const taken = new Set(form!.targets.map(t => t.productId ?? `c:${t.categoryId}`));
    return <Field label={exclude ? 'Ausgenommen' : 'Nur für'} hint={exclude ? 'Diese Produkte oder Kategorien bekommen keinen Rabatt.'
      : 'Leer: alle Produkte. Eine Kategorie umfasst ihre Unterkategorien; ein Menü wählt man wie ein Produkt.'}>{id => <>
      {chosen.length > 0 && <ul className="promo-targets">{chosen.map(t => <li key={t.productId ?? t.categoryId}>{targetText(t, products, categories)}
        <button type="button" className="promo-target-remove" disabled={locked} aria-label={`${targetText(t, products, categories)} entfernen`}
          onClick={() => edit({ targets: form!.targets.filter(x => x !== t) })}>×</button></li>)}</ul>}
      <Select id={id} value="" disabled={locked} onChange={e => {
        const v = e.target.value; if (!v) return;
        edit({ targets: [...form!.targets, v.startsWith('c:') ? { productId: null, categoryId: v.slice(2), exclude, role: 'qualifier' } : { productId: v, categoryId: null, exclude, role: 'qualifier' }] });
      }}>
        <option value="">{exclude ? 'Ausnahme hinzufügen …' : 'Produkt, Menü oder Kategorie hinzufügen …'}</option>
        <optgroup label="Kategorien">{categories.filter(c => !taken.has(`c:${c.id}`)).map(c => <option key={c.id} value={`c:${c.id}`}>{c.name}</option>)}</optgroup>
        <optgroup label="Produkte">{products.filter(p => !menuIds.has(p.id) && !taken.has(p.id)).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
        <optgroup label="Menüs">{products.filter(p => menuIds.has(p.id) && !taken.has(p.id)).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
      </Select></>}</Field>;
  };

  // Kaufe X – bekomme Y gratis: one product (or category) to buy, and what comes free: the same product, another product or a category.
  const bxgyPicker = (role: 'qualifier' | 'reward') => <Field label={role === 'qualifier' ? 'Kunde kauft' : 'Gratis dazu'}
    hint={role === 'qualifier' ? 'Das Produkt, das die Aktion auslöst.' : 'Das günstigste passende Stück im Warenkorb ist gratis; fehlt es, fragt die Kasse, ob der Kunde es dazunimmt.'}>{id =>
    <Select id={id} value={bxgyPick(form!, role)} disabled={locked} onChange={e => edit({ targets: withBxgyPick(form!, role, e.target.value) })}>
      <option value="">{role === 'qualifier' ? 'Produkt wählen …' : 'Gleiches Produkt'}</option>
      <optgroup label="Produkte">{products.filter(p => !menuIds.has(p.id)).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
      <optgroup label="Menüs">{products.filter(p => menuIds.has(p.id)).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
      <optgroup label="Kategorien">{categories.map(c => <option key={c.id} value={`c:${c.id}`}>{c.name}</option>)}</optgroup>
    </Select>}</Field>;

  const codes = (p: Promotion) => <div className="promo-codes span-2">
    <h3>Codes</h3>
    {p.codes.length ? p.codes.map(c => <ListRow key={c.id} title={<code>{c.code}</code>} meta={codeUsesText(c)}
      trailing={<>
        <Switch label={c.isActive ? 'An' : 'Aus'} checked={c.isActive} disabled={locked} onChange={() => void toggleCode(p.id, c)} />
        {state.canEdit && <Button variant="ghost" size="sm" icon="edit" disabled={busy} onClick={() => { setDraft({ id: c.id, code: c.code, maxUses: c.maxUses == null ? '' : String(c.maxUses) }); setMessage(''); }}>Bearbeiten</Button>}
        {state.canEdit && c.deletable && <Button variant="danger" size="sm" icon="trash" disabled={busy} onClick={() => removeCode(c)}>Löschen</Button>}
      </>} />) : <p className="upsell-empty">Noch kein Code: Ohne aktiven Code gilt der Coupon nicht.</p>}
    {state.canEdit && <div className="form-grid promo-code-form">
      <Field label={draft.id ? 'Code ändern' : 'Neuer Code'} hint={draft.id && p.codes.find(c => c.id === draft.id)?.deletable === false ? 'Ein eingelöster Code behält seinen Text.' : 'Großbuchstaben ohne Leerzeichen, z. B. SOMMER10.'}>{id =>
        <input id={id} value={draft.code} maxLength={40} disabled={locked} placeholder="SOMMER10" onChange={e => setDraft({ ...draft, code: normalizeCode(e.target.value) })} />}</Field>
      <Field label="Einlösungen je Code (optional)" hint="Leer: nur die Limits der Aktion. 1 für einen Einmal-Code.">{id =>
        <input id={id} inputMode="numeric" value={draft.maxUses} disabled={locked} onChange={e => setDraft({ ...draft, maxUses: e.target.value })} />}</Field>
      <div className="span-2 promo-code-actions">
        {draft.id && <Button variant="secondary" size="sm" disabled={busy} onClick={() => setDraft(emptyDraft)}>Abbrechen</Button>}
        <Button variant="secondary" size="sm" busy={busy} onClick={() => void saveCode(p.id)}>{draft.id ? 'Code speichern' : '+ Code'}</Button>
      </div>
    </div>}
  </div>;

  const editing = form ? state.promotions.find(p => p.id === form.id) : undefined;
  const coupon = form?.trigger === 'coupon';
  const editor = <Sheet open={form !== null} onClose={() => open(null)} side="right" wide className="promo-sheet"
    dirty={JSON.stringify(form) !== JSON.stringify(openedForm)} error={error || undefined} note={message || undefined}
    title={form?.id ? `${coupon ? 'Coupon' : 'Aktion'} bearbeiten` : coupon ? 'Neuer Coupon' : 'Neue Aktion'}
    subtitle={form?.id ? form.name : coupon ? 'Gilt nur mit einem der Codes.' : 'Gilt ohne Code für jede passende Bestellung.'}
    footer={close => <><Button variant="secondary" disabled={busy} onClick={close}>{form?.id ? 'Schließen' : 'Abbrechen'}</Button>
      <Button busy={busy} disabled={!state.canEdit} onClick={() => void save()}>{coupon ? 'Coupon speichern' : 'Aktion speichern'}</Button></>}>
    {form && <>
      <div className="form-grid">
      <Field label="Name (intern)">{id => <input id={id} value={form.name} maxLength={120} disabled={locked} placeholder="z. B. Herbst 10 %" onChange={e => edit({ name: e.target.value })} />}</Field>
      <Field label="Bezeichnung im Shop" hint="So steht der Rabatt an der Kasse, auf der Bestellung und in der E-Mail.">{id =>
        <input id={id} value={form.publicLabel} maxLength={80} disabled={locked} placeholder="z. B. 10 % Herbstrabatt" onChange={e => edit({ publicLabel: e.target.value })} />}</Field>
      <Field label="Rabatt">{id => <Select id={id} value={form.type} disabled={locked}
        onChange={e => { const type = e.target.value as PromotionForm['type']; edit({ type, ...(type === 'free_delivery' ? { delivery: true } : {}) }); }}>
        {EDITABLE_TYPES.map(t => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}</Select>}</Field>
      {form.type === 'percent_off' && <Field label="Prozent" hint="Vom Betrag der rabattierten Produkte.">{id =>
        <input id={id} inputMode="decimal" value={form.percent} disabled={locked} placeholder="10" onChange={e => edit({ percent: e.target.value })} />}</Field>}
      {form.type === 'amount_off' && <Field label="Betrag in €" hint="Höchstens bis zum Wert der rabattierten Produkte.">{id =>
        <input id={id} inputMode="decimal" value={form.amount} disabled={locked} placeholder="5,00" onChange={e => edit({ amount: e.target.value })} />}</Field>}
      {form.type === 'free_delivery' && <p className="field-hint promo-note">Nimmt die Liefergebühr der Bestellung weg; gilt nur für Lieferungen.</p>}
      {form.type === 'buy_x_get_y' && <p className="field-hint promo-note">{valueText({ ...form, percent: null, amountCents: null })}. Jedes Angebot gilt für sich, sobald seine Bedingung erfüllt ist; ein Stück zählt nur für ein Angebot.</p>}
      <Field label="Mindestbestellwert in € (optional)" hint="Warenwert vor Rabatten, ohne Liefergebühr.">{id =>
        <input id={id} inputMode="decimal" value={form.minOrder} disabled={locked} placeholder="20,00" onChange={e => edit({ minOrder: e.target.value })} />}</Field>
      <div className="field"><span className="field-label">Bestellart</span><div className="promo-checks">
        <label><input type="checkbox" checked={form.pickup} disabled={locked || form.type === 'free_delivery'} onChange={e => edit({ pickup: e.target.checked })} /> Abholung</label>
        <label><input type="checkbox" checked={form.delivery} disabled={locked || form.type === 'free_delivery'} onChange={e => edit({ delivery: e.target.checked })} /> Lieferung</label>
      </div></div>
      <Field label="Beginn (optional)" hint="Leer: sofort.">{id => <input id={id} type="datetime-local" value={form.startsAt} disabled={locked} onChange={e => edit({ startsAt: e.target.value })} />}</Field>
      <Field label="Ende (optional)" hint="Leer: ohne Ende.">{id => <input id={id} type="datetime-local" value={form.endsAt} disabled={locked} onChange={e => edit({ endsAt: e.target.value })} />}</Field>
      {form.type === 'buy_x_get_y' && <>{bxgyPicker('qualifier')}{bxgyPicker('reward')}</>}
      {form.type !== 'free_delivery' && <>
        {form.type !== 'buy_x_get_y' && <>{targetPicker(false)}{targetPicker(true)}</>}
        <Field label="Menüs" hint="Menüs haben ihren eigenen Preis und sind sonst ausgenommen.">{id => <Select id={id} value={form.bundleRule} disabled={locked}
          onChange={e => edit({ bundleRule: e.target.value as PromotionForm['bundleRule'] })}>
          {(Object.keys(BUNDLE_RULE_LABELS) as PromotionForm['bundleRule'][]).map(r => <option key={r} value={r}>{BUNDLE_RULE_LABELS[r]}</option>)}</Select>}</Field>
      </>}
      <Field label="Für wen">{id => <Select id={id} value={form.audience} disabled={locked}
        onChange={e => edit({ audience: e.target.value as PromotionForm['audience'], newCustomerDays: '' })}>
        <option value="all">Alle Kunden</option><option value="new_customers">Nur Neukunden (mit Kundenkonto, erste Bestellung)</option></Select>}</Field>
      {form.audience === 'new_customers' && <Field label="Konto höchstens … Tage alt (optional)" hint="Leer: jedes Kundenkonto ohne frühere Bestellung.">{id =>
        <input id={id} inputMode="numeric" value={form.newCustomerDays} disabled={locked} placeholder="30" onChange={e => edit({ newCustomerDays: e.target.value })} />}</Field>}
      <Field label="Limit insgesamt (optional)" hint="Einlösungen aller Kunden zusammen. Stornierte und erstattete Bestellungen zählen nicht.">{id =>
        <input id={id} inputMode="numeric" value={form.usageLimitTotal} disabled={locked} placeholder="unbegrenzt" onChange={e => edit({ usageLimitTotal: e.target.value })} />}</Field>
      <Field label="Limit je Kunde (optional)" hint="Gleiches Kundenkonto, gleiche E-Mail oder gleiche Telefonnummer.">{id =>
        <input id={id} inputMode="numeric" value={form.usageLimitPerCustomer} disabled={locked} placeholder="unbegrenzt" onChange={e => edit({ usageLimitPerCustomer: e.target.value })} />}</Field>
      {form.id === null && form.trigger === 'coupon' && <Field label="Code" className="span-2" hint="Weitere Codes nach dem Speichern.">{id =>
        <input id={id} value={form.firstCode} maxLength={40} disabled={locked} placeholder="SOMMER10" onChange={e => edit({ firstCode: normalizeCode(e.target.value) })} />}</Field>}
      {form.trigger === 'automatic' && <Field label="Priorität" hint={`0 bis ${MAX_PRIORITY}, höher zuerst: Reihenfolge im Shop und beim Kombinieren; bei gleichem Rabatt gilt die höhere. Ein größerer Rabatt gewinnt trotzdem.`}>{id =>
        <input id={id} inputMode="numeric" value={form.priority} disabled={locked} placeholder="0" onChange={e => edit({ priority: e.target.value })} />}</Field>}
      {form.trigger === 'coupon' && <Switch className="span-2" label="Nur mit Kundenkonto" description="Gäste ohne Kundenkonto können den Code nicht einlösen; sie werden gebeten, sich anzumelden oder zu registrieren. Das Limit je Kunde gilt wie bisher (Kundenkonto, E-Mail, Telefonnummer)."
        checked={form.requiresAccount} disabled={locked} onChange={e => edit({ requiresAccount: e.target.checked })} />}
      <Switch className="span-2" label="Mit anderen kombinierbar" description="Kombinierbare Rabatte gelten zusammen. Ein nicht kombinierbarer gilt allein, wenn er mehr spart als alle kombinierbaren zusammen."
        checked={form.isCombinable} disabled={locked} onChange={e => edit({ isCombinable: e.target.checked })} />
      <Switch className="span-2" label={form.trigger === 'coupon' ? 'Coupon aktiv' : 'Aktion aktiv'} checked={form.isActive} disabled={locked} onChange={e => edit({ isActive: e.target.checked })} />
      {editing && editing.trigger === 'coupon' && codes(editing)}
    </div>
    </>}
  </Sheet>;

  const rules = state.promotions.filter(p => tab === 'all' || p.trigger === tab);
  const term = search.trim().toLowerCase();
  const statuses = [...new Set([...state.promotions.map(p => promotionStatus(p).label), ...(statusFilter ? [statusFilter] : [])])];
  const shown = rules.filter(p => (!statusFilter || promotionStatus(p).label === statusFilter)
    && (!term || [p.name, p.publicLabel, ...p.codes.map(c => c.code)].some(v => v.toLowerCase().includes(term))));
  const add = (trigger: PromotionTrigger) => open(newPromotionForm(trigger));
  const tabs = (Object.keys(TAB_LABELS) as Tab[]).map(id => ({ id, label: TAB_LABELS[id],
    count: id === 'all' ? state.promotions.length : id === 'automatic' || id === 'coupon' ? state.promotions.filter(p => p.trigger === id).length : null }));

  const ruleTable = <DataTable className="promo-table"
    toolbar={<>
      <TableSearch value={search} onChange={setSearch} placeholder="Name oder Code" />
      <Select aria-label="Status" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
        <option value="">Alle Status</option>{statuses.map(label => <option key={label} value={label}>{label}</option>)}</Select>
    </>}
    foot={rules.length > 0 && <span>{shown.length} von {rules.length}</span>}>
    {!rules.length ? <EmptyState icon="promotions" title={tab === 'coupon' ? 'Noch kein Coupon.' : tab === 'automatic' ? 'Noch keine Aktion.' : 'Noch keine Aktion und kein Coupon.'}
      action={state.canEdit && <Button icon="plus" onClick={() => add(tab === 'coupon' ? 'coupon' : 'automatic')}>{tab === 'coupon' ? 'Coupon anlegen' : 'Aktion anlegen'}</Button>}>
      {TAB_HINTS[tab === 'coupon' ? 'coupon' : 'automatic']}</EmptyState>
      : !shown.length ? <EmptyState icon="search" title="Keine Treffer." action={<Button variant="secondary" onClick={() => { setSearch(''); setStatusFilter(''); }}>Filter zurücksetzen</Button>}>
        Nichts passt zu Suche und Status.</EmptyState>
      : <table className="tbl tbl-stack">
        <thead><tr><th>Name</th><th>Art</th><th>Rabatt</th><th>Bedingung</th><th>Status</th><th className="num">Einlösungen</th><th className="num">Rabatt gesamt</th>
          <th className="w0"><span className="sr-only">Aktionen</span></th></tr></thead>
        <tbody>{shown.map(p => {
          const status = promotionStatus(p);
          const more = [
            ...(p.trigger === 'coupon' && state.canEdit && isEditable(p) ? [{ label: 'Codes verwalten', onSelect: () => open(promotionForm(p)) }] : []),
            ...(state.canEdit && p.deletable ? [{ label: 'Löschen', danger: true, onSelect: () => remove(p) }] : []),
          ];
          return <tr key={p.id} className={form?.id === p.id ? 'selected' : undefined}>
            <td><span className="strong">{p.name}</span>
              <span className="sub">„{p.publicLabel}“{p.trigger === 'coupon' && <> · {p.codes.length
                ? p.codes.map((c, i) => <span key={c.id}>{i > 0 && ' '}<code className={c.isActive ? undefined : 'code-off'}>{c.code}</code></span>) : 'noch kein Code'}</>}</span></td>
            <td className="m-inline">{p.trigger === 'coupon' ? 'Coupon' : 'Aktion'}</td>
            <td className="m-inline">{valueText(p)}</td>
            <td className="hide-m muted promo-cond" title={rulesText(p, products, categories)}>{rulesText(p, products, categories)}</td>
            <td className="m-right"><StatusBadge tone={status.tone} dot>{status.label}</StatusBadge></td>
            <td className="num m-inline" title={usesText(p)}>{p.uses}×</td>
            <td className="num hide-m">{p.discountCents ? euro(p.discountCents) : '—'}</td>
            <td className="w0"><div className="acts">
              <Switch className="switch-bare" label={<span className="sr-only">{p.name} {p.isActive ? 'ausschalten' : 'einschalten'}</span>} checked={p.isActive} disabled={locked} onChange={() => void toggle(p)} />
              {state.canEdit && isEditable(p) && <button type="button" className="icon-btn" aria-label={`${p.name} bearbeiten`} title="Bearbeiten" disabled={busy} onClick={() => open(promotionForm(p))}><Icon name="edit" size={16} /></button>}
              {more.length > 0 && <Menu label={`Mehr: ${p.name}`} items={more} />}
            </div></td>
          </tr>;
        })}</tbody>
      </table>}
  </DataTable>;

  const usesTable = <DataTable className="promo-table"
    toolbar={<Select aria-label="Aktion" value={filter} onChange={e => setFilter(e.target.value)}>
      <option value="">Alle Aktionen und Coupons</option>{state.promotions.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>}
    foot={uses && uses.rows.length > 0 && <><span>{uses.rows.length} {uses.rows.length === 1 ? 'Einlösung' : 'Einlösungen'}{uses.hasMore ? ' geladen' : ''}</span>
      {uses.hasMore && <Button variant="secondary" size="sm" busy={uses.loading} onClick={() => void showUses(uses.rows.length)}>Mehr laden</Button>}</>}>
    {uses?.failed ? <EmptyState compact title="Einlösungen konnten nicht geladen werden." />
      : !uses ? <EmptyState compact title="Lädt …" />
      : !uses.rows.length ? <EmptyState icon="promotions" title="Noch keine Einlösung.">{TAB_HINTS.uses}</EmptyState>
      : <table className="tbl tbl-stack">
        <thead><tr><th>Bestellung</th><th>Rabatt</th><th>Code</th><th className="num">Bestellwert</th><th className="num">Rabatt</th></tr></thead>
        <tbody>{uses.rows.map(r => {
          const note = redemptionNote(r);
          const order = r.orderNumber != null ? `Nr. ${r.orderNumber}` : 'Bestellung';
          return <tr key={r.id}>
            <td>{onOpenOrder ? <button type="button" className="text-link strong" title={redemptionText(r)} onClick={() => onOpenOrder(r.orderId)}>{order}</button> : <span className="strong">{order}</span>}
              <span className="sub">{day(r.createdAt)}{!filter && ` · ${label(r.promotionId)}`}</span></td>
            <td>{r.label}{note && <span className="sub upsell-warning">{note}</span>}</td>
            <td className="m-inline">{r.code ? <code>{r.code}</code> : '—'}</td>
            <td className="num m-inline">{euro(r.orderTotalCents)}</td>
            <td className="num m-right strong">{redemptionAmount(r)}</td>
          </tr>;
        })}</tbody>
      </table>}
  </DataTable>;

  const creditTable = <DataTable className="promo-table"
    foot={credit && credit !== 'failed' && <><span>Offenes Guthaben gesamt</span><strong className="tnum">{signedEuro(credit.totalCents)}</strong></>}>
    {credit === 'failed' ? <EmptyState compact title="Guthaben konnte nicht geladen werden." />
      : !credit ? <EmptyState compact title="Lädt …" />
      : !credit.accounts.length ? <EmptyState icon="card" title="Kein Kundenkonto hat Guthaben.">{TAB_HINTS.credit}</EmptyState>
      : <table className="tbl tbl-stack">
        <thead><tr><th>Kunde</th><th>Buchungen</th><th className="num">Guthaben</th></tr></thead>
        <tbody>{credit.accounts.map(a => <tr key={a.customerId}>
          <td className="strong">{a.name}</td>
          <td className="m-inline muted">{creditMeta(a)}</td>
          <td className="num m-right strong">{signedEuro(a.balanceCents)}</td>
        </tr>)}</tbody>
      </table>}
  </DataTable>;

  return <div className="settings-page promo-page">
    <PageHeader title="Aktionen & Coupons" description={description}
      actions={state.canEdit && <><Button variant="secondary" icon="promotions" disabled={busy} onClick={() => add('coupon')}>Coupon</Button>
        <Button icon="plus" disabled={busy} onClick={() => add('automatic')}>Aktion</Button></>} />
    <div className="key-figures">
      <KeyFigure label="Laufen gerade" value={sum.running} hint={`von ${state.promotions.length} Aktionen und Coupons`} />
      <KeyFigure label="Eingelöst" value={sum.uses} hint="ohne stornierte und erstattete Bestellungen" />
      <KeyFigure label="Rabatt gesamt" value={euro(sum.discountCents)} hint="Ware und Lieferung" />
    </div>
    <Tabs className="page-tabs" label="Aktionen & Coupons" tabs={tabs} value={tab} onChange={t => { setTab(t); setStatusFilter(''); }} panelId={panelId} />
    <section {...tabPanelProps(panelId, tab)}>
      {form === null && error && <Notice tone="danger">{error}</Notice>}
      {form === null && message && <Notice tone="ok">{message}</Notice>}
      {(tab === 'uses' || tab === 'credit') && <p className="tab-hint">{TAB_HINTS[tab]}</p>}
      {tab === 'uses' ? usesTable : tab === 'credit' ? creditTable : ruleTable}
    </section>
    {editor}
  </div>;
}
