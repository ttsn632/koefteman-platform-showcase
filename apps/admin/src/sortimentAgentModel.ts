import type { AgentMessage, Approval, ApprovalRow, DescriptionChoice, DraftItemState, DraftOpenPrice } from './agentModel';
import type { View } from './roleModel';
import type { ChatTurn } from './kitchenAgentModel';

// Usta in Sortiment (docs/USTA_SORTIMENT.md): the pure part of the panel there. Live only for owners and admins when the
// admin Worker says so (/api/agent/sortiment/status: the platform's model switch, the restaurant's switch and the release
// of the role for Sortiment). Questions go to /api/agent/sortiment/chat; every proposal Usta makes comes back stored
// (agent_proposals) and becomes a card with "Annehmen", "Ablehnen" and "Darüber chatten". "Annehmen" runs
// accept_agent_proposal_v1 under the person's own login (the same table writes and triggers as the manual editor,
// audited with source ai); "Ablehnen" reject_agent_proposal_v1; "Darüber chatten" puts the card's title into the
// composer. Several proposals of one answer also get "Alle annehmen" (categories first) and "Alle ablehnen".
// Categories (migration 202611030901): rename, order, archive (inactive) and delete; a delete of a category with
// products asks on its card what happens to them (move to another category or archive) before "Annehmen".
// S3: the attach button sends the menu as a photo, PDF or Word file (.docx, read as text by the Worker; with what is in
// the composer as a note) to /api/agent/sortiment/import; the answer is the same draft as a menu pasted as text.
// A menu with purchase prices (EK) gets prices from the tenant's formula, each row with its calculation line; a
// product without price and EK stays in the draft as "Preis offen" (not stored, asked for above the table). EKs are
// gross or net (packages/agents/src/costBasis.ts, owner's word of 04.11.2026): a gross EK is stored net and the card
// shows both ("EK brutto / netto"); when the menu does not say which, Usta asks once and the answer counts for the rest
// of the chat (sortimentCostBasis).
// A changed purchase price (migration 202611032401, owner's word of 04.11.2026): the database checks the price against
// the formula whenever the EK is set or changed (product form, import) and files one open proposal "EK von X auf Y →
// neuer Preis Z (bisher W)" (payload.costChange). The chat loads such proposals when Usta in Sortiment is live, also when
// the chat was not open at the change, and after the product form saved (COST_PROPOSALS_CHECK); a card whose proposal
// was replaced or decided elsewhere closes. Accepted and rejected like every proposal.
// Allergens from the restaurant's list (migration 202611031501): a card per product with the letters before → after,
// the line of the list it comes from and the note that the supplier's specifications are binding; an uncertain part in
// brackets is decided on the card (it counts or not) before "Annehmen", and "Alle annehmen" leaves such cards waiting.

export const SORTIMENT_AGENT_VIEWS: readonly View[] = ['products'];
export const SORTIMENT_AGENT_STATUS = 'Bereit · Sortiment';
export const SORTIMENT_AGENT_FOOTER = 'Nur Sortimentsdaten, keine Gästedaten · Allergene nur aus deiner Liste · Ausgeführt erst nach deinem Klick';
export const SORTIMENT_AGENT_PLACEHOLDER = 'z. B. „Lege die Kategorie Getränke mit Ayran für 2,50 € an“, füge deine neue Speisekarte als Text ein (Verkaufspreise oder Einkaufspreise, brutto oder netto) oder hänge sie mit 📎 als Foto, PDF oder Word-Datei an';
export const SORTIMENT_AGENT_PROMPTS = ['Welche Produkte haben keine Allergenangaben?', 'Archiviere alle Produkte, die nicht im Shop sind'];
export const SORTIMENT_AGENT_EMPTY = 'Sag mir, welche Kategorien und Produkte du anlegen oder ändern willst (Name, Preis, Kategorie), oder gib mir deine ganze Speisekarte, als Text oder mit 📎 als Foto, PDF oder Word-Datei (schreib dazu, ob es die komplette neue Karte ist). Mit Einkaufspreisen (EK) rechne ich die Preise nach deiner Preisformel. Ich baue daraus einen Entwurf, den du je Kategorie oder ganz annimmst. Ausgeführt wird erst mit deinem Klick. Allergene erfasse ich nur aus deiner Allergenliste (z. B. „Köfte Classic: A, C, I, J“); Zusatzstoffe trägst du im Produkt selbst ein.';
export const SORTIMENT_AGENT_BUSY = 'Usta liest das Sortiment …';
export const SORTIMENT_IMPORT_BUSY = 'Usta liest deine Speisekarte … (das dauert bis zu vier Minuten)';
// The menu as a file (S3): what the picker offers; the Worker decides the type by the bytes (HEIC and a legacy .doc are
// refused there with a hint) and takes at most 10 MB; a larger photo is scaled down first (documentImage.ts).
export const MENU_FILE_ACCEPT = 'image/jpeg,image/png,image/webp,application/pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document';
export const MENU_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const MENU_FILE_TOO_LARGE = 'Die Datei ist größer als 10 MB. Bitte die Karte in Teilen schicken.';
export const MENU_FILE_ATTACH = 'Speisekarte als Foto, PDF oder Word-Datei anhängen';
// The person's message in the chat for a sent file: its name and the note.
export function menuFileMessage(fileName: string, note: string): string {
  const name = fileName.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 120) || 'Speisekarte';
  return note.trim() ? `📎 ${name}\n${note.trim()}` : `📎 ${name}`;
}
// The event the catalog listens to after an accepted proposal (ProductCatalog.tsx reloads).
export const CATALOG_CHANGED = 'koefteman:catalog-changed';
// The event the product form sends after a save, so the chat loads the EK proposals the save filed (useKitchenAgent.ts).
export const COST_PROPOSALS_CHECK = 'koefteman:cost-proposals-check';

export type ProposalKind = 'category.create' | 'product.create' | 'product.update' | 'product.listing' | 'option_group.create' | 'product.archive'
  | 'category.rename' | 'category.reorder' | 'category.archive' | 'category.delete' | 'product.allergens' | 'product.coming_soon';
