// Client for the tenant icon (migration 202610221001_tenant_icon.sql, docs/MANDANTEN_ICON.md). The admin UI uses exactly
// these calls, so an API or AI client with a member's JWT has the same capabilities: upload the PNG files of a new set
// to the private Storage bucket tenant-icons, then set the set with set_tenant_icon_v1.
// Storage policies and the RPCs enforce every rule (owners and admins of an active restaurant write, every member
// reads); the checks here only explain a refusal before the upload.
import { ICON_BUCKET, ICON_MAX_BYTES, ICON_SIZES, iconObjectName, iconVersion, type IconSize } from '@koefteman/branding/icons';

export { ICON_SIZES, type IconSize };
export const ICON_ACCEPT = 'image/png,image/webp,image/jpeg,image/svg+xml,.svg';
export type TenantIcon = {
  path: string | null;
  sizes: number[];
  bytes: number | null;
  updatedAt: string | null;
  canEdit: boolean;
};
type StorageError = { message?: string; statusCode?: string } | null;
type Db = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: any; error: { code?: string; message?: string } | null }>;
  storage: { from(bucket: string): {
    upload(path: string, body: Blob, options: { contentType: string; upsert: boolean; cacheControl?: string }): PromiseLike<{ error: StorageError }>;
    remove(paths: string[]): PromiseLike<{ data: unknown; error: StorageError }>;
    list(prefix: string, options: { limit: number }): PromiseLike<{ data: { name: string }[] | null; error: StorageError }>;
  } };
};

export const NO_ICON: TenantIcon = { path: null, sizes: [], bytes: null, updatedAt: null, canEdit: false };

export function normalizeTenantIcon(raw: any): TenantIcon {
  return {
    path: typeof raw?.path === 'string' ? raw.path : null,
    sizes: Array.isArray(raw?.sizes) ? raw.sizes.filter((size: unknown) => Number.isInteger(size)) : [],
    bytes: Number.isFinite(raw?.bytes) ? raw.bytes : null,
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : null,
    canEdit: raw?.canEdit === true,
  };
}

// Why a chosen file cannot become the icon, or null. Whether it is square is checked once the image is read (iconImage.ts).
export function iconFileProblem(file: { type: string; name: string; size: number }): string | null {
  const svg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
  if (!svg && !['image/png', 'image/webp', 'image/jpeg'].includes(file.type)) return 'Bitte ein Bild als PNG, WebP, JPG oder SVG wählen.';
  if (file.size > 10 * 1024 * 1024) return 'Die Datei ist zu groß (höchstens 10 MB).';
  return null;
}

// The addresses the Worker serves this restaurant's icon at. ?v= is the current set, so a new icon gets new addresses
// and the browser loads it at once; while the icon is still loading the Worker revalidates.
export function iconLinks(tenantId: string, icon: TenantIcon | null) {
  const query = new URLSearchParams(icon ? { tenant: tenantId, v: iconVersion(icon.path) } : { tenant: tenantId }).toString();
  return { icon: `/icons/icon-32.png?${query}`, appleTouchIcon: `/icons/icon-180.png?${query}`, preview: (size: IconSize) => `/icons/icon-${size}.png?${query}` };
}

function rpcError(error: { code?: string; message?: string }) {
  return new Error(error.code === '42501' ? 'Nur Inhaber und Admins eines aktiven Betriebs können das Icon ändern.' : error.message || 'Das Icon konnte nicht gespeichert werden.');
}
function storageError(error: NonNullable<StorageError>) {
  const text = `${error.statusCode ?? ''} ${error.message ?? ''}`;
  if (/413|exceeded|too large/i.test(text)) return new Error('Das Icon ist größer als 1 MB.');
  if (/415|mime/i.test(text)) return new Error('Dieses Dateiformat wird nicht gespeichert.');
  if (/403|row-level security|unauthori/i.test(text)) return new Error('Nur Inhaber und Admins eines aktiven Betriebs können das Icon ändern (höchstens 20 Dateien).');
  return new Error(error.message || 'Das Icon konnte nicht hochgeladen werden.');
}
async function call(db: Db, fn: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw rpcError(error);
  return data;
}

export async function loadTenantIcon(db: Db, tenantId: string) {
  return normalizeTenantIcon(await call(db, 'get_tenant_icon_v1', { p_tenant_id: tenantId }));
}

// Files of the restaurant that are not part of its icon (replaced sets, or left behind by an interrupted upload) are
// deleted; the database refuses to delete the current icon's files, so this can only ever free space.
async function deleteUnusedFiles(db: Db, tenantId: string, keep: string | null) {
  const bucket = db.storage.from(ICON_BUCKET);
  const { data } = await bucket.list(tenantId, { limit: 100 });
  const names = (data ?? []).map(file => `${tenantId}/${file.name}`).filter(name => !keep || !name.startsWith(`${keep}-`));
  if (names.length) await bucket.remove(names);
}

// Uploads the prepared PNGs as a new set (<tenant>/<uuid>-<size>.png) and makes it the icon. If anything fails the
// uploaded files are deleted again.
export async function uploadTenantIcon(db: Db, tenantId: string, images: Record<IconSize, Blob>, id: string = crypto.randomUUID()) {
  for (const size of ICON_SIZES) if (images[size].size > ICON_MAX_BYTES) throw new Error('Das Icon ist auch als PNG größer als 1 MB. Bitte eine einfachere Grafik wählen.');
  const path = `${tenantId}/${id}`;
  const bucket = db.storage.from(ICON_BUCKET);
  const uploaded: string[] = [];
  let data;
  try {
    // The 512 file last: the RPC only accepts a set whose 512 file exists, so a set is never set half uploaded.
    for (const size of [32, 180, 192, 512] as const) {
      const name = iconObjectName(path, size);
      const result = await bucket.upload(name, images[size], { contentType: 'image/png', upsert: false, cacheControl: '31536000' });
      if (result.error) throw storageError(result.error);
      uploaded.push(name);
    }
    data = await call(db, 'set_tenant_icon_v1', { p_tenant_id: tenantId, p_path: path, p_source: 'admin_ui' });
  } catch (error) {
    if (uploaded.length) await Promise.resolve(bucket.remove(uploaded)).catch(() => {});
    throw error;
  }
  const icon = normalizeTenantIcon(data);
  await deleteUnusedFiles(db, tenantId, icon.path).catch(() => {});
  return icon;
}

export async function removeTenantIcon(db: Db, tenantId: string) {
  const data = await call(db, 'set_tenant_icon_v1', { p_tenant_id: tenantId, p_path: null, p_source: 'admin_ui' });
  await deleteUnusedFiles(db, tenantId, null).catch(() => {});
  return normalizeTenantIcon(data);
}
