import { useEffect, useMemo, useState, type FormEvent } from 'react';
import StaffField from './StaffFields';
import {
  EMPLOYEE_FIELDS, STAFF_SECTIONS, STATUS_LABELS, STATUS_TONES, changedFields, draftOf, germanDate, germanDay, isMasked, missingLabels, sectionShown, sectionsOfStores, staffCall, toOwn,
  type OwnStaffRecord, type StaffDraft, type StaffInput, type StaffStatus,
} from './staffUiModel';
import Button from './ui/Button';
import EmptyState from './ui/EmptyState';
import Notice from './ui/Notice';
import PageHeader from './ui/PageHeader';
import Panel from './ui/Panel';
import StatusBadge from './ui/StatusBadge';

// "Mein Personalbogen" (docs/PERSONALBOGEN.md): the employee fills in his own form, and only his own; the Worker answers
// for the record linked to the signed-in account and nothing else (POST /api/staff/mine, /api/staff/save-self). The
// values are loaded here, when the page is opened, so the Verlauf shows 'viewed' only for a real view (the app itself
// knows only the status, POST /api/staff/mine-status); onStatus hands a changed status back to the navigation. Draft any
// time, "Absenden" once complete and correct; a change after that goes back to the owner as "abgegeben". Steuer-ID,
// SV-Nummer and IBAN come back only as their last 4 characters (shared tablet hardening): the input stays empty and a
// new value overwrites the stored one. The owner's part (pay, Tätigkeit, ...) is not shown. No agent on this page.
const PRIVACY = 'Deine Angaben werden verschlüsselt gespeichert und nur für dein Arbeitsverhältnis und die Lohnabrechnung verwendet. '
  + 'Lesen können sie nur der Inhaber und die Admins; der Steuerberater bekommt sie für die Anmeldung und die Lohnabrechnung. '
  + 'Steuer-ID, Sozialversicherungsnummer und IBAN siehst du nach dem Speichern nur noch gekürzt. Nach deinem Austritt werden die Angaben nach den gesetzlichen Fristen gelöscht.';

// The fields of a section on this form (the employee's own; Aufenthalt only for a nationality outside EU/EWR/Schweiz).
const sectionFields = (fields: readonly string[]) => fields.filter(name => EMPLOYEE_FIELDS.includes(name));

