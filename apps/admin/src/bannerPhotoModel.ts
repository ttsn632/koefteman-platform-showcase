// The banner image from OpenAI in the admin (docs/MENU_BANNER.md "KI-Bild"): the Worker's status and generate endpoints
// (bannerPhotoApi.ts), the owner's decision (set_banner_photo_status_v1) and the images of the restaurant
// (menu_banner_photos, owners and admins). Everything the browser decides here is only presentation; the Worker and the
// database enforce every rule (switch, roles, own photos, day cap, approval).
import { MAX_PHOTOS, bannerStale, type BannerOffer, type PublishedComposition } from './menuBannerCompose';

export type BannerPhotoStatus = 'pending' | 'generated' | 'rejected' | 'failed' | 'approved' | 'replaced' | 'discarded';
export type BannerPhoto = {
  id: string; productId: string; path: string | null; status: BannerPhotoStatus; promptVersion: string; model: string;
  referenceProductIds: string[]; referenceMediaIds: string[]; costEur: number | null; createdAt: string;
};
export type BannerPhotoDay = {
  usedTodayEur: number | null; dailyBudgetEur: number | null; imagesToday: number | null; dailyImages: number | null;
  usedEur: number | null; budgetEur: number | null; allowed: boolean; reason: string | null; message: string | null;
};
export type BannerAiState = {
  enabled: boolean; setup: string | null; message: string | null; model: string | null; promptVersion: string; estimateEur: number; day: BannerPhotoDay | null;
};
export const BANNER_PHOTO_BUCKET = 'menu-banner-photos';
export const BANNER_PHOTO_COLUMNS = 'id, product_id, path, status, prompt_version, model, reference_product_ids, reference_media_ids, cost_eur, created_at';

type Db = any;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STATUSES: BannerPhotoStatus[] = ['pending', 'generated', 'rejected', 'failed', 'approved', 'replaced', 'discarded'];
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && UUID.test(x)) : []);

// A row of menu_banner_photos (snake case from the table) or the RPC's answer (camel case), or null when malformed.
export function normalizeBannerPhoto(raw: any): BannerPhoto | null {
  if (!raw || typeof raw !== 'object') return null;
  const id = raw.id, productId = raw.productId ?? raw.product_id, status = raw.status;
  if (typeof id !== 'string' || !UUID.test(id) || typeof productId !== 'string' || !UUID.test(productId) || !STATUSES.includes(status)) return null;
  const path = raw.path;
  return { id, productId, status, path: typeof path === 'string' && path ? path : null,
    promptVersion: String(raw.promptVersion ?? raw.prompt_version ?? ''), model: String(raw.model ?? ''),
    referenceProductIds: ids(raw.referenceProductIds ?? raw.reference_product_ids), referenceMediaIds: ids(raw.referenceMediaIds ?? raw.reference_media_ids),
    costEur: num(raw.costEur ?? raw.cost_eur), createdAt: String(raw.createdAt ?? raw.created_at ?? '') };
}
function normalizeDay(raw: any): BannerPhotoDay | null {
  if (!raw || typeof raw !== 'object') return null;
  return { usedTodayEur: num(raw.usedTodayEur), dailyBudgetEur: num(raw.dailyBudgetEur), imagesToday: num(raw.imagesToday), dailyImages: num(raw.dailyImages),
    usedEur: num(raw.usedEur), budgetEur: num(raw.budgetEur), allowed: raw.allowed === true,
    reason: typeof raw.reason === 'string' ? raw.reason : null, message: typeof raw.message === 'string' ? raw.message : null };
}

