import { useRef, useState } from 'react';
import { supabase } from './main';
import { prepareLogoImage } from './logoImage';
import { LOGO_ACCEPT, logoFileProblem, removeTenantLogo, uploadTenantLogo, type TenantLogo } from './tenantLogo';
import { BrandMark } from './ui/BrandMark';
import Panel from './ui/Panel';
import Button from './ui/Button';
import Notice from './ui/Notice';

// The restaurant's logo top left in admin, kitchen and delivery: upload a file, or remove it to show the name as a
// wordmark. Same audited calls an API client or AI agent would use (tenantLogo.ts). Owners and admins only; other roles do not see this page.
export default function LogoSettings({ tenantId, tenantName, logo, src, onChange }:
  { tenantId: string; tenantName: string; logo: TenantLogo; src: string | null; onChange: (logo: TenantLogo) => void }) {
  const db = supabase as any;
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<'upload' | 'remove' | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);

  async function run(kind: 'upload' | 'remove', action: () => Promise<TenantLogo>, done: string) {
    setBusy(kind); setMessage(null);
    try { onChange(await action()); setMessage({ tone: 'ok', text: done }); }
    catch (error) { setMessage({ tone: 'danger', text: error instanceof Error ? error.message : 'Das Logo konnte nicht gespeichert werden.' }); }
    finally { setBusy(null); }
  }
  async function choose(file: File | undefined) {
    if (input.current) input.current.value = '';
    if (!file) return;
    const problem = logoFileProblem(file);
    if (problem) { setMessage({ tone: 'danger', text: problem }); return; }
    await run('upload', async () => { const { image, type } = await prepareLogoImage(file); return uploadTenantLogo(db, tenantId, image, type); }, 'Logo gespeichert. Es erscheint jetzt oben links.');
  }

  const locked = !logo.canEdit || busy !== null;
  const kb = (bytes: number | null) => (bytes ? `${Math.max(1, Math.round(bytes / 1024))} KB` : '');
  const type = (mime: string | null) => (mime ?? '').replace('image/', '').replace('jpeg', 'jpg').toUpperCase();
  const current = logo.source === 'upload' ? `Hochgeladenes Logo (${[type(logo.mimeType), kb(logo.bytes)].filter(Boolean).join(', ')})`
    : logo.source === 'url' ? <>Logo von <span className="logo-address">{logo.url}</span></>
    : 'Kein Logo: oben links steht der Anfangsbuchstabe vor dem Namen des Betriebs.';
  return <Panel className="settings-card logo-settings" title="Logo"
    description="Erscheint oben links in Admin, Küche und Lieferung, frei und in seinen eigenen Proportionen, auf jedem Gerät des Teams. Ohne Logo steht dort eine Kachel mit dem Anfangsbuchstaben vor dem Namen des Betriebs.">
    <div className="logo-samples" aria-label="Vorschau">
      <figure className="logo-sample" data-sample="light">
        <div className="logo-sample-bar"><BrandMark name={tenantName} logoUrl={src} /></div>
        <figcaption>Seitenleiste</figcaption>
      </figure>
    </div>
    <p className="logo-current">{current}</p>
    {logo.canEdit && <>
      <input ref={input} type="file" accept={LOGO_ACCEPT} hidden onChange={e => void choose(e.target.files?.[0])} />
      <div className="logo-actions">
        <Button icon="upload" busy={busy === 'upload'} disabled={locked} onClick={() => input.current?.click()}>{logo.source ? 'Anderes Logo hochladen' : 'Logo hochladen'}</Button>
        {logo.source && <Button variant="danger" busy={busy === 'remove'} disabled={locked}
          onClick={() => void run('remove', () => removeTenantLogo(db, tenantId), 'Logo entfernt. Oben links steht jetzt wieder der Anfangsbuchstabe.')}>Logo entfernen</Button>}
      </div>
      <p className="logo-hint">PNG, JPG, WebP oder SVG, am besten mit transparentem Hintergrund. Ein SVG wird als PNG gespeichert, große Bilder werden verkleinert (höchstens 512 KB).</p>
    </>}
    {!logo.canEdit && <p className="logo-hint">Nur Inhaber und Admins eines aktiven Betriebs können das Logo ändern.</p>}
    {message && <Notice tone={message.tone}>{message.text}</Notice>}
  </Panel>;
}
