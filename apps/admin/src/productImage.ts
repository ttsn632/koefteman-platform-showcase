// Client for product photos and the media library (migration 202610311301, docs/PRODUKTFOTOS.md). The admin UI uses
// exactly these calls, so an API or AI client with a member's JWT has the same capabilities: upload a photo (and its
// small library copy) to the public Storage bucket product-images and add it with add_product_media_v1; draw the two
// crops of a product from it, upload them and set them with set_product_image_v1; remove a photo nobody uses with
// delete_product_media_v1. Storage policies and the RPCs enforce every rule (owners and admins of an active restaurant
// write); the checks here only explain a refusal before the upload.
import { cropAt, cropZoom, MAX_ZOOM, staleFiles, type Crop } from './menuBanner';

export const PHOTO_BUCKET = 'product-images';
export const PHOTO_MAX_BYTES = 5242880;
export const PHOTO_STORED_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type StoredPhotoType = (typeof PHOTO_STORED_TYPES)[number];
// Any image the browser can open: phone photos (JPEG, HEIC where the browser reads it) are converted before the upload.
export const PHOTO_ACCEPT = 'image/*';
// Long side of the stored photo and of its library copy, in pixels.
export const PHOTO_MAX_EDGE = 2400;
export const THUMB_MAX_EDGE = 480;
export { MAX_ZOOM, type Crop };

// The two crops of a product's photo: 4:3 for the shop (product row of the menu, product dialog, the future product
// card), square for square tiles (Theke, the admin's product list). Each is drawn at width x height.
export const PHOTO_PRESETS = {
  wide: { label: 'Shop', ratio: '4:3', aspect: 4 / 3, width: 1200, height: 900, where: 'im Shop: Produktzeile der Speisekarte und Produktfenster' },
  square: { label: 'Kachel', ratio: '1:1', aspect: 1, width: 800, height: 800, where: 'auf den Kacheln der Theke und in der Produktliste des Admins' },
} as const;
export type PhotoPreset = keyof typeof PHOTO_PRESETS;
// The shop's product rows show the 4:3 crop at most 150 px wide: it is drawn once more at this size (3x for sharp screens).
export const SMALL_SIZE = { width: 480, height: 360 } as const;
// The drawn files of a product's photo: both crops and the small copy of the 4:3 crop.
export type PhotoKind = PhotoPreset | 'small';
export const PHOTO_FILE_KINDS: readonly PhotoKind[] = ['wide', 'square', 'small'];
export const PHOTO_PRESET_KEYS = Object.keys(PHOTO_PRESETS) as PhotoPreset[];
export type PhotoCrops = Record<PhotoPreset, Crop>;

// The short photo guide shown with every upload (the owner photographs the products himself with the phone).
export const PHOTO_GUIDE: readonly { title: string; text: string }[] = [
  { title: 'Licht', text: 'Tageslicht, z. B. am Fenster, ohne Blitz. Keine direkte Sonne und kein Gegenlicht; Deckenlicht nicht von hinten.' },
  { title: 'Hintergrund', text: 'Ruhig und aufgeräumt: heller Teller, Holzbrett oder einfarbige Fläche. Nur das Produkt, keine Verpackung, kein Besteck im Weg.' },
  { title: 'Winkel', text: 'Gerichte schräg von oben (etwa 45°), flache Speisen wie Teller oder Bowls direkt von oben, Getränke auf Augenhöhe.' },
  { title: 'Ausschnitt', text: 'Produkt mittig und formatfüllend, rundherum etwas Rand lassen: daraus werden ein quadratischer und ein 4:3-Ausschnitt.' },
  { title: 'Schärfe', text: 'Linse kurz abwischen, näher herangehen statt zoomen, aufs Produkt tippen zum Scharfstellen, ruhig halten.' },
];

// ---------------------------------------------------------------------------------------------
// Crops: always the preset's aspect ratio in pixels and inside the photo. zoom 1 is the largest crop ("Ausfüllen"),
// larger zooms show less of the photo, up to MAX_ZOOM.
// ---------------------------------------------------------------------------------------------
const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(1, zoom));
export const photoCropAt = (width: number, height: number, aspect: number, zoom: number, cx = 0.5, cy = 0.5) =>
  cropAt(width, height, aspect, clampZoom(zoom), cx, cy);