// The images of the restaurant that are stored and not discarded (owners and admins read them; RLS).
export async function loadBannerPhotos(db: Db, tenantId: string): Promise<BannerPhoto[]> {
  const r = await db.from('menu_banner_photos').select(BANNER_PHOTO_COLUMNS).eq('tenant_id', tenantId)
    .in('status', ['generated', 'approved', 'replaced']).order('created_at', { ascending: false });
  if (r.error) throw new Error('Die KI-Bilder konnten nicht geladen werden.');
  return (r.data ?? []).flatMap((row: unknown) => { const p = normalizeBannerPhoto(row); return p && p.path ? [p] : []; });
}
// The approved image of each menu.
export const approvedByMenu = (photos: readonly BannerPhoto[]) => new Map(photos.filter(p => p.status === 'approved').map(p => [p.productId, p]));
// The new image of a menu still waiting for the owner's decision ("Bild übernehmen" / "Verwerfen"): its newest generated
// image that is newer than its approved one, or null.
export function openCandidate(photos: readonly BannerPhoto[], menuId: string) {
  const approved = photos.find(p => p.productId === menuId && p.status === 'approved');
  return photos.filter(p => p.productId === menuId && p.status === 'generated' && (!approved || p.createdAt > approved.createdAt))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;
}
// The style anchor offered for a new image: the restaurant's most recently approved image (any menu), or null.
export const latestApproved = (photos: readonly BannerPhoto[]) =>
  photos.filter(p => p.status === 'approved').sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0] ?? null;

// Whether a product photo the image was made from has changed since (another library photo, or none): "Produktfoto
// geändert – Bild neu erzeugen?".
export function photoChanged(photo: Pick<BannerPhoto, 'referenceProductIds' | 'referenceMediaIds'>,
  products: readonly { id: string; image_media_id?: string | null }[]) {
  return photo.referenceProductIds.some((id, i) => (products.find(p => p.id === id)?.image_media_id ?? null) !== (photo.referenceMediaIds[i] ?? null));
}

async function post(db: Db, path: string, body: Record<string, unknown>) {
  const token = (await db.auth.getSession()).data.session?.access_token;
  if (!token) throw new Error('Bitte erneut anmelden.');
  const res = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => null) as any;
  return { ok: res.ok, status: res.status, data };
}

// Whether the image can be made now (the Worker's switch and the day cap); never calls OpenAI.
export async function loadBannerAiState(db: Db, tenantId: string): Promise<BannerAiState> {
  const r = await post(db, '/api/banner/photo/status', { tenantId, source: 'admin_ui' });
  if (!r.ok || !r.data) throw new Error(r.data?.error ?? 'Der Status des KI-Bilds konnte nicht geladen werden.');
  return { enabled: r.data.enabled === true, setup: typeof r.data.setup === 'string' ? r.data.setup : null,
    message: typeof r.data.message === 'string' ? r.data.message : null, model: typeof r.data.model === 'string' ? r.data.model : null,
    promptVersion: String(r.data.promptVersion ?? ''), estimateEur: num(r.data.estimateEur) ?? 0, day: normalizeDay(r.data.day) };
}

export type GenerateResult = { photo: BannerPhoto; costEur: number | null; day: BannerPhotoDay | null };
export class BannerPhotoRefusal extends Error {
  constructor(message: string, readonly code: string | null, readonly day: BannerPhotoDay | null) { super(message); }
}
// One image for the menu from its chosen product photos (in their order), optionally with the style anchor. Throws a
// BannerPhotoRefusal with the Worker's German message (switched off, day cap, refused by OpenAI, did not fit the frame).
export async function generateBannerPhoto(db: Db, tenantId: string, menuId: string, productIds: readonly string[], styleAnchorId: string | null): Promise<GenerateResult> {
  const r = await post(db, '/api/banner/photo', { tenantId, source: 'admin_ui', menuId, productIds: productIds.slice(0, MAX_PHOTOS), styleAnchorId });
  const photo = r.ok ? normalizeBannerPhoto(r.data?.photo) : null;
  if (!photo) throw new BannerPhotoRefusal(r.data?.error ?? 'Das KI-Bild konnte nicht erzeugt werden. Bitte erneut versuchen.', r.data?.code ?? null, normalizeDay(r.data?.day));
  return { photo, costEur: num(r.data?.costEur), day: normalizeDay(r.data?.day) };
}