export type AgentProposal = {
  id: string; kind: ProposalKind; batchId: string; payload: Record<string, unknown>; before: Record<string, unknown> | null;
  // The name of an existing category the proposal names by id; the products an option group is offered at (Worker).
  categoryName?: string; offeredAt?: string[];
  // A price from the formula (packages/agents/src/priceFormula.ts): its calculation line (Worker).
  calculation?: string;
  // The gross EK the person wrote when the proposal's costCents is its net (Worker): the card shows both.
  costGrossCents?: number;
  // category.delete: the other categories its products can move to (Worker), in their order.
  moveTargets?: Array<{ id: string; name: string }>;
  // category.archive: the same batch archives or moves its products first (Worker).
  emptiedByBatch?: boolean;
  // product.update / option_group.create: the price from the EK formula for an existing product of a draft and its
  // size group relative to it (Worker); accepted one by one, never by "Alle annehmen" or "Annehmen" of a section.
  optional?: true;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A product with sizes carries one line per size ("klein: EK … · groß: EK …").
export const MAX_CALCULATION_LENGTH = 1200;
const KINDS: readonly ProposalKind[] = ['category.create', 'product.create', 'product.update', 'product.listing', 'option_group.create', 'product.archive',
  'category.rename', 'category.reorder', 'category.archive', 'category.delete', 'product.allergens', 'product.coming_soon'];
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, max = 500) => typeof v === 'string' ? v.slice(0, max) : '';
const int = (v: unknown) => Number.isSafeInteger(v) ? v as number : null;
export const euro = (cents: number) => `${(cents / 100).toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

// One stored proposal as the Worker returns it (and as the chat keeps it); null when unusable.
export function parseAgentProposal(raw: unknown): AgentProposal | null {
  if (!isObj(raw) || typeof raw.id !== 'string' || !UUID.test(raw.id) || !KINDS.includes(raw.kind as ProposalKind)
    || typeof raw.batchId !== 'string' || !UUID.test(raw.batchId) || !isObj(raw.payload)) return null;
  return {
    id: raw.id, kind: raw.kind as ProposalKind, batchId: raw.batchId, payload: raw.payload, before: isObj(raw.before) ? raw.before : null,
    ...(typeof raw.categoryName === 'string' && raw.categoryName ? { categoryName: str(raw.categoryName, 60) } : {}),
    ...(Array.isArray(raw.offeredAt) ? { offeredAt: raw.offeredAt.filter((n): n is string => typeof n === 'string').slice(0, 50).map(n => str(n, 120)) } : {}),
    ...(typeof raw.calculation === 'string' && raw.calculation.trim() ? { calculation: str(raw.calculation, MAX_CALCULATION_LENGTH) } : {}),
    ...(int(raw.costGrossCents) !== null && (raw.costGrossCents as number) > 0 ? { costGrossCents: raw.costGrossCents as number } : {}),
    ...(Array.isArray(raw.moveTargets) ? { moveTargets: raw.moveTargets.filter(isObj)
      .filter(t => typeof t.id === 'string' && UUID.test(t.id) && typeof t.name === 'string' && !!t.name)
      .slice(0, 200).map(t => ({ id: t.id as string, name: str(t.name, 60) })) } : {}),
    ...(raw.kind === 'category.archive' && raw.emptiedByBatch === true ? { emptiedByBatch: true } : {}),
    ...((raw.kind === 'product.update' || raw.kind === 'option_group.create') && raw.optional === true ? { optional: true } : {}),
  };
}

// "Preise nach Formel übernehmen" (migration 202611031402): one optional proposal with everything the EK formula gives
// for an existing product, its base price and its sizes (gross, each as it will cost), accepted as a whole.
const bundleBase = (p: AgentProposal) => p.kind === 'option_group.create' ? p.payload.basePriceCents
  : (isObj(p.payload.changes) ? p.payload.changes.priceCents : undefined);
const bundleSizes = (p: AgentProposal): string => {
  if (p.kind === 'option_group.create') {
    const base = int(p.payload.basePriceCents) ?? 0;
    return (Array.isArray(p.payload.items) ? p.payload.items as Array<Record<string, unknown>> : []).map(i => `${str(i.name, 120)} ${euro(base + (int(i.priceCents) ?? 0))}`).join(', ');
  }
  const sizes = isObj(p.payload.changes) && isObj(p.payload.changes.sizes) ? p.payload.changes.sizes : {};
  return (Array.isArray(sizes.items) ? sizes.items as Array<Record<string, unknown>> : []).map(i => `${str(i.name, 120)} ${price(i.priceCents)}`).join(', ');
};
// A size group by formula against a base price the table states (the change of the product sets that base).
const statedBase = (p: AgentProposal) => p.kind === 'option_group.create' && p.payload.baseFromFormula !== true;
// The line of an optional price: "Formelpreis aus EK wäre 7,90 €, aktuell 5,90 € – Preis bleibt"; with a stated base:
// "Größen nach Formel, Grundpreis 2,50 € laut Tabelle".
const optionalPriceLine = (p: AgentProposal) => statedBase(p) ? `Größen nach Formel, Grundpreis ${price(bundleBase(p))} laut Tabelle`
  : `Formelpreis aus EK wäre ${price(bundleBase(p))}, aktuell ${price(p.before?.priceCents)} – Preis bleibt`;
const BUNDLE_TITLE = 'Preise nach Formel übernehmen';

// Why a proposal (or its description) was left out: the reasons of the Worker's allow-list and the hints of
// record_agent_proposals_v1.
const CLAIM_NOTE = 'Gesundheits-/Allergenangabe nicht übernommen – bitte selbst eintragen';
const DROP_REASONS: Record<string, string> = {
  claim: CLAIM_NOTE,
  invalid_description: 'Beschreibung nicht übernommen',
  category_exists: 'Kategorie gibt es schon',
  product_exists: 'gibt es schon',
  unknown_category: 'Kategorie unbekannt',
  unknown_product: 'Produkt unbekannt',
  invalid_price: 'Preis ungültig (0,01–1.000 €)',
  invalid_tax: 'MwSt. nur 7 oder 19 %',
  no_change: 'keine Änderung',
  duplicate: 'doppelt',
  limit: 'zu viele Einträge auf einmal – bitte in einer weiteren Nachricht',
  price_not_in_text: 'Preis steht nicht in deinem Text – bitte nennen',
  not_in_text: 'nicht wörtlich aus deinem Text',
  option_group_exists: 'Optionsgruppe gibt es schon',
  product_archived: 'ist archiviert – zuerst wiederherstellen',
  cost_missing: 'keine Kosten erfasst – bitte nenne den Einkaufspreis (EK)',
  cost_not_in_text: 'Einkaufspreis steht nicht in deinem Text – bitte nennen',
  deposit_not_in_text: 'Pfand steht nicht in deinem Text – nicht übernommen',
  invalid_deposit: 'Pfand ungültig (0–100 €)',
  tax_needed: 'MwSt. offen – bitte 7 oder 19 % nennen, dann rechne ich den Preis',
  category_not_empty: 'noch Produkte darin – erst verschieben oder archivieren',
  category_has_children: 'hat Unterkategorien – bitte zuerst diese ändern',
  category_in_use: 'eine Aktion oder Stempelkarte nutzt sie – bitte zuerst dort ändern',
  letters_not_in_line: 'Allergene passen nicht zur Zeile deiner Liste',
  unknown_letter: 'Buchstabe außerhalb von A–N',
  menu_product: 'Menü – Allergene kommen aus den gewählten Produkten',
  invalid_allergen_line: 'Zeile der Allergenliste nicht lesbar',
  invalid_date: 'Datum ungültig oder nicht nach heute',
};

// The hint under the answer: how many proposals were not stored, which and why; descriptions left out; and claim words
// taken out of a description the person wrote (claim_removed, owner's word of 03.11.2026: "nur das Wort weglassen,
// Rest übernehmen, dem Nutzer melden").
export function droppedNotice(raw: unknown): string {
  const items = (Array.isArray(raw) ? raw : []).filter(isObj);
  const list = items.filter(d => d.reason !== 'claim_removed').map(d => {
    // The products that keep a category from being archived, by name.
    const products = (Array.isArray(d.products) ? d.products : []).filter((n): n is string => typeof n === 'string' && !!n).slice(0, 20).map(n => `„${str(n, 120)}“`);
    const why = DROP_REASONS[String(d.reason)] ?? 'nicht übernommen';
    return { item: str(d.item, 120), why: products.length ? `${why} (${products.join(', ')})` : why, field: d.field === 'description' };
  });
  const removed = items.filter(d => d.reason === 'claim_removed').map(d => ({ item: str(d.item, 120),
    why: (Array.isArray(d.removed) ? d.removed : []).filter((w): w is string => typeof w === 'string' && !!w.trim()).slice(0, 5).map(w => `„${str(w, 80)}“`).join(', ') }))
    .filter(d => d.why);
  const line = (d: { item: string; why: string }) => `– ${d.item ? `„${d.item}“: ` : ''}${d.why}`;
  const whole = list.filter(d => !d.field);
  const fields = list.filter(d => d.field);
  return [
    ...(whole.length ? [`${whole.length === 1 ? '1 Vorschlag wurde' : `${whole.length} Vorschläge wurden`} nicht übernommen:`, ...whole.map(line)] : []),
    ...(fields.length ? ['Beschreibung nicht übernommen:', ...fields.map(d => line({ item: d.item, why: d.why === DROP_REASONS.not_in_text ? d.why : CLAIM_NOTE }))] : []),
    ...(removed.length ? [CLAIM_REMOVED_HEAD, ...removed.map(line)] : []),
  ].join('\n');
}
export const CLAIM_REMOVED_HEAD = 'Aus der Beschreibung entfernt (Gesundheits-, Ernährungs- und Allergenangaben trägst du im Produkt selbst ein), der Rest ist übernommen:';

// Rename, order, archive and delete of a category are decided on their own card (a delete with products asks there what
// happens to them), also when they come with a draft; an archive the batch's products have to empty first stays in it.
// Allergens from the list are always a card of their own (before → after, the line, the decision on brackets).
export const ownCard = (p: AgentProposal) => p.kind === 'product.allergens' || (p.kind.startsWith('category.') && p.kind !== 'category.create' && !p.emptiedByBatch);

// "Preis offen" (packages/agents/src/menuDraft.ts OpenPrice): a product of the draft without a usable price.
const OPEN_REASONS: Record<DraftOpenPrice['reason'], string> = {
  price_missing: 'kein Preis und kein EK in deinem Text – bitte nennen',
  price_not_in_text: 'Preis steht nicht in deinem Text – bitte Preis oder EK nennen',
  cost_not_in_text: 'EK steht nicht in deinem Text – bitte nennen',
  tax_needed: 'MwSt. offen – bitte 7 % oder 19 % nennen, dann rechne ich den Preis aus dem EK',
  invalid_price: 'Preis ungültig (0,01–1.000 €) – bitte Preis oder EK nennen',
  cost_basis_needed: 'EK brutto oder netto? – bitte oben beantworten, dann rechne ich den Preis',
};
export const MAX_DRAFT_OPEN = 250;
export function parseOpenPrice(raw: unknown): DraftOpenPrice | null {
  if (!isObj(raw) || typeof raw.name !== 'string' || !raw.name.trim() || typeof raw.reason !== 'string' || !(raw.reason in OPEN_REASONS)) return null;
  const current = int(raw.currentCents);
  return { name: str(raw.name, 120), category: str(raw.category, 60), reason: raw.reason as DraftOpenPrice['reason'],
    ...(current !== null && current >= 0 ? { currentCents: current } : {}),
    ...(typeof raw.taxNote === 'string' && raw.taxNote.trim() ? { taxNote: str(raw.taxNote, 160) } : {}) };
}
export const parseOpenPrices = (raw: unknown): DraftOpenPrice[] =>
  (Array.isArray(raw) ? raw : []).slice(0, MAX_DRAFT_OPEN).map(parseOpenPrice).filter((o): o is DraftOpenPrice => !!o);

// menuText: the text of a Word file as Usta read it (the Worker hands it back with a draft), kept with the draft.
// costBasis: whether the EKs are gross or net as the answer knew it; costBasisAsked: Usta asked it (the menu it asked
// about is kept on the answer, sortimentPinned).
export function parseSortimentChat(data: unknown): { answer: string; proposals: AgentProposal[]; draft: boolean; questions: string[]; open: DraftOpenPrice[]; replies: string[];
  menuText?: string; costBasis?: 'gross' | 'net'; costBasisAsked?: true } | null {
  const d = data as { answer?: unknown; proposals?: unknown; dropped?: unknown; draft?: unknown; questions?: unknown; open?: unknown; replies?: unknown; menuText?: unknown;
    costBasis?: unknown; costBasisAsked?: unknown } | null;
  if (!d || typeof d.answer !== 'string' || !d.answer.trim()) return null;
  const notice = droppedNotice(d.dropped);
  const proposals = (Array.isArray(d.proposals) ? d.proposals : []).map(parseAgentProposal).filter((p): p is AgentProposal => !!p);
  const questions = (Array.isArray(d.questions) ? d.questions : []).filter((q): q is string => typeof q === 'string' && !!q.trim()).slice(0, 12).map(q => str(q, 240));
  // A draft is shown as one table; questions without a draft (e.g. an archive) go under the answer.
  const draft = d.draft === true && proposals.some(p => !ownCard(p));
  const tail = [notice, ...(draft ? [] : questions)].filter(Boolean).join('\n\n');
  // One-click answers ("Ja, Standard-Legende"), sent as the person's next message.
  const replies = (Array.isArray(d.replies) ? d.replies : []).filter((r): r is string => typeof r === 'string' && !!r.trim()).slice(0, 3).map(r => str(r, 60));
  const costBasisAsked = d.costBasisAsked === true;
  const menuText = (draft || costBasisAsked) && typeof d.menuText === 'string' && d.menuText.trim() && d.menuText.length <= MAX_MENU_TEXT ? d.menuText : undefined;
  return { answer: tail ? `${d.answer}\n\n${tail}` : d.answer, proposals, draft, questions: draft ? questions : [], open: draft ? parseOpenPrices(d.open) : [], replies,
    ...(menuText ? { menuText } : {}), ...(d.costBasis === 'gross' || d.costBasis === 'net' ? { costBasis: d.costBasis } : {}),
    ...(costBasisAsked ? { costBasisAsked: true as const } : {}) };
}

// ---------------------------------------------------------------------------------------------
// The menu a draft came from, kept for follow-ups (live watch of 03.11.2026, C3)
// ---------------------------------------------------------------------------------------------
// The chat sends its last turns (kitchenAgentModel.ts chatHistory, 6); after a few follow-ups the pasted menu is no
// longer among them and "nimm auch die Beschreibungen" had nothing to refer to. A draft keeps the text it came from
// (source: the question, or the Word file's text); the latest such menu that is no longer in the turns goes along as
// pinned (packages/agents/src/sortiment.ts), so its table still supplies the rows. A menu is a text of at least 3 lines
// (a table has a header and at least 2 rows; the Worker reads the table itself); "du hast X vergessen" is none.
// The newest menu is pinned; the newest menu table before it (a header line split by "|", tab or ";" naming the product
// column, like the Worker's menuTableIn) wins only when every newer menu is a short follow-up list with fewer lines than
// the table has rows ("Du hast vergessen:\nAyran 2,50\nCola 3,00"). A menu Usta asked about (EK brutto or netto?,
// AgentMessage menu) counts like a draft's: the answer drafts it.
export const MAX_MENU_TEXT = 8000;
const lineCount = (t: string) => t.split(/\r?\n/).filter(l => l.trim()).length;
const isMenu = (t: string) => lineCount(t) >= 3;
const NAME_HEADER = /^(produkte?|produktname|name|artikel|artikelname|gericht|speise|bezeichnung|position)$/;
const isTable = (t: string) => t.split(/\r?\n/).some(l => {
  const cells = l.split(/[|\t;]/).map(c => c.toLocaleLowerCase('de').replace(/[^\p{L}\p{N}]+/gu, ' ').trim()).filter(Boolean);
  return cells.length >= 2 && cells.some(c => NAME_HEADER.test(c) || NAME_HEADER.test(c.split(' ')[0]));
});
export function sortimentPinned(messages: readonly AgentMessage[], turns: readonly ChatTurn[]): string | undefined {
  const sent = new Set(turns.filter(t => t.role === 'user').map(t => t.content));
  const menus = messages.flatMap(m => m.kind === 'draft' && m.draft.source && isMenu(m.draft.source) ? [m.draft.source]
    : m.kind === 'agent' && m.menu && isMenu(m.menu) ? [m.menu] : []);
  let at = menus.length - 1;
  while (at >= 0 && !isTable(menus[at])) at--;
  const menu = at >= 0 && menus.slice(at + 1).every(m => lineCount(m) < lineCount(menus[at]) - 1) ? menus[at] : menus.at(-1);
  return menu === undefined || sent.has(menu) ? undefined : menu;
}

// Gross or net of the EKs for the next question: the newest answer that knew it (packages/agents/src/costBasis.ts).
export function sortimentCostBasis(messages: readonly AgentMessage[]): 'gross' | 'net' | undefined {
  for (let i = messages.length - 1; i >= 0; i--) { const m = messages[i]; if (m.kind === 'agent' && m.costBasis) return m.costBasis; }
  return undefined;
}

const price = (v: unknown) => int(v) === null ? '—' : euro(int(v)!);
// The EK of a card: "2,14 € / 2,00 €" under "EK brutto / netto" when the person gave it gross, else "EK netto".
const costRow = (p: AgentProposal, net: unknown, before?: unknown): ApprovalRow => p.costGrossCents !== undefined
  ? { label: 'EK brutto / netto', before: before === undefined ? '—' : price(before), after: `${price(p.costGrossCents)} / ${price(net)}` }
  : { label: 'EK netto', before: before === undefined ? '—' : price(before), after: price(net) };
// The Pfand (migration 202611032302, docs/PFAND.md): "0,25 €", none is "kein Pfand".
const deposit = (v: unknown) => int(v) ? euro(int(v)!) : 'kein Pfand';
const yesNo = (v: unknown) => v === false ? 'Nein' : 'Ja';
const desc = (v: unknown) => str(v) || '—';
const nameOf = (p: AgentProposal) => str(p.before?.name, 120) || 'Produkt';
// "Bald verfügbar" (migration 202611032001): the day as 01.12.2026, and the state as the card's row shows it.
const soonDay = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v.slice(8, 10)}.${v.slice(5, 7)}.${v.slice(0, 4)}` : '';
const soonText = (on: boolean, day: unknown) => on ? (soonDay(day) ? `Ja, ab ${soonDay(day)}` : 'Ja, ohne Datum') : 'Nein';
// A description that seems to carry allergen information (migration 202611031901): the description as stored, and the
// shortened one when the marked part can be cut cleanly (null: only "So übernehmen").
const proposedDescription = (p: AgentProposal): unknown => p.kind === 'product.create' ? p.payload.description
  : p.kind === 'product.update' && isObj(p.payload.changes) ? p.payload.changes.description : undefined;
