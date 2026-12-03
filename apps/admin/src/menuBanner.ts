// Client for the menu banner (migration 202610231701, docs/MENU_BANNER.md). The admin UI uses exactly these calls, so
// an API or AI client with a member's JWT has the same capabilities: upload the source image and the two crops to the
// public Storage bucket menu-banners, then set them with set_menu_banner_v1. Storage policies and the RPC enforce every
// rule (owners and admins of an active restaurant write); the checks here only explain a refusal before the upload.
import { normalizeComposition, type PublishedComposition } from './menuBannerCompose';

export const BANNER_BUCKET = 'menu-banners';
export const BANNER_MAX_BYTES = 5242880;
export const BANNER_STORED_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const BANNER_ACCEPT = 'image/jpeg,image/png,image/webp';
export type StoredBannerType = (typeof BANNER_STORED_TYPES)[number];

// The two places the shop shows a banner, each with its own crop: the carousel at the top of the menu section and in
// the menu dialog (16:9), the menu card (4:3). The crop is drawn at width x height.
export const BANNER_PRESETS = {
  carousel: { label: 'Karussell', aspect: 16 / 9, width: 1600, height: 900, where: 'oben im Menü-Bereich des Shops und im Menü-Dialog' },
  card: { label: 'Karte', aspect: 4 / 3, width: 1200, height: 900, where: 'auf der Menükarte in der Speisekarte' },
} as const;
export type BannerPreset = keyof typeof BANNER_PRESETS;
export const PRESET_KEYS = Object.keys(BANNER_PRESETS) as BannerPreset[];

