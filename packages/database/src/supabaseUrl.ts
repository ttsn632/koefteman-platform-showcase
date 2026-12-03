// The Supabase project URL without a trailing slash or "/rest/v1": the configured value may be the REST URL
// (https://<ref>.supabase.co/rest/v1/), and every client appends its own /rest/v1, /auth/v1 or /storage/v1.
export function normalizeSupabaseUrl(url: string) {
  return url.trim().replace(/\/+$/, '').replace(/\/rest\/v1$/i, '');
}
