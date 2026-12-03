import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { supabase } from './main';
import MenuBannerEditor, { MenuBannerNudge, type BannerProduct } from './MenuBannerEditor';
import MenuBannerField from './MenuBannerField';
import { bannerStale, layoutName, shopColorIndex, type BannerOffer } from './menuBannerCompose';
import { bannerUrl, normalizeBanner, saveMenuBanner, type BannerDraft, type MenuBanner } from './menuBanner';
import { approvedByMenu, bannerBadges, loadBannerPhotos, openCandidate, type BannerPhoto } from './bannerPhotoModel';
import {
  addSlot, isSumPricing, mainDish, pricingLabel, menuError, menuForm, menuIdSet, menuProblem, moveSlot, newMenuForm, newSlotForm, priceCheck, removeSlot, saveMenu,
  setSlotMultiple, slotProducts, slotRule, soldOutState, unusedPresets, updateSlot, MAX_SLOTS, MENU_CATEGORY, PRICING_MODES,
  type MenuForm, type MenuPricingRow, type MenuProduct, type SlotForm, type SlotLink, type SlotRow,
} from './menuModel';
import {
  centsText, euro, moveItem, productPrice, setSource, toggleProduct, updateItem, withCategory, MAX_UNITS,
  type CatalogCategory, type CatalogProduct, type OptionItemRow,
} from './optionGroupModel';
import { listingToggle, optionProductNote, soldOutToggle, type ProductStatus } from './productStatus';
import { isManager, type Role } from './roleModel';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import Field, { Select } from './ui/Field';
import Icon from './ui/Icon';
import ListRow from './ui/ListRow';
import Notice from './ui/Notice';
import Panel from './ui/Panel';
import Segmented from './ui/Segmented';
import Sheet from './ui/Sheet';
import StatusBadge from './ui/StatusBadge';
import Switch from './ui/Switch';

type Category = CatalogCategory & { sort_order: number };
// image_media_id and image_square_path: the product's photo, the only source the banner generator takes.
const PRODUCT_COLUMNS = 'id, name, description, category_id, price_cents, selling_price_gross_cents, tax_rate, image_url, is_available, is_sold_out, sort_order, image_media_id, image_square_path';

