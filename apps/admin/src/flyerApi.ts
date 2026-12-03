// Flyer of the Kundendisplay (migration 202611301201_customer_display_flyers.sql, docs/KUNDENDISPLAY.md). The admin page
// (Marketing › Kundendisplay, CustomerDisplayFlyers.tsx) uses exactly these calls, so an API or AI client with a
// member's JWT has the same capabilities: upload the image into the business's folder of the public Storage bucket
// customer-display-flyers, then add_customer_display_flyer_v1; update_…, reorder_…, delete_customer_display_flyer_v1.
// Storage policies and the RPCs enforce every rule (owners and admins of an active business; at most 30 flyers; JPEG,
// PNG or WebP up to 5 MB); the checks here only explain a refusal before the upload.
import { encode, loadBannerImage } from './menuBannerImage';
import { scaledSize } from './productImage';

export const FLYER_BUCKET = 'customer-display-flyers';
export const FLYER_MAX = 30;
export const FLYER_MAX_BYTES = 5242880;
// The long side of the largest iPad screen (12.9″, 2732 px): a larger image is scaled down to it before the upload.
export const FLYER_MAX_EDGE = 2732;
export const FLYER_STORED_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type StoredFlyerType = (typeof FLYER_STORED_TYPES)[number];
export const FLYER_ACCEPT = 'image/*';

export type Flyer = {
  id: string; path: string; width: number; height: number; title: string; sortOrder: number; isActive: boolean;
  // First and last day shown (YYYY-MM-DD, inclusive), or null: open.
  activeFrom: string | null; activeUntil: string | null;
};
export type FlyerImage = { blob: Blob; type: StoredFlyerType; width: number; height: number };

type StorageError = { message?: string; statusCode?: string } | null;
export type FlyerDb = {
  from(table: string): any;
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: any; error: { code?: string; message?: string } | null }>;
  storage: { from(bucket: string): {
    upload(path: string, body: Blob, options: { contentType: string; upsert: boolean; cacheControl?: string }): PromiseLike<{ error: StorageError }>;
    remove(paths: string[]): PromiseLike<{ data: unknown; error: StorageError }>;
    list(prefix: string, options: { limit: number }): PromiseLike<{ data: { name: string; created_at?: string | null }[] | null; error: StorageError }>;
    getPublicUrl(path: string): { data: { publicUrl: string } };
  } };
};

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: unknown) => (typeof v === 'string' && DAY.test(v) ? v : null);
// A row of customer_display_flyers or an RPC's flyer (camelCase), or null when malformed.
export function normalizeFlyer(raw: any): Flyer | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.path !== 'string') return null;
  const width = Number(raw.width), height = Number(raw.height);
  if (!(width > 0 && height > 0)) return null;
  return {
    id: raw.id, path: raw.path, width, height, title: typeof raw.title === 'string' ? raw.title : '',
    sortOrder: Number(raw.sortOrder ?? raw.sort_order ?? 0) || 0, isActive: (raw.isActive ?? raw.is_active) !== false,
    activeFrom: day(raw.activeFrom ?? raw.active_from), activeUntil: day(raw.activeUntil ?? raw.active_until),
  };
}

// Why a chosen file cannot become a flyer, or null (larger images are scaled down before the upload).
export function flyerFileProblem(file: { type: string; size: number }): string | null {
  if (file.type && !file.type.startsWith('image/')) return 'Bitte ein Bild wählen (JPG, PNG oder WebP, z. B. aus Canva exportiert).';
  if (file.size > 40 * 1024 * 1024) return 'Die Datei ist zu groß (höchstens 40 MB).';
  return null;
}

export const flyerOrientation = (f: Pick<Flyer, 'width' | 'height'>) => (f.width >= f.height ? 'Querformat' : 'Hochformat');

// Today in the business's time zone as YYYY-MM-DD (the date range is whole days there).
export function todayIn(timeZone = 'Europe/Berlin', now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}
const shortDay = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

// What the display does with the flyer today (the rule of get_customer_display_slides_v1).
export function flyerStatus(f: Pick<Flyer, 'isActive' | 'activeFrom' | 'activeUntil'>, today: string): { shown: boolean; label: string } {
  if (!f.isActive) return { shown: false, label: 'Ausgeschaltet' };
  if (f.activeFrom && f.activeFrom > today) return { shown: false, label: `Ab ${shortDay(f.activeFrom)}` };
  if (f.activeUntil && f.activeUntil < today) return { shown: false, label: `Abgelaufen (bis ${shortDay(f.activeUntil)})` };
  return { shown: true, label: f.activeUntil ? `Wird angezeigt (bis ${shortDay(f.activeUntil)})` : 'Wird angezeigt' };
}

