import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProductMedia } from './productImage';
import { VIDEO_ACCEPT, VIDEO_GUIDE, durationText, isNewVideo, type NewVideo, type ProductVideo, type VideoDraft } from './productVideo';
import { prepareVideo } from './productVideoFile';
import Button from './ui/Button';
import Icon from './ui/Icon';
import Notice from './ui/Notice';

// Product videos in the admin (docs/PRODUKTVIDEOS.md): record a short video with the phone's camera or upload a file,
// with a short video guide; or pick a video of the media library. ProductVideoField is the "Video" section of the product
// panel (a draft until the product is saved), MediaLibrary.tsx lists the videos next to the photos.

export function VideoGuide({ open = false }: { open?: boolean }) {
  return <details className="photo-guide" open={open}>
    <summary><Icon name="camera" size={16} /> So gelingt das Produktvideo</summary>
    <ul>{VIDEO_GUIDE.map(tip => <li key={tip.title}><strong>{tip.title}:</strong> {tip.text}</li>)}</ul>
  </details>;
}

// "Video aufnehmen" (on a phone the camera app in video mode: the file input with capture) and "Video hochladen".
export function VideoSourceButtons({ onFile, disabled, busy }: { onFile: (file: File) => void; disabled: boolean; busy?: boolean }) {
  const camera = useRef<HTMLInputElement>(null), files = useRef<HTMLInputElement>(null);
  const take = (input: HTMLInputElement | null, file: File | undefined) => { if (input) input.value = ''; if (file) onFile(file); };
  return <>
    <input ref={camera} type="file" accept={VIDEO_ACCEPT} capture="environment" hidden onChange={e => take(camera.current, e.target.files?.[0])} />
    <input ref={files} type="file" accept={VIDEO_ACCEPT} hidden onChange={e => take(files.current, e.target.files?.[0])} />
    <Button variant="secondary" icon="camera" busy={busy} disabled={disabled} onClick={() => camera.current?.click()}>Video aufnehmen</Button>
    <Button variant="secondary" icon="upload" disabled={disabled || busy} onClick={() => files.current?.click()}>Video hochladen</Button>
  </>;
}

// Reading a recorded or chosen video: its length is checked and its poster frame captured.
export function useVideoPrepare() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  async function fromFile(file: File): Promise<NewVideo | null> {
    setBusy(true); setProblem('');
    try { return await prepareVideo(file); }
    catch (error) { setProblem(error instanceof Error ? error.message : 'Das Video konnte nicht gelesen werden.'); return null; }
    finally { setBusy(false); }
  }
  return { busy, problem, setProblem, fromFile };
}

// Where a video is shown from: a new one from its blobs (object URLs, revoked when it changes), a library one from the bucket.
export function useVideoSources(media: ProductMedia | NewVideo | null, urlOf: (path: string) => string) {
  const local = useMemo(() => media && isNewVideo(media) ? { src: URL.createObjectURL(media.video.blob), poster: URL.createObjectURL(media.poster.blob) } : null, [media]);
  useEffect(() => () => { if (local) { URL.revokeObjectURL(local.src); URL.revokeObjectURL(local.poster); } }, [local]);
  if (local) return local;
  return media && !isNewVideo(media) && media.posterPath ? { src: urlOf(media.path), poster: urlOf(media.posterPath) } : null;
}

// A video with its poster; plays only when tapped, muted (the shop has no sound either).
export function VideoPreview({ src, poster, label }: { src: string; poster: string; label: string }) {
  return <div className="video-frame"><video src={src} poster={poster} controls muted playsInline preload="none" aria-label={label} /></div>;
}

