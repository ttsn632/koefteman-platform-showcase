// Compile-time checks of the typed variables (pnpm --filter @koefteman/messages typecheck); never run.
import { renderMessage } from '../src/render';

const at = { at: '2026-10-22T10:00:00Z', timeZone: 'Europe/Berlin' };
const invitation = renderMessage('invitation', 'de', { business: 'Köfteman', role: 'role.kitchen', link: 'https://x.test', expires: at });
const subject: string = invitation.subject;
renderMessage('role.owner', 'de');
renderMessage('alert', 'tr', {
  business: 'Köfteman', count: 1, time: { key: 'alert.time', vars: { time: at } }, repeatMinutes: 60,
  lines: [{ key: 'alert.line', vars: { label: { key: 'alert.signal.checkout_stuck', vars: { minutes: 30 } }, count: 2, status: 'alert.status.new' } }],
});
renderMessage('payment.late_discounts', 'ar', { order: 'K-1', discounts: ['Mittagsaktion', { key: 'payment.discount_coupon', vars: { code: 'DREI', label: '3 € Gutschein' } }] });

// @ts-expect-error an unknown key
renderMessage('invitation.unknown', 'de');
// @ts-expect-error a missing variable
renderMessage('payment.late', 'de', {});
// @ts-expect-error a pre-formatted string instead of a typed date
renderMessage('alert.time', 'de', { time: '22.10.2026, 12:00' });
// @ts-expect-error a count as a string
renderMessage('alert.line', 'de', { label: 'alert.signal.outbox_failed', count: '2', status: 'alert.status.new' });
// @ts-expect-error a referenced entry without its variables
renderMessage('alert.line', 'de', { label: 'alert.signal.checkout_stuck', count: 2, status: 'alert.status.new' });
// @ts-expect-error a role label has no subject
const none: string = renderMessage('role.owner', 'de').subject;
void subject; void none;
