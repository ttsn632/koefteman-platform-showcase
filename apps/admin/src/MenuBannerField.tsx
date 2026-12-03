import { useEffect, useMemo, useRef, useState, type MutableRefObject, type PointerEvent } from 'react';
import {
  BANNER_ACCEPT, BANNER_PRESETS, DEFAULT_BACKGROUND, MAX_ZOOM, PRESET_KEYS, bannerFileProblem, containCrop, cropStyle, cropUncovered, cropZoom,
  defaultCrop, fitCrop, minZoom, panCrop, zoomCrop,
  type BannerBackground, type BannerDraft, type BannerImage, type BannerPreset, type Crop, type MenuBanner,
} from './menuBanner';
import { loadBannerImage, prepareBannerSource, renderBannerCrop } from './menuBannerImage';
import Button from './ui/Button';
import Notice from './ui/Notice';
import Segmented from './ui/Segmented';

type Edit = { src: string; objectUrl: boolean; image: HTMLImageElement; source: BannerImage | { path: string }; crops: Record<BannerPreset, Crop>; background: BannerBackground; preset: BannerPreset };

// The banner of a menu in the menu editor (docs/MENU_BANNER.md): an image designed elsewhere (e.g. in Canva), uploaded
// here, with one crop per place the shop shows it (carousel 16:9, card 4:3). Changes stay a draft until the menu is
// saved; MenuCatalog then uploads them with saveMenuBanner (menuBanner.ts). onCompose opens the banner editor that composes
// a banner from the menu's product photos (MenuBannerEditor.tsx); a composed banner is changed there, not cropped here.
// While the crop editor is open or an image for it is still loading, commitCrop holds a function that (after the load)
// applies the crop as „Zuschnitt übernehmen“ does and returns the new draft (null when it failed), so saving the menu
// never drops a chosen image; null when nothing is open.
export default function MenuBannerField({ banner, draft, onDraft, urlOf, disabled, onCompose, commitCrop }:
  { banner: MenuBanner | null; draft: BannerDraft; onDraft: (draft: BannerDraft) => void; urlOf: (path: string) => string; disabled: boolean; onCompose?: () => void;
    commitCrop?: MutableRefObject<(() => Promise<BannerDraft | null>) | null> }) {
  const input = useRef<HTMLInputElement>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [loading, setLoading] = useState<Promise<Edit | null> | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const drafted = useMemo(() => draft.kind === 'set' || draft.kind === 'compose'
    ? { carousel: URL.createObjectURL(draft.images.carousel.blob), card: URL.createObjectURL(draft.images.card.blob) } : null, [draft]);
  useEffect(() => () => { if (drafted) { URL.revokeObjectURL(drafted.carousel); URL.revokeObjectURL(drafted.card); } }, [drafted]);
  useEffect(() => () => { if (edit?.objectUrl) URL.revokeObjectURL(edit.src); }, [edit?.src]);
  const shown = drafted ?? (draft.kind === 'keep' && banner ? { carousel: urlOf(banner.carousel), card: urlOf(banner.card) } : null);

  function start(src: string, objectUrl: boolean, source: (image: HTMLImageElement) => Promise<Edit['source']>, crops: Partial<Record<BannerPreset, Crop>>, background = DEFAULT_BACKGROUND) {
    setBusy(true); setProblem('');
    const run = (async () => {
      try {
        const image = await loadBannerImage(src);
        const fitted = Object.fromEntries(PRESET_KEYS.map(p => [p, fitCrop(image.naturalWidth, image.naturalHeight, BANNER_PRESETS[p].aspect, crops[p])])) as Record<BannerPreset, Crop>;
        const next: Edit = { src, objectUrl, image, source: await source(image), crops: fitted, background, preset: 'carousel' };
        setEdit(next);
        return next;
      } catch (error) {
        if (objectUrl) URL.revokeObjectURL(src);
        setProblem(error instanceof Error ? error.message : 'Das Bild konnte nicht gelesen werden.');
        return null;
      } finally { setBusy(false); }
    })();
    setLoading(run);
    void run.then(() => setLoading(current => (current === run ? null : current)));
  }
  function choose(file: File | undefined) {
    if (input.current) input.current.value = '';
    if (!file) return;
    const issue = bannerFileProblem(file);
    if (issue) { setProblem(issue); return; }
    start(URL.createObjectURL(file), true, image => prepareBannerSource(file, image), {});
  }
  // Crop the image of the draft or the saved banner again.
  function recrop() {
    if (draft.kind === 'set' && !('path' in draft.source)) start(URL.createObjectURL(draft.source.blob), true, async () => draft.source, draft.crops, draft.background);
    else if (draft.kind === 'set' && 'path' in draft.source) start(urlOf(draft.source.path), false, async () => draft.source, draft.crops, draft.background);
    else if (banner) start(urlOf(banner.source), false, async () => ({ path: banner.source }), banner.crops, banner.background);
  }
  async function apply(target = edit): Promise<BannerDraft | null> {
    if (!target) return null;
    setBusy(true); setProblem('');
    try {
      const [carousel, card] = await Promise.all(PRESET_KEYS.map(p => renderBannerCrop(target.image, target.crops[p], p, target.background)));
      const next: BannerDraft = { kind: 'set', source: target.source, crops: target.crops, background: target.background, images: { carousel, card } };
      onDraft(next);
      setEdit(null);
      return next;
    } catch (error) { setProblem(error instanceof Error ? error.message : 'Der Zuschnitt konnte nicht erstellt werden.'); return null; }
    finally { setBusy(false); }
  }
  useEffect(() => {
    if (!commitCrop) return;
    commitCrop.current = edit ? () => apply()
      : loading ? async () => { const loaded = await loading; return loaded ? apply(loaded) : null; } : null;
    return () => { commitCrop.current = null; };
  });

  const locked = disabled || busy;
  return <div className="menu-banner">
    <input ref={input} type="file" accept={BANNER_ACCEPT} hidden onChange={e => choose(e.target.files?.[0])} />
    {problem && <Notice tone="danger">{problem}</Notice>}
    {edit ? <CropEditor edit={edit} setEdit={setEdit} disabled={locked} /> : <div className="menu-banner-previews">
      {PRESET_KEYS.map(p => <figure key={p} className={`menu-banner-preview preset-${p}`}>
        <div className="menu-banner-frame">{shown ? <img src={shown[p]} alt={`Banner ${BANNER_PRESETS[p].label}`} />
          : <span className="menu-banner-empty">{draft.kind === 'remove' ? 'Wird entfernt' : 'Kein Banner'}</span>}</div>
        <figcaption><strong>{BANNER_PRESETS[p].label}</strong> · {BANNER_PRESETS[p].where}</figcaption>
      </figure>)}
    </div>}
    <div className="menu-banner-actions">
      {edit ? <>
        <Button busy={busy} disabled={disabled} onClick={() => void apply()}>Zuschnitt übernehmen</Button>
        <Button variant="ghost" disabled={locked} onClick={() => setEdit(null)}>Abbrechen</Button>
      </> : <>
        <Button variant="secondary" icon="upload" busy={busy} disabled={locked} onClick={() => input.current?.click()}>{shown ? 'Anderes Bild hochladen' : 'Banner hochladen'}</Button>
        {shown && !(draft.kind === 'keep' && banner?.composition) && <Button variant="secondary" disabled={locked} onClick={recrop}>Zuschnitt ändern</Button>}
        {draft.kind === 'keep' && onCompose && <Button variant="secondary" icon="image" disabled={locked} onClick={onCompose}>
          {banner?.composition ? 'Im Banner-Editor ändern' : 'Aus Produktfotos gestalten'}</Button>}
        {shown && banner && <Button variant="danger" disabled={locked} onClick={() => onDraft({ kind: 'remove' })}>Banner entfernen</Button>}
        {draft.kind !== 'keep' && <Button variant="ghost" disabled={locked} onClick={() => onDraft({ kind: 'keep' })}>{banner ? 'Gespeichertes Banner behalten' : 'Verwerfen'}</Button>}
      </>}
    </div>
    <p className="option-group-note">{draft.kind === 'keep' ? `Aus den Produktfotos des Menüs gestaltet (empfohlen${onCompose ? '' : ', nach dem Speichern des Menüs'}) oder als eigenes Bild hochgeladen: JPG, PNG oder WebP, z. B. in Canva gestaltet (am besten 1600 × 900 px oder größer). Für jede Stelle im Shop wählst du einen eigenen Ausschnitt. Ohne Banner zeigt der Shop das Bild des Menüs.`
      : 'Wird mit „Speichern“ übernommen.'}</p>
  </div>;
}

