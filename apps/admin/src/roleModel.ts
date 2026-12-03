// Role model A in the admin UI: which views a role sees and how the team RPCs are called.
// The database (RLS, column guards, team RPCs) and the admin Worker enforce every rule; these helpers
// only shape requests, labels and navigation so people are not offered actions that will be refused.
export type Role = 'owner' | 'admin' | 'staff' | 'cashier' | 'kitchen' | 'driver' | 'seller';
export type View = 'overview' | 'chef' | 'mail' | 'products' | 'orders' | 'theke' | 'kiosks' | 'menuBoards' | 'kitchen' | 'haccp' | 'timeClock' | 'delivery' | 'promotions' | 'banners' | 'adAssets' | 'flyers' | 'loyalty' | 'referrals' | 'upselling' | 'statistics' | 'fraud' | 'customers' | 'newsletter' | 'ingredients' | 'documents' | 'agents' | 'integrations' | 'notifications' | 'legal' | 'settings' | 'team' | 'staff' | 'myStaffForm';
export type TeamMember = { userId: string; email: string | null; role: Role; createdAt: string; isSelf: boolean };
export type TeamInvitation = {
  id: string; email: string; role: Role; createdAt: string; sentAt: string; sendCount: number; expiresAt: string; expired: boolean;
  invitedBy: string | null;
};
export type InvitationPreview = { status: 'pending' | 'expired' | 'invalid' | 'unavailable' | 'rate_limited'; email?: string; role?: Role; expiresAt?: string; tenantName?: string };
export type AdminAuditEvent = {
  id: string;
  created_at: string;
  actor_role: Role | null;
  source: 'admin_ui' | 'api' | 'ai' | 'sync';
  action: string;
  target: string;
  previous: Record<string, string | null> | null;
  next: Record<string, string | null> | null;
};

