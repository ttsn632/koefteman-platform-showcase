import { useCallback, useEffect, useRef, useState } from 'react';
import { demoBanner, loadDemoMode, setDemoMode, type DemoMode } from './demoModeModel';
import Icon from './ui/Icon';

// The Vorführ-Modus of the restaurant for the signed-in person (docs/VORFUEHRMODUS.md), kept current on every screen:
// realtime on tenant_demo_mode, a poll every 15 s, a refresh on focus and the change another tab of this browser
// broadcasts. The boards need nothing from here: list_orders_v1 masks by itself and they read it every 3 s.
const POLL_MS = 15_000;

export type DemoModeState = {
  mode: DemoMode | null;
  saving: boolean;
  error: string;
  set: (enabled: boolean) => Promise<void>;
};

export function useDemoMode(db: any, tenantId: string | null): DemoModeState {
  const [mode, setMode] = useState<DemoMode | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const seq = useRef(0);
  const reload = useRef<() => void>(() => {});

  useEffect(() => {
    setMode(null); setError('');
    if (!db || !tenantId) return;
    let live = true;
    const load = async () => {
      const n = ++seq.current;
      const next = await loadDemoMode(db, tenantId).catch(() => null);
      if (live && n === seq.current && next) setMode(next);
    };
    reload.current = () => void load();
    void load();
    const channel = db.channel?.(`demo-mode-${tenantId}`)
      ?.on('postgres_changes', { event: '*', schema: 'public', table: 'tenant_demo_mode', filter: `tenant_id=eq.${tenantId}` }, () => void load())
      ?.subscribe();
    const poll = window.setInterval(() => void load(), POLL_MS);
    const sync = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(`koefteman-demo-mode-${tenantId}`) : null;
    if (sync) sync.onmessage = () => void load();
    const onFocus = () => void load();
    window.addEventListener('focus', onFocus);
    return () => {
      live = false; reload.current = () => {};
      window.clearInterval(poll); window.removeEventListener('focus', onFocus); sync?.close();
      if (channel) void db.removeChannel?.(channel);
    };
  }, [db, tenantId]);

  const set = useCallback(async (enabled: boolean) => {
    if (!db || !tenantId) return;
    setSaving(true); setError('');
    const result = await setDemoMode(db, tenantId, enabled).catch(() => ({ mode: null, error: 'Keine Verbindung. Bitte erneut versuchen.' }));
    if (result.error) setError(result.error);
    if (result.mode) { seq.current++; setMode(result.mode); }
    // Other tabs learn of the switch, and every board reads its orders again at once (useLiveOrders listens on the orders
    // channel); without BroadcastChannel the polls follow.
    for (const [name, message] of [[`koefteman-demo-mode-${tenantId}`, 'changed'], [`koefteman-orders-${tenantId}`, 'demo-mode']]) {
      try { const c = new BroadcastChannel(name); c.postMessage(message); c.close(); } catch { /* the polls follow */ }
    }
    reload.current();
    setSaving(false);
  }, [db, tenantId]);

  return { mode, saving, error, set };
}

// The chip in the top bar while customer data is masked (stays in view while the page scrolls).
export function DemoModeChip({ mode, seller = false }: { mode: DemoMode | null; seller?: boolean }) {
  if (!demoBanner(mode, seller)) return null;
  return <span className="demo-chip" title={demoBanner(mode, seller) ?? undefined}><Icon name="hidden" size={14} />{seller ? 'Nur ansehen' : 'Vorführ-Modus'}</span>;
}

// The strip above every page while customer data is masked: the switch is on, or the caller is a seller.
export function DemoModeBanner({ mode, seller = false }: { mode: DemoMode | null; seller?: boolean }) {
  const text = demoBanner(mode, seller);
  if (!text) return null;
  return <div className="demo-banner" role="status" data-testid="demo-banner">
    <Icon name="hidden" size={16} /><strong>{seller ? 'Verkäufer' : 'Vorführ-Modus'}</strong><span>{text}</span>
  </div>;
}
