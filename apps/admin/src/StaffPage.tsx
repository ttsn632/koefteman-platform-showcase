import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import StaffContractPage from './StaffContractPage';
import StaffField from './StaffFields';
import { TimePinPanel } from './TimeClock';
import { ROLE_LABELS, assignableRoles, isManager, type Role } from './roleModel';
import { FIELD_BY_NAME, todayIso, type StaffValues } from './staffModel';
import {
  EMPLOYER_FIELDS, EXCEL_HINT, STAFF_SECTIONS, STATUS_LABELS, STATUS_TONES, TRANSFER_HINT, changedFields, deletionState, displayValue, draftOf, eventLine,
  filterRecords, fullName, germanDate, germanDay, missingLabels, missingText, sectionShown, sortRecords, staffCall, staffExport, toRecord,
  type StaffDraft, type StaffEvent, type StaffInput, type StaffRecord,
} from './staffUiModel';
import Button from './ui/Button';
import DataTable, { TableSearch } from './ui/DataTable';
import EmptyState from './ui/EmptyState';
import Field, { Select } from './ui/Field';
import Notice from './ui/Notice';
import PageHeader from './ui/PageHeader';
import Panel from './ui/Panel';
import Sheet from './ui/Sheet';
import StatusBadge from './ui/StatusBadge';

// Verwaltung → Personal (docs/PERSONALBOGEN.md), owners and admins only: the list of the Personalbögen (names, status,
// missing fields, dates, "Löschen fällig"; nothing decrypted), "Mitarbeiter anlegen" (the record and the team invitation,
// role Kasse by default), and per record the detail with every value the employee entered, the owner's part, "Geprüft",
// Austritt (also with a future date), the deletion once due, the Verlauf (access log: who, when, which fields), the PDF
// print view, the CSV for the tax advisor and "Arbeitsvertrag erstellen" (StaffContractPage.tsx). Every call goes to
// the admin Worker (/api/staff/*), which decrypts and logs; no agent on this page and no staff name in the ⌘K search.

const CREATE_FIELDS = ['firstName', 'lastName', 'startDate', 'weeklyHours', 'payType', 'payAmount'];
// The owner's sheet: the names and his part, by section (Beschäftigung, then the two fields that sit in other sections).
const EMPLOYER_GROUPS: { title: string; fields: string[] }[] = [
  { title: 'Name', fields: ['firstName', 'lastName'] },
  { title: 'Beschäftigung', fields: EMPLOYER_FIELDS.filter(n => STAFF_SECTIONS.find(s => s.id === 'employment')!.fields.includes(n)) },
  { title: 'Infektionsschutz und Aufenthalt', fields: ['ifsgBriefingDate', 'residenceCopyOnFile'] },
];
const ACCESS_HINT = 'Die Einladung geht automatisch per E-Mail raus, wie unter Team. Damit die Person sich anmelden kann, ihre E-Mail zusätzlich in Cloudflare Access (Policy „Nur Inhaber“) freigeben (docs/KASSE.md).';

