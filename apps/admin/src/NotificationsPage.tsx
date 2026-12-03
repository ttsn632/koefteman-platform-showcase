import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { supabase } from './main';
import OpsAlertSettings from './OpsAlertSettings';
import PageHeader from './ui/PageHeader';
import Tabs, { tabPanelProps } from './ui/Tabs';
import ListRow from './ui/ListRow';
import Switch from './ui/Switch';
import Field from './ui/Field';
import StatusBadge from './ui/StatusBadge';
import Notice from './ui/Notice';
import Button from './ui/Button';
import Panel from './ui/Panel';
import DataTable from './ui/DataTable';
import Segmented from './ui/Segmented';
import EmptyState from './ui/EmptyState';
import Icon from './ui/Icon';
import { ACCENTS, PLACEHOLDERS, composeCustomerMail, sampleOrder, unknownPlaceholders, type AccentKey, type MailBusiness } from '../../../supabase/functions/_shared/customer-mail';
import {
  CONFIRMATION_KEYS, NOTIFICATIONS_TABS, REVIEW_LINK_FIELDS, TEMPLATE_LABELS, draftChanged, draftOf, draftPatch, insertToken, notificationsTabKey, sortTemplates, templateMeta,
  linkProblem, type MailDraft, type MailTemplateRow, type NotificationsTab, type ReviewLinkKey,
} from './notificationsModel';

// System → Benachrichtigungen (UX v2): tabs "E-Mails an Kunden" (the eight customer mails: switches, the editor with
// placeholder chips, live preview of the designed mail, "Testmail an mich"), "Absender",
// "Versandprotokoll" and "Betriebsalarme". Every change goes through the same audited RPCs an API client or AI agent
// uses; p_channel records the source.
const db = () => supabase as any;

function initialTab(tenantId: string): NotificationsTab {
  try { const v = localStorage.getItem(notificationsTabKey(tenantId)); return NOTIFICATIONS_TABS.some(t => t.id === v) ? v as NotificationsTab : 'mails'; } catch { return 'mails'; }
}

export default function NotificationsPage({ tenantId }: { tenantId: string }) {
  const [tab, setTab] = useState<NotificationsTab>(() => initialTab(tenantId));
  const [failed, setFailed] = useState<number | null>(null);
  const panelId = useId();
  useEffect(() => { try { localStorage.setItem(notificationsTabKey(tenantId), tab); } catch { /* storage blocked: the tab is not remembered */ } }, [tenantId, tab]);
  useEffect(() => {
    let live = true;
    Promise.resolve(db().rpc('list_order_notifications_v1', { p_tenant_id: tenantId, p_filter: 'failed', p_limit: 200 }))
      .then((r: any) => { if (live) setFailed(r?.error ? null : (r?.data ?? []).length); }, () => {});
    return () => { live = false; };
  }, [tenantId, tab]);
  const tabs = NOTIFICATIONS_TABS.map(t => ({ ...t, count: t.id === 'log' && failed ? failed : null }));
  return <div className="notifications-page">
    <PageHeader title="Benachrichtigungen" description="E-Mails an Kunden, Versandprotokoll und Alarme für dich." />
    <Tabs label="Benachrichtigungen" tabs={tabs} value={tab} onChange={setTab} panelId={panelId} />
    <section className="notifications-section" {...tabPanelProps(panelId, tab)}>
      {tab === 'mails' && <CustomerMails tenantId={tenantId} />}
      {tab === 'sender' && <div className="notifications-narrow"><SenderSettings tenantId={tenantId} /><ReviewLinkSettings tenantId={tenantId} /></div>}
      {tab === 'log' && <NotificationLog tenantId={tenantId} onFailed={setFailed} />}
      {tab === 'alerts' && <div className="notifications-narrow"><OpsAlertSettings tenantId={tenantId} /></div>}
    </section>
  </div>;
}

// ---- E-Mails an Kunden ------------------------------------------------------------------------------------------
type Scheme = 'light' | 'dark';