export function descriptionShort(p: AgentProposal): string | null {
  const hint = p.payload.allergenHint;
  return isObj(hint) && typeof hint.short === 'string' && hint.short.trim() && typeof proposedDescription(p) === 'string' ? hint.short : null;
}
function descriptionChoiceOf(p: AgentProposal, short: boolean): DescriptionChoice | undefined {
  if ((p.kind !== 'product.create' && p.kind !== 'product.update') || !isObj(p.payload.allergenHint) || typeof proposedDescription(p) !== 'string') return undefined;
  const s = descriptionShort(p);
  return s ? { short: str(s), useShort: short } : { useShort: false };
}
// The description as it will be stored with the person's pick.
const chosenDescription = (p: AgentProposal, choice: DescriptionChoice | undefined) => choice?.useShort && choice.short ? choice.short : desc(proposedDescription(p));

// The card of a proposal: what it does, before → after, what follows. discuss: the card offers "Darüber chatten" and
// the labels "Annehmen" / "Angenommen". A new product with an open VAT shows "offen" and the 7 % / 19 % choice
// (choice: the person's pick so far).
export function proposalApprovalCard(p: AgentProposal, id: string, choice?: 7 | 19 | CategoryChoice | AllergenChoice, shortDescription = false): Approval {
  const descriptionChoice = descriptionChoiceOf(p, shortDescription);
  const base = { id, area: 'Sortiment', risk: 'niedrig' as const, state: 'pending' as const, discuss: true,
    rejectedNote: 'Abgelehnt. Es wurde nichts geändert.', ...(p.calculation ? { calculation: p.calculation } : {}) };
  const formula = p.calculation ? 'Preis nach deiner Preisformel (Sortiment → Kalkulation), bitte prüfen. ' : '';
  const click = 'Ausgeführt wird erst mit deinem Klick, unter deinem Konto, wie von Hand im Sortiment.';
  if (p.kind === 'product.allergens') return allergenCard(p, base, click, typeof choice === 'string' && choice.startsWith('allergens:') ? choice as AllergenChoice : undefined);
  if (p.kind === 'category.create') {
    return { ...base, title: `Kategorie „${str(p.payload.name, 60)}“ anlegen`, rows: [{ label: 'Kategorie', before: '—', after: str(p.payload.name, 60) }],
      consequences: `Neue aktive Kategorie. ${click}` };
  }
  if (p.kind === 'product.create') {
    const open = p.payload.taxUnclear === true;
    const picked = typeof choice === 'number' ? choice : undefined;
    const rate = picked ?? (open ? null : p.payload.taxRate ?? 19);
    const note = p.payload.taxNote ? ` · ${str(p.payload.taxNote, 160)}` : '';
    const rows: ApprovalRow[] = [
      { label: 'Preis', before: '—', after: price(p.payload.priceCents) },
      { label: 'MwSt.', before: '—', after: `${rate ? `${String(rate).replace('.', ',')} %` : 'offen'}${note}` },
      { label: 'Kategorie', before: '—', after: str(p.payload.categoryName, 60) || p.categoryName || 'Ohne Kategorie' },
      ...(p.payload.description ? [{ label: 'Beschreibung', before: '—', after: chosenDescription(p, descriptionChoice) }] : []),
      ...(int(p.payload.costCents) !== null ? [costRow(p, p.payload.costCents)] : []),
      ...(int(p.payload.depositCents) ? [{ label: 'Pfand', before: '—', after: deposit(p.payload.depositCents) }] : []),
      { label: 'Im Shop', before: '—', after: yesNo(p.payload.isAvailable) },
    ];
    return { ...base, title: `Produkt „${str(p.payload.name, 120)}“ anlegen`, rows, ...(open ? { taxChoice: picked ? { rate: picked } : {} } : {}),
      ...(descriptionChoice ? { descriptionChoice } : {}),
      consequences: `${formula}${open ? 'Bitte MwSt. wählen (7 % oder 19 %).' : 'Bitte MwSt. prüfen.'} Allergene und Zusatzstoffe trägst du danach im Produkt ein; ohne sie ist es im Shop nicht bestellbar. ${click}` };
  }
  const cost = costChangeOf(p);
  if (cost) {
    const changes = isObj(p.payload.changes) ? p.payload.changes : {};
    const ek = (gross: unknown, net: unknown) => int(gross) === null ? '—' : `${price(gross)} / ${price(net)}`;
    return { ...base, risk: 'mittel', title: `„${nameOf(p)}“: ${costChangeText(p)}`,
      rows: [{ label: 'Preis', before: price(p.before?.priceCents), after: price(changes.priceCents) },
        { label: 'EK brutto / netto', before: ek(cost.fromGrossCents, cost.fromCents), after: ek(cost.toGrossCents, cost.toCents) }],
      consequences: `Der Einkaufspreis hat sich geändert. ${formula || 'Preis nach deiner Preisformel (Sortiment → Kalkulation), bitte prüfen. '}Der Preis bleibt, bis du annimmst; dann gilt er sofort im Shop und an verknüpften Kassen. ${click}` };
  }
  if (p.optional) {
    const sizes = bundleSizes(p);
    return { ...base, risk: 'mittel', title: `„${nameOf(p)}“: ${BUNDLE_TITLE} (optional)`,
      rows: [...(statedBase(p) ? [] : [{ label: 'Preis', before: price(p.before?.priceCents), after: price(bundleBase(p)) }]), ...(sizes ? [{ label: 'Größen', before: 'bisher', after: sizes }] : [])],
      consequences: statedBase(p)
        ? `${optionalPriceLine(p)}: die Größen kommen erst mit diesem Vorschlag, den Grundpreis ändert die Änderung des Produkts im Entwurf (zuerst annehmen; „Alle annehmen“ lässt diesen Vorschlag aus). ${formula}${click}`
        : `${optionalPriceLine(p)}, außer du nimmst diesen Vorschlag an: Preis${sizes ? ' und Größen' : ''} zusammen, in einem Schritt („Alle annehmen“ lässt ihn aus). ${formula}Der neue Preis gilt dann sofort im Shop und an verknüpften Kassen. ${click}` };
  }
  if (p.kind === 'option_group.create') {
    const items = Array.isArray(p.payload.items) ? p.payload.items as Array<Record<string, unknown>> : [];
    return { ...base, title: `Optionsgruppe „${str(p.payload.name, 80)}“ anlegen`,
      rows: [{ label: 'Optionen', before: '—', after: items.map(optionLabel).join(', ') || '—' },
        { label: 'Angeboten bei', before: '—', after: offeredLabel(p) },
        { label: 'Auswahl', before: '—', after: choiceLabel(p.payload) }],
      consequences: `Neue Optionen werden als Produkte „nur als Option“ angelegt (Allergene offen). ${click}` };
  }
  if (p.kind === 'product.archive') {
    const names = archivedNames(p);
    return { ...base, risk: 'mittel', title: `${names.length === 1 ? '1 Produkt' : `${names.length} Produkte`} archivieren${p.payload.categoryName ? ` (${str(p.payload.categoryName, 60)})` : ''}`,
      rows: [{ label: 'Produkte', before: names.slice(0, 12).join(', ') + (names.length > 12 ? ' …' : ''), after: 'Archiviert' }],
      consequences: `Aus dem Shop und aus der Produktliste; nichts wird gelöscht, unter „Archiviert“ wiederherstellbar. ${click}` };
  }
  if (p.kind === 'category.rename') {
    const before = str(p.before?.name, 60) || p.categoryName || 'Kategorie';
    return { ...base, title: `Kategorie „${before}“ umbenennen`, rows: [{ label: 'Name', before, after: str(p.payload.name, 60) }],
      consequences: `Der neue Name gilt sofort in der Speisekarte und im Shop. ${click}` };
  }
  if (p.kind === 'category.reorder') {
    const names = new Map(beforeCategories(p).map(c => [c.id, c.name]));
    const after = (Array.isArray(p.payload.categoryIds) ? p.payload.categoryIds : []).map(id => names.get(String(id))).filter((n): n is string => !!n);
    return { ...base, title: 'Reihenfolge der Kategorien ändern',
      rows: [{ label: 'Reihenfolge', before: numbered(beforeCategories(p).map(c => c.name)), after: numbered(after) }],
      consequences: `So stehen die Kategorien danach in der Speisekarte und im Shop. ${click}` };
  }
  if (p.kind === 'category.archive') {
    const name = str(p.before?.name, 60) || p.categoryName || 'Kategorie';
    return { ...base, risk: 'mittel', title: `Kategorie „${name}“ archivieren`, rows: [{ label: 'Status', before: 'Aktiv', after: 'Inaktiv (archiviert)' }],
      consequences: `Nicht mehr im Shop; nichts wird gelöscht. Unter Sortiment → Kategorien mit „Aktiv“ wiederherstellbar. ${click}` };
  }
  if (p.kind === 'category.delete') {
    const name = str(p.before?.name, 60) || p.categoryName || 'Kategorie';
    const products = deletedProducts(p);
    const rows: ApprovalRow[] = [{ label: 'Kategorie', before: name, after: 'Gelöscht' },
      ...(products.length ? [{ label: products.length === 1 ? '1 Produkt' : `${products.length} Produkte`, before: products.slice(0, 12).join(', ') + (products.length > 12 ? ' …' : ''),
        after: choiceAfter(p, choice) }] : [])];
    return { ...base, risk: 'hoch', title: `Kategorie „${name}“ löschen`, rows,
      ...(products.length ? { categoryChoice: { label: 'Was passiert mit den Produkten?', options: categoryChoiceOptions(p), ...(categoryChoiceValue(p, choice) ? { value: categoryChoiceValue(p, choice) } : {}) } } : {}),
      consequences: `${products.length ? 'Bitte wähle, was mit den Produkten passiert; erst danach wird die Kategorie gelöscht. Kein Produkt wird gelöscht. ' : 'Die Kategorie ist leer. '}Das Löschen lässt sich nicht rückgängig machen; archivieren geht auch. ${click}` };
  }
  if (p.kind === 'product.coming_soon') {
    const on = p.payload.comingSoon === true; const from = soonDay(p.payload.availableFrom);
    return { ...base, title: on ? `„${nameOf(p)}“ bald verfügbar${from ? ` ab ${from}` : ''}` : `„${nameOf(p)}“ wieder normal bestellbar`,
      rows: [{ label: 'Bald verfügbar', before: soonText(p.before?.comingSoon === true, p.before?.availableFrom), after: soonText(on, p.payload.availableFrom) }],
      consequences: `${on ? `Im Shop ausgegraut sichtbar, nirgends bestellbar, auch nicht an der Kasse${from ? `; ab ${from} automatisch normal bestellbar` : ', bis du es wieder ausschaltest'}.` : 'Wieder normal im Shop und an der Kasse bestellbar.'} ${click}` };
  }
  if (p.kind === 'product.listing') {
    const on = p.payload.isAvailable === true;
    return { ...base, title: `„${nameOf(p)}“ ${on ? 'in den Shop nehmen' : 'aus dem Shop nehmen'}`,
      rows: [{ label: 'Im Shop', before: on ? 'Nein' : 'Ja', after: on ? 'Ja' : 'Nein' }],
      consequences: `${on ? 'Einzeln im Shop bestellbar.' : 'Nicht mehr einzeln im Shop; das Produkt bleibt im Sortiment, nichts wird gelöscht.'} ${click}` };
  }
  const changes = isObj(p.payload.changes) ? p.payload.changes : {};
  const rows: ApprovalRow[] = [
    ...('priceCents' in changes ? [{ label: 'Preis', before: price(p.before?.priceCents), after: price(changes.priceCents) }] : []),
    ...('description' in changes ? [{ label: 'Beschreibung', before: desc(p.before?.description), after: chosenDescription(p, descriptionChoice) }] : []),
    // The net purchase price (migration 202611031401): stored as the product's purchase price, read by the Kalkulation.
    ...('costCents' in changes ? [costRow(p, changes.costCents, p.before?.costCents ?? null)] : []),
    ...('depositCents' in changes ? [{ label: 'Pfand', before: deposit(p.before?.depositCents), after: deposit(changes.depositCents) }] : []),
    ...('categoryId' in changes || 'categoryName' in changes ? [{ label: 'Kategorie', before: 'bisher', after: str(changes.categoryName, 60) || p.categoryName || 'neu' }] : []),
    ...(changes.restore === true ? [{ label: 'Archiv', before: 'Archiviert', after: 'Wiederhergestellt' }] : []),
    ...('isAvailable' in changes ? [{ label: 'Im Shop', before: changes.isAvailable === true ? 'Nein' : 'Ja', after: yesNo(changes.isAvailable) }] : []),
  ];
  return { ...base, risk: 'priceCents' in changes ? 'mittel' : 'niedrig', title: `„${nameOf(p)}“ ändern`, rows, ...(descriptionChoice ? { descriptionChoice } : {}),
    consequences: `${formula}${'priceCents' in changes ? 'Der neue Preis gilt sofort im Shop und an verknüpften Kassen. ' : ''}${click}` };
}