// One frame per preset: drag the image to move the crop, the slider zooms (below "Ausfüllen" down to the whole image,
// the rest of the frame then shows the background). Both crops are kept while switching.
function CropEditor({ edit, setEdit, disabled }: { edit: Edit; setEdit: (edit: Edit) => void; disabled: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const lastColor = useRef<BannerBackground>(edit.background === 'blur' ? '#ffffff' : edit.background);
  const { naturalWidth: width, naturalHeight: height } = edit.image;
  const preset = BANNER_PRESETS[edit.preset], crop = edit.crops[edit.preset];
  const setCrop = (next: Crop) => setEdit({ ...edit, crops: { ...edit.crops, [edit.preset]: next } });
  function down(e: PointerEvent<HTMLDivElement>) {
    if (disabled) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY };
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const start = drag.current, box = frame.current?.getBoundingClientRect();
    if (!start || !box?.width) return;
    drag.current = { x: e.clientX, y: e.clientY };
    setCrop(panCrop(crop, -((e.clientX - start.x) / box.width) * crop.w, -((e.clientY - start.y) / box.height) * crop.h));
  }
  const up = () => { drag.current = null; };
  return <div className="menu-banner-crop">
    <Segmented label="Zuschnitt für" value={edit.preset} onChange={p => setEdit({ ...edit, preset: p })}
      options={PRESET_KEYS.map(p => ({ value: p, label: `${BANNER_PRESETS[p].label} (${p === 'carousel' ? '16:9' : '4:3'})` }))} />
    <div ref={frame} className={`menu-banner-frame menu-banner-crop-frame preset-${edit.preset}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      role="img" aria-label={`Ausschnitt ${preset.label}: Bild ziehen, um ihn zu verschieben`}
      style={edit.background === 'blur' ? undefined : { background: edit.background }}>
      {edit.background === 'blur' && cropUncovered(crop) && <img className="menu-banner-blur" src={edit.src} alt="" draggable={false} />}
      <img src={edit.src} alt="" draggable={false} style={cropStyle(crop)} />
    </div>
    <div className="menu-banner-zoom">
      <label><span>Zoom</span>
        <input type="range" min={minZoom(width, height, preset.aspect)} max={MAX_ZOOM} step={0.01} disabled={disabled} value={cropZoom(width, height, preset.aspect, crop)}
          onChange={e => setCrop(zoomCrop(width, height, preset.aspect, crop, Number(e.target.value)))} /></label>
      <Button variant="ghost" size="sm" disabled={disabled} onClick={() => setCrop(containCrop(width, height, preset.aspect))}>Ganzes Bild</Button>
      <Button variant="ghost" size="sm" disabled={disabled} onClick={() => setCrop(defaultCrop(width, height, preset.aspect))}>Ausfüllen</Button>
    </div>
    <div className="menu-banner-background">
      <Segmented label="Hintergrund" value={edit.background === 'blur' ? 'blur' : 'color'}
        onChange={v => setEdit({ ...edit, background: v === 'blur' ? 'blur' : lastColor.current })}
        options={[{ value: 'blur', label: 'Bild unscharf' }, { value: 'color', label: 'Farbe' }]} />
      {edit.background !== 'blur' && <input type="color" aria-label="Hintergrundfarbe" value={edit.background} disabled={disabled}
        onChange={e => { lastColor.current = e.target.value as BannerBackground; setEdit({ ...edit, background: lastColor.current }); }} />}
    </div>
    <p className="option-group-note">Zeigt {preset.where}. Bild ziehen, um den Ausschnitt zu verschieben. „Ganzes Bild“ zeigt das ganze Banner
      (z. B. ein 16:9-Banner auf der 4:3-Karte); die freie Fläche füllt der Hintergrund, er gilt für beide Ausschnitte.</p>
  </div>;
}
