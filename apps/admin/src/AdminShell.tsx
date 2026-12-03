import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AGENT_ACTIVE, agentAvailable, agentContext, agentPanelMode } from './agentModel';
import { actionAllowed, type AgentAction, type OrdersFilter } from './agentAnswer';
import AdminCommandPalette from './AdminCommandPalette';
import {
  approvalsOf, KITCHEN_AGENT_BUSY, KITCHEN_AGENT_EMPTY, KITCHEN_AGENT_FOOTER, KITCHEN_AGENT_PLACEHOLDER, KITCHEN_AGENT_PROMPTS, KITCHEN_AGENT_STATUS, USTA,
  type AgentSession,
} from './kitchenAgentModel';
import { HOURS_AGENT_BUSY, HOURS_AGENT_EMPTY, HOURS_AGENT_FOOTER, HOURS_AGENT_PLACEHOLDER, HOURS_AGENT_PROMPTS, HOURS_AGENT_STATUS } from './hoursAgentModel';
import { STATS_AGENT_BUSY, STATS_AGENT_EMPTY, STATS_AGENT_FOOTER, STATS_AGENT_PLACEHOLDER, STATS_AGENT_PROMPTS, STATS_AGENT_STATUS } from './statsAgentModel';
import { BELEGE_AGENT_BUSY, BELEGE_AGENT_EMPTY, BELEGE_AGENT_FOOTER, BELEGE_AGENT_PLACEHOLDER, BELEGE_AGENT_PROMPTS, BELEGE_AGENT_STATUS, BELEGE_UPLOAD_BUSY, ORDERS_WITH_RECEIPTS_PLACEHOLDER, RECEIPT_FILE_ACCEPT, RECEIPT_FILE_ATTACH } from './belegeAgentModel';
import { HACCP_AGENT_BUSY, HACCP_AGENT_EMPTY, HACCP_AGENT_FOOTER, HACCP_AGENT_PLACEHOLDER, HACCP_AGENT_PROMPTS, HACCP_AGENT_STATUS, STAFF_AGENT_BUSY, STAFF_AGENT_EMPTY, STAFF_AGENT_FOOTER, STAFF_AGENT_PLACEHOLDER, STAFF_AGENT_PROMPTS, STAFF_AGENT_STATUS } from './staffHaccpAgentModel';
import { CHANGE_AGENT_TEXTS } from './changeAgentModel';
import { MENU_FILE_ACCEPT, MENU_FILE_ATTACH, SORTIMENT_AGENT_BUSY, SORTIMENT_AGENT_EMPTY, SORTIMENT_AGENT_FOOTER, SORTIMENT_AGENT_PLACEHOLDER, SORTIMENT_AGENT_PROMPTS, SORTIMENT_AGENT_STATUS, SORTIMENT_IMPORT_BUSY } from './sortimentAgentModel';
import { requestIntent } from './commandIntent';
import type { PaletteAccess, PaletteAction } from './commandPaletteModel';
import type { PaletteSource } from './commandSearch';
import { ROLE_LABELS, type Role, type View } from './roleModel';
import { initialSidebarCollapsed, isFullWidth, navBadge, navGroupOf, navGroups, navLayoutFor, navTabs, saveSidebarCollapsed, UNTITLED_NAV_GROUP, userInitials, type SidebarMode } from './sidebarModel';
import { navDensityFor, resolveTheme, THEME_CHOICES, type Density } from './themeModel';
import { useAdminTheme } from './useTheme';
import AgentPanel, { AgentBar, AgentContext, type LiveAgent } from './ui/AgentPanel';
import type { GuideIntegration, GuideLink } from './ustaGuides';
import AppShell, { type ShellAgent, type ShellNavItem } from './ui/AppShell';
import { BrandTile } from './ui/BrandMark';
import Button from './ui/Button';
import Icon from './ui/Icon';
import { MenuItem } from './ui/Popover';
import Segmented from './ui/Segmented';
import Sheet, { confirmDiscard } from './ui/Sheet';
import { PHONE_QUERY, WIDE_QUERY, useMediaQuery } from './ui/useMediaQuery';