function CustomerMails({ tenantId }: { tenantId: string }) {
  const [rows, setRows] = useState<MailTemplateRow[]>([]);
  const [business, setBusiness] = useState<MailBusiness | null>(null);
  const [error, setError] = useState('');
  const [open, setOpen] = useState('order_confirmed');
  const [drafts, setDrafts] = useState<Record<string, MailDraft>>({});
  const [busy, setBusy] = useState<'save' | 'test' | string | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  const [scheme, setScheme] = useState<Scheme>('light');
  // Where a placeholder chip goes: the last cursor or selection in subject or text; at the end of the text before that.
  const cursor = useRef<{ field: 'subject' | 'body'; start: number; end: number } | null>(null);
  const track = (field: 'subject' | 'body') => (e: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => {
    cursor.current = { field, start: e.currentTarget.selectionStart ?? e.currentTarget.value.length, end: e.currentTarget.selectionEnd ?? e.currentTarget.value.length };
  };
  const subjectRef = useRef<HTMLInputElement>(null);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    let live = true;
    Promise.resolve(db().rpc('get_customer_mail_templates_v1', { p_tenant_id: tenantId, p_channel: 'admin_ui' })).then((r: any) => {
      if (!live) return;
      if (r.error) { setError(r.error.code === '42501' ? 'Nur Inhaber und Admins können die E-Mails an Kunden ändern.' : r.error.message); return; }
      setRows(sortTemplates(r.data?.templates ?? [])); setBusiness(r.data?.business ?? null);
    }, () => live && setError('Die Vorlagen konnten nicht geladen werden.'));
    return () => { live = false; };
  }, [tenantId]);

  const row = rows.find(r => r.key === open) ?? rows[0];
  const draft = row ? drafts[row.key] ?? draftOf(row) : null;
  const setDraft = (patch: Partial<MailDraft>) => row && draft && setDrafts(d => ({ ...d, [row.key]: { ...draft, ...patch } }));
  const unknown = draft ? unknownPlaceholders(`${draft.subject}\n${draft.body}`) : [];
  const confirmation = !!row && CONFIRMATION_KEYS.includes(row.key);
  const preview = useMemo(() => row && draft && business ? composeCustomerMail({
    template: { key: row.key, subject: draft.subject, body: draft.body, accent: draft.accent, showSummary: draft.showSummary },
    order: sampleOrder(), business, scheme,
  }) : null, [row, draft, business, scheme]);

  function replaceRow(next: MailTemplateRow) { setRows(rs => rs.map(r => r.key === next.key ? next : r)); }
  async function save(patch: Record<string, unknown>, key: string) {
    const { data, error: e } = await db().rpc('set_customer_mail_template_v1', { p_tenant_id: tenantId, p_key: key, p_template: patch, p_channel: 'admin_ui' });
    if (e) throw new Error(e.code === '22023' ? `Nicht gespeichert: ${e.message}` : e.message);
    replaceRow(data as MailTemplateRow);
    return data as MailTemplateRow;
  }
  async function toggle(t: MailTemplateRow, enabled: boolean) {
    setBusy(t.key); setMessage(null);
    try { await save({ enabled }, t.key); setMessage({ tone: 'ok', text: `${TEMPLATE_LABELS[t.key]}: ${enabled ? 'wird gesendet' : 'aus'}.` }); }
    catch (e) { setMessage({ tone: 'danger', text: (e as Error).message }); }
    setBusy(null);
  }
  async function saveDraft() {
    if (!row || !draft) return;
    setBusy('save'); setMessage(null);
    try {
      const next = await save(draftPatch(row, draft), row.key);
      setDrafts(d => { const { [next.key]: _, ...rest } = d; return rest; });
      setMessage({ tone: 'ok', text: 'Gespeichert. Die nächste E-Mail geht so raus.' });
    } catch (e) { setMessage({ tone: 'danger', text: (e as Error).message }); }
    setBusy(null);
  }
  async function testMail() {
    if (!row || !draft) return;
    setBusy('test'); setMessage(null);
    try {
      const token = (await db().auth.getSession()).data.session?.access_token;
      if (!token) throw new Error('Bitte melde dich erneut an.');
      const res = await fetch('/api/notifications/test-mail', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ tenantId, templateKey: row.key, subject: draft.subject, body: draft.body, accent: draft.accent, showSummary: draft.showSummary, source: 'admin_ui' }) });
      const payload = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(payload.error ?? 'Die Testmail konnte nicht verschickt werden.');
      setMessage({ tone: 'ok', text: `Testmail an ${payload.to} verschickt.` });
    } catch (e) { setMessage({ tone: 'danger', text: (e as Error).message }); }
    setBusy(null);
  }
  function chip(token: string) {
    if (!draft) return;
    const field = cursor.current?.field ?? 'body', el = field === 'subject' ? subjectRef.current : bodyRef.current;
    const value = draft[field], start = Math.min(cursor.current?.start ?? value.length, value.length), end = Math.min(cursor.current?.end ?? value.length, value.length);
    const next = insertToken(value, start, end, token);
    setDraft({ [field]: next.value } as Partial<MailDraft>);
    cursor.current = { field, start: next.cursor, end: next.cursor };
    setTimeout(() => { el?.focus(); el?.setSelectionRange(next.cursor, next.cursor); }, 0);
  }

  if (error) return <Notice tone="warn">{error}</Notice>;
  if (!row || !draft) return <EmptyState title="Vorlagen werden geladen …" />;
  const dirty = draftChanged(row, draft);
  return <div className="mail-split">
    <div className="mail-list" role="list" aria-label="E-Mails an Kunden">
      {rows.map(t => <div role="listitem" key={t.key}><ListRow selected={t.key === row.key} onClick={() => { setOpen(t.key); setMessage(null); }}
        leading={<span className="mail-thumb"><Icon name="newsletter" size={16} /></span>}
        title={TEMPLATE_LABELS[t.key] ?? t.key} meta={`${templateMeta(t)}${drafts[t.key] && draftChanged(t, drafts[t.key]) ? ' · ungespeichert' : ''}`}
        trailing={t.mandatory ? <StatusBadge tone="neutral">immer</StatusBadge>
          : <Switch label={<span className="sr-only">{TEMPLATE_LABELS[t.key]} senden</span>} checked={t.enabled} disabled={busy === t.key} onChange={e => void toggle(t, e.target.checked)} />} /></div>)}
    </div>
    <div className="mail-editor-col">
      <Panel className="mail-editor" title={TEMPLATE_LABELS[row.key]} description={row.mandatory ? 'Pflicht: wird immer gesendet.' : row.enabled ? 'Optional · wird gesendet.' : 'Optional · ausgeschaltet.'}
        actions={<StatusBadge tone={row.mandatory ? 'neutral' : row.enabled ? 'ok' : 'neutral'}>{row.mandatory ? 'Pflicht' : row.enabled ? 'An' : 'Aus'}</StatusBadge>}>
        <div className="mail-form">
          <Field label="Betreff">{(id, d) => <input id={id} aria-describedby={d} ref={subjectRef} value={draft.subject} maxLength={200}
            onSelect={track('subject')} onChange={e => setDraft({ subject: e.target.value.replace(/[\r\n]+/g, ' ') })} />}</Field>
          <Field label="Text" error={unknown.length ? `Unbekannter Platzhalter: ${unknown.map(u => `{{${u}}}`).join(', ')}` : undefined}
            hint="Logo, Schrift, Bestellnummer, Bestellübersicht und Impressum fügt das System selbst ein.">
            {(id, d) => <textarea id={id} aria-describedby={d} ref={bodyRef} rows={9} value={draft.body} maxLength={5000}
              onSelect={track('body')} onChange={e => setDraft({ body: e.target.value })} />}</Field>
          <div className="mail-chips" role="group" aria-label="Platzhalter einfügen">
            <span className="mail-chips-label">Platzhalter</span>
            {PLACEHOLDERS.map(p => <button key={p.token} type="button" className="mail-chip" title={p.label} onClick={() => chip(p.token)}>{`{{${p.token}}}`}</button>)}
          </div>
          <div className="mail-style">
            <div className="mail-accents" role="radiogroup" aria-label="Akzentfarbe">
              <span className="mail-chips-label">Akzentfarbe</span>
              {(Object.keys(ACCENTS) as AccentKey[]).map(k => <button key={k} type="button" role="radio" aria-checked={draft.accent === k} className="mail-accent"
                title={ACCENTS[k].label} onClick={() => setDraft({ accent: k })}><span className="mail-swatch" style={{ background: ACCENTS[k].light }} aria-hidden="true" />{ACCENTS[k].label}</button>)}
            </div>
            <Switch label="Bestellübersicht zeigen" description={confirmation ? 'Bei Eingangsbestätigungen immer dabei.' : 'Artikel, Summe und MwSt. als Block in der E-Mail.'}
              checked={confirmation || draft.showSummary} disabled={confirmation} onChange={e => setDraft({ showSummary: e.target.checked })} />
          </div>
        </div>
        <div className="mail-preview">
          <div className="mail-preview-head"><span className="mail-chips-label">Vorschau mit Beispielbestellung</span>
            <Segmented label="Darstellung der Vorschau" value={scheme} onChange={setScheme} options={[{ value: 'light', label: 'Hell' }, { value: 'dark', label: 'Dunkel' }]} /></div>
          {preview && <div className="mail-preview-subject"><small>Betreff</small> {preview.subject}</div>}
          {preview && <iframe className="mail-preview-frame" title="Vorschau der E-Mail" sandbox="" srcDoc={preview.html} />}
        </div>
        {message && <Notice tone={message.tone}>{message.text}</Notice>}
        <div className="mail-actions">
          <Button variant="ghost" disabled={draft.subject === row.defaultSubject && draft.body === row.defaultBody}
            onClick={() => setDraft({ subject: row.defaultSubject, body: row.defaultBody })}>Standardtext</Button>
          <Button variant="secondary" icon="send" busy={busy === 'test'} disabled={!!unknown.length || !draft.subject.trim() || !draft.body.trim()} onClick={() => void testMail()}>Testmail an mich</Button>
          <Button busy={busy === 'save'} disabled={!dirty || !!unknown.length || !draft.subject.trim() || !draft.body.trim()} onClick={() => void saveDraft()}>Speichern</Button>
        </div>
      </Panel>
    </div>
  </div>;
}

