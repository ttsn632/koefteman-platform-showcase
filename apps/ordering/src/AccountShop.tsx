import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import CustomerAccount, { type AccountTab } from './CustomerAccount';
import { SiteFooter } from './LegalViews';
import { shopConsent } from './consent';

type Tenant = { id: string; name?: string; currency: string; domain?: string | null };

// Account view owned by Root while ?account=1: load the tenant here so OrderingApp never mounts in between
// (one PageView per intended view). Pending shows a footer; missing/failed tenant leaves via onBack.
export default function AccountShop({ supabase, openCheckout = false, initialTab = null, onBack, onRedeemInCart }: {
  supabase: SupabaseClient;
  openCheckout?: boolean;
  // The section to open on, e.g. "Freunde werben" from the start page's promo card.
  initialTab?: AccountTab | null;
  onBack: () => void;
  // A full stamp card's button: back to the shop with the cart open, where the reward is redeemed.
  onRedeemInCart?: () => void;
}) {
  const [tenant, setTenant] = useState<Tenant | null>(null);

  useEffect(() => {
    let live = true;
    const host = window.location.hostname;
    void supabase.from('tenants').select('id,name,currency,domain').eq('domain', host).eq('is_active', true).maybeSingle()
      .then(({ data, error }: { data: Tenant | null; error: { message?: string } | null }) => {
        if (!live) return;
        if (data && !error) setTenant(data);
        else onBack();
      }, () => { if (live) onBack(); });
    return () => { live = false; };
  }, [supabase]);

  // The view's PageView (waits for the consent bootstrap when the shop rendered from its stored copy, main.tsx).
  useEffect(() => { if (tenant) shopConsent.track('PageView'); }, [tenant]);

  if (tenant) return <><CustomerAccount supabase={supabase} tenant={tenant} openCheckout={openCheckout} initialTab={initialTab} onBack={onBack} onRedeemInCart={onRedeemInCart}/><SiteFooter/></>;
  return <><p className="ordering-empty">Wird geladen …</p><SiteFooter/></>;
}
