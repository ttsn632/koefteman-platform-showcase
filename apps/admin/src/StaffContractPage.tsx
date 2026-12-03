import { Fragment, useEffect, useMemo, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { contractDocument, toEmployer, type ContractDocument, type ContractEmployer, type ContractLine } from './staffContract';
import type { StaffValues } from './staffModel';
import { fullName, staffCall, type StaffRecord } from './staffUiModel';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import Field from './ui/Field';
import Notice from './ui/Notice';
import PageHeader from './ui/PageHeader';
import Panel from './ui/Panel';

// "Arbeitsvertrag erstellen" on a Personalbogen (docs/PERSONALBOGEN.md "Arbeitsvertrag"), owners and admins only: the
// admin Worker decrypts the contract's values and logs the view (POST /api/staff/contract, "Arbeitsvertrag erstellt"
// in the Verlauf), the page shows the filled-in contract (staffContract.ts) with a "fehlt" marker for every missing
// value, lets the owner enter his name as employer, and prints it in the browser ("Als PDF sichern"). Nothing is
// stored on a server; no agent on this page.

type Loaded = { values: StaffValues; employer: ContractEmployer; unreadable: string[] };

export default function StaffContractPage({ db, tenantId, record, onBack }: { db: any; tenantId: string; record: StaffRecord; onBack: () => void }) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState('');
  const [owner, setOwner] = useState('');
  const [ownerError, setOwnerError] = useState('');
  const [ownerSaved, setOwnerSaved] = useState('');
  const [saving, setSaving] = useState(false);
  const [printing, setPrinting] = useState(false);

  async function load() {
    setError('');
    const answer = await staffCall(db, '/api/staff/contract', tenantId, { recordId: record.id });
    if (!answer.ok) { setError(answer.error); return; }
    const employer = toEmployer(answer.data.employer);
    setLoaded({ values: (answer.data.values ?? {}) as StaffValues, employer, unreadable: Array.isArray(answer.data.unreadable) ? answer.data.unreadable : [] });
    setOwner(employer.ownerName ?? '');
  }
  useEffect(() => { setLoaded(null); void load(); }, [record.id, tenantId]);

  // Only the contract is printed while body.staff-contract-printing is set (settings.css).
  useEffect(() => {
    if (!printing) return;
    document.body.classList.add('staff-contract-printing');
    const done = () => { document.body.classList.remove('staff-contract-printing'); setPrinting(false); };
    window.addEventListener('afterprint', done, { once: true });
    const timer = setTimeout(() => { try { window.print(); } catch { done(); } }, 0);
    return () => { clearTimeout(timer); window.removeEventListener('afterprint', done); document.body.classList.remove('staff-contract-printing'); };
  }, [printing]);

  const doc = useMemo(() => (loaded ? contractDocument(loaded.values, loaded.employer) : null), [loaded]);

  async function saveOwner(e: FormEvent) {
    e.preventDefault();
    if (saving || !loaded) return;
    setSaving(true);
    setOwnerError('');
    setOwnerSaved('');
    const answer = await staffCall(db, '/api/staff/save-employer', tenantId, { ownerName: owner });
    setSaving(false);
    if (!answer.ok) { setOwnerError(answer.error); return; }
    const employer = toEmployer(answer.data.employer);
    setLoaded(l => l && { ...l, employer });
    setOwner(employer.ownerName ?? '');
    setOwnerSaved('Gespeichert.');
  }

  const name = fullName(record);
  return <div className="staff-page staff-contract-page">
    <PageHeader title="Arbeitsvertrag" description={name} back={{ label: name, onClick: onBack }}
      actions={doc && <Button icon="printer" disabled={printing} onClick={() => setPrinting(true)}>Drucken / Als PDF sichern</Button>} />
    {error && <Notice tone="danger" action={<Button variant="secondary" size="sm" onClick={() => void load()}>Erneut laden</Button>}>{error}</Notice>}
    {!loaded && !error && <EmptyState compact title="Lädt …" />}
    {loaded && doc && <div className="page-split page-split-narrow">
      <div className="page-stack">
        {loaded.unreadable.length > 0 && <Notice tone="warn">Ein verschlüsselter Teil des Personalbogens ist nicht lesbar (Schlüssel gewechselt oder verloren). Die Angaben müssen neu eingetragen werden.</Notice>}
        {doc.missing.length > 0
          ? <Notice tone="warn" title="Im Vertrag fehlt noch:">{doc.missing.join(', ')}. Im Vertrag steht an diesen Stellen „fehlt“. Bitte im Personalbogen („Bearbeiten“), unter Einstellungen → Betrieb oder hier beim Inhaber ergänzen.</Notice>
          : <Notice tone="ok">Alle Angaben sind ausgefüllt.</Notice>}
        <div className="staff-contract-paper"><StaffContract doc={doc} /></div>
      </div>
      <div className="page-stack">
        <Panel className="panel-card" title="Arbeitgeber" description="Name und Adresse des Betriebs kommen aus Einstellungen → Betrieb.">
          <form className="panel-body staff-side" onSubmit={e => void saveOwner(e)}>
            <Field label="Inhaber (unterschreibt als Arbeitgeber)" error={ownerError || undefined} hint={ownerSaved || undefined}>{(id, describedBy) =>
              <input id={id} aria-describedby={describedBy} maxLength={100} autoComplete="off" value={owner}
                onChange={e => { setOwner(e.target.value); setOwnerSaved(''); }} />}</Field>
            <div className="staff-side-actions"><Button type="submit" size="sm" variant="secondary" busy={saving}
              disabled={owner.trim() === (loaded.employer.ownerName ?? '')}>Speichern</Button></div>
          </form>
        </Panel>
        <Notice tone="info">Befristung muss vor Arbeitsbeginn schriftlich vereinbart sein; Vertrag im Zweifel rechtlich prüfen lassen.</Notice>
        <Notice tone="info">Der Vertrag wird nur im Browser erstellt und nicht gespeichert. Das Erstellen steht im Verlauf des Personalbogens.</Notice>
      </div>
    </div>}
    {printing && doc && createPortal(<div className="staff-contract-print"><StaffContract doc={doc} /></div>, document.body)}
  </div>;
}

function Line({ line }: { line: ContractLine }) {
  return <>{line.map((part, i) => typeof part === 'string' ? <Fragment key={i}>{part}</Fragment>
    : 'value' in part ? <b key={i}>{part.value}</b>
    : <span key={i} className="contract-missing" title={`fehlt: ${part.missing}`}>fehlt: {part.missing}</span>)}</>;
}

const lines = (list: ContractLine[]) => list.map((line, i) => <Fragment key={i}>{i > 0 && <br />}<Line line={line} /></Fragment>);

// The contract as the template lays it out: title, the two parties, § 1 to § 13, place and date, the two signatures.
export function StaffContract({ doc }: { doc: ContractDocument }) {
  return <article className="contract-doc" lang="de">
    <h1>Arbeitsvertrag</h1>
    <div className="contract-parties">
      <div><div className="contract-label">Arbeitgeber</div>{lines(doc.employer)}</div>
      <div><div className="contract-label">Arbeitnehmer</div>{lines(doc.employee)}</div>
    </div>
    <p>{doc.intro}</p>
    {doc.sections.map(s => <section key={s.title}><h2>{s.title}</h2><p><Line line={s.text} /></p></section>)}
    <p className="contract-place"><Line line={doc.place} /><span className="contract-blank" /></p>
    <div className="contract-sig"><div><Line line={doc.employerSignature} /></div><div><Line line={doc.employeeSignature} /></div></div>
  </article>;
}