// ---------------------------------------------------------------------------------------------
// A changed purchase price (product.update with payload.costChange, migration 202611032401)
// ---------------------------------------------------------------------------------------------
export function costChangeOf(p: AgentProposal): Record<string, unknown> | null {
  return p.kind === 'product.update' && isObj(p.payload.costChange) ? p.payload.costChange : null;
}
// "EK von 2,14 € auf 2,46 € → neuer Preis 8,50 € (bisher 7,50 €)"; a first EK: "EK neu 2,46 € → …".
export function costChangeText(p: AgentProposal): string {
  const c = costChangeOf(p) ?? {};
  const changes = isObj(p.payload.changes) ? p.payload.changes : {};
  const ek = int(c.fromGrossCents) === null ? `EK neu ${price(c.toGrossCents)}` : `EK von ${price(c.fromGrossCents)} auf ${price(c.toGrossCents)}`;
  return `${ek} → neuer Preis ${price(changes.priceCents)} (bisher ${price(p.before?.priceCents)})`;
}
// The open EK proposals as the chat reads them (agent_proposals: id, kind, batch_id, payload, before), with the
// calculation line the database wrote; anything else is left out.
export const MAX_COST_PROPOSALS = 40;
export function costChangeProposals(rows: unknown): AgentProposal[] {
  return (Array.isArray(rows) ? rows : []).filter(isObj).slice(0, MAX_COST_PROPOSALS).flatMap(r => {
    const c = isObj(r.payload) && isObj(r.payload.costChange) ? r.payload.costChange : null;
    const p = c ? parseAgentProposal({ id: r.id, kind: r.kind, batchId: r.batch_id, payload: r.payload, before: r.before, calculation: c.calculation }) : null;
    return p && costChangeOf(p) && isObj(p.payload.changes) && int(p.payload.changes.priceCents) !== null ? [p] : [];
  });
}
// The line above new EK cards in the chat.
export const costChangeIntro = (n: number) => n === 1
  ? 'Der Einkaufspreis eines Produkts hat sich geändert. Nach deiner Preisformel passt der Preis nicht mehr, hier mein Vorschlag:'
  : `Bei ${n} Produkten hat sich der Einkaufspreis geändert. Nach deiner Preisformel passen die Preise nicht mehr, hier meine Vorschläge:`;
