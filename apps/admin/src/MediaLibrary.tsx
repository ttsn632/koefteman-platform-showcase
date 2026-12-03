import { useEffect, useMemo, useState } from 'react';
import { supabase } from './main';
import { PhotoCropEditor, PhotoGuide, PhotoSourceButtons, usePhotoEdit } from './ProductPhoto';
import {
  MEDIA_COLUMNS, PRODUCT_IMAGE_COLUMNS, addPhotoToLibrary, deletePhotoFromLibrary, isNewPhoto, mediaUsers, normalizeMedia, photoUrl, productImageOf,
  saveProductImage, usageText, type PhotoDb, type ProductImageColumns, type ProductMedia,
} from './productImage';
import { VideoBadge, VideoGuide, VideoPreview, VideoSourceButtons, useVideoPrepare, useVideoSources } from './ProductVideoField';
import {
  PRODUCT_VIDEO_COLUMNS, addVideoToLibrary, deleteVideoFromLibrary, durationText, setProductVideo, videoUrl,
  type NewVideo, type ProductVideoColumns,
} from './productVideo';
import { isManager, type Role } from './roleModel';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import Notice from './ui/Notice';
import Panel from './ui/Panel';

type Product = ProductImageColumns & ProductVideoColumns & { id: string; name: string; image_media_id: string | null; video_media_id?: string | null };
// A video being assigned to a product or taken off one (the products that use it).
type VideoAssign = { media: ProductMedia; mode: 'assign' | 'unassign'; productId: string };

