// Marketing › Kundendisplay (docs/KUNDENDISPLAY.md, „Flyer und Werbefläche“): the flyers the customer display shows
// as a slideshow while no sale runs at the Theke. Owner 30.11.2026: "blende unsere flyer ein einfach, also aktionen
// Menüs etc. und der kunde soll auch selbst wischen können". Owners and admins upload images (portrait or landscape, as
// the iPad stands), set the order, switch each on or off and optionally limit it to days. Every change goes through the
// RPCs of flyerApi.ts (audited); there is no "Freunde werben" flyer of its own: a flyer is whatever the
// business uploads.
import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import type { Role } from './roleModel';
import { isManager } from './roleModel';
import {
  FLYER_ACCEPT, FLYER_MAX, addFlyer, dateRangeProblem, deleteFlyer, flyerOrientation, flyerStatus, flyerUrl, loadFlyers, movedIds,
  prepareFlyerImage, reorderFlyers, saveFlyer, todayIn, type Flyer, type FlyerDb,
} from './flyerApi';
import PageHeader from './ui/PageHeader';
import Panel from './ui/Panel';
import Button from './ui/Button';
import Switch from './ui/Switch';
import EmptyState from './ui/EmptyState';
import Notice from './ui/Notice';

export default function CustomerDisplayFlyers({ db, tenantId, role }: { db: FlyerDb; tenantId: string; role: Role | null }) {
  const canEdit = isManager(role);
  const [flyers, setFlyers] = useState<Flyer[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [message, setMessage] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  // What is being saved: 'upload', 'order' or a flyer's id.
  const [busy, setBusy] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const today = todayIn();

  useEffect(() => {
    let live = true;
    setFlyers(null); setLoadError('');
    loadFlyers(db, tenantId).then(list => { if (live) setFlyers(list); }, (error: Error) => { if (live) setLoadError(error.message); });
    return () => { live = false; };
  }, [db, tenantId]);

  async function run(what: string, action: () => Promise<void>, done: string) {
    setBusy(what); setMessage(null);
    try { await action(); setMessage({ tone: 'ok', text: done }); }
    catch (error) { setMessage({ tone: 'danger', text: error instanceof Error ? error.message : String(error) }); }
    finally { setBusy(null); }
  }

  async function upload(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])];
    event.target.value = '';
    if (!files.length || !flyers) return;
    await run('upload', async () => {
      let list = flyers;
      for (const file of files) {
        const image = await prepareFlyerImage(file);
        const title = file.name.replace(/\.[^.]+$/, '').slice(0, 80);
        const added = await addFlyer(db, tenantId, image, title, list);
        list = [...list, added];
        setFlyers(list);
      }
    }, files.length > 1 ? `${files.length} Flyer hochgeladen. Sie erscheinen in wenigen Minuten auf dem Display.` : 'Flyer hochgeladen. Er erscheint in wenigen Minuten auf dem Display.');
  }

  const save = (next: Flyer) => run(next.id, async () => {
    const saved = await saveFlyer(db, tenantId, next);
    setFlyers(list => list && list.map(f => (f.id === saved.id ? saved : f)));
  }, 'Gespeichert.');

  const move = (index: number, step: -1 | 1) => flyers && run('order', async () => {
    setFlyers(await reorderFlyers(db, tenantId, movedIds(flyers.map(f => f.id), index, step)));
  }, 'Reihenfolge gespeichert.');

  const remove = (id: string) => run(id, async () => {
    await deleteFlyer(db, tenantId, id);
    setConfirmDelete(null);
    setFlyers(list => list && list.filter(f => f.id !== id));
  }, 'Flyer gelöscht.');

  const shown = flyers?.filter(f => flyerStatus(f, today).shown).length ?? 0;
  return <div className="flyers-page">
    <PageHeader title="Kundendisplay" description="Flyer für das iPad an der Theke: Aktionen, Menüs, Gewinnspiel … Ohne laufenden Verkauf zeigt das Display sie nacheinander (alle 8 Sekunden); der Kunde kann selbst wischen." />
    <Panel title="Flyer" description={`Hochformat oder Querformat, so wie das iPad steht (z. B. 2048 × 1536 px quer). JPG, PNG oder WebP; große Bilder werden verkleinert. Höchstens ${FLYER_MAX} Flyer.`}
      actions={canEdit && <>
        <input ref={input} type="file" accept={FLYER_ACCEPT} multiple hidden onChange={e => void upload(e)} />
        <Button icon="upload" busy={busy === 'upload'} disabled={!flyers || busy !== null || flyers.length >= FLYER_MAX} onClick={() => input.current?.click()}>Flyer hochladen</Button>
      </>}>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
      {loadError ? <EmptyState icon="flyers" title="Die Flyer konnten nicht geladen werden.">{loadError}</EmptyState>
        : !flyers ? <EmptyState compact title="Wird geladen …" />
        : !flyers.length ? <EmptyState icon="flyers" title="Noch keine Flyer.">
            Bis dahin zeigt das Display das Logo, die Menüs aus dem Shop mit Foto und Preis und, solange es läuft, das Gewinnspiel.
          </EmptyState>
        : <>
          <p className="flyers-summary">{shown === 0
            ? 'Heute wird kein Flyer angezeigt: Das Display zeigt Logo, Menüs und (falls es läuft) das Gewinnspiel.'
            : `Heute ${shown === 1 ? 'wird 1 Flyer' : `werden ${shown} Flyer`} angezeigt, in dieser Reihenfolge.`}</p>
          <ol className="flyers-list">
            {flyers.map((f, i) => <FlyerRow key={f.id} flyer={f} src={flyerUrl(db, f.path)} today={today} canEdit={canEdit}
              busy={busy === f.id} locked={busy !== null} first={i === 0} last={i === flyers.length - 1}
              confirming={confirmDelete === f.id} onSave={next => void save(next)} onMove={step => void move(i, step)}
              onAskDelete={() => setConfirmDelete(f.id)} onCancelDelete={() => setConfirmDelete(null)} onDelete={() => void remove(f.id)} />)}
          </ol>
        </>}
    </Panel>
  </div>;
}

