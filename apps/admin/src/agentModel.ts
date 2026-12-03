import type { View } from './roleModel';
import type { IconName } from './ui/Icon';
import type { AgentProposal } from './sortimentAgentModel';
import { inlineParts, type AgentAction, type InlinePart } from './agentAnswer';
import type { GuideId } from './ustaGuides';
import type { ReceiptCard } from './belegeAgentModel';
import type { HoursCard } from './hoursAgentModel';
import type { MailDraft } from './ustaMailModel';
import type { AlarmCard, TimeCard } from './staffHaccpAgentModel';
import type { ChangeCard } from './changeAgentModel';

// The agent of the admin (UX v2): the pure part of the panel, its messages, approvals and inline suggestions.
// The agent is not connected yet (AGENT_ACTIVE). Until it is, the whole UI is built as in v2 but says "Noch nicht
// aktiv": the composer and the prompt chips are disabled, there are no suggestions, hints or approvals, and no data
// leaves the system. Switching it on is the agent backend's step (RAG part 2, Claude on Vertex, agent rights).
export const AGENT_ACTIVE = false;
export const AGENT_STATUS = 'Noch nicht aktiv';
export const AGENT_INACTIVE_TEXT = 'Der Agent wird gerade angebunden. Er startet mit der Wissenssuche über deine Belege.';
export const AGENT_FOOTER = 'Kundendaten nur pseudonymisiert · Änderungen mit Risiko brauchen deine Freigabe';
export const AGENT_PLACEHOLDER = 'Frag oder beauftrage den Agenten …';

// The boards (Küche, Theke, Lieferung) are work surfaces for the shift: no agent there (no panel, no bar, no button).
// The platform console has its own area (PlatformShell.tsx) without the agent: the agent works inside one business.
// The Personalbogen (Personal, Mein Personalbogen, docs/PERSONALBOGEN.md) never has the agent either: Usta gets no access
// to personnel records (owner decision 3 of 05.11.2026), so there is no panel, no "Seite teilen" and no chat there.
// Temperaturen (the HACCP log, docs/HACCP_TEMPERATUREN.md) is a work surface of the shift as well.
const NO_AGENT: readonly View[] = ['kitchen', 'haccp', 'timeClock', 'theke', 'delivery', 'staff', 'myStaffForm'];
export const agentAvailable = (view: View) => !NO_AGENT.includes(view);

// What the agent sees on a page ("Sieht: …") and the two prompt chips of that page.
const CONTEXT: Partial<Record<View, { label?: string; prompts: readonly [string, string] }>> = {
  overview: { prompts: ['Was ist heute anders als sonst?', 'Fasse die offenen Bestellungen zusammen'] },
  chef: { prompts: ['Wie läuft der Tag bisher?', 'Welche Bestellungen warten auf Annahme?'] },
  orders: { prompts: ['Welche Bestellung ist kritisch?', 'Wie lange dauert Lieferung heute im Schnitt?'] },
  products: { label: 'Sortiment · Produkte', prompts: ['Prüfe die Allergene aller Toppings', 'Welche Produkte haben die schlechteste Marge?'] },
  documents: { prompts: ['Welche Belege fehlen noch für diesen Monat?', 'Ordne die Scans von heute zu'] },
  newsletter: { prompts: ['Schreib einen Newsletter fürs Wochenende', 'Wie war die Öffnungsrate im letzten Monat?'] },
  customers: { prompts: ['Wer hat lange nicht bestellt?', 'Wie viele Stammkunden haben wir?'] },
  agents: { prompts: ['Was hast du diese Woche gemacht?', 'Welche Regeln hast du gelernt?'] },
};
const DEFAULT_PROMPTS = ['Was kann ich hier tun?', 'Fasse diese Seite zusammen'] as const;
export function agentContext(view: View, viewLabel: string) {
  const c = CONTEXT[view];
  return { label: c?.label ?? viewLabel, prompts: [...(c?.prompts ?? DEFAULT_PROMPTS)] };
}

