// The banner image from OpenAI (docs/MENU_BANNER.md "KI-Bild"): the platform switch, the one request (POST
// /v1/images/edits) and the checks of the returned image. Only the admin Worker calls this; nothing here touches the
// database. What is sent: the restaurant's own product photos (and an approved earlier image as the style anchor), the
// fixed prompt of bannerPhotoPrompt.ts with the menu name and the product names. Never prices, the logo or customer data.
//
// Switch (Worker settings, off unless set):
//   BANNER_AI_PROVIDER  "openai" with the Worker secret OPENAI_API_KEY (set by the owner with wrangler, never in a file);
//                       anything else or unset: off, no call is ever made.
//   BANNER_AI_MODEL     a var in apps/admin/wrangler.jsonc: the pinned snapshot gpt-image-2.5-sunburst-2026-09-08
//                       (default), or the documented fallback gpt-image-1.5. Any other model is refused.
// Never throws on a refusal and a refusal never carries the key.

export const BANNER_PHOTO_MODEL = 'gpt-image-2.5-sunburst-2026-09-08';
export const BANNER_PHOTO_FALLBACK_MODEL = 'gpt-image-1.5';
export const OPENAI_IMAGES_EDITS_URL = 'https://api.openai.com/v1/images/edits';
// Per model: the output size (both edges divisible by 16; 4:3 covers 16:9, 4:3 and 1:1 once anchored right-bottom) and
// the fields only that model takes. input_fidelity is documented for gpt-image-1.5 only (omitted for gpt-image-2.x).
export type BannerModelSpec = { size: string; width: number; height: number; fields: Readonly<Record<string, string>> };
export const BANNER_PHOTO_MODELS: Readonly<Record<string, BannerModelSpec>> = {
  [BANNER_PHOTO_MODEL]: { size: '1536x1152', width: 1536, height: 1152, fields: {} },
  [BANNER_PHOTO_FALLBACK_MODEL]: { size: '1536x1024', width: 1536, height: 1024, fields: { input_fidelity: 'high' } },
};
export const BANNER_PHOTO_QUALITY = 'high';
// The cost of one image shown before the click (report of 04.11.2026: about 0.25-0.35 EUR; to be confirmed by the
// first real call, the recorded cost is what counts).
export const BANNER_PHOTO_ESTIMATE_EUR = 0.3;
export const BANNER_PHOTO_TIMEOUT_MS = 120_000;
export const BANNER_PHOTO_RETRY_DELAY_MS = 5_000;
// At most 8 MB come back (the bucket's limit).
export const MAX_BANNER_PHOTO_BYTES = 8 * 1024 * 1024;

export interface BannerAiEnv {
  BANNER_AI_PROVIDER?: string;
  BANNER_AI_MODEL?: string;
  OPENAI_API_KEY?: string;
}
export type BannerAiConfig = { provider: 'openai'; apiKey: string; model: string; spec: BannerModelSpec };
export type BannerAiRefusal = 'off' | 'missing_key' | 'model_not_allowed' | 'unknown_provider';

export function bannerAiConfig(env: BannerAiEnv): { config: BannerAiConfig } | { refused: BannerAiRefusal } {
  const provider = (env.BANNER_AI_PROVIDER ?? '').trim().toLowerCase();
  if (provider === '' || provider === 'off') return { refused: 'off' };
  if (provider !== 'openai') return { refused: 'unknown_provider' };
  const apiKey = env.OPENAI_API_KEY?.trim() ?? '';
  if (!apiKey) return { refused: 'missing_key' };
  const model = env.BANNER_AI_MODEL?.trim() || BANNER_PHOTO_MODEL;
  const spec = Object.hasOwn(BANNER_PHOTO_MODELS, model) ? BANNER_PHOTO_MODELS[model] : undefined;
  if (!spec) return { refused: 'model_not_allowed' };
  return { config: { provider: 'openai', apiKey, model, spec } };
}

export type ReferenceType = 'image/png' | 'image/jpeg' | 'image/webp';
export type BannerReference = { bytes: Uint8Array; type: ReferenceType; name: string };
// The type of an image by its first bytes (never by a name or a header), or null.
export function sniffImage(bytes: Uint8Array): ReferenceType | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...bytes.subarray(8, 12)) === 'WEBP') return 'image/webp';
  return null;
}

// The multipart body of the request, in the order of the report (section 5.1): model, the references (product photos in
// the chosen order, the style anchor last), prompt, size, quality, transparent background, PNG, one image, moderation.
export function bannerEditForm(config: Pick<BannerAiConfig, 'model' | 'spec'>, prompt: string, references: readonly BannerReference[]): FormData {
  const form = new FormData();
  form.append('model', config.model);
  for (const ref of references) form.append('image[]', new Blob([ref.bytes as Uint8Array<ArrayBuffer>], { type: ref.type }), ref.name);
  form.append('prompt', prompt);
  form.append('size', config.spec.size);
  form.append('quality', BANNER_PHOTO_QUALITY);
  form.append('background', 'transparent');
  form.append('output_format', 'png');
  form.append('n', '1');
  form.append('moderation', 'auto');
  for (const [key, value] of Object.entries(config.spec.fields)) form.append(key, value);
  return form;
}