// The admin's navigation on top of the generic AppShell (admin redesign stage 1): views of the role in the groups
// "Betrieb" (no visible heading), "Büro", "Wachstum" and "System" (sidebarModel.ts); for the kitchen role no sidebar but
// its pages as big tabs under the header (navLayoutFor, navTabs: the kitchen host's order and labels) with Abmelden at
// the right end; the business top left (switcher in
// its popover); the user button in the foot with Einstellungen, Darstellung (System, Hell, Dunkel; saved per user), the
// shortcuts, for platform admins the way to the platform area ("Plattform-Konsole", /plattform; the console is not part
// of a business) and sign-out. The header's search field and ⌘K ("Suchen oder Usta fragen") open Usta's panel where
// Usta is live for the person on this page, otherwise the palette over pages, commands and records (its Wissen scope
// says "Noch nicht aktiv" until the knowledge search is switched on); ⇧⌘K, "Seiten und Befehle" in the sidebar (on phones
// the drawer) and in the agent panel's head always open the palette, ⌘K closes it again. The header's
// sun/moon switches between Hell and Dunkel. The agent panel of each page (ui/AgentPanel.tsx, agentModel.ts; not on the boards). Where the kitchen agent is live for
// the person (agentSession, useKitchenAgent.ts: every gate checked by the server) the panel of every page is Usta, with
// its own chat per page, and reads the orders; only on its pages (Übersicht, Bestellungen) it shows "Sieht: …" and its
// prompt chips. On Sortiment, for owners and admins with Usta released there, Usta answers about the catalog and
// proposes changes (cards "Annehmen" / "Ablehnen" / "Darüber chatten", sortimentAgentModel.ts). In Belege (and outside
// Sortiment wherever it is live) the paperclip attaches a receipt that Usta files and reads (card "Bestätigen" /
// "Korrigieren", belegeAgentModel.ts, docs/USTA_BELEGE.md). Where it is not live the
// panel stays "Noch nicht aktiv". New orders appear in the chats of Bestellungen and Übersicht as cards ("Annehmen",
// "Öffnen": the order).
export const VIEW_LABELS: Record<View, string> = { overview: 'Übersicht', chef: 'Chef-Chat', mail: 'E-Mails', orders: 'Bestellungen', theke: 'Theke', kiosks: 'Kiosk', menuBoards: 'TV-Speisekarte', kitchen: 'Küche', haccp: 'Temperaturen', timeClock: 'Arbeitszeiten', delivery: 'Lieferung', promotions: 'Aktionen & Coupons', banners: 'Banner', adAssets: 'Werbemittel', flyers: 'Kundendisplay', loyalty: 'Treueprogramm', referrals: 'Empfehlungen', upselling: 'Upselling', statistics: 'Statistiken', fraud: 'Prüfliste', customers: 'Kunden', newsletter: 'Newsletter', products: 'Sortiment', ingredients: 'Zutaten', staff: 'Personal', myStaffForm: 'Mein Personalbogen', documents: 'Belege', agents: 'Agenten', integrations: 'Integrationen', notifications: 'Benachrichtigungen', legal: 'Rechtstexte', settings: 'Einstellungen', team: 'Team' };

const storage = () => { try { return window.localStorage; } catch { return null; } };
export function useSidebarCollapsed() {
  const [collapsed, setCollapsed] = useState(() => initialSidebarCollapsed(storage()));
  const toggle = (next: boolean) => { setCollapsed(next); saveSidebarCollapsed(storage(), next); };
  return [collapsed, toggle] as const;
}

// The agent is not connected yet: the panel and the Agenten page say so instead of answering.
export { AGENT_INACTIVE_TEXT } from './agentModel';

// Agent panel open or closed: on wide screens open by default, on narrower screens closed; a toggle lasts for this
// visit. Changing between the two starts again from the default.
function useAgentOpen(wide: boolean) {
  const [choice, setChoice] = useState<boolean | null>(null);
  useEffect(() => setChoice(null), [wide]);
  return [choice ?? wide, setChoice] as const;
}

