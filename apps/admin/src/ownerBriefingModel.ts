import type { View } from './roleModel';

// Chef-Briefing (docs/CHEF_BRIEFING.md, gap report P18): the pure part. The database computes the day's figures
// (owner_briefing_v1 for the admin, claim_owner_briefings_v1 for the admin Worker's morning run; migration
// 202612021001); this module turns them into the lines of the briefing, the e-mail (subject, text, HTML) and the
// links into the admin. Owner, 02.12.2026: "ohne meta" — the briefing reaches the owner by e-mail and in the Usta chat
// (Chef-Chat), never through WhatsApp or Meta. Usta only reports and suggests; every line points to the page where a
// person acts. Only counts, sums and names of cold stores: no guest, employee or Beleg sender ever appears here.
// No model call: the wording is fixed, the numbers come from SQL.

export type BriefingChannel = { channel: string; orders: number; revenueCents: number };
export type BriefingFacts = {
  tenantName: string; day: string; generatedAt?: string;
  sales: { revenueCents: number; orders: number; cancelled: number; channels: BriefingChannel[]; lastWeek: { revenueCents: number; orders: number } };
  open: { orders: number; unpaid: number; paymentAlerts: number };
  haccp: { devices: number; openDay: boolean; missing: Array<{ round: 'opening' | 'closing'; devices: number }>; outOfLimit: number; outOfLimitPlaces: string[] };
  documents: { received: number; letters: number; toReview: number; sendFailed: number };
  staff: { formsOpen: number; formsToCheck: number; hours: number | null };
  zReport: { stored: boolean; errorCode: string | null } | null;
};
export type BriefingTone = 'ok' | 'info' | 'warn' | 'danger';
// One line of the briefing: what happened, a detail, and the admin page where the person acts (never an action).
export type BriefingItem = { id: string; tone: BriefingTone; title: string; detail?: string; view?: View };
export type BriefingSettings = {
  available: boolean; startPage: 'admin' | 'chef'; briefingEmail: boolean; sendHour: number;
  lastRun: { runDate: string | null; checkedAt: string; sent: number | null; errorCode: string | null; retrying: boolean } | null;
};

export const CHEF_VIEW: View = 'chef';
export const CHEF_LABEL = 'Chef-Chat';
export const BRIEFING_TITLE = 'Chef-Briefing';
export const SEND_HOURS: readonly number[] = [5, 6, 7, 8, 9, 10, 11];
export const DEFAULT_SEND_HOUR = 7;
// The address bar parameter of a link from the e-mail into the admin (?ansicht=haccp).
export const VIEW_PARAM = 'ansicht';
export const BRIEFING_FOOTER = 'Usta meldet nur und schlägt vor. Geändert wird nichts ohne dich.';
export const BRIEFING_PRIVACY = 'Nur Zahlen, keine Namen oder Kontaktdaten von Gästen und Mitarbeitern.';

const CHANNEL_LABELS: Record<string, string> = { online: 'Online', counter: 'Theke', phone: 'Telefon', kiosk: 'Kiosk' };
const ROUND_LABELS: Record<string, string> = { opening: 'Öffnung', closing: 'Schluss' };
const WEEKDAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const DAY = /^\d{4}-\d{2}-\d{2}$/;

