import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  EMPTY_NEW_TENANT, FALLBACK_LOCALES, MFA_FRIENDLY_NAME, SLUG_MAX, SHOP_THEMES, createTenant, formatDateTime, isTotpCode, jobRows,
  loadMessageLocales, loadPlatformHealth, loadPlatformStatus, loadPlatformTenants, loadTenantReadiness, loadTenantUstaAreas, logoPayload, mfaErrorMessage, mfaStep, newTenantProblems, normalizeTotpCode,
  openSignalTotal, openSignals, readinessLines, resendOwnerInvitation, ustaAreasLine, setTenantShopTheme, shopDesignLabel, shopThemeOf, slugFromName, unfinishedTotp, verifiedTotp,
  CANDIDATE_AREA_LABELS, CANDIDATE_STATUS_LABELS, candidateCaseDraft, candidateFileName, candidateOutcomeLabel, candidatesExport, loadUstaCandidates,
  reviewUstaCandidate, setUstaCandidateCollection, type CandidateStatus, type UstaCandidate, type UstaCandidates,
  type CreatedTenant, type MessageLocale, type MfaFactor, type NewTenant, type NewTenantField, type NewTenantLogo, type PlatformHealth, type PlatformPost,
  type PlatformStatus, type PlatformTenant, type PlatformView, type ShopTheme, type TenantReadiness, type TenantUstaAreas,
} from './platformModel';
import { prepareLogoImage } from './logoImage';
import { LOGO_ACCEPT, logoFileProblem } from './tenantLogo';
import Button from './ui/Button';
import Checklist from './ui/Checklist';
import DataTable, { TableSearch } from './ui/DataTable';
import EmptyState from './ui/EmptyState';
import Field, { Select } from './ui/Field';
import KeyFigure from './ui/KeyFigure';
import Notice from './ui/Notice';
import PageHeader from './ui/PageHeader';
import Panel from './ui/Panel';
import Segmented from './ui/Segmented';
import Sheet from './ui/Sheet';
import StatusBadge from './ui/StatusBadge';

// The platform console (platformModel.ts, docs/PLATTFORM_KONSOLE.md): Betriebe, Systemzustand and Usta-Testküche for platform admins.
// Before either page opens, the session has to reach aal2 with the TOTP factor: first time the admin sets up the
// authenticator app (QR code), afterwards enters the code. The pages read only platform data (list of businesses,
// health counts, the "Was fehlt" states of a business), never orders, customers or settings of a business.
type MfaError = { code?: string; message?: string; status?: number } | null;
type MfaResult<T> = Promise<{ data: T | null; error: MfaError }>;
export type MfaApi = {
  listFactors(): MfaResult<{ all?: MfaFactor[]; totp?: MfaFactor[] }>;
  enroll(params: { factorType: 'totp'; friendlyName: string }): MfaResult<{ id: string; totp: { qr_code: string; secret: string; uri: string } }>;
  unenroll(params: { factorId: string }): MfaResult<unknown>;
  challengeAndVerify(params: { factorId: string; code: string }): MfaResult<unknown>;
};
type Db = Parameters<typeof loadPlatformStatus>[0];

export default function PlatformConsole({ view, db, mfa, post, status, onStatus }:
  { view: PlatformView; db: Db; mfa: MfaApi; post: PlatformPost; status: PlatformStatus; onStatus: (status: PlatformStatus) => void }) {
  if (!status.active) return <PlatformGate db={db} mfa={mfa} status={status} onStatus={onStatus} />;
  return view === 'platformHealth' ? <PlatformHealthPage db={db} onLocked={() => onStatus({ ...status, active: false })} />
    : view === 'platformUsta' ? <PlatformUstaPage db={db} onLocked={() => onStatus({ ...status, active: false })} />
    : <PlatformTenantsPage db={db} post={post} onLocked={() => onStatus({ ...status, active: false })} />;
}

