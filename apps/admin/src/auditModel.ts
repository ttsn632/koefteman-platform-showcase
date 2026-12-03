import { ROLE_LABELS, isRole, type AdminAuditEvent } from './roleModel';

// The change history "Mensch oder Agent" (UX v2) from tenant_admin_audit_events: who changed what, a person (source
// admin_ui or api, with the initials of the role or "Du"), the agent (source ai, sparkles avatar) or the system (no actor:
// a provider push or the mailbox, neutral avatar). Owners and admins
// read the table (RLS); the product panel and the order detail filter it by their record (target), the agent panel's
// "Verlauf" shows the whole business. Entries of the agent appear once it writes with source 'ai'.
export const AUDIT_SELECT = 'id,created_at,actor_user_id,actor_role,source,action,target,previous,next';
export type AuditRow = Omit<AdminAuditEvent, 'previous' | 'next'> & { actor_user_id?: string | null; previous: Record<string, unknown> | null; next: Record<string, unknown> | null };
export type TimelineDiff = { label: string; from: string; to: string };
export type TimelineEntry = { id: string; who: 'human' | 'agent' | 'system'; avatar: string; what: string; object: string | null; by: string; at: string; diffs: TimelineDiff[] };

const ACTIONS: Record<string, string> = {
  'food_info.product_declared': 'Allergene und Zusatzstoffe angegeben', 'food_info.product_cleared': 'Allergenangaben entfernt',
  'food_info.option_item_declared': 'Allergene einer Option angegeben', 'food_info.option_item_cleared': 'Allergenangaben einer Option entfernt',
  'food_info.additives_updated': 'Zusatzstoffe geändert',
  'product.costs_updated': 'Kosten geändert', 'product.availability_changed': 'Im Shop/Ausverkauft geändert', 'product.coming_soon_changed': '„Bald verfügbar“ geändert', 'product.deleted': 'Gelöscht', 'bundle.created': 'Menü angelegt', 'bundle.updated': 'Menü geändert',
  'option_group.created': 'Optionsgruppe angelegt', 'option_group.updated': 'Optionsgruppe geändert',
  'order.accepted': 'Angenommen', 'order.counter_created': 'An der Theke angelegt', 'order.counter_cancelled': 'Storniert', 'order.cash_completed': 'Bar kassiert und abgeschlossen',
  'promotion.created': 'Angelegt', 'promotion.updated': 'Geändert', 'promotion.deleted': 'Gelöscht',
  'fraud_review.decided': 'Entschieden',
  'document.received': 'Per E-Mail eingegangen', 'legal.text_received': 'Rechtstext empfangen',
  'document.uploaded': 'Hochgeladen', 'document.updated': 'Geändert', 'document.approved': 'Freigegeben', 'document.rejected': 'Abgelehnt',
  'document.reopened': 'Wieder geöffnet', 'document.send_requested': 'An Lexware gesendet', 'document.resend_requested': 'Erneut an Lexware gesendet',
  'integration.credentials_saved': 'Zugangsdaten gespeichert', 'integration.credentials_cleared': 'Zugangsdaten entfernt',
  'integration.status_changed': 'Status geändert', 'integration.mapping_linked': 'Artikel verknüpft', 'integration.mapping_unlinked': 'Verknüpfung gelöst',
  'member.added': 'Teammitglied aufgenommen', 'member.removed': 'Teammitglied entfernt', 'member.role_changed': 'Rolle geändert',
  'invitation.created': 'Eingeladen', 'invitation.revoked': 'Einladung widerrufen', 'invitation.accepted': 'Einladung angenommen',
  'branding.logo_set': 'Logo geändert', 'branding.logo_removed': 'Logo entfernt', 'branding.icon_set': 'Icon geändert', 'branding.icon_removed': 'Icon entfernt',
  'loyalty_card.created': 'Stempelkarte angelegt', 'loyalty_card.updated': 'Stempelkarte geändert',
  // Proposals of Usta accepted or rejected in the agent panel (docs/USTA_SORTIMENT.md), source ai.
  'category.created': 'Kategorie angelegt', 'category.updated': 'Kategorie geändert', 'product.created': 'Produkt angelegt', 'product.updated': 'Produkt geändert (Preis, Beschreibung, Kategorie oder Shop)',
  'product.listing_changed': '„Im Shop“ geändert', 'agent_proposal.rejected': 'Vorschlag abgelehnt',
  // S2: archive (by hand or an accepted proposal, never deleted) and an accepted draft entry (option group, archive).
  'product.archived': 'Archiviert', 'product.restored': 'Wiederhergestellt', 'agent_proposal.accepted': 'Vorschlag angenommen',
  // Categories by an accepted proposal (migration 202611030901).
  'category.renamed': 'Kategorie umbenannt', 'category.reordered': 'Reihenfolge der Kategorien geändert', 'category.archived': 'Kategorie archiviert (inaktiv)',
  'category.deleted': 'Kategorie gelöscht',
  // Opening hours and closed days (migration 202612022301), by hand or confirmed on Usta's card (source ai).
  'opening_hours.updated': 'Öffnungszeiten geändert', 'opening_hours.closed_day_added': 'Geschlossenen Tag eingetragen',
  'opening_hours.closed_day_removed': 'Geschlossenen Tag entfernt',
};
const AREAS: Record<string, string> = {
  food_info: 'Produkt', product: 'Produkt', bundle: 'Menü', option_group: 'Optionsgruppe', order: 'Bestellung', promotion: 'Aktion',
  fraud_review: 'Prüfliste', document: 'Beleg', document_settings: 'Belege', member: 'Team', invitation: 'Team', branding: 'Darstellung',
  loyalty_card: 'Treueprogramm', receipt: 'Kassenbon', legal: 'Rechtstexte', category: 'Kategorie', agent_proposal: 'Sortiment',
  opening_hours: 'Öffnungszeiten',
};
const PROVIDERS: Record<string, string> = { hellocash: 'HelloCash', stripe: 'Stripe', paypal: 'PayPal', lexware: 'Lexware' };
const STATUS: Record<string, string> = { new: 'Neu', confirmed: 'Angenommen', in_preparation: 'In Zubereitung', ready: 'Fertig', picked_up: 'Abgeholt', delivered: 'Geliefert', cancelled: 'Storniert' };
const yesNo = (v: unknown) => v === true ? 'Ja' : v === false ? 'Nein' : '—';
const day = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v.slice(8, 10)}.${v.slice(5, 7)}.${v.slice(0, 4)}` : '—';
const WEEKDAY_SHORT = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
// The weekdays of opening_hours.updated ([{weekday, closed, opens, closes}]) as "Mo 11:00–22:00 · So zu".
const hoursText = (v: unknown) => Array.isArray(v) && v.length ? v.map((d: any) => `${WEEKDAY_SHORT[(Number(d?.weekday) || 1) - 1]} ${d?.closed ? 'zu' : `${d?.opens}–${d?.closes}`}`).join(' · ') : '—';
const cents = (v: unknown) => typeof v === 'number' ? `${(v / 100).toFixed(2).replace('.', ',')} €` : '—';
// Fields shown as "old → new"; anything else stays in the record (personal data never reaches the timeline).
const FIELDS: Record<string, { label: string; format: (v: unknown) => string }> = {
  foodCostNetCents: { label: 'Wareneinsatz', format: cents },
  days: { label: 'Zeiten', format: hoursText },
  packagingCostNetCents: { label: 'Verpackung', format: cents },
  is_available: { label: 'Im Shop', format: yesNo },
  is_sold_out: { label: 'Ausverkauft', format: yesNo },
  status: { label: 'Status', format: v => STATUS[String(v)] ?? (v == null ? '—' : String(v)) },
  priceCents: { label: 'Preis', format: cents },
  isAvailable: { label: 'Im Shop', format: v => v === true ? 'Ja' : v === false ? 'Nein' : '—' },
  // "Bald verfügbar" (migration 202611032001), by hand (coming_soon, available_from) or by Usta (comingSoon, availableFrom).
  coming_soon: { label: 'Bald verfügbar', format: yesNo },
  available_from: { label: 'Verfügbar ab', format: day },
  comingSoon: { label: 'Bald verfügbar', format: yesNo },
  availableFrom: { label: 'Verfügbar ab', format: day },
};

const pad = (n: number) => String(n).padStart(2, '0');
// "heute 10:42", "gestern 22:10", otherwise the date ("12.10.", with the year when it is not this year).
export function auditTime(iso: string, now: number) {
  const at = new Date(iso); const today = new Date(now);
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((day(today) - day(at)) / 86400000);
  const time = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
  if (diff === 0) return `heute ${time}`;
  if (diff === 1) return `gestern ${time}`;
  return `${pad(at.getDate())}.${pad(at.getMonth() + 1)}.${at.getFullYear() === today.getFullYear() ? '' : at.getFullYear()}`;
}

export function auditEntry(row: AuditRow, me: { userId?: string | null; initials: string }, now: number): TimelineEntry {
  const area = row.action.split('.')[0];
  const agent = row.source === 'ai';
  const system = !agent && !row.actor_user_id && !row.actor_role;
  const self = !agent && !!me.userId && row.actor_user_id === me.userId;
  const role = isRole(row.actor_role) ? ROLE_LABELS[row.actor_role] : null;
  const person = self ? 'Du' : role ?? 'Teammitglied';
  const via = row.source === 'api' ? ' · über die API' : '';
  const diffs: TimelineDiff[] = [];
  for (const [key, field] of Object.entries(FIELDS)) {
    const from = row.previous?.[key]; const to = row.next?.[key];
    if ((from !== undefined || to !== undefined) && from !== to) diffs.push({ label: field.label, from: field.format(from), to: field.format(to) });
  }
  return {
    id: row.id, who: agent ? 'agent' : system ? 'system' : 'human', avatar: agent || system ? '' : self ? me.initials : (role ?? 'T').slice(0, 1),
    what: ACTIONS[row.action] ?? 'Geändert', object: area === 'integration' ? PROVIDERS[row.target] ?? 'Integration' : AREAS[area] ?? null,
    by: agent ? 'Agent' : system ? `Automatisch${via}` : `Mensch · ${person}${via}`, at: auditTime(row.created_at, now), diffs,
  };
}
