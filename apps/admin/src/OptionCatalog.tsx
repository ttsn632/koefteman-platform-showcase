import { useEffect, useMemo, useState } from 'react';
import { supabase } from './main';
import {
  centsText, euro, groupForm, groupProblem, moveItem, newGroupForm, onceEach, optionCharge, productPrice, ruleSummary, saveOptionGroup, setMultiple, setSource,
  toggleInMenus, toggleOffered, toggleProduct, updateItem, withCategory, MAX_UNITS,
  type CatalogCategory, type CatalogProduct, type GroupForm, type GroupLink, type OptionGroupRow, type OptionItemRow,
} from './optionGroupModel';
import { OptionImageBulk, OptionImageCell } from './OptionImages';
import { optionImageTargets } from './optionImageModel';
import { PRODUCT_IMAGE_COLUMNS } from './productImage';
import { optionProductNote } from './productStatus';
import { isManager, type Role } from './roleModel';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import Field, { Select } from './ui/Field';
import ListRow from './ui/ListRow';
import Notice from './ui/Notice';
import Panel from './ui/Panel';
import Segmented from './ui/Segmented';
import Sheet from './ui/Sheet';
import StatusBadge from './ui/StatusBadge';
import Switch from './ui/Switch';

// Sortiment → Extras & Optionen (docs/OPTION_RULES.md): option groups such as "Sauce wählen", "Getränk dazu" or
// "Größe". Every option is a catalog product, so price, VAT, allergens and the till stay with the product. Saved through
// the audited save_option_group_v1 (owners and admins; the same RPC serves API and AI clients). Deleting a group is a
// plain delete (its options and product links go with it).
export default function OptionCatalog({ tenantId, role, onChange }: { tenantId: string; role: Role | null; onChange?: () => void }) {
  const db = supabase as any;
  const [groups, setGroups] = useState<OptionGroupRow[]>([]);
  const [items, setItems] = useState<OptionItemRow[]>([]);
  const [links, setLinks] = useState<GroupLink[]>([]);
  const [products, setProducts] = useState<CatalogProduct[]>([]);
  const [categories, setCategories] = useState<CatalogCategory[]>([]);
  const [form, setForm] = useState<GroupForm | null>(null);
  // The form as opened: closing a changed one asks before discarding it.
  const [opened, setOpened] = useState<GroupForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [bulkImages, setBulkImages] = useState(false);
  const canEditImages = role !== null && isManager(role);

  async function load() {
    const [g, i, l, p, c] = await Promise.all([
      db.from('product_option_groups').select('*').eq('tenant_id', tenantId).eq('kind', 'options').order('sort_order').order('name'),
      db.from('product_option_group_items').select('*').eq('tenant_id', tenantId).order('sort_order'),
      db.from('product_option_group_products').select('group_id, product_id, show_in_menus').eq('tenant_id', tenantId),
      db.from('products').select(`id, name, category_id, price_cents, selling_price_gross_cents, image_url, is_available, is_sold_out, ${PRODUCT_IMAGE_COLUMNS}`).eq('tenant_id', tenantId).order('sort_order').order('name'),
      db.from('categories').select('id, name, is_active').eq('tenant_id', tenantId).order('sort_order').order('name'),
    ]);
    const failed = [g, i, l, p, c].find(r => r.error);
    if (failed) { setError(failed.error.message); return; }
    setGroups(g.data ?? []); setItems(i.data ?? []); setLinks(l.data ?? []); setProducts(p.data ?? []); setCategories(c.data ?? []); setError('');
  }
  useEffect(() => { setForm(null); setMessage(''); void load(); }, [tenantId]);

  function open(row?: OptionGroupRow) {
    const next = row ? groupForm(row, items, links, products) : newGroupForm();
    setForm(next); setOpened(next); setProblem(''); setMessage(''); setConfirmDelete(false);
  }
  const close = () => { if (!saving) { setForm(null); setProblem(''); setConfirmDelete(false); } };

  async function save() {
    if (!form) return;
    const issue = groupProblem(form, products);
    if (issue) { setProblem(issue); return; }
    setSaving(true); setProblem('');
    try {
      await saveOptionGroup(db, tenantId, form);
      onChange?.();
      await load();
      setForm(null); setMessage(`„${form.name.trim()}“ gespeichert.`);
    } catch (e) { setProblem(e instanceof Error ? e.message : 'Speichern fehlgeschlagen.'); }
    finally { setSaving(false); }
  }
  async function remove() {
    if (!form?.id) return;
    setSaving(true);
    const result = await db.from('product_option_groups').delete().eq('tenant_id', tenantId).eq('id', form.id);
    setSaving(false);
    if (result.error) { setProblem(result.error.message); return; }
    setMessage(`„${form.name.trim()}“ gelöscht.`); setForm(null); onChange?.(); await load();
  }

  const dirty = form !== null && JSON.stringify(form) !== JSON.stringify(opened);
  const categoryName = (id: string | null) => categories.find(c => c.id === id)?.name ?? '';
  return <div className="option-groups-page">
    <div className="tab-intro"><div>
      <p>Auswahlgruppen wie „Sauce wählen“, „Getränk dazu“ oder „Größe“. Jede Option ist ein Produkt aus dem Sortiment, so bleiben Preis, MwSt., Allergene und Kasse beim Produkt.</p></div>
      <span className="option-groups-actions">
        {canEditImages && <Button variant="secondary" onClick={() => setBulkImages(true)}>Bilder zuordnen</Button>}
        <Button onClick={() => open()}>Neue Optionsgruppe</Button></span></div>
    {error && <Notice tone="danger">{error}</Notice>}
    {message && <Notice tone="ok">{message}</Notice>}
    <Panel className="option-groups-list">
      {groups.length ? groups.map(g => {
        const count = items.filter(i => i.group_id === g.id && i.is_active).length, used = links.filter(l => l.group_id === g.id).length;
        return <ListRow key={g.id} onClick={() => open(g)} title={g.name}
          meta={[ruleSummary(g), `${count} ${count === 1 ? 'Option' : 'Optionen'}`, g.source_category_id ? `alle aus „${categoryName(g.source_category_id)}“` : '',
            used ? `bei ${used} ${used === 1 ? 'Produkt' : 'Produkten'}` : 'noch bei keinem Produkt'].filter(Boolean).join(' · ')}
          trailing={<StatusBadge tone={g.is_active ? 'ok' : 'neutral'}>{g.is_active ? 'Aktiv' : 'Inaktiv'}</StatusBadge>} />;
      }) : <EmptyState title="Noch keine Optionsgruppe" action={<Button onClick={() => open()}>Neue Optionsgruppe</Button>}>
        Zum Beispiel „Sauce wählen“ mit einer Sauce inklusive oder „Getränk dazu“ für alle Köfte.</EmptyState>}
    </Panel>
    <Sheet open={form !== null} onClose={close} dirty={dirty} error={problem} wide side="right" title={form?.id ? 'Optionsgruppe bearbeiten' : 'Neue Optionsgruppe'}
      footer={requestClose => form && <div className="option-group-footer">
        {form.id && (confirmDelete
          ? <span className="option-group-delete"><span>Gruppe wirklich löschen?</span><Button variant="danger" size="sm" busy={saving} onClick={() => void remove()}>Löschen</Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(false)}>Abbrechen</Button></span>
          : <Button variant="danger" size="sm" onClick={() => setConfirmDelete(true)}>Gruppe löschen</Button>)}
        <span className="option-group-footer-actions"><Button variant="ghost" onClick={requestClose}>Abbrechen</Button><Button busy={saving} onClick={() => void save()}>Speichern</Button></span>
      </div>}>
      {form && role && !isManager(role) && <Notice tone="info">Nur Inhaber und Admins können Optionsgruppen speichern.</Notice>}
      {form && <OptionGroupEditor form={form} setForm={next => { setForm(next); setProblem(''); }} products={products} categories={categories}
        images={{ db, tenantId, canEdit: canEditImages, onChanged: () => { onChange?.(); return load(); } }} />}
    </Sheet>
    {canEditImages && <OptionImageBulk open={bulkImages} onClose={() => setBulkImages(false)} db={db} tenantId={tenantId}
      targets={optionImageTargets(groups, items, products)} products={products} onChanged={() => { onChange?.(); return load(); }} />}
  </div>;
}