export const ROLES: Role[] = ['owner', 'admin', 'staff', 'cashier', 'kitchen', 'driver', 'seller'];
export const ROLE_LABELS: Record<Role, string> = { owner: 'Inhaber', admin: 'Admin', staff: 'Service', cashier: 'Kasse', kitchen: 'Küche', driver: 'Fahrer', seller: 'Verkäufer (nur lesen)' };
export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  owner: 'Alles, inklusive Zahlungsanbieter, E-Mail-Einstellungen, Team und Löschen von Bestellungen.',
  admin: 'Wie Inhaber, kann aber die Inhaber-Rolle weder vergeben noch ändern.',
  staff: 'Bestellungen bearbeiten, Kunden ansehen, Artikel als ausverkauft markieren.',
  cashier: 'Tablet an der Kasse: Bestellungen annehmen, kassieren und drucken, Theke bedienen, Küche ansehen. Keine Einstellungen, Preise, Kunden oder Auswertungen.',
  kitchen: 'Bestellungen ansehen, Status und Zubereitungszeit setzen; Theke bedienen.',
  driver: 'Lieferungen ansehen, als unterwegs und geliefert markieren.',
  seller: 'Nur ansehen, zum Vorführen: Bestellungen, Küche, Lieferungen und Umsatz, Kundendaten immer unkenntlich. Kann nichts ändern, kassieren, senden oder exportieren. Nur Inhaber vergeben diese Rolle.',
};
// Owners and admins see every view, in the order of the sidebar (sidebarModel.ts NAV_GROUPS). Zutaten (ingredients) is
// for owners and admins only until it is released to employees; Personal (staff, the Personalbogen of every employee,
// docs/PERSONALBOGEN.md) stays owners and admins only. Temperaturen (haccp, docs/HACCP_TEMPERATUREN.md) is for whoever
// measures: owners and admins (also devices, history and export), staff and kitchen (entering values). Kiosk (kiosks, the
// self-service kiosks and their SumUp Solos, docs/KIOSK.md) and TV-Speisekarte (menuBoards, the TVs in the dining room,
// docs/TV_SPEISEKARTE.md) are for owners and admins only. Chef-Chat (chef, Usta's chat with
// the morning briefing on top, docs/CHEF_BRIEFING.md) is for owners and admins only; it comes after Übersicht, so it is
// a start page only for whoever picks it (Startseite: Chef-Chat).
// E-Mails (mail, docs/USTA_MAIL.md: the business's mailbox as Usta read it, its drafts and the send log) is for owners and
// admins only, after Chef-Chat.
// Arbeitszeiten (timeClock, docs/ZEITERFASSUNG.md) is the time clock on the shared devices (cashier, kitchen) and the monthly
// list with corrections for owners and admins; personal accounts (owner, admin, staff) never punch.
const VIEWS_BY_ROLE: Record<Role, View[]> = {
  owner: ['overview', 'chef', 'mail', 'orders', 'theke', 'kiosks', 'menuBoards', 'kitchen', 'haccp', 'timeClock', 'delivery', 'promotions', 'banners', 'adAssets', 'flyers', 'loyalty', 'referrals', 'upselling', 'statistics', 'fraud', 'customers', 'newsletter', 'products', 'ingredients', 'staff', 'documents', 'legal', 'agents', 'integrations', 'notifications', 'team', 'settings'],
  admin: ['overview', 'chef', 'mail', 'orders', 'theke', 'kiosks', 'menuBoards', 'kitchen', 'haccp', 'timeClock', 'delivery', 'promotions', 'banners', 'adAssets', 'flyers', 'loyalty', 'referrals', 'upselling', 'statistics', 'fraud', 'customers', 'newsletter', 'products', 'ingredients', 'staff', 'documents', 'legal', 'agents', 'integrations', 'notifications', 'team', 'settings'],
  staff: ['overview', 'orders', 'theke', 'kitchen', 'haccp', 'delivery', 'products', 'notifications'],
  // The counter tablet opens on Bestellungen; no overview, since it shows the day's revenue.
  cashier: ['orders', 'theke', 'kitchen', 'timeClock'],
  kitchen: ['overview', 'orders', 'theke', 'kitchen', 'haccp', 'timeClock'],
  driver: ['overview', 'delivery'],
  // Verkäufer (docs/VORFUEHRMODUS.md): looks only, customer data always masked by the database (list_orders_v1); no Theke,
  // since everything there creates or cashes an order.
  seller: ['overview', 'orders', 'kitchen', 'delivery'],
};

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && (ROLES as string[]).includes(value);
}

// Every view of the business area, derived from the role table so a new view cannot be forgotten (e.g. when the saved
// view is restored after a reload). The platform console is not a view of a business: it has its own area under
// /plattform (platformModel.ts).
// "Mein Personalbogen" (myStaffForm) is in no role's list: every role gets it only while its account has a linked record.
export const ALL_VIEWS: View[] = [...new Set([...ROLES.flatMap(role => VIEWS_BY_ROLE[role]), 'myStaffForm' as const])];
export function isView(value: unknown): value is View {
  return typeof value === 'string' && (ALL_VIEWS as string[]).includes(value);
}

// The own Personalbogen of the signed-in account (POST /api/staff/mine-status): linked, and still to be filled in (open: status
// eingeladen or in Bearbeitung). Without a linked record (the shared counter tablet kasse@, an owner without a record)
// there is no "Mein Personalbogen".
export type OwnStaffForm = { linked: boolean; open: boolean };

export function viewsForRole(role: Role | null | undefined, own?: OwnStaffForm | null): View[] {
  const views = role ? VIEWS_BY_ROLE[role] : ['overview' as const];
  return role && own?.linked ? [...views, 'myStaffForm'] : views;
}

// Where a role lands when no saved view of it is open: the first view of the role (Bestellungen for the counter tablet);
// while the person's own Personalbogen is still open, "Mein Personalbogen".
export function startViewForRole(role: Role | null | undefined, own?: OwnStaffForm | null): View {
  return role && own?.linked && own.open ? 'myStaffForm' : viewsForRole(role)[0];
}