// Sortiment → Menüs / Combos (docs/MENUES.md): a menu is a product with slots ("Hauptgericht", "Beilage", "Getränk",
// "Extras"); every slot offers real products of the catalog, so price, VAT, allergens and the till stay with them.
// Owners and admins create and edit menus through the audited save_product_bundle_v1 (the same RPC serves API and AI
// clients); staff see the menus and flip "Im Shop" and "Ausverkauft", as for every product. The banner of a menu
// (docs/MENU_BANNER.md) is saved with the menu through set_menu_banner_v1: uploaded in the menu editor, or composed from
// the menu's product photos in the banner editor (MenuBannerEditor.tsx), which a card offers after saving a new menu.
// mode "banners" is Marketing → Banner (docs/MENU_BANNER.md): every menu with its banner's state ("Kein Banner", "Im Shop",
// "Veraltet", "Produktfoto geändert") and the same banner editor, for owners and admins.
export default function MenuCatalog({ tenantId, role, onChange, onOpenProducts, mode = 'menus' }: {
  tenantId: string; role: Role | null; onChange?: () => void; onOpenProducts?: () => void; mode?: 'menus' | 'banners';
}) {
  const db = supabase as any;
  const canEdit = isManager(role);
  const [products, setProducts] = useState<BannerProduct[]>([]);
  // The banner editor of a menu (its own view) and the card offering it after a new menu was saved.
  const [composing, setComposing] = useState<string | null>(null);
  const [nudge, setNudge] = useState<string | null>(null);
  const [menuIds, setMenuIds] = useState<Set<string>>(new Set());
  const [banners, setBanners] = useState<Map<string, MenuBanner>>(new Map());
  // The shop's offer per menu, in the shop or not (get_menu_offers_v1): the price a banner prints; null until loaded.
  const [offers, setOffers] = useState<Map<string, BannerOffer> | null>(null);
  // The restaurant's stored images from OpenAI (owners and admins; docs/MENU_BANNER.md "KI-Bild"); null until loaded,
  // 'error' when they could not be loaded (never taken for an empty list).
  const [aiPhotos, setAiPhotos] = useState<BannerPhoto[] | null | 'error'>(null);
  const [pricings, setPricings] = useState<Map<string, MenuPricingRow>>(new Map());
  const [bannerDraft, setBannerDraft] = useState<BannerDraft>({ kind: 'keep' });
  // Applies a crop still open in the banner field (MenuBannerField), so „Speichern“ keeps a chosen image.
  const commitCrop = useRef<(() => Promise<BannerDraft | null>) | null>(null);
  const [groups, setGroups] = useState<SlotRow[]>([]);
  const [items, setItems] = useState<OptionItemRow[]>([]);
  const [links, setLinks] = useState<SlotLink[]>([]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [hellocash, setHellocash] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(true);
  const [form, setForm] = useState<MenuForm | null>(null);
  // The form as opened (or last saved): closing a changed one asks before discarding it.
  const [opened, setOpened] = useState<MenuForm | null>(null);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function loadOffers() {
    const r = await db.rpc('get_menu_offers_v1', { p_tenant_id: tenantId, p_source: 'admin_ui' });
    if (r.error) return;
    setOffers(new Map((Array.isArray(r.data) ? r.data : []).flatMap((m: any) =>
      m && typeof m.productId === 'string' && Number.isInteger(m.offer?.priceCents) && Number.isInteger(m.offer?.singleCents)
        ? [[m.productId, { priceCents: m.offer.priceCents, singleCents: m.offer.singleCents }]] : [])));
  }
  function loadAiPhotos() {
    setAiPhotos(null);
    void loadBannerPhotos(db, tenantId).then(setAiPhotos, () => setAiPhotos('error'));
  }
  async function load() {
    if (canEdit) { void loadOffers(); loadAiPhotos(); }
    const [p, b, g, i, l, c, m] = await Promise.all([
      db.from('products').select(PRODUCT_COLUMNS).eq('tenant_id', tenantId).order('sort_order').order('name'),
      db.from('product_bundles').select('product_id, banner, pricing_mode, pricing_percent, pricing_amount_cents').eq('tenant_id', tenantId),
      db.from('product_option_groups').select('*').eq('tenant_id', tenantId).eq('kind', 'bundle_slot'),
      db.from('product_option_group_items').select('*').eq('tenant_id', tenantId).order('sort_order'),
      db.from('product_option_group_products').select('group_id, product_id, sort_order').eq('tenant_id', tenantId),
      db.from('categories').select('id, name, is_active, sort_order').eq('tenant_id', tenantId).order('sort_order').order('name'),
      db.from('product_external_mappings').select('product_id').eq('tenant_id', tenantId).eq('provider', 'hellocash'),
    ]);
    setLoading(false);
    const failed = [p, b, g, i, l, c].find(r => r.error);
    if (failed) { setError(failed.error.message); return; }
    setProducts(p.data ?? []); setMenuIds(menuIdSet(b.data ?? [])); setGroups(g.data ?? []); setItems(i.data ?? []); setLinks(l.data ?? []);
    setPricings(new Map((b.data ?? []).map((row: MenuPricingRow & { product_id: string }) => [row.product_id, row])));
    setBanners(new Map((b.data ?? []).flatMap((row: { product_id: string; banner: unknown }) => { const banner = normalizeBanner(row.banner); return banner ? [[row.product_id, banner]] : []; })));
    setCategories(c.data ?? []); setHellocash(new Set((m.data ?? []).map((x: { product_id: string }) => x.product_id))); setError('');
  }
  useEffect(() => { setForm(null); setComposing(null); setNudge(null); setOffers(null); setAiPhotos(null); setMessage(''); setLoading(true); void load(); }, [tenantId]);

  const menus = products.filter(p => menuIds.has(p.id));
  const offerable = useMemo(() => slotProducts(products, menuIds), [products, menuIds]);
  const menuCategory = categories.find(c => c.name.trim().toLowerCase() === MENU_CATEGORY.toLowerCase());
  const savedForm = (menu: MenuProduct) => menuForm(menu, groups, items, links, products, pricings.get(menu.id));

  function open(menu?: MenuProduct) {
    if (!canEdit) return;
    const next = menu ? savedForm(menu) : newMenuForm(categories);
    setForm(next); setOpened(next); setBannerDraft({ kind: 'keep' }); setProblem(''); setMessage('');
  }
  const close = () => { if (!saving) { setForm(null); setProblem(''); } };

  // A saved menu linked to HelloCash goes to the till right away (the save queued the transfer in the database).
  async function pushToHelloCash() {
    try {
      const token = (await db.auth.getSession()).data.session?.access_token;
      if (token) await fetch('/api/hellocash/sync', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ tenantId, source: 'admin_ui' }) });
    } catch { /* the regular run transfers it */ }
  }
  async function save() {
    if (!form) return;
    const issue = menuProblem(form, products, menuIds);
    if (issue) { setProblem(issue); return; }
    setSaving(true); setProblem('');
    let draft = bannerDraft;
    if (commitCrop.current) {
      const applied = await commitCrop.current();
      if (!applied) { setSaving(false); setProblem('Der Zuschnitt des Banners konnte nicht übernommen werden. Das Menü ist noch nicht gespeichert.'); return; }
      draft = applied;
    }
    // A new menu saved without an uploaded banner gets the card offering a banner from its product photos.
    const offerBanner = !form.id && draft.kind === 'keep';
    try {
      const id = await saveMenu(db, tenantId, form, products);
      onChange?.();
      if (hellocash.has(id)) void pushToHelloCash();
      try { await saveMenuBanner(db, tenantId, id, draft); }
      catch (e) {
        // The menu is saved; keep the editor open on it with the banner draft, so saving again retries the banner.
        await load(); setForm({ ...form, id }); setOpened({ ...form, id });
        setProblem(`Menü gespeichert, das Banner aber nicht: ${e instanceof Error ? e.message : 'unbekannter Fehler'}`);
        return;
      }
      await load();
      setForm(null); setBannerDraft({ kind: 'keep' }); setMessage(`„${form.name.trim()}“ gespeichert.`);
      if (offerBanner) setNudge(id);
    } catch (e) { setProblem(e instanceof Error ? e.message : 'Speichern fehlgeschlagen.'); }
    finally { setSaving(false); }
  }
  async function toggle(menu: MenuProduct, update: Partial<ProductStatus>) {
    const result = await db.from('products').update(update).eq('id', menu.id).eq('tenant_id', tenantId);
    if (result.error) { setError(menuError(result.error)); return; }
    onChange?.();
    setProducts(list => list.map(p => (p.id === menu.id ? { ...p, ...update } : p)));
  }
  // The category "Menüs" first in the menu card (the lowest sort order).
  async function createMenuCategory() {
    const first = Math.min(0, ...categories.map(c => c.sort_order));
    const result = await db.from('categories').insert({ tenant_id: tenantId, name: MENU_CATEGORY, slug: 'menues', sort_order: first - 1 });
    if (result.error) { setError(result.error.message); return; }
    setMessage('Kategorie „Menüs“ angelegt. Sie steht ganz oben in der Speisekarte.'); onChange?.(); await load();
  }

  const aiPhotosError = (extra?: ReactNode) => <Notice tone="danger" title="Die KI-Bilder konnten nicht geladen werden."
    action={<>{extra}<Button variant="secondary" size="sm" onClick={loadAiPhotos}>Erneut laden</Button></>}>
    Der Banner-Stand mit KI-Bild ist erst nach dem Laden sicher; der Editor öffnet danach.</Notice>;
  const dirty = form !== null && (JSON.stringify(form) !== JSON.stringify(opened) || bannerDraft.kind !== 'keep');
  function compose(id: string) { setForm(null); setProblem(''); setNudge(null); setMessage(''); setComposing(id); }
  const composed = composing ? menus.find(m => m.id === composing) : undefined;
  if (composed && canEdit) return <div className="menus-page">
    {aiPhotos === null ? <EmptyState compact title="Lade KI-Bilder …" /> : aiPhotos === 'error' ? aiPhotosError(<Button variant="ghost" size="sm" icon="back" onClick={() => setComposing(null)}>Zurück</Button>) : <MenuBannerEditor db={db} tenantId={tenantId} menu={composed} form={savedForm(composed)} products={products} offer={offers?.get(composed.id)} banner={banners.get(composed.id) ?? null}
      colorIndex={shopColorIndex(menus, composed.id)} aiPhotos={aiPhotos} onAiPhotos={setAiPhotos}
      onClose={() => setComposing(null)} onOpenProducts={onOpenProducts}
      onPublished={banner => setBanners(map => { const next = new Map(map); if (banner) next.set(composed.id, banner); else next.delete(composed.id); return next; })} />}
  </div>;
  const loadedPhotos = Array.isArray(aiPhotos) ? aiPhotos : [];
  const approved = approvedByMenu(loadedPhotos);
  if (mode === 'banners') return <div className="menus-page banners-page">
    <div className="tab-intro"><div>
      <p>Ein Banner je Menü: es steht im Shop in der Menü-Reihe und oben im Menü-Dialog. Logo, Texte und Preis zeichnet die Software; die Bildfläche füllen die Produktfotos oder ein übernommenes KI-Bild.</p></div></div>
    {error && <Notice tone="danger">{error}</Notice>}
    {!canEdit && <Notice tone="info">Nur Inhaber und Admins gestalten Banner.</Notice>}
    {aiPhotos === 'error' && aiPhotosError()}
    <Panel className="menus-list banner-list">
      {loading ? <EmptyState compact title="Lade Banner …" /> : menus.length ? menus.map(menu => {
        const banner = banners.get(menu.id);
        const badges = bannerBadges(menu, banner, offers?.get(menu.id), !!offers, approved.get(menu.id), products, openCandidate(loadedPhotos, menu.id));
        return <ListRow key={menu.id} onClick={canEdit && (!banner || banner.composition) ? () => compose(menu.id) : undefined}
          leading={<span className="menu-thumb">{banner ? <img src={bannerUrl(db, banner.card)} alt="" /> : <Icon name="banners" />}</span>}
          title={<>{menu.name} {badges.map(b => <StatusBadge key={b.label} tone={b.tone}>{b.label}</StatusBadge>)}</>}
          meta={banner?.composition ? `Banner: ${layoutName(banner.composition.template)}${banner.composition.cutout ? ' · mit KI-Bild' : ''}` : banner ? 'Banner: eigenes Bild (im Menü-Fenster unter Sortiment änderbar)' : 'Noch kein Banner'}
          trailing={canEdit && (!banner || banner.composition) && <Button variant={banner ? 'secondary' : 'primary'} size="sm" icon={banner ? 'edit' : 'image'}
            onClick={() => compose(menu.id)}>{banner ? 'Banner bearbeiten' : 'Banner erstellen'}</Button>} />;
      }) : <EmptyState title="Noch kein Menü">Banner gibt es für Menüs. Menüs legst du unter Sortiment → Menüs / Combos an.</EmptyState>}
    </Panel>
  </div>;
  const nudged = nudge ? menus.find(m => m.id === nudge) : undefined;
  return <div className="menus-page">
    <div className="tab-intro"><div>
      <p>Ein Menü bündelt echte Produkte aus dem Sortiment zu einem Preis, z. B. Hauptgericht, Beilage und Getränk. Bild, MwSt., Allergene und Kasse bleiben bei den Produkten; jedes gewählte Produkt behält seine Optionen.</p></div>
      {canEdit && <Button onClick={() => open()}>Neues Menü</Button>}</div>
    {error && <Notice tone="danger">{error}</Notice>}
    {message && <Notice tone="ok">{message}</Notice>}
    {canEdit && !loading && !menuCategory && <Notice tone="info" title="Tipp:" action={<Button variant="secondary" size="sm" onClick={() => void createMenuCategory()}>Kategorie „Menüs“ anlegen</Button>}>
      Eine eigene Kategorie „Menüs“ steht ganz oben in der Speisekarte.</Notice>}
    {!canEdit && <Notice tone="info">Nur Inhaber und Admins können Menüs anlegen und ändern. „Ausverkauft“ kannst du hier umschalten.</Notice>}
    <Panel className="menus-list">
      {loading ? <EmptyState compact title="Lade Menüs …" /> : menus.length ? menus.map(menu => {
        const form = savedForm(menu), state = soldOutState(form, products), listing = listingToggle(menu, true), soldOut = soldOutToggle(menu);
        const category = categories.find(c => c.id === menu.category_id)?.name;
        const banner = banners.get(menu.id);
        const stale = !!offers && !!banner?.composition && bannerStale(banner.composition, offers.get(menu.id));
        return <ListRow key={menu.id} onClick={canEdit ? () => open(menu) : undefined}
          leading={<span className="menu-thumb">{banner ? <img src={bannerUrl(db, banner.card)} alt="" />
            : menu.image_url ? <img src={menu.image_url} alt="" /> : <Icon name="products" />}</span>}
          title={<>{menu.name} {banner?.composition ? <StatusBadge tone="neutral">Banner: {layoutName(banner.composition.template)}</StatusBadge>
            : banner ? <StatusBadge tone="neutral">Banner: eigenes Bild</StatusBadge> : <StatusBadge tone="warn">Kein Banner</StatusBadge>}
            {stale && <StatusBadge tone="warn">Banner veraltet – neu veröffentlichen</StatusBadge>}</>}
          meta={<>{[pricingLabel(form), form.slots.map(s => s.name).join(', ') || 'keine Slots', category].filter(Boolean).join(' · ')}
            {state.slots.length > 0 && <span className={`menu-sold-out${state.blocked ? ' blocked' : ''}`}>
              {state.blocked ? 'Nicht bestellbar: ' : ''}{state.slots.map(s => `${s.name}: ${s.soldOut.length ? `${s.soldOut.join(', ')} ausverkauft` : 'nichts verfügbar'}`).join(' · ')}</span>}</>}
          trailing={<div className="menu-row-switches">
            {canEdit && (!banner || banner.composition) && <Button variant={banner ? 'secondary' : 'primary'} size="sm" icon={banner ? 'edit' : 'image'}
              onClick={() => compose(menu.id)}>{banner ? 'Banner bearbeiten' : 'Banner erstellen'}</Button>}
            <button type="button" className={`btn btn-sm btn-secondary${listing.on ? ' active' : ''}`} title={listing.title} aria-pressed={listing.on} disabled={listing.disabled} onClick={() => void toggle(menu, listing.update)}>{listing.on ? 'Im Shop' : 'Nicht im Shop'}</button>
            <button type="button" className={`btn btn-sm ${soldOut.on ? 'btn-secondary' : 'btn-danger'}`} title={soldOut.title} onClick={() => void toggle(menu, soldOut.update)}>{soldOut.label}</button>
          </div>} />;
      }) : <EmptyState title="Noch kein Menü" action={canEdit && <Button onClick={() => open()}>Neues Menü</Button>}>
        Zum Beispiel „Köfte Menü“ für 11,50 € mit Hauptgericht, Beilage und Getränk.</EmptyState>}
    </Panel>
    {nudged && canEdit && !form && <MenuBannerNudge db={db} tenantId={tenantId} menu={nudged} form={savedForm(nudged)} products={products} offer={offers?.get(nudged.id)}
      colorIndex={shopColorIndex(menus, nudged.id)}
      onCreate={() => compose(nudged.id)} onLater={() => setNudge(null)} onOpenProducts={onOpenProducts && (() => { setNudge(null); onOpenProducts(); })} />}
    <Sheet open={form !== null} onClose={close} dirty={dirty} error={problem} wide side="right" title={form?.id ? 'Menü bearbeiten' : 'Neues Menü'}
      footer={requestClose => form && <div className="option-group-footer"><span className="option-group-footer-actions">
        <Button variant="ghost" onClick={requestClose}>Abbrechen</Button><Button busy={saving} onClick={() => void save()}>Speichern</Button></span></div>}>
      {form && <MenuEditor form={form} setForm={next => { setForm(next); setProblem(''); }} products={products} offerable={offerable} categories={categories}
        linked={!!form.id && hellocash.has(form.id)}
        banner={<MenuBannerField banner={(form.id && banners.get(form.id)) || null} draft={bannerDraft} onDraft={next => { setBannerDraft(next); setProblem(''); }}
          urlOf={path => bannerUrl(db, path)} disabled={saving}
          onCompose={form.id && !dirty ? () => compose(form.id!) : undefined} commitCrop={commitCrop} />} />}
    </Sheet>
  </div>;
}