// ---- Absender ---------------------------------------------------------------------------------------------------
type Sender = { senderName: string; senderEmail: string; replyToEmail: string; brandName: string; restaurantEmail: string; timezone: string };
const emptySender: Sender = { senderName: '', senderEmail: '', replyToEmail: '', brandName: '', restaurantEmail: '', timezone: '' };

function SenderSettings({ tenantId }: { tenantId: string }) {
  const [form, setForm] = useState<Sender>(emptySender);
  const [domain, setDomain] = useState<string | null>(null);
  const [canEdit, setCanEdit] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'danger' | 'warn'; text: string } | null>(null);
  useEffect(() => {
    Promise.resolve(db().rpc('get_tenant_notification_settings_v1', { p_tenant_id: tenantId })).then((r: any) => {
      if (r.error) { setCanEdit(false); setMessage({ tone: 'warn', text: r.error.code === '42501' ? 'Nur Inhaber und Admins können den Absender ändern.' : r.error.message }); return; }
      const d = r.data; setCanEdit(true);
      setForm({ senderName: d.senderName ?? '', senderEmail: d.senderEmail ?? '', replyToEmail: d.replyToEmail ?? '', brandName: d.brandName ?? '', restaurantEmail: d.restaurantEmail ?? '', timezone: d.timezone ?? '' });
      setDomain(d.domainStatus === 'verified' ? d.emailDomain : null);
    });
  }, [tenantId]);
  async function save() {
    setSaving(true); setMessage(null);
    const { error } = await db().rpc('set_tenant_notification_settings_v1', { p_tenant_id: tenantId, p_channel: 'admin_ui', p_settings: form });
    setMessage(error ? { tone: 'danger', text: error.message } : { tone: 'ok', text: 'Absender gespeichert.' });
    setSaving(false);
  }
  const field = (key: keyof Sender, label: string, placeholder = '') => <Field label={label}>{id =>
    <input id={id} value={form[key]} placeholder={placeholder} disabled={!canEdit} onChange={e => setForm({ ...form, [key]: e.target.value })} />}</Field>;
  return <Panel title="Absender" description="So erscheinen die E-Mails an deine Kunden im Postfach.">
    {domain ? <Notice tone="ok">Domain <strong>{domain}</strong> ist bestätigt. Die Absenderadresse muss auf dieser Domain liegen.</Notice>
      : <Notice tone="warn">Für deine Absenderadresse ist noch keine Domain bestätigt. Bis dahin wird der Plattform-Absender verwendet, sofern eingerichtet.</Notice>}
    <div className="mail-sender-grid">
      {field('senderName', 'Absendername', 'z. B. dein Restaurantname')}{field('senderEmail', 'Absenderadresse', 'bestellung@deine-domain.de')}
      {field('replyToEmail', 'Antwortadresse (optional)')}{field('brandName', 'Markenname in den E-Mails')}
      {field('restaurantEmail', 'Hinweise an das Restaurant')}{field('timezone', 'Zeitzone', 'Europe/Berlin')}
    </div>
    {message && <Notice tone={message.tone}>{message.text}</Notice>}
    <div className="mail-actions"><Button busy={saving} disabled={!canEdit} onClick={() => void save()}>Absender speichern</Button></div>
  </Panel>;
}