export function isManager(role: Role | null | undefined) {
  return role === 'owner' || role === 'admin';
}

// Cash confirmation and late-payment decisions; kitchen and driver may not touch payment state.
export function canConfirmPayments(role: Role | null | undefined) {
  return role === 'owner' || role === 'admin' || role === 'staff' || role === 'cashier';
}

// order_receipt_v1: owner/admin/staff/cashier every order; kitchen pickup/Theke only; driver delivery only.
export function canReadOrderReceipt(role: Role | null | undefined, orderType: string | null | undefined) {
  if (role === 'owner' || role === 'admin' || role === 'staff' || role === 'cashier') return true;
  if (role === 'kitchen') return orderType === 'pickup';
  if (role === 'driver') return orderType === 'delivery';
  return false;
}

// Accepting a new order (status new -> confirmed) and therefore hearing the new-order alarm; drivers only move
// ready deliveries (orders_role_column_guard).
export function canAcceptOrders(role: Role | null | undefined) {
  return role === 'owner' || role === 'admin' || role === 'staff' || role === 'cashier' || role === 'kitchen';
}

// "Gesehen" on the delivery board: the roles that work it (mark_delivery_seen_v1).
export function canMarkDeliverySeen(role: Role | null | undefined) {
  return role === 'owner' || role === 'admin' || role === 'staff' || role === 'driver';
}

// Verkäufer: a read-only account that always sees masked customer data (docs/VORFUEHRMODUS.md). The database refuses
// every change of it; the admin offers it none.
export function isReadOnlyRole(role: Role | null | undefined) {
  return role === 'seller';
}

// Roles only owners hand out, change or take away (tenant_member_change_check, 202612021903_seller_role.sql).
const OWNER_ONLY_ROLES: Role[] = ['owner', 'seller'];

// Roles the actor may hand out; only owners grant the owner and the seller role (tenant_member_change_check).
export function assignableRoles(actor: Role | null | undefined): Role[] {
  if (actor === 'owner') return ROLES;
  if (actor === 'admin') return ROLES.filter(role => !OWNER_ONLY_ROLES.includes(role));
  return [];
}

// Whether the actor may change or remove this member; owners and sellers are changed by owners only.
export function canChangeMember(actor: Role | null | undefined, member: TeamMember) {
  return isManager(actor) && (actor === 'owner' || !OWNER_ONLY_ROLES.includes(member.role));
}

type Db = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }> };
type TeamResult = { members: TeamMember[] | null; error: string | null };

export function teamErrorMessage(error: { code?: string; message?: string }) {
  switch (error.code) {
    case '42501': return /owner role/i.test(error.message ?? '')
      ? 'Nur Inhaber können die Inhaber-Rolle vergeben oder ändern.'
      : /seller role/i.test(error.message ?? '')
        ? 'Nur Inhaber können die Rolle Verkäufer vergeben, ändern oder entfernen.'
        : 'Dafür fehlt die Berechtigung (nur Inhaber und Admins eines aktiven Betriebs).';
    case '23514': return 'Ein Betrieb braucht immer mindestens einen Inhaber.';
    case 'P0002': return 'Diese Person gehört nicht mehr zum Team.';
    default: return 'Das Team konnte nicht geändert werden. Bitte erneut versuchen.';
  }
}

async function teamCall(db: Db, name: string, args: Record<string, unknown>): Promise<TeamResult> {
  const { data, error } = await db.rpc(name, args);
  if (error) return { members: null, error: teamErrorMessage(error) };
  return { members: (data ?? []) as TeamMember[], error: null };
}

export function listTeam(db: Db, tenantId: string) {
  return teamCall(db, 'list_tenant_members_v1', { p_tenant_id: tenantId });
}

export function setTeamMemberRole(db: Db, tenantId: string, userId: string, role: Role) {
  return teamCall(db, 'set_tenant_member_role_v1', { p_tenant_id: tenantId, p_user_id: userId, p_role: role, p_source: 'admin_ui' });
}

