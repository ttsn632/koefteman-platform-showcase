import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { BrandMark, type Brand } from './BrandMark';
import Icon, { type IconName } from './Icon';
import Popover from './Popover';
import { PHONE_QUERY, useMediaQuery } from './useMediaQuery';

// The frame of every signed-in view (UX v2; admin redesign stage 1: slim sidebar, top bar with the search).
// - Sidebar: the business (tile with logo or monogram, name, switcher) as a card, "Seiten und Befehle" (onPalette, the
//   palette; also on touch screens, where ⇧⌘K is out of reach), the grouped navigation with badges
//   (a group may go without a visible heading: hideLabel), and the user button with its menu in the foot.
// - Wide screens: the sidebar collapses to an icon rail (mode "expanded" or "rail"). Medium screens (an iPad): always
//   the icon rail; opening it lays the sidebar over the page (mode "overlay").
// - Phones: no sidebar and no tab bar; the menu button in the header opens the same sidebar as a drawer from the left
//   with all groups, labels, badges and the user.
// - Header: the search field on the left ("Suchen oder Usta fragen … ⌘K": onSearch; without one, the platform area,
//   the breadcrumb group › view); on the right the status chip (order acceptance; in the drawer on phones), the alarm
//   slot, the light/dark switch (theme) and the Agent button (agentName, e.g. Usta). The header is one line on every screen;
//   from 641 px on it is glass laid over the page, which starts below its measured height (--topbar-offset, shell.css).
//   The search gives way first; below COMPACT_TOPBAR px of measured width (the main area, not the window: 1440 px
//   with sidebar and agent panel leave ~816 px) it is app-topbar-compact: acceptance chip, alarm (with its count) and
//   Agent button become icon buttons, named by their full texts and tooltips, so the line never wraps.
// - Page: standard pages are at most --page-max wide and centred, work surfaces (wide) use the full width.
// - Agent (slot agent): its panel as a third column (layout "column"), laid over the page ("overlay") or, closed on
//   phones, the agent bar at the bottom ("bar"). Pages without the agent (agentAvailable=false: the boards) have no
//   Agent button.
// ⌘K opens the search, ⇧⌘K the palette of pages and commands (onPalette), ⌘J the agent. data-density="betrieb" switches the tokens to the operating mode (tokens.css):
// density for the page and its header, navDensity (default: density) for the shell and the sidebar, so a board can
// enlarge its page while the sidebar keeps the size it has on every other page.
// - With tabs (the kitchen role, sidebarModel.ts navLayoutFor and navTabs): no sidebar on any screen. The header carries
//   the business (switcher) on the left, the user button and Abmelden (onSignOut) at the right end, and below its line a
//   bar of big tabs in the given order (labels and badges, the current one filled in ink; high-contrast touch height,
//   data-contrast="high"; it scrolls sideways when the tabs do not fit). The page gets the full width.
// Without brandMenu the brand stands on its own (no switcher), without onSearch there is no search (the platform area,
// PlatformShell.tsx).
export type ShellBadge = { count: number; kind: 'alarm' | 'agent' | 'neutral' };
export type ShellNavItem<T extends string> = { id: T; label: string; icon: IconName; badge?: ShellBadge };
export type ShellMode = 'expanded' | 'rail' | 'overlay';
export type ShellUser = { initials: string; name: string; role: string };
export type ShellAgent = { node: ReactNode; layout: 'column' | 'overlay' | 'bar' };

const COMPACT_TOPBAR = 1000;
const BADGE_WORDS: Record<ShellBadge['kind'], string> = { alarm: 'neu', agent: 'vom Agenten', neutral: 'offen' };

export type ShellTheme = { theme: 'light' | 'dark'; onToggle: () => void };

