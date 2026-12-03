import { readRecoveryReturn, type RecoveryReturn } from '@koefteman/database/password-recovery';
import { readSocialReturn, type SocialReturn } from './socialSignIn';

type UrlParts = { pathname: string; search: string; hash: string };

// How the shop was opened from an auth e-mail or a social sign-in, read once at boot before the Supabase client
// consumes the URL.
// recovery: a password recovery link (/passwort-neu, or the Site URL fallback); the shop shows the new-password page.
// social: back from Google or Apple (?auth_return=); the shop reopens the account page or the checkout it started from.
// resumesCheckout: any other auth return (e.g. a confirmed sign-up); once signed in, the shop continues to the checkout.
export function readAuthReturn(location: UrlParts): { recovery: RecoveryReturn | null; social: SocialReturn | null; resumesCheckout: boolean } {
  const recovery = readRecoveryReturn(location);
  const social = recovery ? null : readSocialReturn(location);
  const query = new URLSearchParams(location.search);
  const fragment = new URLSearchParams(location.hash.replace(/^#/, ''));
  const authReturn = Boolean(query.get('code') || query.get('token_hash') || query.get('type')
    || fragment.get('access_token') || fragment.get('refresh_token') || fragment.get('type'));
  return { recovery, social, resumesCheckout: authReturn && !recovery && !social };
}
