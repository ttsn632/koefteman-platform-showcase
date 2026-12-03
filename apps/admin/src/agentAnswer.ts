import { canConfirmPayments, viewsForRole, type Role } from './roleModel';
import type { ButtonVariant } from './ui/Button';

// Usta's answer format, the one place for it (owner 03.11.2026: "warum kommen die antworten vom agenten im fließtext
// und nicht so dass es leserlich ist?" and "wir können mit der zeit den style immer optimieren nimm es auf"). The model
// writes a small Markdown dialect (packages/agents/src/answerFormat.ts tells it which); this module turns the text into
// blocks, ui/AgentAnswer.tsx renders them and ui/agent-answer.css styles them. To change how answers look, change
// those three files; nothing else draws an answer.
//   "## Bestellung 34646"            a heading; every heading starts a section (sections are divided by a line)
//   "Art: Abholung" (two or more)   key/value rows (label left, value right)
//   "> Barzahlung nicht bestätigt"  the note box: the most important point
//   "- **3** in Zubereitung"        a list
//   "| Nr | Status | Summe |"       a small table (first row the head, at most 5 columns and 20 rows)
//   any other line                   text, line breaks kept
// Inline only **bold** and source references [1]. Everything is plain text in the end: React renders strings, never
// HTML. Links lose their target ("[x](url)" → "x"), images and HTML tags are dropped, nothing becomes clickable.

export type InlinePart = { kind: 'text' | 'bold'; text: string } | { kind: 'cite'; n: number };
export type AnswerBlock =
  | { kind: 'rows'; rows: Array<{ label: string; value: string }> }
  | { kind: 'note'; lines: string[] }
  | { kind: 'list'; items: string[] }
  | { kind: 'table'; head: string[]; rows: string[][] }
  | { kind: 'text'; lines: string[] };
export type AnswerSection = { heading?: string; blocks: AnswerBlock[] };

export const MAX_ANSWER_LINES = 200;
export const MAX_LINE_LENGTH = 600;
export const MAX_TABLE_COLUMNS = 5;
export const MAX_TABLE_ROWS = 20;