export type BannerUsage = { inputTokens: number; outputTokens: number; estimated: boolean };
// When OpenAI answers with an image but without usage, the call is recorded at this conservative estimate (report section
// 5.5: up to ~15,000 input and ~7,000 output tokens), never as free.
export const BANNER_USAGE_FALLBACK = { inputTokens: 16_000, outputTokens: 8_000 } as const;
export function bannerUsage(raw: unknown): BannerUsage | null {
  const u = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  const count = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? v as number : null);
  const input = count(u?.input_tokens), output = count(u?.output_tokens);
  return input === null || output === null ? null : { inputTokens: input, outputTokens: output, estimated: false };
}

export type BannerPhotoFailure = 'openai_moderation' | 'openai_rejected' | 'openai_auth' | 'openai_rate_limited' | 'openai_unavailable' | 'openai_invalid_response';
// A failed call. usage: the tokens OpenAI billed for it (only when it said so); status: its HTTP status (0: no answer).
export class BannerPhotoError extends Error {
  override name = 'BannerPhotoError';
  constructor(readonly code: BannerPhotoFailure, readonly status: number, readonly usage: BannerUsage | null = null,
    readonly requestId: string | null = null, readonly providerCode: string | null = null) {
    super(`banner photo: ${code} (${status})`);
  }
}

export type BannerPhotoResult = { png: Uint8Array; usage: BannerUsage; requestId: string | null; attempts: number };
type Fetch = (input: string, init: RequestInit) => Promise<Response>;
export type BannerPhotoOptions = {
  fetch?: Fetch; sleep?: (ms: number) => Promise<void>; timeoutMs?: number; retryDelayMs?: number;
  // Sent as X-Client-Request-Id on both tries (OpenAI's request id for support; the row id of menu_banner_photos).
  clientRequestId?: string;
};
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,120}$/;
const providerCode = (body: any): string | null => {
  const code = body?.error?.code ?? body?.error?.type;
  return typeof code === 'string' && /^[a-z0-9_.-]{1,60}$/i.test(code) ? code : null;
};
function base64Bytes(text: string): Uint8Array | null {
  try {
    const raw = atob(text.replace(/\s+/g, ''));
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  } catch { return null; }
}