// The videos of the library to choose from, newest first; null while loading.
export function VideoPicker({ media, urlOf, onPick, onCancel, usage }:
  { media: ProductMedia[] | null; urlOf: (path: string) => string; onPick: (media: ProductMedia) => void; onCancel: () => void; usage?: (media: ProductMedia) => string }) {
  return <div className="photo-picker">
    <div className="photo-picker-head"><strong>Video aus der Mediathek</strong><Button variant="ghost" size="sm" onClick={onCancel}>Abbrechen</Button></div>
    {media === null ? <p className="photo-note">Mediathek wird geladen …</p>
      : media.length === 0 ? <p className="photo-note">Die Mediathek hat noch keine Videos. Nimm ein Video auf oder lade eines hoch.</p>
      : <ul className="photo-grid">{media.map(m => <li key={m.id}>
        <button type="button" className="photo-tile" onClick={() => onPick(m)}>
          <span className="media-thumb"><img src={urlOf(m.posterPath ?? '')} alt="" loading="lazy" decoding="async" /><VideoBadge ms={m.durationMs} /></span>
          {usage && <span>{usage(m)}</span>}
        </button>
      </li>)}</ul>}
  </div>;
}

export function VideoBadge({ ms }: { ms: number | null | undefined }) {
  return <span className="video-badge"><span aria-hidden="true">▶</span> Video{ms ? ` · ${durationText(ms)}` : ''}</span>;
}

// The video of a product in the product panel: the video (or none), record or upload one, pick one of the library,
// remove. Changes stay a draft until the product is saved; ProductCatalog then saves them with saveProductVideo.
export default function ProductVideoField({ video, draft, onDraft, urlOf, loadMedia, disabled }:
  { video: ProductVideo | null; draft: VideoDraft; onDraft: (draft: VideoDraft) => void; urlOf: (path: string) => string;
    loadMedia: () => Promise<ProductMedia[]>; disabled: boolean }) {
  const prepare = useVideoPrepare();
  const [picking, setPicking] = useState<ProductMedia[] | null | false>(false);
  const drafted = useVideoSources(draft.kind === 'set' ? draft.media : null, urlOf);
  const shown = drafted ?? (draft.kind === 'keep' && video ? { src: urlOf(video.path), poster: urlOf(video.posterPath) } : null);
  async function pick() {
    setPicking(null); prepare.setProblem('');
    try { setPicking((await loadMedia()).filter(m => m.kind === 'video')); }
    catch (error) { setPicking(false); prepare.setProblem(error instanceof Error ? error.message : 'Die Mediathek konnte nicht geladen werden.'); }
  }
  async function take(file: File) {
    const next = await prepare.fromFile(file);
    if (next) onDraft({ kind: 'set', media: next });
  }
  const locked = disabled || prepare.busy;
  return <div className="product-video">
    {prepare.problem && <Notice tone="danger">{prepare.problem}</Notice>}
    {picking !== false ? <VideoPicker media={picking} urlOf={urlOf} onCancel={() => setPicking(false)} onPick={m => { setPicking(false); onDraft({ kind: 'set', media: m }); }} />
      : shown ? <VideoPreview src={shown.src} poster={shown.poster} label="Produktvideo" />
      : <div className="video-frame is-empty"><span className="photo-empty">{draft.kind === 'remove' ? 'Wird entfernt' : prepare.busy ? 'Video wird gelesen …' : 'Kein Video'}</span></div>}
    {picking === false && <div className="photo-actions">
      <VideoSourceButtons disabled={locked} busy={prepare.busy} onFile={file => void take(file)} />
      <Button variant="secondary" disabled={locked} onClick={() => void pick()}>Aus Mediathek</Button>
      {video && draft.kind !== 'remove' && <Button variant="danger" disabled={locked} onClick={() => onDraft({ kind: 'remove' })}>Video entfernen</Button>}
      {draft.kind !== 'keep' && <Button variant="ghost" disabled={locked} onClick={() => onDraft({ kind: 'keep' })}>{video ? 'Gespeichertes Video behalten' : 'Verwerfen'}</Button>}
    </div>}
    {picking === false && <VideoGuide open={!video && draft.kind === 'keep'} />}
    <p className="photo-note">{draft.kind === 'keep'
      ? 'Höchstens 60 Sekunden und 50 MB. Ein neues Video kommt in die Mediathek. Der Shop zeigt das Standbild mit Play-Taste und spielt das Video erst beim Antippen, ohne Ton.'
      : 'Wird mit „Speichern“ des Produkts übernommen.'}</p>
  </div>;
}
