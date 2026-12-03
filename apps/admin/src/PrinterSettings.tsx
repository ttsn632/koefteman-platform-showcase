import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from './main';
import Panel from './ui/Panel';
import Notice from './ui/Notice';
import StatusBadge from './ui/StatusBadge';
import Button from './ui/Button';
import Segmented from './ui/Segmented';
import Field, { Select } from './ui/Field';
import {
  ASSIGNMENTS_NOTICE, JOB_STATUS, MODEL_LABELS, PAPER_OPTIONS, POLL_SECONDS, RECEIPT_TYPES, assignablePrinters, formatSeen, jobActions, jobTitle, printerBadge,
  printersCardStatus, sdpUrl, type Printer, type PrinterCredentials, type PrinterList, type ReceiptType,
} from './printerModel';

// "Drucker" on the Integrationen page (docs/EPSON_NETZDRUCK.md): Epson network printers with Server Direct Print. Add a
// printer (its URL, ID and password are shown once, to type into the printer's web interface), print a test page, see
// when it last asked for work, and choose which printer prints which receipt. Same member RPCs an API or AI client with
// a member token would call. Assigned receipts print on the network printer (online receipts also without an open tablet);
// PassPRNT is the fallback only while a tablet is open.
type Shown = PrinterCredentials & { label: string };
const EMPTY: PrinterList = { printers: [], assignments: {}, jobs: [] };
const REFUSALS: Record<string, string> = {
  '42501': 'Nur Inhaber und Admins eines aktiven Betriebs können Drucker verwalten.',
  P0002: 'Diesen Drucker oder Auftrag gibt es nicht (mehr), oder der Drucker ist deaktiviert. Bitte die Seite neu laden.',
  '22023': 'Ungültige Eingabe. Bitte prüfen und erneut versuchen.',
};

