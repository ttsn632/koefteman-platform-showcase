// Client for the tenant logo (migration 202610201201, docs/MANDANTEN_LOGO.md). The admin UI uses exactly these
// calls, so an API or AI client with a member's JWT has the same capabilities: upload the file to the private Storage
// bucket tenant-logos, then set it with set_tenant_logo_v1. An https address (logo_url) is shown as it is; the migration sets
// it for Köfteman.
// Storage policies and the RPCs enforce every rule (owners and admins of an active restaurant write, every member
// reads); the checks here only explain a refusal before the upload.
export const LOGO_BUCKET = 'tenant-logos';
export const LOGO_MAX_BYTES = 524288;
// What the bucket stores. SVG is accepted in the form but turned into a PNG first (logoImage.ts).
export const LOGO_STORED_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const LOGO_ACCEPT = 'image/png,image/jpeg,image/webp,image/svg+xml,.svg';
export type StoredLogoType = (typeof LOGO_STORED_TYPES)[number];
export type TenantLogo = {
  source: 'upload' | 'url' | null;
  path: string | null;
  url: string | null;
  mimeType: string | null;
  bytes: number | null;
  updatedAt: string | null;
  canEdit: boolean;
};
type StorageError = { message?: string; statusCode?: string } | null;
type Db = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: any; error: { code?: string; message?: string } | null }>;
  storage: { from(bucket: string): {
    upload(path: string, body: Blob, options: { contentType: string; upsert: boolean; cacheControl?: string }): PromiseLike<{ error: StorageError }>;
    download(path: string): PromiseLike<{ data: Blob | null; error: StorageError }>;
    remove(paths: string[]): PromiseLike<{ data: unknown; error: StorageError }>;
    list(prefix: string, options: { limit: number }): PromiseLike<{ data: { name: string }[] | null; error: StorageError }>;
  } };
};

export const NO_LOGO: TenantLogo = { source: null, path: null, url: null, mimeType: null, bytes: null, updatedAt: null, canEdit: false };

export function normalizeTenantLogo(raw: any): TenantLogo {
  const source = raw?.source === 'upload' || raw?.source === 'url' ? raw.source : null;
  return {
    source,
    path: source === 'upload' && typeof raw.path === 'string' ? raw.path : null,
    url: source === 'url' && typeof raw.url === 'string' ? raw.url : null,
    mimeType: typeof raw?.mimeType === 'string' ? raw.mimeType : null,
    bytes: Number.isFinite(raw?.bytes) ? raw.bytes : null,
    updatedAt: typeof raw?.updatedAt === 'string' ? raw.updatedAt : null,
    canEdit: raw?.canEdit === true,
  };
}

// Why a chosen file cannot become the logo, or null. SVG passes: it is converted to PNG before the upload, and
// larger raster files are scaled down first, so only the stored result has to fit LOGO_MAX_BYTES.
export function logoFileProblem(file: { type: string; name: string; size: number }): string | null {
  if (!isSvg(file) && !(LOGO_STORED_TYPES as readonly string[]).includes(file.type)) return 'Bitte ein Bild als PNG, JPG, WebP oder SVG wählen.';
  if (file.size > 10 * 1024 * 1024) return 'Die Datei ist zu groß (höchstens 10 MB; gespeichert werden höchstens 512 KB).';
  return null;
}
export const isSvg = (file: { type: string; name: string }) => file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);

const EXTENSIONS: Record<StoredLogoType, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };
// Every upload is a new object <tenant id>/<uuid>.<ext>; files are never overwritten.
export function logoObjectName(tenantId: string, type: StoredLogoType, id: string) {
  return `${tenantId}/${id}.${EXTENSIONS[type]}`;
}

function rpcError(error: { code?: string; message?: string }) {
  return new Error(error.code === '42501' ? 'Nur Inhaber und Admins eines aktiven Betriebs können das Logo ändern.' : error.message || 'Das Logo konnte nicht gespeichert werden.');
}
function storageError(error: NonNullable<StorageError>) {
  const text = `${error.statusCode ?? ''} ${error.message ?? ''}`;
  if (/413|exceeded|too large/i.test(text)) return new Error('Das Logo ist größer als 512 KB.');
  if (/415|mime/i.test(text)) return new Error('Dieses Dateiformat wird nicht gespeichert. Bitte PNG, JPG, WebP oder SVG wählen.');
  if (/403|row-level security|unauthori/i.test(text)) return new Error('Nur Inhaber und Admins eines aktiven Betriebs können das Logo ändern (höchstens 10 Dateien).');
  return new Error(error.message || 'Das Logo konnte nicht hochgeladen werden.');
}
async function call(db: Db, fn: string, args: Record<string, unknown>) {
  const { data, error } = await db.rpc(fn, args);
  if (error) throw rpcError(error);
  return data;
}

export async function loadTenantLogo(db: Db, tenantId: string) {
  return normalizeTenantLogo(await call(db, 'get_tenant_logo_v1', { p_tenant_id: tenantId }));
}

// The image address for <img>: the https address as it is, an uploaded file as an object URL of the file the member
// downloaded with their own session (the bucket is private). The caller revokes object URLs it no longer shows.
export async function logoImageSource(db: Db, logo: TenantLogo, createObjectUrl: (blob: Blob) => string = blob => URL.createObjectURL(blob)) {
  if (logo.source === 'url') return logo.url;
  if (logo.source !== 'upload' || !logo.path) return null;
  const { data, error } = await db.storage.from(LOGO_BUCKET).download(logo.path);
  if (error || !data) return null;
  return createObjectUrl(data);
}

// Files of the restaurant that are no longer its logo (replaced, or left behind by an interrupted upload) are
// deleted; the database refuses to delete the current logo, so this can only ever free space.
async function deleteUnusedFiles(db: Db, tenantId: string, keep: string | null, also: (string | null | undefined)[] = []) {
  const bucket = db.storage.from(LOGO_BUCKET);
  const { data } = await bucket.list(tenantId, { limit: 100 });
  const names = new Set([...(data ?? []).map(file => `${tenantId}/${file.name}`), ...also.filter((p): p is string => !!p)]);
  names.delete(keep ?? '');
  if (names.size) await bucket.remove([...names]);
}

// Uploads the prepared image and makes it the logo. If setting it fails the uploaded file is deleted again.
export async function uploadTenantLogo(db: Db, tenantId: string, image: Blob, type: StoredLogoType, id: string = crypto.randomUUID()) {
  if (image.size > LOGO_MAX_BYTES) throw new Error('Das Logo ist größer als 512 KB.');
  const path = logoObjectName(tenantId, type, id);
  const bucket = db.storage.from(LOGO_BUCKET);
  const uploaded = await bucket.upload(path, image, { contentType: type, upsert: false, cacheControl: '31536000' });
  if (uploaded.error) throw storageError(uploaded.error);
  let data;
  try { data = await call(db, 'set_tenant_logo_v1', { p_tenant_id: tenantId, p_path: path, p_source: 'admin_ui' }); }
  catch (error) { await bucket.remove([path]); throw error; }
  const logo = normalizeTenantLogo(data);
  await deleteUnusedFiles(db, tenantId, logo.path, [data?.replacedPath]).catch(() => {});
  return logo;
}

export async function removeTenantLogo(db: Db, tenantId: string) {
  const data = await call(db, 'set_tenant_logo_v1', { p_tenant_id: tenantId, p_path: null, p_source: 'admin_ui' });
  await deleteUnusedFiles(db, tenantId, null, [data?.replacedPath]).catch(() => {});
  return normalizeTenantLogo(data);
}
