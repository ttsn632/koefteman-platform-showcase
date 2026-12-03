// Theke "Kassenlade öffnen" (docs/THEKE.md): opens the mPOP cash drawer without a sale. No order, no HelloCash
// receipt, no print: PassPRNT gets a drawer-only call (passprnt.ts buildStarPassPrntDrawerUri). Each opening is first
// recorded (who, when) with log_cash_drawer_open_v1 in tenant_admin_audit_events; the database refuses kitchen and
// driver. A refused log keeps the drawer shut; any other logging failure (offline, RPC not deployed yet) still opens it,
// so the till is never locked by the audit, and the UI says the opening was not recorded.
import { buildStarPassPrntDrawerUri, currentAdminPassPrntBackUrl, openStarPassPrnt } from './passprnt';
import type { Role } from './roleModel';

type RpcClient = {
  rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { message?: string; code?: string } | null }>;
};

/** Who may open the drawer without a sale: owner, admin, staff and the cashier tablet (not kitchen, not driver). */
export const canOpenCashDrawer = (role: Role | null | undefined) =>
  role === 'owner' || role === 'admin' || role === 'staff' || role === 'cashier';

/** `opened` = handed to PassPRNT; `logged` false = opened, but the opening was not recorded; `refused` = drawer shut. */
export type CashDrawerResult = { status: 'opened'; logged: boolean } | { status: 'refused'; message: string };

export async function openCashDrawer(
  db: RpcClient,
  tenantId: string,
  open: (uri: string) => void = openStarPassPrnt,
  backUrl = currentAdminPassPrntBackUrl(),
): Promise<CashDrawerResult> {
  let logged = false;
  try {
    const { error } = await db.rpc('log_cash_drawer_open_v1', { p_tenant_id: tenantId, p_source: 'admin_ui' });
    if (error?.code === '42501') return { status: 'refused', message: 'Keine Berechtigung, die Kassenlade zu öffnen.' };
    logged = !error;
  } catch { /* offline: open anyway, unrecorded */ }
  open(buildStarPassPrntDrawerUri(backUrl));
  return { status: 'opened', logged };
}