// Where the panel sits: its own column next to the page from 1200 px on, floating over the page (with a scrim) on an
// iPad, a bottom sheet on phones. On wide screens it is open by default, on narrower screens closed; opening or closing
// it lasts for this visit.
export type AgentPanelMode = 'column' | 'floating' | 'sheet';
export const agentPanelMode = (wide: boolean, phone: boolean): AgentPanelMode => wide ? 'column' : phone ? 'sheet' : 'floating';

// Messages of the chat. Until the agent is active the chat is empty; the fixtures in the tests render every kind.
export type AgentSource = { label: string; icon?: IconName };
export type ApprovalRisk = 'niedrig' | 'mittel' | 'hoch';
export type ApprovalRow = { label: string; before: string; after: string };
export type Approval = {
  id: string; title: string; area: string; risk: ApprovalRisk; rows: ApprovalRow[]; basis?: string; consequences: string;
  state?: 'pending' | 'approved' | 'rejected'; decidedBy?: string; decidedAt?: string;
  // The line under a rejected card (default: the agent remembers the reason), and its head (default "Abgelehnt"; e.g.
  // "Nicht mehr aktuell" for a stale proposal).
  rejectedNote?: string; rejectedLabel?: string;
  // The line under an approved card (e.g. "Schon angenommen.").
  approvedNote?: string;
  // A stored proposal of Usta (Sortiment, sortimentAgentModel.ts): "Annehmen" / "Ablehnen" / "Darüber chatten".
  discuss?: boolean;
  // A new product of Usta whose VAT is open: the person picks 7 or 19 before "Annehmen" (rate: the pick so far).
  taxChoice?: { rate?: 7 | 19 };
  // A category of Usta to delete that still has products: what happens to them (move to a category or archive), picked
  // on the card before "Annehmen" (value: the pick so far).
  categoryChoice?: { label: string; options: Array<{ value: string; label: string }>; value?: string };
  // A price Usta computed from the cost (priceFormula.ts): the calculation line shown on the card.
  calculation?: string;
  // A description of Usta that seems to carry allergen information: taken over as it is (default) or, with short,
  // without the marked part (useShort: the person's pick).
  descriptionChoice?: DescriptionChoice;
  // Why this person cannot accept it (a delete is accepted only by the owner, ustaAreas.ts): "Annehmen" stays off and the
  // line is shown; "Ablehnen" and "Darüber chatten" stay.
  acceptBlocked?: string;
};
export type DescriptionChoice = { short?: string; useShort: boolean };
export const DESCRIPTION_ALLERGEN_HINT = 'Beschreibung enthält evtl. Allergenangaben – Allergene gehören in die Allergen-Liste';
// A new order the agent puts into the chat by itself (Usta, v2 prototype): number and type, channel and time, items,
// total and payment; "Annehmen" and "Öffnen". Only operational fields, never a guest's name, contact data, address or
// note. Once accepted (by this card) or no longer new (accepted elsewhere) it shrinks to its outcome.
export type OrderCard = {
  orderId: string; orderNumber: number; title: string; meta: string; items: string[]; total: string; payment: string;
  state: 'pending' | 'accepted' | 'gone'; decidedBy?: string; decidedAt?: string; note?: string;
};
export type AgentMessage =
  | { kind: 'user'; id: string; text: string; file?: true }
  // An answer (its text in the answer format, agentAnswer.ts) and the buttons under it (allow-list, never run by themselves).
  // Usta in Sortiment (sortimentAgentModel.ts): costBasis, whether the EKs the person names are gross or net as the answer
  // knew it (sent along with later questions); menu, the menu Usta asked about (gross or net?), sent along as pinned.
  // streaming: the answer still arriving (useKitchenAgent.ts postStreamed): its text so far, replaced by the finished
  // answer; never stored and never sent along as history.
  | { kind: 'agent'; id: string; text: string; sources?: AgentSource[]; replies?: string[]; actions?: AgentAction[]; costBasis?: 'gross' | 'net'; menu?: string; streaming?: true }
  | { kind: 'tool'; id: string; text: string }
  | { kind: 'suggestions'; id: string; title: string; detail: string }
  | { kind: 'approval'; id: string; approval: Approval }
  | { kind: 'order'; id: string; order: OrderCard }
  // The bar under the cards of one answer with several proposals: "Alle annehmen" / "Alle ablehnen" (cardIds: its cards).
  | { kind: 'batch'; id: string; batch: { title: string; cardIds: string[] } }
  // The draft of a menu of Usta in Sortiment (sortimentAgentModel.ts): one table of its proposals (cardIds, the
  // proposals kept by the session), each with its state and the person's VAT choice; open questions above it.
  | { kind: 'draft'; id: string; draft: AgentDraft }
  // A guided flow (Geführter Ablauf, ustaGuides.ts): the steps of a critical thing the person does
  // themself (payment providers, legal texts), each with links into the admin; done: the steps the person ticked off.
  | { kind: 'guide'; id: string; guide: GuideId; done: string[] }
  // A receipt attached in the chat (Usta in Belege, belegeAgentModel.ts): what was read, to confirm or correct.
  | { kind: 'receipt'; id: string; receipt: ReceiptCard }
  // A change of the opening hours Usta drafted (Usta in Öffnungszeiten, hoursAgentModel.ts): Vorher and Nachher, to
  // confirm or discard; nothing changes before "Bestätigen".
  | { kind: 'hours'; id: string; hours: HoursCard }
  // A mail Usta drafted (docs/USTA_MAIL.md): the stored draft as the card shows it; sent only with the person's "Senden".
  // busy: a click on the card is under way; error: the last refusal, in German.
  | { kind: 'mailDraft'; id: string; draft: MailDraft; busy?: true; error?: string }
  // A shift or entry of the time clock Usta drafted, and an alarm's corrective action (Usta in Arbeitszeiten and HACCP,
  // staffHaccpAgentModel.ts): Vorher and Nachher, to confirm or discard; nothing changes before "Bestätigen".
  | { kind: 'timeFix'; id: string; time: TimeCard }
  | { kind: 'alarmAction'; id: string; alarm: AlarmCard }
  // A change Usta drafted in Angebote, Treueprogramm or Liefergebiet (changeAgentModel.ts): Vorher and Nachher, to
  // confirm or discard; nothing changes before "Bestätigen".
  | { kind: 'change'; id: string; change: ChangeCard };