export default function StaffPage({ db, tenantId, role }: { db: any; tenantId: string; role: Role | null }) {
  const [list, setList] = useState<StaffRecord[] | null>(null);
  const [loadError, setLoadError] = useState('');
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'warn' | 'danger'; text: string } | null>(null);
  const [exporting, setExporting] = useState(false);
  const manager = isManager(role);

  async function load() {
    setLoadError('');
    const answer = await staffCall(db, '/api/staff/list', tenantId);
    if (!answer.ok) { setLoadError(answer.error); return; }
    setList(sortRecords((Array.isArray(answer.data.records) ? answer.data.records : []).map(toRecord).filter((r): r is StaffRecord => !!r)));
  }
  useEffect(() => { setList(null); setOpenId(null); setMessage(null); if (manager) void load(); }, [tenantId, manager]);

  const changed = (record: StaffRecord | null, id: string, text?: string) => {
    setList(current => sortRecords([...(current ?? []).filter(r => r.id !== id), ...(record ? [record] : [])]));
    if (!record) setOpenId(null);
    if (text) setMessage({ tone: 'ok', text });
  };

  if (!manager) return <div className="staff-page">
    <PageHeader title="Personal" />
    <EmptyState icon="lock" title="Personalbögen sehen nur Inhaber und Admins." />
  </div>;

  const open = openId ? list?.find(r => r.id === openId) ?? null : null;
  if (open) return <StaffDetail db={db} tenantId={tenantId} role={role} record={open} onBack={() => { setOpenId(null); setMessage(null); }}
    onChanged={(r, text) => changed(r, open.id, text)} />;

  async function exportAll() {
    if (!list?.length || exporting) return;
    setExporting(true);
    const error = await staffExport(db, tenantId, list.slice(0, 200).map(r => r.id));
    setExporting(false);
    setMessage(error ? { tone: 'danger', text: error } : { tone: 'ok', text: 'CSV heruntergeladen.' });
  }

  const shown = list ? filterRecords(list, search) : [];
  const today = todayIso();
  return <div className="staff-page">
    <PageHeader title="Personal" description="Die Personalbögen eurer Mitarbeiter. Den Bogen füllt jeder selbst unter „Mein Personalbogen“ aus; hier seht ihr, was eingetragen ist und was fehlt."
      actions={<>{!!list?.length && <Button variant="secondary" icon="download" busy={exporting} onClick={() => void exportAll()}>CSV für Steuerberater</Button>}
        <Button icon="plus" onClick={() => { setCreating(true); setMessage(null); }}>Mitarbeiter anlegen</Button></>} />
    {message && <Notice tone={message.tone}>{message.text}</Notice>}
    <DataTable className="staff-table"
      toolbar={<TableSearch value={search} onChange={setSearch} placeholder="Name oder E-Mail suchen" />}
      banner={loadError && <div className="tbl-banner"><Notice tone="danger" action={<Button variant="secondary" size="sm" onClick={() => void load()}>Erneut laden</Button>}>{loadError}</Notice></div>}
      foot={list && list.length > 0 && <span>{list.length === 1 ? '1 Personalbogen' : `${list.length} Personalbögen`}</span>}>
      {!list ? (!loadError && <EmptyState compact title="Lädt …" />)
        : list.length === 0 ? <EmptyState icon="staff" title="Noch keine Personalbögen."
          action={<Button variant="secondary" icon="plus" onClick={() => setCreating(true)}>Ersten Mitarbeiter anlegen</Button>}>
          Leg einen Mitarbeiter an; er bekommt eine Einladung und füllt seinen Bogen selbst aus.</EmptyState>
        : shown.length === 0 ? <EmptyState icon="search" title="Keine Treffer." />
        : <table className="tbl tbl-stack staff-tbl">
          <thead><tr><th>Mitarbeiter</th><th>Status</th><th>Angaben</th><th>Eintritt</th><th>Austritt</th><th className="w0"><span className="sr-only">Öffnen</span></th></tr></thead>
          <tbody>{shown.map(r => {
            const due = deletionState(r, today).due;
            return <tr key={r.id}>
              <td><button type="button" className="staff-name" onClick={() => { setOpenId(r.id); setMessage(null); }}>
                <span className="strong">{fullName(r)}</span>{r.email && <span className="muted">{r.email}</span>}</button></td>
              <td className="m-right"><span className="staff-badges"><StatusBadge tone={STATUS_TONES[r.status]}>{STATUS_LABELS[r.status]}</StatusBadge>
                {due && <StatusBadge tone="danger">Löschen fällig</StatusBadge>}</span></td>
              <td className="m-inline">{r.missingFields.length ? <StatusBadge tone="warn">{missingText(r.missingFields)}</StatusBadge> : <span className="muted">Vollständig</span>}</td>
              <td className="m-inline">{r.startDate ? germanDate(r.startDate) : <span className="muted">—</span>}</td>
              <td className="m-inline">{r.exitDate ? germanDate(r.exitDate) : <span className="muted">—</span>}</td>
              <td className="w0"><div className="acts"><Button size="sm" variant="ghost" onClick={() => { setOpenId(r.id); setMessage(null); }}>Öffnen</Button></div></td>
            </tr>;
          })}</tbody>
        </table>}
    </DataTable>
    <ExportHints />
    <CreateStaffSheet open={creating} db={db} tenantId={tenantId} role={role} onClose={() => setCreating(false)}
      onCreated={(record, text, tone) => { setCreating(false); if (record) setList(current => sortRecords([...(current ?? []).filter(r => r.id !== record.id), record])); setMessage({ tone, text }); }} />
  </div>;
}