// ---- Bewertung & Social Media -------------------------------------------------------------------------------------
// The links of the block "Hat's geschmeckt?" in the mails "Geliefert" and "Abholbereit" (docs/ORDER_NOTIFICATIONS.md).
// Saved through the same RPC as the sender, only these four keys; an empty field removes the link from the mails.
type ReviewLinks = Record<ReviewLinkKey, string>;
const emptyLinks: ReviewLinks = { googleReviewUrl: '', googleProfileUrl: '', instagramUrl: '', tiktokUrl: '' };

function ReviewLinkSettings({ tenantId }: { tenantId: string }) {
  const [form, setForm] = useState<ReviewLinks>(emptyLinks);
  const [canEdit, setCanEdit] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  useEffect(() => {
    Promise.resolve(db().rpc('get_tenant_notification_settings_v1', { p_tenant_id: tenantId })).then((r: any) => {
      if (r.error) { setCanEdit(false); return; }
      setCanEdit(true);
      setForm(Object.fromEntries(REVIEW_LINK_FIELDS.map(f => [f.key, r.data?.[f.key] ?? ''])) as ReviewLinks);
    });
  }, [tenantId]);
  const problems = Object.fromEntries(REVIEW_LINK_FIELDS.map(f => [f.key, linkProblem(form[f.key])])) as Record<ReviewLinkKey, string | null>;
  const invalid = Object.values(problems).some(Boolean);
  async function save() {
    setSaving(true); setMessage(null);
    const p_settings = Object.fromEntries(REVIEW_LINK_FIELDS.map(f => [f.key, form[f.key].trim() || null]));
    const { error } = await db().rpc('set_tenant_notification_settings_v1', { p_tenant_id: tenantId, p_channel: 'admin_ui', p_settings });
    setMessage(error ? { tone: 'danger', text: error.message } : { tone: 'ok', text: 'Links gespeichert.' });
    setSaving(false);
  }
  return <Panel title="Bewertung & Social Media"
    description="Erscheinen in den E-Mails „Geliefert“ und „Abholbereit“ unter „Hat’s geschmeckt?“: ein Knopf zur Google-Bewertung und Links zu deinen Profilen. Leere Felder werden nicht gezeigt.">
    <div className="mail-sender-grid">
      {REVIEW_LINK_FIELDS.map(f => <Field key={f.key} label={f.label} error={problems[f.key]}>{(id, describedBy) =>
        <input id={id} type="url" inputMode="url" value={form[f.key]} placeholder={f.placeholder} disabled={!canEdit} aria-describedby={describedBy}
          aria-invalid={problems[f.key] ? true : undefined} onChange={e => setForm({ ...form, [f.key]: e.target.value })} />}</Field>)}
    </div>
    {message && <Notice tone={message.tone}>{message.text}</Notice>}
    <div className="mail-actions"><Button busy={saving} disabled={!canEdit || invalid} onClick={() => void save()}>Links speichern</Button></div>
  </Panel>;
}