export function removeTeamMember(db: Db, tenantId: string, userId: string) {
  return teamCall(db, 'remove_tenant_member_v1', { p_tenant_id: tenantId, p_user_id: userId, p_source: 'admin_ui' });
}

// ---------------------------------------------------------------------------------------------
// Team invitations (migration 202610151747). Create and resend go through the admin Worker, which mails the
// link; list, revoke and the signed-in acceptance are member RPCs. API and AI clients use the same calls.
// ---------------------------------------------------------------------------------------------
type InvitationsResult = { invitations: TeamInvitation[] | null; error: string | null };
type ApiResult = { ok: boolean; status: number; payload: Record<string, any> };

// Whether the actor may resend or revoke this invitation; owner and seller invitations are handled by owners only.
export function canManageInvitation(actor: Role | null | undefined, invitation: Pick<TeamInvitation, 'role'>) {
  return isManager(actor) && (actor === 'owner' || !OWNER_ONLY_ROLES.includes(invitation.role));
}

const INVITATION_MESSAGES: Record<string, string> = {
  owner_role: 'Nur Inhaber können die Inhaber-Rolle vergeben oder ändern.',
  seller_role: 'Nur Inhaber können die Rolle Verkäufer vergeben, ändern oder entfernen.',
  invitation_invalid: 'Diese Einladung gilt nicht mehr. Bitte um eine neue Einladung.',
  invitation_expired: 'Diese Einladung ist abgelaufen. Bitte um eine neue Einladung.',
  email_mismatch: 'Diese Einladung gilt für eine andere E-Mail-Adresse.',
  tenant_suspended: 'Dieser Betrieb ist gesperrt.',
};

export function invitationErrorMessage(error: { code?: string; message?: string; hint?: string }) {
  if (error.hint && INVITATION_MESSAGES[error.hint]) return INVITATION_MESSAGES[error.hint];
  if (error.code === '42501') return 'Dafür fehlt die Berechtigung (nur Inhaber und Admins eines aktiven Betriebs).';
  return 'Die Einladung konnte nicht geändert werden. Bitte erneut versuchen.';
}

type InvitationDb = { rpc(name: string, args: Record<string, unknown>): PromiseLike<{ data: unknown; error: { code?: string; message?: string; hint?: string } | null }> };

async function invitationCall(db: InvitationDb, name: string, args: Record<string, unknown>): Promise<InvitationsResult> {
  const { data, error } = await db.rpc(name, args);
  if (error) return { invitations: null, error: invitationErrorMessage(error) };
  return { invitations: (data ?? []) as TeamInvitation[], error: null };
}

export function listInvitations(db: InvitationDb, tenantId: string) {
  return invitationCall(db, 'list_tenant_invitations_v1', { p_tenant_id: tenantId });
}

export function revokeInvitation(db: InvitationDb, tenantId: string, invitationId: string) {
  return invitationCall(db, 'revoke_tenant_invitation_v1', { p_tenant_id: tenantId, p_invitation_id: invitationId, p_source: 'admin_ui' });
}

async function postApi(path: string, body: Record<string, unknown>, accessToken?: string): Promise<ApiResult> {
  try {
    const res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
      body: JSON.stringify(body),
    });
    return { ok: res.ok, status: res.status, payload: await res.json().catch(() => ({})) };
  } catch {
    return { ok: false, status: 0, payload: {} };
  }
}

const NETWORK_ERROR = 'Keine Verbindung. Bitte erneut versuchen.';
type SendResult = { invitation: TeamInvitation | null; sent: boolean; error: string | null };

function sendResult(r: ApiResult): SendResult {
  const invitation = (r.payload.invitation ?? null) as TeamInvitation | null;
  if (r.ok) return { invitation, sent: true, error: null };
  return { invitation, sent: false, error: typeof r.payload.error === 'string' ? r.payload.error : NETWORK_ERROR };
}

