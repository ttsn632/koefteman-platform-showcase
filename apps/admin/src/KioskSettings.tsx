// Betrieb › Kiosk (docs/KIOSK.md): the self-service kiosks of the business. Owner 30.11.2026: the Windows tablet becomes
// a kiosk where the customer orders by themselves and pays by card on the kiosk's own (second) SumUp Solo. Owners and
// admins pair a kiosk with a 6-digit code, pair a SumUp Solo to each kiosk (several Solos per business, one per kiosk;
// the Theke keeps its own Solo under Integrationen) and disconnect a kiosk ("Kiosk trennen"). Everything here is audited.
import { useEffect, useState } from 'react';
import type { Role } from './roleModel';
import { isManager } from './roleModel';
import {
  createKioskPairing, isSoloCode, lastSeenText, loadKiosks, normalizeSoloCode, pairKioskSolo, revokeKiosk, unpairKioskSolo,
  type Kiosk, type KioskDb, type KioskPairing,
} from './kioskAdminApi';
import { KIOSK_PATH } from './kioskModel';
import PageHeader from './ui/PageHeader';
import Panel from './ui/Panel';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import Notice from './ui/Notice';

export default function KioskSettings({ db, tenantId, role }: { db: KioskDb; tenantId: string; role: Role | null }) {
  const canEdit = isManager(role);
  const [kiosks, setKiosks] = useState<Kiosk[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [name, setName] = useState('Kiosk');
  const [pairing, setPairing] = useState<KioskPairing | null>(null);
  const [soloFor, setSoloFor] = useState<string | null>(null);
  const [soloCode, setSoloCode] = useState('');
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);

  const reload = () => loadKiosks(db, tenantId).then(setKiosks, (error: Error) => setLoadError(error.message));
  useEffect(() => {
    let live = true;
    setKiosks(null); setLoadError('');
    loadKiosks(db, tenantId).then(list => { if (live) setKiosks(list); }, (error: Error) => { if (live) setLoadError(error.message); });
    return () => { live = false; };
  }, [db, tenantId]);

  async function run(what: string, action: () => Promise<void>, done: string) {
    setBusy(what); setMessage(null);
    try { await action(); setMessage({ tone: 'ok', text: done }); }
    catch (error) { setMessage({ tone: 'danger', text: error instanceof Error ? error.message : String(error) }); }
    finally { setBusy(null); }
  }

  const address = `${typeof window === 'undefined' ? '' : window.location.host.replace(/^admin\./, 'kueche.')}${KIOSK_PATH}`;
  const pair = () => run('pair', async () => { setPairing(await createKioskPairing(db, tenantId, name)); }, 'Code erzeugt. Er gilt 10 Minuten.');
  const pairSolo = (k: Kiosk) => run(k.id, async () => {
    await pairKioskSolo(db, tenantId, k.id, soloCode);
    setSoloFor(null); setSoloCode('');
    await reload();
  }, `Solo mit „${k.name}“ gekoppelt. Der Kiosk nimmt jetzt Karten.`);
  const unpairSolo = (k: Kiosk) => run(k.id, async () => { await unpairKioskSolo(db, tenantId, k.id); await reload(); },
    `Solo von „${k.name}“ entkoppelt. Der Kiosk bietet nur noch „An der Kasse bezahlen“.`);
  const revoke = (k: Kiosk) => run(k.id, async () => {
    // A Solo of this kiosk is unpaired at SumUp first, so it can serve another kiosk or the Theke later.
    if (k.readerId) await unpairKioskSolo(db, tenantId, k.id).catch(() => null);
    await revokeKiosk(db, tenantId, k.id);
    setConfirmRevoke(null);
    await reload();
  }, `„${k.name}“ getrennt. Das Tablet fragt wieder nach einem Code.`);

  if (!canEdit) {
    return <div className="kiosk-page">
      <PageHeader title="Kiosk" />
      <Notice tone="info">Kiosks verwalten nur Inhaber und Admins.</Notice>
    </div>;
  }

  return <div className="kiosk-page">
    <PageHeader title="Kiosk" description="Selbstbedienung am Tablet: Kunden bestellen selbst (wie im Shop, mit Zutaten und Soße) und zahlen mit Karte am eigenen SumUp Solo des Kiosks oder an der Kasse. Bezahlte Bestellungen gehen sofort in die Küche und an die Kasse (HelloCash); der Bon kommt als QR-Code." />
    {message && <Notice tone={message.tone}>{message.text}</Notice>}

    <Panel title="Kiosk koppeln" description={`Auf dem Tablet ${address} öffnen (Vollbild oder Chrome im Kiosk-Modus) und den Code eingeben. Der Code gilt 10 Minuten und nur einmal.`}>
      <div className="kiosk-pair-row">
        <label className="field"><span className="field-label">Name des Kiosks</span>
          <input value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder="z. B. Kiosk Eingang" /></label>
        <Button busy={busy === 'pair'} disabled={!name.trim()} onClick={() => void pair()}>Code erzeugen</Button>
      </div>
      {pairing && <p className="kiosk-code" aria-live="polite"><strong>{pairing.code}</strong>
        <span>für „{pairing.name}“ · gültig bis {new Date(pairing.expiresAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}</span></p>}
    </Panel>

    <Panel title="Gekoppelte Kiosks" description="Jeder Kiosk hat sein eigenes Solo (mehrere Solos pro Betrieb möglich). Ohne Solo bietet der Kiosk nur „An der Kasse bezahlen“: die Bestellung wartet an der Theke und geht erst nach dem Kassieren in die Küche.">
      {loadError && <Notice tone="danger">{loadError}</Notice>}
      {!kiosks && !loadError && <p className="muted">Lädt …</p>}
      {kiosks?.length === 0 && <EmptyState title="Noch kein Kiosk">Oben einen Code erzeugen und auf dem Tablet eingeben.</EmptyState>}
      {kiosks && kiosks.length > 0 && <ul className="kiosk-list">
        {kiosks.map(k => <li key={k.id} className="kiosk-row">
          <div className="kiosk-row-head">
            <strong>{k.name}</strong>
            <span className={`kiosk-state${k.online ? ' on' : ''}`}>{lastSeenText(k)}</span>
          </div>
          <p className="kiosk-solo">{k.readerId
            ? `Solo${k.readerName ? ` · ${k.readerName}` : ''}${k.cardReady ? ' · Kartenzahlung bereit' : ' · SumUp unter Integrationen prüfen'}`
            : 'Kein Solo: nur „An der Kasse bezahlen“'}</p>
          {soloFor === k.id && <div className="kiosk-pair-row">
            <label className="field"><span className="field-label">Pairing-Code vom Solo</span>
              <input value={soloCode} onChange={e => setSoloCode(normalizeSoloCode(e.target.value))} placeholder="8–9 Zeichen" autoFocus /></label>
            <Button busy={busy === k.id} disabled={!isSoloCode(soloCode)} onClick={() => void pairSolo(k)}>Koppeln</Button>
            <Button variant="ghost" onClick={() => { setSoloFor(null); setSoloCode(''); }}>Abbrechen</Button>
          </div>}
          {soloFor === k.id && <p className="muted kiosk-hint">Am Solo: oberes Menü → Verbindungen → API → Verbinden. Der Code gilt 5 Minuten. Das Solo der Theke bleibt, wie es ist.</p>}
          {confirmRevoke === k.id ? <div className="kiosk-actions">
            <span>„{k.name}“ trennen? Das Tablet kann danach nichts mehr bestellen{k.readerId ? ', sein Solo wird entkoppelt' : ''}.</span>
            <Button variant="danger" busy={busy === k.id} onClick={() => void revoke(k)}>Kiosk trennen</Button>
            <Button variant="ghost" onClick={() => setConfirmRevoke(null)}>Abbrechen</Button>
          </div> : <div className="kiosk-actions">
            {!k.readerId && soloFor !== k.id && <Button variant="secondary" onClick={() => { setSoloFor(k.id); setSoloCode(''); }}>Solo koppeln</Button>}
            {k.readerId && <Button variant="secondary" busy={busy === k.id} onClick={() => void unpairSolo(k)}>Solo entkoppeln</Button>}
            <Button variant="danger" onClick={() => setConfirmRevoke(k.id)}>Kiosk trennen</Button>
          </div>}
        </li>)}
      </ul>}
    </Panel>
  </div>;
}
