import { useEffect, useMemo, useRef, useState, type PointerEvent } from 'react';
import { cropStyle, panCrop } from './menuBanner';
import {
  MAX_ZOOM, PHOTO_ACCEPT, PHOTO_GUIDE, PHOTO_PRESETS, PHOTO_PRESET_KEYS, defaultPhotoCrop, defaultPhotoCrops, fitPhotoCrops, photoCropZoom,
  photoFileProblem, usageText, zoomPhotoCrop,
  type Crop, type NewPhoto, type PhotoCrops, type PhotoDraft, type PhotoImages, type PhotoPreset, type ProductImage, type ProductMedia,
} from './productImage';
import { loadPhoto, preparePhoto, renderPhotoCrops } from './productImageFile';
import Button from './ui/Button';
import Icon from './ui/Icon';
import Notice from './ui/Notice';
import Segmented from './ui/Segmented';

// Product photos in the admin (docs/PRODUKTFOTOS.md): take a photo with the device's camera or upload a file, with a
// short photo guide; crop it 4:3 (the shop's product row and dialog) and square (1:1, tiles); or pick a photo of the
// media library. ProductPhotoField is the photo of the product editor (a draft until the product is saved),
// MediaLibrary.tsx the "Mediathek".

export function PhotoGuide({ open = false }: { open?: boolean }) {
  return <details className="photo-guide" open={open}>
    <summary><Icon name="camera" size={16} /> So gelingt das Produktfoto</summary>
    <ul>{PHOTO_GUIDE.map(tip => <li key={tip.title}><strong>{tip.title}:</strong> {tip.text}</li>)}</ul>
  </details>;
}

// A camera picture in the page needs getUserMedia and a secure context (https or localhost).
export const liveCameraSupported = () => typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia)
  && typeof window !== 'undefined' && window.isSecureContext;

// "Foto aufnehmen" and "Datei hochladen". On a phone or tablet the camera button opens the device's camera app (the
// file input with capture); on a computer with a camera it shows the camera's picture here with a shutter; elsewhere it
// falls back to choosing a file. Both hand over the photo as a file.
export function PhotoSourceButtons({ onFile, disabled, busy, uploadLabel = 'Datei hochladen' }:
  { onFile: (file: File) => void; disabled: boolean; busy?: boolean; uploadLabel?: string }) {
  const camera = useRef<HTMLInputElement>(null), files = useRef<HTMLInputElement>(null);
  const [live, setLive] = useState(false);
  const take = (input: HTMLInputElement | null, file: File | undefined) => { if (input) input.value = ''; if (file) onFile(file); };
  function openCamera() {
    const touch = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;
    if (!touch && liveCameraSupported()) setLive(true); else camera.current?.click();
  }
  return <>
    <input ref={camera} type="file" accept={PHOTO_ACCEPT} capture="environment" hidden onChange={e => take(camera.current, e.target.files?.[0])} />
    <input ref={files} type="file" accept={PHOTO_ACCEPT} hidden onChange={e => take(files.current, e.target.files?.[0])} />
    {live && <PhotoCamera onCancel={() => setLive(false)} onFile={file => { setLive(false); onFile(file); }} />}
    {!live && <>
      <Button variant="secondary" icon="camera" busy={busy} disabled={disabled} onClick={openCamera}>Foto aufnehmen</Button>
      <Button variant="secondary" icon="upload" disabled={disabled || busy} onClick={() => files.current?.click()}>{uploadLabel}</Button>
    </>}
  </>;
}

// The camera of a computer or tablet in the page (getUserMedia): the picture, a shutter, and the frame as a JPEG.
export function PhotoCamera({ onFile, onCancel }: { onFile: (file: File) => void; onCancel: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState('');
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let stream: MediaStream | null = null, stopped = false;
    navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1920 } } }).then(s => {
      if (stopped) { s.getTracks().forEach(t => t.stop()); return; }
      stream = s;
      if (video.current) { video.current.srcObject = s; void video.current.play().catch(() => {}); }
    }, (error: { name?: string }) => setProblem(error?.name === 'NotAllowedError'
      ? 'Kein Zugriff auf die Kamera. Bitte den Zugriff im Browser erlauben oder ein Foto hochladen.'
      : 'Keine Kamera gefunden. Bitte ein Foto hochladen.'));
    return () => { stopped = true; stream?.getTracks().forEach(t => t.stop()); };
  }, []);
  function shoot() {
    const v = video.current;
    if (!v?.videoWidth) return;
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth; canvas.height = v.videoHeight;
    canvas.getContext('2d')!.drawImage(v, 0, 0);
    canvas.toBlob(blob => { if (blob) onFile(new File([blob], 'kamera.jpg', { type: 'image/jpeg' })); }, 'image/jpeg', 0.92);
  }
  return <div className="photo-camera">
    {problem ? <Notice tone="warn">{problem}</Notice>
      : <video ref={video} playsInline muted onLoadedMetadata={() => setReady(true)} aria-label="Bild der Kamera" />}
    <div className="photo-actions">
      {!problem && <Button icon="camera" disabled={!ready} onClick={shoot}>Auslösen</Button>}
      <Button variant="ghost" onClick={onCancel}>Abbrechen</Button>
    </div>
  </div>;
}

