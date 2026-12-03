// Betrieb › TV-Speisekarte (docs/TV_SPEISEKARTE.md): what the admin page calls. Owners and admins only; the database
// checks it again. Pairing, the list, "TV trennen" and the settings are RPCs (audited).
import { lastSeenText } from './kioskAdminApi';
import { parseBoardSettings, type BoardSettings } from './menuBoardModel';

export type MenuBoard = { id: string; name: string; createdAt: string; lastSeenAt: string | null; online: boolean };
export type MenuBoardPairing = { code: string; expiresAt: string; name: string };
export type MenuBoardCategory = { id: string; name: string };
export type MenuBoardDb = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: any; error: { message?: string; code?: string } | null }>;
  from(table: string): any;
};

const RPC_ERRORS: Record<string, string> = {
  '42501': 'Nur Inhaber und Admins dürfen TV-Speisekarten verwalten.',
  '22023': 'Bitte einen Namen (höchstens 60 Zeichen) eingeben.',
};
const failure = (error: { message?: string; code?: string }) => new Error(RPC_ERRORS[error.code ?? ''] ?? error.message ?? 'Fehlgeschlagen.');
const text = (v: unknown) => (typeof v === 'string' ? v : null);

export function parseMenuBoards(raw: unknown): MenuBoard[] {
  return (Array.isArray(raw) ? raw : []).flatMap(b => (b && typeof b.id === 'string' && typeof b.name === 'string' ? [{
    id: b.id, name: b.name, createdAt: text(b.createdAt) ?? '', lastSeenAt: text(b.lastSeenAt), online: b.online === true,
  }] : []));
}

export async function loadMenuBoards(db: MenuBoardDb, tenantId: string): Promise<MenuBoard[]> {
  const { data, error } = await db.rpc('list_menu_boards_v1', { p_tenant_id: tenantId, p_source: 'admin_ui' });
  if (error) throw failure(error);
  return parseMenuBoards(data);
}

export async function createMenuBoardPairing(db: MenuBoardDb, tenantId: string, name: string): Promise<MenuBoardPairing> {
  const { data, error } = await db.rpc('create_menu_board_pairing_v1', { p_tenant_id: tenantId, p_name: name.trim(), p_source: 'admin_ui' });
  if (error) throw failure(error);
  return data as MenuBoardPairing;
}

export async function revokeMenuBoard(db: MenuBoardDb, tenantId: string, boardId: string): Promise<void> {
  const { error } = await db.rpc('revoke_menu_board_v1', { p_tenant_id: tenantId, p_board_id: boardId, p_source: 'admin_ui' });
  if (error) throw failure(error);
}

export async function loadMenuBoardSettings(db: MenuBoardDb, tenantId: string): Promise<BoardSettings> {
  const { data, error } = await db.rpc('get_menu_board_settings_v1', { p_tenant_id: tenantId, p_source: 'admin_ui' });
  if (error) throw failure(error);
  return parseBoardSettings(data);
}

export async function saveMenuBoardSettings(db: MenuBoardDb, tenantId: string, settings: BoardSettings): Promise<BoardSettings> {
  const { data, error } = await db.rpc('save_menu_board_settings_v1', {
    p_tenant_id: tenantId, p_settings: { hiddenCategoryIds: settings.hiddenCategoryIds }, p_source: 'admin_ui',
  });
  if (error) throw failure(error);
  return parseBoardSettings(data);
}

// The active categories of the business (the TV shows only those anyway), for "Auf dem TV zeigen".
export async function loadMenuBoardCategories(db: MenuBoardDb, tenantId: string): Promise<MenuBoardCategory[]> {
  const { data, error } = await db.from('categories').select('id,name').eq('tenant_id', tenantId).eq('is_active', true).order('sort_order').order('name');
  if (error) throw failure(error);
  return (Array.isArray(data) ? data : []).filter((c: any) => typeof c?.id === 'string' && typeof c?.name === 'string').map((c: any) => ({ id: c.id, name: c.name }));
}

export const boardSeenText = lastSeenText;

// The address the TV opens (on the kitchen host, which needs no sign-in), with the code when there is one.
export function boardAddress(host: string, code?: string | null): string {
  const kitchen = host.replace(/^admin\./, 'kueche.').replace(/^test-admin\./, 'test-kueche.');
  return `${kitchen}/tv${code ? `?code=${code}` : ''}`;
}
