// Usta's answer as it arrives (streaming to the admin): the model's text of a call is handed over piece by piece
// (AgentModel onText), and this module decides what of it the person may already see. Only whole lines or sentences
// go out, and only after the same check as the finished answer: the session's check over everything received so far
// (no placeholder it never issued, no clear value or invented name, @koefteman/privacy session.check); what passes goes
// out restored (the real values back, or their masked shapes with mask: the Vorführ-Modus), as it will stand in the
// answer. A piece that fails the check stops the preview of that call; the finished answer then decides as before
// (answer_check_failed: no answer, the preview is withdrawn).
// The preview never replaces the answer: the agent code's result (proposals, the line above the answer, a fallback
// text) follows as one final event, and the admin shows that. A call that ends in a read tool (kitchen.ts) or a later
// part of a draft (sortiment.ts) starts a new preview: nextCall() withdraws what was shown (a reset event). Nothing here logs or keeps text.
import type { PseudonymSession } from '@koefteman/privacy/session';

export type AnswerPreviewEvent = { type: 'delta'; text: string } | { type: 'reset' };
export type AnswerPreviewSink = (event: AnswerPreviewEvent) => void;

// Where a piece may end: after a line break, or after the end of a sentence (. ! ? :) followed by a space, but not
// after a digit (dates, amounts and numbers stay whole: "02.12.", "12,50 €.") nor after a short word or an
// abbreviation ("Nr. 34646", "z. B.", "bzw.").
const CUT = /\n|(?<=\p{L}{3,})(?<!\b(?:bzw|usw|inkl|zzgl|exkl|ggf|evtl|ca|Std|Min|Tel|Str))[.!?:](?= )/gu;

export interface AnswerPreview {
  // The text of the current call, as the model sends it (pseudonymised).
  onText(delta: string): void;
  // A new model call begins: what the person saw of the call before is withdrawn.
  nextCall(): void;
  // How much text the person has seen of the current call (restored); 0 when nothing went out.
  readonly shown: number;
}

export function answerPreview(session: Pick<PseudonymSession, 'check' | 'restore'>, sink: AnswerPreviewSink,
  options: { mask?: boolean } = {}): AnswerPreview {
  let raw = '';
  let checkedUpTo = 0;
  let sent = '';
  let stopped = false;
  const send = (event: AnswerPreviewEvent) => { try { sink(event); } catch { stopped = true; } };
  return {
    get shown() { return sent.length; },
    onText(delta: string) {
      if (stopped || typeof delta !== 'string' || !delta) return;
      raw += delta;
      let end = -1;
      for (const m of raw.matchAll(CUT)) if (m.index! + 1 > checkedUpTo) end = m.index! + 1;
      if (end < 0) return;
      const piece = raw.slice(0, end);
      // A placeholder still open ("[TELEFON_") waits for the rest.
      if (piece.lastIndexOf('[') > piece.lastIndexOf(']')) return;
      checkedUpTo = end;
      const restored = session.restore(piece, { mask: options.mask === true });
      if (!restored.ok || restored.text === undefined || !restored.text.startsWith(sent)) { stopped = true; return; }
      const text = restored.text.slice(sent.length);
      if (!text) return;
      sent = restored.text;
      send({ type: 'delta', text });
    },
    nextCall() {
      if (sent) send({ type: 'reset' });
      raw = '';
      checkedUpTo = 0;
      sent = '';
      stopped = false;
    },
  };
}
