import { useEffect, useState, type FormEvent } from 'react';
import {
  EMPTY_FORM, NAME_MAX, PURCHASE_UNITS, SUPPLIER_MAX, UNIT_LABELS, deleteIngredient, euro, filterIngredients, formOf, ingredientCountText,
  ingredientFormProblem, loadIngredients, purchaseText, saveIngredient, sortIngredients, unitPriceText,
  type Ingredient, type IngredientForm, type PurchaseUnit,
} from './ingredientModel';
import { isManager, type Role } from './roleModel';
import Button from './ui/Button';
import DataTable, { TableSearch } from './ui/DataTable';
import EmptyState from './ui/EmptyState';
import Field, { Select } from './ui/Field';
import Icon from './ui/Icon';
import Notice from './ui/Notice';
import PageHeader from './ui/PageHeader';
import Sheet from './ui/Sheet';
import StatusBadge from './ui/StatusBadge';

// Verwaltung -> Zutaten (docs/ZUTATEN.md): the ingredients the business buys (not its products) as a table: name,
// what one purchase is (quantity and unit), its gross price from the supplier, the price per kg / l / piece / pack and the
// supplier. "+ Zutat" and the pencil open the edit panel; the owner or an admin enters the gross prices there by hand.
// Only owners and admins see the page (roleModel.ts); employees get it later. Same audited RPCs an API client calls
// (ingredientModel.ts); nothing here changes a product, its price or its EK.
export default function Ingredients({ db, tenantId, role }: { db: any; tenantId: string; role: Role | null }) {
  const [list, setList] = useState<Ingredient[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<{ id: string | null; form: IngredientForm; opened: IngredientForm } | null>(null);
  const [problem, setProblem] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [message, setMessage] = useState('');
  const manager = isManager(role);

  async function load() {
    setLoadError('');
    try { setList(await loadIngredients(db, tenantId)); }
    catch (e) { setLoadError(e instanceof Error ? e.message : 'Die Zutaten konnten nicht geladen werden.'); }
  }
  useEffect(() => { setList(null); setSearch(''); setEditing(null); setMessage(''); if (manager) void load(); }, [tenantId, manager]);

  const open = (id: string | null, form: IngredientForm) => { setEditing({ id, form, opened: form }); setProblem(''); setConfirmDelete(false); setMessage(''); };
  const close = () => { setEditing(null); setProblem(''); setConfirmDelete(false); };
  const edit = (patch: Partial<IngredientForm>) => { if (editing) { setEditing({ ...editing, form: { ...editing.form, ...patch } }); setProblem(''); } };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!editing || saving) return;
    const p = ingredientFormProblem(editing.form, list ?? [], editing.id);
    if (p) { setProblem(p); return; }
    setSaving(true);
    try {
      const saved = await saveIngredient(db, tenantId, editing.id, editing.form);
      setList(current => sortIngredients([...(current ?? []).filter(i => i.id !== saved.id), saved]));
      setMessage(editing.id ? `„${saved.name}“ gespeichert.` : `„${saved.name}“ angelegt.`);
      close();
    } catch (error) { setProblem(error instanceof Error ? error.message : 'Nicht gespeichert. Bitte erneut versuchen.'); }
    finally { setSaving(false); }
  }

  async function remove() {
    if (!editing?.id || saving) return;
    const { id } = editing;
    const name = list?.find(i => i.id === id)?.name ?? editing.opened.name;
    setSaving(true);
    try {
      await deleteIngredient(db, tenantId, id);
      setList(current => (current ?? []).filter(i => i.id !== id));
      setMessage(`„${name}“ gelöscht.`);
      close();
    } catch (error) { setProblem(error instanceof Error ? error.message : 'Nicht gelöscht. Bitte erneut versuchen.'); setConfirmDelete(false); }
    finally { setSaving(false); }
  }

  const description = 'Alles, was ihr einkauft (nicht die Produkte): Einheit, Menge und Bruttopreis vom Lieferanten. Die Preise tragt ihr einmal von Hand ein; sie sind die Grundlage für die spätere Kalkulation je Produkt.';
  if (!manager) return <div className="ingredients-page">
    <PageHeader title="Zutaten" />
    <EmptyState icon="lock" title="Zutaten pflegen nur Inhaber und Admins.">Die Liste wird später auch für Mitarbeiter freigegeben.</EmptyState>
  </div>;

  const shown = list ? filterIngredients(list, search) : [];
  const dirty = editing !== null && JSON.stringify(editing.form) !== JSON.stringify(editing.opened);
  const form = editing?.form;
  return <div className="ingredients-page">
    <PageHeader title="Zutaten" description={description}
      actions={<Button icon="plus" onClick={() => open(null, EMPTY_FORM)}>Zutat</Button>} />
    {message && <Notice tone="ok">{message}</Notice>}
    <DataTable className="ingredients-table"
      toolbar={<TableSearch value={search} onChange={setSearch} placeholder="Zutat oder Lieferant suchen" />}
      banner={loadError && <div className="tbl-banner"><Notice tone="danger" action={<Button variant="secondary" size="sm" onClick={() => void load()}>Erneut laden</Button>}>{loadError}</Notice></div>}
      foot={list && list.length > 0 && <span>{search.trim() ? `${shown.length} von ${ingredientCountText(list)}` : ingredientCountText(list)}</span>}>
      {!list ? (!loadError && <EmptyState compact title="Lädt …" />)
        : list.length === 0 ? <EmptyState icon="ingredients" title="Noch keine Zutaten."
          action={<Button variant="secondary" icon="plus" onClick={() => open(null, EMPTY_FORM)}>Erste Zutat anlegen</Button>}>
          Lege an, was ihr einkauft, z. B. „Rinderhack, 10 kg, 89,90 €“.</EmptyState>
        : shown.length === 0 ? <EmptyState icon="search" title="Keine Treffer.">Keine Zutat passt zur Suche.</EmptyState>
        : <table className="tbl tbl-stack ingredients-tbl">
          <thead><tr><th>Zutat</th><th>Einkauf</th><th className="num">Bruttopreis</th><th className="num">Je Einheit</th><th>Lieferant</th>
            <th className="w0"><span className="sr-only">Aktionen</span></th></tr></thead>
          <tbody>{shown.map(i => {
            const perUnit = unitPriceText(i);
            return <tr key={i.id}>
              <td className="strong">{i.name}</td>
              <td className="m-inline">{purchaseText(i)}</td>
              <td className="num m-right">{i.grossPriceCents === null ? <StatusBadge tone="warn">Preis fehlt</StatusBadge> : euro(i.grossPriceCents)}</td>
              <td className="num m-inline">{perUnit ?? <span className="muted">—</span>}</td>
              <td className="m-inline">{i.supplier ?? <span className="muted">—</span>}</td>
              <td className="w0"><div className="acts">
                <button type="button" className="icon-btn" aria-label={`„${i.name}“ bearbeiten`} title={`„${i.name}“ bearbeiten`}
                  onClick={() => open(i.id, formOf(i))}><Icon name="edit" size={16} /></button>
              </div></td>
            </tr>;
          })}</tbody>
        </table>}
    </DataTable>
    <Sheet open={editing !== null} onClose={close} dirty={dirty} error={problem} title={editing?.id ? 'Zutat bearbeiten' : 'Neue Zutat'}
      subtitle={editing?.id ? editing.opened.name : undefined} onSubmit={e => void save(e)} className="ingredient-edit"
      note={editing && !confirmDelete ? 'Bruttopreis: was ein Einkauf beim Lieferanten mit MwSt. kostet.' : undefined}
      footer={requestClose => confirmDelete
        ? <><span className="sheet-note">„{editing?.opened.name}“ wirklich löschen?</span>
          <Button variant="ghost" disabled={saving} onClick={() => setConfirmDelete(false)}>Abbrechen</Button>
          <Button variant="danger" busy={saving} onClick={() => void remove()}>Löschen</Button></>
        : <>{editing?.id && <Button variant="danger" icon="trash" disabled={saving} onClick={() => setConfirmDelete(true)}>Löschen</Button>}
          <Button variant="ghost" onClick={requestClose}>Abbrechen</Button><Button type="submit" busy={saving}>Speichern</Button></>}>
      {form && <div className="ingredient-edit-fields">
        <Field label="Name">{id => <input id={id} autoFocus required maxLength={NAME_MAX} placeholder="z. B. Rinderhack" value={form.name}
          onChange={e => edit({ name: e.target.value })} />}</Field>
        <div className="form-grid">
          <Field label="Menge" hint="Wie viel ein Einkauf ist, z. B. 10 oder 0,5.">{(id, describedBy) => <input id={id} aria-describedby={describedBy}
            inputMode="decimal" value={form.quantity} onChange={e => edit({ quantity: e.target.value })} />}</Field>
          <Field label="Einheit">{id => <Select id={id} value={form.purchaseUnit} onChange={e => edit({ purchaseUnit: e.target.value as PurchaseUnit })}>
            {PURCHASE_UNITS.map(u => <option key={u} value={u}>{UNIT_LABELS[u]}</option>)}</Select>}</Field>
        </div>
        <Field label="Bruttopreis in €" hint="Leer lassen, wenn der Preis noch fehlt.">{(id, describedBy) => <input id={id} aria-describedby={describedBy}
          inputMode="decimal" placeholder="z. B. 89,90" value={form.price} onChange={e => edit({ price: e.target.value })} />}</Field>
        <Field label="Lieferant" hint="Optional.">{(id, describedBy) => <input id={id} aria-describedby={describedBy} maxLength={SUPPLIER_MAX}
          placeholder="z. B. Metro" value={form.supplier} onChange={e => edit({ supplier: e.target.value })} />}</Field>
      </div>}
    </Sheet>
  </div>;
}
