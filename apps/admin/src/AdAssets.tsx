import { useEffect, useMemo, useRef, useState } from 'react';
import {
  COPY_GROUPS, PACK_IMAGES, STALE_TEXT, copyFields, copyIssues, copyLength, imageSize, imageZone, loadAdBusiness, loadAdPacks, packComposition,
  packCopy, packDate, packDesign, packFolder, packStale, packTextFiles, sameContent, storeAdPack,
  type AdBusiness, type AdPack, type AdPackContent, type CopyField, type PackImage,
} from './adPackModel';
import type { AdCopy } from './adCopy';
import { loadBannerPhotos as loadAiPhotos, type BannerPhoto } from './bannerPhotoModel';
import {
  NO_PRICE, bannerPrice, composeAdAsset, composeLogoAsset, compositionPhotos, loadBannerPhotos, loadRenderPhotos, menuBannerLines, paintBanner, preloadBannerFonts,
  renderAdImage, renderAdScene, renderLogoAsset, savingShown, shopColorIndex, type BannerOffer, type Photo, type PublishedComposition, type Scene,
} from './menuBannerCompose';
import {
  MOBILE_COVER, SOCIAL_ASSETS, SOCIAL_FOLDERS, SOCIAL_ROOT, SOCIAL_ZIP, composeSocialAsset, loadLogoMark, socialLiesmich, socialZone,
  type LogoMark, type SocialAsset,
} from './socialAssets';
import { normalizeBanner } from './menuBanner';
import { encode } from './menuBannerImage';
import { photoUrl, useBannerLogo, useBannerPhotoImage, type BannerProduct } from './MenuBannerEditor';
import { menuForm, menuIdSet, type MenuPricingRow, type SlotLink, type SlotRow } from './menuModel';
import type { OptionItemRow } from './optionGroupModel';
import { isManager, type Role } from './roleModel';
import { zipStore } from './zipWriter';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import Field from './ui/Field';
import Icon from './ui/Icon';
import ListRow from './ui/ListRow';
import Notice from './ui/Notice';
import PageHeader from './ui/PageHeader';
import Panel from './ui/Panel';
import StatusBadge from './ui/StatusBadge';
import Switch from './ui/Switch';

type Db = any;
const PRODUCT_COLUMNS = 'id, name, description, category_id, price_cents, selling_price_gross_cents, tax_rate, image_url, is_available, is_sold_out, sort_order, image_media_id, image_square_path';
const PREVIEW_SCALE = 0.2;
const NO_LOGO = 'Für Werbemittel fehlt das Logo des Betriebs (Einstellungen › Logo). Ohne Logo gibt es keinen Download.';

// One menu as the page needs it: the banner composed from photos (null: none, or an uploaded image), the contents, the
// shop's offer, the stored pack and today's snapshot.
type MenuRow = {
  menu: BannerProduct; banner: PublishedComposition | null; uploaded: boolean; lines: string[]; offer: BannerOffer | null;
  pack: AdPack | null; current: PublishedComposition | null;
};
type PackState = { label: string; tone: 'ok' | 'warn' | 'neutral' | 'brand' };
function rowState(r: MenuRow): PackState {
  if (!r.banner) return { label: r.uploaded ? 'Banner ist ein eigenes Bild' : 'Kein Banner', tone: 'neutral' };
  if (!r.offer) return { label: 'Kein Shop-Preis', tone: 'warn' };
  if (!r.pack) return { label: 'Noch nicht freigegeben', tone: 'neutral' };
  if (packStale(r.pack, r.banner, r.offer, r.lines).length) return { label: 'Veraltet', tone: 'warn' };
  return r.pack.status === 'approved' ? { label: 'Freigegeben', tone: 'ok' } : { label: 'Entwurf', tone: 'brand' };
}