const count = (v: unknown) => (Number.isSafeInteger(v) && (v as number) >= 0 ? v as number : 0);
const cents = (v: unknown) => (Number.isSafeInteger(v) ? v as number : 0);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export const euro = (value: number) => `${(value / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
export const channelLabel = (channel: string) => CHANNEL_LABELS[channel] ?? channel;

// "Dienstag, 24.11." of a day "2026-11-24" (a calendar day: no time zone involved).
export function dayLabel(day: string): string {
  if (!DAY.test(day)) return day;
  const weekday = WEEKDAYS[new Date(`${day}T12:00:00Z`).getUTCDay()];
  return `${weekday}, ${day.slice(8, 10)}.${day.slice(5, 7)}.`;
}

// The change against the same weekday a week earlier, in whole percent; null without revenue a week earlier.
export function weekChange(now: number, before: number): number | null {
  if (before <= 0) return null;
  return Math.round(((now - before) / before) * 100);
}
const percent = (value: number) => `${value > 0 ? '+' : value < 0 ? '−' : '±'}${Math.abs(value)} %`;

// The database's answer, checked: anything malformed is left out or zero, so a changed answer never breaks the page or
// the e-mail. null when it is no briefing at all.
export function parseBriefing(data: unknown): BriefingFacts | null {
  const d = obj(data);
  if (typeof d.day !== 'string' || !DAY.test(d.day)) return null;
  const sales = obj(d.sales), lastWeek = obj(sales.lastWeek), open = obj(d.open), haccp = obj(d.haccp), docs = obj(d.documents), staff = obj(d.staff);
  const z = d.zReport && typeof d.zReport === 'object' ? obj(d.zReport) : null;
  return {
    tenantName: typeof d.tenantName === 'string' ? d.tenantName : '', day: d.day,
    generatedAt: typeof d.generatedAt === 'string' ? d.generatedAt : undefined,
    sales: {
      revenueCents: cents(sales.revenueCents), orders: count(sales.orders), cancelled: count(sales.cancelled),
      channels: (Array.isArray(sales.channels) ? sales.channels : []).map(obj).filter(c => typeof c.channel === 'string')
        .map(c => ({ channel: c.channel as string, orders: count(c.orders), revenueCents: cents(c.revenueCents) })),
      lastWeek: { revenueCents: cents(lastWeek.revenueCents), orders: count(lastWeek.orders) },
    },
    open: { orders: count(open.orders), unpaid: count(open.unpaid), paymentAlerts: count(open.paymentAlerts) },
    haccp: {
      devices: count(haccp.devices), openDay: haccp.openDay === true,
      missing: (Array.isArray(haccp.missing) ? haccp.missing : []).map(obj)
        .filter(m => m.round === 'opening' || m.round === 'closing').map(m => ({ round: m.round as 'opening' | 'closing', devices: count(m.devices) }))
        .filter(m => m.devices > 0),
      outOfLimit: count(haccp.outOfLimit),
      outOfLimitPlaces: (Array.isArray(haccp.outOfLimitPlaces) ? haccp.outOfLimitPlaces : []).filter((p): p is string => typeof p === 'string'),
    },
    documents: { received: count(docs.received), letters: count(docs.letters), toReview: count(docs.toReview), sendFailed: count(docs.sendFailed) },
    staff: { formsOpen: count(staff.formsOpen), formsToCheck: count(staff.formsToCheck), hours: typeof staff.hours === 'number' && staff.hours >= 0 ? staff.hours : null },
    zReport: z ? { stored: z.stored === true, errorCode: typeof z.errorCode === 'string' ? z.errorCode : null } : null,
  };
}

export function parseBriefingSettings(data: unknown): BriefingSettings {
  const d = obj(data);
  const run = d.lastRun && typeof d.lastRun === 'object' ? obj(d.lastRun) : null;
  const hour = Number.isSafeInteger(d.sendHour) && SEND_HOURS.includes(d.sendHour as number) ? d.sendHour as number : DEFAULT_SEND_HOUR;
  return {
    available: d.available === true, startPage: d.available === true && d.startPage === 'chef' ? 'chef' : 'admin',
    briefingEmail: d.available === true && d.briefingEmail === true, sendHour: hour,
    lastRun: run && typeof run.checkedAt === 'string' ? { runDate: typeof run.runDate === 'string' ? run.runDate : null, checkedAt: run.checkedAt,
      sent: Number.isSafeInteger(run.sent) ? run.sent as number : null, errorCode: typeof run.errorCode === 'string' ? run.errorCode : null,
      retrying: run.retrying === true } : null,
  };
}

// The lines of the briefing, most important first within each topic: sales, what was left open, temperatures, Belege,
// Personal, Z-Bericht. A quiet day ends with one "nothing else" line.
export function briefingItems(f: BriefingFacts): BriefingItem[] {
  const items: BriefingItem[] = [];
  const s = f.sales;
  const change = weekChange(s.revenueCents, s.lastWeek.revenueCents);
  const channels = s.channels.map(c => `${channelLabel(c.channel)} ${euro(c.revenueCents)} (${c.orders})`).join(' · ');
  const compare = s.lastWeek.revenueCents > 0 ? `Vorwoche ${euro(s.lastWeek.revenueCents)}${change === null ? '' : ` (${percent(change)})`}` : '';
  items.push({
    id: 'sales', tone: 'info', view: 'statistics',
    title: s.orders ? `Umsatz: ${euro(s.revenueCents)} aus ${plural(s.orders, 'Bestellung', 'Bestellungen')}` : 'Kein Umsatz, keine Bestellung',
    detail: [channels, compare, s.cancelled ? `${s.cancelled} storniert` : ''].filter(Boolean).join(' · ') || undefined,
  });

  if (f.open.paymentAlerts) items.push({ id: 'payment-alerts', tone: 'danger', view: 'orders',
    title: `${plural(f.open.paymentAlerts, 'Zahlungshinweis', 'Zahlungshinweise')} offen`, detail: 'Zahlung kam zu spät oder auf eine stornierte Bestellung. Bitte entscheiden.' });
  if (f.open.orders) items.push({ id: 'open-orders', tone: 'warn', view: 'orders',
    title: `${plural(f.open.orders, 'Bestellung', 'Bestellungen')} nicht abgeschlossen`,
    detail: f.open.unpaid ? `davon ${f.open.unpaid} noch nicht bezahlt` : 'Bitte abschließen oder stornieren.' });

  const h = f.haccp;
  for (const m of h.missing) items.push({ id: `haccp-${m.round}`, tone: 'danger', view: 'haccp',
    title: `Temperaturen: ${ROUND_LABELS[m.round]}-Runde fehlt bei ${plural(m.devices, 'Kühlgerät', 'Kühlgeräten')}`, detail: 'Nur tatsächlich gemessene Werte nachtragen.' });
  if (h.outOfLimit) items.push({ id: 'haccp-limit', tone: 'warn', view: 'haccp',
    title: `${plural(h.outOfLimit, 'Wert', 'Werte')} außerhalb des Grenzwerts`, detail: h.outOfLimitPlaces.length ? `${h.outOfLimitPlaces.join(', ')} · mit Maßnahme erfasst` : 'mit Maßnahme erfasst' });
  if (h.openDay && h.devices && !h.missing.length && !h.outOfLimit) items.push({ id: 'haccp-ok', tone: 'ok', view: 'haccp', title: 'Temperaturen vollständig und im Grenzwert' });

  const d = f.documents;
  if (d.sendFailed) items.push({ id: 'documents-failed', tone: 'danger', view: 'documents',
    title: `${plural(d.sendFailed, 'Beleg', 'Belege')} nicht an die Buchhaltung gesendet`, detail: 'Bitte unter Belege erneut senden.' });
  if (d.received) items.push({ id: 'documents-new', tone: 'info', view: 'documents',
    title: `${plural(d.received, 'neues Dokument', 'neue Dokumente')} eingegangen`, detail: d.letters ? `davon ${plural(d.letters, 'Brief', 'Briefe')}` : undefined });
  if (d.toReview) items.push({ id: 'documents-review', tone: 'warn', view: 'documents', title: `${plural(d.toReview, 'Beleg wartet', 'Belege warten')} auf Prüfung` });

  const st = f.staff;
  if (st.hours !== null) items.push({ id: 'staff-hours', tone: 'info', view: 'staff', title: `${st.hours.toLocaleString('de-DE', { maximumFractionDigits: 1 })} Arbeitsstunden erfasst` });
  if (st.formsToCheck) items.push({ id: 'staff-check', tone: 'warn', view: 'staff', title: `${plural(st.formsToCheck, 'Personalbogen', 'Personalbögen')} zu prüfen` });
  if (st.formsOpen) items.push({ id: 'staff-open', tone: 'info', view: 'staff', title: `${plural(st.formsOpen, 'Personalbogen', 'Personalbögen')} noch nicht ausgefüllt` });

  if (f.zReport) items.push(f.zReport.stored
    ? { id: 'z-report', tone: 'ok', view: 'documents', title: 'Z-Bericht abgelegt' }
    : { id: 'z-report', tone: 'warn', view: 'documents', title: 'Z-Bericht fehlt', detail: 'Bitte den Tagesabschluss in HelloCash prüfen.' });

  if (!items.some(i => i.tone === 'warn' || i.tone === 'danger')) items.push({ id: 'quiet', tone: 'ok', title: 'Sonst nichts Auffälliges' });
  return items;
}

// How many lines need a person (warn or danger).
export const attentionCount = (items: readonly BriefingItem[]) => items.filter(i => i.tone === 'warn' || i.tone === 'danger').length;

// The opening line of the chat message and the e-mail.
export function briefingHeadline(f: BriefingFacts): string {
  const open = attentionCount(briefingItems(f));
  return `Guten Morgen! So lief ${dayLabel(f.day)}${open ? ` – ${plural(open, 'Punkt braucht', 'Punkte brauchen')} dich` : ' – alles im grünen Bereich'}.`;
}

// A link from the e-mail into one page of the admin (the admin opens it after the sign-in; only a page the person's role
// may see, otherwise the role's start page). Without an admin address there are no links.
export function briefingLink(adminUrl: string | null | undefined, view?: View): string | null {
  if (!adminUrl) return null;
  let url: URL;
  try { url = new URL(adminUrl); } catch { return null; }
  if (url.protocol !== 'https:' && url.hostname !== 'localhost') return null;
  url.pathname = '/'; url.search = ''; url.hash = '';
  if (view) url.searchParams.set(VIEW_PARAM, view);
  return url.toString();
}

// The page a link from the e-mail asks for (?ansicht=…), or null; the admin checks it against the person's role.
export function viewFromSearch(search: string, isView: (value: unknown) => value is View): View | null {
  let value: string | null = null;
  try { value = new URLSearchParams(search).get(VIEW_PARAM); } catch { return null; }
  return isView(value) ? value : null;
}

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const TONE_COLORS: Record<BriefingTone, string> = { ok: '#1f7a4d', info: '#3b4b5c', warn: '#9a5b00', danger: '#b42318' };
const TONE_MARKS: Record<BriefingTone, string> = { ok: '✓', info: '•', warn: '!', danger: '!!' };

// The morning e-mail: subject, plain text and HTML. Only what briefingItems shows; links into the admin when its address
// is known. The sender and the recipients are the Worker's business.
export function briefingEmail(f: BriefingFacts, adminUrl?: string | null): { subject: string; text: string; html: string } {
  const items = briefingItems(f);
  const open = attentionCount(items);
  const name = f.tenantName.replace(/[\r\n]+/g, ' ').trim() || 'dein Betrieb';
  const subject = `${BRIEFING_TITLE} ${name}: ${dayLabel(f.day)} · ${euro(f.sales.revenueCents)}${open ? ` · ${plural(open, 'Punkt', 'Punkte')} offen` : ''}`;
  const chat = briefingLink(adminUrl, CHEF_VIEW);
  const settings = briefingLink(adminUrl, CHEF_VIEW);
  const text = [
    briefingHeadline(f), '',
    ...items.map(i => {
      const link = i.view ? briefingLink(adminUrl, i.view) : null;
      return `${TONE_MARKS[i.tone]} ${i.title}${i.detail ? `\n  ${i.detail}` : ''}${link ? `\n  ${link}` : ''}`;
    }),
    '', chat ? `Im Chef-Chat weiterfragen: ${chat}` : 'Im Chef-Chat des Admins weiterfragen.',
    '', `${BRIEFING_FOOTER} ${BRIEFING_PRIVACY}`,
    settings ? `Briefing abbestellen oder Uhrzeit ändern: ${settings}` : 'Briefing abbestellen oder Uhrzeit ändern: Admin → Chef-Chat → Einstellungen.',
  ].join('\n');
  const rows = items.map(i => {
    const link = i.view ? briefingLink(adminUrl, i.view) : null;
    const title = link ? `<a href="${escapeHtml(link)}" style="color:#1d2939;text-decoration:none">${escapeHtml(i.title)}</a>` : escapeHtml(i.title);
    return `<tr><td style="width:28px;vertical-align:top;padding:10px 0;color:${TONE_COLORS[i.tone]};font-weight:700">${TONE_MARKS[i.tone]}</td>`
      + `<td style="padding:10px 0;border-bottom:1px solid #eaecf0"><div style="font-weight:600;color:#1d2939">${title}</div>`
      + `${i.detail ? `<div style="color:#667085;font-size:14px;margin-top:2px">${escapeHtml(i.detail)}</div>` : ''}</td></tr>`;
  }).join('');
  const html = '<!doctype html><html lang="de"><body style="margin:0;background:#f6f5f1;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">'
    + '<div style="max-width:560px;margin:0 auto;padding:24px 16px">'
    + `<div style="font-size:13px;color:#667085;letter-spacing:.04em;text-transform:uppercase">${escapeHtml(BRIEFING_TITLE)} · ${escapeHtml(name)}</div>`
    + `<h1 style="font-size:20px;line-height:1.35;color:#1d2939;margin:8px 0 16px">${escapeHtml(briefingHeadline(f))}</h1>`
    + `<div style="background:#fff;border-radius:12px;padding:8px 20px;border:1px solid #eaecf0"><table role="presentation" style="width:100%;border-collapse:collapse">${rows}</table></div>`
    + (chat ? `<p style="margin:20px 0"><a href="${escapeHtml(chat)}" style="display:inline-block;background:#1d2939;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none;font-weight:600">Im Chef-Chat weiterfragen</a></p>` : '')
    + `<p style="color:#667085;font-size:13px;line-height:1.5">${escapeHtml(BRIEFING_FOOTER)} ${escapeHtml(BRIEFING_PRIVACY)}<br>`
    + (settings ? `<a href="${escapeHtml(settings)}" style="color:#667085">Briefing abbestellen oder Uhrzeit ändern</a>` : 'Briefing abbestellen oder Uhrzeit ändern: Admin → Chef-Chat → Einstellungen.')
    + '</p></div></body></html>';
  return { subject, text, html };
}

// What to check when the morning run failed for good.
const RUN_ERROR_HINTS: Record<string, string> = {
  exception: 'Beim Erstellen ist ein Fehler aufgetreten. Bitte den Support informieren.',
  recipient_invalid: 'Bitte die E-Mail-Adresse der Anmeldung prüfen.',
  facts_invalid: 'Die Zahlen des Tages konnten nicht gelesen werden. Bitte den Support informieren.',
  resend_401: 'Bitte den Zugang zum E-Mail-Dienst (Resend) prüfen.',
  resend_403: 'Bitte die Absender-Domain beim E-Mail-Dienst (Resend) prüfen.',
  resend_422: 'Bitte Absender-Adresse und Absender-Domain beim E-Mail-Dienst (Resend) prüfen.',
};

// The codes the admin Worker gives the day back for (mail service busy or not reachable).
export const briefingRetryable = (code: string) => /^(resend_unreachable|resend_429|resend_5\d\d|exception)$/.test(code);

// The outcome of the morning run in the person's words (Chef-Chat → Einstellungen). A retry is promised only while the
// database says the day was given back and is taken again before noon (lastRun.retrying).
export function lastRunText(run: BriefingSettings['lastRun']): string | null {
  if (!run) return null;
  const when = run.runDate && DAY.test(run.runDate) ? dayLabel(run.runDate) : 'Zuletzt';
  const sent = plural(run.sent ?? 0, 'Person', 'Personen');
  if (!run.errorCode) return `${when}: an ${sent} gesendet.`;
  const head = `${when}: ${run.sent ? `nur an ${sent}` : 'nicht'} gesendet (${run.errorCode}).`;
  if (run.retrying) return `${head} Es wird bis 12 Uhr erneut versucht.`;
  const hint = RUN_ERROR_HINTS[run.errorCode] ?? (briefingRetryable(run.errorCode)
    ? 'Der E-Mail-Dienst war bis 12 Uhr nicht erreichbar.' : 'Bitte Absender-Domain und Einstellungen des E-Mail-Dienstes (Resend) prüfen.');
  return `${head} ${hint} Das nächste Briefing kommt morgen früh.`;
}