export type DraftItemState = { state: 'pending' | 'approved' | 'rejected'; label?: string; note?: string; taxRate?: 7 | 19; shortDescription?: true };
// A product of the draft whose price is open ("Preis offen"): shown in its category, not stored, asked for above.
export type DraftOpenPrice = { name: string; category: string; reason: 'price_missing' | 'price_not_in_text' | 'cost_not_in_text' | 'tax_needed' | 'invalid_price' | 'cost_basis_needed';
  currentCents?: number; taxNote?: string };
// source: the menu text the draft came from (the question, or a Word file's text), sent along with later questions
// once it has left the chat's last turns (sortimentAgentModel.ts sortimentPinned).
export type AgentDraft = { batchId: string; title: string; questions: string[]; cardIds: string[]; items: Record<string, DraftItemState>;
  proposals: Record<string, AgentProposal>; open?: DraftOpenPrice[]; source?: string };

export const riskTone = (risk: ApprovalRisk) => risk === 'hoch' ? 'danger' : risk === 'mittel' ? 'warn' : 'ok';

// The agent's text inside a line: **bold** and numbered source references [1] (shown as small chips); the blocks of
// an answer (headings, rows, note, lists, tables) are agentAnswer.ts.
export type TextPart = InlinePart;
export const agentTextParts = (text: string): TextPart[] => inlineParts(text);

// Suggestions inside a table (Sortiment: price or VAT of a product) and hints on a page (order detail). The agent
// makes none until it is active; the pages are wired to show them as soon as there are any.
export type AgentSuggestion = { id: string; targetId: string; field: 'price' | 'tax'; from: string; to: string; why: string };
export type AgentHint = { text: string; action?: string };
export function productSuggestions(): AgentSuggestion[] { return []; }
export function orderAgentHint(_orderId: string): AgentHint | null { return null; }
export const suggestionsTitle = (n: number) => `Agent schlägt ${n === 1 ? '1 Änderung' : `${n} Änderungen`} vor`;