// A scene painted at PREVIEW_SCALE, the same drawing as the downloaded file; the safe zone of the platform on request.
function AdPreview({ image, scene, photos, logo, cutout, zones, label }: {
  image: PackImage; scene: Scene; photos: readonly (Photo | null)[]; logo: Photo | null; cutout: Photo | null; zones: boolean; label: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas && typeof canvas.getContext === 'function' && !/jsdom/i.test(navigator.userAgent) ? canvas.getContext('2d') : null;
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    paintBanner(ctx, scene, photos, PREVIEW_SCALE, { logo, cutout });
  }, [scene, photos, logo, cutout]);
  const { width, height } = imageSize(image), zone = imageZone(image);
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;
  return <figure className="ad-preview">
    <div className="ad-preview-frame" style={{ aspectRatio: `${width} / ${height}` }}>
      <canvas ref={ref} width={Math.round(scene.width * PREVIEW_SCALE)} height={Math.round(scene.height * PREVIEW_SCALE)} role="img" aria-label={label} />
      {zones && zone && <span className="ad-zone" aria-hidden="true" style={{ left: pct(zone.left, width), top: pct(zone.top, height),
        right: pct(zone.right, width), bottom: pct(zone.bottom, height) }} />}
    </div>
    <figcaption><strong>{image.short}</strong> <span>{width} × {height} px · PNG</span></figcaption>
  </figure>;
}

function CopyInput({ field, copy, onChange, disabled }: { field: CopyField; copy: AdCopy; onChange: (next: AdCopy) => void; disabled?: boolean }) {
  const value = field.get(copy), n = copyLength(value), over = n > field.limit, empty = !field.optional && !value.trim();
  return <Field className="ad-copy-field" label={<>{field.label}<span className={`ad-count${over ? ' is-over' : ''}`} aria-live="polite">{n}/{field.limit}</span></>}
    error={over ? `${n - field.limit} Zeichen zu lang.` : empty ? 'Text fehlt.' : undefined}>
    {id => field.multiline
      ? <textarea id={id} rows={field.limit > 200 ? 5 : 3} value={value} disabled={disabled} onChange={e => onChange(field.set(copy, e.target.value))} />
      : <input id={id} value={value} disabled={disabled} onChange={e => onChange(field.set(copy, e.target.value))} />}
  </Field>;
}

