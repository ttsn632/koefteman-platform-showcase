// Pseudonymisation stays mandatory for every model call of Usta, in every area (owner's word of 03.11.2026: "aber
// kundendaten immer pseudonymisiert"). The agent code pseudonymises the question, the history, the read context and
// every tool result in one session (@koefteman/privacy) before it calls the model; this gate checks the request once
// more right before it leaves the Worker and refuses it when contact data or an identifier is still in clear text
// (an e-mail address, a phone number, an IBAN, a street address, a customer or other personal number, a database id):
// the call never happens (AgentModelError model_input_not_pseudonymised, no tokens billed). It runs inside the
// provider (anthropic.ts), so no area can reach the model without it. It reads the texts the agent code wrote (user
// turns, tool results, the chat's earlier turns); files (a menu as photo or PDF) carry no guest data and are not
// read here, nor is the model's own answer echoed back within a tool loop. Names are hidden by the session's name
// layer, which a pattern cannot check again: the session is the first line, this gate the second. Never logs or returns the text: only how many places and of which kind.
import { PATTERN_DETECTORS } from '@koefteman/privacy/detectors';
import type { AgentTurn } from './model';

export type ClearValue = { kind: string; count: number };

// Placeholders of the session ("[TELEFON_1]", "KUNDE_A") are what pseudonymised text looks like; they never match a
// detector. What still matches is a value the agent code forgot to pass through the session.
export function clearValues(texts: readonly string[]): ClearValue[] {
  const counts = new Map<string, number>();
  for (const text of texts) {
    if (!text) continue;
    for (const detector of PATTERN_DETECTORS) {
      const n = detector.find(text).length;
      if (n) counts.set(detector.kind, (counts.get(detector.kind) ?? 0) + n);
    }
  }
  return [...counts].map(([kind, count]) => ({ kind, count }));
}

// The texts of a request the gate reads: each turn's content and tool results. The model's own answer of this question
// (an assistant turn echoed back as replay within a tool loop) is not ours to check: it goes back unchanged.
export function requestTexts(messages: readonly AgentTurn[]): string[] {
  return messages.flatMap(m => m.role === 'assistant' && m.replay !== undefined ? []
    : [m.content, ...(m.toolResults ?? []).map(r => r.content)]);
}

export class NotPseudonymisedError extends Error {
  readonly found: ClearValue[];
  constructor(found: ClearValue[]) {
    super(`privacy: request not pseudonymised (${found.map(f => `${f.kind}: ${f.count}`).join(', ')})`);
    this.name = 'NotPseudonymisedError';
    this.found = found;
  }
}

// Throws NotPseudonymisedError when a value in clear text would reach the model.
export function assertPseudonymised(messages: readonly AgentTurn[]): void {
  const found = clearValues(requestTexts(messages));
  if (found.length) throw new NotPseudonymisedError(found);
}
