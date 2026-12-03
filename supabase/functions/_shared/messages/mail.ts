// Generated from packages/messages/src/mail.ts by packages/messages/scripts/edge-copy.mjs. Do not edit.
// The HTML part of an owner mail from a rendered message (docs/NACHRICHTEN_SPRACHE.md "Aufruf"): the escaped text in
// paragraphs (a blank line starts a new one, a single line break becomes <br>) inside the plain frame the payment alarms
// have always used. An RTL message is additionally wrapped with lang, dir and right alignment (bidi.ts wrapHtml); an LTR
// one gets exactly the frame, so a German alarm stays byte-identical.
import { wrapHtml } from './bidi.ts';

export const MAIL_FRAME_STYLE = 'font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#111';

export function mailHtml(message: { html: string; locale: string }): string {
  const paragraphs = message.html.replace(/\n+$/, '').split(/\n{2,}/).map((p) => `<p>${p.replaceAll('\n', '<br>')}</p>`).join('');
  return `<div style="${MAIL_FRAME_STYLE}">${wrapHtml(paragraphs, message.locale)}</div>`;
}