type Membership = { tenantId: string; name: string };
type AdminShellProps = {
  mode: SidebarMode; onToggleSidebar: (open: boolean) => void; allowed: View[]; current: View; onSelect: (view: View) => void;
  badges: Partial<Record<View, number>>; memberships: Membership[]; tenantId: string | null; tenantName: string; logoUrl?: string | null;
  onSwitchTenant: (tenantId: string) => void; onSignOut: () => void; density: Density; userEmail?: string | null; role?: Role | null;
  status?: ReactNode; alerts?: ReactNode; agentHistory?: ReactNode; children: ReactNode;
  // Pinned above the chat of this page (the Chef-Briefing on Übersicht and Chef-Chat, docs/CHEF_BRIEFING.md).
  agentPinned?: ReactNode;
  // The Vorführ-Modus strip (useDemoMode.tsx DemoModeBanner), above every page while customer data is masked.
  banner?: ReactNode;
  // The kitchen agent's chat of the signed-in person (useKitchenAgent.ts); live in every panel when active.
  agentSession?: AgentSession | null;
  // The records of the ⌘K palette (commandSearch.ts); without one it offers pages and commands only.
  search?: PaletteSource; onOpenOrder?: (orderId: string) => void;
  // Bestellungen with a status filter (a button under an answer of Usta, "In Zubereitung zeigen").
  onOpenOrders?: (filter: OrdersFilter) => void;
  // Platform admins only: the user menu offers "Plattform-Konsole", the platform area (/plattform, PlatformShell.tsx).
  onOpenPlatform?: () => void;
  // One integration's own view (a link of a guided flow, "Stripe öffnen").
  onOpenIntegration?: (integration: GuideIntegration) => void;
};

const SHORTCUTS: readonly [string, string][] = [['⌘K / Strg+K', 'Suchen oder Usta fragen'], ['⇧⌘K / Strg+Umschalt+K', 'Seiten und Befehle'], ['⌘J / Strg+J', 'Agent öffnen oder schließen'], ['Esc', 'Menü, Dialog oder Panel schließen']];
const THEME_ICONS = { system: 'system', light: 'light', dark: 'dark' } as const;

