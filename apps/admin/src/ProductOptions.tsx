import { useEffect, useState } from 'react';
import { supabase } from './main';

type Group = { id: string; name: string; description: string | null; min_selections: number; max_selections: number | null; is_required: boolean; is_active: boolean; sort_order: number };
type Item = { id: string; group_id: string; name: string; price_delta_cents: number; is_active: boolean; sort_order: number };

type Props = { tenantId: string; productId: string; productName: string };
const db = supabase as any;

export default function ProductOptions({ tenantId, productId, productName }: Props) {
  const [groups, setGroups] = useState<Group[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [groupName, setGroupName] = useState('');
  const [groupRequired, setGroupRequired] = useState(false);
  const [groupMin, setGroupMin] = useState('0');
  const [groupMax, setGroupMax] = useState('1');
  const [itemNames, setItemNames] = useState<Record<string, string>>({});
  const [itemPrices, setItemPrices] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    const link = await db.from('product_option_group_products').select('group_id, sort_order').eq('tenant_id', tenantId).eq('product_id', productId).order('sort_order');
    if (link.error) { setError(link.error.message); return; }
    const ids = (link.data ?? []).map((x: any) => x.group_id);
    if (!ids.length) { setGroups([]); setItems([]); return; }
    const [g, i] = await Promise.all([
      db.from('product_option_groups').select('*').in('id', ids).eq('tenant_id', tenantId).eq('kind', 'options').order('sort_order'),
      db.from('product_option_group_items').select('*').in('group_id', ids).eq('tenant_id', tenantId).order('sort_order'),
    ]);
    if (g.error) setError(g.error.message); else setGroups(g.data ?? []);
    if (i.error) setError(i.error.message); else setItems(i.data ?? []);
  }
  useEffect(() => { void load(); }, [tenantId, productId]);

  async function addGroup(e: React.FormEvent) {
    e.preventDefault(); if (!groupName.trim()) return;
    setSaving(true); setError('');
    const min = Math.max(0, Number(groupMin) || 0);
    const maxRaw = Number(groupMax);
    const max = Number.isFinite(maxRaw) && maxRaw >= min ? maxRaw : null;
    const g = await db.from('product_option_groups').insert({ tenant_id: tenantId, name: groupName.trim(), min_selections: groupRequired ? Math.max(1, min) : min, max_selections: max, is_required: groupRequired, sort_order: groups.length }).select().single();
    if (g.error) { setError(g.error.message); setSaving(false); return; }
    const link = await db.from('product_option_group_products').insert({ tenant_id: tenantId, product_id: productId, group_id: g.data.id, sort_order: groups.length });
    if (link.error) setError(link.error.message); else { setGroupName(''); setGroupRequired(false); setGroupMin('0'); setGroupMax('1'); await load(); }
    setSaving(false);
  }

  async function addItem(group: Group) {
    const name = (itemNames[group.id] ?? '').trim(); if (!name) return;
    setSaving(true); setError('');
    const price = Number((itemPrices[group.id] ?? '0').replace(',', '.')) || 0;
    const result = await db.from('product_option_group_items').insert({ tenant_id: tenantId, group_id: group.id, name, price_delta_cents: Math.round(price * 100), sort_order: items.filter(i => i.group_id === group.id).length });
    if (result.error) setError(result.error.message); else { setItemNames({ ...itemNames, [group.id]: '' }); setItemPrices({ ...itemPrices, [group.id]: '' }); await load(); }
    setSaving(false);
  }

  async function toggleGroup(group: Group) {
    const result = await db.from('product_option_groups').update({ is_active: !group.is_active }).eq('id', group.id).eq('tenant_id', tenantId);
    if (result.error) setError(result.error.message); else await load();
  }

  async function toggleItem(item: Item) {
    const result = await db.from('product_option_group_items').update({ is_active: !item.is_active }).eq('id', item.id).eq('tenant_id', tenantId);
    if (result.error) setError(result.error.message); else await load();
  }

  async function removeGroup(group: Group) {
    if (!window.confirm(`Optionsgruppe „${group.name}“ löschen?`)) return;
    const result = await db.from('product_option_groups').delete().eq('id', group.id).eq('tenant_id', tenantId);
    if (result.error) setError(result.error.message); else await load();
  }

  return <section className="options-panel">
    <p className="options-intro">Auswahlmöglichkeiten und Extras für dieses Produkt.</p>
    {error && <div className="error-banner">{error}</div>}
    {groups.map(group => <article className="option-group" key={group.id}>
      <div className="option-group-head"><div><strong>{group.name}</strong><small>{group.is_required ? 'Pflichtauswahl' : 'Optional'} · min. {group.min_selections} · max. {group.max_selections ?? 'unbegrenzt'}</small></div><div><button className={`status-pill ${group.is_active ? 'on' : 'off'}`} onClick={() => void toggleGroup(group)}>{group.is_active ? 'Aktiv' : 'Inaktiv'}</button><button className="icon-button danger" onClick={() => void removeGroup(group)}>Löschen</button></div></div>
      <div className="option-items">{items.filter(i => i.group_id === group.id).map(item => <div className="option-item" key={item.id}><span>{item.name}</span><strong>{item.price_delta_cents === 0 ? 'inkl.' : `${item.price_delta_cents > 0 ? '+' : ''}${(item.price_delta_cents / 100).toFixed(2).replace('.', ',')} €`}</strong><button className={`status-pill ${item.is_active ? 'on' : 'off'}`} onClick={() => void toggleItem(item)}>{item.is_active ? 'Aktiv' : 'Aus'}</button></div>)}</div>
      <div className="option-add"><input placeholder="Neue Option, z. B. Knoblauch" value={itemNames[group.id] ?? ''} onChange={e => setItemNames({ ...itemNames, [group.id]: e.target.value })} /><input className="price-input" type="number" step="0.01" placeholder="Aufpreis" value={itemPrices[group.id] ?? ''} onChange={e => setItemPrices({ ...itemPrices, [group.id]: e.target.value })} /><button disabled={saving} onClick={() => void addItem(group)}>+ Option</button></div>
    </article>)}
    <form className="option-new-group" onSubmit={addGroup}><strong>Optionsgruppe hinzufügen</strong><div className="option-add"><input required placeholder="z. B. Sauce wählen" value={groupName} onChange={e => setGroupName(e.target.value)} /><input type="number" min="0" placeholder="Min." value={groupMin} onChange={e => setGroupMin(e.target.value)} /><input type="number" min="0" placeholder="Max." value={groupMax} onChange={e => setGroupMax(e.target.value)} /><label className="check"><input type="checkbox" checked={groupRequired} onChange={e => setGroupRequired(e.target.checked)} /> Pflicht</label><button disabled={saving}>{saving ? '…' : '+ Gruppe'}</button></div></form>
  </section>;
}
