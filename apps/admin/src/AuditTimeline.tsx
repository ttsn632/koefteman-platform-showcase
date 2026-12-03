import { auditEntry } from './auditModel';
import Timeline from './ui/Timeline';
import useAuditRows from './useAuditRows';

// The change history of one record (product, order) or of the whole business, live from tenant_admin_audit_events
// (owners and admins only, RLS). Read-only; nothing is sent anywhere.
export default function AuditTimeline({ db, tenantId, target, limit = 20, empty = 'Noch keine Änderungen aufgezeichnet.' }:
  { db: any; tenantId: string; target?: string | null; limit?: number; empty?: string }) {
  const { rows, me, error } = useAuditRows(db, tenantId, { target, limit });
  if (error) return <p className="timeline-note">Der Verlauf konnte nicht geladen werden.</p>;
  if (!rows) return <p className="timeline-note">Verlauf wird geladen …</p>;
  if (!rows.length) return <p className="timeline-note">{empty}</p>;
  const now = Date.now();
  return <Timeline entries={rows.map(row => auditEntry(row, me, now))} />;
}