// One image from OpenAI. 5xx, a timeout (120 s) or no answer: one more try after 5 s with the same request id; a 4xx
// (refused, moderation, key, limit) is never retried. Throws BannerPhotoError.
export async function requestBannerPhoto(config: BannerAiConfig, prompt: string, references: readonly BannerReference[],
  options: BannerPhotoOptions = {}): Promise<BannerPhotoResult> {
  const doFetch: Fetch = options.fetch ?? ((input, init) => fetch(input, init));
  const sleep = options.sleep ?? (ms => new Promise<void>(resolve => setTimeout(resolve, ms)));
  const timeoutMs = options.timeoutMs ?? BANNER_PHOTO_TIMEOUT_MS;
  const headers: Record<string, string> = { authorization: `Bearer ${config.apiKey}` };
  if (options.clientRequestId && REQUEST_ID.test(options.clientRequestId)) headers['x-client-request-id'] = options.clientRequestId;
  let last: BannerPhotoError | null = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (attempt === 2) await sleep(options.retryDelayMs ?? BANNER_PHOTO_RETRY_DELAY_MS);
    let res: Response;
    try {
      res = await doFetch(OPENAI_IMAGES_EDITS_URL, { method: 'POST', headers, body: bannerEditForm(config, prompt, references),
        signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      last = new BannerPhotoError('openai_unavailable', 0);
      continue;
    }
    const requestId = res.headers.get('x-request-id');
    const safeId = requestId && REQUEST_ID.test(requestId) ? requestId : null;
    const body: any = await res.json().catch(() => null);
    if (res.status >= 500) { last = new BannerPhotoError('openai_unavailable', res.status, bannerUsage(body?.usage), safeId, providerCode(body)); continue; }
    if (!res.ok) {
      const code = providerCode(body), usage = bannerUsage(body?.usage);
      if (res.status === 401 || res.status === 403) throw new BannerPhotoError('openai_auth', res.status, usage, safeId, code);
      if (res.status === 429) throw new BannerPhotoError('openai_rate_limited', res.status, usage, safeId, code);
      const moderation = /moderation|safety|content_policy/i.test(code ?? '');
      throw new BannerPhotoError(moderation ? 'openai_moderation' : 'openai_rejected', res.status, usage, safeId, code);
    }
    const b64 = body?.data?.[0]?.b64_json;
    const png = typeof b64 === 'string' && b64.length <= Math.ceil(MAX_BANNER_PHOTO_BYTES / 3) * 4 + 4 ? base64Bytes(b64) : null;
    const usage = bannerUsage(body?.usage) ?? { ...BANNER_USAGE_FALLBACK, estimated: true };
    if (!png || !png.length) throw new BannerPhotoError('openai_invalid_response', res.status, usage, safeId);
    return { png, usage, requestId: safeId, attempts: attempt };
  }
  throw last ?? new BannerPhotoError('openai_unavailable', 0);
}

// ---------------------------------------------------------------------------------------------
// The checks of the returned image (report section 6): before the owner sees it
// ---------------------------------------------------------------------------------------------
export type CutoutRefusal = 'not_png' | 'too_large' | 'wrong_size' | 'unsupported_png' | 'no_alpha' | 'too_empty' | 'top_left_busy';
export type CutoutCheck =
  | { ok: true; width: number; height: number; opaqueShare: number; topLeftShare: number }
  | { ok: false; code: CutoutRefusal; width?: number; height?: number; opaqueShare?: number; topLeftShare?: number };
// A pixel counts as opaque from alpha 128 of 255. At least 8 % of the image must be opaque (else it is nearly empty), at
// most 10 % of the top-left quarter (the prompt keeps it free for the text).
export const MIN_OPAQUE_SHARE = 0.08;
export const MAX_TOP_LEFT_SHARE = 0.1;

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
const paeth = (a: number, b: number, c: number) => {
  const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

// Decodes the PNG far enough to read every pixel's alpha (8- and 16-bit RGBA and grey+alpha, palette with tRNS; not
// interlaced) and checks it. The size is checked before anything is inflated.
export async function checkBannerCutout(png: Uint8Array, expected: { width: number; height: number }): Promise<CutoutCheck> {
  if (png.length > MAX_BANNER_PHOTO_BYTES) return { ok: false, code: 'too_large' };
  if (png.length < 33 || PNG_SIGNATURE.some((b, i) => png[i] !== b)) return { ok: false, code: 'not_png' };
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let width = 0, height = 0, depth = 0, colorType = -1, interlace = 0, transparency: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  for (let at = 8; at + 8 <= png.length;) {
    const length = view.getUint32(at), type = String.fromCharCode(...png.subarray(at + 4, at + 8)), data = png.subarray(at + 8, at + 8 + length);
    if (data.length !== length) return { ok: false, code: 'not_png' };
    if (type === 'IHDR') {
      width = view.getUint32(at + 8); height = view.getUint32(at + 12); depth = png[at + 16]; colorType = png[at + 17]; interlace = png[at + 20];
    } else if (type === 'tRNS') transparency = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    at += 12 + length;
  }
  if (!width || !height || !idat.length) return { ok: false, code: 'not_png' };
  if (width !== expected.width || height !== expected.height) return { ok: false, code: 'wrong_size', width, height };
  const hasAlpha = colorType === 6 || colorType === 4 || (colorType === 3 && !!transparency);
  if (!hasAlpha) return { ok: false, code: 'no_alpha', width, height };
  const channels = colorType === 6 ? 4 : colorType === 4 ? 2 : 1;
  const depthOk = colorType === 3 ? [1, 2, 4, 8].includes(depth) : depth === 8 || depth === 16;
  if (interlace !== 0 || !depthOk) return { ok: false, code: 'unsupported_png', width, height };

  let raw: Uint8Array;
  try { raw = await inflate(idat.length === 1 ? idat[0] : new Uint8Array(await new Blob(idat as Uint8Array<ArrayBuffer>[]).arrayBuffer())); }
  catch { return { ok: false, code: 'not_png', width, height }; }
  const bitsPerPixel = channels * depth, stride = Math.ceil((width * bitsPerPixel) / 8), bpp = Math.max(1, bitsPerPixel >> 3);
  if (raw.length < height * (stride + 1)) return { ok: false, code: 'not_png', width, height };

  let prev = new Uint8Array(stride), line = new Uint8Array(stride), opaque = 0, topLeft = 0;
  const halfW = Math.floor(width / 2), halfH = Math.floor(height / 2);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? line[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
      const v = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? (a + b) >> 1 : filter === 4 ? paeth(a, b, c) : -1;
      if (v < 0) return { ok: false, code: 'not_png', width, height };
      line[i] = (src[i] + v) & 0xff;
    }
    for (let x = 0; x < width; x++) {
      let alpha: number;
      if (colorType === 3) {
        const bit = x * depth, index = (line[bit >> 3] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1);
        alpha = index < transparency!.length ? transparency![index] : 255;
      } else {
        // The alpha sample is the last channel; at 16 bits its high byte decides.
        const bytes = depth >> 3, offset = (x * channels + channels - 1) * bytes;
        alpha = line[offset];
      }
      if (alpha >= 128) { opaque++; if (x < halfW && y < halfH) topLeft++; }
    }
    [prev, line] = [line, prev];
  }
  const opaqueShare = opaque / (width * height), topLeftShare = topLeft / Math.max(1, halfW * halfH);
  if (opaqueShare < MIN_OPAQUE_SHARE) return { ok: false, code: 'too_empty', width, height, opaqueShare, topLeftShare };
  if (topLeftShare > MAX_TOP_LEFT_SHARE) return { ok: false, code: 'top_left_busy', width, height, opaqueShare, topLeftShare };
  return { ok: true, width, height, opaqueShare, topLeftShare };
}