// ---------------------------------------------------------------------------------------------
// Second factor (step-up to aal2).
// ---------------------------------------------------------------------------------------------
type Enrolment = { factorId: string; qrCode: string; secret: string };
export function PlatformGate({ db, mfa, status, onStatus }: { db: Db; mfa: MfaApi; status: PlatformStatus; onStatus: (status: PlatformStatus) => void }) {
  const [factors, setFactors] = useState<MfaFactor[] | null>(null);
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void mfa.listFactors().then(({ data, error }) => {
      if (!live) return;
      if (error) setError(mfaErrorMessage(error));
      setFactors(data?.all ?? data?.totp ?? []);
    }).catch(() => { if (live) { setError(mfaErrorMessage(null)); setFactors([]); } });
    return () => { live = false; };
  }, [mfa]);
  const step = factors ? mfaStep(status, factors) : null;

  async function startEnrolment() {
    setBusy(true); setError('');
    try {
      for (const f of unfinishedTotp(factors ?? [])) await mfa.unenroll({ factorId: f.id });
      const { data, error } = await mfa.enroll({ factorType: 'totp', friendlyName: MFA_FRIENDLY_NAME });
      if (error || !data) setError(mfaErrorMessage(error));
      else setEnrolment({ factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret });
    } catch { setError(mfaErrorMessage(null)); }
    setBusy(false);
  }

  async function confirm(event: FormEvent) {
    event.preventDefault();
    const factorId = enrolment?.factorId ?? verifiedTotp(factors ?? [])?.id;
    if (!factorId || !isTotpCode(code)) { setError('Bitte den sechsstelligen Code aus der Authenticator-App eingeben.'); return; }
    setBusy(true); setError('');
    try {
      const { error } = await mfa.challengeAndVerify({ factorId, code: normalizeTotpCode(code) });
      if (error) { setError(mfaErrorMessage(error)); setCode(''); }
      else {
        const next = await loadPlatformStatus(db);
        if (next.active) onStatus(next);
        else setError('Bestätigt, aber die Konsole ist noch gesperrt. Bitte die Seite neu laden.');
      }
    } catch { setError(mfaErrorMessage(null)); }
    setBusy(false);
  }

  const codeForm = <form className="platform-code" onSubmit={confirm}>
    <Field label="Code aus der Authenticator-App" hint="Sechs Ziffern, alle 30 Sekunden neu.">
      {(id, describedBy) => <input id={id} aria-describedby={describedBy} inputMode="numeric" autoComplete="one-time-code" maxLength={7}
        pattern="[0-9 ]*" value={code} onChange={e => setCode(e.target.value)} autoFocus />}
    </Field>
    <Button type="submit" busy={busy} disabled={busy}>Bestätigen</Button>
  </form>;

  return <div className="platform-page">
    <PageHeader title="Plattform-Konsole" description="Zugang nur mit zweitem Faktor. Die Bestätigung gilt für diese Anmeldung." />
    <Panel className="platform-gate" title={step === 'enrol' ? 'Zwei-Faktor-Anmeldung einrichten' : 'Mit zweitem Faktor bestätigen'}
      description={step === 'enrol'
        ? 'Die Plattform-Konsole öffnet nur mit einem Code aus einer Authenticator-App (z. B. 1Password, Google Authenticator, Authy).'
        : 'Gib den aktuellen Code aus deiner Authenticator-App ein, um die Plattform-Konsole zu öffnen.'}>
      <div className="platform-gate-body">
        {error && <Notice tone="danger">{error}</Notice>}
        {!step ? <EmptyState compact title="Lädt …" />
          : step === 'verify' ? codeForm
          : !enrolment ? <div className="platform-gate-start">
            <p>Einmalig: Du scannst einen QR-Code mit der App und bestätigst mit dem ersten Code. Geht das Gerät verloren, hilft nur der Weg über den SQL-Editor (docs/PLATTFORM_KONSOLE.md).</p>
            <Button icon="shield" busy={busy} disabled={busy} onClick={() => void startEnrolment()}>Authenticator-App einrichten</Button>
          </div>
          : <>
            <ol className="platform-steps">
              <li>QR-Code mit der Authenticator-App scannen.</li>
              <li>Geht das Scannen nicht: diesen Schlüssel von Hand eintragen.</li>
              <li>Den angezeigten Code unten eingeben.</li>
            </ol>
            <div className="platform-enrol">
              <img className="platform-qr" src={enrolment.qrCode} alt="QR-Code für die Authenticator-App" width={176} height={176} />
              <code className="platform-secret" aria-label="Schlüssel zum Eintragen">{enrolment.secret}</code>
            </div>
            {codeForm}
          </>}
      </div>
    </Panel>
  </div>;
}

