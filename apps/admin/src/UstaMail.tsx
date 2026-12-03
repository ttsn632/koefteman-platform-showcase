import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ANALYSIS_NOTES, MAIL_CATEGORY_LABELS, MAIL_TEXT_DAYS, fromLine, inboxMails, openReplyDraft, refusalText,
  type MailDraft, type MailOverview, type ReceivedMail,
} from './ustaMailModel';
import {
  composeMail, discardMailDraft, loadAttachableDocuments, loadMailOverview, loadMailText, saveMailDraft, sendMailDraft, setMailDone,
  type AttachableDocument, type DraftEdit,
} from './ustaMailClient';
import { isManager, type Role } from './roleModel';
import Button from './ui/Button';
import DataTable from './ui/DataTable';
import EmptyState from './ui/EmptyState';
import Icon from './ui/Icon';
import MailDraftCard from './ui/MailDraftCard';
import Notice from './ui/Notice';
import PageHeader from './ui/PageHeader';
import Panel from './ui/Panel';
import StatusBadge from './ui/StatusBadge';
import Tabs, { tabPanelProps } from './ui/Tabs';

// E-Mails (docs/USTA_MAIL.md): the business's mailbox as Usta read it (Eingang: sender, subject, Usta's short summary
// and category; the text for 30 days), Usta's and the person's drafts (Entwürfe, each as the draft card with "Senden" /
// "Bearbeiten" / "Verwerfen") and the send log (Gesendet). Owners and admins; the area E-Mails is switched on by the
// platform on the owner's word (default off). The mail itself still arrives unchanged in the business's mailbox.

type Tab = 'inbox' | 'drafts' | 'log';
const PANEL = 'usta-mail-panel';
const when = (iso: string | null) => {
  if (!iso) return '';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' });
};