function MenuEditor({ form, setForm, products, offerable, categories, linked, banner }:
  { form: MenuForm; setForm: (form: MenuForm) => void; products: MenuProduct[]; offerable: CatalogProduct[]; categories: Category[]; linked: boolean; banner: ReactNode }) {
  const check = priceCheck(form, products), main = mainDish(form, products), sum = isSumPricing(form);
  const slot = (key: string, change: (s: SlotForm) => SlotForm) => setForm(updateSlot(form, key, change));
  return <div className="option-group-editor menu-editor">
    <section>
      <h3>Menü</h3>
      <Field label="Name">{id => <input id={id} autoFocus value={form.name} maxLength={80} placeholder="z. B. Köfte Menü" onChange={e => setForm({ ...form, name: e.target.value })} />}</Field>
      <Field label="Beschreibung im Shop" hint="Optional, z. B. was im Menü steckt.">
        {id => <textarea id={id} rows={2} maxLength={500} value={form.description} placeholder="z. B. Köfte nach Wahl, Beilage und Getränk" onChange={e => setForm({ ...form, description: e.target.value })} />}</Field>
      <Segmented label="Preis des Menüs" value={form.pricingMode} options={PRICING_MODES.map(m => ({ value: m.value, label: m.label }))}
        onChange={v => setForm({ ...form, pricingMode: v, pricingValue: v === form.pricingMode ? form.pricingValue : '' })} />
      <div className="option-group-numbers">
        {form.pricingMode === 'fixed_plus_surcharges' && <Field label="Menüpreis" hint="Der Preis mit den im Menü enthaltenen Produkten. Aufpreise kommen dazu.">
          {id => <input id={id} inputMode="decimal" placeholder="11,50" value={form.price} onChange={e => setForm({ ...form, price: e.target.value })} />}</Field>}
        {form.pricingMode === 'sum_minus_percent' && <Field label="Rabatt auf die Summe (%)" hint="Die Einzelpreise der gewählten Produkte zusammen, minus diesen Prozentsatz.">
          {id => <input id={id} inputMode="decimal" placeholder="10" value={form.pricingValue} onChange={e => setForm({ ...form, pricingValue: e.target.value })} />}</Field>}
        {form.pricingMode === 'sum_minus_amount' && <Field label="Rabatt auf die Summe (€)" hint="Die Einzelpreise der gewählten Produkte zusammen, minus diesen Betrag.">
          {id => <input id={id} inputMode="decimal" placeholder="2,00" value={form.pricingValue} onChange={e => setForm({ ...form, pricingValue: e.target.value })} />}</Field>}
        <Field label="Kategorie" hint="Am besten „Menüs“, ganz oben in der Speisekarte.">
          {id => <Select id={id} value={form.categoryId} onChange={e => setForm({ ...form, categoryId: e.target.value })}>
            <option value="">Ohne Kategorie</option>{categories.map(c => <option key={c.id} value={c.id}>{c.name}{c.is_active ? '' : ' (inaktiv)'}</option>)}</Select>}</Field>
      </div>
      <div className="menu-image-field">
        <Field label="Bild-URL" hint="Optional. https://… oder ein Pfad wie /images/menue.jpg.">
          {id => <input id={id} type="url" inputMode="url" placeholder="https://…" value={form.imageUrl} onChange={e => setForm({ ...form, imageUrl: e.target.value })} />}</Field>
        {form.imageUrl.trim() && <span className="menu-thumb large"><img src={form.imageUrl.trim()} alt="Vorschau" /></span>}
      </div>
      <Switch label="Im Shop" description="Erst einschalten, wenn das Menü fertig ist. Ausverkauft schaltest du in der Liste."
        checked={form.isAvailable} onChange={e => setForm({ ...form, isAvailable: e.target.checked })} />
    </section>
    <section>
      <h3>Banner</h3>
      {banner}
    </section>
    <section>
      <h3>Slots</h3>
      <p className="option-group-note">{sum
        ? 'Jeder Slot ist eine Auswahl im Menü, z. B. „Beilage: Pommes, Reis oder Salat“. Jedes gewählte Produkt zählt mit seinem Einzelpreis zur Summe; Aufpreise gelten bei diesem Preis nicht.'
        : 'Jeder Slot ist eine Auswahl im Menü, z. B. „Beilage: Pommes, Reis oder Salat +1 €“. Ohne Aufpreis ist ein Produkt im Menüpreis enthalten.'}</p>
      {form.slots.map((s, index) => <SlotEditor key={s.key} slot={s} index={index} count={form.slots.length} offerable={offerable} categories={categories} products={products} sum={sum}
        change={change => slot(s.key, change)} move={step => setForm(moveSlot(form, s.key, step))} remove={() => setForm(removeSlot(form, s.key))} />)}
      {form.slots.length < MAX_SLOTS && <div className="option-group-candidates">
        <Button variant="secondary" size="sm" onClick={() => setForm(addSlot(form, newSlotForm({ isRequired: true })))}>+ Slot</Button>
        {unusedPresets(form).map(p => <Button key={p.name} variant="ghost" size="sm" onClick={() => setForm(addSlot(form, newSlotForm(p)))}>+ {p.name}</Button>)}
      </div>}
    </section>
    <section>
      <h3>Preis und Kasse</h3>
      <Notice tone={check.tone}>{check.text}</Notice>
      <p className="option-group-note">
        {main ? `Steuersatz des Menüs: ${Number(main.tax_rate)} % wie ${main.name} (erstes Produkt des ersten Slots). ` : ''}
        Die MwSt. einer Bestellung teilt der Server nach den Einzelpreisen auf die gewählten Produkte auf (z. B. Getränk 19 %).
        An HelloCash geht das Menü als eigener Artikel {sum ? 'mit dem Preis der günstigsten Wahl' : 'mit dem Menüpreis'}, ohne Bestandsführung. {linked ? 'Es ist mit HelloCash verknüpft; Änderungen gehen sofort an die Kasse.'
          : 'Zum Verknüpfen oder Anlegen: Integrationen → HelloCash.'}
      </p>
    </section>
  </div>;
}

