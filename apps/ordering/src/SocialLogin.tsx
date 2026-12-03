import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react';
import { legalPage } from './legal';
import { SOCIAL_LABELS, SOCIAL_TEXTS, socialPrivacyNote, socialRedirectUrl, startSocialSignIn, type SocialProvider, type SocialStart } from './socialSignIn';

// What the shop knows about social sign-in: the providers on offer (switched on and enabled in Supabase), the page's
// origin, and which view the customer just came back to from Google or Apple without being signed in.
export type SocialLoginSettings = { providers: SocialProvider[]; pageOrigin: string; failedReturn: SocialStart | null; clearFailedReturn: () => void };
export const SocialLoginContext = createContext<SocialLoginSettings>({ providers: [], pageOrigin: '', failedReturn: null, clearFailedReturn: () => {} });

// The failed return belongs to the view the customer came back to: it lasts until that view has shown it, or until
// the customer is signed in. Other views, and views opened later, start as usual.
export function SocialLoginProvider({ providers, pageOrigin, failedReturn: cameBackFailed, signedIn, children }: { providers: SocialProvider[]; pageOrigin: string; failedReturn: SocialStart | null; signedIn: boolean; children: ReactNode }) {
  const [failedReturn, setFailedReturn] = useState(cameBackFailed);
  const clearFailedReturn = useCallback(() => setFailedReturn(null), []);
  useEffect(() => { if (signedIn) clearFailedReturn(); }, [signedIn, clearFailedReturn]);
  const value = useMemo(() => ({ providers, pageOrigin, failedReturn, clearFailedReturn }), [providers, pageOrigin, failedReturn, clearFailedReturn]);
  return <SocialLoginContext.Provider value={value}>{children}</SocialLoginContext.Provider>;
}

// Whether this view (where a sign-in from here would start) is the one the customer came back to from a failed
// Google or Apple sign-in.
export function useSocialReturnFailed(start: SocialStart): boolean {
  const { failedReturn, clearFailedReturn } = useContext(SocialLoginContext);
  const [failed] = useState(failedReturn === start);
  useEffect(() => { if (failed) clearFailedReturn(); }, [failed, clearFailedReturn]);
  return failed;
}

const LOGOS: Record<SocialProvider, ReactElement> = {
  google: <svg className="social-logo" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>,
  apple: <svg className="social-logo" viewBox="0 0 814 1000" aria-hidden="true"><path fill="currentColor" d="M788.1 340.9c-5.8 4.5-108.2 62.2-108.2 190.5 0 148.4 130.3 200.9 134.2 202.2-.6 3.2-20.7 71.9-68.7 141.9-42.8 61.6-87.5 123.1-155.5 123.1s-85.5-39.5-164-39.5c-76.5 0-103.7 40.8-165.9 40.8s-105.6-57-155.5-127C46.7 790.7 0 663 0 541.8c0-194.4 126.4-297.5 250.8-297.5 66.1 0 121.2 43.4 162.7 43.4 39.5 0 101.1-46 176.3-46 28.5 0 130.9 2.6 198.3 99.2zm-234-181.5c31.1-36.9 53.1-88.1 53.1-139.3 0-7.1-.6-14.3-1.9-20.1-50.6 1.9-110.8 33.7-147.1 75.8-28.5 32.4-55.1 83.6-55.1 135.5 0 7.8 1.3 15.6 1.9 18.1 3.2.6 8.4 1.3 13.6 1.3 45.4 0 102.5-30.4 135.5-71.3z"/></svg>,
};

// "Mit Google fortfahren" / "Mit Apple fortfahren" above the e-mail login and registration. Renders nothing while no
// provider is on offer or this page is not the restaurant's shop domain, so the e-mail form looks as before.
export function SocialLoginButtons({ supabase, tenantDomain, start }: { supabase: any; tenantDomain: string | null | undefined; start: SocialStart }) {
  const { providers, pageOrigin } = useContext(SocialLoginContext);
  const returnFailed = useSocialReturnFailed(start);
  const [pending, setPending] = useState<SocialProvider | null>(null);
  const [message, setMessage] = useState<string>(returnFailed ? SOCIAL_TEXTS.failed : '');
  const redirectTo = socialRedirectUrl(pageOrigin, tenantDomain, start);
  useEffect(() => { if (providers.length && !redirectTo) console.warn('Anmeldung mit Google/Apple ausgeblendet: Diese Seite läuft nicht auf der Domain des Restaurants (tenants.domain).'); }, [providers.length, redirectTo]);
  if (!providers.length || !redirectTo) return null;
  async function signIn(provider: SocialProvider) {
    setPending(provider); setMessage('');
    const problem = await startSocialSignIn(supabase.auth, provider, redirectTo!);
    // Without a problem the browser is on its way to Google or Apple; the buttons stay disabled until it leaves.
    if (problem) { setMessage(problem); setPending(null); }
  }
  return <div className="social-login">
    {providers.map(provider => <button key={provider} type="button" className={`social-button social-${provider}`} disabled={pending !== null} onClick={() => void signIn(provider)}>{LOGOS[provider]}<span>{SOCIAL_LABELS[provider]}</span></button>)}
    {message && <p className="form-message" role="alert">{message}</p>}
    <p className="social-note">{socialPrivacyNote(providers)} Mehr dazu in der <a href={legalPage('datenschutz').path} target="_blank" rel="noopener noreferrer">Datenschutzerklärung</a>.</p>
    <p className="social-divider"><span>{SOCIAL_TEXTS.divider}</span></p>
  </div>;
}