function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url; link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// One menu's pack: the eight images on paper (always beige, docs/WERBEMITTEL.md), the texts with live counters, "Entwurf
// speichern", "Freigeben" and the ZIP of the approved pack.
type ReadyRow = MenuRow & { banner: PublishedComposition; offer: BannerOffer; current: PublishedComposition };
const isReady = (r: MenuRow): r is ReadyRow => !!r.banner && !!r.offer && !!r.current;
function PackEditor({ db, tenantId, row, products, business, aiPhotos, onBack, onStored, onOpenBanners }: {
  db: Db; tenantId: string; row: ReadyRow; products: readonly BannerProduct[]; business: AdBusiness;
  aiPhotos: readonly BannerPhoto[]; onBack: () => void; onStored: (pack: AdPack) => void; onOpenBanners?: () => void;
}) {
  const { menu, pack, current, lines } = row;
  const stale = pack ? packStale(pack, row.banner, row.offer, lines) : [];
  // The texts: the stored pack's while it is current, else fresh from the templates.
  const fresh = () => packCopy(current, lines, business);
  const [copy, setCopy] = useState<AdCopy>(() => (pack && !stale.length ? pack.texts : fresh()));
  const [zones, setZones] = useState(false);
  const [busy, setBusy] = useState<'' | 'save' | 'approve' | 'zip'>('');
  const [problem, setProblem] = useState('');
  const [done, setDone] = useState('');
  const urlOf = useMemo(() => photoUrl(db), [db]);
  const logo = useBannerLogo(db, tenantId), logoImage = logo.state === 'ready' ? logo.image : null;
  const cutoutPhoto = current.cutout ? aiPhotos.find(p => p.id === current.cutout && p.productId === menu.id) ?? null : null;
  const cutoutImage = useBannerPhotoImage(db, cutoutPhoto?.path);
  const paths = useMemo(() => { try { return compositionPhotos(tenantId, current.photos, products).map(p => p.path); } catch { return null; } }, [tenantId, current, products]);
  const [photos, setPhotos] = useState<(HTMLImageElement | null)[]>([]);
  useEffect(() => {
    let live = true;
    if (!paths) return;
    void preloadBannerFonts().then(() => loadBannerPhotos(paths, urlOf)).then(images => { if (live) setPhotos(images); });
    return () => { live = false; };
  }, [paths?.join('|'), urlOf]);

  const content: AdPackContent = { composition: current, lines, texts: copy };
  const design = packDesign(current, lines, logo.state === 'ready' ? logo.aspect : null);
  const scenes = useMemo(() => PACK_IMAGES.map(image => {
    if (image.kind === 'ad') return composeAdAsset(design, image.format);
    try { return composeLogoAsset(image.format, { logoAspect: design.logoAspect }); } catch { return null; }
  }), [JSON.stringify(design)]);
  const issues = copyIssues(copy);
  const storedCurrent = !!pack && !stale.length && sameContent(content, pack);
  const approved = storedCurrent && pack!.status === 'approved';
  const blocker = issues.length ? 'Erst die markierten Texte korrigieren.' : !paths ? 'Das Banner nutzt ein Foto, das nicht mehr im Sortiment ist. Erst das Banner neu veröffentlichen.'
    : current.cutout && !cutoutPhoto ? 'Das KI-Bild des Banners ist nicht mehr da. Erst das Banner neu veröffentlichen.' : null;
  const zipBlocker = !approved ? 'Erst freigeben: heruntergeladen wird nur das freigegebene Paket.'
    : logo.state === 'loading' ? 'Das Logo wird geladen …' : logo.state !== 'ready' ? NO_LOGO
    : current.cutout && !cutoutImage ? 'Das KI-Bild wird geladen …' : blocker;

  const edit = (next: AdCopy) => { setCopy(next); setProblem(''); setDone(''); };
  async function store(approve: boolean) {
    if (blocker) { setProblem(blocker); return; }
    setBusy(approve ? 'approve' : 'save'); setProblem(''); setDone('');
    try {
      const saved = await storeAdPack(db, tenantId, menu.id, content, approve);
      onStored(saved);
      setCopy(saved.texts);
      setDone(approve ? 'Freigegeben. Das ZIP enthält jetzt genau diese Bilder und Texte.' : 'Entwurf gespeichert. Freigeben nicht vergessen.');
    } catch (e) { setProblem(e instanceof Error ? e.message : 'Das hat nicht geklappt.'); }
    finally { setBusy(''); }
  }
  // The approved pack as a ZIP: the eight PNGs drawn again from the snapshot, LIESMICH and the texts.
  async function downloadZip() {
    if (zipBlocker || !pack || !paths || logo.state !== 'ready') { setProblem(zipBlocker ?? ''); return; }
    setBusy('zip'); setProblem(''); setDone('');
    try {
      const loaded = await loadRenderPhotos(tenantId, paths, urlOf);
      const images = { logo: logo.image, cutout: cutoutImage };
      const date = packDate(pack.approvedAt), folder = packFolder(date, menu.name);
      const files: { name: string; data: Uint8Array }[] = [];
      for (const image of PACK_IMAGES) {
        const out = image.kind === 'ad' ? await renderAdImage(design, image.format, loaded, images, encode)
          : await renderLogoAsset(image.format, { image: logo.image, aspect: logo.aspect }, null, encode);
        files.push({ name: `${folder}/${image.path}`, data: new Uint8Array(await out.blob.arrayBuffer()) });
      }
      const text = packTextFiles({ menuName: menu.name, business: business.business, approvedDate: date, content: { ...content, texts: pack.texts }, design });
      for (const f of text) files.push({ name: `${folder}/${f.path}`, data: new TextEncoder().encode(f.text) });
      files.sort((a, b) => (a.name.endsWith('LIESMICH.txt') ? -1 : b.name.endsWith('LIESMICH.txt') ? 1 : 0));
      downloadBlob(new Blob([zipStore(files)], { type: 'application/zip' }), `${folder}.zip`);
      setDone(`${folder}.zip wird heruntergeladen.`);
    } catch (e) { setProblem(e instanceof Error ? e.message : 'Das ZIP konnte nicht erstellt werden.'); }
    finally { setBusy(''); }
  }

  const fields = copyFields(copy);
  const statusBadge = approved ? <StatusBadge tone="ok" dot>Freigegeben am {packDate(pack!.approvedAt).split('-').reverse().join('.')}</StatusBadge>
    : storedCurrent ? <StatusBadge tone="brand">Entwurf gespeichert</StatusBadge> : pack ? <StatusBadge tone="warn">Geändert – neu freigeben</StatusBadge>
    : <StatusBadge tone="neutral">Noch nicht freigegeben</StatusBadge>;
  return <div className="ad-pack">
    <PageHeader title={`Werbemittel für „${menu.name}“`}
      description="Bilder und Texte für Instagram/Facebook, Stories/Reels/TikTok und Google Ads – aus dem Banner des Menüs, immer auf Papier-Beige. Nichts wird automatisch gepostet."
      actions={<>
        {statusBadge}
        <Button variant="ghost" icon="back" disabled={!!busy} onClick={onBack}>Zurück</Button>
        <Button variant="secondary" busy={busy === 'save'} disabled={!!busy || !!blocker || storedCurrent} onClick={() => void store(false)}>Entwurf speichern</Button>
        <Button icon="check" busy={busy === 'approve'} disabled={!!busy || !!blocker || approved} onClick={() => void store(true)}>Freigeben</Button>
        <Button variant="secondary" icon="download" busy={busy === 'zip'} disabled={!!busy || !!zipBlocker} onClick={() => void downloadZip()}>ZIP herunterladen</Button>
      </>} />
    {pack && stale.length > 0 && <Notice tone="warn" title="Freigabe veraltet.">{stale.map(s => STALE_TEXT[s]).join(' ')} Die Bilder und Texte unten
      sind neu aus dem aktuellen Stand erzeugt; bitte prüfen und neu freigeben.</Notice>}
    {logo.state === 'error' || logo.state === 'none' ? <Notice tone="warn">{NO_LOGO}</Notice> : null}
    {blocker && !issues.length && <Notice tone="warn" action={onOpenBanners && <Button variant="secondary" size="sm" onClick={onOpenBanners}>Zu den Bannern</Button>}>{blocker}</Notice>}
    {problem && <Notice tone="danger">{problem}</Notice>}
    {done && <Notice tone="ok">{done}</Notice>}
    {!approved && !blocker && <p className="ad-hint" role="status">{zipBlocker}</p>}
    <Panel title="Bilder" description={`Preis ${savingShown(design) ? `${bannerPrice(design.priceCents)} statt ${bannerPrice(design.singleCents!)}` : bannerPrice(design.priceCents)} (Shop-Preis heute). Papier-Beige, Logo direkt auf dem Papier, Titel und Preis-Kreis rot.`}
      actions={<Switch label="Schutzzonen zeigen" checked={zones} onChange={e => setZones(e.target.checked)} />}>
      <div className="ad-previews">
        {PACK_IMAGES.map((image, i) => {
          const scene = scenes[i];
          return scene ? <AdPreview key={image.path} image={image} scene={scene} photos={photos} logo={logoImage} cutout={cutoutImage} zones={zones}
            label={`${image.short} für ${menu.name}`} />
            : <figure key={image.path} className="ad-preview is-missing"><div className="ad-preview-frame" style={{ aspectRatio: `${imageSize(image).width} / ${imageSize(image).height}` }}>
              <span>Kein Logo</span></div><figcaption><strong>{image.short}</strong></figcaption></figure>;
        })}
      </div>
      {zones && <p className="option-group-note">Gestrichelt: der Bereich, in dem Logo, Texte und Preis stehen. Außerhalb liegen die Bedienelemente der Plattform (Stories, Reels,
        TikTok) bzw. Googles Rand; dort steht höchstens das Foto.</p>}
      <p className="option-group-note">Logo 1:1 zeigt vorerst das Schriftlogo; eine Bildmarke nur mit der Figur gibt es noch nicht.</p>
    </Panel>
    <Panel title="Texte" description="Aus festen Vorlagen mit den Fakten des Menüs und des Betriebs (Hashtags unter Einstellungen › Werbetexte). Änderbar; die Zahl zeigt Zeichen / Grenze der Plattform."
      actions={<Button variant="ghost" size="sm" icon="refresh" disabled={!!busy} onClick={() => edit(fresh())}>Aus Vorlage neu erzeugen</Button>}>
      {issues.length > 0 && <Notice tone="warn" title="So kann das Paket nicht freigegeben werden."><ul className="ad-issues">{issues.map(t => <li key={t}>{t}</li>)}</ul></Notice>}
      <div className="ad-copy">
        {(Object.keys(COPY_GROUPS) as CopyField['group'][]).map(group => <fieldset key={group} className="ad-copy-group">
          <legend>{COPY_GROUPS[group]}</legend>
          {fields.filter(f => f.group === group).map(f => <CopyInput key={f.key} field={f} copy={copy} onChange={edit} disabled={!!busy} />)}
        </fieldset>)}
      </div>
    </Panel>
  </div>;
}

