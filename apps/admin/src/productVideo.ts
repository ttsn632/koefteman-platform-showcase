// Client for product videos (migration 202611011401, docs/PRODUKTVIDEOS.md), the second part of the product media after
// the photos (productImage.ts). The admin UI uses exactly these calls, so an API or AI client with a member's JWT has
// the same capabilities: upload a video and its poster (a still frame) to the public Storage bucket product-videos and
// add them to the media library with add_product_video_v1; set or remove a product's video with set_product_video_v1;
// remove a video nobody uses with delete_product_media_v1. Storage policies and the RPCs enforce every rule (owners and
// admins of an active restaurant write); the checks here only explain a refusal before the upload.
import { staleFiles } from './menuBanner';
import { normalizeMedia, type PhotoDb, type PhotoFile, type ProductMedia } from './productImage';

export const VIDEO_BUCKET = 'product-videos';
export const VIDEO_MAX_BYTES = 52428800;
// The longest video the library takes, in seconds (the database checks the measured length in milliseconds).
export const VIDEO_MAX_SECONDS = 60;
export const VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'] as const;
export type VideoType = (typeof VIDEO_TYPES)[number];
// "Video aufnehmen" opens the phone's camera in video mode (capture), "Video hochladen" any video file; both are checked.
export const VIDEO_ACCEPT = 'video/*';
// Long side of the poster image (the still frame the shop shows until play), in pixels.
export const POSTER_MAX_EDGE = 1280;
// The short video guide shown with every upload.
export const VIDEO_GUIDE: readonly { title: string; text: string }[] = [
  { title: 'Kurz', text: `Höchstens ${VIDEO_MAX_SECONDS} Sekunden, ideal 5 bis 15: das Produkt zeigen, nicht erklären. Der Shop spielt das Video ohne Ton.` },
  { title: 'Ruhig', text: 'Handy mit beiden Händen halten oder abstützen, langsam bewegen. Tageslicht wie beim Foto, kein Gegenlicht.' },
  { title: 'Format', text: 'Hochkant oder quer, beides geht. Am iPhone unter Einstellungen → Kamera → Formate „Maximale Kompatibilität“ wählen, damit jeder Browser das Video abspielt.' },
];