// The answer does not depend on whether the address already has an account.
export async function inviteTeamMember(accessToken: string, tenantId: string, email: string, role: Role) {
  return sendResult(await postApi('/api/team/invitations', { tenantId, email, role, source: 'admin_ui' }, accessToken));
}

export async function resendInvitation(accessToken: string, tenantId: string, invitationId: string) {
  return sendResult(await postApi('/api/team/invitations/resend', { tenantId, invitationId, source: 'admin_ui' }, accessToken));
}

// The link from the e-mail carries the token in the URL fragment (#invite=…), which no server log sees.
export const INVITE_TOKEN = /^[0-9a-f]{64}$/;
export function inviteTokenFromHash(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, '')).get('invite');
  return token && INVITE_TOKEN.test(token) ? token : null;
}

export async function previewInvitation(token: string): Promise<InvitationPreview> {
  const r = await postApi('/api/invitations/preview', { token });
  if (r.status === 429) return { status: 'rate_limited' };
  if (!r.ok) return { status: 'unavailable' };
  return r.payload as InvitationPreview;
}

type AcceptResult = { tenantId: string | null; code: string | null; error: string | null };

// A person without an account chooses a password; the Worker creates the account and accepts for it.
export async function acceptInvitationWithPassword(token: string, password: string): Promise<AcceptResult> {
  const r = await postApi('/api/invitations/accept', { token, password, source: 'admin_ui' });
  if (r.ok && typeof r.payload.tenantId === 'string') return { tenantId: r.payload.tenantId, code: null, error: null };
  return { tenantId: null, code: typeof r.payload.code === 'string' ? r.payload.code : null,
    error: typeof r.payload.error === 'string' ? r.payload.error : NETWORK_ERROR };
}

// A signed-in person accepts with their own session.
export async function acceptInvitationSignedIn(db: InvitationDb, token: string): Promise<AcceptResult> {
  const { data, error } = await db.rpc('accept_tenant_invitation_v1', { p_token: token, p_source: 'admin_ui' });
  if (error) return { tenantId: null, code: error.hint ?? error.code ?? null, error: invitationErrorMessage(error) };
  return { tenantId: String((data as { tenantId?: string } | null)?.tenantId ?? ''), code: null, error: null };
}

const SOURCE_LABELS: Record<AdminAuditEvent['source'], string> = { admin_ui: 'Admin', api: 'API', ai: 'KI', sync: 'Abgleich' };
// A product's two switches as the catalog names them (productStatus.ts); the audit stores them as booleans.
function productListing(state: Record<string, string | null> | null) {
  if (!state) return '—';
  if (String(state.is_sold_out) === 'true') return 'Ausverkauft';
  return String(state.is_available) === 'true' ? 'Im Shop' : 'Nicht im Shop';
}
const batchNote = (event: AdminAuditEvent) => (event.next?.batch ? `, Sammelaktion für ${event.next.batch} Produkte` : '');
const PROVIDER_LABELS: Record<string, string> = { stripe: 'Stripe', paypal: 'PayPal' };