// A card of an EK proposal that is no longer open (replaced by a newer EK, or decided elsewhere).
export const COST_CHANGE_GONE = { label: 'Nicht mehr offen', note: 'Inzwischen ersetzt oder entschieden. Es wurde hier nichts geändert.' };

// The choice on the card of a category to delete: 'archive' or 'move:<category id>'.
export type CategoryChoice = 'archive' | `move:${string}`;
const beforeCategories = (p: AgentProposal) => (Array.isArray(p.before?.categories) ? p.before!.categories as Array<Record<string, unknown>> : [])
  .filter(c => typeof c?.id === 'string').map(c => ({ id: String(c.id), name: str(c.name, 60) }));
const numbered = (names: string[]) => names.slice(0, 30).map((n, i) => `${i + 1}. ${n}`).join(' · ') + (names.length > 30 ? ' …' : '');
const deletedProducts = (p: AgentProposal) => (Array.isArray(p.before?.products) ? p.before!.products as Array<Record<string, unknown>> : [])
  .map(x => `${str(x?.name, 120)}${x?.archived === true ? ' (archiviert)' : ''}`).filter(n => n.trim());
// The move targets, without the category itself; the one Usta suggested first.
const moveTargets = (p: AgentProposal) => {
  const own = String(p.payload.categoryId ?? '');
  const list = (p.moveTargets ?? []).filter(t => t.id !== own);
  const suggested = String(p.payload.moveToCategoryId ?? '');
  return [...list.filter(t => t.id === suggested), ...list.filter(t => t.id !== suggested)];
};
export function categoryChoiceOptions(p: AgentProposal): Array<{ value: CategoryChoice; label: string }> {
  return [...moveTargets(p).map(t => ({ value: `move:${t.id}` as CategoryChoice, label: `Verschieben nach „${t.name}“` })),
    { value: 'archive', label: 'Archivieren (ohne Kategorie, wiederherstellbar)' }];
}
// The person's pick, else Usta's suggestion of a target.
function categoryChoiceValue(p: AgentProposal, choice?: 7 | 19 | CategoryChoice | AllergenChoice): CategoryChoice | undefined {
  if (typeof choice === 'string' && categoryChoiceOptions(p).some(o => o.value === choice)) return choice as CategoryChoice;
  const suggested = String(p.payload.moveToCategoryId ?? '');
  return suggested && moveTargets(p).some(t => t.id === suggested) ? `move:${suggested}` : undefined;
}
function choiceAfter(p: AgentProposal, choice?: 7 | 19 | CategoryChoice | AllergenChoice): string {
  const v = categoryChoiceValue(p, choice);
  if (!v) return 'bitte wählen';
  if (v === 'archive') return 'Archiviert, ohne Kategorie';
  const target = moveTargets(p).find(t => `move:${t.id}` === v);
  return target ? `In „${target.name}“` : 'bitte wählen';
}
// What accept_agent_proposal_v1 takes as p_category_choice.
export function categoryChoiceArg(choice: string | undefined): { products: 'archive' } | { products: 'move'; categoryId: string } | null {
  if (choice === 'archive') return { products: 'archive' };
  const id = choice?.startsWith('move:') ? choice.slice(5) : '';
  return UUID.test(id) ? { products: 'move', categoryId: id } : null;
}