// The largest centred crop: what a new photo starts with.
export const defaultPhotoCrop = (width: number, height: number, aspect: number) => photoCropAt(width, height, aspect, 1);
export const photoCropZoom = (width: number, height: number, aspect: number, crop: Crop) => clampZoom(cropZoom(width, height, aspect, crop));
export const zoomPhotoCrop = (width: number, height: number, aspect: number, crop: Crop, zoom: number) =>
  photoCropAt(width, height, aspect, zoom, crop.x + crop.w / 2, crop.y + crop.h / 2);
// A saved crop fitted to the photo and aspect ratio again (rounding, another photo), at its zoom and centre.
export function fitPhotoCrop(width: number, height: number, aspect: number, crop: Crop | null | undefined) {
  return crop ? zoomPhotoCrop(width, height, aspect, crop, photoCropZoom(width, height, aspect, crop)) : defaultPhotoCrop(width, height, aspect);
}
export const defaultPhotoCrops = (width: number, height: number): PhotoCrops =>
  Object.fromEntries(PHOTO_PRESET_KEYS.map(p => [p, defaultPhotoCrop(width, height, PHOTO_PRESETS[p].aspect)])) as PhotoCrops;
export const fitPhotoCrops = (width: number, height: number, crops: Partial<PhotoCrops> | null | undefined): PhotoCrops =>
  Object.fromEntries(PHOTO_PRESET_KEYS.map(p => [p, fitPhotoCrop(width, height, PHOTO_PRESETS[p].aspect, crops?.[p])])) as PhotoCrops;
