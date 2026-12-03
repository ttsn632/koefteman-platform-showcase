import { useEffect, useState } from 'react';
import { iconLinks, loadTenantIcon, NO_ICON, type TenantIcon } from './tenantIcon';

type IconLinks = { icon: string; appleTouchIcon: string };
// The links of index.html: the neutral platform icon, shown until sign-in (the Worker serves icons by restaurant id).
const PLATFORM_LINKS: IconLinks = { icon: '/icons/icon-32.png', appleTouchIcon: '/icons/icon-180.png' };

// Points the tab icon and the home-screen icon of this page at the restaurant's icon.
export function applyIconLinks(links: IconLinks, doc: Document = document) {
  for (const [rel, href] of [['icon', links.icon], ['apple-touch-icon', links.appleTouchIcon]] as const) {
    let link = doc.head.querySelector<HTMLLinkElement>(`link[rel="${rel}"]`);
    if (!link) { link = doc.createElement('link'); link.rel = rel; doc.head.append(link); }
    if (link.getAttribute('href') !== href) link.setAttribute('href', href);
  }
}

// The current restaurant's icon for every signed-in role, and the page's icon links following it.
export function useTenantIcon(db: any, tenantId: string | null) {
  const [icon, setIcon] = useState<TenantIcon>(NO_ICON);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    setIcon(NO_ICON); setLoaded(false);
    if (!tenantId) return;
    let current = true;
    void loadTenantIcon(db, tenantId).then(next => { if (current) { setIcon(next); setLoaded(true); } }, () => {});
    return () => { current = false; };
  }, [tenantId]);

  useEffect(() => {
    applyIconLinks(tenantId ? iconLinks(tenantId, loaded ? icon : null) : PLATFORM_LINKS);
  }, [tenantId, loaded, icon.path]);

  return { icon, setIcon: (next: TenantIcon) => { setIcon(next); setLoaded(true); } };
}