const DECIDE_REFUSALS: Record<string, string> = {
  photo_in_use: 'Ein veröffentlichtes Banner nutzt dieses Bild. Erst das Banner ohne KI-Bild veröffentlichen, dann verwerfen.',
  not_approvable: 'Dieses Bild kann nicht mehr übernommen werden. Bitte neu erzeugen.',
  not_discardable: 'Dieses Bild kann nicht verworfen werden.',
};
// "Bild übernehmen" (approved: the menu's image) or "Verwerfen" (discarded).
export async function decideBannerPhoto(db: Db, tenantId: string, photoId: string, status: 'approved' | 'discarded'): Promise<BannerPhoto> {
  const r = await db.rpc('set_banner_photo_status_v1', { p_tenant_id: tenantId, p_photo_id: photoId, p_status: status, p_source: 'admin_ui' });
  if (r.error) {
    const hint = typeof r.error.hint === 'string' ? r.error.hint : '';
    throw new Error(DECIDE_REFUSALS[hint] ?? (r.error.code === '42501' ? 'Nur Inhaber und Admins entscheiden über KI-Bilder.' : 'Das hat nicht geklappt. Bitte erneut versuchen.'));
  }
  const photo = normalizeBannerPhoto(r.data);
  if (!photo) throw new Error('Das hat nicht geklappt. Bitte erneut versuchen.');
  return photo;
}

// The image from the private bucket for the canvas, downloaded with the member's session (an object URL; the caller
// revokes it). null when it cannot be loaded.
export async function loadBannerPhotoImage(db: Db, path: string): Promise<{ image: HTMLImageElement; url: string } | null> {
  if (typeof Image === 'undefined') return null;
  const r = await db.storage.from(BANNER_PHOTO_BUCKET).download(path);
  if (r.error || !r.data) return null;
  const url = URL.createObjectURL(r.data);
  const image = await new Promise<HTMLImageElement | null>(resolve => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => resolve(null); i.src = url; });
  if (!image) { URL.revokeObjectURL(url); return null; }
  return { image, url };
}

const euro = (v: number) => `${v.toFixed(2).replace('.', ',')} €`;
// "ca. 0,30 € · heute noch 2,70 € von 3,00 € · 9 von 10 Bildern übrig".
export function bannerAiCostLine(state: Pick<BannerAiState, 'estimateEur' | 'day'>) {
  const parts = [`ca. ${euro(state.estimateEur)} pro Bild`];
  const d = state.day;
  if (d && d.dailyBudgetEur !== null && d.usedTodayEur !== null) parts.push(`heute noch ${euro(Math.max(0, d.dailyBudgetEur - d.usedTodayEur))} von ${euro(d.dailyBudgetEur)}`);
  if (d && d.dailyImages !== null && d.imagesToday !== null) parts.push(`${Math.max(0, d.dailyImages - d.imagesToday)} von ${d.dailyImages} Bildern übrig`);
  return parts.join(' · ');
}

// The state of a menu's banner in Marketing → Banner (and the menu list): what the shop shows and what needs the owner.
// "Kein Banner", "Im Shop" (or "Gespeichert" while the menu is not in the shop), "Veraltet" (the drawn price is no longer
// the shop's, the shop hides it), "Produktfoto geändert" (a photo the approved image was made from changed since) and
// "Neues KI-Bild" (a newer image was taken over than the one the published banner shows, or one waits for the decision).
export type BannerBadge = { label: string; tone: 'ok' | 'warn' | 'neutral' | 'brand' };
export function bannerBadges(menu: { is_available: boolean; is_sold_out?: boolean }, banner: { composition?: PublishedComposition } | null | undefined,
  offer: BannerOffer | null | undefined, offersLoaded: boolean, approved: BannerPhoto | null | undefined,
  products: readonly { id: string; image_media_id?: string | null }[], candidate?: BannerPhoto | null): BannerBadge[] {
  const fresh: BannerBadge[] = candidate ? [{ label: 'Neues KI-Bild – noch nicht veröffentlicht', tone: 'brand' }] : [];
  if (!banner) return [{ label: 'Kein Banner', tone: 'warn' }, ...(approved ? [{ label: 'KI-Bild übernommen', tone: 'neutral' as const }] : []), ...fresh];
  const out: BannerBadge[] = [menu.is_available && !menu.is_sold_out ? { label: 'Im Shop', tone: 'ok' } : { label: 'Gespeichert · Menü nicht im Shop', tone: 'neutral' }];
  const c = banner.composition;
  if (c && offersLoaded && bannerStale(c, offer)) out.push({ label: 'Veraltet', tone: 'warn' });
  if (approved && photoChanged(approved, products)) out.push({ label: 'Produktfoto geändert', tone: 'warn' });
  if (candidate || (approved && c?.cutout && c.cutout !== approved.id)) out.push({ label: 'Neues KI-Bild – noch nicht veröffentlicht', tone: 'brand' });
  return out;
}