export default function AppShell<T extends string>({ brand, brandMenu, groups, current, onSelect, mode, onToggleSidebar, breadcrumb, status, alerts,
  agentOpen, onToggleAgent, agentAvailable = true, agent = null, agentName = 'Agent', onSearch, searchLabel = 'Suchen …', onPalette, theme, drawerRequest = 0, user, userMenu, wide = false, density, navDensity = density, tabs, onSignOut, children }: {
  brand: Brand;
  brandMenu?: (close: () => void) => ReactNode;
  groups: { label: string; items: ShellNavItem<T>[]; hideLabel?: boolean }[];
  current: T;
  onSelect: (id: T) => void;
  mode: ShellMode;
  onToggleSidebar: (open: boolean) => void;
  breadcrumb: { group: string; label: string };
  status?: ReactNode;
  alerts?: ReactNode;
  agentOpen: boolean;
  onToggleAgent: () => void;
  agentAvailable?: boolean;
  agent?: ShellAgent | null;
  // The name on the agent button ("Agent", or "Usta" where Usta is live).
  agentName?: string;
  onSearch?: () => void;
  // The search field's text, e.g. "Suchen oder Usta fragen …".
  searchLabel?: string;
  // ⇧⌘K: the palette of pages and commands, also where the search opens Usta.
  onPalette?: () => void;
  // The light/dark switch in the header (the admin; the platform area has none).
  theme?: ShellTheme;
  // Raised to open the phone drawer from outside (the ⌘K command "Bestellannahme pausieren"); ignored on wider screens.
  drawerRequest?: number;
  user: ShellUser;
  userMenu: (close: () => void) => ReactNode;
  wide?: boolean;
  density: 'standard' | 'betrieb';
  navDensity?: 'standard' | 'betrieb';
  // No sidebar, these views as big tabs under the header (the kitchen role), with Abmelden (onSignOut) at the right end.
  tabs?: ShellNavItem<T>[];
  onSignOut?: () => void;
  children: ReactNode;
}) {
  const phone = useMediaQuery(PHONE_QUERY);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const drawerClose = useRef<HTMLButtonElement>(null);
  const drawer = phone && drawerOpen;
  const topbarOffset = useElementSize<HTMLElement>();
  const topbarCompact = topbarOffset.width > 0 && topbarOffset.width < COMPACT_TOPBAR;
  const compact = mode === 'rail' && !phone;
  const open = mode !== 'rail';
  const toggleLabel = open ? 'Seitenleiste einklappen' : 'Seitenleiste ausklappen';
  const closeDrawer = () => { setDrawerOpen(false); menuButton.current?.focus(); };
  useEffect(() => { if (!phone) setDrawerOpen(false); }, [phone]);
  useEffect(() => { if (drawerRequest && phone) setDrawerOpen(true); }, [drawerRequest]);
  useEffect(() => { if (drawer) drawerClose.current?.focus(); }, [drawer]);
  useEffect(() => {
    if (mode !== 'overlay' && !drawer) return;
    const onKey = (e: KeyboardEvent) => { if (e.key !== 'Escape') return; if (drawer) closeDrawer(); else onToggleSidebar(false); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [mode, drawer, onToggleSidebar]);
  // ⌘K / Ctrl+K: search, ⌘J / Ctrl+J: agent, from anywhere in the admin.
  const leave = () => { setDrawerOpen(false); if (mode === 'overlay' && !phone && !tabs) onToggleSidebar(false); };
  const shortcuts = useRef({ onSearch, onPalette, onToggleAgent, leave });
  shortcuts.current = { onSearch, onPalette, onToggleAgent, leave };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      const key = e.key.toLowerCase();
      if (e.shiftKey) {
        if (key === 'k' && shortcuts.current.onPalette) { e.preventDefault(); shortcuts.current.leave(); shortcuts.current.onPalette(); }
        return;
      }
      if (key === 'k' && shortcuts.current.onSearch) { e.preventDefault(); shortcuts.current.leave(); shortcuts.current.onSearch(); }
      if (key === 'j') { e.preventDefault(); shortcuts.current.leave(); shortcuts.current.onToggleAgent(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  const select = (id: T) => { setDrawerOpen(false); onSelect(id); };
  const search = () => { leave(); onSearch?.(); };
  const choose = (menu: (close: () => void) => ReactNode) => (close: () => void) => menu(() => { close(); leave(); });
  const badgeOf = (badge: ShellBadge | undefined) => badge && badge.count > 0
    && <span className={`nav-badge nav-badge-${badge.kind}`}><span className="sr-only">, </span>{badge.count}<span className="sr-only"> {BADGE_WORDS[badge.kind]}</span></span>;
  const brandButton = brandMenu
    ? <Popover className="app-ws-wrap" buttonClassName="app-ws" ariaLabel={`Betrieb: ${brand.name}`} title={compact ? brand.name : undefined} panelLabel="Betrieb"
      panelClassName="ws-menu" label={<><BrandMark {...brand} /><Icon name="switcher" size={14} /></>}>
      {choose(brandMenu)}
    </Popover>
    : <div className="app-ws-wrap"><span className="app-ws app-ws-static" title={compact ? brand.name : undefined}><BrandMark {...brand} /></span></div>;
  const userButton = (placement: 'above' | 'below') => <Popover className="app-user-wrap" buttonClassName="app-user" ariaLabel={`Benutzermenü: ${user.name}, ${user.role}`}
    title={compact ? user.name : undefined} panelLabel="Benutzermenü" panelClassName="user-menu" placement={placement}
    label={<><span className="avatar" aria-hidden="true">{user.initials}</span><span className="app-user-who"><b>{user.name}</b><small>{user.role}</small></span><Icon name="more" size={16} /></>}>
    {choose(userMenu)}
  </Popover>;
  const searchButton = onSearch
    ? <button type="button" className="app-search" aria-label={searchLabel.replace(/\s*…$/, '')} aria-keyshortcuts="Meta+K Control+K" onClick={search}>
      <Icon name="search" size={16} /><span className="app-search-label">{searchLabel}</span><kbd className="kbd">⌘K</kbd>
    </button>
    : <nav className="app-crumb" aria-label="Pfad">
      {breadcrumb.group && <><span className="app-crumb-group">{breadcrumb.group}</span><span className="app-crumb-sep" aria-hidden="true"><Icon name="chevron" size={14} /></span></>}
      <span className="app-crumb-page" aria-current="page">{breadcrumb.label}</span>
    </nav>;
  const actions = (statusHere: boolean) => <div className="app-topbar-actions">
    {statusHere && status && <div className="app-topbar-status">{status}</div>}
    <div className="app-topbar-alerts">{alerts}</div>
    {theme && <button type="button" className="icon-btn app-theme-btn" aria-label={theme.theme === 'dark' ? 'Hell anzeigen' : 'Dunkel anzeigen'}
      title={theme.theme === 'dark' ? 'Hell anzeigen' : 'Dunkel anzeigen'} onClick={theme.onToggle}><Icon name={theme.theme === 'dark' ? 'light' : 'dark'} size={18} /></button>}
    {agentAvailable && <button type="button" className={`btn btn-sm agent-btn${agentOpen ? ' agent-btn-on' : ' btn-secondary'}`} aria-pressed={agentOpen} aria-label={phone ? agentName : undefined}
      aria-keyshortcuts="Meta+J Control+J" title={`${agentName} (⌘J)`} onClick={onToggleAgent}><Icon name="sparkles" size={16} /><span className="agent-btn-label">{agentName}</span></button>}
  </div>;
  const frameStyle = topbarOffset.height ? { '--topbar-offset': `${topbarOffset.height}px` } as CSSProperties : undefined;
  const page = <main className="app-main"><div className={`app-page${wide ? ' app-page-wide' : ''}`}>{children}</div></main>;
  if (tabs) return <div className={`app-shell app-shell-tabs${agent ? ` agent-layout-${agent.layout}` : ''}`} data-density={navDensity}>
    <div className="app-frame" data-density={density} style={frameStyle}>
      <header ref={topbarOffset.ref} className={`app-topbar app-topbar-tabs${topbarCompact ? ' app-topbar-compact' : ''}`}>
        <div className="app-topbar-line">
          <div className="app-brand">{brandButton}</div>
          {searchButton}
          {actions(true)}
          {userButton('below')}
          {onSignOut && <button type="button" className="app-tabs-signout" data-contrast="high" onClick={() => { leave(); onSignOut(); }}>Abmelden</button>}
        </div>
        <nav className="app-tabs" aria-label="Hauptnavigation" data-contrast="high">
          {tabs.map(item => <button type="button" key={item.id} className={`app-tab${current === item.id ? ' active' : ''}`}
            aria-current={current === item.id ? 'page' : undefined} onClick={() => select(item.id)}>
            <span className="app-tab-label">{item.label}</span>{badgeOf(item.badge)}
          </button>)}
        </nav>
      </header>
      {page}
    </div>
    {agent?.node}
  </div>;
  return <div className={`app-shell ${phone ? 'sidebar-drawer' : `sidebar-${mode}`}${drawer ? ' drawer-open' : ''}${agent ? ` agent-layout-${agent.layout}` : ''}`} data-density={navDensity}>
    {(mode === 'overlay' && !phone) && <div className="app-sidebar-backdrop" onClick={() => onToggleSidebar(false)} />}
    {drawer && <div className="app-sidebar-backdrop" onClick={closeDrawer} />}
    <aside id="app-sidebar" className="app-sidebar" aria-label={phone ? 'Menü' : 'Seitenleiste'} role={drawer ? 'dialog' : undefined} aria-modal={drawer || undefined}>
      <div className="app-brand">
        {brandButton}
        {phone
          ? <button ref={drawerClose} type="button" className="icon-btn app-drawer-close" aria-label="Menü schließen" onClick={closeDrawer}><Icon name="close" /></button>
          : <button type="button" className="icon-btn app-sidebar-toggle" aria-controls="app-sidebar" aria-expanded={open} aria-label={toggleLabel} title={toggleLabel}
            onClick={() => onToggleSidebar(!open)}><Icon name={open ? 'collapse' : 'expand'} /></button>}
      </div>
      {phone && status && <div className="app-drawer-status">{status}</div>}
      {onPalette && <button type="button" className="nav-item app-palette-btn" aria-keyshortcuts="Meta+Shift+K Control+Shift+K" title={compact ? 'Seiten und Befehle' : undefined}
        onClick={() => { leave(); onPalette(); }}><Icon name="search" size={16} /><span className="nav-label">Seiten und Befehle</span></button>}
      <nav className="app-nav" aria-label="Hauptnavigation">
        {groups.map(g => <div className="app-nav-group" key={g.label} role="group" aria-label={g.label}>
          {!g.hideLabel && <span className="app-nav-group-label" aria-hidden="true">{g.label}</span>}
          {g.items.map(item => <button type="button" key={item.id} className={`nav-item${current === item.id ? ' active' : ''}`}
            aria-current={current === item.id ? 'page' : undefined} title={compact ? item.label : undefined} onClick={() => select(item.id)}>
            <Icon name={item.icon} size={16} /><span className="nav-label">{item.label}</span>
            {badgeOf(item.badge)}
          </button>)}
        </div>)}
      </nav>
      <div className="app-sidebar-foot">{userButton('above')}</div>
    </aside>
    <div className="app-frame" data-density={density} style={frameStyle}>
      <header ref={topbarOffset.ref} className={`app-topbar${topbarCompact ? ' app-topbar-compact' : ''}`}>
        {phone && <button ref={menuButton} type="button" className="icon-btn app-menu-btn" aria-label="Menü öffnen" aria-controls="app-sidebar" aria-expanded={drawerOpen}
          onClick={() => setDrawerOpen(true)}><Icon name="menu" /></button>}
        {searchButton}
        {actions(!phone)}
      </header>
      {page}
    </div>
    {agent?.node}
  </div>;
}

// The rendered size of an element, kept up to date while it resizes (0 until measured, or without ResizeObserver).
function useElementSize<E extends HTMLElement>() {
  // Callback ref: the shell swaps its <header> (sidebar -> tabs layout once the
  // role loads), so the observer must follow whichever element is mounted.
  const [element, ref] = useState<E | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const rect = element.getBoundingClientRect();
      const next = { width: Math.round(rect.width), height: Math.ceil(rect.height) };
      setSize(prev => prev.width === next.width && prev.height === next.height ? prev : next);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return { ref, ...size };
}