// ---------------------------------------------------------------------------------------------
// Allergens from the restaurant's list (product.allergens)
// ---------------------------------------------------------------------------------------------
// The 14 allergens by code with their name and the letter the shop shows (food_allergens; packages/agents/src/
// allergenList.ts ALLERGENS). A proposal carries the letters as written in the list and their meaning (payload.legend:
// letter -> code); the card shows the allergens by name with the shop's letters, and the list's letters for reference.
const ALLERGENS: Readonly<Record<string, [string, string]>> = { gluten: ['Gluten', 'A'], crustaceans: ['Krebstiere', 'B'], eggs: ['Eier', 'C'],
  fish: ['Fisch', 'D'], peanuts: ['Erdnüsse', 'E'], soy: ['Soja', 'F'], milk: ['Milch/Laktose', 'G'], nuts: ['Schalenfrüchte', 'H'],
  celery: ['Sellerie', 'L'], mustard: ['Senf', 'M'], sesame: ['Sesam', 'N'], sulphites: ['Sulfite', 'O'], lupin: ['Lupine', 'P'], molluscs: ['Weichtiere', 'R'] };
const ORDER = Object.keys(ALLERGENS);
export const ALLERGEN_NOTE = 'Angaben stammen aus der vom Betrieb gegebenen Liste; verbindlich sind die Spezifikationen der Lieferanten.';
// "Gluten (A), Sellerie (L)" in the shop's order; "keine" when empty.
const codesText = (codes: string[]) => codes.length
  ? [...new Set(codes)].filter(c => c in ALLERGENS).sort((a, b) => ORDER.indexOf(a) - ORDER.indexOf(b)).map(c => `${ALLERGENS[c][0]} (${ALLERGENS[c][1]})`).join(', ') : 'keine';
const legendOf = (p: AgentProposal): Record<string, string> => isObj(p.payload.legend)
  ? Object.fromEntries(Object.entries(p.payload.legend).filter(([l, c]) => /^[A-Z]$/.test(l) && typeof c === 'string' && c in ALLERGENS) as Array<[string, string]>) : {};
