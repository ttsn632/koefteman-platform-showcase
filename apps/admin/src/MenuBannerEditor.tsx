import { useEffect, useMemo, useRef, useState } from 'react';
import { saveMenuBanner, type MenuBanner } from './menuBanner';
import {
  BANNER_COLORS, BANNER_SIZES, BANNER_TEMPLATE, MAX_PHOTOS, NO_PRICE, PHOTO_BUCKET, TITLE_MAX, bannerAltText, bannerDesign, bannerPrice, bannerStale,
  composeBanner, compositionPhotos, compositionProblem, defaultComposition, layoutName, loadBannerLogo, loadBannerPhotos, loadRenderPhotos, localToday,
  ownPhoto, paintBanner, photoCandidates, preloadBannerFonts, publishedComposition, renderBannerFiles, renderBannerImage, rotationColor,
  savingShown, type BannerComposition, type BannerDesign, type BannerFormat, type BannerOffer, type PhotoProduct, type PublishedComposition,
} from './menuBannerCompose';
import { encode } from './menuBannerImage';
import {
  BannerPhotoRefusal, bannerAiCostLine, decideBannerPhoto, generateBannerPhoto, latestApproved, loadBannerAiState, loadBannerPhotoImage, openCandidate, photoChanged,
  type BannerAiState, type BannerPhoto,
} from './bannerPhotoModel';
import { loadTenantLogo, logoImageSource } from './tenantLogo';
import type { MenuForm, MenuProduct } from './menuModel';
import Button from './ui/Button';
import Field from './ui/Field';
import Notice from './ui/Notice';
import PageHeader from './ui/PageHeader';
import Panel from './ui/Panel';
import Segmented from './ui/Segmented';
import StatusBadge from './ui/StatusBadge';
import Switch from './ui/Switch';

export type BannerProduct = MenuProduct & PhotoProduct & { sort_order: number };
// The formats the editor shows: the two the shop uses, then the square to download.
const FORMATS: { format: BannerFormat; label: string }[] = [
  { format: 'carousel', label: 'Karussell 16:9 · Menü-Reihe und Menü-Dialog' },
  { format: 'card', label: 'Karte 4:3 · Menükarte und Admin-Liste' },
  { format: 'square', label: 'Quadrat 1:1 · z. B. Instagram, nicht im Shop' },
];
type Db = any;
export const photoUrl = (db: Db) => (path: string) => db.storage.from(PHOTO_BUCKET).getPublicUrl(path).data.publicUrl as string;

