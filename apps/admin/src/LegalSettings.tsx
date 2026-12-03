import { useEffect, useState } from 'react';
import { supabase } from './main';
import {
  LEGAL_PROVIDER_LABELS, LEGAL_TEXT_LABELS, LEGAL_TEXT_TYPES, createItrkToken, itrkEndpoint, legalGoLiveWarning, loadLegalSettings,
  revokeItrkToken, saveManualLegalText, setLegalProvider, textFor, type LegalProvider, type LegalSettings as Settings, type LegalTextType,
} from './legalSettingsApi';
import PageHeader from './ui/PageHeader';
import Panel from './ui/Panel';
import ListRow from './ui/ListRow';
import Button from './ui/Button';
import Icon from './ui/Icon';
import Notice from './ui/Notice';
import Sheet from './ui/Sheet';
import StatusBadge from './ui/StatusBadge';
import Field from './ui/Field';

const when = (v: string | null) => v ? new Intl.DateTimeFormat('de-DE', { dateStyle: 'short', timeStyle: 'short' }).format(new Date(v)) : '';
const shopPaths: Record<LegalTextType, string> = { impressum: '/impressum', datenschutz: '/datenschutz', agb: '/agb', widerruf: '/widerruf' };
const PROVIDERS: readonly LegalProvider[] = ['itrk', 'manual', 'none'];
const PROVIDER_HINTS: Record<LegalProvider, string> = {
  itrk: 'Automatisch aktuell: jede neue Fassung kommt von selbst in den Shop.',
  manual: 'Texte selbst pflegen (HTML oder Text), z. B. aus einem Generator.',
  none: 'Keine Texte im Shop. So darf der Shop nicht live gehen.',
};
type Draft = { title: string; html: string };