// A crop as fractions of the source image's width and height, so it can be opened again at any image size. Zoomed out
// below "cover" it is larger than the image along one axis (x < 0, w > 1), up to "contain" (the whole image visible).
export type Crop = { x: number; y: number; w: number; h: number };
// What fills the part of a crop the image does not cover: a blurred copy of the image or a solid colour (#rrggbb).
export type BannerBackground = 'blur' | `#${string}`;
export const DEFAULT_BACKGROUND: BannerBackground = 'blur';
// composition: set when the banner was composed from product photos (menuBannerCompose.ts), so the editor can open it again.
export type MenuBanner = { source: string; carousel: string; card: string; crops: Record<BannerPreset, Crop>; background?: BannerBackground; composition?: PublishedComposition };
type StorageError = { message?: string; statusCode?: string } | null;
type Db = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: any; error: { code?: string; message?: string } | null }>;
  storage: { from(bucket: string): {
    upload(path: string, body: Blob, options: { contentType: string; upsert: boolean; cacheControl?: string }): PromiseLike<{ error: StorageError }>;
    remove(paths: string[]): PromiseLike<{ data: unknown; error: StorageError }>;
    list(prefix: string, options: { limit: number }): PromiseLike<{ data: { name: string; created_at?: string | null }[] | null; error: StorageError }>;
    getPublicUrl(path: string): { data: { publicUrl: string } };
  } };
};

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
// Along one axis the crop lies inside the image or the image inside the crop (the rule of menu_banner_crop_valid).
const axisValid = (start: number, size: number) => (start >= 0 && start + size <= 1 + 1e-6) || (start <= 1e-6 && start + size >= 1 - 1e-6);
function parseCrop(raw: any): Crop | null {
  return raw && finite(raw.x) && finite(raw.y) && finite(raw.w) && finite(raw.h) && raw.w > 0 && raw.h > 0 && Math.min(raw.w, raw.h) <= 1 + 1e-6
    && axisValid(raw.x, raw.w) && axisValid(raw.y, raw.h) ? { x: raw.x, y: raw.y, w: raw.w, h: raw.h } : null;
}
export const isBackground = (v: unknown): v is BannerBackground => typeof v === 'string' && /^(blur|#[0-9a-f]{6})$/.test(v);
// product_bundles.banner (or the RPC's answer), or null when there is none or it is malformed.
export function normalizeBanner(raw: any): MenuBanner | null {
  const carousel = parseCrop(raw?.crops?.carousel), card = parseCrop(raw?.crops?.card);
  if (!(typeof raw?.source === 'string' && typeof raw.carousel === 'string' && typeof raw.card === 'string' && carousel && card)) return null;
  if (raw.background !== undefined && !isBackground(raw.background)) return null;
  const composition = raw.composition === undefined ? undefined : normalizeComposition(raw.composition);
  if (composition === null) return null;
  return { source: raw.source, carousel: raw.carousel, card: raw.card, crops: { carousel, card }, ...(raw.background ? { background: raw.background } : {}),
    ...(composition ? { composition } : {}) };
}

// Why a chosen file cannot become a banner, or null. Files over 5 MB are scaled down before the upload
// (menuBannerImage.ts), so only the stored result has to fit BANNER_MAX_BYTES.
export function bannerFileProblem(file: { type: string; size: number }): string | null {
  if (!(BANNER_STORED_TYPES as readonly string[]).includes(file.type)) return 'Bitte ein Bild als JPG, PNG oder WebP wählen (z. B. aus Canva als PNG oder JPG herunterladen).';
  if (file.size > 30 * 1024 * 1024) return 'Die Datei ist zu groß (höchstens 30 MB; gespeichert werden höchstens 5 MB).';
  return null;
}

// ---------------------------------------------------------------------------------------------
// Crops: always the preset's aspect ratio in pixels. zoom 1 is the largest crop inside the image ("cover"); below 1 the
// crop grows past the image along one axis, down to minZoom where the whole image fits ("contain").
// ---------------------------------------------------------------------------------------------
export const MAX_ZOOM = 4;
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
// Width and height (as fractions) of the largest crop of the aspect ratio in an image of width x height.
function fullSize(width: number, height: number, aspect: number) {
  return width / height > aspect ? { w: (height * aspect) / width, h: 1 } : { w: 1, h: width / aspect / height };
}
// The zoom at which the whole image fits the crop (1 when the image has the preset's aspect ratio).
export function minZoom(width: number, height: number, aspect: number) {
  const ratio = width / height / aspect;
  return Math.min(ratio, 1 / ratio);
}
// Along one axis: inside the image when the crop is smaller, else the image stays inside the crop.
const place = (centre: number, size: number) => clamp(centre - size / 2, Math.min(0, 1 - size), Math.max(0, 1 - size));
// The crop of the aspect ratio at zoom, centred on (cx, cy) as far as the image allows.
export function cropAt(width: number, height: number, aspect: number, zoom: number, cx = 0.5, cy = 0.5): Crop {
  const full = fullSize(width, height, aspect), z = clamp(zoom, minZoom(width, height, aspect), MAX_ZOOM);
  const w = full.w / z, h = full.h / z;
  return { x: place(cx, w), y: place(cy, h), w, h };
}
// The largest centred crop inside the image: what a new banner starts with.
export const defaultCrop = (width: number, height: number, aspect: number) => cropAt(width, height, aspect, 1);
// The centred crop that shows the whole image.
export const containCrop = (width: number, height: number, aspect: number) => cropAt(width, height, aspect, 0);
// The zoom of a crop (1 = largest inside the image).
export function cropZoom(width: number, height: number, aspect: number, crop: Crop) {
  return clamp(fullSize(width, height, aspect).w / crop.w, minZoom(width, height, aspect), MAX_ZOOM);
}
// Whether the image leaves part of the crop uncovered (zoomed out below 1), so the background shows.
export const cropUncovered = (crop: Crop) => crop.x < -1e-6 || crop.y < -1e-6 || crop.x + crop.w > 1 + 1e-6 || crop.y + crop.h > 1 + 1e-6;
// The crop zoomed around its centre.
export function zoomCrop(width: number, height: number, aspect: number, crop: Crop, zoom: number) {
  return cropAt(width, height, aspect, zoom, crop.x + crop.w / 2, crop.y + crop.h / 2);
}
// The crop moved by dx, dy (fractions of the image): inside the image, or around it where the crop is larger.
export function panCrop(crop: Crop, dx: number, dy: number): Crop {
  return { ...crop, x: place(crop.x + dx + crop.w / 2, crop.w), y: place(crop.y + dy + crop.h / 2, crop.h) };
}
// A saved crop fitted to the image and aspect ratio again (a different source, rounding), at its zoom and centre.
export function fitCrop(width: number, height: number, aspect: number, crop: Crop | null | undefined) {
  return crop ? zoomCrop(width, height, aspect, crop, cropZoom(width, height, aspect, crop)) : defaultCrop(width, height, aspect);
}
// The part of the image inside the crop in source pixels (sx, sy, sw, sh) and where it lands in an output of
// outWidth x outHeight (dx, dy, dw, dh): the whole output for a crop inside the image, less where it is zoomed out.
export function cropPixels(width: number, height: number, crop: Crop, outWidth = 1, outHeight = 1) {
  const axis = (start: number, size: number, px: number, out: number) => {
    const from = Math.max(0, start), to = Math.min(1, start + size);
    const s = Math.min(px - 1, Math.round(from * px));
    const d = Math.round(((from - start) / size) * out);
    return { s, sl: Math.max(1, Math.min(px - s, Math.round((to - from) * px))), d, dl: Math.max(1, Math.min(out - d, Math.round(((to - from) / size) * out))) };
  };
  const x = axis(crop.x, crop.w, width, outWidth), y = axis(crop.y, crop.h, height, outHeight);
  return { sx: x.s, sy: y.s, sw: x.sl, sh: y.sl, dx: x.d, dy: y.d, dw: x.dl, dh: y.dl };
}
// How the preview frame of a preset shows the source: the image scaled and moved so the crop fills the frame (CSS %).
export function cropStyle(crop: Crop) {
  const pct = (v: number) => `${+(v * 100).toFixed(4)}%`;
  return { width: pct(1 / crop.w), height: pct(1 / crop.h), left: pct(-crop.x / crop.w), top: pct(-crop.y / crop.h) };
}

// ---------------------------------------------------------------------------------------------
// Files and the RPC
// ---------------------------------------------------------------------------------------------
const EXTENSIONS: Record<StoredBannerType, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
// Every upload is a new object: the source <tenant>/<uuid>.<ext>, its crops <tenant>/<uuid>-carousel|card.<ext>.
export function bannerObjectName(tenantId: string, id: string, type: StoredBannerType, preset?: BannerPreset) {
  return `${tenantId}/${id}${preset ? `-${preset}` : ''}.${EXTENSIONS[type]}`;
}
export const bannerUrl = (db: Pick<Db, 'storage'>, path: string) => db.storage.from(BANNER_BUCKET).getPublicUrl(path).data.publicUrl;

export type BannerImage = { blob: Blob; type: StoredBannerType };
// What the editor changes: nothing, remove the banner, or set it from a new or the saved source with new crops.
export type BannerDraft =
  | { kind: 'keep' }
  | { kind: 'remove' }
  | { kind: 'set'; source: BannerImage | { path: string }; crops: Record<BannerPreset, Crop>; background: BannerBackground; images: Record<BannerPreset, BannerImage> }
  | { kind: 'compose'; composition: PublishedComposition; images: Record<BannerPreset, BannerImage> };

// The crops of a composed banner: its source is the drawn 16:9 composition, the carousel is that whole image and the card
// (drawn as its own 4:3 composition) is recorded as the whole source fitted into 4:3.
export const COMPOSED_CROPS: Record<BannerPreset, Crop> = { carousel: { x: 0, y: 0, w: 1, h: 1 }, card: containCrop(1600, 900, 4 / 3) };

function rpcError(error: { code?: string; message?: string }) {
  if (error.code === '42501') return new Error('Nur Inhaber und Admins eines aktiven Betriebs können das Banner ändern.');
  if (error.code === 'P0002') return new Error('Das Menü gibt es nicht mehr. Bitte die Seite neu laden.');
  return new Error(error.message || 'Das Banner konnte nicht gespeichert werden.');
}
function storageError(error: NonNullable<StorageError>) {
  const text = `${error.statusCode ?? ''} ${error.message ?? ''}`;
  if (/413|exceeded|too large/i.test(text)) return new Error('Das Banner ist größer als 5 MB.');
  if (/415|mime/i.test(text)) return new Error('Dieses Dateiformat wird nicht gespeichert. Bitte JPG, PNG oder WebP wählen.');
  if (/403|row-level security|unauthori/i.test(text)) return new Error('Nur Inhaber und Admins eines aktiven Betriebs können Banner hochladen (höchstens 60 Dateien).');
  return new Error(error.message || 'Das Banner konnte nicht hochgeladen werden.');
}

// Files left behind by an interrupted save are deleted once they are an hour old (younger ones may belong to a save
// that is still running elsewhere); the database refuses to delete a file a menu uses, so this only frees space.
export const STALE_MS = 60 * 60 * 1000;
export function staleFiles(tenantId: string, files: readonly { name: string; created_at?: string | null }[], now: number) {
  return files.filter(f => f.created_at && now - Date.parse(f.created_at) > STALE_MS).map(f => `${tenantId}/${f.name}`);
}
async function deleteUnusedFiles(db: Db, tenantId: string, replaced: string[], now = Date.now()) {
  const bucket = db.storage.from(BANNER_BUCKET);
  const { data } = await bucket.list(tenantId, { limit: 100 });
  const names = new Set([...replaced, ...staleFiles(tenantId, data ?? [], now)]);
  if (names.size) await bucket.remove([...names]);
}
// Before an upload the same stale files are deleted; only when the upload would exceed the 60 files of the folder are
// all files deleted that no menu uses (also younger leftovers of deleted menus), so a full folder never locks itself.
export const BANNER_MAX_FILES = 60;
async function makeRoom(db: Db, tenantId: string, uploads: number, now = Date.now()) {
  const bucket = db.storage.from(BANNER_BUCKET);
  const { data } = await bucket.list(tenantId, { limit: 100 });
  const files = (data ?? []).filter(f => f.created_at);
  const names = files.length + uploads > BANNER_MAX_FILES ? files.map(f => `${tenantId}/${f.name}`) : staleFiles(tenantId, files, now);
  if (names.length) await bucket.remove(names);
}

// Saves the draft for the menu: makes room in the folder, uploads the new files, sets them with set_menu_banner_v1 and
// deletes the files the change freed. If setting fails the uploaded files are deleted again. Returns the menu's banner afterwards.
export async function saveMenuBanner(db: Db, tenantId: string, productId: string, draft: BannerDraft, newId: () => string = () => crypto.randomUUID()): Promise<MenuBanner | null | undefined> {
  if (draft.kind === 'keep') return undefined;
  const bucket = db.storage.from(BANNER_BUCKET);
  const uploaded: string[] = [];
  let banner: MenuBanner | null = null;
  try {
    if (draft.kind === 'set' || draft.kind === 'compose') {
      await makeRoom(db, tenantId, draft.kind === 'set' && 'path' in draft.source ? 2 : 3).catch(() => {});
      const upload = async (path: string, image: BannerImage) => {
        if (image.blob.size > BANNER_MAX_BYTES) throw new Error('Das Banner ist größer als 5 MB.');
        const result = await bucket.upload(path, image.blob, { contentType: image.type, upsert: false, cacheControl: '31536000' });
        if (result.error) throw storageError(result.error);
        uploaded.push(path);
        return path;
      };
      // A composed banner stores its 16:9 drawing as the source as well (a file of its own, like every source).
      const sourceImage = draft.kind === 'compose' ? draft.images.carousel : draft.source;
      const source = 'path' in sourceImage ? sourceImage.path : await upload(bannerObjectName(tenantId, newId(), sourceImage.type), sourceImage);
      const render = newId();
      banner = { source, ...(draft.kind === 'compose' ? { crops: COMPOSED_CROPS, composition: draft.composition } : { crops: draft.crops, background: draft.background }),
        carousel: await upload(bannerObjectName(tenantId, render, draft.images.carousel.type, 'carousel'), draft.images.carousel),
        card: await upload(bannerObjectName(tenantId, render, draft.images.card.type, 'card'), draft.images.card) };
    }
    const { data, error } = await db.rpc('set_menu_banner_v1', { p_tenant_id: tenantId, p_product_id: productId, p_banner: banner, p_source: 'admin_ui' });
    if (error) throw rpcError(error);
    await deleteUnusedFiles(db, tenantId, Array.isArray(data?.replaced) ? data.replaced : []).catch(() => {});
    return normalizeBanner(data?.banner);
  } catch (error) {
    if (uploaded.length) await bucket.remove(uploaded).then(() => {}, () => {});
    throw error;
  }
}