// Width and height of a photo scaled down to at most maxEdge on its long side (never scaled up).
export function scaledSize(width: number, height: number, maxEdge: number) {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

// ---------------------------------------------------------------------------------------------
// What the database holds
// ---------------------------------------------------------------------------------------------
// A library entry: a photo (kind image, bucket product-images) or a video (kind video, bucket product-videos, with its
// poster image and length; productVideo.ts).
export type MediaKind = 'image' | 'video';
export type ProductMedia = { id: string; kind: MediaKind; path: string; thumbPath: string | null; posterPath: string | null; durationMs: number | null;
  width: number; height: number; createdAt: string | null };
export type ProductImage = { mediaId: string; square: string; wide: string; small: string; crops: PhotoCrops };
// The image columns of a product as the admin loads them.
export const PRODUCT_IMAGE_COLUMNS = 'image_media_id,image_crops,image_square_path,image_wide_path,image_small_path';
export type ProductImageColumns = { image_media_id?: string | null; image_crops?: unknown; image_square_path?: string | null; image_wide_path?: string | null; image_small_path?: string | null };

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
function parseCrop(raw: any): Crop | null {
  return raw && finite(raw.x) && finite(raw.y) && finite(raw.w) && finite(raw.h) && raw.w > 0 && raw.h > 0 && raw.x >= 0 && raw.y >= 0
    && raw.x + raw.w <= 1 + 1e-6 && raw.y + raw.h <= 1 + 1e-6 ? { x: raw.x, y: raw.y, w: raw.w, h: raw.h } : null;
}
// A product's photo from its columns, or null when it has none or it is malformed.
export function productImageOf(row: ProductImageColumns | null | undefined): ProductImage | null {
  const crops = row?.image_crops as any, square = parseCrop(crops?.square), wide = parseCrop(crops?.wide);
  if (!(row && text(row.image_media_id) && text(row.image_square_path) && text(row.image_wide_path) && text(row.image_small_path) && square && wide)) return null;
  return { mediaId: row.image_media_id, square: row.image_square_path, wide: row.image_wide_path, small: row.image_small_path, crops: { square, wide } };
}
// The RPC's "image" answer ({mediaId, square, wide, small, crops}), or null.
export const normalizeProductImage = (raw: any): ProductImage | null =>
  productImageOf(raw ? { image_media_id: raw.mediaId, image_crops: raw.crops, image_square_path: raw.square, image_wide_path: raw.wide, image_small_path: raw.small } : null);
// A library row (product_media or the RPC's answer).
export function normalizeMedia(raw: any): ProductMedia | null {
  const path = raw?.path, thumb = raw?.thumbPath ?? raw?.thumb_path ?? null, created = raw?.createdAt ?? raw?.created_at ?? null;
  const kind: MediaKind = raw?.kind === 'video' ? 'video' : 'image', poster = raw?.posterPath ?? raw?.poster_path ?? null, duration = raw?.durationMs ?? raw?.duration_ms ?? null;
  if (!(text(raw?.id) && text(path) && finite(raw.width) && finite(raw.height) && raw.width > 0 && raw.height > 0)) return null;
  if (kind === 'video' && !text(poster)) return null;
  return { id: raw.id, kind, path, thumbPath: text(thumb) ? thumb : null, posterPath: kind === 'video' ? poster : null,
    durationMs: kind === 'video' && finite(duration) && duration > 0 ? duration : null, width: raw.width, height: raw.height, createdAt: text(created) ? created : null };
}
export const MEDIA_COLUMNS = 'id,kind,path,thumb_path,poster_path,duration_ms,width,height,created_at';
// The photos of a library list (the photo pickers never offer a video).
export const photosOnly = (media: readonly ProductMedia[]) => media.filter(m => m.kind === 'image');

// The products that use a photo or video (in the given order): media in use cannot be deleted.
export function mediaUsers<P extends { id: string; name: string; image_media_id?: string | null; video_media_id?: string | null }>(products: readonly P[], mediaId: string) {
  return products.filter(p => p.image_media_id === mediaId || p.video_media_id === mediaId);
}
export function usageText(names: readonly string[]) {
  if (!names.length) return 'Von keinem Produkt verwendet';
  return names.length <= 3 ? `Verwendet bei ${names.join(', ')}` : `Verwendet bei ${names.slice(0, 2).join(', ')} und ${names.length - 2} weiteren`;
}

// Why a chosen file cannot become a product photo, or null. Large phone photos are scaled down before the upload.
export function photoFileProblem(file: { type: string; size: number }): string | null {
  if (file.type && !file.type.startsWith('image/')) return 'Bitte ein Foto wählen (JPG, PNG, WebP oder ein Foto der Handykamera).';
  if (file.size > 40 * 1024 * 1024) return 'Die Datei ist zu groß (höchstens 40 MB).';
  return null;
}

// ---------------------------------------------------------------------------------------------
// Files and the RPCs
// ---------------------------------------------------------------------------------------------
const EXTENSIONS: Record<StoredPhotoType, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
// Every upload is a new object: a photo <tenant>/<uuid>.<ext> with its library copy <tenant>/<uuid>-thumb.<ext>, the
// files of a product <tenant>/<uuid2>-wide|square|small.<ext>.
export function photoObjectName(tenantId: string, id: string, type: StoredPhotoType, kind?: 'thumb' | PhotoKind) {
  return `${tenantId}/${id}${kind ? `-${kind}` : ''}.${EXTENSIONS[type]}`;
}

export type PhotoFile = { blob: Blob; type: StoredPhotoType };
// A photo taken or chosen in this session, ready for the library: the photo, its library copy and its size in pixels.
export type NewPhoto = { photo: PhotoFile; thumb: PhotoFile; width: number; height: number };
// What the product editor changes: nothing, remove the photo, or set it from the library or a new photo with new crops.
export type PhotoDraft =
  | { kind: 'keep' }
  | { kind: 'remove' }
  | { kind: 'set'; media: ProductMedia | NewPhoto; crops: PhotoCrops; images: PhotoImages };
export type PhotoImages = Record<PhotoKind, PhotoFile>;
export const isNewPhoto = (media: ProductMedia | NewPhoto): media is NewPhoto => 'photo' in media;

type StorageError = { message?: string; statusCode?: string } | null;
type DbError = { code?: string; message?: string } | null;
export type PhotoDb = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: any; error: DbError }>;
  storage: { from(bucket: string): {
    upload(path: string, body: Blob, options: { contentType: string; upsert: boolean; cacheControl?: string }): PromiseLike<{ error: StorageError }>;
    remove(paths: string[]): PromiseLike<{ data: unknown; error: StorageError }>;
    list(prefix: string, options: { limit: number }): PromiseLike<{ data: { name: string; created_at?: string | null }[] | null; error: StorageError }>;
    getPublicUrl(path: string): { data: { publicUrl: string } };
  } };
};
export const photoUrl = (db: Pick<PhotoDb, 'storage'>, path: string) => db.storage.from(PHOTO_BUCKET).getPublicUrl(path).data.publicUrl;

