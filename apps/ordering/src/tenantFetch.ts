// A build for one restaurant (VITE_TENANT_SLUG, .env.production) asks for its tenant by slug instead of by the page's
// host: the shop's lookup `tenants?domain=…` is rewritten to `tenants?slug=eq.<slug>`. Used by the shop (main.tsx) and
// by the raffle's own light entry (gewinnspielMain.tsx).
export const tenantSlug = import.meta.env.VITE_TENANT_SLUG?.trim();
export const tenantAwareFetch: typeof fetch = async (input, init) => {
  const sourceUrl = typeof input === 'string' || input instanceof URL ? input.toString() : input.url;
  const requestUrl = new URL(sourceUrl);
  if (tenantSlug && requestUrl.pathname.endsWith('/rest/v1/tenants') && requestUrl.searchParams.has('domain')) {
    requestUrl.searchParams.delete('domain');
    requestUrl.searchParams.set('slug', `eq.${tenantSlug}`);
  }
  if (input instanceof Request) return fetch(new Request(requestUrl.toString(), input), init);
  return fetch(requestUrl.toString(), init);
};
