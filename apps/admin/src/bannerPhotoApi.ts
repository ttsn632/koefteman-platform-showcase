// The banner image from OpenAI in the admin Worker (docs/MENU_BANNER.md "KI-Bild"), part B of the banner plan the owner
// approved on 04.11.2026. OpenAI draws only the image area of a "Coupon Foto" banner: one transparent cut-out of the
// menu's products. Logo, texts, price circle and colour stay the platform's drawing in the browser.
//
//   POST /api/banner/photo/status  owners and admins: whether it is switched on (and what the owner has to do if not), the
//                                  day cap and the monthly budget; never calls OpenAI.
//   POST /api/banner/photo         owners and admins: one image for a menu from 1-4 of its product photos (and optionally
//                                  an approved earlier image as the style anchor).
//
// Gates, in this order, before anything leaves for OpenAI: the caller is owner/admin of an active restaurant
// (authorizeTenant); the source is not 'ai' (Usta may not generate images); the platform switch (BANNER_AI_PROVIDER=openai
// with the secret OPENAI_API_KEY; off by default, so no call is ever made without both); then start_banner_photo_v1
// checks again the caller, the menu, that every photo is the square crop of one of the restaurant's own products, and
// the guard (monthly AI budget, 3 EUR and 10 images per day) and reserves the attempt. What is sent: those photos (read
// with the service role from product-images), the approved style anchor, the fixed prompt (bannerPhotoPrompt.ts) with
// the menu name and the product names from the database. Never prices, the logo or customer data. After the call:
// record_ai_usage_v1 (feature banner.photo), the output checks, the PNG into the private bucket menu-banner-photos and
// finish_banner_photo_v1. The owner then approves or discards it in the editor (set_banner_photo_status_v1).
import {
  BANNER_PHOTO_ESTIMATE_EUR, BANNER_PHOTO_QUALITY, BannerPhotoError, bannerAiConfig, checkBannerCutout, requestBannerPhoto, sniffImage,
  type BannerAiEnv, type BannerAiRefusal, type BannerPhotoFailure, type BannerReference, type BannerUsage, type CutoutRefusal,
} from '@koefteman/agents/banner-photo';
import { bannerPromptFor, fillBannerPrompt } from '@koefteman/agents/banner-photo-prompt';

export type BannerPhotoEnv = BannerAiEnv & { VITE_SUPABASE_URL?: string; SUPABASE_SERVICE_ROLE_KEY?: string };
type Access = { token: string; tenantId: string; userId: string; role: string; source: string; body: Record<string, unknown> };
export type BannerPhotoDeps = {
  json: (body: unknown, status?: number, errorClass?: string, reason?: string) => Response;
  authorizeTenant: (req: Request, env: BannerPhotoEnv, roles: string[]) => Promise<Access | Response>;
  serviceRpcJson: <T>(env: BannerPhotoEnv, name: string, args: Record<string, unknown>) => Promise<T>;
  // The wait before the one retry (tests pass a quick one).
  sleep?: (ms: number) => Promise<void>;
};