export default function AdminShell({ mode, onToggleSidebar, allowed, current, onSelect, badges, memberships, tenantId, tenantName, logoUrl, onSwitchTenant, onSignOut, density, userEmail, role, status, alerts, agentHistory, agentPinned, children, banner, search, onOpenOrder, onOpenOrders, agentSession, onOpenPlatform, onOpenIntegration }: AdminShellProps) {
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [themeChoice, setThemeChoice] = useAdminTheme(userEmail);
  const shownTheme = resolveTheme(themeChoice, useMediaQuery('(prefers-color-scheme: dark)'));
  const wideScreen = useMediaQuery(WIDE_QUERY);
  const phone = useMediaQuery(PHONE_QUERY);
  const [agentOpenChoice, setAgentOpen] = useAgentOpen(wideScreen);
  const withAgent = agentAvailable(current);
  const agentOpen = withAgent && agentOpenChoice;
  const agentMode = agentPanelMode(wideScreen, phone);
  const context = agentContext(current, VIEW_LABELS[current]);
  // Opening the panel (button, ⌘J, the phone bar, "Im Agent öffnen" in a page) moves the focus into it.
  const focusAgent = useRef(false);
  const takeAgentFocus = useCallback(() => { const take = focusAgent.current; focusAgent.current = false; return take; }, []);
  const toggleAgent = useCallback((next: boolean) => { focusAgent.current = next; setAgentOpen(next); }, [setAgentOpen]);
  const closeAgent = useCallback(() => toggleAgent(false), [toggleAgent]);
  const agentValue = useMemo(() => ({ available: withAgent, open: () => { if (withAgent) toggleAgent(true); } }), [withAgent, toggleAgent]);
  const kitchen = agentSession?.active ? agentSession : null;
  const sortiment = kitchen?.agent === 'sortiment';
  const belege = kitchen?.agent === 'belege';
  // Usta in Öffnungszeiten (page Einstellungen) and Statistiken (page Statistiken), docs/USTA_OEFFNUNGSZEITEN_STATISTIKEN.md.
  const hours = kitchen?.agent === 'hours';
  const stats = kitchen?.agent === 'stats';
  // Usta in Arbeitszeiten or HACCP (docs/USTA_ARBEITSZEITEN_HACCP.md) answers on its own where no other Usta is live.
  const staffAgent = kitchen?.agent === 'staff';
  const haccpAgent = kitchen?.agent === 'haccp';
  const ordersPage = !!kitchen && !sortiment && !belege && !hours && !stats && kitchen.views.includes(current);
  // Usta in Angebote, Treueprogramm or Liefergebiet (docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md): on its page, or where no
  // other Usta is live.
  const changeArea = kitchen?.agent === 'promotions' || kitchen?.agent === 'loyalty' || kitchen?.agent === 'delivery' ? kitchen.agent : null;
  const changeTexts = changeArea ? CHANGE_AGENT_TEXTS[changeArea] : null;
  // Usta in Belege (docs/USTA_BELEGE.md): outside Sortiment the paperclip attaches a receipt wherever it is live.
  const receiptAttach = kitchen?.attachKind === 'receipt' ? { onAttach: kitchen.attach, onAttachPages: kitchen.attachPages, attachAccept: RECEIPT_FILE_ACCEPT, attachLabel: RECEIPT_FILE_ATTACH } : {};
  const live: LiveAgent | undefined = kitchen ? {
    name: USTA, busy: kitchen.busy, onSend: kitchen.send,
    ...(sortiment ? { status: SORTIMENT_AGENT_STATUS, emptyText: SORTIMENT_AGENT_EMPTY, footer: SORTIMENT_AGENT_FOOTER, placeholder: SORTIMENT_AGENT_PLACEHOLDER,
      busyText: kitchen.importing ? SORTIMENT_IMPORT_BUSY : SORTIMENT_AGENT_BUSY, onAttach: kitchen.attach, attachAccept: MENU_FILE_ACCEPT, attachLabel: MENU_FILE_ATTACH }
      : belege ? { status: BELEGE_AGENT_STATUS, emptyText: BELEGE_AGENT_EMPTY, footer: BELEGE_AGENT_FOOTER, placeholder: BELEGE_AGENT_PLACEHOLDER,
        busyText: kitchen.importing ? BELEGE_UPLOAD_BUSY : BELEGE_AGENT_BUSY, ...receiptAttach }
      : hours ? { status: HOURS_AGENT_STATUS, emptyText: HOURS_AGENT_EMPTY, footer: HOURS_AGENT_FOOTER, placeholder: HOURS_AGENT_PLACEHOLDER,
        busyText: kitchen.importing ? BELEGE_UPLOAD_BUSY : HOURS_AGENT_BUSY, ...receiptAttach }
      : stats ? { status: STATS_AGENT_STATUS, emptyText: STATS_AGENT_EMPTY, footer: STATS_AGENT_FOOTER, placeholder: STATS_AGENT_PLACEHOLDER,
        busyText: kitchen.importing ? BELEGE_UPLOAD_BUSY : STATS_AGENT_BUSY, ...receiptAttach }
      : staffAgent ? { status: STAFF_AGENT_STATUS, emptyText: STAFF_AGENT_EMPTY, footer: STAFF_AGENT_FOOTER, placeholder: STAFF_AGENT_PLACEHOLDER,
        busyText: kitchen.importing ? BELEGE_UPLOAD_BUSY : STAFF_AGENT_BUSY, ...receiptAttach }
      : haccpAgent ? { status: HACCP_AGENT_STATUS, emptyText: HACCP_AGENT_EMPTY, footer: HACCP_AGENT_FOOTER, placeholder: HACCP_AGENT_PLACEHOLDER,
        busyText: kitchen.importing ? BELEGE_UPLOAD_BUSY : HACCP_AGENT_BUSY, ...receiptAttach }
      : changeTexts ? { status: changeTexts.status, emptyText: changeTexts.empty, footer: changeTexts.footer, placeholder: changeTexts.placeholder, busyText: changeTexts.busy }
      : { status: KITCHEN_AGENT_STATUS, emptyText: KITCHEN_AGENT_EMPTY, footer: KITCHEN_AGENT_FOOTER,
        placeholder: kitchen.attachKind === 'receipt' ? ORDERS_WITH_RECEIPTS_PLACEHOLDER : KITCHEN_AGENT_PLACEHOLDER, busyText: kitchen.importing ? BELEGE_UPLOAD_BUSY : KITCHEN_AGENT_BUSY, ...receiptAttach }),
    onReceipt: kitchen.receipt, onHours: kitchen.hours, onStaffHaccp: kitchen.staffHaccp, onChange: kitchen.change,
    // "In Belege" on a receipt card: the page Belege (sending, rejecting and deleting stay there).
    onOpenReceipt: allowed.includes('documents') ? () => { if (agentMode !== 'column') closeAgent(); onSelect('documents'); } : undefined,
    onApprove: kitchen.approve, onReject: kitchen.reject, onCardTax: kitchen.cardTax, onCardChoice: kitchen.cardChoice, onCardDescription: kitchen.cardDescription, onNewChat: kitchen.reset, onAcceptOrder: kitchen.acceptOrder,
    onAcceptAll: kitchen.acceptAll, onRejectAll: kitchen.rejectAll,
    onDraftDecide: kitchen.draftDecide, onDraftItem: kitchen.draftItem, onDraftTax: kitchen.draftTax, onDraftDescription: kitchen.draftDescription,
    // A guided flow: the person's tick on a step; a link opens that admin page (only one the person's role has), where
    // the person does the step by hand. Nothing is set from here.
    onGuideStep: kitchen.guideStep,
    onMailSend: kitchen.mailSend, onMailSave: kitchen.mailSave, onMailDiscard: kitchen.mailDiscard,
    onGuideLink: (link: Extract<GuideLink, { kind: 'admin' }>) => {
      if (!allowed.includes(link.view)) return;
      if (agentMode !== 'column') closeAgent();
      if (link.view === 'integrations' && link.integration && onOpenIntegration) onOpenIntegration(link.integration); else onSelect(link.view);
    },
    // "Öffnen" on a new order's card: the order in Bestellungen; a floating panel or sheet closes so the order is in view.
    onOpenOrder: (orderId: string) => { if (agentMode !== 'column') closeAgent(); if (onOpenOrder) onOpenOrder(orderId); else onSelect('orders'); },
    // A button under an answer (agentAnswer.ts): never runs anything by itself. "Nr. … öffnen" and "Barzahlung bestätigen …"
    // open the order (its detail has the guarded "Barzahlung bestätigen" of Bestellungen), "… zeigen" Bestellungen with
    // that filter; only what the person's role may do.
    onAction: (action: AgentAction) => {
      if (!actionAllowed(action, role)) return;
      if (agentMode !== 'column') closeAgent();
      if (action.kind === 'show_orders') { if (onOpenOrders) onOpenOrders(action.filter); else onSelect('orders'); }
      else if (onOpenOrder) onOpenOrder(action.orderId); else onSelect('orders');
    },
  } : undefined;
  const agent: ShellAgent | null = !withAgent ? null
    : agentOpen ? { layout: agentMode === 'column' ? 'column' : 'overlay', node: <AgentPanel key={current} mode={agentMode} open onClose={closeAgent} label={context.label}
      prompts={kitchen ? (sortiment ? SORTIMENT_AGENT_PROMPTS : belege ? BELEGE_AGENT_PROMPTS : hours ? HOURS_AGENT_PROMPTS : stats ? STATS_AGENT_PROMPTS : staffAgent ? STAFF_AGENT_PROMPTS : haccpAgent ? HACCP_AGENT_PROMPTS : changeTexts ? changeTexts.prompts : ordersPage ? KITCHEN_AGENT_PROMPTS : []) : context.prompts} active={AGENT_ACTIVE || !!kitchen} live={live} seesPage={!kitchen || ordersPage}
      messages={kitchen?.messages} approvals={kitchen ? approvalsOf(kitchen.messages) : undefined} history={agentHistory} takeFocus={takeAgentFocus} pinned={agentPinned}
      onPalette={() => setSearchOpen(true)} /> }
    : phone ? { layout: 'bar', node: <AgentBar label={VIEW_LABELS[current]} name={kitchen ? USTA : undefined} onOpen={() => toggleAgent(true)} /> } : null;
  const [searchOpen, setSearchOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [drawerRequest, setDrawerRequest] = useState(0);
  const groups = navGroups(allowed);
  const pages = useMemo(() => navGroups(allowed).flatMap(g => g.views.map(view => ({ view, label: VIEW_LABELS[view], group: g.label }))), [allowed]);
  const board = current === 'kitchen' ? 'kitchen' : undefined;
  const access = useMemo<PaletteAccess>(() => ({ role, allowed, mode: board }), [role, allowed, board]);
  // A command leaves its intent for the page that does the work, then opens that page (commandIntent.ts). The
  // Bestellannahme lives in the header, on phones in the drawer, which opens for it. Leaving the page over an edit
  // dialog with unsaved changes asks "Änderungen verwerfen?" first (confirmDiscard).
  const runAction = (action: Exclude<PaletteAction, { kind: 'ask' }>) => {
    const run = () => {
      if (action.kind === 'view') onSelect(action.view);
      else if (action.kind === 'order') { if (onOpenOrder) onOpenOrder(action.id); else onSelect('orders'); }
      else {
        requestIntent(action.command);
        if (action.view) onSelect(action.view);
        if (action.command === 'pauseAcceptance') setDrawerRequest(n => n + 1);
      }
    };
    if (action.kind === 'command' && !action.view) run(); else confirmDiscard(run);
  };
  const item = (view: View): ShellNavItem<View> => ({ id: view, label: VIEW_LABELS[view], icon: view, badge: navBadge(view, badges[view]) });
  const businesses = memberships.length ? memberships : [{ tenantId: tenantId ?? '', name: tenantName }];
  const brandMenu = (close: () => void) => <>
    <div className="menu-caption">Betrieb</div>
    {businesses.map(m => {
      const here = m.tenantId === (tenantId ?? '');
      return <MenuItem key={m.tenantId} current={here} lead={<BrandTile name={m.name} />} end={here ? <Icon name="check" size={14} /> : undefined}
        onClick={() => { close(); if (!here) onSwitchTenant(m.tenantId); }}>{m.name}</MenuItem>;
    })}
  </>;
  const userMenu = (close: () => void) => <>
    {allowed.includes('settings') && <MenuItem icon="settings" onClick={() => { close(); onSelect('settings'); }}>Einstellungen</MenuItem>}
    <div className="menu-row"><span className="menu-row-label"><Icon name="appearance" size={16} />Darstellung</span>
      <Segmented label="Darstellung" iconOnly value={themeChoice} onChange={setThemeChoice}
        options={THEME_CHOICES.map(c => ({ value: c.value, label: c.label, icon: THEME_ICONS[c.value] }))} /></div>
    <MenuItem icon="keyboard" onClick={() => { close(); setShortcutsOpen(true); }}>Tastenkürzel</MenuItem>
    {onOpenPlatform && <MenuItem icon="platformTenants" onClick={() => { close(); onOpenPlatform(); }}>Plattform-Konsole</MenuItem>}
    <hr className="menu-sep" />
    <MenuItem icon="signout" danger onClick={() => { close(); setConfirmSignOut(true); }}>Abmelden</MenuItem>
  </>;
  const tabs = navLayoutFor(role) === 'tabs' ? navTabs(allowed).map(t => ({ ...item(t.view), label: t.label ?? VIEW_LABELS[t.view] })) : undefined;
  const user = { initials: userInitials(userEmail), name: userEmail || 'Angemeldet', role: role ? ROLE_LABELS[role] : '' };
  // The search: Usta's panel where Usta is live for the person on this page, otherwise the palette.
  const ustaHere = withAgent && !!kitchen;
  const openSearch = () => { if (ustaHere) toggleAgent(true); else setSearchOpen(open => !open); };
  return <>
    <AppShell brand={{ name: tenantName, logoUrl }} brandMenu={brandMenu} groups={groups.map(g => ({ label: g.label, items: g.views.map(item), hideLabel: g.label === UNTITLED_NAV_GROUP }))}
      current={current} onSelect={onSelect} mode={mode} onToggleSidebar={onToggleSidebar} breadcrumb={{ group: navGroupOf(current), label: VIEW_LABELS[current] }}
      status={status} alerts={alerts} agentOpen={agentOpen} agentAvailable={withAgent} agent={agent} agentName={kitchen ? USTA : 'Agent'} onToggleAgent={() => { if (withAgent) toggleAgent(!agentOpen); }}
      onSearch={openSearch} searchLabel={ustaHere ? 'Suchen oder Usta fragen …' : 'Suchen …'} onPalette={() => setSearchOpen(open => !open)}
      theme={{ theme: shownTheme, onToggle: () => setThemeChoice(shownTheme === 'dark' ? 'light' : 'dark') }} drawerRequest={drawerRequest} user={user} userMenu={userMenu} wide={isFullWidth(current)} density={density} navDensity={navDensityFor(role)} tabs={tabs} onSignOut={() => setConfirmSignOut(true)}>
      <AgentContext.Provider value={agentValue}>{banner}{children}</AgentContext.Provider></AppShell>
    <AdminCommandPalette open={searchOpen} onClose={() => setSearchOpen(false)} access={access} pages={pages} source={search} tenantName={tenantName}
      onAction={runAction} onAsk={withAgent ? () => toggleAgent(true) : undefined} />
    <Sheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} title="Tastenkürzel">
      <dl className="shortcut-list">{SHORTCUTS.map(([keys, what]) => <div key={keys}><dt><kbd className="kbd">{keys}</kbd></dt><dd>{what}</dd></div>)}</dl>
    </Sheet>
    <Sheet open={confirmSignOut} onClose={() => setConfirmSignOut(false)} title="Wirklich abmelden?"
      footer={<><Button variant="secondary" onClick={() => setConfirmSignOut(false)}>Abbrechen</Button>
        <Button variant="danger" onClick={() => { setConfirmSignOut(false); onSignOut(); }}>Abmelden</Button></>}>
      <p>Du wirst aus dem Admin abgemeldet.</p>
    </Sheet>
  </>;
}