export function describeAuditEvent(event: AdminAuditEvent) {
  const who = `${event.actor_role ? ROLE_LABELS[event.actor_role] : 'Unbekannt'} via ${SOURCE_LABELS[event.source]}`;
  const role = (value: string | null | undefined) => (isRole(value) ? ROLE_LABELS[value] : '—');
  const person = event.next?.email ?? event.previous?.email ?? 'Person';
  const provider = PROVIDER_LABELS[event.target] ?? event.target;
  switch (event.action) {
    case 'member.role_changed': return `${person}: ${role(event.previous?.role)} → ${role(event.next?.role)} (${who})`;
    case 'member.removed': return `${person} (${role(event.previous?.role)}) entfernt (${who})`;
    case 'member.added': return `${person} als ${role(event.next?.role)} aufgenommen (${who})`;
    case 'invitation.created': return event.previous
      ? `Einladung an ${person} erneuert: ${role(event.previous.role)} → ${role(event.next?.role)} (${who})`
      : `${person} als ${role(event.next?.role)} eingeladen (${who})`;
    case 'invitation.resent': return `Einladung an ${person} erneut gesendet (${who})`;
    case 'invitation.revoked': return `Einladung an ${person} widerrufen (${who})`;
    case 'invitation.accepted': return `${person} hat die Einladung angenommen (${who})`;
    case 'integration.account_bound': return `${provider}: Auszahlungskonto ${event.previous?.external_account_id ?? '—'} → ${event.next?.external_account_id ?? '—'} (${who})`;
    case 'integration.status_changed': return `${provider}: Status ${event.previous?.status ?? '—'} → ${event.next?.status ?? '—'} (${who})`;
    case 'loyalty_card.created': return `Stempelkarte „${event.next?.name ?? '—'}“ angelegt (${who})`;
    case 'loyalty_card.updated': return `Stempelkarte „${event.next?.name ?? event.previous?.name ?? '—'}“ geändert (${who})`;
    case 'branding.logo_set': return event.next?.url ? `Logo-Adresse gesetzt: ${event.next.url} (${who})` : `Neues Logo hochgeladen (${who})`;
    case 'branding.logo_removed': return `Logo entfernt, oben links steht wieder der Name (${who})`;
    case 'branding.icon_set': return `Neues Icon hochgeladen (${who})`;
    case 'branding.icon_removed': return `Icon entfernt, Shop und Admin zeigen wieder das Plattform-Icon (${who})`;
    case 'promotion.created': return `${event.next?.trigger === 'coupon' ? 'Coupon' : 'Aktion'} „${event.next?.name ?? '—'}“ angelegt (${who})`;
    case 'promotion.updated': return String(event.previous?.isActive) !== String(event.next?.isActive)
      ? `${event.next?.trigger === 'coupon' ? 'Coupon' : 'Aktion'} „${event.next?.name ?? '—'}“ ${String(event.next?.isActive) === 'true' ? 'eingeschaltet' : 'ausgeschaltet'} (${who})`
      : `${event.next?.trigger === 'coupon' ? 'Coupon' : 'Aktion'} „${event.next?.name ?? event.previous?.name ?? '—'}“ geändert (${who})`;
    case 'promotion.deleted': return `${event.previous?.trigger === 'coupon' ? 'Coupon' : 'Aktion'} „${event.previous?.name ?? '—'}“ gelöscht (${who})`;
    case 'coupon_code.created': return `Gutscheincode ${event.next?.code ?? '—'} angelegt (${who})`;
    case 'coupon_code.updated': return String(event.previous?.isActive) !== String(event.next?.isActive)
      ? `Gutscheincode ${event.next?.code ?? '—'} ${String(event.next?.isActive) === 'true' ? 'eingeschaltet' : 'ausgeschaltet'} (${who})`
      : `Gutscheincode ${event.previous?.code ?? '—'} geändert${event.previous?.code !== event.next?.code ? ` in ${event.next?.code ?? '—'}` : ''} (${who})`;
    case 'coupon_code.deleted': return `Gutscheincode ${event.previous?.code ?? '—'} gelöscht (${who})`;
    case 'referral_settings.updated': return String(event.previous?.isEnabled) !== String(event.next?.isEnabled)
      ? `Freunde werben ${String(event.next?.isEnabled) === 'true' ? 'eingeschaltet' : 'ausgeschaltet'} (${who})` : `Einstellungen von Freunde werben geändert (${who})`;
    case 'referral_reward.approved': return `Empfehlungs-Belohnung freigegeben (${who})`;
    case 'referral_reward.rejected': return `Empfehlungs-Belohnung abgelehnt (${who})`;
    case 'referral.cancelled': return `Empfehlung storniert (${who})`;
    case 'referral.marked_fraud': return `Empfehlung als Betrug markiert (${who})`;
    case 'upsell_rule.created': return `Upselling-Regel „${event.next?.name ?? '—'}“ angelegt (${who})`;
    case 'upsell_rule.updated': return `Upselling-Regel „${event.next?.name ?? event.previous?.name ?? '—'}“ geändert (${who})`;
    case 'upsell_rule.deleted': return `Upselling-Regel „${event.previous?.name ?? '—'}“ gelöscht (${who})`;
    case 'upsell.updated': return `Upselling ${String(event.next?.isEnabled) === 'true' ? 'eingeschaltet' : 'ausgeschaltet'} (${who})`;
    case 'fraud_review.decided': return `Prüfliste: Konto ${event.next?.status === 'approved' ? 'freigegeben' : event.next?.status === 'rejected' ? 'gesperrt' : 'wieder offen'}${event.next?.note ? ` („${event.next.note}“)` : ''} (${who})`;
    case 'fraud_settings.updated': return `Prüfliste: Anschluss-Prüfung ${String(event.next?.connectionCheck) === 'false' ? 'ausgeschaltet' : 'eingeschaltet'} (${who})`;
    case 'newsletter_settings.updated': return `Newsletter-Anmeldung im Shop ${String(event.next?.isEnabled) === 'true' ? 'eingeschaltet' : 'ausgeschaltet'} (${who})`;
    case 'newsletter.unsubscribed': return `Newsletter-Adresse abgemeldet (${who})`;
    // Student raffle (202611162001): never the parent's name, only the date of the in-person consent.
    case 'student_raffle.guardian_onsite_set': return `Verlosung: Eltern-Zustimmung vor Ort eingetragen${event.next?.consentedOn ? ` (unterschrieben am ${String(event.next.consentedOn).split('-').reverse().join('.')})` : ''} (${who})`;
    case 'student_raffle.guardian_onsite_removed': return `Verlosung: Eltern-Zustimmung vor Ort zurückgenommen (${who})`;
    case 'student_raffle.stamp_products_changed': return `Verlosung: Schülerangebot-Produkte geändert (${who})`;
    case 'student_raffle.lot_products_changed': return `Gewinnspiel: Köfte-im-Brot-Produkte für die Lose geändert (${who})`;
    // Raffle for everyone from 18 (202611172001): the entry at the food truck (date only) and the exclusion.
    case 'student_raffle.onsite_added': return `Gewinnspiel: am Wagen eingetragen${event.next?.participantNumber ? ` als Nr. ${event.next.participantNumber}` : ''}${event.next?.consentedOn ? ` (unterschrieben am ${String(event.next.consentedOn).split('-').reverse().join('.')})` : ''} (${who})`;
    case 'student_raffle.excluded': return `Gewinnspiel: Teilnehmer ausgeschlossen (${who})`;
    case 'student_raffle.included': return `Gewinnspiel: Teilnehmer wieder zugelassen (${who})`;
    case 'product.availability_changed': return `Produkt „${event.previous?.name ?? '—'}“: ${productListing(event.previous)} → ${productListing(event.next)}${batchNote(event)} (${who})`;
    case 'product.deleted': return `Produkt „${event.previous?.name ?? '—'}“ gelöscht${batchNote(event)} (${who})`;
    case 'category.updated': return event.previous?.name !== event.next?.name
      ? `Kategorie „${event.previous?.name ?? '—'}“ umbenannt in „${event.next?.name ?? '—'}“ (${who})`
      : `Kategorie „${event.next?.name ?? '—'}“ geändert (${who})`;
    case 'demo_mode.updated': return `Vorführ-Modus ${String(event.next?.isEnabled) === 'true' ? 'eingeschaltet' : 'ausgeschaltet'} (${who})`;
    case 'alert_settings.updated': return `Alarm-E-Mail: ${event.previous?.alert_email ?? '—'} → ${event.next?.alert_email ?? '—'} (${who})`;
    default: return `${event.action} (${who})`;
  }
}