// One line without anything that could become markup: images and HTML (tags, comments) dropped, links reduced to their
// text, autolinks to their address as text, code ticks removed; whitespace collapsed.
export function sanitizeLine(line: string): string {
  return line
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/!\[[^\]]*\]\((?:[^()]|\([^()]*\))*\)/g, '')
    .replace(/\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/<((?:https?|mailto|ftp|javascript|data):[^>\s]*)>/gi, '$1')
    .replace(/<\/?[A-Za-z][^>]*>/g, '')
    .replace(/`+/g, '')
    .replace(/[\t ]+/g, ' ')
    .trim()
    .slice(0, MAX_LINE_LENGTH);
}

// **bold** as in CommonMark: the opening ** is not part of a longer run of stars and touches the text after it, the
// closing one touches the text before it. So the unkenntliche values of the Vorführ-Modus stay as they are ("M***",
// "+49 *** ** 12", docs/VORFUEHRMODUS.md) and never turn the rest of the line bold. Unpaired ** stay as they are.
const BOLD = /(?<!\*)\*\*(?=[^\s*])([^*]+?)(?<=[^\s*])\*\*(?!\*)/g;
const stripBold = (text: string) => text.replace(BOLD, '$1');

// **bold** and [n] (a source reference); everything else is text.
export function inlineParts(text: string): InlinePart[] {
  const parts: InlinePart[] = [];
  for (const m of text.split(/((?<!\*)\*\*(?=[^\s*])[^*]+?(?<=[^\s*])\*\*(?!\*)|\[\d{1,2}\])/g)) {
    if (!m) continue;
    if (/^\*\*[^*]+\*\*$/.test(m)) parts.push({ kind: 'bold', text: m.slice(2, -2) });
    else if (/^\[\d{1,2}\]$/.test(m)) parts.push({ kind: 'cite', n: Number(m.slice(1, -1)) });
    else parts.push({ kind: 'text', text: m });
  }
  return parts;
}

// The text as it reads without markup (the copy button).
export function answerPlainText(text: string): string {
  return text.split('\n').map(l => stripBold(sanitizeLine(l).replace(/^#{1,6}\s+/, '').replace(/^>\s?/, ''))).join('\n').trim();
}

type Line =
  | { kind: 'blank' } | { kind: 'rule' }
  | { kind: 'heading'; text: string } | { kind: 'note'; text: string } | { kind: 'text'; text: string }
  | { kind: 'item'; text: string }
  | { kind: 'kv'; label: string; value: string; text: string }
  | { kind: 'cells'; cells: string[] | null };

const HEADING = /^#{1,6}\s+(.+)$/;
const RULE = /^(?:-{3,}|\*{3,}|_{3,})$/;
const NOTE = /^>\s?(.*)$/;
const BULLET = /^[-*•]\s+(.+)$/;
// "Art: Abholung", "**Zahlung:** offen", "**Beleg**: keiner": a label of one to three words, starting with a capital or
// a digit, up to 24 characters.
const KEY_VALUE = /^(?:\*\*)?([\p{Lu}\p{N}][\p{L}\p{N}./()\-]*(?: [\p{L}\p{N}./()\-]+){0,2})(?::\*\*|\*\*:|:)\s+(.+)$/u;
const TABLE_SEPARATOR = /^\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?$/;

function classify(raw: string): Line {
  const line = sanitizeLine(raw);
  if (!line) return { kind: 'blank' };
  if (RULE.test(line)) return { kind: 'rule' };
  let m = HEADING.exec(line);
  if (m) return { kind: 'heading', text: stripBold(m[1]).trim() };
  m = NOTE.exec(line);
  if (m) return { kind: 'note', text: m[1].trim() };
  if (line.startsWith('|') && line.endsWith('|') && line.length > 2) {
    if (TABLE_SEPARATOR.test(line)) return { kind: 'cells', cells: null };
    return { kind: 'cells', cells: line.slice(1, -1).split('|').map(c => c.trim()) };
  }
  m = BULLET.exec(line);
  if (m) return { kind: 'item', text: m[1] };
  m = KEY_VALUE.exec(line);
  if (m && m[1].length <= 24) return { kind: 'kv', label: m[1].replace(/\*\*/g, ''), value: m[2].replace(/^\*\*(?=[^*]*$)/, ''), text: line };
  return { kind: 'text', text: line };
}

// The answer as sections of blocks. Rows need at least two "Label: Wert" lines in a row; a single one is text.
export function parseAgentAnswer(text: string): AnswerSection[] {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n').slice(0, MAX_ANSWER_LINES).map(classify);
  const sections: AnswerSection[] = [];
  let section: AnswerSection = { blocks: [] };
  const close = () => { if (section.heading || section.blocks.length) sections.push(section); };
  const last = () => section.blocks[section.blocks.length - 1];
  // A blank line ends a paragraph of text.
  let gap = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.kind === 'blank') { gap = true; continue; }
    const afterGap = gap;
    gap = false;
    if (line.kind === 'heading') { close(); section = { heading: line.text, blocks: [] }; continue; }
    if (line.kind === 'rule') { close(); section = { blocks: [] }; continue; }
    const b = last();
    if (line.kind === 'kv') {
      let j = i;
      while (j < lines.length && lines[j].kind === 'kv') j++;
      if (j - i >= 2) {
        const run = lines.slice(i, j) as Array<Extract<Line, { kind: 'kv' }>>;
        section.blocks.push({ kind: 'rows', rows: run.map(r => ({ label: r.label, value: r.value })) });
        i = j - 1;
        continue;
      }
    }
    if (line.kind === 'note') {
      if (!line.text) continue;
      if (b?.kind === 'note' && !afterGap) b.lines.push(line.text); else section.blocks.push({ kind: 'note', lines: [line.text] });
    } else if (line.kind === 'item') {
      if (b?.kind === 'list') b.items.push(line.text);
      else section.blocks.push({ kind: 'list', items: [line.text] });
    } else if (line.kind === 'cells') {
      if (!line.cells) continue;
      const cells = line.cells.slice(0, MAX_TABLE_COLUMNS);
      if (b?.kind === 'table' && !afterGap) { if (b.rows.length < MAX_TABLE_ROWS) b.rows.push(b.head.map((_, k) => cells[k] ?? '')); }
      else section.blocks.push({ kind: 'table', head: cells, rows: [] });
    } else if (b?.kind === 'text' && !afterGap) b.lines.push(line.text);
    else section.blocks.push({ kind: 'text', lines: [line.text] });
  }
  close();
  // A table without rows (a lone "| … |" line) is shown as text.
  for (const s of sections) s.blocks = s.blocks.map(b => b.kind === 'table' && !b.rows.length ? { kind: 'text' as const, lines: [b.head.join(' · ')] } : b);
  return sections;
}

// ---------------------------------------------------------------------------------------------
// The buttons under an answer: an allow-list of actions that already exist in the admin
// ---------------------------------------------------------------------------------------------
// The Worker checks what the model proposes against the orders it read (packages/agents/src/kitchen.ts actionsFrom);
// here the actions are checked again (shape) and against the person's role. None of them changes anything on the click
// itself: "Bestellung öffnen" opens the order, "Barzahlung bestätigen …" opens it at the existing button that confirms
// the payment (canConfirmPayments, the guarded update of Bestellungen), "… zeigen" opens Bestellungen with that filter.
export type OrdersFilter = 'open' | 'new' | 'work' | 'ready';
export type AgentAction =
  | { kind: 'open_order'; orderId: string; orderNumber: number }
  | { kind: 'confirm_payment'; orderId: string; orderNumber: number; paymentMethod: 'cash' | 'card' }
  | { kind: 'show_orders'; filter: OrdersFilter };
export const MAX_AGENT_ACTIONS = 3;
const FILTERS: readonly OrdersFilter[] = ['open', 'new', 'work', 'ready'];
const FILTER_LABELS: Record<OrdersFilter, string> = { open: 'Offene zeigen', new: 'Neue zeigen', work: 'In Zubereitung zeigen', ready: 'Fertige zeigen' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const orderNumber = (v: unknown) => Number.isSafeInteger(v) && (v as number) > 0 ? v as number : null;

// One action of the Worker's answer (or of a saved chat) on the allow-list, else null.
export function parseAgentAction(raw: unknown): AgentAction | null {
  const a = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
  if (!a) return null;
  if (a.kind === 'show_orders') return FILTERS.includes(a.filter as OrdersFilter) ? { kind: 'show_orders', filter: a.filter as OrdersFilter } : null;
  const n = orderNumber(a.orderNumber);
  if (typeof a.orderId !== 'string' || !UUID.test(a.orderId) || n === null) return null;
  if (a.kind === 'open_order') return { kind: 'open_order', orderId: a.orderId, orderNumber: n };
  if (a.kind === 'confirm_payment' && (a.paymentMethod === 'cash' || a.paymentMethod === 'card')) {
    return { kind: 'confirm_payment', orderId: a.orderId, orderNumber: n, paymentMethod: a.paymentMethod };
  }
  return null;
}

// Whether the person's role may do it: every action needs Bestellungen; confirming a payment the payment roles.
export function actionAllowed(action: AgentAction, role: Role | null | undefined): boolean {
  if (!viewsForRole(role).includes('orders')) return false;
  return action.kind !== 'confirm_payment' || canConfirmPayments(role);
}

// The actions of an answer: on the allow-list, allowed for the role, each once, at most MAX_AGENT_ACTIONS.
export function agentActions(raw: unknown, role: Role | null | undefined): AgentAction[] {
  const out: AgentAction[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    const a = parseAgentAction(item);
    if (!a || !actionAllowed(a, role) || out.some(o => actionKey(o) === actionKey(a))) continue;
    out.push(a);
    if (out.length === MAX_AGENT_ACTIONS) break;
  }
  return out;
}

export const actionKey = (a: AgentAction) => a.kind === 'show_orders' ? `show:${a.filter}` : `${a.kind}:${a.orderId}`;
export function actionLabel(a: AgentAction): string {
  if (a.kind === 'show_orders') return FILTER_LABELS[a.filter];
  if (a.kind === 'open_order') return `Nr. ${a.orderNumber} öffnen`;
  return a.paymentMethod === 'cash' ? 'Barzahlung bestätigen …' : 'Kartenzahlung bestätigen …';
}
// The admin's buttons: the first action is the main one (primary), a list filter is quiet (ghost), the rest secondary.
export function actionVariant(a: AgentAction, index: number): ButtonVariant {
  if (index === 0) return 'primary';
  return a.kind === 'show_orders' ? 'ghost' : 'secondary';
}
