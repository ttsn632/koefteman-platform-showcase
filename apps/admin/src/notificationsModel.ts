// System → Benachrichtigungen (UX v2): the pure part of the page. Tabs, the eight customer mails in v2 order, the
// editor's draft and what it saves, and the placeholder chips. The mail itself is rendered by the shared skeleton
// (supabase/functions/_shared/customer-mail.ts).
import { ACCENTS, CONFIRMATIONS, HTTPS, type AccentKey } from '../../../supabase/functions/_shared/customer-mail';

export type NotificationsTab = 'mails' | 'sender' | 'log' | 'alerts';
export const NOTIFICATIONS_TABS: { id: NotificationsTab; label: string }[] = [
  { id: 'mails', label: 'E-Mails an Kunden' }, { id: 'sender', label: 'Absender' }, { id: 'log', label: 'Versandprotokoll' }, { id: 'alerts', label: 'Betriebsalarme' },
];
export const notificationsTabKey = (tenantId: string) => `admin-notifications-tab:${tenantId}`;

// The eight customer mails in the order of the order's life (v2).
export const CUSTOMER_MAIL_KEYS = ['order_placed', 'order_paid', 'order_confirmed', 'preparation_started', 'order_ready_pickup', 'order_ready_delivery', 'delivery_started', 'delivered'];
// The order-received confirmations: mandatory, always with the order summary.
export const CONFIRMATION_KEYS = CONFIRMATIONS;
export const TEMPLATE_LABELS: Record<string, string> = {
  order_placed: 'Bestellung eingegangen (Barzahlung)', order_paid: 'Bestellung eingegangen (online bezahlt)', order_confirmed: 'Bestellung angenommen',
  preparation_started: 'Zubereitung gestartet', order_ready_pickup: 'Abholbereit', order_ready_delivery: 'Fertig für die Lieferung',
  delivery_started: 'Unterwegs', delivered: 'Geliefert',
};

// One template as get_customer_mail_templates_v1 returns it: the tenant's own values (null = platform default).
export type MailTemplateRow = {
  key: string; mandatory: boolean; enabled: boolean; subject: string | null; body: string | null; defaultSubject: string; defaultBody: string;
  accent: string | null; showSummary: boolean | null; defaultShowSummary: boolean; updatedAt: string | null;
};
// What the editor works on: the effective texts and style values.
export type MailDraft = { subject: string; body: string; accent: AccentKey; showSummary: boolean };

export const sortTemplates = (rows: MailTemplateRow[]) =>
  [...rows].filter(r => CUSTOMER_MAIL_KEYS.includes(r.key)).sort((a, b) => CUSTOMER_MAIL_KEYS.indexOf(a.key) - CUSTOMER_MAIL_KEYS.indexOf(b.key));
export const isAccent = (v: unknown): v is AccentKey => typeof v === 'string' && v in ACCENTS;
export const draftOf = (t: MailTemplateRow): MailDraft => ({
  subject: t.subject ?? t.defaultSubject, body: t.body ?? t.defaultBody, accent: isAccent(t.accent) ? t.accent : 'rot',
  showSummary: t.showSummary ?? t.defaultShowSummary,
});
export const draftChanged = (t: MailTemplateRow, d: MailDraft) => JSON.stringify(draftOf(t)) !== JSON.stringify(d);
// The patch for set_customer_mail_template_v1: a text equal to the platform default is stored as null (default), so a
// later improvement of the default reaches the tenant; the brand red and the template's own summary default likewise.
export function draftPatch(t: MailTemplateRow, d: MailDraft) {
  const subject = d.subject.trim(), body = d.body.trim();
  return {
    subject: subject === t.defaultSubject ? null : subject, body: body === t.defaultBody.trim() ? null : body,
    accent: d.accent === 'rot' ? null : d.accent, showSummary: d.showSummary === t.defaultShowSummary ? null : d.showSummary,
  };
}
// Bewertung & Social Media (Absender tab): the four links of the block in the mails "Geliefert" and "Abholbereit", as
// get/set_tenant_notification_settings_v1 name them. Each is optional; the database accepts https addresses only.
export type ReviewLinkKey = 'googleReviewUrl' | 'googleProfileUrl' | 'instagramUrl' | 'tiktokUrl';
export const REVIEW_LINK_FIELDS: { key: ReviewLinkKey; label: string; placeholder: string }[] = [
  { key: 'googleReviewUrl', label: 'Google-Bewertungslink', placeholder: 'https://g.page/r/…/review' },
  { key: 'googleProfileUrl', label: 'Google-Profil', placeholder: 'https://maps.app.goo.gl/…' },
  { key: 'instagramUrl', label: 'Instagram', placeholder: 'https://www.instagram.com/…' },
  { key: 'tiktokUrl', label: 'TikTok', placeholder: 'https://www.tiktok.com/@…' },
];
// Why a link field cannot be saved, or null (empty is fine: the link is then not shown).
export function linkProblem(value: string): string | null {
  const v = value.trim();
  if (!v) return null;
  if (v.length > 500) return 'Höchstens 500 Zeichen.';
  return HTTPS.test(v) ? null : 'Bitte eine vollständige Adresse mit https:// eingeben.';
}
export const templateMeta = (t: MailTemplateRow) => `${t.enabled ? 'Wird gesendet' : 'Aus'} · ${t.mandatory ? 'Pflicht' : 'optional'}`;

// A placeholder chip inserts its token at the cursor (or replaces the selection) and puts the cursor after it.
export function insertToken(value: string, start: number, end: number, token: string) {
  const text = `{{${token}}}`;
  return { value: value.slice(0, start) + text + value.slice(end), cursor: start + text.length };
}