function FlyerRow({ flyer, src, today, canEdit, busy, locked, first, last, confirming, onSave, onMove, onAskDelete, onCancelDelete, onDelete }: {
  flyer: Flyer; src: string; today: string; canEdit: boolean; busy: boolean; locked: boolean; first: boolean; last: boolean; confirming: boolean;
  onSave: (next: Flyer) => void; onMove: (step: -1 | 1) => void; onAskDelete: () => void; onCancelDelete: () => void; onDelete: () => void;
}) {
  const [title, setTitle] = useState(flyer.title);
  const [from, setFrom] = useState(flyer.activeFrom ?? '');
  const [until, setUntil] = useState(flyer.activeUntil ?? '');
  useEffect(() => { setTitle(flyer.title); setFrom(flyer.activeFrom ?? ''); setUntil(flyer.activeUntil ?? ''); }, [flyer]);
  const status = flyerStatus(flyer, today);
  const rangeProblem = dateRangeProblem(from || null, until || null);
  const disabled = !canEdit || locked;
  const saveDates = (nextFrom: string, nextUntil: string) => {
    if (dateRangeProblem(nextFrom || null, nextUntil || null)) return;
    if ((nextFrom || null) === flyer.activeFrom && (nextUntil || null) === flyer.activeUntil) return;
    onSave({ ...flyer, activeFrom: nextFrom || null, activeUntil: nextUntil || null });
  };
  const label = flyer.title || 'Flyer';
  return <li className={`flyer-row${status.shown ? '' : ' flyer-row-off'}`} aria-busy={busy || undefined}>
    <img className={`flyer-thumb flyer-thumb-${flyer.width >= flyer.height ? 'wide' : 'tall'}`} src={src} alt="" loading="lazy" />
    <div className="flyer-fields">
      <label className="flyer-title">Titel
        <input value={title} maxLength={80} disabled={disabled} placeholder="z. B. Aktion Dezember"
          onChange={e => setTitle(e.target.value)} onBlur={() => { if (title.trim() !== flyer.title) onSave({ ...flyer, title: title.trim() }); }} />
      </label>
      <div className="flyer-dates">
        <label>Erster Tag<input type="date" value={from} disabled={disabled} aria-describedby={rangeProblem ? `${flyer.id}-range` : undefined}
          onChange={e => { setFrom(e.target.value); saveDates(e.target.value, until); }} /></label>
        <label>Letzter Tag<input type="date" value={until} disabled={disabled} aria-describedby={rangeProblem ? `${flyer.id}-range` : undefined}
          onChange={e => { setUntil(e.target.value); saveDates(from, e.target.value); }} /></label>
      </div>
      {rangeProblem && <p className="flyer-problem" id={`${flyer.id}-range`} role="alert">{rangeProblem}</p>}
      <p className="flyer-meta">
        <span className={`flyer-status${status.shown ? ' flyer-status-on' : ''}`}>{status.label}</span>
        <span>{flyerOrientation(flyer)} · {flyer.width} × {flyer.height} px</span>
      </p>
    </div>
    <div className="flyer-actions">
      <Switch label="Anzeigen" checked={flyer.isActive} disabled={disabled} onChange={e => onSave({ ...flyer, isActive: e.target.checked })} />
      <div className="flyer-order">
        <Button variant="ghost" size="sm" icon="up" aria-label={`${label} nach vorne`} disabled={disabled || first} onClick={() => onMove(-1)} />
        <Button variant="ghost" size="sm" icon="down" aria-label={`${label} nach hinten`} disabled={disabled || last} onClick={() => onMove(1)} />
      </div>
      {confirming
        ? <div className="flyer-confirm">
          <Button variant="danger" size="sm" busy={busy} disabled={!canEdit || (locked && !busy)} onClick={onDelete}>Wirklich löschen</Button>
          <Button variant="ghost" size="sm" disabled={busy} onClick={onCancelDelete}>Abbrechen</Button>
        </div>
        : <Button variant="ghost" size="sm" icon="trash" disabled={disabled} onClick={onAskDelete}>Löschen</Button>}
    </div>
  </li>;
}
