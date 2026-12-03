import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import Field from './ui/Field';
import KeyFigure from './ui/KeyFigure';
import Notice from './ui/Notice';
import Sheet from './ui/Sheet';
import StatusBadge from './ui/StatusBadge';
import {
  RAFFLE_ENTRY_LABELS, addRaffleOnsite, berlinToday, day, loadRaffle, onsiteMeta, onsiteProblem, raffleCsv, raffleLotList, setGuardianOnsite, setRaffleExcluded,
  setLotProducts, setStampProducts, sourceLabel, type GuardianOnsite, type RaffleEntry, type RaffleOverview, type StampProduct,
} from './raffleModel';

type Db = any;
const TONES = { active: 'ok', awaiting_guardian: 'warn', awaiting_adult: 'warn', excluded: 'neutral' } as const;

// The parent's consent given in person at the food truck (owner, 16.11.2026): the parent signs the paper form there;
// an owner or admin enters the date and the parent's name here. Only the consent itself is stored (date, name, who
// recorded it); the signed form is the proof. Under 18 the lots count in the draw only with this note.
export function GuardianOnsiteForm({ db, tenantId, entry, onChange }:
  { db: Db; tenantId: string; entry: Pick<RaffleEntry, 'customerId' | 'underEighteen' | 'guardianOnsite' | 'status'>; onChange: (onsite: GuardianOnsite | null) => void }) {
  const today = berlinToday();
  const [name, setName] = useState(''); const [on, setOn] = useState(today);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  if (!entry.underEighteen) return <p className="raffle-onsite-note">{entry.status === 'awaiting_adult'
    ? 'Angemeldet über /schueler: Die Lose zählen, sobald die Person im Kundenkonto oder auf koefteman.de/gewinnspiel bestätigt, mindestens 18 zu sein.'
    : 'Ab 18: keine Zustimmung der Eltern nötig.'}</p>;
  async function save(consent: boolean, event?: FormEvent) {
    event?.preventDefault();
    if (consent) { const problem = onsiteProblem(name, on, today); if (problem) { setError(problem); return; } }
    setBusy(true); setError('');
    try { onChange(await setGuardianOnsite(db, tenantId, entry.customerId, consent, name, on)); if (consent) setName(''); }
    catch (e) { setError(e instanceof Error ? e.message : 'Das hat nicht geklappt.'); }
    finally { setBusy(false); }
  }
  if (entry.guardianOnsite) return <div className="raffle-onsite">
    <p><StatusBadge tone="ok">Eltern-Zustimmung vor Ort</StatusBadge> {onsiteMeta(entry.guardianOnsite)}</p>
    <Button variant="secondary" size="sm" disabled={busy} onClick={() => void save(false)}>Zustimmung zurücknehmen</Button>
    {error && <Notice tone="danger">{error}</Notice>}
  </div>;
  return <form className="raffle-onsite" onSubmit={e => void save(true, e)} noValidate>
    <p><StatusBadge tone="warn">Wartet auf Eltern vor Ort</StatusBadge> Unter 18: Die Lose zählen erst, wenn ein Elternteil am Wagen die Einverständniserklärung unterschrieben hat.</p>
    <div className="raffle-onsite-fields">
      <Field label="Name des Elternteils">{id => <input id={id} value={name} maxLength={120} autoComplete="off" onChange={e => setName(e.target.value)} disabled={busy}/>}</Field>
      <Field label="Unterschrieben am">{id => <input id={id} type="date" value={on} max={today} onChange={e => setOn(e.target.value)} disabled={busy}/>}</Field>
    </div>
    <Button type="submit" size="sm" disabled={busy}>Eltern-Zustimmung vor Ort erteilt</Button>
    {error && <Notice tone="danger">{error}</Notice>}
  </form>;
}

