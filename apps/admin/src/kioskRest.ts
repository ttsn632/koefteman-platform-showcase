// The kiosk's Supabase access (docs/KIOSK.md): the public anon key only, no session, no supabase-js. A minimal stand-in
// for the parts of the Supabase client the Theke's catalogue code uses (thekeCatalog.ts fetchThekeCatalog and
// thekeImageSrc): table reads with select/eq/order, RPCs, and public Storage URLs. Reads only what the shop reads
// (row level security of anon); the kiosk's own RPCs take its token.
import { normalizeSupabaseUrl } from '@koefteman/database/supabase-url';

export type RestConfig = { supabaseUrl: string; anonKey: string };
type Result = { data: any; error: { message?: string; code?: string; hint?: string } | null };
type Transform = { width: number; height: number; resize: 'cover'; quality: number };

async function answer(res: Response): Promise<Result> {
  const body = await res.json().catch(() => null);
  if (res.ok) return { data: body, error: null };
  const e = (body && typeof body === 'object' ? body : {}) as { message?: unknown; code?: unknown; hint?: unknown };
  return { data: null, error: {
    message: typeof e.message === 'string' ? e.message : `HTTP ${res.status}`,
    code: typeof e.code === 'string' ? e.code : undefined,
    hint: typeof e.hint === 'string' ? e.hint : undefined,
  } };
}

export function kioskRest(config: RestConfig) {
  const base = normalizeSupabaseUrl(config.supabaseUrl);
  const headers = { apikey: config.anonKey, 'content-type': 'application/json' };
  const request = (path: string, init?: RequestInit) =>
    fetch(`${base}${path}`, { ...init, headers, cache: 'no-store' }).then(answer, (e: unknown): Result => ({ data: null, error: { message: String(e) } }));

  function from(table: string) {
    const params = new URLSearchParams();
    const order: string[] = [];
    const query = {
      select(columns: string) { params.set('select', columns.replace(/\s+/g, '')); return query; },
      eq(column: string, value: unknown) { params.append(column, `eq.${String(value)}`); return query; },
      order(column: string) { order.push(column); return query; },
      then<T>(resolve: (r: Result) => T, reject?: (e: unknown) => T) {
        if (order.length) params.set('order', order.join(','));
        return request(`/rest/v1/${encodeURIComponent(table)}?${params.toString()}`).then(resolve, reject);
      },
    };
    return query;
  }

  const rpc = (name: string, args: Record<string, unknown>) =>
    request(`/rest/v1/rpc/${encodeURIComponent(name)}`, { method: 'POST', body: JSON.stringify(args) });

  // Public objects (product photos, menu banners), as supabase-js builds the URLs.
  const storage = {
    from(bucket: string) {
      return {
        getPublicUrl(path: string, options?: { transform?: Transform }) {
          const object = `${encodeURIComponent(bucket)}/${path.split('/').map(encodeURIComponent).join('/')}`;
          const t = options?.transform;
          const publicUrl = t
            ? `${base}/storage/v1/render/image/public/${object}?width=${t.width}&height=${t.height}&resize=${t.resize}&quality=${t.quality}`
            : `${base}/storage/v1/object/public/${object}`;
          return { data: { publicUrl } };
        },
      };
    },
  };

  return { from, rpc, storage, base };
}
export type KioskRest = ReturnType<typeof kioskRest>;
