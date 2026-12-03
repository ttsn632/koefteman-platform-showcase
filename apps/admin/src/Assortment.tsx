import { useCallback, useEffect, useId, useState } from 'react';
import { supabase } from './main';
import ProductCatalog from './ProductCatalog';
import { useCommandIntent } from './commandIntent';
import CategoryCatalog from './CategoryCatalog';
import OptionCatalog from './OptionCatalog';
import MenuCatalog from './MenuCatalog';
import FoodInfoCatalog from './FoodInfoCatalog';
import Calculation from './Calculation';
import MediaLibrary from './MediaLibrary';
import PageHeader from './ui/PageHeader';
import Tabs, { tabPanelProps } from './ui/Tabs';
import { assortmentTabKey, assortmentTabs, type AssortmentTab } from './assortmentModel';
import { isManager, type Role } from './roleModel';
export { assortmentTabs, assortmentTabKey } from './assortmentModel';
type Tab = AssortmentTab;

const LABELS: Record<Tab, string> = {
  products: 'Produkte', categories: 'Kategorien', options: 'Extras & Optionen', menus: 'Menüs / Combos', allergens: 'Allergene & Zusatzstoffe', media: 'Mediathek', calculation: 'Kalkulation',
};
// The tabs with a count next to their label (v2 "Produkte 18"): the table and the column counted for each.
const COUNTED: [Tab, string, string][] = [['products', 'products', 'id'], ['categories', 'categories', 'id'], ['options', 'product_option_groups', 'id'], ['menus', 'product_bundles', 'product_id'], ['media', 'product_media', 'id']];
type Counts = Partial<Record<Tab, number>>;

// Head counts only (no rows). A count that cannot be read (e.g. product_media before its migration) leaves only its own
// tab without a number.
async function loadCounts(tenantId: string): Promise<Counts> {
  const db = supabase as any;
  const results = await Promise.all(COUNTED.map(([tab, table, column]) => {
    const query = db.from(table).select(column, { count: 'exact', head: true }).eq('tenant_id', tenantId);
    return Promise.resolve(tab === 'options' ? query.eq('kind', 'options') : query).catch(() => null);
  }));
  return Object.fromEntries(COUNTED.flatMap(([tab], i) => typeof results[i]?.count === 'number' ? [[tab, results[i].count]] : []));
}

function initial(tenantId: string, role: Role | null): Tab {
  try { const v = localStorage.getItem(assortmentTabKey(tenantId)); return (assortmentTabs(role) as string[]).includes(v ?? '') ? v as Tab : 'products'; } catch { return 'products'; }
}

// Sortiment (v2): one page head for the whole area (the products tab puts "+ Produkt" into its actions), underline
// tabs with counts, then the chosen tab.
export default function Assortment({ tenantId, role }: { tenantId: string; role: Role | null }) {
  const [tab, setTab] = useState<Tab>(() => initial(tenantId, role));
  // ⌘K "Neues Produkt anlegen": back to the products tab; the product list opens the editor.
  useCommandIntent('newProduct', () => setTab('products'), { consume: false });
  const [actions, setActions] = useState<HTMLDivElement | null>(null);
  const [counts, setCounts] = useState<Counts>({});
  const [changes, setChanges] = useState(0);
  const panelId = useId();
  useEffect(() => { try { localStorage.setItem(assortmentTabKey(tenantId), tab); } catch { /* storage blocked: the tab is not remembered */ } }, [tenantId, tab]);
  useEffect(() => {
    let live = true;
    loadCounts(tenantId).then(next => { if (live) setCounts(c => ({ ...c, ...next })); }, () => {});
    return () => { live = false; };
  }, [tenantId, tab, changes]);
  const onChange = useCallback(() => setChanges(n => n + 1), []);
  const onProductCount = useCallback((n: number) => setCounts(c => c.products === n ? c : { ...c, products: n }), []);
  const tabs = assortmentTabs(role).map(id => ({ id, label: LABELS[id], count: counts[id] }));
  return <div className="assortment-page">
    <PageHeader title="Sortiment" description="Produkte, Kategorien, Optionen, Menüs, Allergene, Produktfotos und Kalkulation an einem Ort." actionsRef={setActions} />
    <Tabs label="Sortiment" tabs={tabs} value={tab} onChange={setTab} panelId={panelId} />
    <section className="assortment-section" {...tabPanelProps(panelId, tab)}>
      {tab === 'products' && <ProductCatalog tenantId={tenantId} role={role} actionsSlot={actions} onCount={onProductCount} onOpenMedia={() => setTab('media')} />}
      {tab === 'categories' && <CategoryCatalog tenantId={tenantId} role={role} onChange={onChange} />}
      {tab === 'options' && <OptionCatalog tenantId={tenantId} role={role} onChange={onChange} />}
      {tab === 'menus' && <MenuCatalog tenantId={tenantId} role={role} onChange={onChange} onOpenProducts={() => setTab('products')} />}
      {tab === 'allergens' && <FoodInfoCatalog tenantId={tenantId} />}
      {tab === 'media' && <MediaLibrary tenantId={tenantId} role={role} onChange={onChange} />}
      {tab === 'calculation' && isManager(role) && <Calculation tenantId={tenantId} />}
    </section>
  </div>;
}