// ---- Versandprotokoll -------------------------------------------------------------------------------------------
type LogFilter = 'attention' | 'failed' | 'all';
type LogRow = { id: string; orderNumber: string; event: string; state: 'sent' | 'skipped' | 'pending' | 'retrying' | 'failed'; attempts: number; lastError: string | null; createdAt: string; nextAttemptAt: string | null };
const EVENT_LABELS: Record<string, string> = { ...TEMPLATE_LABELS, order_ready: 'Fertig', payment_late_confirmed: 'Zahlung verspätet bestätigt (an Restaurant)', payment_on_cancelled_order: 'Zahlung für stornierte Bestellung (an Restaurant)' };
const STATE: Record<LogRow['state'], [string, 'ok' | 'neutral' | 'warn' | 'danger']> = {
  sent: ['Gesendet', 'ok'], skipped: ['Übersprungen', 'neutral'], pending: ['Wartet', 'warn'], retrying: ['Neuer Versuch geplant', 'warn'], failed: ['Fehlgeschlagen', 'danger'],
};
const ERRORS: Record<string, string> = {
  no_customer_email: 'keine Kunden-E-Mail', sender_not_configured: 'Absender nicht eingerichtet', no_restaurant_email: 'keine Restaurant-E-Mail hinterlegt',
  max_attempts: 'maximale Anzahl Versuche erreicht', dispatch_unreachable: 'Versanddienst nicht erreichbar', disabled_by_tenant: 'Vorlage ausgeschaltet',
  resend_unreachable: 'Mail-Anbieter nicht erreichbar', payload_unavailable: 'Daten nicht abrufbar', order_not_found: 'Bestellung nicht gefunden',
  missing_eta: 'keine Fertigzeit gesetzt', legacy_unprocessed: 'vor der Umstellung nicht zugestellt, nur manuell erneut senden',
};
const errorText = (v: string | null) => !v ? '' : ERRORS[v] ?? (v.startsWith('resend_') ? `Mail-Anbieter meldet Fehler ${v.slice(7)}` : v);
const when = (v: string | null) => v ? new Intl.DateTimeFormat('de-DE', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(v)) : '';

