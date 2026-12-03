import { useEffect, useState } from 'react';
import { supabase } from './main';
import { documentErrorMessage, parseSenders, zReportState, type DocumentSettings } from './documentsModel';
import Button from './ui/Button';
import Field from './ui/Field';
import Notice from './ui/Notice';
import Sheet from './ui/Sheet';
import Switch from './ui/Switch';

// Belege settings (set_accounting_document_settings_v1, audited): the receipt address of Lexware Office (sending is
// off until it is there), AI extraction (opt-in: documents go to an AI service) and the inbound receipt address with
// its allowed senders, and how the Z-Berichte from HelloCash are doing (while HelloCash is connected). Owners and admins
// of an active business; the same RPC serves API and AI clients.
export default function DocumentSettingsSheet({ open, onClose, tenantId, settings, readOnly, onChange }: {
  open: boolean; onClose: () => void; tenantId: string; settings: DocumentSettings | null; readOnly: boolean; onChange: (settings: DocumentSettings) => void;
}) {
  const [receiptEmail, setReceiptEmail] = useState('');
  const [ai, setAi] = useState(false);
  const [inboundEnabled, setInboundEnabled] = useState(false);
  const [senders, setSenders] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  // The fields as loaded (or last saved): closing with other values asks before discarding them.
  const [saved, setSaved] = useState('');
  const fields = JSON.stringify([receiptEmail, ai, inboundEnabled, senders]);
  useEffect(() => {
    if (!open || !settings) return;
    const loaded = [settings.receiptEmail ?? '', settings.aiExtraction, settings.inbound?.enabled ?? false, (settings.inbound?.senders ?? []).join('\n')] as const;
    setReceiptEmail(loaded[0]); setAi(loaded[1]); setInboundEnabled(loaded[2]); setSenders(loaded[3]); setSaved(JSON.stringify(loaded));
    setMessage(null); setCopied(false);
  }, [open, settings]);
  const locked = readOnly || !settings?.canEdit;

  async function save(patch: Record<string, unknown>, done: string) {
    setBusy(true); setMessage(null);
    try {
      const { error } = await (supabase as any).rpc('set_accounting_document_settings_v1', { p_tenant_id: tenantId, p_settings: patch, p_source: 'admin_ui' });
      if (error) throw new Error(documentErrorMessage(error, 'Die Einstellungen konnten nicht gespeichert werden.'));
      const { data } = await supabase!.auth.getSession();
      const response = await fetch('/api/documents/status', { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${data.session?.access_token}` },
        body: JSON.stringify({ tenantId, source: 'admin_ui' }) });
      setSaved(fields);
      if (response.ok) onChange(await response.json());
      setMessage({ tone: 'ok', text: done });
    } catch (error) {
      setMessage({ tone: 'danger', text: error instanceof Error ? error.message : 'Nicht gespeichert.' });
    } finally { setBusy(false); }
  }
  const saveAll = () => save({ receiptEmail: receiptEmail.trim() || null, aiExtraction: ai, inboundSenders: parseSenders(senders), inboundEnabled },
    'Einstellungen gespeichert.');
  async function copy(address: string) {
    try { await navigator.clipboard.writeText(address); setCopied(true); } catch { setCopied(false); }
  }

  const platform = settings?.platform;
  const zState = zReportState(settings);
  return <Sheet open={open} onClose={onClose} title="Belege: Einstellungen" wide dirty={!locked && !!settings && fields !== saved}
    error={message?.tone === 'danger' && message.text}
    footer={requestClose => !locked && <><Button variant="ghost" onClick={requestClose}>Schließen</Button><Button busy={busy} disabled={busy} onClick={() => void saveAll()}>Speichern</Button></>}>
    {!settings ? <p>Wird geladen …</p> : <div className="document-settings">
      {locked && <Notice tone="info">Nur Inhaber und Admins eines aktiven Betriebs können die Einstellungen ändern.</Notice>}
      <section>
        <h3>Senden an Lexware Office</h3>
        <p>Freigegebene Belege gehen als E-Mail mit der Originaldatei an die Adresse des Belegempfangs von Lexware Office (in Lexware: Einstellungen → Belegempfang, Paket XL). Ohne Adresse ist Senden aus; alles andere geht trotzdem.</p>
        <Field label="Belegempfang-Adresse von Lexware Office" hint="Ein Beleg je E-Mail. Gesendet wird nur, was jemand freigegeben hat.">
          {id => <input id={id} type="email" inputMode="email" autoComplete="off" placeholder="name@inbox.lexware.email" value={receiptEmail} disabled={locked}
            onChange={e => setReceiptEmail(e.target.value)} />}
        </Field>
        {settings.senderAddress && <Notice tone="info" title="In Lexware freigeben:">Lexware nimmt nur Belege von freigegebenen Absendern an. Bitte in Lexware unter Einstellungen → Belegempfang → „Belegsender hinzufügen“ diese Adresse eintragen: <code>{settings.senderAddress}</code></Notice>}
        {platform && !platform.mailConfigured && <Notice tone="warn">Der Mailversand der Plattform ist noch nicht eingerichtet. Freigegebene Belege warten, bis er eingerichtet ist.</Notice>}
      </section>

      {settings.zReports?.available && <section>
        <h3>Z-Berichte aus HelloCash</h3>
        <p>Jeden Morgen ab 6 Uhr wird jeder neue Tagesabschluss (Z-Bon) aus HelloCash ein Beleg „Z-Bericht Nr. …“ (PDF mit Umsatz, Stornos, Umsatzsteuer 7 % / 19 %, Zahlarten und Belegnummern, ohne Umsätze je Mitarbeiter) und geht ohne Prüfen an die Lexware-Adresse oben. Jeder Tagesabschluss höchstens einmal.</p>
        {zState && <Notice tone={zState.tone}>{zState.text}</Notice>}
      </section>}

      <section>
        <h3>KI-Auslesen</h3>
        <Switch label="Neue PDFs und Fotos mit KI auslesen" checked={ai} disabled={locked} onChange={e => setAi(e.target.checked)}
          description="Die KI schlägt Lieferant, Datum, Beträge, Umsatzsteuer und Kategorie vor und warnt bei Auffälligkeiten. Alles bleibt ein Vorschlag, den ein Mensch prüft. E-Rechnungen (XML) werden ohne KI gelesen; bitte vor dem Einschalten mit dem Datenschutz abstimmen." />
        {platform?.ai && <p className="document-hint">KI-Dienst: {platform.ai.service}, Modell {platform.ai.model}, Verarbeitung {platform.ai.location}.
          {' '}Nur Belege (Rechnungen, Kassenbons, Gutschriften) gehen an die KI, ohne Dateiname und ohne Kundendaten; Briefe nie; ohne Einordnung nichts. Beim Hochladen und Scannen „Beleg“ oder „Brief“ wählen; per E-Mail Eingegangenes geht erst an die KI, wenn es hier als Beleg eingeordnet ist. Belege als „sensibel“ markieren (Gesundheit, Religion, Gewerkschaft, Strafsachen), dann gehen sie nie an die KI. Ohne KI wird der Text auf diesem Gerät erkannt.</p>}
        {platform && !platform.aiConfigured && <Notice tone="info">Das KI-Auslesen ist auf der Plattform noch nicht eingerichtet. Bis dahin die Felder von Hand ausfüllen; eingeschaltet startet es, sobald es eingerichtet ist.</Notice>}
      </section>

      <section>
        <h3>Belege per E-Mail</h3>
        {!platform?.inboundDomain ? <Notice tone="info">Die Belege-Adresse ist auf der Plattform noch nicht eingerichtet. Bis dahin Belege hier hochladen oder fotografieren.</Notice> : <>
          <p>Lieferantenrechnungen an diese Adresse weiterleiten; jeder Anhang (PDF, Foto, E-Rechnung) erscheint hier unter „Zu prüfen“. Angenommen wird nur von den erlaubten Absendern.</p>
          {settings.inboundAddress && <div className="document-inbound-address">
            <code>{settings.inboundAddress}</code>
            <Button variant="secondary" size="sm" onClick={() => void copy(settings.inboundAddress!)}>{copied ? 'Kopiert' : 'Kopieren'}</Button>
          </div>}
          <Field label="Erlaubte Absender" hint="Eine Adresse pro Zeile (inhaber@firma.de) oder eine ganze Domain (@firma.de). Höchstens 20.">
            {id => <textarea id={id} rows={3} value={senders} disabled={locked} placeholder={'inhaber@example.de\n@buchhaltung.example.de'} onChange={e => setSenders(e.target.value)} />}
          </Field>
          <Switch label="Belege-Adresse eingeschaltet" checked={inboundEnabled} disabled={locked} onChange={e => setInboundEnabled(e.target.checked)}
            description="Aus: E-Mails an die Adresse werden abgewiesen." />
          {!settings.inbound && <p className="document-hint">Die Adresse entsteht beim ersten Speichern.</p>}
        </>}
      </section>
      {message?.tone === 'ok' && <Notice tone="ok">{message.text}</Notice>}
    </div>}
  </Sheet>;
}