// Impressum, Datenschutzerklärung, AGB und Widerrufsbelehrung of the shop (v2): page head, the go-live state, the four
// texts of the chosen source on the left and the source on the right; a manual text is edited in the right panel.
// Uses the same audited RPCs an API client or AI agent would call; the provider token is shown exactly once after it
// was created.
export default function LegalSettings({ tenantId, onChange }: { tenantId: string; onChange?: (settings: Settings) => void }) {
  const db = supabase as any;
  const [settings, setSettings] = useState<Settings | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState('');
  const [editing, setEditing] = useState<LegalTextType | null>(null);
  const [draft, setDraft] = useState<Draft>({ title: '', html: '' });

  function apply(next: Settings) { setSettings(next); onChange?.(next); }
  async function run(action: () => Promise<Settings | void>, success: string) {
    setBusy(true); setMessage('');
    try { const next = await action(); if (next) apply(next); setMessage(success); return true; }
    catch (error) { setMessage(error instanceof Error ? error.message : 'Aktion fehlgeschlagen.'); return false; }
    finally { setBusy(false); }
  }
  useEffect(() => { setToken(''); setEditing(null); void run(() => loadLegalSettings(db, tenantId), ''); }, [tenantId]);

  const head = <PageHeader title="Rechtstexte" description="Impressum, Datenschutz, AGB und Widerruf deines Shops. Am besten kommen sie von einem Rechtstexte-Anbieter, der sie aktuell hält." />;
  if (!settings) return <div className="settings-page legal-page">{head}{message && <Notice tone="danger">{message}</Notice>}</div>;
  const warning = legalGoLiveWarning(settings);
  const source: 'manual' | 'itrk' | null = settings.provider === 'none' ? null : settings.provider;
  const stored = editing ? textFor(settings, editing, 'manual') : null;
  function openEditor(type: LegalTextType) {
    setMessage('');
    setDraft({ title: textFor(settings!, type, 'manual')?.title ?? LEGAL_TEXT_LABELS[type], html: '' });
    setEditing(type);
  }
  async function saveText(type: LegalTextType, html: string) {
    const done = await run(() => saveManualLegalText(db, tenantId, type, draft.title, html), `${LEGAL_TEXT_LABELS[type]} ${html ? 'gespeichert' : 'entfernt'}.`);
    if (done) setEditing(null);
  }

  return <div className="settings-page legal-page">{head}
    {warning ? <Notice tone="danger" title="Go-live nicht erlaubt.">{warning}</Notice>
      : <Notice tone="ok" title="Alle vier Rechtstexte sind hinterlegt.">Der Shop darf live sein.</Notice>}
    {message && !editing && <Notice tone="info">{message}</Notice>}

    <div className="page-split legal-layout">
      <Panel className="panel-card" title="Texte" actions={<span className="legal-source">{source ? `Quelle: ${LEGAL_PROVIDER_LABELS[source]}` : 'Keine Quelle gewählt'}</span>}>
        {LEGAL_TEXT_TYPES.map(type => {
          const t = source ? textFor(settings, type, source) : null;
          return <ListRow key={type} leading={<span className="thumb"><Icon name="legal" /></span>} title={LEGAL_TEXT_LABELS[type]}
            meta={t ? `${shopPaths[type]} · ${t.title} · empfangen ${when(t.receivedAt)} · ${t.characters.toLocaleString('de-DE')} Zeichen`
              : source === 'itrk' ? `${shopPaths[type]} · noch nicht übertragen` : `${shopPaths[type]} · fehlt`}
            trailing={<>
              <StatusBadge tone={t ? 'ok' : 'danger'}>{t ? 'Vorhanden' : 'Fehlt'}</StatusBadge>
              {source === 'manual' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => openEditor(type)}>{t ? 'Bearbeiten' : 'Einfügen'}</Button>}
            </>} />;
        })}
      </Panel>

      <Panel className="panel-card" title="Quelle" description="Der Shop zeigt die Texte der gewählten Quelle. Texte der anderen Quelle bleiben gespeichert.">
        <div className="panel-body legal-source-body">
          <fieldset className="radio-cards" disabled={busy}>
            <legend className="sr-only">Quelle der Rechtstexte</legend>
            {PROVIDERS.map(p => <label className="radio-card" key={p}>
              <input type="radio" name="legal-provider" value={p} checked={settings.provider === p}
                onChange={() => void run(() => setLegalProvider(db, tenantId, p), 'Quelle gespeichert.')} />
              <span className="radio-card-text"><b>{LEGAL_PROVIDER_LABELS[p]}</b>
                <span>{p === 'itrk' && settings.itrk.paired ? `Verbunden mit Token •••• ${settings.itrk.tokenHint ?? ''} (erstellt ${when(settings.itrk.tokenCreatedAt)}).` : PROVIDER_HINTS[p]}</span></span>
            </label>)}
          </fieldset>
          {settings.provider === 'itrk' && <>
            {token && <div className="secure-boundary"><strong>Dein neuer Token (nur jetzt sichtbar):</strong><code>{token}</code>
              <div className="legal-token-actions"><Button size="sm" variant="secondary" icon="copy" onClick={() => void navigator.clipboard?.writeText(token)}>Kopieren</Button>
                <Button size="sm" variant="ghost" onClick={() => setToken('')}>Ausblenden</Button></div></div>}
            <div className="legal-token-actions">
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(async () => { const r = await createItrkToken(db, tenantId); setToken(r.token); return r.settings; }, 'Token erzeugt. Trage ihn jetzt im Mandantenportal als API-Token ein.')}>{settings.itrk.paired ? 'Neuen Token erzeugen' : 'Token erzeugen'}</Button>
              {settings.itrk.paired && <Button size="sm" variant="danger" disabled={busy} onClick={() => void run(async () => { setToken(''); return revokeItrkToken(db, tenantId); }, 'Verbindung getrennt.')}>Trennen</Button>}
            </div>
            {settings.itrk.paired && <p className="legal-hint">Ein neuer Token ersetzt den bisherigen sofort.</p>}
          </>}
        </div>
      </Panel>
    </div>

    {settings.provider === 'itrk' && <Panel className="panel-card legal-steps" title="Einrichtung bei der IT-Recht Kanzlei"
      description="Die IT-Recht Kanzlei erstellt deine Texte und überträgt jede neue Fassung automatisch in deinen Shop. Dafür brauchst du dort das Starter-Paket oder ein höheres Paket; die Schnittstelle ist darin enthalten.">
      <ol className="panel-body">
        <li>Token erzeugen (unter „Quelle“). Er wird nur einmal angezeigt.</li>
        <li>Im Mandantenportal der IT-Recht Kanzlei die „Schnittstelle für Individualshops“ nach der „Einbindungsanleitung für Inhouse-Individual-Shops“ einrichten und als Präsenz „Shop - Lieferservice (Restaurant) DE (Deutsch)“ wählen.</li>
        <li>Den Token dort als API-Token eintragen. Schnittstellen-Adresse: <code>{itrkEndpoint(location.origin)}</code></li>
        <li>Im Mandantenportal die Texte übertragen. Sie erscheinen hier, sobald sie angekommen sind.</li>
      </ol>
    </Panel>}
    {settings.provider === 'manual' && <p className="legal-hint legal-manual-hint">Bei Änderungen der Rechtslage musst du manuell eingefügte Texte selbst aktualisieren.</p>}

    <Sheet open={editing !== null} onClose={() => setEditing(null)} side="right" title={editing ? LEGAL_TEXT_LABELS[editing] : ''}
      subtitle={editing && (stored ? `gespeichert ${when(stored.receivedAt)}, ${stored.characters.toLocaleString('de-DE')} Zeichen, im Shop unter ${shopPaths[editing]}` : `fehlt · im Shop unter ${shopPaths[editing]}`)}
      dirty={draft.html.trim() !== ''} error={editing && message ? message : undefined} note="Als HTML oder einfacher Text."
      onSubmit={e => { e.preventDefault(); if (editing) void saveText(editing, draft.html); }}
      footer={close => <>
        {stored && <Button variant="danger" disabled={busy} onClick={() => editing && void saveText(editing, '')}>Entfernen</Button>}
        <Button variant="secondary" onClick={close}>Abbrechen</Button>
        <Button type="submit" busy={busy} disabled={!draft.html.trim() || !draft.title.trim()}>Speichern</Button>
      </>}>
      <div className="legal-editor">
        <Field label="Titel">{id => <input id={id} value={draft.title} disabled={busy} onChange={e => setDraft({ ...draft, title: e.target.value })} />}</Field>
        <Field label="Text" hint={stored ? 'Der neue Text ersetzt den gespeicherten.' : undefined}>{(id, describedBy) => <textarea id={id} aria-describedby={describedBy} rows={16} value={draft.html} disabled={busy} autoFocus
          placeholder={stored ? 'Neuen Text einfügen, um den gespeicherten zu ersetzen' : 'Text einfügen'} onChange={e => setDraft({ ...draft, html: e.target.value })} />}</Field>
      </div>
    </Sheet>
  </div>;
}