// Marketing → Werbemittel → Social Media (socialAssets.ts): the folder "assets" with insta, facebook and tiktok, every image
// drawn from the restaurant's logo on paper beige, as preview, single PNG and one ZIP. No approval: there are no prices or
// texts in them, only the logo.
const browserCanvas = () => typeof navigator !== 'undefined' && !/jsdom/i.test(navigator.userAgent);
function SocialPreview({ asset, scene, missing, logo, mark, zones, onDownload, busy }: {
  asset: SocialAsset; scene: Scene | null; missing: string; logo: Photo | null; mark: Photo | null; zones: boolean; onDownload: () => void; busy: boolean;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current, ctx = canvas && scene && typeof canvas.getContext === 'function' && browserCanvas() ? canvas.getContext('2d') : null;
    if (!canvas || !ctx || !scene) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    paintBanner(ctx, scene, [], PREVIEW_SCALE, { logo, mark });
  }, [scene, logo, mark]);
  const { width, height } = asset, zone = socialZone(asset), pct = (v: number, of: number) => `${(v / of) * 100}%`;
  return <figure className={`ad-preview social-preview${asset.kind === 'cover' ? ' is-cover' : ''}${scene ? '' : ' is-missing'}`}>
    <div className="ad-preview-frame" style={{ aspectRatio: `${width} / ${height}` }}>
      {scene ? <canvas ref={ref} width={Math.round(width * PREVIEW_SCALE)} height={Math.round(height * PREVIEW_SCALE)} role="img" aria-label={asset.label} />
        : <span>{missing}</span>}
      {scene && zones && zone && <span className={`ad-zone${zone.round ? ' is-round' : ''}`} aria-hidden="true" style={{ left: pct(zone.left, width), top: pct(zone.top, height),
        right: pct(zone.right, width), bottom: pct(zone.bottom, height) }} />}
    </div>
    <figcaption><strong>{asset.short}</strong> <span>{width} × {height} px · PNG</span></figcaption>
    {scene && <Button size="sm" variant="ghost" icon="download" disabled={busy} onClick={onDownload} aria-label={`${asset.label} herunterladen`}>PNG</Button>}
  </figure>;
}
function SocialMediaAssets({ db, tenantId, business }: { db: Db; tenantId: string; business: string }) {
  const logo = useBannerLogo(db, tenantId), logoImage = logo.state === 'ready' ? logo.image : null;
  const mark = useMemo<LogoMark | null>(() => {
    if (logo.state !== 'ready' || !browserCanvas()) return null;
    try { return loadLogoMark(logo.image, logo.aspect); } catch { return null; }
  }, [logo]);
  const [zones, setZones] = useState(false);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const [done, setDone] = useState('');
  const sizes = { logoAspect: logo.state === 'ready' ? logo.aspect : null, markAspect: mark?.aspect ?? null };
  const scenes = useMemo(() => SOCIAL_ASSETS.map(a => { try { return composeSocialAsset(a, sizes); } catch { return null; } }), [sizes.logoAspect, sizes.markAspect]);
  const images = { logo: logoImage, mark: mark?.image ?? null };
  const fileName = (a: SocialAsset) => `${SOCIAL_ROOT}_${a.path.replace('/', '_')}`;
  async function render(i: number) {
    const scene = scenes[i];
    if (!scene || !logoImage) throw new Error(NO_LOGO);
    const out = await renderAdScene(scene, images, encode);
    return new Uint8Array(await out.blob.arrayBuffer());
  }
  async function downloadOne(i: number) {
    setBusy(SOCIAL_ASSETS[i].path); setProblem(''); setDone('');
    try {
      const name = fileName(SOCIAL_ASSETS[i]);
      downloadBlob(new Blob([await render(i)], { type: 'image/png' }), name);
      setDone(`${name} wird heruntergeladen.`);
    } catch (e) { setProblem(e instanceof Error ? e.message : 'Das Bild konnte nicht erstellt werden.'); }
    finally { setBusy(''); }
  }
  async function downloadZip() {
    setBusy('zip'); setProblem(''); setDone('');
    try {
      const files = [{ name: `${SOCIAL_ROOT}/LIESMICH.txt`, data: new TextEncoder().encode(socialLiesmich(business, !!mark)) }];
      for (let i = 0; i < SOCIAL_ASSETS.length; i++) files.push({ name: `${SOCIAL_ROOT}/${SOCIAL_ASSETS[i].path}`, data: await render(i) });
      downloadBlob(new Blob([zipStore(files)], { type: 'application/zip' }), SOCIAL_ZIP);
      setDone(`${SOCIAL_ZIP} wird heruntergeladen.`);
    } catch (e) { setProblem(e instanceof Error ? e.message : 'Das ZIP konnte nicht erstellt werden.'); }
    finally { setBusy(''); }
  }
  const ready = logo.state === 'ready';
  return <Panel className="social-assets" title="Social Media"
    description="Bilder zum Einrichten von Instagram, Facebook und TikTok: Profilbild mit der Figur, das Facebook-Titelbild mit dem kompletten Logo, Vorlagen für Posts und Stories. Alles auf Papier-Beige, nur mit dem Logo des Betriebs. Nichts wird gepostet."
    actions={<>
      <Switch label="Schutzzonen zeigen" checked={zones} onChange={e => setZones(e.target.checked)} />
      <Button variant="secondary" icon="download" busy={busy === 'zip'} disabled={!!busy || !ready} onClick={() => void downloadZip()}>ZIP herunterladen</Button>
    </>}>
    {logo.state === 'error' || logo.state === 'none' ? <Notice tone="warn">{NO_LOGO}</Notice> : null}
    {problem && <Notice tone="danger">{problem}</Notice>}
    {done && <Notice tone="ok">{done}</Notice>}
    <p className="social-root"><Icon name="folder" /> <strong>{SOCIAL_ROOT}</strong></p>
    <div className="social-folders">
      {SOCIAL_FOLDERS.map(({ folder, label }) => <section key={folder} className="social-folder" aria-label={`Ordner ${SOCIAL_ROOT}/${folder}`}>
        <h3 className="social-folder-title"><Icon name="folder" /> {SOCIAL_ROOT}/{folder} <span>{label}</span></h3>
        <div className="ad-previews">
          {SOCIAL_ASSETS.map((a, i) => (a.folder === folder
            ? <SocialPreview key={a.path} asset={a} scene={ready ? scenes[i] : null} missing={logo.state === 'loading' ? 'Logo wird geladen …' : 'Kein Logo'} logo={logoImage} mark={mark?.image ?? null} zones={zones}
              busy={!!busy} onDownload={() => void downloadOne(i)} /> : null))}
        </div>
      </section>)}
    </div>
    {ready && <p className="option-group-note">{mark ? 'Profilbilder: die Figur aus dem Logo, ausgeschnitten aus dem Bild des Logos (nichts dazugezeichnet). Für ein schärferes Profilbild ein größeres Logo hochladen.'
      : 'Im Logo ist keine eigene Figur zu erkennen: die Profilbilder zeigen das ganze Logo.'}</p>}
    {zones && <p className="option-group-note">Gestrichelt: was die Plattform immer zeigt. Profilbilder werden rund zugeschnitten; das Facebook-Titelbild verliert
      am Handy links und rechts je {Math.round((1640 - MOBILE_COVER) / 2)} px; bei Stories, Reels und TikTok liegen oben, unten und rechts die Bedienelemente.</p>}
  </Panel>;
}