type EditorImages = { db: any; tenantId: string; canEdit: boolean; onChanged: () => Promise<void> };
function OptionGroupEditor({ form, setForm, products, categories, images }:
  { form: GroupForm; setForm: (form: GroupForm) => void; products: CatalogProduct[]; categories: CatalogCategory[]; images: EditorImages }) {
  const [search, setSearch] = useState('');
  const byId = useMemo(() => new Map(products.map(p => [p.id, p])), [products]);
  const max = form.multiple ? form.maxSelections : 1;
  const number = (text: string, empty: number) => (text.trim() === '' ? empty : Number(text));
  const candidates = form.source === 'products' ? products.filter(p => p.category_id === form.categoryId && !form.items.some(i => i.productId === p.id)) : [];
  const offeredWith = products.filter(p => !search.trim() || p.name.toLowerCase().includes(search.trim().toLowerCase()));
  return <div className="option-group-editor">
    <section>
      <h3>Gruppe</h3>
      <Field label="Name">{id => <input id={id} autoFocus value={form.name} maxLength={80} placeholder="z. B. Sauce wählen" onChange={e => setForm({ ...form, name: e.target.value })} />}</Field>
      <Field label="Beschreibung im Shop" hint="Optional, steht unter dem Namen der Gruppe.">
        {id => <textarea id={id} rows={2} maxLength={300} value={form.description} placeholder="z. B. Alle Saucen hausgemacht" onChange={e => setForm({ ...form, description: e.target.value })} />}</Field>
      <Switch label="Aktiv" description="Eine inaktive Gruppe zeigt der Shop nicht." checked={form.isActive} onChange={e => setForm({ ...form, isActive: e.target.checked })} />
    </section>
    <section>
      <h3>Auswahl</h3>
      <Segmented label="Auswahl" value={form.multiple ? 'multiple' : 'single'} onChange={v => setForm(setMultiple(form, v === 'multiple'))}
        options={[{ value: 'single', label: 'Einfachauswahl' }, { value: 'multiple', label: 'Mehrfachauswahl' }]} />
      <Switch label="Pflichtauswahl" description="Ohne Auswahl kommt das Produkt nicht in den Warenkorb." checked={form.isRequired} onChange={e => setForm({ ...form, isRequired: e.target.checked })} />
      <div className="option-group-numbers">
        {form.multiple && <Field label="Mindestens" hint={form.isRequired ? 'Bei Pflicht mindestens 1.' : '0 = optional.'}>
          {id => <input id={id} type="number" min={0} max={MAX_UNITS} value={form.minSelections} onChange={e => setForm({ ...form, minSelections: number(e.target.value, 0) })} />}</Field>}
        {form.multiple && <Field label="Höchstens" hint="Leer = beliebig viele. Mehrfach gewählte Optionen zählen einzeln.">
          {id => <input id={id} type="number" min={1} max={MAX_UNITS} value={form.maxSelections ?? ''} onChange={e => setForm({ ...form, maxSelections: e.target.value.trim() === '' ? null : Number(e.target.value) })} />}</Field>}
        <Field label="Inklusive" hint="Die zuerst gewählten Optionen sind gratis, jede weitere kostet ihren Aufpreis. Am besten kosten alle Optionen der Gruppe gleich viel.">
          {id => <input id={id} type="number" min={0} max={max ?? MAX_UNITS} value={form.freeSelectionCount} onChange={e => setForm({ ...form, freeSelectionCount: number(e.target.value, 0) })} />}</Field>
      </div>
      <Switch label="Weitere Optionen kosten Aufpreis" description="Aus: Jede Option dieser Gruppe ist gratis." checked={form.chargeAdditional} onChange={e => setForm({ ...form, chargeAdditional: e.target.checked })} />
    </section>
    <section>
      <h3>Darstellung im Shop</h3>
      <Switch label="Bilder anzeigen" description="Zeigt bei jeder Option das Bild ihres Produkts." checked={form.showImages} onChange={e => setForm({ ...form, showImages: e.target.checked })} />
      <Switch label="Beschreibungen anzeigen" description="Zeigt bei jeder Option die Beschreibung ihres Produkts." checked={form.showDescriptions} onChange={e => setForm({ ...form, showDescriptions: e.target.checked })} />
    </section>
    <section>
      <h3>Optionen</h3>
      <Segmented label="Quelle der Optionen" value={form.source} onChange={v => setForm(setSource(form, v, products))}
        options={[{ value: 'products', label: 'Produkte auswählen' }, { value: 'category', label: 'Ganze Kategorie' }]} />
      <Field label="Kategorie" hint={form.source === 'category' ? 'Jedes Produkt dieser Kategorie ist eine Option; neue Produkte kommen von selbst dazu.' : 'Zeigt die Produkte dieser Kategorie zum Hinzufügen.'}>
        {id => <Select id={id} value={form.categoryId} onChange={e => setForm(withCategory(form, e.target.value, products))}>
          <option value="">Kategorie wählen …</option>{categories.map(c => <option key={c.id} value={c.id}>{c.name}{c.is_active ? '' : ' (inaktiv)'}</option>)}</Select>}</Field>
      {form.source === 'products' && form.categoryId && <div className="option-group-candidates">
        {candidates.map(p => <Button key={p.id} variant="secondary" size="sm" onClick={() => setForm(toggleProduct(form, p.id))}>+ {p.name}</Button>)}
        {!candidates.length && <span>Alle Produkte dieser Kategorie sind schon Optionen.</span>}</div>}
      {form.items.length > 0 && <div className="product-table-wrap"><table className="product-table option-items-table">
        <thead><tr><th>Option</th><th>Bild</th><th>Aufpreis</th>{form.multiple && <th>Max. pro Option</th>}<th>Vorausgewählt</th><th>Aktiv</th><th><span className="sr-only">Reihenfolge</span></th></tr></thead>
        <tbody>{form.items.map((item, index) => {
          const p = byId.get(item.productId);
          return <tr key={item.productId}>
            <td><strong>{p?.name ?? 'Unbekanntes Produkt'}</strong><small>Produktpreis {euro(productPrice(p))}{optionProductNote(p)}</small></td>
            <td><OptionImageCell db={images.db} tenantId={images.tenantId} product={p} canEdit={images.canEdit} onChanged={images.onChanged} /></td>
            <td><input className="option-surcharge" inputMode="decimal" aria-label={`Aufpreis ${p?.name ?? ''}`} placeholder={centsText(productPrice(p))} value={item.surcharge}
              onChange={e => setForm(updateItem(form, item.productId, { surcharge: e.target.value }))} /><small>{form.chargeAdditional ? `im Shop ${euro(optionCharge(form, item, p))}` : 'gratis'}</small></td>
            {form.multiple && <td><input className="option-quantity" type="number" min={1} max={max ?? MAX_UNITS} aria-label={`${p?.name ?? ''} max. pro Option`} value={item.maxQuantity}
              onChange={e => setForm(updateItem(form, item.productId, { maxQuantity: number(e.target.value, 1) }))} /><small>{item.maxQuantity > 1 ? 'mehrfach' : 'einmal'}</small></td>}
            <td><input className="table-check" type="checkbox" aria-label={`${p?.name ?? ''} vorausgewählt`} checked={item.defaultSelected} onChange={e => setForm(updateItem(form, item.productId, { defaultSelected: e.target.checked }))} /></td>
            <td><input className="table-check" type="checkbox" aria-label={`${p?.name ?? ''} aktiv`} checked={item.isActive} onChange={e => setForm(updateItem(form, item.productId, { isActive: e.target.checked }))} /></td>
            <td><div className="option-row-actions">
              <Button variant="ghost" size="sm" aria-label={`${p?.name ?? ''} nach oben`} disabled={index === 0} onClick={() => setForm(moveItem(form, item.productId, -1))}>↑</Button>
              <Button variant="ghost" size="sm" aria-label={`${p?.name ?? ''} nach unten`} disabled={index === form.items.length - 1} onClick={() => setForm(moveItem(form, item.productId, 1))}>↓</Button>
              {form.source === 'products' && <Button variant="ghost" size="sm" onClick={() => setForm(toggleProduct(form, item.productId))}>Entfernen</Button>}
            </div></td>
          </tr>;
        })}</tbody></table></div>}
      {form.items.length > 0 && <p className="option-group-note">Bild: das Foto des Produkts der Option, am besten quadratisch auf weißem Hintergrund.
        Es wird sofort gespeichert und erscheint überall, wo das Produkt gezeigt wird (Theke, Küche{form.showImages ? ', Shop' : '; im Shop erst mit „Bilder anzeigen“'}).
        Ohne Bild erscheint die Option als Text.</p>}
      {onceEach(form) && <p className="option-group-note">Jede Option ist nur einmal wählbar: „Höchstens“ zählt alle Optionen der Gruppe zusammen. Soll eine Option mehrfach gehen (z. B. 3× Extra Fleisch), bei ihr „Max. pro Option“ erhöhen.</p>}
    </section>
    <section>
      <h3>Angeboten bei</h3>
      <p className="option-group-note">Bei welchen Produkten der Shop diese Gruppe zeigt, z. B. „Getränk dazu“ bei allen Köfte. {form.productIds.length} ausgewählt.
        Ohne „auch bei Combos und Menüs anzeigen“ zeigt der Shop die Gruppe nur, wenn das Produkt einzeln bestellt wird, nicht im Menü.</p>
      <input className="option-group-search" type="search" aria-label="Produkte suchen" placeholder="Produkte suchen …" value={search} onChange={e => setSearch(e.target.value)} />
      <div className="option-group-products">{categories.concat([{ id: '', name: 'Ohne Kategorie', is_active: true }]).map(c => {
        const inCategory = offeredWith.filter(p => (p.category_id ?? '') === c.id);
        return inCategory.length > 0 && <fieldset key={c.id || 'none'}><legend>{c.name}</legend>{inCategory.map(p => <div key={p.id} className="option-group-offered">
          <label className="checkbox-label"><input type="checkbox" checked={form.productIds.includes(p.id)} onChange={() => setForm(toggleOffered(form, p.id))} /> {p.name}</label>
          {form.productIds.includes(p.id) && <label className="checkbox-label option-group-in-menus"><input type="checkbox" aria-label={`${p.name}: auch bei Combos und Menüs anzeigen`}
            checked={form.menuProductIds.includes(p.id)} onChange={() => setForm(toggleInMenus(form, p.id))} /> auch bei Combos und Menüs anzeigen</label>}
        </div>)}</fieldset>;
      })}</div>
    </section>
  </div>;
}