// The restaurant's logo for the banner (docs/MANDANTEN_LOGO.md): the uploaded file (downloaded with the member's
// session) or its https address (loaded with CORS, so the canvas can be exported). "none": the restaurant has no logo
// and the banner has none; "error": it has one that cannot be loaded, so nothing is published without it.
export type BannerLogo = { state: 'loading' | 'none' | 'error' } | { state: 'ready'; image: HTMLImageElement; aspect: number };
export function useBannerLogo(db: Db, tenantId: string): BannerLogo {
  const [logo, setLogo] = useState<BannerLogo>({ state: 'loading' });
  useEffect(() => {
    let live = true, objectUrl: string | null = null;
    setLogo({ state: 'loading' });
    void (async () => {
      const src = await logoImageSource(db, await loadTenantLogo(db, tenantId), blob => (objectUrl = URL.createObjectURL(blob)));
      const loaded = src ? await loadBannerLogo(src) : null;
      if (live) setLogo(!src ? { state: 'none' } : loaded ? { state: 'ready', ...loaded } : { state: 'error' });
    })().catch(() => { if (live) setLogo({ state: 'error' }); });
    return () => { live = false; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [db, tenantId]);
  return logo;
}
export const LOGO_ERROR = 'Das Logo des Betriebs konnte nicht geladen werden (Einstellungen › Logo). Ohne Logo wird kein Banner veröffentlicht.';
// The design with the logo the banner draws.
const withLogo = (design: BannerDesign, logo: BannerLogo): BannerDesign => ({ ...design, logoAspect: logo.state === 'ready' ? logo.aspect : null });

// A live preview of a banner: the scene of menuBannerCompose.ts painted on a canvas at `scale` of the export size, so the
// preview is the exported image. Photos load once per set of paths; until then their tiles are plain paper.
export function BannerCanvas({ design, photos, urlOf, preset, logo = null, cutout = null, scale = 0.5, className = '' }:
  { design: BannerDesign; photos: readonly string[]; urlOf: (path: string) => string; preset: BannerFormat; logo?: HTMLImageElement | null;
    cutout?: HTMLImageElement | null; scale?: number; className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [loaded, setLoaded] = useState<(HTMLImageElement | null)[]>([]);
  const key = photos.join('|');
  useEffect(() => {
    let live = true;
    void preloadBannerFonts().then(() => loadBannerPhotos(photos, urlOf)).then(images => { if (live) setLoaded(images); });
    return () => { live = false; };
  }, [key]);
  const scene = useMemo(() => composeBanner(design, preset), [JSON.stringify(design), preset]);
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas && typeof canvas.getContext === 'function' && !/jsdom/i.test(navigator.userAgent) ? canvas.getContext('2d') : null;
    if (!canvas || !ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    paintBanner(ctx, scene, loaded, scale, { logo, cutout });
  }, [scene, loaded, scale, logo, cutout]);
  return <canvas ref={ref} className={`banner-canvas preset-${preset} ${className}`.trim()} width={Math.round(scene.width * scale)} height={Math.round(scene.height * scale)}
    role="img" aria-label={bannerAltText(design)} />;
}

// The stored composition to edit, in the current layout: a Coupon Rot banner opens as Coupon Foto (its colour when the
// palette has it, else the menu's rotation colour; Coupon Foto has no badge). Its photos that are still the square crop
// of a product of the restaurant (a product may have lost its photo since); none left: the menu's first photos. A banner
// with an image from OpenAI opens with the image the shop shows; the editor says so when it is no longer the approved one.
function openComposition(tenantId: string, name: string, form: MenuForm, products: readonly BannerProduct[], colorIndex: number, stored?: PublishedComposition): BannerComposition {
  const fresh = defaultComposition(tenantId, name, form, products, colorIndex);
  if (!stored) return fresh;
  const { priceCents: _price, singleCents: _single, ...edited } = stored;
  const photos = edited.photos.filter(id => !!ownPhoto(tenantId, products.find(x => x.id === id)));
  const color = Object.hasOwn(BANNER_COLORS, edited.color) ? edited.color : rotationColor(colorIndex);
  return { ...edited, template: BANNER_TEMPLATE, color, badge: '', photos: photos.length ? photos : fresh.photos };
}
// The image from OpenAI for the canvas (downloaded from the private bucket with the member's session), or null.
export function useBannerPhotoImage(db: Db, path: string | null | undefined) {
  const [image, setImage] = useState<{ path: string; image: HTMLImageElement } | null>(null);
  useEffect(() => {
    let live = true, url: string | null = null;
    if (!path) { setImage(null); return; }
    void loadBannerPhotoImage(db, path).then(loaded => {
      if (!loaded) { if (live) setImage(null); return; }
      url = loaded.url;
      if (live) setImage({ path, image: loaded.image }); else URL.revokeObjectURL(loaded.url);
    }).catch(() => { if (live) setImage(null); });
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [db, path]);
  return image && image.path === path ? image.image : null;
}
// The composition's photo paths, or null when one is not an own product photo.
function photoPaths(tenantId: string, c: BannerComposition, products: readonly BannerProduct[]) {
  try { return compositionPhotos(tenantId, c.photos, products).map(p => p.path); } catch { return null; }
}

// The card after saving a new menu (docs/MENU_BANNER.md, "Ablauf"): not blocking (no backdrop, the page stays usable),
// with a draft from the menu's product photos; "Banner erstellen" opens the editor, "Später" closes it (the list then
// shows "Kein Banner" with "Banner erstellen"). Without photos it points to the products instead.
export function MenuBannerNudge({ db, tenantId, menu, form, products, offer, colorIndex = 0, onCreate, onLater, onOpenProducts }: {
  db: Db; tenantId: string; menu: { id: string; name: string; is_available: boolean }; form: MenuForm; products: readonly BannerProduct[];
  offer?: BannerOffer | null; colorIndex?: number; onCreate: () => void; onLater: () => void; onOpenProducts?: () => void;
}) {
  const draft = useMemo(() => defaultComposition(tenantId, menu.name, form, products, colorIndex), [tenantId, menu.name, form, products, colorIndex]);
  const logo = useBannerLogo(db, tenantId);
  const paths = photoPaths(tenantId, draft, products);
  const ready = !!paths && paths.length > 0;
  return <div className="banner-nudge" role="status" aria-live="polite">
    {ready && offer && <button type="button" className="banner-nudge-preview" onClick={onCreate} aria-label="Banner-Entwurf öffnen">
      <BannerCanvas design={withLogo(bannerDesign(draft, form, products, offer), logo)} photos={paths} urlOf={photoUrl(db)} preset="card"
        logo={logo.state === 'ready' ? logo.image : null} scale={0.2} /></button>}
    <div className="banner-nudge-body">
      <span className="banner-nudge-saved">„{menu.name}“ gespeichert · {menu.is_available ? 'im Shop' : 'noch nicht im Shop'}</span>
      <strong>Banner für dieses Menü erstellen? <StatusBadge tone="brand">empfohlen</StatusBadge></strong>
      <p>{ready ? 'Ein Entwurf aus den Originalfotos der Menü-Produkte liegt bereit. Keine KI-Bilder.'
        : 'Für ein Banner fehlen Produktfotos. Fotos lädst du im Produkt hoch.'}</p>
      <div className="banner-nudge-actions">
        {ready ? <Button size="sm" icon="image" onClick={onCreate}>Banner erstellen</Button>
          : onOpenProducts && <Button size="sm" variant="secondary" onClick={onOpenProducts}>Zu den Produkten</Button>}
        <Button size="sm" variant="ghost" onClick={onLater}>Später</Button>
      </div>
    </div>
    <Button size="sm" variant="ghost" icon="close" className="banner-nudge-close" aria-label="Hinweis schließen" onClick={onLater} />
  </div>;
}

// The banner editor (docs/MENU_BANNER.md, "Banner aus Produktfotos"): the colour from the fixed palette (pre-set by the
// menu's place in the shop, colorIndex), up to four of the menu's own product photos, title, saving and the last day; a
// preview in a mini shop (phone or desktop) and the three formats (the square only to download). The restaurant's logo
// comes from its settings. "Im Shop veröffentlichen" draws both stored files and sets them with set_menu_banner_v1, so the banner is in
// the shop's menu row at once (while the menu is "Im Shop"). Publishing again is always possible, so a banner can take
// up changed prices or photos; a banner whose prices no longer match the menu's offer is hidden in the shop until then.
// Without a price (the menu cannot be put together right now) nothing is published.
export default function MenuBannerEditor({ db, tenantId, menu, form, products, offer, banner, colorIndex = 0, aiPhotos = [], onAiPhotos, onClose, onPublished, onOpenProducts }: {
  db: Db; tenantId: string; menu: { id: string; name: string; is_available: boolean }; form: MenuForm; products: readonly BannerProduct[];
  offer?: BannerOffer | null; banner: MenuBanner | null; colorIndex?: number;
  // The restaurant's stored images from OpenAI (bannerPhotoModel.loadBannerPhotos, loaded before the editor opens) and the
  // change after a decision.
  aiPhotos?: readonly BannerPhoto[]; onAiPhotos?: (photos: BannerPhoto[]) => void;
  onClose: () => void; onPublished: (banner: MenuBanner | null) => void; onOpenProducts?: () => void;
}) {
  const [done, setDone] = useState('');
  const urlOf = useMemo(() => photoUrl(db), [db]);
  const candidates = useMemo(() => photoCandidates(tenantId, form, products), [tenantId, form, products]);
  const approved = aiPhotos.find(p => p.productId === menu.id && p.status === 'approved') ?? null;
  const [c, setC] = useState<BannerComposition>(() => openComposition(tenantId, menu.name, form, products, colorIndex, banner?.composition));
  // The image from OpenAI (docs/MENU_BANNER.md "KI-Bild"): the Worker's switch and day cap, a new image waiting for the
  // owner's decision (shown in the preview, not publishable until taken over or discarded; one left open last time is
  // shown again), the style anchor.
  const [ai, setAi] = useState<BannerAiState | null | 'error'>(null);
  const [candidate, setCandidate] = useState<BannerPhoto | null>(() => openCandidate(aiPhotos, menu.id));
  const [generating, setGenerating] = useState(false);
  const [deciding, setDeciding] = useState(false);
  const [useAnchor, setUseAnchor] = useState(true);
  const anchor = latestApproved(aiPhotos);
  useEffect(() => {
    let live = true;
    void loadBannerAiState(db, tenantId).then(s => { if (live) setAi(s); }, () => { if (live) setAi('error'); });
    return () => { live = false; };
  }, [db, tenantId]);
  const shownPhoto = candidate ?? (c.cutout ? aiPhotos.find(p => p.id === c.cutout && p.productId === menu.id) ?? null : null);
  // The banner shows an image that is no longer the menu's approved one (a newer one was taken over, or none is).
  const oldCutout = !!c.cutout && c.cutout !== approved?.id;
  const cutoutImage = useBannerPhotoImage(db, shownPhoto?.path);
  const logo = useBannerLogo(db, tenantId), logoImage = logo.state === 'ready' ? logo.image : null;
  const [downloading, setDownloading] = useState(false);
  const [device, setDevice] = useState<'phone' | 'desktop'>('phone');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [published, setPublished] = useState(!!banner?.composition);
  const [dirty, setDirty] = useState(!banner?.composition || bannerStale(banner.composition, offer) || (!!banner.composition.cutout && banner.composition.cutout !== approved?.id));
  const paths = useMemo(() => photoPaths(tenantId, c, products), [tenantId, c, products]);
  const composed = offer ? withLogo(bannerDesign(c, form, products, offer), logo) : null;
  // The preview shows a new image waiting for the decision in the image area; publishing uses only the approved one.
  const design = composed && candidate ? { ...composed, cutout: true } : composed;
  const stale = !!banner?.composition && bannerStale(banner.composition, offer);
  const issue = compositionProblem(c, localToday()) ?? (paths ? null : 'Das Banner nutzt nur eigene Produktfotos aus dem Sortiment.') ?? (design ? null : NO_PRICE)
    ?? (logo.state === 'loading' ? 'Das Logo wird geladen …' : logo.state === 'error' ? LOGO_ERROR : null)
    ?? (candidate ? 'Erst über das neue KI-Bild entscheiden: „Bild übernehmen“ oder „Verwerfen“.' : null)
    ?? (oldCutout ? (approved ? 'Erst wählen: das neu übernommene KI-Bild oder die Fotokacheln.' : 'Erst das KI-Bild ausschalten: es ist nicht mehr übernommen.') : null)
    ?? (design?.cutout && !cutoutImage ? 'Das KI-Bild wird geladen …' : null);
  const relayout = !!banner?.composition && banner.composition.template !== BANNER_TEMPLATE;
  const anyPhoto = candidates.some(x => x.path);

  const update = (next: Partial<BannerComposition>) => { setC(prev => ({ ...prev, ...next })); setDirty(true); setProblem(''); setDone(''); };
  function togglePhoto(id: string, on: boolean) {
    if (on && c.photos.length >= MAX_PHOTOS) { setProblem(`Höchstens ${MAX_PHOTOS} Fotos.`); return; }
    if (!on && c.photos.length <= 1) { setProblem('Mindestens 1 Foto.'); return; }
    update({ photos: on ? [...c.photos, id] : c.photos.filter(x => x !== id) });
  }
  function movePhoto(id: string, step: -1 | 1) {
    const i = c.photos.indexOf(id), j = i + step;
    if (i < 0 || j < 0 || j >= c.photos.length) return;
    const photos = [...c.photos]; [photos[i], photos[j]] = [photos[j], photos[i]];
    update({ photos });
  }
  async function publish() {
    if (issue || !paths || !design) { setProblem(issue ?? ''); return; }
    setBusy(true); setProblem('');
    try {
      const images = await renderBannerFiles(tenantId, design, paths, urlOf, encode, { logo: logoImage, cutout: cutoutImage });
      const saved = await saveMenuBanner(db, tenantId, menu.id, { kind: 'compose', composition: publishedComposition(c, design), images });
      setPublished(true); setDirty(false);
      setDone(menu.is_available ? 'Veröffentlicht · steht jetzt im Shop in der Menü-Reihe.' : 'Gespeichert · steht im Shop in der Menü-Reihe, sobald das Menü „Im Shop“ ist.');
      onPublished(saved ?? null);
    } catch (e) { setProblem(e instanceof Error ? e.message : 'Das Banner konnte nicht veröffentlicht werden.'); }
    finally { setBusy(false); }
  }
  // The square (1:1, e.g. for social media) as a file to save; it is not stored or shown in the shop.
  async function downloadSquare() {
    if (issue || !paths || !design) { setProblem(issue ?? ''); return; }
    setDownloading(true); setProblem('');
    try {
      const photos = await loadRenderPhotos(tenantId, paths, urlOf);
      const image = await renderBannerImage(design, 'square', photos, { logo: logoImage, cutout: cutoutImage }, encode);
      const url = URL.createObjectURL(image.blob), link = document.createElement('a');
      link.href = url; link.download = `banner-${menu.name.trim().toLowerCase().replace(/[^a-z0-9äöüß]+/g, '-').replace(/^-|-$/g, '') || 'menue'}-1x1.${image.type === 'image/webp' ? 'webp' : 'jpg'}`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    } catch (e) { setProblem(e instanceof Error ? e.message : 'Das Bild konnte nicht erstellt werden.'); }
    finally { setDownloading(false); }
  }

  // One image from OpenAI from the chosen photos (in their order); it waits in the preview for the owner's decision.
  // "Neu erzeugen" first discards the image waiting in the preview.
  async function generate() {
    if (!paths || generating) return;
    setGenerating(true); setProblem(''); setDone('');
    try {
      let photos = aiPhotos;
      if (candidate) {
        await decideBannerPhoto(db, tenantId, candidate.id, 'discarded');
        photos = aiPhotos.filter(p => p.id !== candidate.id);
        setCandidate(null); onAiPhotos?.([...photos]);
      }
      const r = await generateBannerPhoto(db, tenantId, menu.id, c.photos, useAnchor && anchor ? anchor.id : null);
      setCandidate(r.photo);
      onAiPhotos?.([r.photo, ...photos]);
      if (ai && ai !== 'error' && r.day) setAi({ ...ai, day: r.day });
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'Das KI-Bild konnte nicht erzeugt werden.');
      if (e instanceof BannerPhotoRefusal && e.day && ai && ai !== 'error') setAi({ ...ai, day: e.day });
    } finally { setGenerating(false); }
  }
  async function decide(photo: BannerPhoto, status: 'approved' | 'discarded') {
    setDeciding(true); setProblem(''); setDone('');
    try {
      const saved = await decideBannerPhoto(db, tenantId, photo.id, status);
      const rest = aiPhotos.filter(p => p.id !== photo.id).map(p => (status === 'approved' && p.productId === saved.productId && p.status === 'approved' ? { ...p, status: 'replaced' as const } : p));
      onAiPhotos?.(status === 'approved' ? [saved, ...rest] : rest);
      if (candidate?.id === photo.id) setCandidate(null);
      if (status === 'approved') { update({ cutout: saved.id }); setDone('KI-Bild übernommen. Mit „Veröffentlichen“ kommt es in den Shop.'); }
      else if (c.cutout === photo.id) { const { cutout: _gone, ...rest2 } = c; setC(rest2); setDirty(true); }
    } catch (e) { setProblem(e instanceof Error ? e.message : 'Das hat nicht geklappt.'); }
    finally { setDeciding(false); }
  }
  const useCutout = (on: boolean) => {
    if (on && approved) update({ cutout: approved.id });
    else { setC(prev => { const { cutout: _gone, ...rest } = prev; return rest; }); setDirty(true); setProblem(''); setDone(''); }
  };
  const aiState = ai && ai !== 'error' ? ai : null;
  const changed = !!approved && photoChanged(approved, products);

  const others = <span className="banner-shop-card is-placeholder" aria-hidden="true"><span /></span>;
  return <div className="banner-editor">
    <PageHeader title={`Banner für „${menu.name}“`} description={`${layoutName(BANNER_TEMPLATE)}: Logo, Titel, Inhalt, Preis und die Originalfotos des Menüs. Erscheint im Shop in der Menü-Reihe und oben im Menü-Dialog.`}
      actions={<>
        {published && <StatusBadge tone="ok" dot>{menu.is_available ? 'Im Shop' : 'Gespeichert'}</StatusBadge>}
        <Button variant="ghost" icon="back" disabled={busy} onClick={onClose}>{published && !dirty ? 'Zurück zu den Menüs' : 'Verwerfen'}</Button>
        <Button icon="send" busy={busy} disabled={!!issue} onClick={() => void publish()}>{published ? 'Änderungen veröffentlichen' : 'Im Shop veröffentlichen'}</Button>
      </>} />
    <Notice tone="info" title="Nur Originalfotos.">Der Banner wird aus den Produktfotos zusammengesetzt, die du im Sortiment hinterlegt hast – keine
      Stockfotos. Bearbeitet werden die Fotos nur durch Zuschnitt. Ein KI-Bild für die Bildfläche entsteht nur auf deinen Klick aus genau
      diesen Fotos und kommt erst ins Banner, wenn du es übernimmst. Name, Preise und Gültigkeit kommen aus dem Menü.</Notice>
    {!anyPhoto && <Notice tone="warn" title="Für ein Banner fehlen Produktfotos." action={onOpenProducts && <Button variant="secondary" size="sm" onClick={onOpenProducts}>Zu den Produkten</Button>}>
      Fotos lädst du im Produkt hoch.</Notice>}
    {!design && <Notice tone="warn">{NO_PRICE}</Notice>}
    {stale && design && <Notice tone="warn" title="Banner veraltet.">Die Preise im Banner stimmen nicht mehr mit dem Shop überein; der Shop zeigt das Menü
      deshalb ohne Banner. Mit „Änderungen veröffentlichen“ kommt es mit dem aktuellen Preis zurück.</Notice>}
    {relayout && <Notice tone="info" title={`Neues Layout „${layoutName(BANNER_TEMPLATE)}“.`}>Das gespeicherte Banner nutzt noch „{layoutName(banner!.composition!.template)}“.
      Mit „Änderungen veröffentlichen“ ersetzt das neue Layout es im Shop; bis dahin bleibt das bisherige Banner.</Notice>}
    {logo.state === 'error' && <Notice tone="warn">{LOGO_ERROR}</Notice>}
    {problem && <Notice tone="danger">{problem}</Notice>}
    {done && <Notice tone="ok">{done}</Notice>}
    <div className="banner-editor-grid">
      <div className="banner-editor-controls">
        <Panel title="Hintergrundfarbe" description="Alles andere setzt die Software immer gleich: Schrift, Positionen, Größen.">
          <div className="banner-colors" role="group" aria-label="Hintergrundfarbe">
            {Object.keys(BANNER_COLORS).map(color => <button key={color} type="button" className="banner-color" aria-pressed={c.color === color}
              aria-label={BANNER_COLORS[color]} title={BANNER_COLORS[color]} style={{ background: color }} onClick={() => update({ color })} />)}
          </div>
        </Panel>
        <Panel title="Fotos aus dem Sortiment" description={`Bis zu ${MAX_PHOTOS} · die Reihenfolge bestimmt die Anordnung (das erste ist das größte).`}
          actions={<span className="banner-count">{c.photos.length}/{MAX_PHOTOS}</span>}>
          <ul className="banner-photos">
            {candidates.map(p => {
              const index = c.photos.indexOf(p.productId), on = index >= 0;
              return <li key={p.productId} className={`banner-photo${p.path ? '' : ' is-missing'}`}>
                <span className="menu-thumb">{p.path ? <img src={urlOf(p.path)} alt="" /> : null}</span>
                <span className="banner-photo-text"><strong>{on ? `${index + 1}. ` : ''}{p.name}</strong>
                  <small>{p.path ? `Originalfoto aus „Sortiment › ${p.name}“` : 'Kein Foto: erscheint nicht im Banner. Fotos lädst du im Produkt hoch.'}</small></span>
                <span className="banner-photo-actions">
                  {on && <><Button variant="ghost" size="sm" aria-label={`${p.name} nach vorne`} disabled={index === 0} onClick={() => movePhoto(p.productId, -1)}>↑</Button>
                    <Button variant="ghost" size="sm" aria-label={`${p.name} nach hinten`} disabled={index === c.photos.length - 1} onClick={() => movePhoto(p.productId, 1)}>↓</Button></>}
                  <Switch label={<span className="sr-only">Foto von {p.name} verwenden</span>} checked={on} disabled={!p.path} onChange={e => togglePhoto(p.productId, e.target.checked)} />
                </span>
              </li>;
            })}
            {!candidates.length && <li className="banner-photo is-missing"><small>Das Menü hat noch keine Produkte.</small></li>}
          </ul>
        </Panel>
        <Panel title="KI-Bild für die Bildfläche" description="Ein freigestelltes Produktbild von OpenAI aus genau den gewählten Fotos, mit festem Prompt. Logo, Texte und Preis zeichnet weiter die Software.">
          <div className="banner-ai">
            {ai === null && <small>Lade …</small>}
            {ai === 'error' && <Notice tone="warn">Der Status des KI-Bilds konnte nicht geladen werden. Die Fotos füllen die Bildfläche.</Notice>}
            {aiState && !aiState.enabled && <Notice tone="info" title="KI-Bild ist ausgeschaltet.">{aiState.message ?? 'KI-Bild ist noch nicht eingerichtet.'}</Notice>}
            {approved && !candidate && <Switch label="KI-Bild im Banner zeigen" checked={!!c.cutout} onChange={e => useCutout(e.target.checked)}
              description={c.cutout ? 'Das übernommene KI-Bild füllt die Bildfläche.' : 'Die Fotokacheln füllen die Bildfläche.'} />}
            {oldCutout && !candidate && <Notice tone="warn" title={approved ? 'Neueres KI-Bild übernommen.' : 'KI-Bild nicht mehr übernommen.'}
              action={approved ? <Button variant="secondary" size="sm" onClick={() => useCutout(true)}>Neues KI-Bild verwenden</Button>
                : <Button variant="secondary" size="sm" onClick={() => useCutout(false)}>Fotokacheln verwenden</Button>}>
              {approved ? 'Der Shop zeigt noch das bisherige KI-Bild. Wähle das neue KI-Bild oder die Fotokacheln und veröffentliche die Änderung.'
                : 'Der Shop zeigt ein KI-Bild, das nicht mehr übernommen ist. Mit den Fotokacheln oder einem neuen KI-Bild veröffentlichen.'}</Notice>}
            {changed && !candidate && <Notice tone="warn" title="Produktfoto geändert – Bild neu erzeugen?">Ein Foto, aus dem das übernommene KI-Bild entstand, wurde seitdem geändert.</Notice>}
            {candidate && <div className="banner-ai-decision" role="group" aria-label="Neues KI-Bild">
              <p>Neues KI-Bild in der Vorschau. Passt es zu deinen Produkten?</p>
              <span className="banner-ai-actions">
                <Button size="sm" icon="check" busy={deciding} disabled={generating} onClick={() => void decide(candidate, 'approved')}>Bild übernehmen</Button>
                <Button size="sm" variant="secondary" icon="sparkles" busy={generating} disabled={deciding || !aiState?.enabled || aiState.day?.allowed === false} onClick={() => void generate()}>Neu erzeugen</Button>
                <Button size="sm" variant="ghost" icon="trash" disabled={deciding || generating} onClick={() => void decide(candidate, 'discarded')}>Verwerfen</Button>
              </span>
              <small>„Neu erzeugen“ verwirft das aktuelle Bild und erzeugt ein neues.</small>
              {aiState?.day?.allowed === false && aiState.day.message && <Notice tone="warn">{aiState.day.message}</Notice>}
            </div>}
            {aiState?.enabled && !candidate && <>
              {anchor && <Switch label="Stil wie das zuletzt übernommene KI-Bild" checked={useAnchor} onChange={e => setUseAnchor(e.target.checked)}
                description="Kamera, Licht und Größe wie beim übernommenen Bild; gezeigt werden nur die Produkte dieses Menüs." />}
              <span className="banner-ai-actions">
                <Button size="sm" variant="secondary" icon="sparkles" busy={generating} disabled={!paths || aiState.day?.allowed === false}
                  onClick={() => void generate()}>KI-Bild erzeugen</Button>
              </span>
              <small className="banner-ai-cost">{bannerAiCostLine(aiState)}</small>
              {aiState.day?.allowed === false && aiState.day.message && <Notice tone="warn">{aiState.day.message}</Notice>}
            </>}
            {generating && <small role="status">OpenAI zeichnet das Bild, das dauert etwa 20–60 Sekunden …</small>}
          </div>
        </Panel>
        <Panel title="Texte" description="Aus dem Menü, änderbar.">
          <div className="banner-texts">
            <Field label="Titel" hint={`Höchstens ${TITLE_MAX} Zeichen, damit er auf dem Handy groß bleibt.`}>
              {id => <input id={id} value={c.title} maxLength={TITLE_MAX} onChange={e => update({ title: e.target.value })} />}</Field>
            <Switch label="Ersparnis zeigen" checked={c.showSaving} onChange={e => update({ showSaving: e.target.checked })}
              description={!design ? undefined : design.singleCents !== null && design.singleCents > design.priceCents
                ? `${bannerPrice(design.priceCents)} statt ${bannerPrice(design.singleCents)} (Summe der Einzelpreise im Shop, kein früherer Preis).`
                : `Das Menü kostet ${bannerPrice(design.priceCents)}; es ist nicht günstiger als die Produkte einzeln, eine Ersparnis erscheint nicht.`} />
            <Field label="Gültig bis" hint="Leer = ohne Enddatum. Danach verschwindet das Banner automatisch aus dem Shop; das Menü bleibt.">
              {id => <input id={id} type="date" value={c.validUntil ?? ''} onChange={e => update({ validUntil: e.target.value || null })} />}</Field>
          </div>
        </Panel>
      </div>
      <div className="banner-editor-preview">
        <Panel title="Vorschau im Shop" actions={<Segmented label="Gerät" value={device} onChange={setDevice}
          options={[{ value: 'phone', label: 'Handy' }, { value: 'desktop', label: 'Desktop' }]} />}>
          <div className={`banner-shop device-${device}`}>
            <div className="banner-shop-head" aria-hidden="true"><span /><span /></div>
            <div className="banner-shop-cats" aria-hidden="true"><i className="on">Menüs</i><i>Hauptgerichte</i><i>Beilagen</i>{device === 'desktop' && <><i>Getränke</i><i>Extras</i></>}</div>
            <div className="banner-shop-row">
              <figure className="banner-shop-card">
                {paths && design ? <BannerCanvas design={design} photos={paths} urlOf={urlOf} preset="carousel" logo={logoImage} cutout={cutoutImage} scale={device === 'phone' ? 0.25 : 0.3} />
                  : <span className="banner-shop-empty">{paths ? 'Kein Preis' : 'Kein Foto'}</span>}
                <figcaption><strong>{menu.name}</strong>{design && <span>{bannerPrice(design.priceCents)}</span>}</figcaption>
              </figure>
              {others}{device === 'desktop' && others}
            </div>
          </div>
        </Panel>
        <Panel title="Formate" description="Karussell und Karte werden beim Veröffentlichen als Bild gespeichert (WebP); das Quadrat lädst du bei Bedarf herunter.">
          <div className="banner-formats">
            {FORMATS.map(({ format, label }) => <figure key={format}>
              {paths && design && <BannerCanvas design={design} photos={paths} urlOf={urlOf} preset={format} logo={logoImage} cutout={cutoutImage} scale={0.4} />}
              <figcaption>{label} · {BANNER_SIZES[format].width} × {BANNER_SIZES[format].height} px
                {format === 'square' && <Button variant="secondary" size="sm" icon="download" busy={downloading} disabled={!!issue} onClick={() => void downloadSquare()}>Quadrat herunterladen</Button>}
              </figcaption></figure>)}
          </div>
          {design && savingShown(design) && <p className="option-group-note">„statt“ ist die Summe der heutigen Einzelpreise im Shop, kein früherer Preis. Ändern sich die Preise, blendet der Shop das Banner aus, bis es hier neu veröffentlicht wird.</p>}
        </Panel>
      </div>
    </div>
  </div>;
}
