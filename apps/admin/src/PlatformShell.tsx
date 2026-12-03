import { useState, type ReactNode } from 'react';
import { PLATFORM_LABELS, PLATFORM_VIEWS, type PlatformView } from './platformModel';
import { userInitials, type SidebarMode } from './sidebarModel';
import AppShell from './ui/AppShell';
import Button from './ui/Button';
import { MenuItem } from './ui/Popover';
import Sheet from './ui/Sheet';

// The frame of the platform area (/plattform, docs/PLATTFORM_KONSOLE.md): the same AppShell as the business area, but
// above the businesses. The sidebar has only the console (Betriebe, Systemzustand): no business, no business picker, no
// search over a business's records, no order acceptance or alarms, no agent. "Zum Betrieb" in the user menu goes back
// to the business area.
export const PLATFORM_BRAND = 'Plattform-Konsole';
export const PLATFORM_ROLE = 'Plattform-Admin';

type PlatformShellProps = {
  mode: SidebarMode; onToggleSidebar: (open: boolean) => void; current: PlatformView; onSelect: (view: PlatformView) => void;
  userEmail?: string | null; onLeave: () => void; onSignOut: () => void; children: ReactNode;
};

export default function PlatformShell({ mode, onToggleSidebar, current, onSelect, userEmail, onLeave, onSignOut, children }: PlatformShellProps) {
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const userMenu = (close: () => void) => <>
    <MenuItem icon="back" onClick={() => { close(); onLeave(); }}>Zum Betrieb</MenuItem>
    <hr className="menu-sep" />
    <MenuItem icon="signout" danger onClick={() => { close(); setConfirmSignOut(true); }}>Abmelden</MenuItem>
  </>;
  const user = { initials: userInitials(userEmail), name: userEmail || 'Angemeldet', role: PLATFORM_ROLE };
  return <>
    <AppShell brand={{ name: PLATFORM_BRAND }} groups={[{ label: 'Plattform', items: PLATFORM_VIEWS.map(id => ({ id, label: PLATFORM_LABELS[id], icon: id })) }]}
      current={current} onSelect={onSelect} mode={mode} onToggleSidebar={onToggleSidebar} breadcrumb={{ group: 'Plattform', label: PLATFORM_LABELS[current] }}
      agentOpen={false} agentAvailable={false} onToggleAgent={() => {}} user={user} userMenu={userMenu} density="standard">
      {children}
    </AppShell>
    <Sheet open={confirmSignOut} onClose={() => setConfirmSignOut(false)} title="Wirklich abmelden?"
      footer={<><Button variant="secondary" onClick={() => setConfirmSignOut(false)}>Abbrechen</Button>
        <Button variant="danger" onClick={() => { setConfirmSignOut(false); onSignOut(); }}>Abmelden</Button></>}>
      <p>Du wirst aus dem Admin abgemeldet.</p>
    </Sheet>
  </>;
}
