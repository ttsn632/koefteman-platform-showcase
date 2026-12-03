import { useEffect, useState, type FormEvent } from 'react';
import { supabase } from './main';
import LogoSettings from './LogoSettings';
import IconSettings from './IconSettings';
import DeliverySettings from './DeliverySettings';
import KitchenAlertSettings from './KitchenAlertSettings';
import AbuseProtectionSettings from './AbuseProtectionSettings';
import AdHashtagSettings from './AdHashtagSettings';
import DemoModeSettings from './DemoModeSettings';
import ClosedDaysSettings from './ClosedDaysSettings';
import { HOURS_CHANGED } from './hoursAgentModel';
import type { DemoModeState } from './useDemoMode';
import type { useTenantLogo } from './useTenantLogo';
import type { useTenantIcon } from './useTenantIcon';
import PageHeader from './ui/PageHeader';
import SubNav from './ui/SubNav';
import { SETTINGS_SECTIONS, isSettingsSection, type SettingsSection } from './settingsModel';
import Panel from './ui/Panel';
import SaveBar from './ui/SaveBar';
import Switch from './ui/Switch';
import EmptyState from './ui/EmptyState';
import Field from './ui/Field';
import { MAX_WAIT_MINUTES, waitForm, waitUpdate, type WaitTimes } from './waitTimesModel';
import { useUstaChanged } from './useUstaChanged';

type OpeningHour = { weekday: number; is_closed: boolean; opens_at: string | null; closes_at: string | null };
type Profile = { name: string; phone: string; email: string; address_line1: string; postal_code: string; city: string };
const emptyProfile: Profile = { name: '', phone: '', email: '', address_line1: '', postal_code: '', city: '' };
const WEEKDAYS = ['', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];

const sectionKey = 'koefteman-admin-settings-section';
const savedSection = (): SettingsSection => { try { const v = localStorage.getItem(sectionKey); return isSettingsSection(v) ? v : 'profile'; } catch { return 'profile'; } };

