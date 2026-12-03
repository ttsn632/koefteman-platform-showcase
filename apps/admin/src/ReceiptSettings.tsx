import { useCallback, useEffect, useState } from 'react';
import { supabase } from './main';
import Panel from './ui/Panel';
import Notice from './ui/Notice';
import StatusBadge from './ui/StatusBadge';
import Switch from './ui/Switch';
import Button from './ui/Button';
import { HELLOCASH_SCOPES, formatTime, type HelloCashState } from './helloCashModel';
import { displayPickupNumber } from './orderModel';
import {
  ACTION_CONFIRM, ACTION_LABELS, PAYMENT_LABELS, RECEIPT_KINDS, gateNotice, needsHuman, receiptActions, receiptBadge, type ReceiptAction, type ReceiptListRow,
} from './receiptModel';

// "Belege" on the HelloCash page (docs/BELEGE_KASSE.md, docs/HELLOCASH.md "Belege"): the restaurant's switch "Belege an
// HelloCash" (off by default), what the platform lets through (test only until TSE and tax adviser), what to prepare in
// HelloCash, and the latest receipts with what needs a human: unclear ones (search again, book again after checking the
// register, or done by hand) and failed ones (book again once the cause is fixed, e.g. the TSE). Same member RPCs an
// API or AI client would call.
const RECEIPT_COLUMNS = 'id,order_id,kind,status,test_mode,payment_method,external_number,receipt_url,error_code,error_message,updated_at,company_id,orders(order_number,channel)';

