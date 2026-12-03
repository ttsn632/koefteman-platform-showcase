import { isManager, type Role } from './roleModel';

export type AssortmentTab = 'products' | 'categories' | 'options' | 'menus' | 'allergens' | 'media' | 'calculation';

// Kalkulation shows costs and margins: owners and admins only (the cost RPCs answer nobody else). The Mediathek (product
// photos) is open to every member; only owners and admins change it.
export const assortmentTabs = (role: Role | null): AssortmentTab[] =>
  ['products', 'categories', 'options', 'menus', 'allergens', 'media', ...(isManager(role) ? ['calculation' as const] : [])];

export const assortmentTabKey = (tenantId: string) => `koefteman-assortment-tab-${tenantId}`;