function NotificationLog({ tenantId, onFailed }: { tenantId: string; onFailed: (n: number) => void }) {
  const [filter, setFilter] = useState<LogFilter>('attention');
  const [rows, setRows] = useState<LogRow[]>([]);
  const [sweeper, setSweeper] = useState<{ active: boolean; lastRunAt: string | null } | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  async function load(next = filter) {
    const { data, error } = await db().rpc('list_order_notifications_v1', { p_tenant_id: tenantId, p_filter: next, p_limit: 100 });
    if (error) { setMessage(error.message); return; }
    setRows(data ?? []);
    if (next === 'failed') onFailed((data ?? []).length);
    const status = await db().rpc('get_order_notification_sweeper_status_v1', { p_tenant_id: tenantId });
    setSweeper(status.error ? null : status.data);
  }
  useEffect(() => { setMessage(''); void load(); }, [tenantId]);
  async function retry(row: LogRow) {
    setBusy(row.id); setMessage('');
    const { data, error } = await db().rpc('retry_order_notification_v1', { p_tenant_id: tenantId, p_outbox_id: row.id, p_channel: 'admin_ui' });
    await load();
    setMessage(error ? error.message : !data ? 'Diese Benachrichtigung kann nicht erneut gesendet werden.'
      : sweeper?.active ? 'Erneut senden vorgemerkt. Sie wird mit dem nächsten Versanddurchlauf gesendet.'
      : 'Erneut senden vorgemerkt. Der automatische Versand ist nicht aktiv, daher wird sie erst gesendet, sobald er eingeschaltet ist.');
    setBusy(null);
  }
  return <div className="notifications-log">
    <Notice tone={sweeper?.active ? 'ok' : 'warn'}>{!sweeper ? 'Status des automatischen Versands unbekannt.' : sweeper.active
      ? `Automatischer Versand aktiv (letzter Lauf ${when(sweeper.lastRunAt)}). Fehlgeschlagene E-Mails werden bis zu sechsmal versucht.`
      : `Automatischer Versand nicht aktiv (${sweeper.lastRunAt ? `letzter Lauf ${when(sweeper.lastRunAt)}` : 'noch nie gelaufen'}). Fehlgeschlagene E-Mails werden derzeit nicht automatisch erneut versucht.`}</Notice>
    {message && <Notice tone="info">{message}</Notice>}
    <DataTable toolbar={<Segmented label="Filter" value={filter} onChange={v => { setFilter(v); void load(v); }}
      options={[{ value: 'attention', label: 'Nicht zugestellt' }, { value: 'failed', label: 'Fehlgeschlagen' }, { value: 'all', label: 'Alle' }]} />}
      foot={`${rows.length} Einträge`}>
      {rows.length ? <table className="tbl tbl-stack"><thead><tr><th>Bestellung</th><th>Ereignis</th><th>Zeit</th><th>Status</th><th className="w0"><span className="sr-only">Aktionen</span></th></tr></thead>
        <tbody>{rows.map(r => <tr key={r.id}>
          <td className="strong">Nr. {r.orderNumber}</td><td>{EVENT_LABELS[r.event] ?? r.event}</td>
          <td className="m-inline tnum">{when(r.createdAt)}{r.attempts > 1 ? ` · ${r.attempts} Versuche` : ''}</td>
          <td className="m-right"><StatusBadge tone={STATE[r.state][1]}>{STATE[r.state][0]}{r.lastError ? ` · ${errorText(r.lastError)}` : ''}</StatusBadge></td>
          <td className="w0">{(r.state === 'failed' || r.state === 'pending' || r.state === 'retrying')
            && <Button variant="secondary" size="sm" busy={busy === r.id} onClick={() => void retry(r)}>Erneut senden</Button>}</td>
        </tr>)}</tbody></table>
        : <EmptyState compact icon="ok" title="Keine Einträge." />}
    </DataTable>
  </div>;
}