export default function UstaMail({ db, tenantId, role }: { db: any; tenantId: string; role: Role | null }) {
  const [overview, setOverview] = useState<MailOverview | null>(null);
  const [loadError, setLoadError] = useState('');
  const [tab, setTab] = useState<Tab>('inbox');
  const [showSilent, setShowSilent] = useState(false);
  const [texts, setTexts] = useState<Record<string, string | null>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [attachable, setAttachable] = useState<AttachableDocument[] | undefined>(undefined);
  const [composing, setComposing] = useState(false);
  const [instruction, setInstruction] = useState('');
  const [note, setNote] = useState('');

  const reload = useCallback(async () => {
    const r = await loadMailOverview(db, tenantId);
    if (r.ok) { setOverview(r.value); setLoadError(''); } else setLoadError(r.error);
  }, [db, tenantId]);
  useEffect(() => { setOverview(null); void reload(); }, [reload]);
  useEffect(() => {
    if (!overview?.enabled) return;
    void loadAttachableDocuments(db, tenantId).then(r => setAttachable(r.ok ? r.value : undefined));
  }, [db, tenantId, overview?.enabled]);

  const mark = (key: string, on: boolean) => setBusy(b => ({ ...b, [key]: on }));
  const fail = (key: string, error: string | null) => setErrors(e => { const next = { ...e }; if (error) next[key] = error; else delete next[key]; return next; });
  const putDraft = (d: MailDraft) => setOverview(o => o && {
    ...o,
    drafts: d.status === 'draft' || d.status === 'sending' || d.status === 'failed' ? [d, ...o.drafts.filter(x => x.id !== d.id)] : o.drafts.filter(x => x.id !== d.id),
    log: d.status === 'sent' || d.status === 'failed' ? [d, ...o.log.filter(x => x.id !== d.id)] : o.log,
    mails: d.status === 'sent' && d.mailId ? o.mails.map(m => m.id === d.mailId ? { ...m, status: 'done' } : m) : o.mails,
  });
  // True when the action went through (the card leaves "Bearbeiten" only then).
  const run = async (key: string, action: () => Promise<{ ok: true; value: MailDraft } | { ok: false; error: string; draft?: MailDraft | null }>) => {
    if (busy[key]) return false;
    mark(key, true); fail(key, null);
    let done = false;
    try {
      const r = await action();
      if (r.ok) { putDraft(r.value); done = true; } else { if (r.draft) putDraft(r.draft); fail(key, r.error); }
    } catch { fail(key, refusalText(null)); }
    mark(key, false);
    return done;
  };

  const showText = async (mail: ReceivedMail) => {
    if (mail.id in texts) { setTexts(t => { const next = { ...t }; delete next[mail.id]; return next; }); return; }
    const r = await loadMailText(db, tenantId, mail.id);
    if (r.ok) setTexts(t => ({ ...t, [mail.id]: r.value.text })); else fail(mail.id, r.error);
  };
  // Usta's stored reply draft for this mail first (no new model call, no second draft); only without one Usta writes it.
  const draftReply = async (mail: ReceivedMail) => {
    const key = `reply-${mail.id}`;
    if (busy[key]) return;
    if (overview && openReplyDraft(overview.drafts, mail.id)) { fail(mail.id, null); setTab('drafts'); return; }
    mark(key, true); fail(mail.id, null);
    const r = await composeMail(db, tenantId, { mailId: mail.id });
    mark(key, false);
    if (!r.ok) { fail(mail.id, r.error); return; }
    if (r.value.draft) { putDraft(r.value.draft); setTab('drafts'); } else fail(mail.id, r.value.answer || refusalText(null));
  };
  const toggleDone = async (mail: ReceivedMail) => {
    const done = mail.status !== 'done';
    const r = await setMailDone(db, tenantId, mail.id, done);
    if (!r.ok) { fail(mail.id, r.error); return; }
    setOverview(o => o && { ...o, mails: o.mails.map(m => m.id === mail.id ? { ...m, status: done ? 'done' : 'open' } : m) });
  };
  const draftNew = async () => {
    const text = instruction.trim();
    if (!text || busy.compose) return;
    mark('compose', true); setNote('');
    const r = await composeMail(db, tenantId, { instruction: text });
    mark('compose', false);
    if (!r.ok) { setNote(r.error); return; }
    if (r.value.draft) { putDraft(r.value.draft); setInstruction(''); setComposing(false); } else setNote(r.value.answer);
  };
  const saveNew = async (edit: DraftEdit) => {
    mark('new', true); setNote('');
    const r = await saveMailDraft(db, tenantId, null, null, edit);
    mark('new', false);
    if (r.ok) { putDraft(r.value); setComposing(false); } else setNote(r.error);
    return r.ok;
  };

  const inbox = useMemo(() => inboxMails(overview?.mails ?? [], showSilent), [overview, showSilent]);
  const silentCount = (overview?.mails ?? []).filter(m => m.silent).length;
  const openCount = (overview?.mails ?? []).filter(m => !m.silent && m.status === 'open').length;
  const blank: MailDraft = useMemo(() => ({ id: 'new', mailId: null, status: 'draft', from: overview?.settings?.fromAddress ?? '', fromName: overview?.settings?.fromName ?? null,
    to: [], cc: [], bcc: null, sentCopyTo: overview?.settings?.sentCopyTo ?? null, subject: '', body: '', attachments: [], inReplyTo: false, source: 'admin_ui',
    createdAt: null, updatedAt: null, sentAt: null, errorCode: null, masked: false }), [overview?.settings]);
  const writable = !!overview?.enabled && !overview.masked;

  if (!isManager(role)) return <EmptyState title="E-Mails sind nur für Inhaber und Admins." />;
  return <div className="usta-mail">
    <PageHeader title="E-Mails" description="Was Usta in eurem Postfach gelesen hat, seine Entwürfe und was gesendet wurde. Gesendet wird nur mit deinem Klick."
      actions={writable && overview?.settings ? <Button icon="plus" onClick={() => { setComposing(c => !c); setNote(''); }}>Neue E-Mail</Button> : undefined} />
    {loadError && <Notice tone="danger" title="Die E-Mails konnten nicht geladen werden.">{loadError}</Notice>}
    {overview && !overview.enabled && <Notice tone="info" title="E-Mails mit Usta sind für diesen Betrieb ausgeschaltet.">
      Eure E-Mails kommen wie bisher im Postfach an. Einschalten macht die Plattform auf Wort des Inhabers; dann liest Usta mit, fasst neue E-Mails kurz
      zusammen und schreibt Entwürfe, die du hier oder im Chat mit „Senden“ abschickst.</Notice>}
    {overview?.masked && <Notice tone="info" title="Vorführ-Modus: E-Mails sind ausgeblendet.">
      Absender, Empfänger, Betreffe, Zusammenfassungen und Texte sind unkenntlich. Usta entwirft und sendet im Vorführ-Modus keine E-Mails.</Notice>}
    {overview?.enabled && !overview.settings && <Notice tone="warn" title="Noch kein Absender eingerichtet.">Senden geht erst, wenn die Plattform den Absender des Betriebs eingetragen hat.</Notice>}
    {writable && composing && <Panel title="Neue E-Mail" description="Mit Usta entwerfen oder selbst schreiben. Gesendet wird erst mit „Senden“.">
      <div className="usta-mail-compose">
        <label className="usta-mail-instruction"><span>Usta schreibt für dich</span>
          <textarea rows={2} maxLength={2000} value={instruction} placeholder="z. B. Schreib Le Patron, dass wir am Freitag die doppelte Menge Hack brauchen."
            onChange={e => setInstruction(e.target.value)} /></label>
        <Button icon="sparkles" variant="secondary" busy={!!busy.compose} disabled={!instruction.trim() || !!busy.compose} onClick={() => void draftNew()}>Mit Usta entwerfen</Button>
      </div>
      <MailDraftCard startEditing draft={blank} busy={!!busy.new} error={note || null} attachable={attachable}
        onSave={saveNew} onDiscard={() => setComposing(false)} />
    </Panel>}
    {overview && <>
      <Tabs label="E-Mails" panelId={PANEL} value={tab} onChange={setTab}
        tabs={[{ id: 'inbox', label: 'Eingang', count: openCount || null }, { id: 'drafts', label: 'Entwürfe', count: overview.drafts.length || null },
          { id: 'log', label: 'Gesendet', count: null }]} />
      <div {...tabPanelProps(PANEL, tab)}>
        {tab === 'inbox' && <>
          {silentCount > 0 && <label className="usta-mail-silent"><input type="checkbox" checked={showSilent} onChange={e => setShowSilent(e.target.checked)} />
            Werbung, Newsletter und Spam zeigen ({silentCount})</label>}
          {!inbox.length ? <EmptyState icon="inbox" title={overview.enabled ? 'Noch keine E-Mails gelesen.' : 'Keine E-Mails.'}>
            Neue E-Mails an eure Adressen erscheinen hier mit Ustas kurzer Zusammenfassung.</EmptyState>
            : <ul className="usta-mail-list">{inbox.map(m => <li key={m.id} className={`usta-mail-item${m.status === 'done' ? ' is-done' : ''}`}>
              <div className="usta-mail-item-head">
                <b>{fromLine(m)}</b>
                <StatusBadge tone={m.silent ? 'neutral' : m.category === 'complaint' || m.category === 'authority' ? 'warn' : 'agent'}>{MAIL_CATEGORY_LABELS[m.category]}</StatusBadge>
                {m.status === 'done' && <StatusBadge tone="ok">Erledigt</StatusBadge>}
                <small>{when(m.receivedAt)}</small>
              </div>
              <div className="usta-mail-subject">{m.subject || '(ohne Betreff)'}</div>
              {m.summary && <p className="usta-mail-summary"><Icon name="sparkles" size={14} /><span>{m.summary}</span></p>}
              {ANALYSIS_NOTES[m.analysis] && <p className="usta-mail-note">{ANALYSIS_NOTES[m.analysis]}</p>}
              {m.attachmentNames.length > 0 && <p className="usta-mail-note"><Icon name="attach" size={14} /> {m.attachmentNames.join(', ')}</p>}
              {m.id in texts && (texts[m.id] === null ? <p className="usta-mail-note">Der Text ist nach {MAIL_TEXT_DAYS} Tagen gelöscht; die E-Mail liegt weiter in eurem Postfach.</p>
                : <pre className="mail-card-body">{texts[m.id]}</pre>)}
              {errors[m.id] && <p className="usta-mail-error" role="alert">{errors[m.id]}</p>}
              {overview.enabled && <div className="usta-mail-actions">
                {writable && !m.silent && m.category !== 'invoice' && <Button size="sm" icon="sparkles" busy={!!busy[`reply-${m.id}`]} disabled={!!busy[`reply-${m.id}`] || !overview.settings}
                  onClick={() => void draftReply(m)}>Antwort entwerfen</Button>}
                {writable && m.hasText && <Button size="sm" variant="secondary" onClick={() => void showText(m)}>{m.id in texts ? 'Text ausblenden' : 'Text anzeigen'}</Button>}
                <Button size="sm" variant="ghost" onClick={() => void toggleDone(m)}>{m.status === 'done' ? 'Wieder öffnen' : 'Erledigt'}</Button>
              </div>}
            </li>)}</ul>}
        </>}
        {tab === 'drafts' && (!overview.drafts.length ? <EmptyState icon="inbox" title="Keine offenen Entwürfe.">Bitte Usta im Chat, z. B. „Antworte Le Patron, dass Freitag passt“, oder entwirf hier eine Antwort.</EmptyState>
          : <div className="usta-mail-drafts">{overview.drafts.map(d => <MailDraftCard key={d.id} draft={d} busy={!!busy[d.id]} error={errors[d.id] ?? null} attachable={attachable}
            onSend={() => void run(d.id, () => sendMailDraft(db, tenantId, d.id))}
            onSave={edit => run(d.id, () => saveMailDraft(db, tenantId, d.id, d.mailId, edit))}
            onDiscard={() => void run(d.id, () => discardMailDraft(db, tenantId, d.id))} />)}</div>)}
        {tab === 'log' && (!overview.log.length ? <EmptyState icon="inbox" title="Noch nichts gesendet." />
          : <DataTable foot={`${overview.log.length} E-Mails · Kopie jeder gesendeten E-Mail geht an ${overview.settings?.sentCopyTo ?? 'die Gesendet-Ablage'}`}>
            <table className="tbl tbl-stack"><thead><tr><th>Gesendet</th><th>An</th><th>Betreff</th><th>Anhänge</th><th>Status</th></tr></thead>
              <tbody>{overview.log.map(d => <tr key={d.id}>
                <td className="m-inline">{when(d.sentAt ?? d.updatedAt)}</td>
                <td>{[...d.to, ...d.cc].join(', ')}</td>
                <td>{d.subject}{d.inReplyTo ? <small> · Antwort</small> : null}</td>
                <td className="num">{d.attachments.length || '–'}</td>
                <td className="m-right">{d.status === 'sent' ? <StatusBadge tone="ok">Gesendet</StatusBadge>
                  : <StatusBadge tone="danger">Nicht gesendet</StatusBadge>}{d.status === 'failed' && d.errorCode && <small className="usta-mail-note"> {refusalText(d.errorCode)}</small>}</td>
              </tr>)}</tbody></table>
          </DataTable>)}
      </div>
    </>}
  </div>;
}