function rpcError(error: NonNullable<DbError>, what: string) {
  if (error.code === '42501') return new Error('Nur Inhaber und Admins eines aktiven Betriebs können Produktfotos ändern.');
  if (error.code === 'P0002') return new Error(`${what} gibt es nicht mehr. Bitte die Seite neu laden.`);
  if (error.code === '23503') return new Error('Das Foto wird noch von einem Produkt verwendet. Bitte dort zuerst ein anderes Foto wählen oder das Foto entfernen.');
  return new Error(error.message || 'Das Foto konnte nicht gespeichert werden.');
}
function storageError(error: NonNullable<StorageError>) {
  const t = `${error.statusCode ?? ''} ${error.message ?? ''}`;
  if (/413|exceeded|too large/i.test(t)) return new Error('Das Foto ist größer als 5 MB.');
  if (/415|mime/i.test(t)) return new Error('Dieses Dateiformat wird nicht gespeichert. Bitte JPG, PNG oder WebP wählen.');
  if (/403|row-level security|unauthori/i.test(t)) return new Error('Nur Inhaber und Admins eines aktiven Betriebs können Fotos hochladen (höchstens 1000 Dateien).');
  return new Error(error.message || 'Das Foto konnte nicht hochgeladen werden.');
}

// Files left behind by an interrupted save are deleted once they are an hour old (younger ones may belong to a save
// that is still running elsewhere); the database refuses to delete a file the library or a product uses, so this only
// frees space. Only when an upload would exceed the 1000 files of the folder are all files deleted that nothing uses.
export const PHOTO_MAX_FILES = 1000;
async function makeRoom(db: PhotoDb, tenantId: string, uploads: number, now = Date.now()) {
  const bucket = db.storage.from(PHOTO_BUCKET);
  const { data } = await bucket.list(tenantId, { limit: PHOTO_MAX_FILES });
  const files = (data ?? []).filter(f => f.created_at);
  const names = files.length + uploads > PHOTO_MAX_FILES ? files.map(f => `${tenantId}/${f.name}`) : staleFiles(tenantId, files, now);
  if (names.length) await bucket.remove(names);
}
async function deleteUnusedFiles(db: PhotoDb, tenantId: string, freed: string[], now = Date.now()) {
  const bucket = db.storage.from(PHOTO_BUCKET);
  const { data } = await bucket.list(tenantId, { limit: PHOTO_MAX_FILES });
  const names = new Set([...freed, ...staleFiles(tenantId, data ?? [], now)]);
  if (names.size) await bucket.remove([...names]);
}
async function uploadAll(db: PhotoDb, files: [string, PhotoFile][], uploaded: string[]) {
  const bucket = db.storage.from(PHOTO_BUCKET);
  for (const [path, file] of files) {
    if (file.blob.size > PHOTO_MAX_BYTES) throw new Error('Das Foto ist größer als 5 MB.');
    const result = await bucket.upload(path, file.blob, { contentType: file.type, upsert: false, cacheControl: '31536000' });
    if (result.error) throw storageError(result.error);
    uploaded.push(path);
  }
}
const removeQuietly = (db: PhotoDb, paths: string[], bucket = PHOTO_BUCKET) => paths.length ? Promise.resolve(db.storage.from(bucket).remove(paths)).then(() => {}, () => {}) : Promise.resolve();