export default function PrinterSettings({ tenantId, readOnly, onStatus }: { tenantId: string; readOnly: boolean; onStatus: (status: string) => void }) {
  const db = supabase as any;
  const [list, setList] = useState<PrinterList>(EMPTY);
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [paper, setPaper] = useState<'80' | '58'>('80');
  const [edit, setEdit] = useState<{ id: string; label: string; paper: '80' | '58' } | null>(null);
  const [shown, setShown] = useState<Shown | null>(null);
  const [now, setNow] = useState(Date.now());
  const url = sdpUrl(window.location.origin);
  const reportStatus = useRef(onStatus);
  reportStatus.current = onStatus;

  const rpc = useCallback(async <T,>(name: string, args: Record<string, unknown>): Promise<T> => {
    const { data, error } = await db.rpc(name, args);
    if (error) throw new Error(REFUSALS[error.code] ?? 'Aktion fehlgeschlagen. Bitte erneut versuchen.');
    return data as T;
  }, [db]);
  const load = useCallback(async () => {
    const next = await rpc<PrinterList>('list_tenant_printers_v1', { p_tenant_id: tenantId });
    setList(next); setLoaded(true); setNow(Date.now());
    reportStatus.current(printersCardStatus(next));
  }, [rpc, tenantId]);
  // The printer asks every few seconds; refresh as often so "Online" and a test print's result show up by themselves.
  useEffect(() => {
    load().catch((e: Error) => setMessage(e.message));
    const timer = setInterval(() => { if (document.visibilityState === 'visible') load().catch(() => null); }, POLL_SECONDS * 1000);
    return () => clearInterval(timer);
  }, [load]);

  async function run(key: string, action: () => Promise<string | void>) {
    setBusy(key); setMessage('');
    try { const done = await action(); await load(); if (done) setMessage(done); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Aktion fehlgeschlagen.'); }
    finally { setBusy(null); }
  }
  const save = (args: Record<string, unknown>) => rpc<Printer & { credentials?: PrinterCredentials }>('upsert_tenant_printer_v1',
    { p_tenant_id: tenantId, p_model: 'tm_m30ii_h', p_source: 'admin_ui', ...args });
  const add = () => run('add', async () => {
    const printer = await save({ p_printer_id: null, p_label: label.trim(), p_paper_width_mm: Number(paper) });
    if (printer.credentials) setShown({ ...printer.credentials, label: printer.label });
    setLabel('');
    return `Drucker „${printer.label}“ angelegt. Jetzt die Zugangsdaten im Drucker eintragen.`;
  });
  const saveEdit = (printer: Printer) => run(`edit:${printer.id}`, async () => {
    if (!edit) return;
    await save({ p_printer_id: printer.id, p_label: edit.label.trim(), p_paper_width_mm: Number(edit.paper) });
    setEdit(null);
    return 'Gespeichert.';
  });
  const resetPassword = (printer: Printer) => run(`reset:${printer.id}`, async () => {
    const result = await save({ p_printer_id: printer.id, p_label: printer.label, p_paper_width_mm: printer.paperWidthMm, p_reset_password: true });
    if (result.credentials) setShown({ ...result.credentials, label: result.label });
    return 'Neues Passwort erstellt. Das alte gilt nicht mehr: Bitte das neue im Drucker eintragen.';
  });
  const setEnabled = (printer: Printer, enabled: boolean) => run(`enable:${printer.id}`, async () => {
    if (enabled) await save({ p_printer_id: printer.id, p_label: printer.label, p_paper_width_mm: printer.paperWidthMm, p_enabled: true });
    else await rpc('disable_tenant_printer_v1', { p_tenant_id: tenantId, p_printer_id: printer.id, p_source: 'admin_ui' });
    return enabled ? 'Drucker aktiviert. Die Bon-Zuordnung bitte neu wählen.' : 'Drucker deaktiviert: Er bekommt keine Aufträge mehr, seine Zuordnungen sind entfernt.';
  });
  const testPrint = (printer: Printer) => run(`test:${printer.id}`, async () => {
    const result = await rpc<{ queued: boolean }>('enqueue_print_job_v1', { p_tenant_id: tenantId, p_receipt_type: 'test', p_order_id: null, p_printer_id: printer.id, p_source: 'admin_ui' });
    return result.queued ? `Testdruck an „${printer.label}“ geschickt. Der Drucker holt ihn beim nächsten Abruf (alle ${POLL_SECONDS} Sekunden).`
      : 'Ein Testdruck für diesen Drucker wartet schon.';
  });
  const assign = (type: ReceiptType, printerId: string) => run(`assign:${type}`, async () => {
    await rpc('assign_printer_receipt_type_v1', { p_tenant_id: tenantId, p_receipt_type: type, p_printer_id: printerId || null, p_source: 'admin_ui' });
    return 'Zuordnung gespeichert.';
  });
  const jobAction = (jobId: string, action: 'retry' | 'cancel') => run(`${action}:${jobId}`, async () => {
    const result = await rpc<{ queued: boolean }>(action === 'retry' ? 'retry_print_job_v1' : 'cancel_print_job_v1', { p_tenant_id: tenantId, p_job_id: jobId, p_source: 'admin_ui' });
    return action === 'cancel' ? 'Auftrag verworfen.' : result.queued ? 'Wird erneut gedruckt.' : 'Für diesen Bon wartet schon ein Auftrag.';
  });
  const copy = (text: string) => { void navigator.clipboard?.writeText(text).then(() => setMessage('Kopiert.'), () => null); };

  const locked = readOnly || busy !== null;
  const printers = list.printers;
  const labelOf = (id: string) => printers.find(p => p.id === id)?.label ?? 'Drucker';
  return <>
    {message && <Notice tone="info">{message}</Notice>}
    {shown && <Panel className="settings-card" title={`Zugangsdaten für „${shown.label}“`}
      description="Diese Daten im Drucker unter TM-Intelligent → Server Direct Print eintragen (Schritte unten).">
      <Notice tone="warn" title="Das Passwort wird nur jetzt angezeigt.">Bitte gleich im Drucker eintragen. Geht es verloren, hier „Neues Passwort“ wählen.</Notice>
      <dl className="printer-credentials">
        <dt>URL</dt><dd><code>{url}</code> <Button size="sm" variant="ghost" onClick={() => copy(url)}>Kopieren</Button></dd>
        <dt>ID</dt><dd><code>{shown.sdpId}</code> <Button size="sm" variant="ghost" onClick={() => copy(shown.sdpId)}>Kopieren</Button></dd>
        <dt>Passwort</dt><dd><code>{shown.password}</code> <Button size="sm" variant="ghost" onClick={() => copy(shown.password)}>Kopieren</Button></dd>
        <dt>Intervall</dt><dd>{POLL_SECONDS} Sekunden</dd>
      </dl>
      <div className="settings-actions"><span /><Button onClick={() => setShown(null)}>Fertig, im Drucker eingetragen</Button></div>
    </Panel>}

    <Panel className="settings-card" title="Drucker"
      description={`Der Drucker holt seine Aufträge alle ${POLL_SECONDS} Sekunden selbst über das Internet ab (Epson Server Direct Print). Er braucht nur Netzwerk, keine Freigabe im Router.`}>
      <div className="hellocash-rows">
        {printers.map(printer => {
          const badge = printerBadge(printer, now);
          const editing = edit?.id === printer.id;
          return <div className="hellocash-row" key={printer.id}>
            <div><strong>{printer.label}</strong>
              <small>{[MODEL_LABELS[printer.model] ?? printer.model, `${printer.paperWidthMm} mm`, `ID ${printer.sdpId}`].join(' · ')}</small>
              {printer.lastSeenAt && <small>Zuletzt abgefragt {formatSeen(printer.lastSeenAt, now)}</small>}
              {printer.lastResponseCode && <small>Letzte Meldung des Druckers: {printer.lastResponseCode}</small>}
              {editing && edit && <div className="form-grid">
                <Field label="Name">{id => <input id={id} value={edit.label} maxLength={60} disabled={locked} onChange={e => setEdit({ ...edit, label: e.target.value })} />}</Field>
                <Segmented label="Papierbreite" options={PAPER_OPTIONS} value={edit.paper} onChange={value => setEdit({ ...edit, paper: value })} />
              </div>}
            </div>
            <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
            <div className="hellocash-actions">
              {editing ? <>
                <Button size="sm" busy={busy === `edit:${printer.id}`} disabled={locked || !edit?.label.trim()} onClick={() => void saveEdit(printer)}>Speichern</Button>
                <Button size="sm" variant="ghost" onClick={() => setEdit(null)}>Abbrechen</Button>
              </> : <>
                {printer.enabled && <Button size="sm" variant="secondary" busy={busy === `test:${printer.id}`} disabled={locked} onClick={() => void testPrint(printer)}>Testdruck</Button>}
                <Button size="sm" variant="ghost" disabled={locked} onClick={() => setEdit({ id: printer.id, label: printer.label, paper: printer.paperWidthMm === 58 ? '58' : '80' })}>Bearbeiten</Button>
                {printer.enabled && <Button size="sm" variant="ghost" busy={busy === `reset:${printer.id}`} disabled={locked} onClick={() => void resetPassword(printer)}>Neues Passwort</Button>}
                <Button size="sm" variant={printer.enabled ? 'danger' : 'secondary'} busy={busy === `enable:${printer.id}`} disabled={locked}
                  onClick={() => void setEnabled(printer, !printer.enabled)}>{printer.enabled ? 'Deaktivieren' : 'Aktivieren'}</Button>
              </>}
            </div>
          </div>;
        })}
        {loaded && !printers.length && <p className="hellocash-meta">Noch kein Drucker angelegt.</p>}
      </div>
      <div className="form-grid">
        <Field label="Neuer Drucker" hint="Unterstützt: Epson TM-m30II-H mit Netzwerk (LAN oder WLAN-Adapter OT-WL06).">
          {id => <input id={id} value={label} maxLength={60} placeholder="z. B. Theke" disabled={locked} onChange={e => setLabel(e.target.value)} />}
        </Field>
        <Segmented label="Papierbreite" options={PAPER_OPTIONS} value={paper} onChange={setPaper} />
      </div>
      <div className="settings-actions"><span />
        <Button busy={busy === 'add'} disabled={locked || !label.trim()} onClick={() => void add()}>Drucker anlegen</Button>
      </div>
    </Panel>

    <Panel className="settings-card" title="Welcher Drucker druckt was"
      description="Ein Drucker kann alle drei Bons drucken. Ohne Zuordnung druckt der Bon wie bisher über PassPRNT.">
      <Notice tone="info">{ASSIGNMENTS_NOTICE}</Notice>
      <div className="hellocash-rows">
        {RECEIPT_TYPES.map(type => <div className="hellocash-row" key={type.value}>
          <div><strong>{type.label}</strong><small>{type.hint}</small></div>
          <Field label={`Drucker für ${type.label}`}>{id => <Select id={id} value={list.assignments[type.value] ?? ''} disabled={locked}
            onChange={e => void assign(type.value, e.target.value)}>
            <option value="">Kein Netzwerkdrucker (PassPRNT)</option>
            {assignablePrinters(list).map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
          </Select>}</Field>
          <span />
        </div>)}
      </div>
    </Panel>

    <Panel className="settings-card" title="Letzte Druckaufträge" description="Ein Auftrag, der 30 Minuten nicht gedruckt werden konnte, verfällt.">
      <div className="hellocash-rows">
        {list.jobs.map(job => <div className="hellocash-row" key={job.id}>
          <div><strong>{jobTitle(job)}</strong>
            <small>{[labelOf(job.printerId), formatSeen(job.createdAt, now), job.attempts > 1 && `${job.attempts} Versuche`].filter(Boolean).join(' · ')}</small>
            {job.lastError && <small>{job.lastError}</small>}
          </div>
          <StatusBadge tone={JOB_STATUS[job.status].tone}>{JOB_STATUS[job.status].label}</StatusBadge>
          <div className="hellocash-actions">
            {!readOnly && jobActions(job).map(action => <Button key={action} size="sm" variant={action === 'retry' ? 'secondary' : 'ghost'}
              busy={busy === `${action}:${job.id}`} disabled={locked} onClick={() => void jobAction(job.id, action)}>{action === 'retry' ? 'Erneut drucken' : 'Verwerfen'}</Button>)}
          </div>
        </div>)}
        {loaded && !list.jobs.length && <p className="hellocash-meta">Noch keine Druckaufträge.</p>}
      </div>
    </Panel>

    <Panel className="settings-card" title="Einrichtung am Drucker" description="Einmalig, etwa 10 Minuten. Ausführlich in der Anleitung „Epson Netzdruck“.">
      <ol className="hellocash-steps">
        <li>Drucker per <strong>LAN-Kabel</strong> an den Router anschließen (empfohlen) oder den WLAN-Adapter <strong>OT-WL06</strong> einrichten.</li>
        <li>Drucker aus, <strong>FEED gedrückt halten</strong> und einschalten: Das Statusblatt zeigt die <strong>IP-Adresse</strong> und das Modell (TM-m30II-H).</li>
        <li>Im Browser <code>https://&lt;IP-Adresse&gt;</code> öffnen (Epson WebConfig) und unter Zertifikate das <strong>Root-Zertifikat aktualisieren</strong>.</li>
        <li>Unter <strong>TM-Intelligent → Server Direct Print</strong>: aktivieren, URL, ID und Passwort von oben eintragen, Intervall <strong>{POLL_SECONDS} Sekunden</strong>.</li>
        <li><strong>Übernehmen und neu starten</strong>, dann hier „Testdruck“ wählen. Nach spätestens einer Minute steht der Drucker auf „Online“.</li>
      </ol>
    </Panel>
  </>;
}
