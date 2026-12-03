// Kundendisplay (docs/KUNDENDISPLAY.md): the Theke's button "Kundendisplay" and its sheet. It shows a 6-digit code
// (create_customer_display_pairing_v1, 10 minutes, single use) that the customer iPad enters once on /kundendisplay,
// how many displays are paired to this Theke, and "Displays trennen" (revoke_customer_displays_v1).
import { useEffect, useState } from 'react';
import { supabase } from './main';
import { CUSTOMER_DISPLAY_PATH } from './customerDisplayModel';
import Button from './ui/Button';
import Notice from './ui/Notice';
import Sheet from './ui/Sheet';

type Props = { tenantId: string; counterKey: string; displays: number | null; refresh: () => Promise<void> };
type Pairing = { code: string; expiresAt: string };

const clock = (iso: string) => new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

export default function CustomerDisplayButton({ tenantId, counterKey, displays, refresh }: Props) {
  const db = supabase as any;
  const [open, setOpen] = useState(false);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [pairedAt, setPairedAt] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // While the sheet is open the count is asked every 3 s, so "Gekoppelt" appears as soon as the iPad took the code.
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => { void refresh(); }, 3000);
    return () => clearInterval(timer);
  }, [open, refresh]);
  useEffect(() => {
    if (pairing && pairedAt !== null && displays !== null && displays > pairedAt) { setPairing(null); setPairedAt(null); }
  }, [displays, pairing, pairedAt]);

  async function newCode() {
    setBusy(true); setError('');
    const { data, error: err } = await db.rpc('create_customer_display_pairing_v1', { p_tenant_id: tenantId, p_counter_key: counterKey, p_source: 'admin_ui' });
    setBusy(false);
    if (err || typeof data?.code !== 'string') { setError('Code konnte nicht erzeugt werden. Bitte erneut versuchen.'); return; }
    setPairing({ code: data.code, expiresAt: data.expiresAt });
    setPairedAt(typeof data.displays === 'number' ? data.displays : 0);
  }

  async function disconnect() {
    setBusy(true); setError('');
    const { error: err } = await db.rpc('revoke_customer_displays_v1', { p_tenant_id: tenantId, p_counter_key: counterKey, p_source: 'admin_ui' });
    setBusy(false);
    if (err) { setError('Trennen hat nicht geklappt. Bitte erneut versuchen.'); return; }
    setPairing(null); setPairedAt(null);
    await refresh();
  }

  function openSheet() {
    setOpen(true); setError('');
    void refresh();
    if (!pairing) void newCode();
  }

  const expired = pairing ? new Date(pairing.expiresAt).getTime() < Date.now() : false;
  const address = `${typeof window === 'undefined' ? '' : window.location.host}${CUSTOMER_DISPLAY_PATH}`;
  return <>
    <Button variant="secondary" icon="system" onClick={openSheet}>
      Kundendisplay{displays ? ` · ${displays}` : ''}
    </Button>
    <Sheet open={open} onClose={() => setOpen(false)} title="Kundendisplay" className="theke-sheet"
      footer={<>
        {!!displays && <Button variant="secondary" size="lg" busy={busy} onClick={() => void disconnect()}>Displays trennen</Button>}
        <Button variant="secondary" size="lg" disabled={busy} onClick={() => void newCode()}>Neuer Code</Button>
        <Button size="lg" onClick={() => setOpen(false)}>Fertig</Button>
      </>}>
      <p>Auf dem iPad für die Kunden <strong>{address}</strong> öffnen und diesen Code eingeben. Das Display zeigt danach
        live den Warenkorb dieser Theke – nur lesen, ohne Namen oder Telefonnummern.</p>
      {pairing && !expired && <p className="customer-display-code" aria-label={`Code ${pairing.code.split('').join(' ')}`}>
        {pairing.code}<small>gültig bis {clock(pairing.expiresAt)} Uhr · einmal verwendbar</small></p>}
      {pairing && expired && <Notice tone="warn">Der Code ist abgelaufen. „Neuer Code“ tippen.</Notice>}
      {displays !== null && <Notice tone={displays ? 'ok' : 'info'}>
        {displays ? `${displays === 1 ? 'Ein Display ist' : `${displays} Displays sind`} mit dieser Theke gekoppelt.` : 'Noch kein Display gekoppelt.'}
      </Notice>}
      {error && <Notice tone="danger">{error}</Notice>}
    </Sheet>
  </>;
}