// Excludes an entry from the raffle or takes that back (audited); the entry and its number stay. For an account without
// an entry the same action records the objection (no automatic entry) or takes it back.
export function ExcludeButton({ db, tenantId, customerId, excluded, onChange }: { db: Db; tenantId: string; customerId: string; excluded: boolean; onChange: () => void }) {
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  async function toggle() {
    setBusy(true); setError('');
    try { await setRaffleExcluded(db, tenantId, customerId, !excluded); onChange(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Das hat nicht geklappt.'); }
    finally { setBusy(false); }
  }
  return <div className="raffle-exclude">
    <Button variant="secondary" size="sm" disabled={busy} onClick={() => void toggle()}>{excluded ? 'Wieder zum Gewinnspiel zulassen' : 'Vom Gewinnspiel ausschließen'}</Button>
    {error && <Notice tone="danger">{error}</Notice>}
  </div>;
}

// "Am Wagen eintragen" (owner, 16.11.2026): a 14-17-year-old came to the food truck with a parent, who signed the
// consent form. Creates the entry and the in-person consent in one step; the account must be active.
export function OnsiteAddForm({ db, tenantId, customerId, onAdded }: { db: Db; tenantId: string; customerId: string; onAdded: () => void }) {
  const today = berlinToday();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(''); const [on, setOn] = useState(today);
  const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  async function save(event: FormEvent) {
    event.preventDefault();
    const problem = onsiteProblem(name, on, today); if (problem) { setError(problem); return; }
    setBusy(true); setError('');
    try { await addRaffleOnsite(db, tenantId, customerId, name, on); setOpen(false); setName(''); onAdded(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Das hat nicht geklappt.'); }
    finally { setBusy(false); }
  }
  if (!open) return <div className="raffle-onsite-add"><Button variant="secondary" size="sm" onClick={() => setOpen(true)}>Am Wagen eintragen (Gewinnspiel, unter 18)</Button></div>;
  return <form className="raffle-onsite" onSubmit={e => void save(e)} noValidate>
    <p>Unter 18 (14 bis 17): Ein Elternteil war mit am Wagen und hat die Einverständniserklärung unterschrieben. Das Konto bekommt eine Teilnehmernummer, die Lose zählen sofort.</p>
    <div className="raffle-onsite-fields">
      <Field label="Name des Elternteils">{id => <input id={id} value={name} maxLength={120} autoComplete="off" onChange={e => setName(e.target.value)} disabled={busy}/>}</Field>
      <Field label="Unterschrieben am">{id => <input id={id} type="date" value={on} max={today} onChange={e => setOn(e.target.value)} disabled={busy}/>}</Field>
    </div>
    <div className="raffle-actions"><Button type="submit" size="sm" disabled={busy}>Am Wagen eintragen</Button>
      <Button variant="secondary" size="sm" disabled={busy} onClick={() => { setOpen(false); setError(''); }}>Abbrechen</Button></div>
    {error && <Notice tone="danger">{error}</Notice>}
  </form>;
}

// The customer panel's raffle part: number, source, orders, lots, the in-person consent and the exclusion of this
// account; without an entry only the exclusion (the objection before any entry).
export function CustomerRaffle({ db, tenantId, customerId, onChange }: { db: Db; tenantId: string; customerId: string; onChange?: () => void }) {
  const [overview, setOverview] = useState<RaffleOverview | null>(null);
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let live = true; setError('');
    loadRaffle(db, tenantId, customerId).then(o => { if (live) setOverview(o); })
      .catch(e => { if (live) { setOverview(null); setError(e instanceof Error ? e.message : 'Das Gewinnspiel konnte nicht geladen werden.'); } });
    return () => { live = false; };
  }, [db, tenantId, customerId, version]);
  const reload = () => { setVersion(v => v + 1); onChange?.(); };
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!overview) return null;
  const entry = overview.entries[0];
  if (!entry) return <section className="customer-raffle" aria-label="Gewinnspiel">
    {overview.objected && <p className="customer-raffle-counts"><StatusBadge tone="neutral">Ausgeschlossen</StatusBadge> Widerspruch eingetragen: Das Konto nimmt nicht automatisch am Gewinnspiel teil.</p>}
    <ExcludeButton db={db} tenantId={tenantId} customerId={customerId} excluded={overview.objected} onChange={reload}/>
  </section>;
  return <section className="customer-raffle" aria-label="Gewinnspiel">
    <p className="customer-raffle-counts"><strong>{entry.lots === 1 ? '1 Los' : `${entry.lots} Lose`}</strong> · {entry.stamps} Köfte im Brot · Quelle: {sourceLabel(entry.source)} · <StatusBadge tone={TONES[entry.status]}>{RAFFLE_ENTRY_LABELS[entry.status]}</StatusBadge></p>
    {entry.status !== 'excluded' && <GuardianOnsiteForm db={db} tenantId={tenantId} entry={entry} onChange={reload}/>}
    <ExcludeButton db={db} tenantId={tenantId} customerId={entry.customerId} excluded={entry.status === 'excluded'} onChange={reload}/>
  </section>;
}

// A list of the restaurant's products, changed as a whole: shown as names with "Ändern", then as checkboxes. Menus are
// left out where they cannot be picked (the Köfte im Brot products: the products chosen in a menu count).
function ProductList({ db, tenantId, label, chosen, withoutMenus, save, onSaved, children }: { db: Db; tenantId: string; label: string;
  chosen: StampProduct[]; withoutMenus?: boolean; save: (ids: string[]) => Promise<unknown>; onSaved: () => void; children?: ReactNode }) {
  const [products, setProducts] = useState<StampProduct[] | null>(null);
  const [picked, setPicked] = useState<string[] | null>(null);
  const [saving, setSaving] = useState(false); const [error, setError] = useState('');
  async function edit() {
    setError('');
    if (!products) {
      const [{ data, error: failed }, menus] = await Promise.all([
        db.from('products').select('id,name').eq('tenant_id', tenantId).order('name'),
        withoutMenus ? db.from('product_bundles').select('product_id').eq('tenant_id', tenantId) : Promise.resolve({ data: [], error: null })]);
      if (failed || menus.error) { setError('Die Produkte konnten nicht geladen werden.'); return; }
      const isMenu = new Set((menus.data ?? []).map((m: { product_id: string }) => m.product_id));
      setProducts((data ?? []).filter((p: StampProduct) => !isMenu.has(p.id)));
    }
    setPicked(chosen.map(p => p.id));
  }
  async function store() {
    if (!picked) return;
    setSaving(true); setError('');
    try { await save(picked); setPicked(null); onSaved(); }
    catch (e) { setError(e instanceof Error ? e.message : 'Das hat nicht geklappt.'); }
    finally { setSaving(false); }
  }
  return <section className="raffle-products" aria-label={label}>
    <h3>{label}</h3>
    {children}
    {error && <Notice tone="danger">{error}</Notice>}
    {picked === null ? <>
      <p>{chosen.length ? chosen.map(p => p.name).join(', ') : <span className="muted">Noch keine gewählt.</span>}</p>
      <Button variant="secondary" size="sm" onClick={() => void edit()}>Ändern</Button>
    </> : <>
      <div className="raffle-product-list">{(products ?? []).map(p => <label key={p.id}>
        <input type="checkbox" checked={picked.includes(p.id)} onChange={e => setPicked(list => list && (e.target.checked ? [...list, p.id] : list.filter(x => x !== p.id)))}/>{p.name}</label>)}</div>
      <div className="raffle-actions"><Button size="sm" disabled={saving} onClick={() => void store()}>Speichern</Button>
        <Button variant="secondary" size="sm" disabled={saving} onClick={() => setPicked(null)}>Abbrechen</Button></div>
    </>}
  </section>;
}

function download(text: string, name: string, type = 'text/csv;charset=utf-8') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement('a');
  link.href = url; link.download = name; document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Kunden → Gewinnspiel (a sheet of the Kunden page, shown once the raffle has participants): every participant with
// number, source, Köfte im Brot, lots and whether the lots count; the participants per source; the Köfte im Brot products
// that give the extra lots; the student offer products; the
// in-person consent per minor; the exclusion; the file for the draw (only participant number and lots of the counting
// entries, no source) and the Lostopf-Liste (one line per lot, only the participant number) for random.org.
export function RaffleSheet({ db, tenantId, open, onClose }: { db: Db; tenantId: string; open: boolean; onClose: () => void }) {
  const [overview, setOverview] = useState<RaffleOverview | null>(null);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const request = useRef(0);
  async function load() {
    const id = ++request.current; setError('');
    try { const next = await loadRaffle(db, tenantId); if (id === request.current) setOverview(next); }
    catch (e) { if (id === request.current) setError(e instanceof Error ? e.message : 'Die Verlosung konnte nicht geladen werden.'); }
  }
  useEffect(() => { if (open) void load(); else setOpenId(null); }, [open, tenantId]);
  const counting = overview?.entries.filter(e => e.counts).length ?? 0;
  return <Sheet open={open} onClose={onClose} wide title="Gewinnspiel" subtitle="Für alle ab 18 · Ziehung am 05.12.2026 · Abrufe werden protokolliert">
    <div className="raffle-sheet">
      {error && <Notice tone="danger">{error}</Notice>}
      {!overview ? (!error && <EmptyState compact title="Lädt …"/>) : <>
        <section className="key-figures" aria-label="Gewinnspiel in Zahlen">
          <KeyFigure label="Teilnehmer" value={overview.totals.participants}/>
          <KeyFigure label="Zählen" value={overview.totals.counting} hint="18+ bestätigt, automatisch mit Kauf, oder unter 18 mit Eltern-Zustimmung vor Ort"/>
          <KeyFigure label="Lose in der Ziehung" value={overview.totals.lots} hint="1 für die Teilnahme + 1 pro Köfte im Brot in bezahlten Online-Bestellungen seit Kontoeröffnung (auch im Menü), ohne Obergrenze"/>
        </section>
        {overview.sources.length > 0 && <section className="raffle-sources" aria-label="Teilnehmer je Quelle">
          <h3>Teilnehmer je Quelle</h3>
          <table className="tbl raffle-tbl">
            <thead><tr><th>Quelle</th><th className="num">Teilnehmer</th><th className="num">Zählen</th></tr></thead>
            <tbody>{overview.sources.map(s => <tr key={`${s.kind}|${s.utmSource}|${s.utmMedium}|${s.utmCampaign}`}>
              <td>{sourceLabel(s)}</td><td className="num strong">{s.participants}</td><td className="num">{s.counting}</td></tr>)}</tbody>
          </table>
          <p className="muted">Aus den Kampagnen-Kürzeln im Link der Werbung (utm_source · utm_medium · utm_campaign), ohne Cookie und ohne Pixel.</p>
        </section>}
        <ProductList db={db} tenantId={tenantId} label="Köfte im Brot für die Lose" chosen={overview.lotProducts} withoutMenus
          save={ids => setLotProducts(db, tenantId, ids)} onSaved={() => void load()}>
          <p className="muted">Jedes dieser Produkte in einer bezahlten Online-Bestellung ist 1 Extra-Los, auch wenn es in einem Menü gewählt wurde (2 Stück = 2 Lose), ohne Obergrenze. Theke und Telefon zählen nicht. Menüs selbst stehen nicht in der Liste.</p>
        </ProductList>
        <ProductList db={db} tenantId={tenantId} label="Schülerangebot-Produkte" chosen={overview.stampProducts}
          save={ids => setStampProducts(db, tenantId, ids)} onSaved={() => void load()}>
          <p className="muted">Solange eines dieser Produkte im Shop sichtbar ist (und nicht „Bald verfügbar“), zeigt koefteman.de/schueler die Preise 5 €/7 €, sonst „Startet bald“. Für die Lose spielen diese Produkte keine Rolle. Die Produkte bleiben dabei so sichtbar oder versteckt, wie sie sind.</p>
          <p className="muted">Das 10. Köftebrötchen gratis: über Marketing → Treueprogramm (Stempelkarte mit den Schüler-Produkten).</p>
        </ProductList>
        <div className="raffle-actions">
          <Button variant="secondary" size="sm" disabled={counting === 0} onClick={() => download(raffleCsv(overview), `verlosung-lose-${berlinToday()}.csv`)}>Lose für die Ziehung (CSV)</Button>
          <Button variant="secondary" size="sm" disabled={counting === 0} onClick={() => download(raffleLotList(overview), `lostopf-liste-${berlinToday()}.txt`, 'text/plain;charset=utf-8')}>Lostopf-Liste (eine Zeile pro Los)</Button>
          <span className="muted">Die Lostopf-Liste enthält jede Teilnehmernummer so oft, wie sie Lose hat (eine Zeile pro Los), zum Einfügen in den List Randomizer von random.org; die erste Zeile des Ergebnisses ist die gezogene Nummer. Beide Dateien: nur Teilnehmernummer und Lose der zählenden Teilnehmer, ohne Namen und ohne Quelle. Erst laden, wenn alle Bestellungen von vor 17 Uhr abgeschlossen (abgeholt und bezahlt) oder storniert sind, in der Praxis nach Ladenschluss um 20 Uhr am 05.12.2026. Danach am 05.12.2026 mit einem externen Zufallsgenerator ziehen.</span>
        </div>
        {overview.entries.length === 0 ? <EmptyState compact title="Noch keine Teilnehmer."/> : <table className="tbl raffle-tbl">
          <thead><tr><th className="num">Nr.</th><th>Name</th><th>Quelle</th><th className="num">Köfte im Brot</th><th className="num">Lose</th><th>Stand</th></tr></thead>
          <tbody>{overview.entries.map(e => <Fragment key={e.customerId}>
            <tr className={`tbl-click${openId === e.customerId ? ' selected' : ''}`} onClick={() => setOpenId(openId === e.customerId ? null : e.customerId)}>
              <td className="num strong">{e.participantNumber}</td>
              <td>{e.name}{e.underEighteen && <span className="muted"> · unter 18</span>}</td>
              <td>{sourceLabel(e.source)}</td>
              <td className="num">{e.stamps}</td><td className="num strong">{e.lots}</td>
              <td><StatusBadge tone={TONES[e.status]}>{RAFFLE_ENTRY_LABELS[e.status]}</StatusBadge>{e.guardianOnsite && <span className="muted"> · Eltern am {day(e.guardianOnsite.consentedOn)}</span>}</td>
            </tr>
            {openId === e.customerId && <tr className="raffle-detail"><td colSpan={6}>
              {e.status !== 'excluded' && <GuardianOnsiteForm db={db} tenantId={tenantId} entry={e} onChange={() => void load()}/>}
              <ExcludeButton db={db} tenantId={tenantId} customerId={e.customerId} excluded={e.status === 'excluded'} onChange={() => void load()}/>
            </td></tr>}
          </Fragment>)}</tbody>
        </table>}
      </>}
    </div>
  </Sheet>;
}
