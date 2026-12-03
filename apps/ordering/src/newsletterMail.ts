// The confirmation e-mail of the newsletter's double opt-in (docs/KUNDEN_NEWSLETTER.md), sent by the ordering Worker
// through Resend. Restaurant name, sender and time zone come from request_newsletter_subscription_v1; nothing
// tenant-specific lives here. Every e-mail carries the unsubscribe link (also as List-Unsubscribe header, one click).

export type NewsletterSender = { name?: string | null; email?: string | null; replyTo?: string | null } | null | undefined;
export type ConfirmationRequest = { tenantName: string; timezone?: string | null; expiresAt: string };
export type NewsletterLinks = { confirm: string; unsubscribe: string; oneClick: string };

const EMAIL = /^[^@\s<>"]+@[^@\s<>"]+\.[^@\s<>"]+$/;
const oneLine = (value: string) => value.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
const esc = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;');

// The tokens travel in the URL fragment of the pages, which no server log sees; the one-click link of the
// List-Unsubscribe header is a POST of the mail program to the Worker and needs the token in the query.
export function newsletterLinks(origin: string, token: string, unsubscribeToken: string): NewsletterLinks {
  const base = origin.replace(/\/+$/, '');
  return {
    confirm: `${base}/newsletter/bestaetigen#token=${token}`,
    unsubscribe: `${base}/newsletter/abmelden#token=${unsubscribeToken}`,
    oneClick: `${base}/api/newsletter/unsubscribe?token=${unsubscribeToken}`,
  };
}

// Like the order e-mails and the team invitations: the restaurant's own sender only on its verified domain (the
// database returns the address only then), otherwise the platform sender NEWSLETTER_FROM; null when neither is set.
export function newsletterFrom(sender: NewsletterSender, tenantName: string, fallbackFrom?: string | null) {
  const name = (sender?.name || tenantName || '').replace(/[<>"\\\r\n]/g, '').trim();
  const address = sender?.email && EMAIL.test(sender.email) ? sender.email : null;
  const replyTo = sender?.replyTo && EMAIL.test(sender.replyTo) ? sender.replyTo : undefined;
  if (address) return { from: name ? `"${name}" <${address}>` : address, replyTo };
  const fallback = fallbackFrom?.trim();
  return fallback ? { from: fallback, replyTo } : null;
}

function until(expiresAt: string, timezone?: string | null) {
  const format = (timeZone: string) => new Intl.DateTimeFormat('de-DE', { dateStyle: 'long', timeStyle: 'short', timeZone }).format(new Date(expiresAt));
  try { return format(timezone || 'Europe/Berlin'); } catch { return format('Europe/Berlin'); }
}

export function confirmationMail(request: ConfirmationRequest, links: NewsletterLinks) {
  const name = oneLine(request.tenantName || 'Restaurant');
  const validUntil = until(request.expiresAt, request.timezone);
  const subject = `Bitte bestätige deine Newsletter-Anmeldung bei ${name}`.slice(0, 200);
  const text = `Hallo,\n\n`
    + `du hast dich mit dieser E-Mail-Adresse für den Newsletter von ${name} angemeldet. Bitte bestätige die Anmeldung über diesen Link:\n`
    + `${links.confirm}\n\n`
    + `Der Link gilt bis ${validUntil} Uhr. Erst mit deiner Bestätigung bekommst du den Newsletter. `
    + `Wenn du dich nicht angemeldet hast, ignoriere diese E-Mail einfach: Ohne Bestätigung bekommst du nichts weiter.\n\n`
    + `Abmelden: ${links.unsubscribe}\n`;
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#111">`
    + `<h1 style="font-size:28px;margin-bottom:24px">${esc(name.toUpperCase())}</h1>`
    + `<p>Hallo,</p><p>du hast dich mit dieser E-Mail-Adresse für den Newsletter von ${esc(name)} angemeldet. Bitte bestätige die Anmeldung:</p>`
    + `<p><a href="${esc(links.confirm)}" style="display:inline-block;padding:12px 20px;background:#111;color:#fff;text-decoration:none;font-weight:bold">Anmeldung bestätigen</a></p>`
    + `<p>Der Link gilt bis ${esc(validUntil)} Uhr. Erst mit deiner Bestätigung bekommst du den Newsletter. `
    + `Wenn du dich nicht angemeldet hast, ignoriere diese E-Mail einfach: Ohne Bestätigung bekommst du nichts weiter.</p>`
    + `<p style="font-size:12px;color:#555"><a href="${esc(links.unsubscribe)}" style="color:#555">Abmelden</a></p></div>`;
  return { subject, text, html };
}