// A photo being cropped: where it is shown from, the loaded image (drawn into the crops), the library entry or the new
// photo, both crops and the preset shown.
export type PhotoEdit = { src: string; objectUrl: boolean; image: HTMLImageElement; media: ProductMedia | NewPhoto; crops: PhotoCrops; preset: PhotoPreset };

// Loading a photo into the crop editor: from a taken or chosen file (prepared for the library) or a library entry.
export function usePhotoEdit(urlOf: (path: string) => string) {
  const [edit, setEdit] = useState<PhotoEdit | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => () => { if (edit?.objectUrl) URL.revokeObjectURL(edit.src); }, [edit?.src]);
  async function load(src: string, objectUrl: boolean, media: (image: HTMLImageElement) => Promise<ProductMedia | NewPhoto>, crops?: Partial<PhotoCrops> | null) {
    setBusy(true); setProblem('');
    try {
      const image = await loadPhoto(src);
      const next: PhotoEdit = { src, objectUrl, image, media: await media(image), crops: crops ? fitPhotoCrops(image.naturalWidth, image.naturalHeight, crops) : defaultPhotoCrops(image.naturalWidth, image.naturalHeight), preset: 'wide' };
      setEdit(next);
      return next;
    } catch (error) {
      if (objectUrl) URL.revokeObjectURL(src);
      setProblem(error instanceof Error ? error.message : 'Das Foto konnte nicht gelesen werden.');
      return null;
    } finally { setBusy(false); }
  }
  const fromFile = (file: File) => {
    const issue = photoFileProblem(file);
    if (issue) { setProblem(issue); return Promise.resolve(null); }
    return load(URL.createObjectURL(file), true, image => preparePhoto(file, image));
  };
  const fromMedia = (media: ProductMedia, crops?: Partial<PhotoCrops> | null) => load(urlOf(media.path), false, async () => media, crops);
  const fromNew = (photo: NewPhoto, crops?: Partial<PhotoCrops> | null) => load(URL.createObjectURL(photo.photo.blob), true, async () => photo, crops);
  // The crops drawn at their presets' sizes (and the small copy of the 4:3 crop); of the photo being cropped unless
  // another edit is given (one just loaded, before its state is rendered).
  async function render(of: PhotoEdit | null = edit): Promise<PhotoImages | null> {
    if (!of) return null;
    setBusy(true); setProblem('');
    try { return await renderPhotoCrops(of.image, of.crops); } catch (error) { setProblem(error instanceof Error ? error.message : 'Der Zuschnitt konnte nicht erstellt werden.'); return null; }
    finally { setBusy(false); }
  }
  return { edit, setEdit, busy, setBusy, problem, setProblem, fromFile, fromMedia, fromNew, render };
}

