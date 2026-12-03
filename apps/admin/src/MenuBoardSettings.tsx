// Betrieb › TV-Speisekarte (docs/TV_SPEISEKARTE.md): the TVs in the dining room that show the menu. Owner 02.12.2026: "wir
// brauchen noch ein bildschirm für den innenraum wo 30 oder 40 zoll wo unsere speisekarte zu sehen ist". Owners and
// admins pair a TV with a 6-digit code (typed on the TV, or opened as an address with the code in it), see whether it
// is online, disconnect it ("TV trennen") and choose the categories the TV leaves out. Everything here is audited.
import { useEffect, useState } from 'react';
import type { Role } from './roleModel';
import { isManager } from './roleModel';
import {
  boardAddress, boardSeenText, createMenuBoardPairing, loadMenuBoardCategories, loadMenuBoardSettings, loadMenuBoards, revokeMenuBoard,
  saveMenuBoardSettings, type MenuBoard, type MenuBoardCategory, type MenuBoardDb, type MenuBoardPairing,
} from './menuBoardAdminApi';
import PageHeader from './ui/PageHeader';
import Panel from './ui/Panel';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import Notice from './ui/Notice';
import Switch from './ui/Switch';

export default function MenuBoardSettings({ db, tenantId, role }: { db: MenuBoardDb; tenantId: string; role: Role | null }) {
  const canEdit = isManager(role);
  const [boards, setBoards] = useState<MenuBoard[] | null>(null);
  const [categories, setCategories] = useState<MenuBoardCategory[] | null>(null);
  const [hidden, setHidden] = useState<string[]>([]);
  const [savedHidden, setSavedHidden] = useState<string[]>([]);
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [name, setName] = useState('TV Innenraum');
  const [pairing, setPairing] = useState<MenuBoardPairing | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);

  const reload = () => loadMenuBoards(db, tenantId).then(setBoards, (error: Error) => setLoadError(error.message));
  useEffect(() => {
    if (!canEdit) return;
    let live = true;
    setBoards(null); setCategories(null); setLoadError('');
    Promise.all([loadMenuBoards(db, tenantId), loadMenuBoardSettings(db, tenantId), loadMenuBoardCategories(db, tenantId)]).then(
      ([list, settings, cats]) => {
        if (!live) return;
        setBoards(list); setCategories(cats); setHidden(settings.hiddenCategoryIds); setSavedHidden(settings.hiddenCategoryIds);
      },
      (error: Error) => { if (live) setLoadError(error.message); });
    return () => { live = false; };
  }, [db, tenantId, canEdit]);
  // While a code is open, the list is read again every 5 seconds, so the TV appears as soon as it took the code.
  useEffect(() => {
    if (!pairing) return;
    const timer = setInterval(() => { void reload(); }, 5000);
    return () => clearInterval(timer);
  }, [pairing]); // eslint-disable-line react-hooks/exhaustive-deps

  async function run(what: string, action: () => Promise<void>, done: string) {
    setBusy(what); setMessage(null);
    try { await action(); setMessage({ tone: 'ok', text: done }); }
    catch (error) { setMessage({ tone: 'danger', text: error instanceof Error ? error.message : String(error) }); }
    finally { setBusy(null); }
  }

  const host = typeof window === 'undefined' ? '' : window.location.host;
  const pair = () => run('pair', async () => { setPairing(await createMenuBoardPairing(db, tenantId, name)); }, 'Code erzeugt. Er gilt 10 Minuten.');
  const revoke = (b: MenuBoard) => run(b.id, async () => { await revokeMenuBoard(db, tenantId, b.id); setConfirmRevoke(null); await reload(); },
    `„${b.name}“ getrennt. Der TV zeigt wieder die Kopplung.`);
  const dirty = JSON.stringify([...hidden].sort()) !== JSON.stringify([...savedHidden].sort());
  const save = () => run('settings', async () => {
    const saved = await saveMenuBoardSettings(db, tenantId, { hiddenCategoryIds: hidden });
    setHidden(saved.hiddenCategoryIds); setSavedHidden(saved.hiddenCategoryIds);
  }, 'Gespeichert. Die TVs zeigen es innerhalb einer Minute.');
  const toggle = (id: string, show: boolean) => setHidden(h => (show ? h.filter(x => x !== id) : [...h.filter(x => x !== id), id]));

  if (!canEdit) {
    return <div className="kiosk-page">
      <PageHeader title="TV-Speisekarte" />
      <Notice tone="info">TV-Speisekarten verwalten nur Inhaber und Admins.</Notice>
    </div>;
  }

  return <div className="kiosk-page">
    <PageHeader title="TV-Speisekarte" description="Die Speisekarte auf dem Fernseher im Gastraum: alle Produkte, die gerade verkauft werden, mit Bild und Preis auf einem Bildschirm – die Menüs mit Banner, die Speisen nach Kategorie, die Getränke. Preise, Ausverkauft und neue Produkte aus dem Sortiment erscheinen nach spätestens 20 Sekunden. Keine Kundendaten." />
    {message && <Notice tone={message.tone}>{message.text}</Notice>}

    <Panel title="TV koppeln" description={`Am Fernseher (Browser des Smart-TV oder Fire TV Stick) ${boardAddress(host)} öffnen und den Code mit der Fernbedienung eingeben – oder gleich die Adresse mit Code unten öffnen. Der Code gilt 10 Minuten und nur einmal.`}>
      <div className="kiosk-pair-row">
        <label className="field"><span className="field-label">Name des TVs</span>
          <input value={name} maxLength={60} onChange={e => setName(e.target.value)} placeholder="z. B. TV Innenraum" /></label>
        <Button busy={busy === 'pair'} disabled={!name.trim()} onClick={() => void pair()}>Code erzeugen</Button>
      </div>
      {pairing && <p className="kiosk-code" aria-live="polite"><strong>{pairing.code}</strong>
        <span>für „{pairing.name}“ · gültig bis {new Date(pairing.expiresAt).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}</span>
        <span>Oder am TV öffnen: <strong className="menu-board-address">{boardAddress(host, pairing.code)}</strong></span></p>}
    </Panel>

    <Panel title="Gekoppelte TVs" description="Ein TV ist online, wenn er sich in den letzten 3 Minuten gemeldet hat. Ohne Netz zeigt er weiter den letzten Stand.">
      {loadError && <Notice tone="danger">{loadError}</Notice>}
      {!boards && !loadError && <p className="muted">Lädt …</p>}
      {boards?.length === 0 && <EmptyState title="Noch kein TV">Oben einen Code erzeugen und am TV eingeben.</EmptyState>}
      {boards && boards.length > 0 && <ul className="kiosk-list">
        {boards.map(b => <li key={b.id} className="kiosk-row">
          <div className="kiosk-row-head">
            <strong>{b.name}</strong>
            <span className={`kiosk-state${b.online ? ' on' : ''}`}>{boardSeenText(b)}</span>
          </div>
          {confirmRevoke === b.id ? <div className="kiosk-actions">
            <span>„{b.name}“ trennen? Der TV zeigt danach keine Speisekarte mehr, bis er neu gekoppelt ist.</span>
            <Button variant="danger" busy={busy === b.id} onClick={() => void revoke(b)}>TV trennen</Button>
            <Button variant="ghost" onClick={() => setConfirmRevoke(null)}>Abbrechen</Button>
          </div> : <div className="kiosk-actions">
            <Button variant="danger" onClick={() => setConfirmRevoke(b.id)}>TV trennen</Button>
          </div>}
        </li>)}
      </ul>}
    </Panel>

    <Panel title="Auf dem TV zeigen" description="Welche Kategorien der TV zeigt (z. B. Extras oder Soßen weglassen, wenn es eng wird). Ausverkaufte, archivierte und „Bald verfügbar“-Produkte zeigt er nie.">
      {categories?.length === 0 && <p className="muted">Noch keine Kategorien im Sortiment.</p>}
      {categories && categories.length > 0 && <div className="menu-board-categories">
        {categories.map(c => <Switch key={c.id} label={c.name} checked={!hidden.includes(c.id)} onChange={e => toggle(c.id, e.target.checked)} />)}
      </div>}
      {categories && categories.length > 0 && <div className="kiosk-actions">
        <Button busy={busy === 'settings'} disabled={!dirty} onClick={() => void save()}>Speichern</Button>
      </div>}
    </Panel>
  </div>;
}