function ExportHints() {
  return <Notice tone="info" className="staff-export-hint" title="Export für den Steuerberater:">{TRANSFER_HINT} {EXCEL_HINT}</Notice>;
}

// "Mitarbeiter anlegen": names, Eintritt, Stunden, Lohn and an invitation (e-mail, role Kasse by default).
function CreateStaffSheet({ open, db, tenantId, role, onClose, onCreated }:
  { open: boolean; db: any; tenantId: string; role: Role | null; onClose: () => void;
    onCreated: (record: StaffRecord | null, text: string, tone: 'ok' | 'warn') => void }) {
  const empty = useMemo(() => draftOf(CREATE_FIELDS, {}), []);
  const [draft, setDraft] = useState<StaffDraft>(empty);
  const [email, setEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<Role>('cashier');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [saving, setSaving] = useState(false);
  const roles = assignableRoles(role);
  useEffect(() => { if (open) { setDraft(empty); setEmail(''); setInviteRole('cashier'); setErrors({}); setProblem(''); } }, [open, empty]);
  const set = (name: string, value: StaffInput) => { setDraft(d => ({ ...d, [name]: value })); setErrors(e => { const { [name]: _, ...rest } = e; return rest; }); };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setProblem('');
    const body = { fields: changedFields(CREATE_FIELDS, empty, draft), email: email.trim(), role: inviteRole };
    const answer = await staffCall(db, '/api/staff/create', tenantId, body);
    setSaving(false);
    const record = toRecord(answer.data.record);
    const name = record ? fullName(record) : '';
    if (answer.ok && record) {
      onCreated(record, `${name} angelegt. Die Einladung an ${email.trim()} ist verschickt.`, 'ok');
      return;
    }
    // The record exists, but the employment part or the mail failed: the list shows it, the text says what to do.
    if (record) { onCreated(record, answer.error, 'warn'); return; }
    setErrors(answer.fields);
    setProblem(answer.error);
  }

  const dirty = JSON.stringify(draft) !== JSON.stringify(empty) || email.trim() !== '';
  return <Sheet open={open} onClose={onClose} dirty={dirty} error={problem || undefined} title="Mitarbeiter anlegen" onSubmit={e => void submit(e)}
    side="right" className="staff-create" note="Die Einladung gilt 7 Tage."
    footer={close => <><Button variant="ghost" onClick={close}>Abbrechen</Button><Button type="submit" busy={saving}>Anlegen</Button></>}>
    <div className="staff-sheet-fields">
      <div className="form-grid">
        <StaffField name="firstName" draft={draft} onChange={set} error={errors.firstName} />
        <StaffField name="lastName" draft={draft} onChange={set} error={errors.lastName} />
      </div>
      <Field label="E-Mail" hint="Die private E-Mail des Mitarbeiters, nicht kasse@.">{(id, describedBy) => <input id={id} aria-describedby={describedBy} type="email" required
        maxLength={254} placeholder="name@beispiel.de" value={email} onChange={e => setEmail(e.target.value)} />}</Field>
      <Field label="Rolle">{id => <Select id={id} value={inviteRole} onChange={e => setInviteRole(e.target.value as Role)}>
        {roles.map(r => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}</Select>}</Field>
      <p className="staff-hint">{ACCESS_HINT}</p>
      <div className="form-grid">
        <StaffField name="startDate" draft={draft} onChange={set} error={errors.startDate} />
        <StaffField name="weeklyHours" draft={draft} onChange={set} error={errors.weeklyHours} />
        <StaffField name="payType" draft={draft} onChange={set} error={errors.payType} />
        <StaffField name="payAmount" draft={draft} onChange={set} error={errors.payAmount} />
      </div>
    </div>
  </Sheet>;
}

type Detail = { record: StaffRecord; values: StaffValues; unreadable: string[] };

function StaffDetail({ db, tenantId, role, record: listed, onBack, onChanged }:
  { db: any; tenantId: string; role: Role | null; record: StaffRecord; onBack: () => void; onChanged: (record: StaffRecord | null, text?: string) => void }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [events, setEvents] = useState<StaffEvent[] | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<{ opened: StaffDraft; draft: StaffDraft } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [exitOpen, setExitOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'sensitive' | 'delete' | null>(null);
  const [printing, setPrinting] = useState(false);
  const [contract, setContract] = useState(false);
  const id = listed.id;

  async function load() {
    setError('');
    const [got, log] = await Promise.all([staffCall(db, '/api/staff/get', tenantId, { recordId: id }), staffCall(db, '/api/staff/events', tenantId, { recordId: id })]);
    if (!got.ok) { setError(got.error); return; }
    const record = toRecord(got.data.record);
    if (!record) { setError('Der Personalbogen konnte nicht geladen werden.'); return; }
    setDetail({ record, values: (got.data.values ?? {}) as StaffValues, unreadable: Array.isArray(got.data.unreadable) ? got.data.unreadable : [] });
    setEvents(log.ok && Array.isArray(log.data.events) ? log.data.events as StaffEvent[] : null);
  }
  useEffect(() => { setDetail(null); setEvents(null); setContract(false); void load(); }, [id, tenantId]);

  // The print view (PDF): logged as exported through the export endpoint first, then the browser's print dialog
  // ("Als PDF sichern"); nothing is stored on a server.
  useEffect(() => {
    if (!printing) return;
    document.body.classList.add('staff-printing');
    const done = () => { document.body.classList.remove('staff-printing'); setPrinting(false); };
    window.addEventListener('afterprint', done, { once: true });
    const timer = setTimeout(() => { try { window.print(); } catch { done(); } }, 0);
    return () => { clearTimeout(timer); window.removeEventListener('afterprint', done); document.body.classList.remove('staff-printing'); };
  }, [printing]);

  async function act(name: string, path: string, body: Record<string, unknown>, text: string) {
    if (busy) return false;
    setBusy(name);
    setMessage(null);
    const answer = await staffCall(db, path, tenantId, { recordId: id, ...body });
    setBusy(null);
    if (!answer.ok) { setMessage({ tone: 'danger', text: answer.error }); return false; }
    if (answer.data.deleted === true) { onChanged(null, text); return true; }
    const record = toRecord(answer.data.record);
    if (record) onChanged(record);
    setMessage({ tone: 'ok', text });
    await load();
    return true;
  }

  async function saveEmployment(e: FormEvent) {
    e.preventDefault();
    if (!editing || busy) return;
    setBusy('save');
    setProblem('');
    const answer = await staffCall(db, '/api/staff/save-employment', tenantId, { recordId: id, fields: changedFields(EMPLOYER_FIELDS, editing.opened, editing.draft) });
    setBusy(null);
    if (!answer.ok) { setErrors(answer.fields); setProblem(answer.error); return; }
    const record = toRecord(answer.data.record);
    if (record) onChanged(record);
    setEditing(null);
    setMessage({ tone: 'ok', text: 'Gespeichert.' });
    await load();
  }

  async function print() {
    if (busy) return;
    setBusy('print');
    const err = await staffExport(db, tenantId, [id], { keep: false });
    setBusy(null);
    if (err) { setMessage({ tone: 'danger', text: err }); return; }
    setPrinting(true);
  }
  async function csv() {
    if (busy) return;
    setBusy('csv');
    const err = await staffExport(db, tenantId, [id]);
    setBusy(null);
    setMessage(err ? { tone: 'danger', text: err } : { tone: 'ok', text: 'CSV heruntergeladen.' });
  }

  const record = detail?.record ?? listed;
  const values = detail?.values ?? {};
  const name = fullName(record);
  const del = deletionState(record);
  const owner = role === 'owner';
  const missing = missingLabels(record.missingFields);
  const setField = (field: string, value: StaffInput) => {
    setEditing(e => e && { ...e, draft: { ...e.draft, [field]: value } });
    setErrors(x => { const { [field]: _, ...rest } = x; return rest; });
  };
  const openEdit = () => { const d = draftOf(EMPLOYER_FIELDS, values); setEditing({ opened: d, draft: d }); setErrors({}); setProblem(''); };

  // The contract page; back reloads the detail so the Verlauf shows "Arbeitsvertrag erstellt".
  if (contract) return <StaffContractPage db={db} tenantId={tenantId} record={record} onBack={() => { setContract(false); void load(); }} />;

  return <div className="staff-page staff-detail">
    <PageHeader title={name} back={{ label: 'Personal', onClick: onBack }}
      description={[record.email, record.startDate ? `Eintritt ${germanDate(record.startDate)}` : '', record.exitDate ? `Austritt ${germanDate(record.exitDate)}` : ''].filter(Boolean).join(' · ')}
      actions={detail && <>
        <Button variant="secondary" icon="documents" disabled={!!busy} onClick={() => { setMessage(null); setContract(true); }}>Arbeitsvertrag erstellen</Button>
        <Button variant="secondary" icon="printer" busy={busy === 'print'} disabled={!!busy} onClick={() => void print()}>PDF drucken</Button>
        <Button variant="secondary" icon="download" busy={busy === 'csv'} disabled={!!busy} onClick={() => void csv()}>CSV</Button>
        {!record.sensitiveDeletedAt && <Button variant="secondary" icon="edit" disabled={!!busy} onClick={openEdit}>Bearbeiten</Button>}
        {record.status === 'submitted' && <Button icon="check" busy={busy === 'check'} disabled={!!busy}
          onClick={() => void act('check', '/api/staff/check', {}, 'Als geprüft markiert.')}>Geprüft</Button>}
      </>} />
    {message && <Notice tone={message.tone}>{message.text}</Notice>}
    {error && <Notice tone="danger" action={<Button variant="secondary" size="sm" onClick={() => void load()}>Erneut laden</Button>}>{error}</Notice>}
    {!detail && !error && <EmptyState compact title="Lädt …" />}
    {detail && <div className="page-split page-split-narrow">
      <div className="page-stack">
        {detail.unreadable.length > 0 && <Notice tone="warn">Ein verschlüsselter Teil ist nicht lesbar (Schlüssel gewechselt oder verloren). Die Angaben müssen neu eingetragen werden.</Notice>}
        {STAFF_SECTIONS.filter(s => sectionShown(s.id, values.nationality)).map(section =>
          <Panel key={section.id} className="panel-card staff-section" title={section.title}>
            <dl className="staff-values">{section.fields.map(field => {
              const shown = displayValue(field, values[field]);
              const lacking = record.missingFields.includes(field);
              return <div key={field} className={lacking ? 'staff-missing' : undefined}>
                <dt>{FIELD_BY_NAME.get(field)?.label}</dt>
                <dd>{shown || (lacking ? <StatusBadge tone="warn">fehlt</StatusBadge> : <span className="muted">—</span>)}</dd>
              </div>;
            })}</dl>
          </Panel>)}
      </div>
      <div className="page-stack">
        <Panel className="panel-card" title="Status">
          <div className="panel-body staff-side">
            <StatusBadge tone={STATUS_TONES[record.status]}>{STATUS_LABELS[record.status]}</StatusBadge>
            {record.submittedAt && <p className="muted">Abgeschickt am {germanDay(record.submittedAt)}</p>}
            {record.checkedAt && <p className="muted">Geprüft am {germanDay(record.checkedAt)}</p>}
            {!record.linked && <p className="muted">Die Einladung ist noch nicht angenommen.</p>}
            {missing.length > 0 ? <p><b>Fehlt:</b> {missing.join(', ')}</p> : <p>Alle Pflichtangaben sind da.</p>}
          </div>
        </Panel>
        <TimePinPanel db={db} tenantId={tenantId} recordId={record.id} name={name} exited={record.status === 'exited'} />
        <Panel className="panel-card" title="Austritt und Löschen">
          <div className="panel-body staff-side">
            {record.exitDate ? <p>Austritt am {germanDate(record.exitDate)}.</p> : <p className="muted">Kein Austritt eingetragen.</p>}
            {record.sensitiveDeleteDue && <p className="muted">Bank, Aufenthalt, Kirchensteuer, Kinder und Notfallkontakt löschen ab {germanDate(record.sensitiveDeleteDue)}{record.sensitiveDeletedAt ? ' (gelöscht)' : ''}.</p>}
            {record.deleteDue && <p className="muted">Alles löschen ab {germanDate(record.deleteDue)}.</p>}
            <div className="staff-side-actions">
              {!record.sensitiveDeletedAt && <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => setExitOpen(record.exitDate ?? todayIso())}>
                {record.exitDate ? 'Austritt ändern' : 'Austritt eintragen'}</Button>}
              {del.sensitiveDue && <Button size="sm" variant="danger" disabled={!!busy} onClick={() => setConfirm('sensitive')}>Sensible Daten löschen</Button>}
              {owner && del.canDelete && <Button size="sm" variant="danger" icon="trash" disabled={!!busy} onClick={() => setConfirm('delete')}>Endgültig löschen</Button>}
            </div>
            {del.due && <StatusBadge tone="danger">Löschen fällig</StatusBadge>}
          </div>
        </Panel>
        <Panel className="panel-card" title="Verlauf" description="Wer wann was angesehen, geändert oder exportiert hat; nie die Werte.">
          {events === null ? <p className="panel-body muted">Der Verlauf konnte nicht geladen werden.</p>
            : <ul className="staff-log">{events.map(e => { const l = eventLine(e); return <li key={e.id}>
              <span><b>{l.what}</b>{l.fields && ` · ${l.fields}`}<br /><span className="muted">{l.who}</span></span><time dateTime={e.createdAt}>{l.at}</time></li>; })}</ul>}
        </Panel>
        <ExportHints />
      </div>
    </div>}
    <Sheet open={editing !== null} onClose={() => setEditing(null)} dirty={!!editing && Object.keys(changedFields(EMPLOYER_FIELDS, editing.opened, editing.draft)).length > 0}
      error={problem || undefined} title="Angaben des Arbeitgebers" subtitle={name} side="right" onSubmit={e => void saveEmployment(e)} className="staff-edit"
      note="Lohn unter dem gesetzlichen Mindestlohn bitte mit dem Steuerberater klären."
      footer={close => <><Button variant="ghost" onClick={close}>Abbrechen</Button><Button type="submit" busy={busy === 'save'}>Speichern</Button></>}>
      {editing && <div className="staff-sheet-fields">{EMPLOYER_GROUPS.map(g => <fieldset key={g.title} className="staff-group"><legend className="field-label">{g.title}</legend>
        <div className="form-grid">{g.fields.map(f => <StaffField key={f} name={f} draft={editing.draft} onChange={setField} error={errors[f]} />)}</div></fieldset>)}</div>}
    </Sheet>
    <Sheet open={exitOpen !== null} onClose={() => setExitOpen(null)} title="Austritt" subtitle={name}
      footer={close => <><Button variant="ghost" onClick={close}>Abbrechen</Button>
        <Button busy={busy === 'exit'} disabled={!exitOpen} onClick={() => void act('exit', '/api/staff/exit', { exitDate: exitOpen }, 'Austritt gespeichert.').then(ok => { if (ok) setExitOpen(null); })}>Speichern</Button></>}>
      <div className="staff-sheet-fields">
        <Field label="Austrittsdatum" hint="Auch ein Datum in der Zukunft geht (Kündigung). Der Bogen schließt erst an diesem Tag.">{(fid, describedBy) =>
          <input id={fid} aria-describedby={describedBy} type="date" value={exitOpen ?? ''} onChange={e => setExitOpen(e.target.value)} />}</Field>
        <p className="staff-hint">Danach: Bank, Aufenthalt, Kirchensteuer, Kinder und Notfallkontakt 3 Monate nach dem Austritt löschen, den Rest am Ende des 6. Kalenderjahres nach dem Austritt (Fristen vom Steuerberater bestätigen lassen).</p>
      </div>
    </Sheet>
    <Sheet open={confirm !== null} onClose={() => setConfirm(null)} title={confirm === 'delete' ? 'Endgültig löschen?' : 'Sensible Daten löschen?'} subtitle={name}
      footer={<><Button variant="ghost" onClick={() => setConfirm(null)}>Abbrechen</Button>
        <Button variant="danger" busy={busy === 'delete' || busy === 'sensitive'} onClick={() => {
          const which = confirm;
          void (which === 'delete'
            ? act('delete', '/api/staff/delete', {}, `Der Personalbogen von ${name} ist gelöscht.`)
            : act('sensitive', '/api/staff/delete-sensitive', {}, 'Die sensiblen Daten sind gelöscht.')).then(() => setConfirm(null));
        }}>Löschen</Button></>}>
      <p>{confirm === 'delete'
        ? 'Der Bogen und sein Verlauf werden gelöscht. Das lässt sich nicht rückgängig machen.'
        : 'Bankverbindung, Aufenthaltstitel, Kirchensteuer, Kinder und Notfallkontakt werden gelöscht. Danach ist der Bogen geschlossen.'}</p>
    </Sheet>
    {printing && detail && createPortal(<StaffPrint record={record} values={values} />, document.body)}
  </div>;
}

// The print view of one record (PDF): every section with its values, the confirmation and the signature lines.
export function StaffPrint({ record, values }: { record: StaffRecord; values: StaffValues }) {
  return <div className="staff-print">
    <h1>Personalbogen</h1>
    <p>{fullName(record)}{record.email ? ` · ${record.email}` : ''} · Stand {germanDate(todayIso())}</p>
    {STAFF_SECTIONS.filter(s => sectionShown(s.id, values.nationality)).map(section => <section key={section.id}>
      <h2>{section.title}</h2>
      <table><tbody>{section.fields.map(field => <tr key={field}><th>{FIELD_BY_NAME.get(field)?.label}</th><td>{displayValue(field, values[field]) || '—'}</td></tr>)}</tbody></table>
    </section>)}
    <p>Ich bestätige, dass meine Angaben vollständig und richtig sind. Änderungen teile ich dem Arbeitgeber sofort mit.</p>
    <div className="staff-print-signatures">
      <div><span /><p>Datum, Unterschrift Mitarbeiter</p></div>
      <div><span /><p>Datum, Unterschrift Arbeitgeber</p></div>
    </div>
  </div>;
}