// One frame per preset: drag the photo to move the crop, the slider zooms in (down to the largest crop). Both crops
// are kept while switching.
export function PhotoCropEditor({ edit, setEdit, disabled }: { edit: PhotoEdit; setEdit: (edit: PhotoEdit) => void; disabled: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const { naturalWidth: width, naturalHeight: height } = edit.image;
  const preset = PHOTO_PRESETS[edit.preset], crop = edit.crops[edit.preset];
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
  return <div className="photo-crop">
    <Segmented label="Zuschnitt für" value={edit.preset} onChange={p => setEdit({ ...edit, preset: p })}
      options={PHOTO_PRESET_KEYS.map(p => ({ value: p, label: `${PHOTO_PRESETS[p].label} (${PHOTO_PRESETS[p].ratio})` }))} />
    <div ref={frame} className={`photo-frame photo-crop-frame preset-${edit.preset}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      role="img" aria-label={`Ausschnitt ${preset.label} ${preset.ratio}: Foto ziehen, um ihn zu verschieben`}>
      <img src={edit.src} alt="" draggable={false} style={cropStyle(crop)} />
    </div>
    <div className="photo-zoom">
      <label><span>Zoom</span>
        <input type="range" min={1} max={MAX_ZOOM} step={0.01} disabled={disabled} value={photoCropZoom(width, height, preset.aspect, crop)}
          onChange={e => setCrop(zoomPhotoCrop(width, height, preset.aspect, crop, Number(e.target.value)))} /></label>
      <Button variant="ghost" size="sm" disabled={disabled} onClick={() => setCrop(defaultPhotoCrop(width, height, preset.aspect))}>Ausfüllen</Button>
    </div>
    <p className="photo-note">Zeigt {preset.where}. Foto ziehen, um den Ausschnitt zu verschieben; beide Ausschnitte bleiben beim Umschalten erhalten.</p>
  </div>;
}

// The photos of the library to choose from, newest first; null while loading.
export function MediaPicker({ media, urlOf, onPick, onCancel, usage }:
  { media: ProductMedia[] | null; urlOf: (path: string) => string; onPick: (media: ProductMedia) => void; onCancel: () => void; usage?: (media: ProductMedia) => string[] }) {
  return <div className="photo-picker">
    <div className="photo-picker-head"><strong>Foto aus der Mediathek</strong><Button variant="ghost" size="sm" onClick={onCancel}>Abbrechen</Button></div>
    {media === null ? <p className="photo-note">Mediathek wird geladen …</p>
      : media.length === 0 ? <p className="photo-note">Die Mediathek ist noch leer. Nimm ein Foto auf oder lade eines hoch.</p>
      : <ul className="photo-grid">{media.map(m => <li key={m.id}>
        <button type="button" className="photo-tile" onClick={() => onPick(m)}>
          <img src={urlOf(m.thumbPath ?? m.path)} alt="" loading="lazy" decoding="async" />
          {usage && <span>{usageText(usage(m))}</span>}
        </button>
      </li>)}</ul>}
  </div>;
}

// The photo of a product in the product editor: both crops (or the image URL fallback), take or upload a photo, pick
// one of the library, crop again, remove. Changes stay a draft until the product is saved; ProductCatalog then saves
// them with saveProductImage (productImage.ts). A new photo is the draft (with the centred crops) as soon as it has
// loaded, so "Speichern" never drops it; the crop editor only refines it. While a new photo loads or the crop editor is
// open onEditing hands the parent a finish function (null once closed): it waits for the photo, applies the crops as
// shown and returns the draft, so the product's "Speichern" saves what is on screen and an open crop counts as a change.
export type FinishPhotoEdit = () => Promise<PhotoDraft | null>;
export default function ProductPhotoField({ image, imageUrl, draft, onDraft, urlOf, loadMedia, disabled, onEditing }:
  { image: ProductImage | null; imageUrl: string; draft: PhotoDraft; onDraft: (draft: PhotoDraft) => void; urlOf: (path: string) => string;
    loadMedia: () => Promise<ProductMedia[]>; disabled: boolean; onEditing?: (finish: FinishPhotoEdit | null) => void }) {
  const photo = usePhotoEdit(urlOf);
  const { edit, setEdit, busy, problem, setProblem } = photo;
  const editRef = useRef(edit);
  editRef.current = edit;
  const pending = useRef<Promise<PhotoEdit | null> | null>(null);
  const [loading, setLoading] = useState(false);
  const started = useRef(0);
  const editing = Boolean(edit) || loading;
  useEffect(() => { onEditing?.(editing ? apply : null); }, [editing]);
  useEffect(() => () => { started.current++; onEditing?.(null); }, []);
  const [picking, setPicking] = useState<ProductMedia[] | null | false>(false);
  const drafted = useMemo(() => draft.kind === 'set'
    ? { square: URL.createObjectURL(draft.images.square.blob), wide: URL.createObjectURL(draft.images.wide.blob) } : null, [draft]);
  useEffect(() => () => { if (drafted) { URL.revokeObjectURL(drafted.square); URL.revokeObjectURL(drafted.wide); } }, [drafted]);
  const shown = drafted ?? (draft.kind === 'keep' && image ? { square: urlOf(image.square), wide: urlOf(image.wide) } : null);

  async function pick() {
    setPicking(null); setProblem('');
    try { setPicking(await loadMedia()); } catch (error) { setPicking(false); setProblem(error instanceof Error ? error.message : 'Die Mediathek konnte nicht geladen werden.'); }
  }
  function recrop() {
    if (draft.kind === 'set') void ('photo' in draft.media ? photo.fromNew(draft.media, draft.crops) : photo.fromMedia(draft.media, draft.crops));
    else if (image) void loadMedia().then(list => {
      const media = list.find(m => m.id === image.mediaId);
      if (media) void photo.fromMedia(media, image.crops); else setProblem('Das Foto ist nicht mehr in der Mediathek.');
    }, (error: Error) => setProblem(error.message));
  }
  // A newly taken, uploaded or picked photo: the draft right away, with the centred crops.
  async function start(loading: Promise<PhotoEdit | null>) {
    const run = ++started.current;
    pending.current = loading; setLoading(true);
    const loaded = await loading;
    if (pending.current === loading) { pending.current = null; setLoading(false); }
    if (!loaded) return;
    const images = await photo.render(loaded);
    if (images && run === started.current) onDraft({ kind: 'set', media: loaded.media, crops: loaded.crops, images });
  }
  async function apply(): Promise<PhotoDraft | null> {
    const current = pending.current ? await pending.current : editRef.current;
    if (!current) return null;
    started.current++;
    const images = await photo.render(current);
    if (!images) return null;
    const next: PhotoDraft = { kind: 'set', media: current.media, crops: current.crops, images };
    onDraft(next);
    setEdit(null);
    return next;
  }

  const locked = disabled || busy;
  return <div className="product-photo">
    {problem && <Notice tone="danger">{problem}</Notice>}
    {edit ? <PhotoCropEditor edit={edit} setEdit={setEdit} disabled={locked} />
      : picking !== false ? <MediaPicker media={picking} urlOf={urlOf} onCancel={() => setPicking(false)} onPick={m => { setPicking(false); void start(photo.fromMedia(m)); }} />
      : <div className="photo-previews">
        {PHOTO_PRESET_KEYS.map(p => <figure key={p} className={`photo-preview preset-${p}`}>
          <div className="photo-frame">{shown ? <img src={shown[p]} alt={`Foto ${PHOTO_PRESETS[p].label}`} />
            : imageUrl ? <img src={imageUrl} alt="Bild der Bild-URL" className="photo-fallback" />
            : <span className="photo-empty">{draft.kind === 'remove' ? 'Wird entfernt' : 'Kein Foto'}</span>}</div>
          <figcaption><strong>{PHOTO_PRESETS[p].label} {PHOTO_PRESETS[p].ratio}</strong> · {PHOTO_PRESETS[p].where}</figcaption>
        </figure>)}
      </div>}
    <div className="photo-actions">
      {edit ? <>
        <Button busy={busy} disabled={disabled} onClick={() => void apply()}>Zuschnitt übernehmen</Button>
        <Button variant="ghost" disabled={locked} onClick={() => setEdit(null)}>Abbrechen</Button>
      </> : picking === false && <>
        <PhotoSourceButtons disabled={locked} busy={busy} onFile={file => void start(photo.fromFile(file))} />
        <Button variant="secondary" disabled={locked} onClick={() => void pick()}>Aus Mediathek</Button>
        {shown && <Button variant="secondary" icon="crop" disabled={locked} onClick={recrop}>Zuschnitt ändern</Button>}
        {image && draft.kind !== 'remove' && <Button variant="danger" disabled={locked} onClick={() => onDraft({ kind: 'remove' })}>Foto entfernen</Button>}
        {draft.kind !== 'keep' && <Button variant="ghost" disabled={locked} onClick={() => onDraft({ kind: 'keep' })}>{image ? 'Gespeichertes Foto behalten' : 'Verwerfen'}</Button>}
      </>}
    </div>
    {!edit && picking === false && <PhotoGuide open={!image && draft.kind === 'keep'} />}
    <p className="photo-note">{draft.kind === 'keep'
      ? 'Ein neues Foto kommt in die Mediathek und kann dort auch anderen Produkten zugewiesen werden. Ohne Foto zeigt der Shop das Bild der Bild-URL, sonst das Bild der Kategorie.'
      : 'Wird mit „Speichern“ des Produkts übernommen.'}</p>
  </div>;
}
