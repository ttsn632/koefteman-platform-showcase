// Usta's areas and the central role matrix (docs/USTA_BEREICHE.md, owner's decisions of 03.11.2026). The database is
// the source of truth (usta_areas, usta_role_matrix, migration 202611031801) and enforces it in every read and every
// accept; this copy lets the Worker and the admin decide what to show (a proposal card with "Annehmen" or only an
// answer) without another round trip. apps/admin/tests/usta-foundation.test.mjs checks that both are the same.
// Without a click Usta only reads, answers and shows statistics; every change is a proposal the person accepts.

export const USTA_AREAS = ['sortiment', 'orders', 'hours', 'delivery', 'promotions', 'loyalty', 'stats', 'documents', 'staff', 'haccp', 'mail'] as const;
export type UstaArea = typeof USTA_AREAS[number];

export const USTA_AREA_LABELS: Record<UstaArea, string> = {
  sortiment: 'Sortiment', orders: 'Bestellungen', hours: 'Öffnungszeiten', delivery: 'Liefergebiet',
  promotions: 'Angebote/Rabatte', loyalty: 'Treueprogramm', stats: 'Statistiken', documents: 'Belege',
  staff: 'Arbeitszeiten', haccp: 'HACCP', mail: 'E-Mails',
};

export type UstaRole = 'owner' | 'admin' | 'staff' | 'kitchen' | 'driver' | 'cashier';
// propose: read, answer and propose changes (accepted by the person's click); read: read and answer only.
export type UstaAccess = 'propose' | 'read';

// Owner and admin everywhere; the kitchen for the orders (order actions as proposals); cashier and service (staff) the
// orders and the opening hours read-only; Statistiken are read-only by nature; Belege (202612022101) owner and admin
// only (a receipt's card is confirmed by the person); Arbeitszeiten and HACCP (202612030101) owner and admin only (a
// correction or an alarm's action is confirmed on a card); E-Mails (docs/USTA_MAIL.md, migration 202612030231) owners
// and admins only (Usta drafts, only the person sends). Drivers have no Usta.
export const USTA_ROLE_MATRIX: Record<UstaArea, Partial<Record<UstaRole, UstaAccess>>> = {
  sortiment: { owner: 'propose', admin: 'propose' },
  orders: { owner: 'propose', admin: 'propose', kitchen: 'propose', staff: 'read', cashier: 'read' },
  hours: { owner: 'propose', admin: 'propose', staff: 'read', cashier: 'read' },
  delivery: { owner: 'propose', admin: 'propose' },
  promotions: { owner: 'propose', admin: 'propose' },
  loyalty: { owner: 'propose', admin: 'propose' },
  stats: { owner: 'read', admin: 'read' },
  documents: { owner: 'propose', admin: 'propose' },
  staff: { owner: 'propose', admin: 'propose' },
  haccp: { owner: 'propose', admin: 'propose' },
  mail: { owner: 'propose', admin: 'propose' },
};

// What the matrix gives a role in an area (null: no Usta there). The restaurant's switches can only narrow it.
export function ustaAccess(area: UstaArea, role: unknown): UstaAccess | null {
  if (typeof role !== 'string' || !Object.hasOwn(USTA_ROLE_MATRIX, area)) return null;
  const level = USTA_ROLE_MATRIX[area][role as UstaRole];
  return level === 'propose' || level === 'read' ? level : null;
}

// Deleting: Usta only proposes it and only the owner accepts it (not an admin); a product is archived, never deleted.
// Every kind ending in ".delete" (category.delete today); the database refuses anyone else (owner_only).
export const ownerOnlyKind = (kind: unknown) => typeof kind === 'string' && /\.delete$/.test(kind);
export const OWNER_ONLY_NOTE = 'Löschen nimmt nur der Inhaber an.';
export function canAcceptKind(kind: unknown, role: unknown): boolean {
  return !ownerOnlyKind(kind) || role === 'owner';
}