// ---------------------------------------------------------------------------------------------
// Betriebe.
// ---------------------------------------------------------------------------------------------
function PlatformTenantsPage({ db, post, onLocked }: { db: Db; post: PlatformPost; onLocked: () => void }) {
  const [tenants, setTenants] = useState<PlatformTenant[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, ShopTheme>>({});
  const [saved, setSaved] = useState('');
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreatedTenant | null>(null);
  const [resending, setResending] = useState(false);
  const [resendError, setResendError] = useState('');
  const [checking, setChecking] = useState<PlatformTenant | null>(null);
  async function resend(tenantId: string) {
    setResending(true); setResendError('');
    const r = await resendOwnerInvitation(post, tenantId);
    setResending(false);
    if (r.locked) { onLocked(); return; }
    if (r.data) setCreated(c => (c ? { ...c, invitation: r.data!.invitation, sent: r.data!.sent, mailError: r.data!.mailError } : c));
    else setResendError(r.error ?? '');
  }
  async function load() {
    setBusy(true);
    const r = await loadPlatformTenants(db);
    setBusy(false);
    if (r.locked) { onLocked(); return; }
    setError(r.error ?? '');
    if (r.data) setTenants(r.data);
  }
  useEffect(() => { void load(); }, [db]);
  // Shop-Design: one of the presets in the shop's code. Choosing only changes a draft per business; Speichern writes it
  // (audited), and the shop shows it on its next load.
  const draftOf = (t: PlatformTenant) => drafts[t.id] ?? shopThemeOf(t);
  async function saveTheme(t: PlatformTenant) {
    const theme = draftOf(t);
    if (saving || shopThemeOf(t) === theme) return;
    setSaving(t.id); setError(''); setSaved('');
    const r = await setTenantShopTheme(db, t.id, theme);
    setSaving(null);
    if (r.locked) { onLocked(); return; }
    if (r.error) { setError(r.error); return; }
    setTenants(list => list?.map(x => x.id === t.id ? { ...x, shopTheme: theme } : x) ?? list);
    setDrafts(d => { const next = { ...d }; delete next[t.id]; return next; });
    setSaved(`Shop-Design von ${t.name}: ${SHOP_THEMES.find(o => o.value === theme)?.label}. Der Shop zeigt es beim nächsten Laden.`);
  }
  const shown = useMemo(() => {
    const q = search.trim().toLocaleLowerCase('de-DE');
    return (tenants ?? []).filter(t => !q || [t.name, t.slug, t.domain ?? ''].some(v => v.toLocaleLowerCase('de-DE').includes(q)));
  }, [tenants, search]);
  const active = tenants?.filter(t => t.isActive).length ?? 0;
  const live = tenants?.filter(t => t.isActive && t.domain).length ?? 0;
  return <div className="platform-page">
    <PageHeader title="Betriebe" description="Alle Betriebe der Plattform. Nur Plattformdaten, keine Bestellungen oder Kunden. Abrufe werden protokolliert."
      actions={<>
        <Button variant="secondary" icon="refresh" busy={busy} disabled={busy} onClick={() => void load()}>Aktualisieren</Button>
        <Button icon="plus" onClick={() => setCreating(true)}>Betrieb anlegen</Button>
      </>} />
    {created && <Notice tone={created.sent ? 'ok' : 'warn'}>
      <div className="platform-created">
        <span>{created.sent
          ? `„${created.tenant.name}“ ist angelegt. Die Einladung an ${created.invitation.email} ist verschickt; der Link gilt 7 Tage.`
          : `„${created.tenant.name}“ ist angelegt. ${created.mailError ?? 'Die Einladung konnte nicht verschickt werden.'}`}</span>
        {created.copied && <span>Kopiert: {created.copied.categories} Kategorien, {created.copied.products} Produkte, {created.copied.optionGroups} Optionsgruppen, {created.copied.menus} Menüs (ohne Fotos und Videos).</span>}
        <span>Usta und die Worker sind angelegt und bleiben aus, solange die KI aus ist. Ohne Domain ist der Shop nicht live; Rechtstexte trägt der Betrieb selbst ein.</span>
        {!created.sent && <span><Button variant="secondary" icon="send" busy={resending} disabled={resending} onClick={() => void resend(created.tenant.id)}>Einladung erneut senden</Button></span>}
        {resendError && <span className="platform-error">{resendError}</span>}
      </div>
    </Notice>}
    <ReadinessSheet tenant={checking} db={db} onClose={() => setChecking(null)} onLocked={onLocked} />
    <NewTenantSheet open={creating} db={db} post={post} tenants={tenants ?? []} onClose={() => setCreating(false)} onLocked={onLocked}
      onCreated={result => { setCreating(false); setCreated(result); setResendError(''); void load(); }} />
    {tenants && <section className="key-figures" aria-label="Betriebe in Zahlen">
      <KeyFigure icon="business" label="Betriebe" value={tenants.length} hint={`${active} aktiv, ${tenants.length - active} gesperrt`} />
      <KeyFigure icon="store" label="Mit Domain" value={live} hint="aktiv und mit eigener Domain" />
    </section>}
    <DataTable className="platform-table"
      toolbar={<TableSearch value={search} onChange={setSearch} placeholder="Name, Slug oder Domain" />}
      banner={(error || saved) && <div className="tbl-banner">{error ? <Notice tone="danger">{error}</Notice> : <Notice tone="ok">{saved}</Notice>}</div>}
      foot={tenants && tenants.length > 0 && <span>{shown.length === tenants.length ? `${tenants.length} Betriebe` : `${shown.length} von ${tenants.length} Betrieben`}</span>}>
      {!tenants ? (!error && <EmptyState compact title="Lädt …" />)
        : shown.length === 0 ? <EmptyState icon="business" title={search ? 'Keine Treffer.' : 'Noch keine Betriebe.'}>{search ? 'Suche ändern.' : undefined}</EmptyState>
        : <table className="tbl tbl-stack">
          <thead><tr><th>Betrieb</th><th>Domain</th><th>Status</th><th>Shop-Design</th><th className="hide-m">Angelegt</th><th><span className="sr-only">Was fehlt</span></th></tr></thead>
          <tbody>{shown.map(t => <tr key={t.id}>
            <td><span className="strong">{t.name}</span><span className="sub">{t.slug}</span></td>
            <td className="m-inline">{t.domain ?? <span className="muted">keine (nicht live)</span>}</td>
            <td className="m-right">{t.isActive ? <StatusBadge tone="ok" dot>Aktiv</StatusBadge> : <StatusBadge tone="danger" dot>Gesperrt</StatusBadge>}</td>
            <td><Segmented className="platform-theme" label={`Shop-Design von ${t.name}`} value={draftOf(t)}
              options={SHOP_THEMES.map(o => ({ value: o.value, label: o.label }))} onChange={theme => setDrafts(d => ({ ...d, [t.id]: theme }))} />
              <Button size="sm" busy={saving === t.id} disabled={!!saving || draftOf(t) === shopThemeOf(t)} aria-label={`Shop-Design von ${t.name} speichern`}
                onClick={() => void saveTheme(t)}>Speichern</Button></td>
            <td className="hide-m">{formatDateTime(t.createdAt)}</td>
            <td className="m-right"><Button variant="secondary" size="sm" icon="check" aria-label={`Was fehlt bei ${t.name}`} onClick={() => setChecking(t)}>Was fehlt</Button></td>
          </tr>)}</tbody>
        </table>}
    </DataTable>
  </div>;
}

// ---------------------------------------------------------------------------------------------
// Was fehlt (ship D): the readiness checklist of one business (platform_tenant_readiness_v1). Status only, no secrets,
// no fixing from here: the business sets these up itself.
// ---------------------------------------------------------------------------------------------
function ReadinessSheet({ tenant, db, onClose, onLocked }: { tenant: PlatformTenant | null; db: Db; onClose: () => void; onLocked: () => void }) {
  const [readiness, setReadiness] = useState<TenantReadiness | null>(null);
  const [usta, setUsta] = useState<TenantUstaAreas | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const tenantId = tenant?.id;
  const request = useRef(0);
  async function load(id: string) {
    const n = ++request.current;
    setBusy(true); setError('');
    const r = await loadTenantReadiness(db, id);
    if (n !== request.current) return;
    setBusy(false);
    if (r.locked) { onLocked(); return; }
    setError(r.error ?? '');
    setReadiness(r.data);
    // The Usta area switches beside it (read-only); a refusal only leaves the line out.
    const u = r.data ? await loadTenantUstaAreas(db, id) : null;
    if (n === request.current) setUsta(u?.data ?? null);
  }
  useEffect(() => {
    setReadiness(null); setUsta(null); setError(''); setBusy(false);
    if (!tenantId) return;
    void load(tenantId);
    return () => { request.current++; };
  }, [tenantId, db]);
  const lines = readiness ? readinessLines(readiness) : [];
  const steps = lines.filter(l => l.required);
  const info = lines.filter(l => !l.required);
  return <Sheet open={tenant !== null} onClose={onClose} title={`Was fehlt: ${tenant?.name ?? ''}`} side="right"
    subtitle={readiness ? `${readiness.done} von ${readiness.total} erledigt${readiness.isActive ? '' : ' · gesperrt'}` : undefined}
    note="Nur der Stand, keine Zugangsdaten. Einrichten muss der Betrieb selbst. Abrufe werden protokolliert."
    footer={<>
      <Button variant="secondary" icon="refresh" busy={busy} disabled={busy || !tenantId} onClick={() => tenantId && void load(tenantId)}>Aktualisieren</Button>
      <Button onClick={onClose}>Schließen</Button>
    </>}>
    <div className="platform-readiness">
      {error && <Notice tone="danger">{error}</Notice>}
      {!readiness ? (!error && <EmptyState compact title="Lädt …" />) : <>
        <Checklist label={`Was fehlt bei ${readiness.name}`} items={steps.map(l => ({ id: l.id, label: l.label, detail: l.detail, done: l.done }))} />
        {info.map(l => <p key={l.id} className="platform-readiness-info"><strong>{l.label}:</strong> {l.detail}</p>)}
        {usta && <p className="platform-readiness-info"><strong>Usta-Bereiche:</strong> {ustaAreasLine(usta)}</p>}
        {tenant && <p className="platform-readiness-info"><strong>Shop-Design:</strong> {shopDesignLabel(tenant)}. Ändern in der Spalte „Shop-Design“.</p>}
      </>}
    </div>
  </Sheet>;
}

// ---------------------------------------------------------------------------------------------
// Betrieb anlegen (ship B): one form, one transaction on the server (platformModel.ts createTenant).
// ---------------------------------------------------------------------------------------------
function NewTenantSheet({ open, db, post, tenants, onClose, onCreated, onLocked }: {
  open: boolean; db: Db; post: PlatformPost; tenants: readonly PlatformTenant[]; onClose: () => void;
  onCreated: (created: CreatedTenant) => void; onLocked: () => void;
}) {
  const [form, setForm] = useState<NewTenant>(EMPTY_NEW_TENANT);
  const [slugEdited, setSlugEdited] = useState(false);
  const [logo, setLogo] = useState<{ payload: NewTenantLogo; name: string } | null>(null);
  const [logoBusy, setLogoBusy] = useState(false);
  const [locales, setLocales] = useState<MessageLocale[]>([...FALLBACK_LOCALES]);
  const [problems, setProblems] = useState<Partial<Record<NewTenantField, string>>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const logoInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!open) return;
    setForm(EMPTY_NEW_TENANT); setSlugEdited(false); setLogo(null); setProblems({}); setError('');
    let live = true;
    void loadMessageLocales(db).then(list => { if (live) setLocales(list); });
    return () => { live = false; };
  }, [open, db]);
  const set = (field: NewTenantField, value: string) => setForm(f => ({
    ...f, [field]: value, ...(field === 'name' && !slugEdited ? { slug: slugFromName(value) } : {}),
  }));
  const dirty = form.name.trim() !== '' || form.ownerEmail.trim() !== '' || form.domain.trim() !== '' || logo !== null;

  async function chooseLogo(file: File | undefined) {
    if (logoInput.current) logoInput.current.value = '';
    if (!file) return;
    const problem = logoFileProblem(file);
    if (problem) { setError(problem); return; }
    setLogoBusy(true); setError('');
    try {
      const { image, type } = await prepareLogoImage(file);
      setLogo({ payload: await logoPayload(image, type), name: file.name });
    } catch (e) { setError(e instanceof Error ? e.message : 'Das Logo konnte nicht gelesen werden.'); }
    setLogoBusy(false);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found = newTenantProblems(form);
    setProblems(found);
    if (Object.keys(found).length) { setError('Bitte die markierten Felder prüfen.'); return; }
    setBusy(true); setError('');
    const r = await createTenant(post, form, logo?.payload ?? null);
    setBusy(false);
    if (r.locked) { onLocked(); return; }
    if (r.data) onCreated(r.data);
    else setError(r.error ?? 'Der Betrieb konnte nicht angelegt werden.');
  }

  const input = (field: NewTenantField, props: Record<string, unknown> = {}) => (id: string, describedBy: string | undefined) =>
    <input id={id} aria-describedby={describedBy} aria-invalid={problems[field] ? true : undefined} value={form[field]}
      onChange={e => { if (field === 'slug') setSlugEdited(true); set(field, e.target.value); }} {...props} />;
  return <Sheet open={open} onClose={onClose} title="Betrieb anlegen" side="right" onSubmit={e => void submit(e)} dirty={dirty}
    error={error || undefined} note="Usta und die Worker werden mit angelegt und bleiben aus, solange die KI aus ist."
    footer={close => <>
      <Button variant="secondary" onClick={close}>Abbrechen</Button>
      <Button type="submit" icon="plus" busy={busy} disabled={busy || logoBusy}>Anlegen und Inhaber einladen</Button>
    </>}>
    <div className="platform-form">
      <Field label="Name des Betriebs" error={problems.name}>{input('name', { required: true, maxLength: 120, autoFocus: true, placeholder: 'z. B. Mint Bistro' })}</Field>
      <Field label="Slug" hint="Kurzname in Adressen: Kleinbuchstaben, Ziffern und Bindestriche." error={problems.slug}>
        {input('slug', { required: true, maxLength: SLUG_MAX, autoCapitalize: 'none', spellCheck: false })}</Field>
      <Field label="Domain (optional)" hint="Ohne Domain ist der Shop nicht live. Erst eintragen, wenn die Domain freigegeben ist." error={problems.domain}>
        {input('domain', { maxLength: 253, autoCapitalize: 'none', spellCheck: false, placeholder: 'bestellen.beispiel.de' })}</Field>
      <Field label="Sprache" hint="Sprache der Einladung und der Nachrichten an den Inhaber." error={problems.locale}>
        {(id, describedBy) => <Select id={id} aria-describedby={describedBy} value={form.locale} onChange={e => set('locale', e.target.value)}>
          {locales.map(l => <option key={l.code} value={l.code}>{l.nativeName}</option>)}
        </Select>}</Field>
      <div className="field">
        <span className="field-label">Logo (optional)</span>
        <input ref={logoInput} type="file" accept={LOGO_ACCEPT} hidden onChange={e => void chooseLogo(e.target.files?.[0])} />
        <span className="platform-logo-row">
          <Button variant="secondary" icon="upload" busy={logoBusy} disabled={logoBusy} onClick={() => logoInput.current?.click()}>{logo ? 'Anderes Logo wählen' : 'Logo wählen'}</Button>
          {logo && <><span className="platform-logo-name">{logo.name}</span><Button variant="ghost" onClick={() => setLogo(null)}>Entfernen</Button></>}
        </span>
        <span className="field-hint">PNG, JPG, WebP oder SVG. Ein SVG wird als PNG gespeichert, große Bilder werden verkleinert (höchstens 512 KB).</span>
      </div>
      <Field label="Design" hint="Das Shop-Design des Betriebs; später in der Spalte „Shop-Design“ änderbar.">
        {(id, describedBy) => <Select id={id} aria-describedby={describedBy} value={form.designPreset} onChange={e => set('designPreset', e.target.value as ShopTheme)}>
          {SHOP_THEMES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
        </Select>}</Field>
      <Field label="E-Mail des Inhabers" hint="Bekommt die Einladung als Inhaber; der Link gilt 7 Tage." error={problems.ownerEmail}>
        {input('ownerEmail', { type: 'email', required: true, maxLength: 254, placeholder: 'inhaber@beispiel.de' })}</Field>
      <Field label="Sortiment kopieren von (optional)" hint="Was der Shop zeigt: aktive Kategorien, Produkte, Optionen und Menüs mit Verkaufspreisen, ohne SKU/EAN, Fotos, Videos und Kosten. Allergene und Zusatzstoffe trägt der neue Betrieb selbst ein.">
        {(id, describedBy) => <Select id={id} aria-describedby={describedBy} value={form.copyFrom} onChange={e => set('copyFrom', e.target.value)}>
          <option value="">Nicht kopieren</option>
          {tenants.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </Select>}</Field>
      <p className="platform-form-note">Startet geschlossen, ohne Lieferung und ohne Rechtstexte (der Shop nimmt erst Bestellungen an, wenn der Betrieb sie verbunden oder eingetragen hat). Du wirst kein Mitglied des Betriebs.</p>
    </div>
  </Sheet>;
}

// ---------------------------------------------------------------------------------------------
// Systemzustand (ops_platform_health_v1, read-only).
// ---------------------------------------------------------------------------------------------
function PlatformHealthPage({ db, onLocked }: { db: Db; onLocked: () => void }) {
  const [health, setHealth] = useState<PlatformHealth | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function load() {
    setBusy(true);
    const r = await loadPlatformHealth(db);
    setBusy(false);
    if (r.locked) { onLocked(); return; }
    setError(r.error ?? '');
    if (r.data) setHealth(r.data);
  }
  useEffect(() => { void load(); }, [db]);
  const jobs = health ? jobRows(health) : [];
  const tenants = health?.tenants ?? [];
  return <div className="platform-page">
    <PageHeader title="Systemzustand" description={health ? `Stand ${formatDateTime(health.generatedAt)}. Nur Zähler, keine Kundendaten. Abrufe werden protokolliert.`
      : 'Hintergrund-Jobs und offene Punkte aller Betriebe. Nur Zähler, keine Kundendaten.'}
      actions={<Button variant="secondary" icon="refresh" busy={busy} disabled={busy} onClick={() => void load()}>Aktualisieren</Button>} />
    {error && <Notice tone="danger">{error}</Notice>}
    {!health ? (!error && <EmptyState compact title="Lädt …" />) : <div className="page-stack">
      <section className="key-figures" aria-label="Systemzustand in Zahlen">
        <KeyFigure icon="business" label="Betriebe mit offenen Punkten" value={tenants.length} tone={tenants.length ? 'danger' : 'neutral'} />
        <KeyFigure icon="refresh" label="Jobs überfällig" value={jobs.filter(j => j.stale).length} tone={jobs.some(j => j.stale) ? 'danger' : 'neutral'}
          hint={`Grenze ${Number(health.thresholds?.jobStaleMinutes) || 20} Min.`} />
        <KeyFigure icon="newsletter" label="Alarm-Mails fehlgeschlagen" value={health.jobs?.opsAlertsMailFailed ?? 0} hint="im letzten Lauf" />
      </section>
      <Panel title="Hintergrund-Jobs" description="Letzter Lauf je Job.">
        {jobs.map(j => <div key={j.key} className="list-row"><div className="list-row-main"><span className="list-row-body">
          <span className="list-row-title">{j.label}</span><span className="list-row-meta">{formatDateTime(j.at)}</span></span></div>
          <div className="list-row-trailing">{j.stale ? <StatusBadge tone="warn" dot>Überfällig</StatusBadge> : <StatusBadge tone="ok" dot>Läuft</StatusBadge>}</div></div>)}
      </Panel>
      <DataTable className="platform-table" toolbar={<strong>Betriebe mit offenen Punkten</strong>}>
        {tenants.length === 0 ? <EmptyState icon="ok" title="Keine offenen Punkte.">Bei keinem Betrieb hängt gerade etwas.</EmptyState>
          : <table className="tbl tbl-stack">
            <thead><tr><th>Betrieb</th><th>Offene Punkte</th><th className="num">Summe</th></tr></thead>
            <tbody>{tenants.map(t => <tr key={t.tenantId}>
              <td><span className="strong">{t.name}</span>{!t.isActive && <span className="sub">gesperrt</span>}</td>
              <td><ul className="platform-signals">{openSignals(t).map(([label, count]) => <li key={label}>{label}: <strong>{count}</strong></li>)}</ul></td>
              <td className="num m-right strong">{openSignalTotal(t)}</td>
            </tr>)}</tbody>
          </table>}
      </DataTable>
    </div>}
  </div>;
}

// ---------------------------------------------------------------------------------------------
// Usta-Testküche (docs/USTA_TESTKUECHE.md "Lernen aus dem Betrieb"): failed real Usta answers, scrubbed by the Worker
// (no customer data, the business only as a hash, 30 days), as candidates for new eval cases. Export one as the draft
// of a case file for the repository (promotion is that reviewed file), or discard it. Per business the collection can
// be switched off; that deletes the business's candidates.
// ---------------------------------------------------------------------------------------------
function download(name: string, content: string) {
  const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const tokensOf = (c: UstaCandidate) => c.inputTokens + c.cacheWriteTokens + c.cacheReadTokens;

function PlatformUstaPage({ db, onLocked }: { db: Db; onLocked: () => void }) {
  const [status, setStatus] = useState<CandidateStatus>('new');
  const [data, setData] = useState<UstaCandidates | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [done, setDone] = useState('');
  async function load(next = status) {
    setBusy(true);
    const r = await loadUstaCandidates(db, next);
    setBusy(false);
    if (r.locked) { onLocked(); return; }
    setError(r.error ?? '');
    if (r.data) setData(r.data);
  }
  useEffect(() => { void load(status); }, [db, status]);
  async function review(c: UstaCandidate, next: CandidateStatus, exportFirst = false) {
    if (working) return;
    if (exportFirst) download(candidateFileName(c), `${JSON.stringify(candidateCaseDraft(c), null, 1)}\n`);
    setWorking(c.id); setDone('');
    const r = await reviewUstaCandidate(db, c.id, next);
    setWorking(null);
    if (r.locked) { onLocked(); return; }
    if (r.error) { setError(r.error); return; }
    setDone(next === 'promoted' ? 'Als Entwurf eines Testfalls gespeichert und als übernommen markiert. Erwartung festlegen und die Datei im Repository prüfen lassen.'
      : next === 'discarded' ? 'Verworfen.' : 'Wieder als neu markiert.');
    void load();
  }
  async function toggle(tenantId: string, enabled: boolean) {
    if (working) return;
    setWorking(tenantId); setDone('');
    const r = await setUstaCandidateCollection(db, tenantId, enabled);
    setWorking(null);
    if (r.locked) { onLocked(); return; }
    if (r.error) { setError(r.error); return; }
    setDone(enabled ? 'Sammeln eingeschaltet.' : `Sammeln ausgeschaltet${r.data?.deleted ? `, ${r.data.deleted} Kandidaten gelöscht` : ''}.`);
    void load();
  }
  const list = data?.candidates ?? [];
  const tenants = (data?.tenants ?? []).filter(t => t.usta);
  return <div className="platform-page">
    <PageHeader title="Usta-Testküche" description="Fehlgeschlagene Usta-Antworten aus dem Betrieb als Kandidaten für neue Testfälle: pseudonymisiert und bereinigt, ohne Kundendaten, der Betrieb nur als Prüfsumme, 30 Tage. Abrufe werden protokolliert."
      actions={<>
        <Button variant="secondary" icon="refresh" busy={busy} disabled={busy} onClick={() => void load()}>Aktualisieren</Button>
        <Button variant="secondary" icon="download" disabled={!list.length} onClick={() => download(`usta-kandidaten-${status}.json`, candidatesExport(list))}>Alle exportieren</Button>
      </>} />
    {error && <Notice tone="danger">{error}</Notice>}
    {done && <Notice tone="ok">{done}</Notice>}
    <div className="page-stack">
      <Segmented label="Kandidaten" value={status} onChange={setStatus}
        options={(['new', 'promoted', 'discarded'] as const).map(s => ({ value: s, label: `${CANDIDATE_STATUS_LABELS[s]}${data ? ` (${data.counts?.[s] ?? 0})` : ''}` }))} />
      {!data ? (!error && <EmptyState compact title="Lädt …" />)
        : list.length === 0 ? <EmptyState icon="ok" title="Keine Kandidaten.">{status === 'new' ? 'Gerade gibt es keine fehlgeschlagene Antwort zu prüfen.' : 'Hier ist nichts.'}</EmptyState>
        : list.map(c => <Panel key={c.id} className="usta-candidate"
          title={<>{candidateOutcomeLabel(c.outcome)} <span className="muted">· {CANDIDATE_AREA_LABELS[c.area]}</span></>}
          description={`${formatDateTime(c.createdAt)} · ${c.model ?? 'ohne Modellaufruf'} · ${tokensOf(c)} Tokens ein, ${c.outputTokens} aus · gelöscht ab ${formatDateTime(c.expiresAt)}`}
          actions={c.status === 'new' ? <>
            <Button size="sm" icon="download" busy={working === c.id} disabled={!!working} onClick={() => void review(c, 'promoted', true)}>Als Testfall exportieren</Button>
            <Button size="sm" variant="secondary" icon="trash" disabled={!!working} onClick={() => void review(c, 'discarded')}>Verwerfen</Button>
          </> : <Button size="sm" variant="secondary" icon="undo" disabled={!!working} onClick={() => void review(c, 'new')}>Wieder neu</Button>}>
          {c.history.length > 0 && <ul className="usta-candidate-history">{c.history.map((t, i) => <li key={i}><span className="muted">{t.role === 'user' ? 'Person' : 'Usta'}:</span> {t.content}</li>)}</ul>}
          <pre className="usta-candidate-text">{c.requestText}</pre>
          {Object.keys(c.detail ?? {}).length > 0 && <p className="muted">{JSON.stringify(c.detail)}</p>}
        </Panel>)}
      <Panel title="Sammeln je Betrieb" description="Nur Betriebe mit Usta. Aus: Es wird nichts mehr gesammelt, und die Kandidaten dieses Betriebs werden sofort gelöscht.">
        {tenants.length === 0 ? <p className="muted">Kein Betrieb hat Usta eingeschaltet.</p>
          : tenants.map(t => <div key={t.id} className="list-row"><div className="list-row-main"><span className="list-row-body">
            <span className="list-row-title">{t.name}</span></span></div>
            <div className="list-row-trailing">
              {t.collecting ? <StatusBadge tone="ok" dot>Sammelt</StatusBadge> : <StatusBadge tone="neutral" dot>Aus</StatusBadge>}
              <Button size="sm" variant="secondary" busy={working === t.id} disabled={!!working} aria-label={`Sammeln bei ${t.name} ${t.collecting ? 'ausschalten' : 'einschalten'}`}
                onClick={() => void toggle(t.id, !t.collecting)}>{t.collecting ? 'Ausschalten' : 'Einschalten'}</Button>
            </div></div>)}
      </Panel>
    </div>
  </div>;
}
