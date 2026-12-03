import { useEffect, useState } from 'react';
import { AUDIT_SELECT, type AuditRow } from './auditModel';
import { userInitials } from './sidebarModel';

// Loads the change history of the tenant (optionally of one record) from tenant_admin_audit_events (owners and admins
// only, RLS) together with the signed-in user, so own changes read "du". rows stays null while loading; on failure
// error holds the message and rows is empty.
export type AuditMe = { userId: string | null; initials: string };
export default function useAuditRows(db: any, tenantId: string, { target, limit }: { target?: string | null; limit: number }) {
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [me, setMe] = useState<AuditMe>({ userId: null, initials: '·' });
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setRows(null); setError('');
    const fail = (message?: string) => { setError(message || 'Keine Verbindung zur Datenbank.'); setRows([]); };
    (async () => {
      let query = db.from('tenant_admin_audit_events').select(AUDIT_SELECT).eq('tenant_id', tenantId);
      if (target) query = query.eq('target', target);
      const [result, session] = await Promise.all([
        query.order('created_at', { ascending: false }).limit(limit),
        db.auth?.getSession?.().catch(() => null),
      ]);
      if (!live) return;
      const user = session?.data?.session?.user;
      setMe({ userId: user?.id ?? null, initials: userInitials(user?.email) });
      if (result?.error) { fail(result.error.message); return; }
      setRows(result?.data ?? []);
    })().catch((e: unknown) => { if (live) fail(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
  }, [db, tenantId, target, limit]);
  return { rows, me, error };
}