export default function ReceiptSettings({ tenantId, state, readOnly, onChanged }: {
  tenantId: string; state: HelloCashState | null; readOnly: boolean; onChanged: () => Promise<void> | void;
}) {
  const db = supabase as any;
  const [rows, setRows] = useState<ReceiptListRow[]>([]);
  const [filter, setFilter] = useState<'all' | 'attention'>('all');
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState('');
  const [confirm, setConfirm] = useState<{ id: string; action: ReceiptAction } | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await db.from('order_receipts').select(RECEIPT_COLUMNS).eq('tenant_id', tenantId).eq('provider', 'hellocash')
      .order('updated_at', { ascending: false }).limit(50);
    if (error) throw new Error(error.message);
    setRows(data ?? []);
  }, [db, tenantId]);
  useEffect(() => { load().catch((e: Error) => setMessage(e.message)); }, [load]);

  async function run(key: string, action: () => Promise<string | void>) {
    setBusy(key); setMessage('');
    try { const done = await action(); if (done) setMessage(done); }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Aktion fehlgeschlagen.'); }
    finally { setBusy(null); }
  }
  // Decisions queue a job; work it off right away instead of waiting for the next scheduled run.
  const kick = () => fetchWorker('/api/hellocash/receipts/run', { tenantId }).catch(() => null);

  const setEnabled = (enabled: boolean) => run('enabled', async () => {
    const { error } = await db.rpc('set_order_receipts_enabled_v1', { p_tenant_id: tenantId, p_provider: 'hellocash', p_enabled: enabled, p_source: 'admin_ui' });
    if (error) throw new Error(error.message);
    await onChanged();
    return enabled ? 'Belege an HelloCash sind eingeschaltet. Neue Bestellungen werden ab jetzt als Beleg gebucht.' : 'Belege an HelloCash sind ausgeschaltet. Schon vorgemerkte Belege werden noch gebucht oder storniert.';
  });
  const resolve = (row: ReceiptListRow, action: ReceiptAction) => run(`${action}:${row.id}`, async () => {
    const { error } = await db.rpc('resolve_order_receipt_v1', { p_tenant_id: tenantId, p_receipt_id: row.id, p_action: action, p_source: 'admin_ui' });
    if (error) throw new Error(error.message);
    setConfirm(null);
    if (action === 'reconcile' || action === 'reissue') await kick();
    await Promise.all([load(), onChanged()]);
    return { reconcile: 'Der Beleg wird in HelloCash gesucht.', reissue: 'Der Beleg wird erneut gebucht.', dismiss: 'Als erledigt markiert.', acknowledge: 'Hinweis als geprüft markiert.' }[action];
  });
  const retryFailed = () => run('retry', async () => {
    const { data, error } = await db.rpc('retry_failed_order_receipts_v1', { p_tenant_id: tenantId, p_provider: 'hellocash', p_source: 'admin_ui' });
    if (error) throw new Error(error.message);
    await kick();
    await Promise.all([load(), onChanged()]);
    return `${data?.retried ?? 0} Belege werden erneut gebucht${data?.closed ? `, ${data.closed} stornierte Bestellungen brauchen keinen` : ''}.`;
  });

  const connected = Boolean(state?.connected);
  const enabled = state?.receiptsEnabled === true;
  const locked = readOnly || busy !== null;
  const notice = gateNotice(state?.receiptGate, state?.testMode !== false);
  const attention = rows.filter(needsHuman);
  const failed = rows.filter(r => r.status === 'failed').length;
  const shown = filter === 'attention' ? attention : rows;

  return <>
    {message && <Notice tone="info">{message}</Notice>}
    <Panel className="settings-card" title="Belege an HelloCash"
      description="Jede Bestellung wird als Beleg in HelloCash gebucht und von der HelloCash-TSE signiert: online bezahlt beim Zahlungseingang, Bar/Karte beim Kassieren. Eine Stornierung storniert den Beleg."
      actions={<Switch label="Belege an HelloCash" checked={enabled} disabled={locked || !state?.companyId} onChange={e => void setEnabled(e.target.checked)} />}>
      <Notice tone={notice.tone} title={notice.title}>{notice.text}</Notice>
      {!connected && <p className="hellocash-meta">Erst unter „Verbindung“ verbinden.</p>}
      <ol className="hellocash-steps">
        <li>In HelloCash muss eine <strong>TSE aktiv</strong> sein. Ohne TSE lehnt HelloCash jeden Beleg ab („keine TSE aktiv“); nichts wird gebucht, die Belege lassen sich danach erneut buchen.</li>
        <li>Der Token braucht <code>invoices:read</code>, <code>invoices:write</code>, <code>parked_invoices:read</code>, <code>parked_invoices:write</code>, <code>payment_methods:read</code>, <code>payment_methods:write</code> und <code>employees:read</code> (alle in der Liste unter „Verbindung“: <code>{HELLOCASH_SCOPES.length} Berechtigungen</code>).</li>
        <li>Einen Mitarbeiter <strong>„Online-Shop“</strong> anlegen: Er steht als Kassierer auf den Belegen und wird zum Verwerfen geparkter Belege gebraucht.</li>
        <li>Die Zahlungsarten <strong>„Stripe (online)“</strong> und <strong>„PayPal (online)“</strong> legt der Admin beim ersten Beleg selbst an (Typ „Sonstige“); Bar und Karte gibt es schon.</li>
        <li>Bar- und Kartenzahlungen werden im Live-Betrieb beim Annehmen (bzw. sofort bei Theken-Bestellungen) in HelloCash geparkt und beim Kassieren mit „Bar“ bzw. „Karte“ abgeschlossen. Im Testmodus gibt es kein Parken; der Testbeleg entsteht beim Kassieren.</li>
      </ol>
    </Panel>

    <Panel className="settings-card" title="Letzte Belege"
      description="Unklare Belege werden nie doppelt gebucht: Der Admin sucht sie zuerst in HelloCash. Findet er sie nicht, entscheidest du nach einem Blick in HelloCash."
      actions={<>
        <Button size="sm" variant={filter === 'attention' ? 'primary' : 'secondary'} onClick={() => setFilter(filter === 'attention' ? 'all' : 'attention')}>
          {filter === 'attention' ? 'Alle zeigen' : `Zu prüfen (${attention.length})`}</Button>
        {failed > 0 && <Button size="sm" busy={busy === 'retry'} disabled={locked || !connected} onClick={() => void retryFailed()}>Nicht gebuchte erneut buchen</Button>}
      </>}>
      <div className="hellocash-rows">
        {shown.map(row => {
          const badge = receiptBadge(row);
          const actions = readOnly ? [] : receiptActions(row, state?.companyId ?? null);
          return <div className="hellocash-row" key={row.id}>
            <div><strong>{RECEIPT_KINDS[row.kind]} · Bestellung Nr. {row.orders ? displayPickupNumber({
              order_number: row.orders.order_number,
            }) : '–'}</strong>
              <small>{[formatTime(row.updated_at), PAYMENT_LABELS[row.payment_method] ?? row.payment_method, row.external_number && `HelloCash Nr. ${row.external_number}`,
                row.test_mode && 'Testbeleg', row.error_message].filter(Boolean).join(' · ')}</small>
              {row.receipt_url && <small><a href={row.receipt_url} target="_blank" rel="noreferrer noopener">Digitaler Beleg</a></small>}
              {confirm?.id === row.id && ACTION_CONFIRM[confirm.action] && <Notice tone="warn" action={<>
                <Button size="sm" busy={busy === `${confirm.action}:${row.id}`} onClick={() => void resolve(row, confirm.action)}>{ACTION_LABELS[confirm.action]}</Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirm(null)}>Abbrechen</Button></>}>{ACTION_CONFIRM[confirm.action]}</Notice>}
            </div>
            <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
            <div className="hellocash-actions">
              {actions.map(action => <Button key={action} size="sm" variant={action === 'reissue' ? 'secondary' : 'ghost'} busy={busy === `${action}:${row.id}`} disabled={locked}
                onClick={() => ACTION_CONFIRM[action] ? setConfirm({ id: row.id, action }) : void resolve(row, action)}>{ACTION_LABELS[action]}</Button>)}
            </div>
          </div>;
        })}
        {!shown.length && <p className="hellocash-meta">{filter === 'attention' ? 'Nichts zu prüfen.' : enabled ? 'Noch keine Belege.' : 'Belege sind aus.'}</p>}
      </div>
    </Panel>
  </>;
}

async function fetchWorker(path: string, body: Record<string, unknown>) {
  const { data } = await supabase!.auth.getSession();
  const token = data.session?.access_token;
  if (!token) return;
  await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ ...body, source: 'admin_ui' }) });
}