// System -> Einstellungen: the business profile, logo and icon, opening hours (with pickup and delivery time), delivery, the order alarm, abuse
// protection, the hashtags of the ad texts and the Vorführ-Modus, one section at a time (the chosen section is remembered
// in this browser).
export default function SettingsPage({ tenantId, tenantName, logo, icon, onTenantName, demo }: {
  tenantId: string; tenantName: string; logo: ReturnType<typeof useTenantLogo>; icon: ReturnType<typeof useTenantIcon>;
  onTenantName: (name: string) => void; demo: DemoModeState;
}) {
  const db = supabase as any;
  const [section, setSection] = useState<SettingsSection>(savedSection);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileMessage, setProfileMessage] = useState('');
  const [hours, setHours] = useState<OpeningHour[] | null>(null);
  // The hours as last read or saved: sent as p_expected, so a form opened before a change (Usta's card, another tab) never
  // overwrites it.
  const [savedHours, setSavedHours] = useState<OpeningHour[] | null>(null);
  const [hoursSaving, setHoursSaving] = useState(false);
  const [hoursMessage, setHoursMessage] = useState('');
  const [loadError, setLoadError] = useState('');
  const [hoursError, setHoursError] = useState('');
  const [waits, setWaits] = useState<WaitTimes | null>(null);
  const [waitsSaving, setWaitsSaving] = useState(false);
  const [waitsMessage, setWaitsMessage] = useState('');

  useEffect(() => { try { localStorage.setItem(sectionKey, section); } catch { /* storage blocked: the section is not remembered */ } }, [section]);
  // Wait times changed by a card of Usta in the chat (docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md): read again.
  const ustaChanged = useUstaChanged('delivery');
  useEffect(() => {
    if (!ustaChanged) return;
    void db.from('tenants').select('pickup_minutes,delivery_minutes').eq('id', tenantId).maybeSingle()
      .then(({ data, error }: { data: any; error: { message: string } | null }) => { if (!error) setWaits(waitForm(data)); });
  }, [ustaChanged]);
  useEffect(() => {
    let live = true;
    setProfile(null); setHours(null); setLoadError(''); setHoursError(''); setProfileMessage(''); setHoursMessage('');
    setWaits(null); setWaitsMessage('');
    // Read on its own so a database without the wait-time columns still loads the profile and the opening hours.
    void db.from('tenants').select('pickup_minutes,delivery_minutes').eq('id', tenantId).maybeSingle()
      .then(({ data, error }: { data: any; error: { message: string } | null }) => { if (!live) return; if (error) setWaitsMessage(error.message); else setWaits(waitForm(data)); });
    void Promise.all([
      db.from('tenants').select('name,phone,email,address_line1,postal_code,city').eq('id', tenantId).maybeSingle(),
      db.from('tenant_opening_hours').select('weekday,is_closed,opens_at,closes_at').eq('tenant_id', tenantId).order('weekday'),
    ]).then(([t, h]: { data: any; error: { message: string } | null }[]) => {
      if (!live) return;
      if (t.error) setLoadError(t.error.message);
      const r = t.data ?? {};
      setProfile({ name: r.name ?? '', phone: r.phone ?? '', email: r.email ?? '', address_line1: r.address_line1 ?? '', postal_code: r.postal_code ?? '', city: r.city ?? '' });
      if (h.error) setHoursError(h.error.message);
      setHours(h.error ? [] : h.data ?? []); setSavedHours(h.error ? null : h.data ?? []);
    });
    return () => { live = false; };
  }, [tenantId]);
  async function reloadHours() {
    const { data, error } = await db.from('tenant_opening_hours').select('weekday,is_closed,opens_at,closes_at').eq('tenant_id', tenantId).order('weekday');
    if (error) return false;
    setHours(data ?? []); setSavedHours(data ?? []);
    return true;
  }
  useEffect(() => {
    const reload = () => { void reloadHours(); };
    window.addEventListener(HOURS_CHANGED, reload);
    return () => window.removeEventListener(HOURS_CHANGED, reload);
  }, [tenantId]);

  async function saveProfile(e: FormEvent) {
    e.preventDefault();
    if (!profile) return;
    setProfileSaving(true);
    const { error } = await db.from('tenants').update({ ...profile, name: profile.name.trim() }).eq('id', tenantId);
    setProfileMessage(error ? error.message : 'Gespeichert.');
    if (!error) onTenantName(profile.name.trim());
    setProfileSaving(false);
  }
  // Through set_opening_hours_v1 (migration 202612022301): validated and audited (opening_hours.updated), the same path
  // Usta's card takes.
  async function saveHours() {
    if (!hours?.length) return;
    setHoursSaving(true); setHoursMessage('');
    const asDays = (rows: OpeningHour[]) => rows.map(h => ({ weekday: h.weekday, closed: h.is_closed, opens: h.is_closed ? null : (h.opens_at ?? '11:00').slice(0, 5),
      closes: h.is_closed ? null : (h.closes_at ?? '22:00').slice(0, 5) }));
    const days = asDays(hours);
    const expected = savedHours && savedHours.length === hours.length ? asDays(savedHours) : null;
    const { data, error } = await db.rpc('set_opening_hours_v1', { p_tenant_id: tenantId, p_days: days, p_expected: expected, p_source: 'admin_ui' });
    if (error?.hint === 'stale') {
      const reloaded = await reloadHours();
      setHoursMessage(`Die Öffnungszeiten wurden inzwischen geändert (etwa über Usta)${reloaded ? '; hier steht jetzt der aktuelle Stand' : ''}. Nichts gespeichert.`);
      setHoursSaving(false);
      return;
    }
    if (!error) setSavedHours(hours);
    setHoursMessage(error ? (error.hint === 'invalid_hours' ? 'Bitte je offenem Tag Öffnungs- und Schließzeit angeben; sie dürfen nicht gleich sein.' : error.message)
      : data?.changed === false ? 'Keine Änderung.' : 'Öffnungszeiten gespeichert.');
    setHoursSaving(false);
  }
  async function saveWaits() {
    if (!waits) return;
    const { update, error: formError } = waitUpdate(waits);
    if (!update) { setWaitsMessage(formError); return; }
    setWaitsSaving(true); setWaitsMessage('');
    const { error } = await db.from('tenants').update(update).eq('id', tenantId);
    setWaitsMessage(error ? error.message : 'Abhol- und Lieferzeit gespeichert.');
    setWaitsSaving(false);
  }
  const edit = (patch: Partial<Profile>) => setProfile(p => (p ? { ...p, ...patch } : p));
  const setHour = (weekday: number, patch: Partial<OpeningHour>) => setHours(rows => rows && rows.map(x => (x.weekday === weekday ? { ...x, ...patch } : x)));

  // Shown in the shop header as "Abholung ca. 15 Min." and "Lieferung ca. 40 Min."; an empty field hides that part.
  const waitsPanel = () => <Panel className="settings-card" title="Abhol- und Lieferzeit" description="Steht im Shop oben bei den Öffnungszeiten. Leer lassen, wenn sie nicht angezeigt werden soll.">
    {waits ? <div className="form-grid">
      {(['pickup', 'delivery'] as const).map(key => <Field key={key} label={key === 'pickup' ? 'Abholung ca. (Minuten)' : 'Lieferung ca. (Minuten)'} hint={key === 'delivery' ? 'Nur sichtbar, solange die Lieferung aktiv ist.' : undefined}>
        {(id, describedBy) => <input id={id} aria-describedby={describedBy} type="number" inputMode="numeric" min={1} max={MAX_WAIT_MINUTES} step={1} placeholder={key === 'pickup' ? 'z. B. 15' : 'z. B. 40'}
          value={waits[key]} onChange={e => setWaits(w => (w ? { ...w, [key]: e.target.value } : w))} />}
      </Field>)}
    </div> : !waitsMessage && <EmptyState compact title="Wird geladen …" />}
    <SaveBar message={waitsMessage} saving={waitsSaving} disabled={!waits} label="Zeiten speichern" onSave={() => void saveWaits()} />
  </Panel>;

  const body = () => {
    switch (section) {
      case 'profile': return loadError ? <EmptyState icon="store" title="Der Betrieb konnte nicht geladen werden.">{loadError}</EmptyState>
        : !profile ? <EmptyState compact title="Wird geladen …" /> : <Panel className="settings-card" title="Betrieb" description="Steht im Impressum, auf Belegen und in E-Mails.">
        <form onSubmit={e => void saveProfile(e)}><div className="form-grid">
          <label className="span-2">Name des Betriebs<input value={profile.name} onChange={e => edit({ name: e.target.value })} /></label>
          <label>Telefon<input value={profile.phone} onChange={e => edit({ phone: e.target.value })} /></label>
          <label>E-Mail<input value={profile.email} onChange={e => edit({ email: e.target.value })} /></label>
          <label className="span-2">Adresse<input value={profile.address_line1} onChange={e => edit({ address_line1: e.target.value })} /></label>
          <label>PLZ<input value={profile.postal_code} onChange={e => edit({ postal_code: e.target.value })} /></label>
          <label>Ort<input value={profile.city} onChange={e => edit({ city: e.target.value })} /></label>
        </div><SaveBar message={profileMessage} saving={profileSaving} label="Speichern" /></form>
      </Panel>;
      case 'brand': return <>
        <LogoSettings tenantId={tenantId} tenantName={tenantName} logo={logo.logo} src={logo.src} onChange={logo.setLogo} />
        <IconSettings tenantId={tenantId} tenantName={tenantName} icon={icon.icon} onChange={icon.setIcon} />
      </>;
      case 'hours': return hoursError ? <EmptyState icon="hours" title="Die Öffnungszeiten konnten nicht geladen werden.">{hoursError}</EmptyState>
        : !hours ? <EmptyState compact title="Wird geladen …" /> : <><Panel className="settings-card" title="Öffnungszeiten" description="Außerhalb dieser Zeiten nimmt der Onlineshop keine neuen Bestellungen an.">
        <div className="opening-hours">{hours.map(h => <div className="opening-hour-row" key={h.weekday}>
          <strong>{WEEKDAYS[h.weekday]}</strong>
          <Switch label="Geschlossen" checked={h.is_closed} onChange={e => setHour(h.weekday, { is_closed: e.target.checked })} />
          <input type="time" aria-label="Öffnet um" disabled={h.is_closed} value={(h.opens_at ?? '11:00').slice(0, 5)} onChange={e => setHour(h.weekday, { opens_at: e.target.value })} />
          <span>bis</span>
          <input type="time" aria-label="Schließt um" disabled={h.is_closed} value={(h.closes_at ?? '22:00').slice(0, 5)} onChange={e => setHour(h.weekday, { closes_at: e.target.value })} />
        </div>)}</div>
        <SaveBar message={hoursMessage} saving={hoursSaving} label="Öffnungszeiten speichern" onSave={() => void saveHours()} />
      </Panel><ClosedDaysSettings tenantId={tenantId} />{waitsPanel()}</>;
      case 'delivery': return <DeliverySettings tenantId={tenantId} />;
      case 'alarm': return <KitchenAlertSettings tenantId={tenantId} />;
      case 'abuse': return <AbuseProtectionSettings tenantId={tenantId} />;
      case 'ads': return <AdHashtagSettings tenantId={tenantId} />;
      case 'demo': return <DemoModeSettings demo={demo} />;
    }
  };

  return <div className="settings-page settings-v2">
    <PageHeader title="Einstellungen" />
    <div className="settings-layout">
      <SubNav label="Einstellungen" items={SETTINGS_SECTIONS} value={section} onChange={setSection} />
      <div className="settings-body">{body()}</div>
    </div>
  </div>;
}