// Marketing → Werbemittel (docs/WERBEMITTEL.md): every menu with the state of its pack; a menu with a banner composed from
// photos opens its pack, a menu without one points to Marketing → Banner. Owners and admins only.
export default function AdAssets({ db, tenantId, role, onOpenBanners }: { db: Db; tenantId: string; role: Role | null; onOpenBanners?: () => void }) {
  const canEdit = isManager(role);
  const [rows, setRows] = useState<MenuRow[] | null>(null);
  const [business, setBusiness] = useState<AdBusiness | null>(null);
  const [aiPhotos, setAiPhotos] = useState<BannerPhoto[]>([]);
  const [products, setProducts] = useState<BannerProduct[]>([]);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<string | null>(null);

  async function load() {
    setError('');
    try {
      const [p, b, g, i, l, offers, packs, biz, photos] = await Promise.all([
        db.from('products').select(PRODUCT_COLUMNS).eq('tenant_id', tenantId).order('sort_order').order('name'),
        db.from('product_bundles').select('product_id, banner, pricing_mode, pricing_percent, pricing_amount_cents').eq('tenant_id', tenantId),
        db.from('product_option_groups').select('*').eq('tenant_id', tenantId).eq('kind', 'bundle_slot'),
        db.from('product_option_group_items').select('*').eq('tenant_id', tenantId).order('sort_order'),
        db.from('product_option_group_products').select('group_id, product_id, sort_order').eq('tenant_id', tenantId),
        db.rpc('get_menu_offers_v1', { p_tenant_id: tenantId, p_source: 'admin_ui' }),
        loadAdPacks(db, tenantId), loadAdBusiness(db, tenantId), loadAiPhotos(db, tenantId).catch(() => [] as BannerPhoto[]),
      ]);
      const failed = [p, b, g, i, l, offers].find(r => r.error);
      if (failed) throw new Error(failed.error.message || 'Die Menüs konnten nicht geladen werden.');
      const all: BannerProduct[] = p.data ?? [], bundles = b.data ?? [], ids = menuIdSet(bundles);
      const groups: SlotRow[] = g.data ?? [], items: OptionItemRow[] = i.data ?? [], links: SlotLink[] = l.data ?? [];
      const offerOf = new Map<string, BannerOffer>((Array.isArray(offers.data) ? offers.data : []).flatMap((m: any) =>
        m && typeof m.productId === 'string' && Number.isInteger(m.offer?.priceCents) && Number.isInteger(m.offer?.singleCents)
          ? [[m.productId, { priceCents: m.offer.priceCents, singleCents: m.offer.singleCents }]] : []));
      const menus = all.filter(x => ids.has(x.id));
      const ordered = [...menus].sort((a, c) => shopColorIndex(menus, a.id) - shopColorIndex(menus, c.id));
      setProducts(all); setBusiness(biz); setAiPhotos(photos);
      setRows(ordered.map(menu => {
        const bundle = bundles.find((x: { product_id: string }) => x.product_id === menu.id) as (MenuPricingRow & { banner: unknown }) | undefined;
        const stored = normalizeBanner(bundle?.banner), banner = stored?.composition ?? null;
        const lines = menuBannerLines(menuForm(menu, groups, items, links, all, bundle), all);
        const offer = offerOf.get(menu.id) ?? null;
        return { menu, banner, uploaded: !!stored && !banner, lines, offer, pack: packs.get(menu.id) ?? null,
          current: banner && offer ? packComposition(banner, offer) : null };
      }));
    } catch (e) { setError(e instanceof Error ? e.message : 'Die Werbemittel konnten nicht geladen werden.'); setRows([]); }
  }
  useEffect(() => { setRows(null); setOpen(null); if (canEdit) void load(); }, [tenantId, canEdit]);

  if (!canEdit) return <Notice tone="info">Werbemittel geben nur Inhaber und Admins frei.</Notice>;
  const selected = open ? rows?.find(r => r.menu.id === open) : undefined;
  if (selected && isReady(selected) && business) {
    return <PackEditor key={selected.menu.id} db={db} tenantId={tenantId} business={business} aiPhotos={aiPhotos} row={selected} products={products}
      onBack={() => setOpen(null)} onOpenBanners={onOpenBanners}
      onStored={pack => setRows(list => list?.map(r => (r.menu.id === pack.productId ? { ...r, pack } : r)) ?? list)} />;
  }
  return <div className="ad-assets-page">
    <div className="tab-intro"><div>
      <p>Ein Werbemittel-Paket je Menü: Bilder für Instagram/Facebook (1:1, 4:5), Stories/Reels/TikTok (9:16) und Google Ads (1,91:1, 1:1, 4:5,
        Logo 1:1 und 4:1) mit den passenden Texten. Es entsteht aus dem Banner des Menüs, immer auf Papier-Beige, mit dem heutigen Shop-Preis.
        Nach der Freigabe lädst du alles als ZIP herunter; gepostet wird nichts automatisch. Darunter unter Social Media die Bilder für Instagram, Facebook
        und TikTok (Ordner assets).</p></div></div>
    {error && <Notice tone="danger" action={<Button variant="secondary" size="sm" onClick={() => void load()}>Erneut laden</Button>}>{error}</Notice>}
    <Panel className="menus-list ad-menu-list">
      {rows === null ? <EmptyState compact title="Lade Menüs …" /> : rows.length ? rows.map(r => {
        const state = rowState(r), ready = isReady(r);
        return <ListRow key={r.menu.id} onClick={ready ? () => setOpen(r.menu.id) : undefined}
          leading={<span className="menu-thumb"><Icon name="adAssets" /></span>}
          title={<>{r.menu.name} <StatusBadge tone={state.tone}>{state.label}</StatusBadge></>}
          meta={!r.banner ? (r.uploaded ? 'Werbemittel entstehen aus einem Banner aus Produktfotos.' : 'Werbemittel entstehen aus dem Banner des Menüs.')
            : !r.offer ? NO_PRICE : `${r.current && savingShown(r.current) ? `${bannerPrice(r.current.priceCents)} statt ${bannerPrice(r.current.singleCents!)}` : bannerPrice(r.offer.priceCents)}`
              + (r.pack?.status === 'approved' && r.pack.approvedAt ? ` · freigegeben am ${packDate(r.pack.approvedAt).split('-').reverse().join('.')}` : '')}
          trailing={ready ? <Button size="sm" variant={r.pack ? 'secondary' : 'primary'} icon="adAssets" onClick={() => setOpen(r.menu.id)}>Werbemittel öffnen</Button>
            : !r.banner && onOpenBanners ? <Button size="sm" variant="secondary" icon="banners" onClick={onOpenBanners}>Erst Banner anlegen</Button> : null} />;
      }) : <EmptyState title="Noch kein Menü">Werbemittel gibt es für Menüs mit Banner. Menüs legst du unter Sortiment → Menüs / Combos an.</EmptyState>}
    </Panel>
    <SocialMediaAssets db={db} tenantId={tenantId} business={business?.business ?? ''} />
  </div>;
}