// Adds a new photo to the library: makes room, uploads the photo and its library copy, adds them with
// add_product_media_v1. If adding fails the uploaded files are deleted again. Returns the library entry.
export async function addPhotoToLibrary(db: PhotoDb, tenantId: string, photo: NewPhoto, newId: () => string = () => crypto.randomUUID()): Promise<ProductMedia> {
  const id = newId(), uploaded: string[] = [];
  const path = photoObjectName(tenantId, id, photo.photo.type), thumbPath = photoObjectName(tenantId, id, photo.thumb.type, 'thumb');
  try {
    await makeRoom(db, tenantId, 2).catch(() => {});
    await uploadAll(db, [[path, photo.photo], [thumbPath, photo.thumb]], uploaded);
    const { data, error } = await db.rpc('add_product_media_v1', { p_tenant_id: tenantId, p_path: path, p_thumb_path: thumbPath, p_width: photo.width, p_height: photo.height, p_source: 'admin_ui' });
    if (error) throw rpcError(error, 'Das Foto');
    const media = normalizeMedia(data);
    if (!media) throw new Error('Das Foto konnte nicht gespeichert werden.');
    return media;
  } catch (error) {
    await removeQuietly(db, uploaded);
    throw error;
  }
}

// Saves the draft for the product: a new photo goes into the library first (it stays there even if the rest fails;
// the thrown error then carries addedMedia so a retry reuses that entry), then the drawn crops are uploaded and set
// with set_product_image_v1, and the files the change freed are deleted. If setting fails the uploaded crops are
// deleted again. Returns the product's photo afterwards (undefined: unchanged).
export type PhotoSaveError = Error & { addedMedia?: ProductMedia };
export async function saveProductImage(db: PhotoDb, tenantId: string, productId: string, draft: PhotoDraft, newId: () => string = () => crypto.randomUUID()): Promise<ProductImage | null | undefined> {
  if (draft.kind === 'keep') return undefined;
  const uploaded: string[] = [];
  let image: ProductImage | null = null;
  let addedMedia: ProductMedia | undefined;
  try {
    if (draft.kind === 'set') {
      const media = isNewPhoto(draft.media) ? (addedMedia = await addPhotoToLibrary(db, tenantId, draft.media, newId)) : draft.media;
      await makeRoom(db, tenantId, PHOTO_FILE_KINDS.length).catch(() => {});
      const render = newId();
      const path = (kind: PhotoKind) => photoObjectName(tenantId, render, draft.images[kind].type, kind);
      await uploadAll(db, PHOTO_FILE_KINDS.map(kind => [path(kind), draft.images[kind]] as [string, PhotoFile]), uploaded);
      image = { mediaId: media.id, square: path('square'), wide: path('wide'), small: path('small'), crops: draft.crops };
    }
    const { data, error } = await db.rpc('set_product_image_v1', { p_tenant_id: tenantId, p_product_id: productId, p_image: image, p_source: 'admin_ui' });
    if (error) throw rpcError(error, 'Das Produkt');
    await deleteUnusedFiles(db, tenantId, Array.isArray(data?.replaced) ? data.replaced : []).catch(() => {});
    return normalizeProductImage(data?.image);
  } catch (error) {
    await removeQuietly(db, uploaded);
    if (addedMedia && error instanceof Error) (error as PhotoSaveError).addedMedia = addedMedia;
    throw error;
  }
}

// Removes a photo nobody uses from the library and deletes its files.
export async function deletePhotoFromLibrary(db: PhotoDb, tenantId: string, mediaId: string) {
  const { data, error } = await db.rpc('delete_product_media_v1', { p_tenant_id: tenantId, p_media_id: mediaId, p_source: 'admin_ui' });
  if (error) throw rpcError(error, 'Das Foto');
  await removeQuietly(db, Array.isArray(data?.deleted) ? data.deleted : [], typeof data?.bucket === 'string' ? data.bucket : PHOTO_BUCKET);
}