// ---------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------
const VIDEO_EXTENSIONS: Record<VideoType, string> = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };
const BY_EXTENSION: Record<string, VideoType> = { mp4: 'video/mp4', m4v: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', qt: 'video/quicktime' };
// The stored type of a chosen file: its type, or (when the browser gives none or another name for MP4) its extension.
export function videoTypeOf(file: { type: string; name?: string }): VideoType | null {
  if ((VIDEO_TYPES as readonly string[]).includes(file.type)) return file.type as VideoType;
  if (file.type === 'video/x-m4v') return 'video/mp4';
  if (file.type && !file.type.startsWith('video/') && file.type !== 'application/octet-stream') return null;
  const extension = /\.([a-z0-9]+)$/i.exec(file.name ?? '')?.[1]?.toLowerCase();
  return extension ? BY_EXTENSION[extension] ?? null : null;
}
// Why a chosen file cannot become a product video, or null (the length is checked once the browser has read it).
export function videoFileProblem(file: { type: string; size: number; name?: string }): string | null {
  if (file.type && !file.type.startsWith('video/') && file.type !== 'application/octet-stream') return 'Bitte ein Video wählen (MP4, WebM oder ein Video der Handykamera).';
  if (!videoTypeOf(file)) return 'Dieses Videoformat wird nicht gespeichert. Bitte MP4, WebM oder MOV wählen.';
  if (file.size <= 0) return 'Die Videodatei ist leer.';
  if (file.size > VIDEO_MAX_BYTES) return `Das Video ist größer als 50 MB. Bitte kürzer aufnehmen (höchstens ${VIDEO_MAX_SECONDS} Sekunden).`;
  return null;
}
// Why a video of this length (seconds, as the browser reports it) cannot be stored, or null. Half a second of
// tolerance: a "60 second" phone recording is often a few frames longer.
export function videoDurationProblem(seconds: number): string | null {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'Die Länge des Videos konnte nicht gelesen werden. Bitte als MP4 aufnehmen oder hochladen.';
  if (seconds > VIDEO_MAX_SECONDS + 0.5) return `Das Video ist ${Math.round(seconds)} Sekunden lang, erlaubt sind höchstens ${VIDEO_MAX_SECONDS} Sekunden. Bitte kürzen oder neu aufnehmen.`;
  return null;
}
// The length stored in the library: whole milliseconds, 1 ms to 60 s.
export const durationMs = (seconds: number) => Math.min(VIDEO_MAX_SECONDS * 1000, Math.max(1, Math.round(seconds * 1000)));
// "0:15", "1:00".
export function durationText(ms: number | null | undefined) {
  if (!ms || ms <= 0) return '';
  const total = Math.round(ms / 1000);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

// Every upload is a new object: a video <tenant>/<uuid>.<mp4|webm|mov> with its poster <tenant>/<uuid>-poster.<jpg|webp>.
export function videoObjectName(tenantId: string, id: string, type: VideoType) {
  return `${tenantId}/${id}.${VIDEO_EXTENSIONS[type]}`;
}
export function posterObjectName(tenantId: string, id: string, type: PhotoFile['type']) {
  return `${tenantId}/${id}-poster.${type === 'image/webp' ? 'webp' : 'jpg'}`;
}

// ---------------------------------------------------------------------------------------------
// What the database holds
// ---------------------------------------------------------------------------------------------
export type ProductVideo = { mediaId: string; path: string; posterPath: string };
// The video columns of a product as the admin loads them.
export const PRODUCT_VIDEO_COLUMNS = 'video_media_id,video_path,video_poster_path';
export type ProductVideoColumns = { video_media_id?: string | null; video_path?: string | null; video_poster_path?: string | null };
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0;
// A product's video from its columns, or null when it has none.
export function productVideoOf(row: ProductVideoColumns | null | undefined): ProductVideo | null {
  return row && text(row.video_media_id) && text(row.video_path) && text(row.video_poster_path)
    ? { mediaId: row.video_media_id, path: row.video_path, posterPath: row.video_poster_path } : null;
}
// The RPC's "video" answer ({mediaId, path, posterPath}), or null.
export const normalizeProductVideo = (raw: any): ProductVideo | null =>
  productVideoOf(raw ? { video_media_id: raw.mediaId, video_path: raw.path, video_poster_path: raw.posterPath } : null);
export const isVideoMedia = (media: ProductMedia) => media.kind === 'video' && !!media.posterPath;

// A video recorded or chosen in this session, ready for the library: the file as recorded, its poster, its size in
// pixels and its length.
export type NewVideo = { video: { blob: Blob; type: VideoType }; poster: PhotoFile; width: number; height: number; durationMs: number };
// What the product editor changes: nothing, remove the video, or set a library video or a new one.
export type VideoDraft = { kind: 'keep' } | { kind: 'remove' } | { kind: 'set'; media: ProductMedia | NewVideo };
export const isNewVideo = (media: ProductMedia | NewVideo): media is NewVideo => 'video' in media && 'poster' in media;

export const videoUrl = (db: Pick<PhotoDb, 'storage'>, path: string) => db.storage.from(VIDEO_BUCKET).getPublicUrl(path).data.publicUrl;

// ---------------------------------------------------------------------------------------------
// Storage and the RPCs
// ---------------------------------------------------------------------------------------------
type DbError = { code?: string; message?: string } | null;
type StorageError = { message?: string; statusCode?: string } | null;
function rpcError(error: NonNullable<DbError>, what: string) {
  if (error.code === '42501') return new Error('Nur Inhaber und Admins eines aktiven Betriebs können Produktvideos ändern.');
  if (error.code === 'P0002') return new Error(`${what} gibt es nicht mehr. Bitte die Seite neu laden.`);
  if (error.code === '23503') return new Error('Das Video wird noch von einem Produkt verwendet. Bitte dort zuerst das Video entfernen.');
  return new Error(error.message || 'Das Video konnte nicht gespeichert werden.');
}
function storageError(error: NonNullable<StorageError>) {
  const t = `${error.statusCode ?? ''} ${error.message ?? ''}`;
  if (/413|exceeded|too large/i.test(t)) return new Error('Das Video ist größer als 50 MB.');
  if (/415|mime/i.test(t)) return new Error('Dieses Videoformat wird nicht gespeichert. Bitte MP4, WebM oder MOV wählen.');
  if (/403|row-level security|unauthori/i.test(t)) return new Error('Nur Inhaber und Admins eines aktiven Betriebs können Videos hochladen (höchstens 200 Dateien).');
  return new Error(error.message || 'Das Video konnte nicht hochgeladen werden.');
}

// Files left behind by an interrupted upload are deleted once they are an hour old; the database refuses to delete a
// file the library or a product uses. Only when an upload would exceed the 200 files of the folder are all files
// deleted that nothing uses.
export const VIDEO_MAX_FILES = 200;
async function makeRoom(db: PhotoDb, tenantId: string, uploads: number, now = Date.now()) {
  const bucket = db.storage.from(VIDEO_BUCKET);
  const { data } = await bucket.list(tenantId, { limit: VIDEO_MAX_FILES });
  const files = (data ?? []).filter(f => f.created_at);
  const names = files.length + uploads > VIDEO_MAX_FILES ? files.map(f => `${tenantId}/${f.name}`) : staleFiles(tenantId, files, now);
  if (names.length) await bucket.remove(names);
}
const removeQuietly = (db: PhotoDb, bucket: string, paths: string[]) =>
  paths.length ? Promise.resolve(db.storage.from(bucket).remove(paths)).then(() => {}, () => {}) : Promise.resolve();

// Adds a new video to the library: makes room, uploads the video and its poster, adds them with add_product_video_v1.
// If adding fails the uploaded files are deleted again. Returns the library entry.
export async function addVideoToLibrary(db: PhotoDb, tenantId: string, video: NewVideo, newId: () => string = () => crypto.randomUUID()): Promise<ProductMedia> {
  const id = newId(), uploaded: string[] = [];
  const path = videoObjectName(tenantId, id, video.video.type), posterPath = posterObjectName(tenantId, id, video.poster.type);
  const bucket = db.storage.from(VIDEO_BUCKET);
  try {
    if (video.video.blob.size > VIDEO_MAX_BYTES) throw new Error('Das Video ist größer als 50 MB.');
    await makeRoom(db, tenantId, 2).catch(() => {});
    for (const [name, blob, type] of [[path, video.video.blob, video.video.type], [posterPath, video.poster.blob, video.poster.type]] as const) {
      const result = await bucket.upload(name, blob, { contentType: type, upsert: false, cacheControl: '31536000' });
      if (result.error) throw storageError(result.error);
      uploaded.push(name);
    }
    const { data, error } = await db.rpc('add_product_video_v1', { p_tenant_id: tenantId, p_path: path, p_poster_path: posterPath,
      p_width: video.width, p_height: video.height, p_duration_ms: video.durationMs, p_source: 'admin_ui' });
    if (error) throw rpcError(error, 'Das Video');
    const media = normalizeMedia(data);
    if (!media) throw new Error('Das Video konnte nicht gespeichert werden.');
    return media;
  } catch (error) {
    await removeQuietly(db, VIDEO_BUCKET, uploaded);
    throw error;
  }
}

// Sets (or removes, media null) the video of a product: set_product_video_v1. Returns the product's video afterwards.
export async function setProductVideo(db: PhotoDb, tenantId: string, productId: string, mediaId: string | null): Promise<ProductVideo | null> {
  const { data, error } = await db.rpc('set_product_video_v1', { p_tenant_id: tenantId, p_product_id: productId, p_media_id: mediaId, p_source: 'admin_ui' });
  if (error) throw rpcError(error, mediaId ? 'Das Produkt oder das Video' : 'Das Produkt');
  return normalizeProductVideo(data?.video);
}

// Saves the draft for the product: a new video goes into the library first (it stays there even if setting fails; the
// thrown error then carries addedMedia so a retry reuses that entry), then set_product_video_v1. Returns the product's
// video afterwards (undefined: unchanged).
export type VideoSaveError = Error & { addedMedia?: ProductMedia };
export async function saveProductVideo(db: PhotoDb, tenantId: string, productId: string, draft: VideoDraft, newId: () => string = () => crypto.randomUUID()): Promise<ProductVideo | null | undefined> {
  if (draft.kind === 'keep') return undefined;
  let addedMedia: ProductMedia | undefined;
  try {
    const media = draft.kind === 'set' ? (isNewVideo(draft.media) ? (addedMedia = await addVideoToLibrary(db, tenantId, draft.media, newId)) : draft.media) : null;
    return await setProductVideo(db, tenantId, productId, media?.id ?? null);
  } catch (error) {
    if (addedMedia && error instanceof Error) (error as VideoSaveError).addedMedia = addedMedia;
    throw error;
  }
}

// Removes a video nobody uses from the library and deletes its files.
export async function deleteVideoFromLibrary(db: PhotoDb, tenantId: string, mediaId: string) {
  const { data, error } = await db.rpc('delete_product_media_v1', { p_tenant_id: tenantId, p_media_id: mediaId, p_source: 'admin_ui' });
  if (error) throw rpcError(error, 'Das Video');
  await removeQuietly(db, typeof data?.bucket === 'string' ? data.bucket : VIDEO_BUCKET, Array.isArray(data?.deleted) ? data.deleted : []);
}
