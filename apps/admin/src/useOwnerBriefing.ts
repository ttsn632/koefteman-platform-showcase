import { useCallback, useEffect, useState } from 'react';
import { parseBriefing, parseBriefingSettings, type BriefingFacts, type BriefingSettings } from './ownerBriefingModel';
import { isManager, type Role } from './roleModel';

// The Chef-Briefing of the signed-in person (docs/CHEF_BRIEFING.md): their settings (start page, e-mail opt-in, the
// restaurant's hour) and yesterday's briefing, read under their own login (get_owner_briefing_settings_v1,
// owner_briefing_v1: owners and admins only, checked in the database). Read again every 15 minutes, so a tab left open
// overnight shows the new day's briefing in the morning. Every other role reads nothing and keeps the classic admin.
export type BriefingState = { facts: BriefingFacts } | { error: string } | null;
export type OwnerBriefing = {
  settings: BriefingSettings | null; briefing: BriefingState;
  save: (patch: Partial<Pick<BriefingSettings, 'startPage' | 'briefingEmail' | 'sendHour'>>) => Promise<string | null>;
};

const REFRESH_MS = 15 * 60000;

export function saveErrorText(error: { code?: string } | null | undefined): string {
  if (error?.code === '22023') return 'Bitte eine Uhrzeit zwischen 5 und 11 Uhr wählen.';
  if (error?.code === '42501') return 'Nur Inhaber und Admins eines aktiven Betriebs können das ändern.';
  return 'Konnte nicht gespeichert werden. Bitte erneut versuchen.';
}

export function useOwnerBriefing(db: any, tenantId: string | null, role: Role | null): OwnerBriefing {
  const manager = isManager(role);
  const [settings, setSettings] = useState<BriefingSettings | null>(null);
  const [briefing, setBriefing] = useState<BriefingState>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => { const t = window.setInterval(() => setTick(n => n + 1), REFRESH_MS); return () => window.clearInterval(t); }, []);
  useEffect(() => { setSettings(null); setBriefing(null); }, [tenantId, role]);
  useEffect(() => {
    if (!db || !tenantId || !role) return;
    let live = true;
    Promise.resolve(db.rpc('get_owner_briefing_settings_v1', { p_tenant_id: tenantId }))
      .then((r: any) => { if (live) setSettings(parseBriefingSettings(r?.error ? null : r?.data)); }, () => { if (live) setSettings(parseBriefingSettings(null)); });
    if (manager) Promise.resolve(db.rpc('owner_briefing_v1', { p_tenant_id: tenantId })).then((r: any) => {
      if (!live) return;
      const facts = r?.error ? null : parseBriefing(r?.data);
      setBriefing(facts ? { facts } : { error: 'Das Briefing konnte nicht geladen werden.' });
    }, () => { if (live) setBriefing({ error: 'Das Briefing konnte nicht geladen werden.' }); });
    return () => { live = false; };
  }, [db, tenantId, role, manager, tick]);
  const save = useCallback(async (patch: Partial<Pick<BriefingSettings, 'startPage' | 'briefingEmail' | 'sendHour'>>) => {
    if (!db || !tenantId) return saveErrorText(null);
    const { data, error } = await db.rpc('set_owner_briefing_settings_v1', { p_tenant_id: tenantId, p_settings: patch, p_source: 'admin_ui' });
    if (error) return saveErrorText(error);
    setSettings(parseBriefingSettings(data));
    return null;
  }, [db, tenantId]);
  return { settings: manager ? settings : null, briefing: manager ? briefing : null, save };
}
