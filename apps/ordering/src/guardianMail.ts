// The e-mail to the parent or guardian of a minor (docs/KUNDENKONTO_ALTER.md): one mechanism for both purposes, the
// customer account of a 14/15-year-old and the raffle lot of a student under 18 on /schueler (docs/SCHUELERANGEBOT.md).
// Sent by the ordering Worker through Resend with the newsletter's sender rules (newsletterFrom). Restaurant name, time
// zone, names and what is pending come from request_guardian_confirmation_v1. The link opens /eltern/bestaetigen with
// the token in the URL fragment, which no server log sees; only the click on the page confirms, so a mail program's
// link preview confirms nothing.

export type GuardianPending = { account: boolean; raffle: boolean };
export type GuardianRequest = { tenantName: string; timezone?: string | null; expiresAt: string; guardianName: string; customerName: string | null; pending: GuardianPending };
export type GuardianLinks = { confirm: string; terms: string };

const oneLine = (value: string) => value.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
const esc = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;');

export const GUARDIAN_CONFIRM_PATH = '/eltern/bestaetigen';

export function guardianLinks(origin: string, token: string): GuardianLinks {
  const base = origin.replace(/\/+$/, '');
  return { confirm: `${base}${GUARDIAN_CONFIRM_PATH}#token=${token}`, terms: `${base}/teilnahme` };
}

function until(expiresAt: string, timezone?: string | null) {
  const format = (timeZone: string) => new Intl.DateTimeFormat('de-DE', { dateStyle: 'long', timeStyle: 'short', timeZone }).format(new Date(expiresAt));
  try { return format(timezone || 'Europe/Berlin'); } catch { return format('Europe/Berlin'); }
}

// Formal address ("Sie"): the mail goes to a parent, not to the child. The text names what the click confirms: the
// account (14 or 15), the raffle (under 18) or both.
export function guardianMail(request: GuardianRequest, links: GuardianLinks) {
  const name = oneLine(request.tenantName || 'Restaurant');
  const guardian = oneLine(request.guardianName || '');
  const child = oneLine(request.customerName || '') || 'Ihr Kind';
  const { account, raffle } = request.pending;
  const validUntil = until(request.expiresAt, request.timezone);
  const what = account && raffle ? 'das Kundenkonto und die Teilnahme an der Verlosung' : account ? 'das Kundenkonto' : 'die Teilnahme an der Verlosung';
  const subject = `Bitte bestätigen: ${what} von ${child} bei ${name}`.slice(0, 200);
  const hello = guardian ? `Guten Tag ${guardian},` : 'Guten Tag,';
  const paragraphs = [
    `${child} hat ${account ? `bei ${name} ein Kundenkonto angelegt` : `sich bei ${name} für das Schülerangebot registriert`} und Sie als Elternteil bzw. Erziehungsberechtigte/r angegeben.`,
    account ? `Weil ${child} 14 oder 15 Jahre alt ist, kann ${child} mit dem Konto erst bestellen, wenn Sie einverstanden sind.` : '',
    raffle ? `${child} möchte an unserer Verlosung zum Schülerangebot teilnehmen (ein Segway-Ninebot E3 D E-Scooter, Ziehung am 05.12.2026, Teilnahme ohne Kauf). Weil ${child} unter 18 ist, zählt das Los erst mit Ihrem Einverständnis.` : '',
  ].filter(Boolean);
  const ignore = 'Sind Sie nicht einverstanden oder kennen Sie die Anmeldung nicht? Dann müssen Sie nichts tun: Ohne Ihre Bestätigung bleibt alles inaktiv.';
  const data = 'Wir speichern von Ihnen nur Ihren Namen, Ihre E-Mail-Adresse und den Zeitpunkt der Bestätigung.'
    + (raffle ? ' Was nur der Verlosung dient, löschen wir nach der Ziehung und der Übergabe des Gewinns.' : '');
  const text = `${hello}\n\n${paragraphs.join('\n\n')}\n\nBitte bestätigen Sie ${what} über diesen Link:\n${links.confirm}\n\n`
    + `Der Link gilt bis ${validUntil} Uhr.\n\n${ignore}\n\n${data}\n`
    + (raffle ? `\nTeilnahmebedingungen und Datenschutz der Verlosung: ${links.terms}\n` : '');
  const html = `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#111">`
    + `<h1 style="font-size:28px;margin-bottom:24px">${esc(name.toUpperCase())}</h1>`
    + `<p>${esc(hello)}</p>${paragraphs.map(p => `<p>${esc(p)}</p>`).join('')}<p>Bitte bestätigen Sie ${esc(what)}:</p>`
    + `<p><a href="${esc(links.confirm)}" style="display:inline-block;padding:12px 20px;background:#111;color:#fff;text-decoration:none;font-weight:bold">Jetzt bestätigen</a></p>`
    + `<p>Der Link gilt bis ${esc(validUntil)} Uhr.</p><p>${esc(ignore)}</p>`
    + `<p style="font-size:12px;color:#555">${esc(data)}${raffle ? ` <a href="${esc(links.terms)}" style="color:#555">Teilnahmebedingungen und Datenschutz</a>` : ''}</p></div>`;
  return { subject, text, html };
}