export default function MyStaffForm({ db, tenantId, onStatus }:
  { db: any; tenantId: string; onStatus?: (own: { status: StaffStatus } | null) => void }) {
  const [own, setOwn] = useState<OwnStaffRecord | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [opened, setOpened] = useState<StaffDraft>(() => draftOf(EMPLOYEE_FIELDS, {}, { masked: true }));
  const [draft, setDraft] = useState<StaffDraft>(opened);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState('');
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState<'draft' | 'submit' | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const values = own?.values ?? {};
  useEffect(() => { const d = draftOf(EMPLOYEE_FIELDS, own?.values ?? {}, { masked: true }); setOpened(d); setDraft(d); }, [own]);
  useEffect(() => {
    let live = true;
    setLoading(true);
    setLoadError('');
    void staffCall(db, '/api/staff/mine', tenantId).then(answer => {
      if (!live) return;
      setLoading(false);
      if (!answer.ok) { setLoadError(answer.error); return; }
      const next = toOwn(answer.data);
      setOwn(next);
      onStatus?.(next ? { status: next.record.status } : null);
    });
    return () => { live = false; };
  }, [db, tenantId, attempt]);
  const changes = useMemo(() => changedFields(EMPLOYEE_FIELDS, opened, draft), [opened, draft]);
  const dirty = Object.keys(changes).length > 0;

  if (!own) return <div className="staff-page">
    <PageHeader title="Mein Personalbogen" />
    {loading ? <EmptyState compact title="Lädt …" />
      : loadError ? <Notice tone="danger" action={<Button variant="secondary" size="sm" onClick={() => setAttempt(n => n + 1)}>Erneut laden</Button>}>{loadError}</Notice>
      : <EmptyState icon="lock" title="Für dein Konto gibt es keinen Personalbogen." />}
  </div>;

  const { record } = own;
  const closed = record.status === 'exited';
  const sent = record.status === 'submitted' || record.status === 'checked';
  const set = (name: string, value: StaffInput) => { setDraft(d => ({ ...d, [name]: value })); setErrors(e => { const { [name]: _, ...rest } = e; return rest; }); setMessage(''); };

  async function save(submit: boolean) {
    if (saving || closed) return;
    setSaving(submit ? 'submit' : 'draft');
    setProblem('');
    setMessage('');
    const answer = await staffCall(db, '/api/staff/save-self', tenantId, { fields: changes, submit });
    setSaving(null);
    if (!answer.ok) { setErrors(answer.fields); setProblem(answer.error); return; }
    const next = toOwn(answer.data);
    if (!next) { setProblem('Die Antwort war unvollständig. Bitte die Seite neu laden.'); return; }
    setErrors({});
    setConfirmed(false);
    setMessage(submit ? 'Abgeschickt. Der Inhaber sieht deine Angaben jetzt und prüft sie.' : 'Gespeichert.');
    setOwn(next);
    onStatus?.({ status: next.record.status });
  }
  const onSubmit = (e: FormEvent) => { e.preventDefault(); void save(!sent); };

  const missing = missingLabels(own.missingFields);
  const unreadable = sectionsOfStores(own.unreadable, draft.nationality);
  return <form className="staff-page my-staff-form" onSubmit={onSubmit} noValidate>
    <PageHeader title="Mein Personalbogen"
      description={record.startDate ? `Eintritt am ${germanDate(record.startDate)}. Bitte vor dem ersten Arbeitstag ausfüllen.` : 'Bitte vor dem ersten Arbeitstag ausfüllen.'} />
    <div className="staff-status-line">
      <StatusBadge tone={STATUS_TONES[record.status]}>{STATUS_LABELS[record.status]}</StatusBadge>
      {record.submittedAt && <span className="muted">abgeschickt am {germanDay(record.submittedAt)}</span>}
    </div>
    {closed && <Notice tone="info">Dein Personalbogen ist nach dem Austritt geschlossen. Änderungen bitte beim Inhaber melden.</Notice>}
    {unreadable.length > 0 && <Notice tone="warn">Ein Teil deiner Angaben ist nicht mehr lesbar. Bitte trage diese Abschnitte noch einmal ein: {unreadable.join(', ')}.</Notice>}
    {!closed && missing.length > 0 && <Notice tone="warn" title="Noch offen:">{missing.join(', ')}</Notice>}
    {message && <Notice tone="ok">{message}</Notice>}
    <p className="staff-privacy">{PRIVACY}</p>
    {STAFF_SECTIONS.filter(s => sectionShown(s.id, draft.nationality)).map(section => {
      const names = sectionFields(section.fields);
      if (!names.length) return null;
      return <Panel key={section.id} className="panel-card staff-section" title={section.title} description={section.hint}>
        <div className="staff-grid">
          {names.map(name => <StaffField key={name} name={name} draft={draft} onChange={set} error={errors[name]} disabled={closed}
            stored={isMasked(name) && typeof values[name] === 'string' ? values[name] as string : null} />)}
        </div>
      </Panel>;
    })}
    {!closed && <div className="staff-submit">
      {!sent && <label className="staff-check-row"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
        Meine Angaben sind vollständig und richtig.</label>}
      {problem && <p className="field-error" role="alert">{problem}</p>}
      <div className="staff-submit-actions">
        {!sent && <Button variant="secondary" busy={saving === 'draft'} disabled={!!saving || !dirty} onClick={() => void save(false)}>Entwurf speichern</Button>}
        {sent
          ? <Button type="submit" busy={saving === 'submit'} disabled={!!saving || !dirty}>Änderungen speichern</Button>
          : <Button type="submit" icon="send" busy={saving === 'submit'} disabled={!!saving || !confirmed}>Absenden</Button>}
      </div>
    </div>}
  </form>;
}