// The media library ("Mediathek", Sortiment → Mediathek; docs/PRODUKTFOTOS.md, docs/PRODUKTVIDEOS.md): every product
// photo and video of the restaurant, newest first, with the products that use it; videos carry a video badge. Owners and
// admins take or upload photos (with the photo guide) and record or upload videos (with the video guide), assign a photo
// to a product (cropped square and 4:3 like in the product editor), assign a video to a product or take it off again,
// and delete media no product uses. Other members only look.
// onChange tells the Sortiment page that the library changed (the count next to the tab).
export default function MediaLibrary({ tenantId, role, onChange }: { tenantId: string; role: Role | null; onChange?: () => void }) {
  const db = supabase as unknown as PhotoDb & { from(table: string): any };
  const urlOf = (path: string) => photoUrl(db, path);
  const manager = isManager(role);
  const [media, setMedia] = useState<ProductMedia[] | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  // Assigning a photo: the product it goes to (the crop editor shows once a photo is loaded).
  const [assignTo, setAssignTo] = useState('');
  const photo = usePhotoEdit(urlOf);
  const { edit, setEdit } = photo;
  // A video recorded or chosen here (until it is saved), and a library video being assigned or taken off a product.
  const videoUrlOf = (path: string) => videoUrl(db, path);
  const video = useVideoPrepare();
  const [newVideo, setNewVideo] = useState<NewVideo | null>(null);
  const [videoAssign, setVideoAssign] = useState<VideoAssign | null>(null);
  const shownVideo = useVideoSources(newVideo ?? videoAssign?.media ?? null, videoUrlOf);

  async function load() {
    setError('');
    const [m, p] = await Promise.all([
      db.from('product_media').select(MEDIA_COLUMNS).eq('tenant_id', tenantId).order('created_at', { ascending: false }),
      db.from('products').select(`id,name,${PRODUCT_IMAGE_COLUMNS},${PRODUCT_VIDEO_COLUMNS}`).eq('tenant_id', tenantId).order('name'),
    ]);
    if (m.error) setError(m.error.message);
    if (p.error) setError(p.error.message);
    setMedia((m.data ?? []).map(normalizeMedia).filter(Boolean) as ProductMedia[]);
    setProducts(p.data ?? []);
    onChange?.();
  }
  useEffect(() => { void load(); }, [tenantId]);
  const usersOf = (m: ProductMedia) => mediaUsers(products, m.id).map(p => p.name);
  const target = useMemo(() => products.find(p => p.id === assignTo) ?? null, [products, assignTo]);

  // A new photo is cropped first; saving puts it into the library and, with a product chosen, assigns it.
  async function keepNewPhoto() {
    if (!edit || !isNewPhoto(edit.media)) return;
    setSaving(true); setError('');
    try {
      const added = await addPhotoToLibrary(db, tenantId, edit.media);
      setEdit({ ...edit, media: added });
      try {
        if (assignTo) await assign(added);
        else { setEdit(null); setMessage('Foto in der Mediathek gespeichert.'); }
      } finally { await load(); }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setSaving(false); }
  }
  async function assign(media: ProductMedia) {
    if (!edit || !target) return;
    const images = await photo.render();
    if (!images) return;
    await saveProductImage(db, tenantId, target.id, { kind: 'set', media, crops: edit.crops, images });
    setEdit(null); setAssignTo('');
    setMessage(`Foto „${target.name}“ zugewiesen.`);
  }
  async function save() {
    if (!edit) return;
    if (isNewPhoto(edit.media)) { await keepNewPhoto(); return; }
    setSaving(true); setError('');
    try { await assign(edit.media); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setSaving(false); }
  }
  async function remove(m: ProductMedia) {
    setSaving(true); setError(''); setMessage('');
    try {
      if (m.kind === 'video') await deleteVideoFromLibrary(db, tenantId, m.id); else await deletePhotoFromLibrary(db, tenantId, m.id);
      setConfirmDelete(null); setMessage(m.kind === 'video' ? 'Video gelöscht.' : 'Foto gelöscht.'); await load();
    }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setSaving(false); }
  }
  function startAssign(m: ProductMedia) {
    setMessage(''); setConfirmDelete(null); setAssignTo('');
    if (m.kind === 'video') { setVideoAssign({ media: m, mode: 'assign', productId: '' }); return; }
    void photo.fromMedia(m);
  }
  function startUnassign(m: ProductMedia) {
    setMessage(''); setConfirmDelete(null);
    const users = mediaUsers(products, m.id);
    setVideoAssign({ media: m, mode: 'unassign', productId: users.length === 1 ? users[0].id : '' });
  }
  // A recorded or chosen video: its length checked and its poster captured, then shown with the product choice.
  async function takeVideo(file: File) {
    setMessage(''); setConfirmDelete(null); setAssignTo('');
    const next = await video.fromFile(file);
    if (next) setNewVideo(next);
  }
  // Saves the new video into the library and, with a product chosen, assigns it.
  async function saveNewVideo() {
    if (!newVideo) return;
    setSaving(true); setError('');
    try {
      const added = await addVideoToLibrary(db, tenantId, newVideo);
      setNewVideo(null);
      try {
        const product = products.find(p => p.id === assignTo);
        if (product) { await setProductVideo(db, tenantId, product.id, added.id); setMessage(`Video „${product.name}“ zugewiesen.`); }
        else setMessage('Video in der Mediathek gespeichert.');
        setAssignTo('');
      } finally { await load(); }
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setSaving(false); }
  }
  // Assigns a library video to the chosen product, or takes it off the chosen product.
  async function saveVideoAssign() {
    const product = products.find(p => p.id === videoAssign?.productId);
    if (!videoAssign || !product) return;
    setSaving(true); setError('');
    try {
      await setProductVideo(db, tenantId, product.id, videoAssign.mode === 'assign' ? videoAssign.media.id : null);
      setMessage(videoAssign.mode === 'assign' ? `Video „${product.name}“ zugewiesen.` : `Video von „${product.name}“ gelöst.`);
      setVideoAssign(null); await load();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setSaving(false); }
  }
  // The product picked for a photo being cropped: open its saved crops when it already uses this photo.
  function chooseProduct(id: string) {
    setAssignTo(id);
    const product = products.find(p => p.id === id), saved = productImageOf(product);
    if (edit && saved && !isNewPhoto(edit.media) && saved.mediaId === edit.media.id) void photo.fromMedia(edit.media, saved.crops);
  }

  const busy = saving || photo.busy || video.busy;
  // Something is open in the panel above the grid: the grid's actions wait until it is saved or cancelled.
  const open = !!edit || !!newVideo || !!videoAssign;
  const photos = media?.filter(m => m.kind === 'image').length ?? 0, videos = (media?.length ?? 0) - photos;
  const assignChoices = videoAssign?.mode === 'unassign' ? mediaUsers(products, videoAssign.media.id) : products;
  return <div className="media-library">
    <p className="photo-note">Produktfotos und -videos des Betriebs. Ein Foto oder Video kann mehreren Produkten zugewiesen werden; jedes Produkt bekommt seinen eigenen 4:3- und quadratischen Fotoausschnitt und höchstens ein Video.</p>
    {error && <Notice tone="danger">{error}</Notice>}
    {photo.problem && <Notice tone="danger">{photo.problem}</Notice>}
    {video.problem && <Notice tone="danger">{video.problem}</Notice>}
    {message && <Notice tone="ok">{message}</Notice>}
    {manager && (newVideo || videoAssign) && shownVideo && <Panel
      title={newVideo ? 'Neues Video' : videoAssign?.mode === 'assign' ? 'Video zuweisen' : 'Video von Produkt lösen'}
      description={newVideo ? `${durationText(newVideo.durationMs)} Min. · ${newVideo.width} × ${newVideo.height} px. In der Mediathek speichern und optional gleich einem Produkt zuweisen.`
        : videoAssign?.mode === 'assign' ? 'Produkt wählen: es zeigt dann dieses Video im Shop.' : 'Produkt wählen, das dieses Video nicht mehr zeigen soll.'}>
      <div className="media-assign">
        <VideoPreview src={shownVideo.src} poster={shownVideo.poster} label="Video" />
        <label className="media-product">Produkt
          {newVideo ? <select value={assignTo} disabled={busy} onChange={e => setAssignTo(e.target.value)}>
            <option value="">Noch keinem Produkt zuweisen</option>
            {products.map(p => <option key={p.id} value={p.id}>{p.name}{p.video_media_id ? ' (hat schon ein Video)' : ''}</option>)}
          </select> : <select value={videoAssign?.productId ?? ''} disabled={busy} onChange={e => setVideoAssign(v => v && { ...v, productId: e.target.value })}>
            <option value="">Produkt wählen …</option>
            {assignChoices.map(p => <option key={p.id} value={p.id}>{p.name}{videoAssign?.mode === 'assign' && p.video_media_id ? (p.video_media_id === videoAssign.media.id ? ' (zeigt dieses Video)' : ' (hat schon ein Video)') : ''}</option>)}
          </select>}</label>
        {(() => { const p = products.find(x => x.id === (newVideo ? assignTo : videoAssign?.mode === 'assign' ? videoAssign.productId : ''));
          return p?.video_media_id && p.video_media_id !== videoAssign?.media.id ? <p className="photo-note">Ersetzt das bisherige Video von „{p.name}“.</p> : null; })()}
        <div className="photo-actions">
          {newVideo ? <Button busy={saving} disabled={busy} onClick={() => void saveNewVideo()}>{assignTo ? 'Speichern und zuweisen' : 'In Mediathek speichern'}</Button>
            : <Button busy={saving} variant={videoAssign?.mode === 'unassign' ? 'danger' : undefined} disabled={busy || !videoAssign?.productId} onClick={() => void saveVideoAssign()}>
              {videoAssign?.mode === 'unassign' ? 'Lösen' : 'Zuweisen'}</Button>}
          <Button variant="ghost" disabled={saving} onClick={() => { setNewVideo(null); setVideoAssign(null); setAssignTo(''); }}>Abbrechen</Button>
        </div>
      </div>
    </Panel>}
    {manager && !newVideo && !videoAssign && <Panel title={edit ? (isNewPhoto(edit.media) ? 'Neues Foto' : 'Foto zuweisen') : 'Foto oder Video hinzufügen'}
      description={edit ? 'Produkt wählen und beide Ausschnitte festlegen.' : 'Mit der Kamera des Geräts aufnehmen oder eine Datei hochladen. Videos höchstens 60 Sekunden und 50 MB.'}>
      {edit ? <div className="media-assign">
        <label className="media-product">Produkt
          <select value={assignTo} disabled={busy} onChange={e => chooseProduct(e.target.value)}>
            <option value="">{isNewPhoto(edit.media) ? 'Noch keinem Produkt zuweisen' : 'Produkt wählen …'}</option>
            {products.map(p => <option key={p.id} value={p.id}>{p.name}{p.image_media_id ? ' (hat schon ein Foto)' : ''}</option>)}
          </select></label>
        {target?.image_media_id && <p className="photo-note">Ersetzt das bisherige Foto von „{target.name}“.</p>}
        <PhotoCropEditor edit={edit} setEdit={setEdit} disabled={busy} />
        <div className="photo-actions">
          <Button busy={busy} disabled={!isNewPhoto(edit.media) && !target} onClick={() => void save()}>
            {isNewPhoto(edit.media) ? (target ? 'Speichern und zuweisen' : 'In Mediathek speichern') : 'Zuweisen'}</Button>
          <Button variant="ghost" disabled={busy} onClick={() => { setEdit(null); setAssignTo(''); }}>Abbrechen</Button>
        </div>
      </div> : <>
        <div className="photo-actions"><PhotoSourceButtons disabled={busy} busy={photo.busy} onFile={file => { setMessage(''); setConfirmDelete(null); void photo.fromFile(file); }} /></div>
        <div className="photo-actions"><VideoSourceButtons disabled={busy} busy={video.busy} onFile={file => void takeVideo(file)} /></div>
        <PhotoGuide open={media !== null && media.length === 0} />
        <VideoGuide />
      </>}
    </Panel>}
    <Panel title="Fotos und Videos" description={media ? `${photos} ${photos === 1 ? 'Foto' : 'Fotos'} · ${videos} ${videos === 1 ? 'Video' : 'Videos'}` : undefined}>
      {media === null ? <p className="photo-note">Mediathek wird geladen …</p>
        : media.length === 0 ? <EmptyState title="Noch keine Produktfotos oder -videos.">Fotos und Videos, die hier oder im Produkt aufgenommen oder hochgeladen werden, erscheinen in der Mediathek.</EmptyState>
        : <ul className="photo-grid media-grid">{media.map(m => {
          const users = usersOf(m), isVideo = m.kind === 'video';
          return <li key={m.id} className={`media-item${isVideo ? ' is-video' : ''}`}>
            <div className="photo-frame">{isVideo
              ? <><img src={videoUrlOf(m.posterPath ?? '')} alt={users.length ? `Video von ${users.join(', ')}` : 'Produktvideo'} loading="lazy" decoding="async" /><VideoBadge ms={m.durationMs} /></>
              : <img src={urlOf(m.thumbPath ?? m.path)} alt={users.length ? `Foto von ${users.join(', ')}` : 'Produktfoto'} loading="lazy" decoding="async" />}</div>
            <div className="media-meta"><span>{usageText(users)}</span><small>{isVideo ? 'Video · ' : ''}{m.width} × {m.height} px{m.createdAt ? ` · ${new Date(m.createdAt).toLocaleDateString('de-DE')}` : ''}</small></div>
            {manager && <div className="photo-actions">
              {confirmDelete === m.id && !open ? <>
                <Button size="sm" variant="danger" busy={saving} onClick={() => void remove(m)}>Wirklich löschen</Button>
                <Button size="sm" variant="ghost" disabled={saving} onClick={() => setConfirmDelete(null)}>Abbrechen</Button>
              </> : <>
                <Button size="sm" variant="secondary" disabled={busy || open} onClick={() => startAssign(m)}>Produkt zuweisen</Button>
                {isVideo && users.length > 0 && <Button size="sm" variant="ghost" disabled={busy || open} onClick={() => startUnassign(m)}>Lösen</Button>}
                <Button size="sm" variant="danger" icon="trash" disabled={busy || open || users.length > 0}
                  title={users.length ? (isVideo ? 'Wird verwendet: zuerst das Video von den Produkten lösen.' : 'Wird verwendet: zuerst bei den Produkten ein anderes Foto wählen oder das Foto entfernen.') : undefined}
                  onClick={() => setConfirmDelete(m.id)}>Löschen</Button>
              </>}
            </div>}
          </li>;
        })}</ul>}
    </Panel>
  </div>;
}
