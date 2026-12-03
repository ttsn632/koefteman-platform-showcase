import { useRef, useState } from 'react';
import { supabase } from './main';
import { prepareIconImages } from './iconImage';
import { ICON_ACCEPT, iconFileProblem, iconLinks, removeTenantIcon, uploadTenantIcon, type TenantIcon } from './tenantIcon';
import Panel from './ui/Panel';
import Button from './ui/Button';
import Notice from './ui/Notice';

// The restaurant's icon in the browser tab and on the home screen, for its shop and the admin: upload a square image,
// or remove it to show the neutral platform icon. Same audited calls an API client or AI agent would use
// (tenantIcon.ts). Owners and admins only; other roles do not see this page.
export default function IconSettings({ tenantId, tenantName, icon, onChange }:
  { tenantId: string; tenantName: string; icon: TenantIcon; onChange: (icon: TenantIcon) => void }) {
  const db = supabase as any;
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<'upload' | 'remove' | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'danger'; text: string } | null>(null);

  async function run(kind: 'upload' | 'remove', action: () => Promise<TenantIcon>, done: string) {
    setBusy(kind); setMessage(null);
    try { onChange(await action()); setMessage({ tone: 'ok', text: done }); }
    catch (error) { setMessage({ tone: 'danger', text: error instanceof Error ? error.message : 'Das Icon konnte nicht gespeichert werden.' }); }
    finally { setBusy(null); }
  }
  async function choose(file: File | undefined) {
    if (input.current) input.current.value = '';
    if (!file) return;
    const problem = iconFileProblem(file);
    if (problem) { setMessage({ tone: 'danger', text: problem }); return; }
    await run('upload', async () => uploadTenantIcon(db, tenantId, await prepareIconImages(file)),
      'Icon gespeichert. Shop und Admin zeigen es im Browser-Tab und auf dem Home-Bildschirm.');
  }

  const links = iconLinks(tenantId, icon);
  const locked = !icon.canEdit || busy !== null;
  const current = icon.path
    ? `Eigenes Icon${icon.bytes ? ` (PNG, ${Math.max(1, Math.round(icon.bytes / 1024))} KB in 512 × 512 px)` : ''}`
    : 'Kein Icon: Shop und Admin zeigen das neutrale Plattform-Icon.';
  return <Panel className="settings-card icon-settings" title="Icon"
    description="Erscheint im Browser-Tab und als Symbol auf dem Home-Bildschirm von Handy und Tablet, im Shop und im Admin.">
    <div className="icon-samples" aria-label="Vorschau">
      <figure className="icon-sample">
        <div className="icon-sample-tab"><img src={links.preview(32)} width={16} height={16} alt="" /><span>{tenantName}</span></div>
        <figcaption>Browser-Tab</figcaption>
      </figure>
      <figure className="icon-sample">
        <div className="icon-sample-home"><img src={links.preview(180)} width={60} height={60} alt="" /><span>{tenantName}</span></div>
        <figcaption>Home-Bildschirm</figcaption>
      </figure>
    </div>
    <p className="icon-current">{current}</p>
    {icon.canEdit && <>
      <input ref={input} type="file" accept={ICON_ACCEPT} hidden onChange={e => void choose(e.target.files?.[0])} />
      <div className="icon-actions">
        <Button icon="upload" busy={busy === 'upload'} disabled={locked} onClick={() => input.current?.click()}>{icon.path ? 'Anderes Icon hochladen' : 'Icon hochladen'}</Button>
        {icon.path && <Button variant="danger" busy={busy === 'remove'} disabled={locked}
          onClick={() => void run('remove', () => removeTenantIcon(db, tenantId), 'Icon entfernt. Shop und Admin zeigen wieder das Plattform-Icon.')}>Icon entfernen</Button>}
      </div>
      <p className="icon-hint">Ein quadratisches Bild als PNG, WebP, JPG oder SVG, mindestens 180 × 180 px, am besten 512 × 512 px. Daraus entstehen
        die Größen für Browser-Tab, Home-Bildschirm und App-Manifest, gespeichert als PNG. Transparente Flächen werden auf dem iPhone-Home-Bildschirm weiß.
        Browser zeigen ein neues Icon spätestens nach ein paar Minuten.</p>
    </>}
    {!icon.canEdit && <p className="icon-hint">Nur Inhaber und Admins eines aktiven Betriebs können das Icon ändern.</p>}
    {message && <Notice tone={message.tone}>{message.text}</Notice>}
  </Panel>;
}