export function dateRangeProblem(from: string | null, until: string | null): string | null {
  return from && until && from > until ? 'Der letzte Tag liegt vor dem ersten.' : null;
}

// The order after moving the flyer at index one place up (-1) or down (1); unchanged at the ends.
export function movedIds(ids: readonly string[], index: number, step: -1 | 1): string[] {
  const to = index + step;
  if (index < 0 || index >= ids.length || to < 0 || to >= ids.length) return [...ids];
  const next = [...ids];
  [next[index], next[to]] = [next[to], next[index]];
  return next;
}

export const flyerUrl = (db: Pick<FlyerDb, 'storage'>, path: string) => db.storage.from(FLYER_BUCKET).getPublicUrl(path).data.publicUrl;

const EXTENSIONS: Record<StoredFlyerType, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
// Every upload is a new object <tenant>/<uuid>.<ext>; files are never overwritten.
export const flyerObjectName = (tenantId: string, id: string, type: StoredFlyerType) => `${tenantId}/${id}.${EXTENSIONS[type]}`;

function rpcError(error: { code?: string; message?: string }) {
  if (error.code === '42501') return new Error('Nur Inhaber und Admins eines aktiven Betriebs können Flyer ändern.');
  if (error.code === 'P0002') return new Error('Diesen Flyer gibt es nicht mehr. Bitte die Seite neu laden.');
  if (error.code === '22023' && /30 flyers/.test(error.message ?? '')) return new Error(`Es gehen höchstens ${FLYER_MAX} Flyer. Bitte zuerst einen löschen.`);
  if (error.code === '22023' && /last day/.test(error.message ?? '')) return new Error('Der letzte Tag liegt vor dem ersten.');
  return new Error(error.message || 'Der Flyer konnte nicht gespeichert werden.');
}
function storageError(error: NonNullable<StorageError>) {
  const text = `${error.statusCode ?? ''} ${error.message ?? ''}`;
  if (/413|exceeded|too large/i.test(text)) return new Error('Der Flyer ist größer als 5 MB.');
  if (/415|mime/i.test(text)) return new Error('Dieses Dateiformat wird nicht gespeichert. Bitte JPG, PNG oder WebP wählen.');
  if (/403|row-level security|unauthori/i.test(text)) return new Error('Nur Inhaber und Admins eines aktiven Betriebs können Flyer hochladen.');
  return new Error(error.message || 'Der Flyer konnte nicht hochgeladen werden.');
}

export async function loadFlyers(db: FlyerDb, tenantId: string): Promise<Flyer[]> {
  const { data, error } = await db.from('customer_display_flyers')
    .select('id,path,width,height,title,sort_order,is_active,active_from,active_until,created_at')
    .eq('tenant_id', tenantId).order('sort_order').order('created_at');
  if (error) throw new Error(error.message || 'Die Flyer konnten nicht geladen werden.');
  return (data ?? []).map(normalizeFlyer).filter((f: Flyer | null): f is Flyer => !!f);
}

// Files left behind by an interrupted upload are deleted once they are an hour old (younger ones may belong to an
// upload still running elsewhere); the database refuses to delete the file of a flyer, so this only frees space.
const STALE_MS = 60 * 60 * 1000;
async function deleteLeftovers(db: FlyerDb, tenantId: string, used: ReadonlySet<string>, now = Date.now()) {
  const bucket = db.storage.from(FLYER_BUCKET);
  const { data } = await bucket.list(tenantId, { limit: 100 });
  const names = (data ?? []).filter(f => f.created_at && now - Date.parse(f.created_at) > STALE_MS)
    .map(f => `${tenantId}/${f.name}`).filter(name => !used.has(name));
  if (names.length) await bucket.remove(names);
}