const lettersOf = (p: AgentProposal, v: unknown) => { const legend = legendOf(p); return (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string' && x in legend).sort(); };
const meaning = (p: AgentProposal, letters: string[]) => codesText(letters.map(l => legendOf(p)[l]));
// " (A = Gluten, I = Sellerie)": what each letter of the proposal means.
const legendPairs = (p: AgentProposal) => { const pairs = Object.entries(legendOf(p)).sort(([a], [b]) => a.localeCompare(b)).map(([l, c]) => `${l} = ${ALLERGENS[c][0]}`); return pairs.length ? ` (${pairs.join(', ')})` : ''; };
// The uncertain parts of a proposal: [{letters, text}].
const uncertainOf = (p: AgentProposal) => (Array.isArray(p.payload.uncertain) ? p.payload.uncertain : [])
  .filter(isObj).map(u => ({ letters: lettersOf(p, u.letters), text: str(u.text, 160) })).filter(u => u.letters.length);
// The person's decision on the uncertain letters: 'allergens:' plus the letters that count ('allergens:' none of them).
export type AllergenChoice = `allergens:${string}`;
export function allergenChoiceOptions(p: AgentProposal): Array<{ value: AllergenChoice; label: string }> {
  const open = [...new Set(uncertainOf(p).flatMap(u => u.letters))].sort();
  // Every combination while there are few uncertain letters, else all or none.
  const subsets = open.length <= 3 ? Array.from({ length: 1 << open.length }, (_, m) => open.filter((_, i) => m & (1 << i)))
    : [open, []];
  return subsets.sort((a, b) => b.length - a.length || a.join().localeCompare(b.join())).map(set => ({
    value: `allergens:${set.join('')}` as AllergenChoice,
    label: set.length === open.length ? `Gilt: mit ${meaning(p, set)}` : set.length ? `Nur ${meaning(p, set)} gilt` : `Gilt nicht: ohne ${meaning(p, open)}`,
  }));
}
// What accept_agent_proposal_v1 takes as p_allergen_choice.
export function allergenChoiceArg(choice: string | undefined): { include: string[] } | null {
  if (!choice?.startsWith('allergens:')) return null;
  const letters = choice.slice('allergens:'.length).split('').filter(l => /^[A-Z]$/.test(l));
  return { include: [...new Set(letters)].sort() };
}
export const isAllergenChoice = (v: string | undefined) => !!v?.startsWith('allergens:');
function allergenCard(p: AgentProposal, base: Omit<Approval, 'title' | 'rows' | 'consequences'>, click: string, choice?: AllergenChoice): Approval {
  const name = str(p.before?.name, 120) || 'Produkt';
  const decl = isObj(p.before?.declaration) ? p.before!.declaration as Record<string, unknown> : null;
  const beforeCodes = decl ? (Array.isArray(decl.allergens) ? decl.allergens : []).filter((c): c is string => typeof c === 'string') : null;
  const letters = lettersOf(p, p.payload.letters);
  const uncertain = uncertainOf(p);
  const options = uncertain.length ? allergenChoiceOptions(p) : [];
  const picked = choice && options.some(o => o.value === choice) ? choice : undefined;
  const included = picked ? allergenChoiceArg(picked)!.include : [];
  const after = [...new Set([...letters, ...included])].sort();
  const additives = decl && Array.isArray(decl.additives) && decl.additives.length ? decl.additives.map(a => str(a, 8)).join(', ') : '';
  const rows: ApprovalRow[] = [
    { label: 'Allergene', before: beforeCodes ? codesText(beforeCodes) : 'fehlen', after: `${meaning(p, after)}${uncertain.length && !picked ? ' (+ offen)' : ''}` },
    { label: 'In der Liste', before: '—', after: `${letters.join(', ') || 'keine'}${uncertain.length ? ` (${uncertain.flatMap(u => u.letters).join(', ')})` : ''} · gelesen mit ${typeof p.payload.legendSource === 'string' && p.payload.legendSource ? 'deiner Legende' : 'Standard-Legende A–N'}${legendPairs(p)}` },
    ...uncertain.map((u, i) => ({ label: uncertain.length > 1 ? `Unsicher ${i + 1}` : 'Unsicher', before: '—', after: `${u.text} = ${meaning(p, u.letters)} – ${picked ? (u.letters.every(l => included.includes(l)) ? 'gilt' : u.letters.some(l => included.includes(l)) ? 'teilweise' : 'gilt nicht') : 'bitte entscheiden'}` })),
    ...(typeof p.payload.choice === 'string' && p.payload.choice ? [{ label: 'Auswahl', before: '—', after: `${str(p.payload.choice, 80)}: Allergene kommen über die gewählte Option` }] : []),
    { label: 'Quelle', before: '—', after: `„${str(p.payload.sourceLine, 300)}“` },
  ];
  return { ...base, risk: 'mittel', title: `Allergene „${name}“ ${beforeCodes ? 'ändern' : 'erfassen'}`, rows,
    ...(options.length ? { categoryChoice: { label: 'Gilt die Angabe in Klammern?', options, ...(picked ? { value: picked } : {}) } } : {}),
    consequences: `${ALLERGEN_NOTE} ${uncertain.length && !picked ? 'Bitte entscheide zuerst, ob die Angabe in Klammern gilt. ' : ''}Danach hat das Produkt Allergenangaben und ist im Shop bestellbar; Zusatzstoffe bleiben ${additives ? `wie sie sind (${additives})` : 'unverändert (keine erfasst)'}. In Klammern der Buchstabe, den der Shop zeigt. ${click}` };
}

const optionLabel = (i: Record<string, unknown>) => `${str(i.name, 120)}${int(i.priceCents) ? ` +${euro(int(i.priceCents)!)}` : ''}`;
const offeredLabel = (p: AgentProposal) => (p.offeredAt?.length ? p.offeredAt
  : (Array.isArray(p.payload.productNames) ? p.payload.productNames as unknown[] : []).map(n => str(n, 120))).join(', ') || '—';
const choiceLabel = (g: Record<string, unknown>) => `${g.isRequired === true ? 'Pflicht' : 'Freiwillig'}, ${int(g.maxSelections) === 1 ? 'eine' : int(g.maxSelections) ? `bis ${int(g.maxSelections)}` : 'beliebig viele'}`;
const archivedNames = (p: AgentProposal) => (Array.isArray(p.before?.products) ? p.before!.products as Array<Record<string, unknown>> : [])
  .map(x => str(x?.name, 120)).filter(Boolean);

// The order "Alle annehmen" runs a batch in: what a later proposal needs first (new categories, then products, their
// changes, option groups, the archive), otherwise as proposed.
const KIND_ORDER: Record<ProposalKind, number> = {
  'category.create': 0, 'category.rename': 1, 'product.create': 2, 'product.update': 3, 'product.listing': 4, 'option_group.create': 5,
  'product.archive': 6, 'category.reorder': 7, 'category.archive': 8, 'category.delete': 9, 'product.allergens': 10,
  'product.coming_soon': 11,
};
export function acceptOrder<T extends { kind: ProposalKind }>(proposals: readonly T[]): T[] {
  return proposals.map((p, i) => ({ p, i })).sort((a, b) => KIND_ORDER[a.p.kind] - KIND_ORDER[b.p.kind] || a.i - b.i).map(x => x.p);
}

// ---------------------------------------------------------------------------------------------
// The draft of a menu (S2): one table in the chat, grouped by category, "Annehmen" per category and "Alle annehmen".
// ---------------------------------------------------------------------------------------------
export type { DraftItemState };
// open: the "Preis offen" products of the section (no card, nothing to accept).
export type DraftSection = { key: string; title: string; hint: string; cardIds: string[]; open?: DraftOpenPrice[] };
// calculation: the line of a price from the EK (priceFormula.ts).
export type DraftRow = { title: string; detail: string; note?: string; badges: string[]; taxOpen: boolean; taxNote?: string; calculation?: string;
  descriptionChoice?: DescriptionChoice };
export const ARCHIVE_SECTION = 'archive';

const cat = (name: string, isNew: boolean) => ({ key: `cat:${name.toLocaleLowerCase('de')}`, title: name, hint: isNew ? 'Neue Kategorie' : 'Kategorie' });
const sectionOf = (p: AgentProposal): { key: string; title: string; hint: string } => {
  if (p.kind === 'category.create') return cat(str(p.payload.name, 60), true);
  if (p.kind === 'product.create') {
    const name = str(p.payload.categoryName, 60) || p.categoryName;
    return name ? cat(name, !!str(p.payload.categoryName, 60)) : { key: 'cat:', title: 'Ohne Kategorie', hint: 'Kategorie' };
  }
  if (p.kind === 'product.update' || p.kind === 'product.listing' || p.kind === 'product.coming_soon') {
    const changes = isObj(p.payload.changes) ? p.payload.changes : {};
    const name = str(changes.categoryName, 60) || p.categoryName;
    return name ? cat(name, !!str(changes.categoryName, 60)) : { key: 'existing', title: 'Bestehende Produkte', hint: 'Schon im Sortiment' };
  }
  if (p.kind === 'option_group.create') return { key: 'options', title: 'Größen & Extras', hint: 'Optionsgruppen' };
  return { key: ARCHIVE_SECTION, title: 'Alte Speisekarte archivieren', hint: 'Aus dem Shop und aus der Produktliste, wiederherstellbar' };
};

// Sections in the order of the draft: categories, existing products, option groups, the archive last. A "Preis offen"
// product joins its category's section (a section of its own when nothing else of that category is proposed).
export function draftSections(items: ReadonlyArray<{ cardId: string; proposal: AgentProposal }>, open: readonly DraftOpenPrice[] = []): DraftSection[] {
  const sections: DraftSection[] = [];
  for (const { cardId, proposal } of items) {
    const s = sectionOf(proposal);
    let section = sections.find(x => x.key === s.key);
    if (!section) { section = { ...s, cardIds: [] }; sections.push(section); }
    else if (s.hint === 'Neue Kategorie') section.hint = s.hint;
    section.cardIds.push(cardId);
  }
  for (const o of open) {
    const s = o.category ? cat(o.category, false) : { key: 'cat:', title: 'Ohne Kategorie', hint: 'Kategorie' };
    let section = sections.find(x => x.key === s.key);
    if (!section) { section = { ...s, cardIds: [] }; sections.push(section); }
    section.open = [...(section.open ?? []), o];
  }
  const rank = (k: string) => k === ARCHIVE_SECTION ? 3 : k === 'options' ? 2 : k === 'existing' ? 1 : 0;
  return sections.map((s, i) => ({ s, i })).sort((a, b) => rank(a.s.key) - rank(b.s.key) || a.i - b.i).map(x => x.s);
}

// One line of the table: what it is, the numbers, and the open points (VAT to choose, allergens).
export function draftRow(p: AgentProposal, choice?: 7 | 19, shortDescription = false): DraftRow {
  const descriptionChoice = descriptionChoiceOf(p, shortDescription);
  if (p.kind === 'category.create') return { title: `Kategorie „${str(p.payload.name, 60)}“`, detail: 'wird angelegt', badges: [], taxOpen: false };
  if (p.kind === 'product.create') {
    const open = p.payload.taxUnclear === true;
    const rate = choice ?? (open ? null : (p.payload.taxRate ?? 19));
    return { title: str(p.payload.name, 120), detail: [price(p.payload.priceCents), rate ? `MwSt. ${rate} %` : 'MwSt. offen',
      ...(p.costGrossCents !== undefined ? [`EK brutto ${price(p.costGrossCents)} / netto ${price(p.payload.costCents)}`] : []),
      ...(int(p.payload.depositCents) ? [`Pfand ${deposit(p.payload.depositCents)}`] : [])].join(' · '),
      ...(p.payload.description ? { note: str(chosenDescription(p, descriptionChoice)) } : {}), ...(descriptionChoice ? { descriptionChoice } : {}),
      badges: ['Neu', ...(p.calculation ? ['Aus EK'] : []), 'Allergene offen'], taxOpen: open,
      ...(p.payload.taxNote ? { taxNote: str(p.payload.taxNote, 160) } : {}), ...(p.calculation ? { calculation: p.calculation } : {}) };
  }
  if (p.optional) {
    const sizes = bundleSizes(p);
    return { title: `${nameOf(p)}: ${BUNDLE_TITLE}`, detail: `${optionalPriceLine(p)}${sizes ? ` · Größen: ${sizes}` : ''}`,
      note: statedBase(p) ? 'Optional: nur einzeln annehmen, nach der Änderung des Produkts; „Alle annehmen“ lässt ihn aus.'
        : 'Optional: nur einzeln annehmen, Preis und Größen zusammen; „Alle annehmen“ lässt ihn aus.',
      badges: ['Vorhanden', 'Aus EK', 'Optional'], taxOpen: false, ...(p.calculation ? { calculation: p.calculation } : {}) };
  }
  if (p.kind === 'product.coming_soon') return { title: nameOf(p), detail: p.payload.comingSoon === true ? `bald verfügbar${soonDay(p.payload.availableFrom) ? ` ab ${soonDay(p.payload.availableFrom)}` : ''}` : 'wieder normal bestellbar',
    badges: ['Vorhanden'], taxOpen: false };
  if (p.kind === 'product.update' || p.kind === 'product.listing') {
    const changes = isObj(p.payload.changes) ? p.payload.changes : p.kind === 'product.listing' ? { isAvailable: p.payload.isAvailable } : {};
    const parts = [
      ...('priceCents' in changes ? [`Preis ${price(p.before?.priceCents)} → ${price(changes.priceCents)}`] : []),
      ...('description' in changes ? ['neue Beschreibung'] : []),
      ...('costCents' in changes ? [`EK ${price(p.before?.costCents)} → ${p.costGrossCents !== undefined ? `${price(p.costGrossCents)} brutto / ${price(changes.costCents)} netto` : price(changes.costCents)}`] : []),
      ...('depositCents' in changes ? [`Pfand ${deposit(p.before?.depositCents)} → ${deposit(changes.depositCents)}`] : []),
      ...('categoryId' in changes || 'categoryName' in changes ? ['Kategorie wechselt'] : []),
      ...(changes.restore === true ? ['aus dem Archiv zurück'] : []),
      ...(changes.isAvailable === true ? ['wieder im Shop'] : changes.isAvailable === false ? ['aus dem Shop'] : []),
    ];
    return { title: nameOf(p), detail: parts.join(' · ') || 'Änderung', ...('description' in changes ? { note: chosenDescription(p, descriptionChoice) } : {}),
      ...(descriptionChoice ? { descriptionChoice } : {}),
      badges: ['Vorhanden', ...(p.calculation ? ['Aus EK'] : [])], taxOpen: false, ...(p.calculation ? { calculation: p.calculation } : {}) };
  }
  if (p.kind === 'option_group.create') {
    const items = Array.isArray(p.payload.items) ? p.payload.items as Array<Record<string, unknown>> : [];
    return { title: str(p.payload.name, 80), detail: `${items.map(optionLabel).join(', ')} · ${choiceLabel(p.payload)}`,
      note: `bei ${offeredLabel(p)}`,
      badges: ['Optionen', ...(p.calculation ? ['Aus EK'] : [])], taxOpen: false, ...(p.calculation ? { calculation: p.calculation } : {}) };
  }
  if (p.kind === 'category.archive') {
    return { title: `Kategorie „${str(p.before?.name, 60) || p.categoryName || 'Kategorie'}“`, detail: 'wird archiviert, sobald ihre Produkte weg sind',
      badges: ['Archivieren'], taxOpen: false };
  }
  const names = archivedNames(p);
  return { title: `${str(p.payload.categoryName, 60) || 'Produkte'}: ${names.length === 1 ? '1 Produkt' : `${names.length} Produkte`}`,
    detail: names.slice(0, 8).join(', ') + (names.length > 8 ? ` und ${names.length - 8} weitere` : ''), badges: ['Archivieren'], taxOpen: false };
}

// A "Preis offen" row: the product, why its price is open, its price today when it exists; nothing to accept.
export function draftOpenRow(o: DraftOpenPrice): DraftRow {
  return { title: o.name, detail: `Preis offen · ${OPEN_REASONS[o.reason]}${o.currentCents !== undefined ? ` · bisher ${euro(o.currentCents)}` : ''}`,
    badges: ['Preis offen'], taxOpen: false, ...(o.taxNote ? { taxNote: o.taxNote } : {}) };
}

// The open items of a section (or of the whole draft) in the order to accept them; those whose VAT is still open and
// not chosen are held back (waiting), the rest runs. An optional price is never part of it (accepted one by one).
export function draftAcceptPlan(cardIds: readonly string[], proposals: ReadonlyMap<string, AgentProposal>, states: Readonly<Record<string, DraftItemState>>):
  { run: string[]; waiting: string[] } {
  const open = cardIds.filter(id => proposals.has(id) && !proposals.get(id)!.optional && (states[id]?.state ?? 'pending') === 'pending');
  const waiting = open.filter(id => proposals.get(id)!.payload.taxUnclear === true && !states[id]?.taxRate);
  const run = acceptOrder(open.filter(id => !waiting.includes(id)).map(id => ({ id, kind: proposals.get(id)!.kind }))).map(x => x.id);
  return { run, waiting };
}
// The title of a draft; with new products, how many of them carry a description ("Beschreibung 30/37"), so a missing
// description column shows before "Alle annehmen".
export function draftTitle(n: number, proposals: readonly AgentProposal[] = []): string {
  const created = proposals.filter(p => p.kind === 'product.create');
  const described = created.filter(p => str(p.payload.description)).length;
  return `Entwurf der Speisekarte · ${n === 1 ? '1 Eintrag' : `${n} Einträge`}${created.length ? ` · Beschreibung ${described}/${created.length}` : ''}`;
}

// After "Alle annehmen" (or "Annehmen" of a section) of a draft, what is still missing before the new products sell
// (live watch of 03.11.2026, C5): a draft never sets allergens, so every product it created has none, and a product
// without allergen information cannot be ordered in the shop. created: the products created now; described: of them,
// those with a description.
export function draftNextSteps(created: number, described: number): string | null {
  if (!created) return null;
  return [
    `${created === 1 ? '1 Produkt' : `${created} Produkte`} angelegt. Allergene fehlen noch bei ${created}: bis dahin nicht bestellbar → Allergene erfassen: Schick mir deine Allergenliste (z. B. „Köfte Classic: A, C, I, J“) oder trag sie unter Sortiment → Allergene & Zusatzstoffe ein.`,
    ...(described < created ? [`Ohne Beschreibung: ${created - described} – ergänze sie im Produkt oder schick mir die Karte mit Beschreibungen.`] : []),
  ].join('\n');
}

// The answer of accept_agent_proposal_v1 / reject_agent_proposal_v1 for the card: done (approved) or closed without a
// change, with the line under it.
export type ProposalOutcome = { state: 'approved' | 'rejected'; label?: string; note?: string; changed: boolean };
const STALE: Record<string, string> = {
  changed_since: 'Inzwischen von Hand geändert. Es wurde nichts geändert; frag Usta bei Bedarf neu.',
  category_exists: 'Diese Kategorie gibt es inzwischen. Es wurde nichts geändert.',
  product_exists: 'Dieses Produkt gibt es inzwischen. Es wurde nichts geändert.',
  product_missing: 'Dieses Produkt gibt es nicht mehr. Es wurde nichts geändert.',
  category_missing: 'Die Kategorie gibt es nicht mehr. Es wurde nichts geändert.',
  option_group_exists: 'Diese Optionsgruppe gibt es inzwischen. Es wurde nichts geändert.',
  option_product_archived: 'Eine Option ist ein archiviertes Produkt. Bitte erst wiederherstellen. Es wurde nichts geändert.',
  option_name_taken: 'Eine Größe heißt wie ein anderes Produkt (im Verkauf oder mit anderer MwSt.). Es wurde nichts geändert; frag Usta bei Bedarf neu.',
  nothing_to_archive: 'Diese Produkte sind schon archiviert oder gelöscht. Es wurde nichts geändert.',
  cost_changed: 'Der Einkaufspreis hat sich seitdem wieder geändert. Es wurde nichts geändert; weicht der Preis ab, kommt ein neuer Vorschlag.',
};
// A category proposal that went stale says so in its own words.
const CATEGORY_STALE: Record<string, string> = {
  changed_since: 'Die Kategorie (oder was darin ist) wurde inzwischen geändert. Es wurde nichts geändert; frag Usta bei Bedarf neu.',
  category_exists: 'Eine Kategorie mit diesem Namen gibt es inzwischen. Es wurde nichts geändert.',
};
export function proposalOutcome(data: unknown, kind?: ProposalKind): ProposalOutcome {
  const d = isObj(data) ? data : {};
  const result = isObj(d.result) ? d.result : {};
  if (d.status === 'accepted') return { state: 'approved', changed: d.changed === true, ...(d.changed === true ? {} : { note: 'Schon angenommen.' }) };
  if (d.status === 'stale') return { state: 'rejected', label: 'Nicht mehr aktuell', changed: false,
    note: (kind?.startsWith('category.') ? CATEGORY_STALE[String(result.reason)] : undefined) ?? STALE[String(result.reason)] ?? 'Es wurde nichts geändert.' };
  if (d.status === 'expired') return { state: 'rejected', label: 'Abgelaufen', note: 'Der Vorschlag ist älter als 7 Tage. Es wurde nichts geändert; frag Usta bei Bedarf neu.', changed: false };
  return { state: 'rejected', changed: false };
}

// Refusals of accept/reject in the person's words (hints of migration 202611022101; a trigger's own message, e.g. a
// menu that cannot be listed, is passed on).
export function proposalError(error: { hint?: string; message?: string; code?: string } | null | undefined, p?: AgentProposal, inDraft = false): string {
  if (error?.hint === 'category_not_empty' && p?.emptiedByBatch) {
    return inDraft ? 'Erst die Produkte im Entwurf annehmen, dann die Kategorie archivieren.' : 'Erst die Produkte annehmen (archivieren oder verschieben), dann die Kategorie.';
  }
  if (error?.hint === 'agent_off') return 'Usta ist für diesen Betrieb nicht mehr eingeschaltet. Bitte ändere das von Hand im Sortiment.';
  if (error?.hint === 'role_not_released') return 'Usta ist im Sortiment für deine Rolle nicht freigegeben. Bitte ändere das von Hand im Sortiment.';
  if (error?.hint === 'category_pending') return 'Bitte nimm zuerst die neue Kategorie an, dann das Produkt.';
  if (error?.hint === 'sizes_pending') return 'Bitte nimm zuerst die Größen des Produkts im Entwurf an, dann die Preise nach Formel.';
  if (error?.hint === 'base_pending') return 'Bitte nimm zuerst die Änderung des Produkts im Entwurf an, dann die Preise nach Formel.';
  if (error?.hint === 'products_pending') return 'Bitte nimm zuerst die Produkte an, bei denen die Optionsgruppe angeboten wird.';
  if (error?.hint === 'tax_open') return 'Bitte wähle zuerst die MwSt. (7 % oder 19 %).';
  if (error?.hint === 'product_archived') return 'Das Produkt ist archiviert. Bitte zuerst wiederherstellen.';
  if (error?.hint === 'category_choice_open') return 'Bitte wähle zuerst in der Karte, was mit den Produkten der Kategorie passiert (verschieben oder archivieren).';
  if (error?.hint === 'invalid_choice') return 'Bitte wähle eine andere Kategorie als Ziel.';
  if (error?.hint === 'allergens_open') return 'Bitte entscheide zuerst in der Karte, ob die Angabe in Klammern gilt.';
  if (error?.hint === 'invalid_allergen_choice') return 'Bitte wähle in der Karte, ob die Angabe in Klammern gilt.';
  if (error?.hint === 'category_not_empty') return `In der Kategorie sind noch Produkte. Verschiebe oder archiviere sie zuerst.${error.message?.startsWith('Noch Produkte') ? ` (${error.message})` : ''}`;
  if (error?.hint === 'category_has_children') return 'Die Kategorie hat Unterkategorien. Bitte ändere zuerst diese.';
  if (error?.hint === 'category_in_use') return 'Eine Aktion oder Stempelkarte nutzt diese Kategorie. Bitte ändere das zuerst dort.';
  if (error?.hint === 'proposal_not_found' || error?.code === 'P0002') return 'Diesen Vorschlag gibt es in diesem Betrieb nicht.';
  if (error?.code === '42501') return 'Dazu fehlt dir die Berechtigung.';
  if (error?.code === 'P0001' && error.message) return `Nicht übernommen: ${error.message}`;
  return 'Der Vorschlag konnte nicht übernommen werden. Bitte versuche es erneut.';
}

// The bar under the cards of one answer: "3 Vorschläge · Alle annehmen · Alle ablehnen".
export const batchTitle = (n: number) => `${n === 1 ? '1 Vorschlag' : `${n} Vorschläge`} von Usta`;
