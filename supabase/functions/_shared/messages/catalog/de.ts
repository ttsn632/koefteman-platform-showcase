// Generated from packages/messages/src/catalog/de.ts by packages/messages/scripts/edge-copy.mjs. Do not edit.
// German: the source of every owner message (docs/NACHRICHTEN_SPRACHE.md). The texts are the ones the senders built
// before the catalog, word for word, so German output stayed byte-identical when they moved onto it:
//   invitation*        team invitation, apps/admin/src/worker.ts invitationMail
//   role.*             role labels, as apps/admin/src/roleModel.ts ROLE_LABELS
//   alert*             business alarm mail to the tenant's alert address, apps/ordering/src/worker.ts tenantAlertMail/ALERT_SIGNALS
//   payment.*          payment alarms to the restaurant, supabase/functions/order-notifications/notifications.ts renderRestaurantMail
// A new key here needs the same key in every other catalog language (tests/catalog-sync.test.mjs).
import type { Catalog } from '../types.ts';

export default {
  invitation: {
    subject: 'Einladung ins Team von {business}',
    text: 'Hallo,\n\n{business} lädt dich ein, im Admin-Bereich als {role} mitzuarbeiten.\n\n'
      + 'Einladung ansehen und annehmen:\n{link}\n\n'
      + 'Der Link gilt bis {expires} Uhr. Hast du mit dieser E-Mail-Adresse schon ein Konto, meldest du dich an; sonst legst du ein Passwort fest.\n'
      + 'Du gehörst erst zum Team, wenn du die Einladung annimmst. Wenn du sie nicht erwartest, ignoriere diese E-Mail einfach.\n',
    vars: { business: 'text', role: 'message', link: 'text', expires: 'dateTime.long' },
  },
  // The business name when the tenant has none.
  'invitation.business_fallback': { text: 'Restaurant' },

  'role.owner': { text: 'Inhaber' },
  'role.admin': { text: 'Admin' },
  'role.staff': { text: 'Service' },
  'role.cashier': { text: 'Kasse' },
  'role.kitchen': { text: 'Küche' },
  'role.driver': { text: 'Fahrer' },
  'role.seller': { text: 'Verkäufer (nur lesen)' },

  alert: {
    subject: { one: 'Hinweis für {business}: {count} offener Punkt', other: 'Hinweis für {business}: {count} offene Punkte' },
    text: 'Hallo,\n\ndie Überwachung meldet am {time}:\n\n{lines}\n\n'
      + 'Details findest du im Admin-Bereich unter Benachrichtigungen.\n\n'
      + 'Neue oder gestiegene Punkte werden sofort gemeldet, unveränderte frühestens nach {repeatMinutes} Min. erneut.\n',
    vars: { business: 'text', count: 'number', time: 'message', lines: 'lines', repeatMinutes: 'number' },
    plural: 'count',
  },
  // The time of the report in the business's time zone; the second one when that time zone is unknown and UTC is used.
  'alert.time': { text: '{time} Uhr', vars: { time: 'dateTime.medium' } },
  'alert.time_utc': { text: '{time} Uhr (UTC)', vars: { time: 'dateTime.medium' } },
  // One line per signal.
  'alert.line': { text: '• {label}: {count} ({status})', vars: { label: 'message', count: 'number', status: 'message' } },
  'alert.status.new': { text: 'neu' },
  'alert.status.rose': { text: 'gestiegen' },
  'alert.status.unchanged': { text: 'weiterhin' },
  'alert.signal.checkout_stuck': { text: 'Online-Zahlungen ohne Abschluss seit über {minutes} Min.', vars: { minutes: 'number' } },
  'alert.signal.checkout_needs_review': { text: 'Zahlungen, die der Abgleich nicht klären konnte (bitte prüfen)' },
  'alert.signal.payment_alerts_open': { text: 'Verspätete Zahlungen oder Zahlungen für stornierte Bestellungen ohne Entscheidung' },
  'alert.signal.outbox_failed': { text: 'Bestell-E-Mails endgültig fehlgeschlagen (letzte 24 Std.)' },
  'alert.signal.outbox_stuck': { text: 'Bestell-E-Mails seit über {minutes} Min. nicht zugestellt', vars: { minutes: 'number' } },
  'alert.signal.orders_unacknowledged': { text: 'Bestellungen seit über {minutes} Min. nicht angenommen', vars: { minutes: 'number' } },
  'alert.signal.reconciliation_overdue': { text: 'Zahlungsabgleich seit über {minutes} Min. überfällig', vars: { minutes: 'number' } },

  'payment.late': {
    subject: 'Zahlung verspätet bestätigt – Bestellung Nr. {order} prüfen',
    text: 'Die Zahlung für Bestellung Nr. {order} wurde vom Zahlungsanbieter bestätigt, nachdem sie bereits als fehlgeschlagen galt. '
      + 'Bitte im Admin-Bereich entscheiden: zubereiten oder erstatten.',
    vars: { order: 'text' },
  },
  // The same alarm for an order with promotions or coupons applied.
  'payment.late_discounts': {
    subject: 'Zahlung verspätet bestätigt – Bestellung Nr. {order} prüfen',
    text: 'Die Zahlung für Bestellung Nr. {order} wurde vom Zahlungsanbieter bestätigt, nachdem sie bereits als fehlgeschlagen galt. '
      + 'Bitte im Admin-Bereich entscheiden: zubereiten oder erstatten. Angewendete Rabatte: {discounts}.',
    vars: { order: 'text', discounts: 'list' },
  },
  // A discount with a coupon code; one without is listed by its label alone.
  'payment.discount_coupon': { text: 'Gutschein {code} · {label}', vars: { code: 'text', label: 'text' } },
  'payment.cancelled': {
    subject: 'Zahlung für stornierte Bestellung Nr. {order} – bitte erstatten',
    text: 'Für die bereits stornierte Bestellung Nr. {order} hat der Zahlungsanbieter eine Zahlung bestätigt. Die Bestellung bleibt storniert. '
      + 'Bitte die Zahlung erstatten und im Admin-Bereich als erledigt markieren.',
    vars: { order: 'text' },
  },
} as const satisfies Catalog;