export const BANNER_PHOTO_PATHS = ['/api/banner/photo/status', '/api/banner/photo'] as const;
export const PHOTO_BUCKET = 'product-images';
export const BANNER_PHOTO_BUCKET = 'menu-banner-photos';
const MANAGERS = ['owner', 'admin'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MAX_REFERENCE_BYTES = 5 * 1024 * 1024, MAX_ANCHOR_BYTES = 8 * 1024 * 1024;

// What the owner sees while it is not switched on (the editor shows it instead of the button).
export const BANNER_AI_SETUP: Record<BannerAiRefusal, string> = {
  off: 'KI-Bild ist noch nicht eingerichtet. Der Inhaber legt im eigenen OpenAI-Konto einen API-Schlüssel an, setzt ihn selbst als Worker-Secret OPENAI_API_KEY und schaltet BANNER_AI_PROVIDER=openai ein. Bis dahin füllen die Produktfotos die Bildfläche.',
  missing_key: 'KI-Bild ist eingeschaltet, aber der Schlüssel fehlt: Der Inhaber setzt das Worker-Secret OPENAI_API_KEY. Bis dahin füllen die Produktfotos die Bildfläche.',
  model_not_allowed: 'KI-Bild ist eingeschaltet, aber BANNER_AI_MODEL nennt kein freigegebenes Modell (gpt-image-2.5-sunburst-2026-09-08 oder gpt-image-1.5).',
  unknown_provider: 'KI-Bild: BANNER_AI_PROVIDER kennt nur „openai“ (oder aus). Bis dahin füllen die Produktfotos die Bildfläche.',
};
export const AI_SOURCE_REFUSED = 'KI-Bilder erzeugt nur der Inhaber oder ein Admin im Banner-Editor, nicht Usta.';
const OPENAI_FAILURES: Record<BannerPhotoFailure, [number, string]> = {
  openai_moderation: [422, 'OpenAI hat das Bild abgelehnt (Inhaltsprüfung). Bitte andere Fotos wählen.'],
  openai_rejected: [422, 'OpenAI hat das Bild abgelehnt (die Anfrage wurde nicht angenommen). Bitte andere Fotos wählen oder später erneut versuchen.'],
  openai_auth: [503, 'OpenAI hat den Schlüssel abgelehnt. Der Inhaber prüft OPENAI_API_KEY und das Budget des OpenAI-Projekts.'],
  openai_rate_limited: [429, 'OpenAI ist gerade ausgelastet oder das Budget des OpenAI-Projekts ist erreicht. Bitte später erneut versuchen.'],
  openai_unavailable: [503, 'OpenAI hat nicht geantwortet. Bitte später erneut versuchen.'],
  openai_invalid_response: [502, 'OpenAI hat kein Bild geliefert. Bitte später erneut versuchen.'],
};
const CUTOUT_REASONS: Record<CutoutRefusal, string> = {
  no_alpha: 'kein durchsichtiger Hintergrund',
  too_empty: 'kaum Produkt im Bild',
  top_left_busy: 'das Produkt reicht in die Ecke oben links, wo der Text steht',
  wrong_size: 'falsches Format',
  not_png: 'unbekanntes Bildformat',
  unsupported_png: 'unbekanntes Bildformat',
  too_large: 'Datei zu groß',
};
export const cutoutMessage = (code: CutoutRefusal) => `Bild passt nicht in den Rahmen (${CUTOUT_REASONS[code]}). „Neu erzeugen“ versucht es noch einmal.`;
// Refusals of start_banner_photo_v1 by their hint.
const START_REFUSALS: Record<string, [number, string]> = {
  ai_not_allowed: [403, AI_SOURCE_REFUSED],
  menu_not_found: [404, 'Dieses Menü gibt es nicht (mehr).'],
  invalid_photos: [400, 'Bitte 1 bis 4 verschiedene Produktfotos wählen.'],
  not_own_photo: [400, 'Das KI-Bild nutzt nur eigene Produktfotos aus dem Sortiment. Jedes gewählte Produkt braucht ein Foto.'],
  invalid_anchor: [400, 'Das Stil-Vorbild muss ein übernommenes KI-Bild des Betriebs sein.'],
};

type Item = { productId: string; name: string; mediaId: string; path: string };
type Start = { allowed?: boolean; reason?: string; message?: string; id?: string; menuName?: string; items?: Item[]; anchorPath?: string | null } & Record<string, unknown>;
const hintOf = (e: unknown) => (e && typeof e === 'object' && typeof (e as { hint?: unknown }).hint === 'string' ? (e as { hint: string }).hint : undefined);
const codeOf = (e: unknown) => (e && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : undefined);
const dayOf = (g: Record<string, unknown> | null) => (g ? {
  usedTodayEur: g.usedTodayEur ?? null, dailyBudgetEur: g.dailyBudgetEur ?? null, imagesToday: g.imagesToday ?? null, dailyImages: g.dailyImages ?? null,
  usedEur: g.usedEur ?? null, budgetEur: g.budgetEur ?? null, allowed: g.allowed === true, reason: g.reason ?? null, message: g.message ?? null,
} : null);

export function createBannerPhotoRoutes(deps: BannerPhotoDeps) {
  const { json } = deps;
  const base = (env: BannerPhotoEnv) => (env.VITE_SUPABASE_URL ?? '').replace(/\/+$/, '');
  const serviceHeaders = (env: BannerPhotoEnv) => ({ apikey: env.SUPABASE_SERVICE_ROLE_KEY!, authorization: `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}` });
  const objectUrl = (env: BannerPhotoEnv, bucket: string, path: string, read = false) =>
    `${base(env)}/storage/v1/object/${read ? 'authenticated/' : ''}${bucket}/${path.split('/').map(encodeURIComponent).join('/')}`;
  const serviceReady = (env: BannerPhotoEnv) => !!env.VITE_SUPABASE_URL && !!env.SUPABASE_SERVICE_ROLE_KEY;

  async function guard(env: BannerPhotoEnv, tenantId: string) {
    try { return await deps.serviceRpcJson<Record<string, unknown>>(env, 'banner_photo_budget_allows_v1', { p_tenant_id: tenantId }); }
    catch { return null; }
  }

  async function status(req: Request, env: BannerPhotoEnv): Promise<Response> {
    const access = await deps.authorizeTenant(req, env, MANAGERS);
    if (access instanceof Response) return access;
    const cfg = bannerAiConfig(env);
    const refused = 'refused' in cfg ? cfg.refused : null;
    const day = serviceReady(env) ? dayOf(await guard(env, access.tenantId)) : null;
    return json({
      enabled: !refused && serviceReady(env) && access.source !== 'ai', setup: refused, message: refused ? BANNER_AI_SETUP[refused] : null,
      model: 'config' in cfg ? cfg.config.model : null, promptVersion: bannerPromptFor(false).version, estimateEur: BANNER_PHOTO_ESTIMATE_EUR, day,
    });
  }

  async function readObject(env: BannerPhotoEnv, bucket: string, path: string, max: number): Promise<{ bytes: Uint8Array; type: BannerReference['type'] }> {
    const res = await fetch(objectUrl(env, bucket, path, true), { headers: serviceHeaders(env) });
    if (!res.ok) throw new Error(`storage ${res.status}`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const type = sniffImage(bytes);
    if (!type || bytes.length > max) throw new Error('not an image');
    return { bytes, type };
  }
  const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' } as const;
  // The references in the order sent: the product photos as chosen, then the style anchor. Paths come from the database
  // and are checked once more against the restaurant's folder.
  async function references(env: BannerPhotoEnv, tenantId: string, items: Item[], anchorPath: string | null | undefined): Promise<BannerReference[]> {
    const square = new RegExp(`^${tenantId}/[0-9a-f-]{36}-square\\.(jpg|png|webp)$`), anchor = new RegExp(`^${tenantId}/[0-9a-f-]{36}\\.png$`);
    const out: BannerReference[] = [];
    for (const [i, item] of items.entries()) {
      if (!square.test(item.path)) throw new Error('not an own photo');
      const { bytes, type } = await readObject(env, PHOTO_BUCKET, item.path, MAX_REFERENCE_BYTES);
      out.push({ bytes, type, name: `reference-${i + 1}.${EXT[type]}` });
    }
    if (anchorPath) {
      if (!anchor.test(anchorPath)) throw new Error('not an own image');
      const { bytes, type } = await readObject(env, BANNER_PHOTO_BUCKET, anchorPath, MAX_ANCHOR_BYTES);
      out.push({ bytes, type, name: `style-anchor.${EXT[type]}` });
    }
    return out;
  }

  // The billed tokens of one call as feature banner.photo; the cost in EUR, or null when recording failed (the image is
  // still kept; the log line says so).
  async function record(env: BannerPhotoEnv, tenantId: string, model: string, usage: BannerUsage, id: string): Promise<number | null> {
    try {
      const r = await deps.serviceRpcJson<{ costEur?: unknown }>(env, 'record_ai_usage_v1', { p_tenant_id: tenantId, p_feature: 'banner.photo',
        p_model: `openai:${model}`, p_input_tokens: usage.inputTokens, p_output_tokens: usage.outputTokens, p_request_id: `banner-photo:${id}` });
      return typeof r?.costEur === 'number' ? r.costEur : 0;
    } catch { return null; }
  }

  async function generate(req: Request, env: BannerPhotoEnv): Promise<Response> {
    const access = await deps.authorizeTenant(req, env, MANAGERS);
    if (access instanceof Response) return access;
    if (access.source === 'ai') return json({ error: AI_SOURCE_REFUSED, code: 'ai_not_allowed' }, 403, 'forbidden', 'ai_not_allowed');
    const cfg = bannerAiConfig(env);
    if ('refused' in cfg) return json({ error: BANNER_AI_SETUP[cfg.refused], code: 'banner_ai_off', setup: cfg.refused }, 503, 'config_missing', cfg.refused);
    if (!serviceReady(env)) return json({ error: 'Serverkonfiguration fehlt.', code: 'banner_ai_off' }, 503, 'config_missing', 'service_role');

    const body = access.body, menuId = body.menuId, productIds = body.productIds, anchorId = body.styleAnchorId ?? null;
    if (typeof menuId !== 'string' || !UUID.test(menuId)) return json({ error: 'Menü fehlt.', code: 'invalid_input' }, 400, 'invalid_input', 'menu');
    if (!Array.isArray(productIds) || productIds.length < 1 || productIds.length > 4 || !productIds.every(id => typeof id === 'string' && UUID.test(id))
      || new Set(productIds).size !== productIds.length) {
      return json({ error: START_REFUSALS.invalid_photos[1], code: 'invalid_photos' }, 400, 'invalid_input', 'photos');
    }
    if (anchorId !== null && (typeof anchorId !== 'string' || !UUID.test(anchorId))) {
      return json({ error: START_REFUSALS.invalid_anchor[1], code: 'invalid_anchor' }, 400, 'invalid_input', 'anchor');
    }
    const prompt = bannerPromptFor(anchorId !== null), model = cfg.config.model, spec = cfg.config.spec;

    let start: Start;
    try {
      start = await deps.serviceRpcJson<Start>(env, 'start_banner_photo_v1', {
        p_actor_user_id: access.userId, p_tenant_id: access.tenantId, p_menu_id: menuId, p_product_ids: productIds, p_style_anchor_id: anchorId,
        p_prompt_version: prompt.version, p_prompt_sha256: prompt.sha256, p_model: model, p_size: spec.size, p_quality: BANNER_PHOTO_QUALITY,
        p_source: access.source,
      });
    } catch (error) {
      const hint = hintOf(error), refusal = hint ? START_REFUSALS[hint] : undefined;
      if (refusal) return json({ error: refusal[1], code: hint }, refusal[0], refusal[0] === 403 ? 'forbidden' : 'invalid_input', hint);
      if (codeOf(error) === '42501') return json({ error: 'Für diesen Betrieb fehlt die Berechtigung.' }, 403, 'forbidden');
      return json({ error: 'Das KI-Bild konnte gerade nicht vorbereitet werden. Bitte erneut versuchen.' }, 502, 'upstream_error', 'start_failed');
    }
    if (start.allowed !== true || typeof start.id !== 'string' || !Array.isArray(start.items)) {
      const reason = typeof start.reason === 'string' && /^[a-z_]{1,40}$/.test(start.reason) ? start.reason : 'not_allowed';
      return json({ error: typeof start.message === 'string' ? start.message : 'Das KI-Budget erlaubt gerade kein Bild.', code: reason, day: dayOf(start) },
        429, 'budget_exhausted', reason);
    }
    const id = start.id, tenantId = access.tenantId;
    const finish = (status: 'generated' | 'rejected' | 'failed', extra: { code?: string; requestId?: string | null; usage?: BannerUsage | null; cost?: number | null } = {}) =>
      deps.serviceRpcJson<Record<string, unknown>>(env, 'finish_banner_photo_v1', {
        p_tenant_id: tenantId, p_id: id, p_status: status, p_error_code: extra.code ?? null, p_openai_request_id: extra.requestId ?? null,
        p_input_tokens: extra.usage?.inputTokens ?? null, p_output_tokens: extra.usage?.outputTokens ?? null, p_cost_eur: extra.cost ?? null,
      });

    let refs: BannerReference[];
    try { refs = await references(env, tenantId, start.items, start.anchorPath); }
    catch {
      await finish('failed', { code: 'photo_unreadable' }).catch(() => null);
      return json({ error: 'Ein Produktfoto konnte nicht geladen werden. Bitte erneut versuchen.', code: 'photo_unreadable' }, 502, 'upstream_error', 'photo_unreadable');
    }
    const text = fillBannerPrompt(prompt, String(start.menuName ?? ''), start.items.map(i => String(i.name ?? '')));

    let result;
    try {
      result = await requestBannerPhoto(cfg.config, text, refs, { clientRequestId: `banner-photo:${id}`, sleep: deps.sleep });
    } catch (error) {
      const failure = error instanceof BannerPhotoError ? error : new BannerPhotoError('openai_unavailable', 0);
      const cost = failure.usage ? await record(env, tenantId, model, failure.usage, id) : null;
      await finish('failed', { code: failure.code, requestId: failure.requestId, usage: failure.usage, cost }).catch(() => null);
      const [status, message] = OPENAI_FAILURES[failure.code];
      return json({ error: message, code: failure.code, costEur: cost }, status, 'upstream_error',
        failure.providerCode ? `${failure.code}:${failure.providerCode}` : `${failure.code}:${failure.status}`);
    }
    const cost = await record(env, tenantId, model, result.usage, id);
    const done = { requestId: result.requestId, usage: result.usage, cost };

    const check = await checkBannerCutout(result.png, spec);
    if (!check.ok) {
      await finish('rejected', { ...done, code: check.code }).catch(() => null);
      return json({ error: cutoutMessage(check.code), code: 'output_rejected', reason: check.code, costEur: cost, day: dayOf(await guard(env, tenantId)) },
        422, 'invalid_output', check.code);
    }
    const path = `${tenantId}/${id}.png`;
    const stored = await fetch(objectUrl(env, BANNER_PHOTO_BUCKET, path), { method: 'POST',
      headers: { ...serviceHeaders(env), 'content-type': 'image/png', 'x-upsert': 'false' }, body: result.png as Uint8Array<ArrayBuffer> }).catch(() => null);
    if (!stored?.ok) {
      await finish('failed', { ...done, code: 'storage_failed' }).catch(() => null);
      return json({ error: 'Das KI-Bild konnte nicht gespeichert werden. Bitte erneut versuchen.', code: 'storage_failed', costEur: cost }, 502,
        'upstream_error', `storage_failed:${stored?.status ?? 0}`);
    }
    let photo: Record<string, unknown>;
    try { photo = await finish('generated', done); }
    catch {
      await removeObjects(env, [path]);
      return json({ error: 'Das KI-Bild konnte nicht gespeichert werden. Bitte erneut versuchen.', code: 'storage_failed', costEur: cost }, 502,
        'upstream_error', 'finish_failed');
    }
    return json({ photo, costEur: cost, usageRecorded: cost !== null, day: dayOf(await guard(env, tenantId)) });
  }

  async function removeObjects(env: BannerPhotoEnv, paths: string[]) {
    if (!paths.length) return;
    await fetch(`${base(env)}/storage/v1/object/${BANNER_PHOTO_BUCKET}`, { method: 'DELETE',
      headers: { ...serviceHeaders(env), 'content-type': 'application/json' }, body: JSON.stringify({ prefixes: paths }) }).catch(() => null);
  }

  return { '/api/banner/photo/status': status, '/api/banner/photo': generate } as Record<(typeof BANNER_PHOTO_PATHS)[number], (req: Request, env: BannerPhotoEnv) => Promise<Response>>;
}