// Uploads the image and adds it as the last flyer (switched on, no date range). If adding fails, the file is deleted again.
export async function addFlyer(db: FlyerDb, tenantId: string, image: FlyerImage, title: string, existing: readonly Flyer[],
  newId: () => string = () => crypto.randomUUID()): Promise<Flyer> {
  if (existing.length >= FLYER_MAX) throw new Error(`Es gehen höchstens ${FLYER_MAX} Flyer. Bitte zuerst einen löschen.`);
  if (image.blob.size > FLYER_MAX_BYTES) throw new Error('Der Flyer ist größer als 5 MB.');
  await deleteLeftovers(db, tenantId, new Set(existing.map(f => f.path))).catch(() => {});
  const bucket = db.storage.from(FLYER_BUCKET);
  const path = flyerObjectName(tenantId, newId(), image.type);
  const uploaded = await bucket.upload(path, image.blob, { contentType: image.type, upsert: false, cacheControl: '31536000' });
  if (uploaded.error) throw storageError(uploaded.error);
  const { data, error } = await db.rpc('add_customer_display_flyer_v1', {
    p_tenant_id: tenantId, p_path: path, p_width: image.width, p_height: image.height, p_title: title.trim().slice(0, 80), p_source: 'admin_ui' });
  const flyer = error ? null : normalizeFlyer(data);
  if (!flyer) {
    await bucket.remove([path]);
    throw error ? rpcError(error) : new Error('Der Flyer konnte nicht gespeichert werden.');
  }
  return flyer;
}

// Saves title, on/off and the date range of a flyer.
export async function saveFlyer(db: FlyerDb, tenantId: string, flyer: Flyer): Promise<Flyer> {
  const problem = dateRangeProblem(flyer.activeFrom, flyer.activeUntil);
  if (problem) throw new Error(problem);
  const { data, error } = await db.rpc('update_customer_display_flyer_v1', {
    p_tenant_id: tenantId, p_flyer_id: flyer.id, p_title: flyer.title.trim().slice(0, 80), p_is_active: flyer.isActive,
    p_active_from: flyer.activeFrom, p_active_until: flyer.activeUntil, p_source: 'admin_ui' });
  if (error) throw rpcError(error);
  const saved = normalizeFlyer(data);
  if (!saved) throw new Error('Der Flyer konnte nicht gespeichert werden.');
  return saved;
}

// Saves the order (every flyer of the business, first shown first) and returns the flyers in it.
export async function reorderFlyers(db: FlyerDb, tenantId: string, ids: readonly string[]): Promise<Flyer[]> {
  const { data, error } = await db.rpc('reorder_customer_display_flyers_v1', { p_tenant_id: tenantId, p_flyer_ids: ids, p_source: 'admin_ui' });
  if (error) throw rpcError(error);
  return (Array.isArray(data) ? data : []).map(normalizeFlyer).filter((f: Flyer | null): f is Flyer => !!f);
}

// Deletes the flyer, then its file (the database answers which).
export async function deleteFlyer(db: FlyerDb, tenantId: string, flyerId: string): Promise<void> {
  const { data, error } = await db.rpc('delete_customer_display_flyer_v1', { p_tenant_id: tenantId, p_flyer_id: flyerId, p_source: 'admin_ui' });
  if (error) throw rpcError(error);
  if (typeof data?.path === 'string') await db.storage.from(FLYER_BUCKET).remove([data.path]).then(() => {}, () => {});
}

// The chosen file as it is stored (browser only): kept as it is when it is a JPEG, PNG or WebP of at most 5 MB and fits
// the largest iPad; else drawn at most FLYER_MAX_EDGE px on its long side as WebP (JPEG where the browser cannot).
export async function prepareFlyerImage(file: File): Promise<FlyerImage> {
  const problem = flyerFileProblem(file);
  if (problem) throw new Error(problem);
  const src = URL.createObjectURL(file);
  try {
    const image = await loadBannerImage(src);
    const width = image.naturalWidth, height = image.naturalHeight;
    const size = scaledSize(width, height, FLYER_MAX_EDGE);
    if (size.width === width && file.size <= FLYER_MAX_BYTES && (FLYER_STORED_TYPES as readonly string[]).includes(file.type)) {
      return { blob: file, type: file.type as StoredFlyerType, width, height };
    }
    const canvas = document.createElement('canvas');
    canvas.width = size.width; canvas.height = size.height;
    const context = canvas.getContext('2d')!;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, size.width, size.height);
    const { blob, type } = await encode(canvas, ['image/webp', 'image/jpeg']);
    return { blob, type, width: size.width, height: size.height };
  } finally { URL.revokeObjectURL(src); }
}