// sum: the menu costs the sum of the chosen products less % / amount, so its slots have no surcharges.
function SlotEditor({ slot, index, count, offerable, categories, products, sum, change, move, remove }: {
  slot: SlotForm; index: number; count: number; offerable: CatalogProduct[]; categories: Category[]; products: MenuProduct[]; sum: boolean;
  change: (change: (slot: SlotForm) => SlotForm) => void; move: (step: -1 | 1) => void; remove: () => void;
}) {
  const byId = useMemo(() => new Map(products.map(p => [p.id, p])), [products]);
  const max = slot.multiple ? slot.maxSelections : 1;
  const number = (text: string, empty: number) => (text.trim() === '' ? empty : Number(text));
  const candidates = slot.source === 'products' ? offerable.filter(p => p.category_id === slot.categoryId && !slot.items.some(i => i.productId === p.id)) : [];
  const label = slot.name.trim() || `Slot ${index + 1}`;
  return <fieldset className="menu-slot">
    <legend className="sr-only">{label}</legend>
    <div className="menu-slot-head">
      <span className="menu-slot-number" aria-hidden="true">{index + 1}</span>
      <Field label="Name des Slots" className="menu-slot-name">{id => <input id={id} value={slot.name} maxLength={80} placeholder="z. B. Beilage"
        onChange={e => change(s => ({ ...s, name: e.target.value }))} />}</Field>
      <div className="option-row-actions">
        <Button variant="ghost" size="sm" aria-label={`${label} nach oben`} disabled={index === 0} onClick={() => move(-1)}>↑</Button>
        <Button variant="ghost" size="sm" aria-label={`${label} nach unten`} disabled={index === count - 1} onClick={() => move(1)}>↓</Button>
        <Button variant="ghost" size="sm" disabled={count === 1} onClick={remove}>Entfernen</Button>
      </div>
    </div>
    <p className="option-group-note">{slotRule(slot)} · {slot.items.filter(i => i.isActive).length} {slot.items.filter(i => i.isActive).length === 1 ? 'Produkt' : 'Produkte'}{slot.isActive ? '' : ' · inaktiv'}</p>
    <Field label="Beschreibung im Shop" hint="Optional, steht unter dem Namen des Slots.">
      {id => <input id={id} maxLength={300} value={slot.description} placeholder="z. B. Alle Beilagen frisch" onChange={e => change(s => ({ ...s, description: e.target.value }))} />}</Field>
    <div className="menu-slot-rules">
      <Segmented label={`Auswahl ${label}`} value={slot.multiple ? 'multiple' : 'single'} onChange={v => change(s => setSlotMultiple(s, v === 'multiple'))}
        options={[{ value: 'single', label: 'Einfachauswahl' }, { value: 'multiple', label: 'Mehrfachauswahl' }]} />
      <Switch label="Pflicht" description="Ohne Auswahl kommt das Menü nicht in den Warenkorb." checked={slot.isRequired} onChange={e => change(s => ({ ...s, isRequired: e.target.checked }))} />
      <Switch label="Aktiv" description="Einen inaktiven Slot zeigt der Shop nicht." checked={slot.isActive} onChange={e => change(s => ({ ...s, isActive: e.target.checked }))} />
    </div>
    {slot.multiple && <div className="option-group-numbers">
      <Field label="Mindestens" hint={slot.isRequired ? 'Bei Pflicht mindestens 1.' : '0 = optional.'}>
        {id => <input id={id} type="number" min={0} max={MAX_UNITS} value={slot.minSelections} onChange={e => change(s => ({ ...s, minSelections: number(e.target.value, 0) }))} />}</Field>
      <Field label="Höchstens" hint="Leer = beliebig viele. Mehrfach gewählte Produkte zählen einzeln.">
        {id => <input id={id} type="number" min={1} max={MAX_UNITS} value={slot.maxSelections ?? ''} onChange={e => change(s => ({ ...s, maxSelections: e.target.value.trim() === '' ? null : Number(e.target.value) }))} />}</Field>
    </div>}
    <Segmented label={`Quelle ${label}`} value={slot.source} onChange={v => change(s => setSource(s, v, offerable))}
        options={[{ value: 'products', label: 'Produkte auswählen' }, { value: 'category', label: 'Ganze Kategorie' }]} />
      <Field label="Kategorie" hint={slot.source === 'category' ? 'Jedes Produkt dieser Kategorie steht im Slot; neue kommen von selbst dazu.' : 'Zeigt die Produkte dieser Kategorie zum Hinzufügen.'}>
        {id => <Select id={id} value={slot.categoryId} onChange={e => change(s => withCategory(s, e.target.value, offerable))}>
          <option value="">Kategorie wählen …</option>{categories.map(c => <option key={c.id} value={c.id}>{c.name}{c.is_active ? '' : ' (inaktiv)'}</option>)}</Select>}</Field>
    {slot.source === 'products' && slot.categoryId && <div className="option-group-candidates">
      {candidates.length > 1 && <Button variant="secondary" size="sm" onClick={() => change(s => candidates.reduce((next, p) => toggleProduct(next, p.id), s))}>+ Alle</Button>}
      {candidates.map(p => <Button key={p.id} variant="secondary" size="sm" onClick={() => change(s => toggleProduct(s, p.id))}>+ {p.name}</Button>)}
      {!candidates.length && <span>Alle Produkte dieser Kategorie sind schon im Slot.</span>}</div>}
    {slot.items.length > 0 && <div className="product-table-wrap"><table className="product-table option-items-table">
      <thead><tr><th>Produkt</th>{!sum && <th>Aufpreis</th>}{slot.multiple && <th>Bis zu</th>}<th>Vorausgewählt</th><th>Aktiv</th><th><span className="sr-only">Reihenfolge</span></th></tr></thead>
      <tbody>{slot.items.map((item, i) => {
        const p = byId.get(item.productId);
        return <tr key={item.productId} className={p?.is_sold_out ? 'menu-item-sold-out' : undefined}>
          <td><strong>{p?.name ?? 'Unbekanntes Produkt'}</strong>{p?.is_sold_out && <> <StatusBadge tone="danger">Ausverkauft</StatusBadge></>}
            <small>Einzeln {euro(productPrice(p))}{p?.is_sold_out ? ' · im Shop nicht wählbar' : optionProductNote(p)}</small></td>
          {!sum && <td><input className="option-surcharge" inputMode="decimal" aria-label={`Aufpreis ${p?.name ?? ''}`} placeholder="0,00" value={item.surcharge}
            onChange={e => change(s => updateItem(s, item.productId, { surcharge: e.target.value }))} />
            <small>{item.surcharge.trim() && item.surcharge.trim() !== centsText(0) ? 'Aufpreis im Menü' : 'im Menüpreis enthalten'}</small></td>}
          {slot.multiple && <td><input className="option-quantity" type="number" min={1} max={max ?? MAX_UNITS} aria-label={`${p?.name ?? ''} bis zu`} value={item.maxQuantity}
            onChange={e => change(s => updateItem(s, item.productId, { maxQuantity: number(e.target.value, 1) }))} /><small>{item.maxQuantity > 1 ? 'mehrfach' : 'einmal'}</small></td>}
          <td><input className="table-check" type="checkbox" aria-label={`${p?.name ?? ''} vorausgewählt`} checked={item.defaultSelected} onChange={e => change(s => updateItem(s, item.productId, { defaultSelected: e.target.checked }))} /></td>
          <td><input className="table-check" type="checkbox" aria-label={`${p?.name ?? ''} aktiv`} checked={item.isActive} onChange={e => change(s => updateItem(s, item.productId, { isActive: e.target.checked }))} /></td>
          <td><div className="option-row-actions">
            <Button variant="ghost" size="sm" aria-label={`${p?.name ?? ''} nach oben`} disabled={i === 0} onClick={() => change(s => moveItem(s, item.productId, -1))}>↑</Button>
            <Button variant="ghost" size="sm" aria-label={`${p?.name ?? ''} nach unten`} disabled={i === slot.items.length - 1} onClick={() => change(s => moveItem(s, item.productId, 1))}>↓</Button>
            {slot.source === 'products' && <Button variant="ghost" size="sm" onClick={() => change(s => toggleProduct(s, item.productId))}>Entfernen</Button>}
          </div></td>
        </tr>;
      })}</tbody></table></div>}
  </fieldset>;
}
