// The tool loop of Usta in Arbeitszeiten and HACCP (docs/USTA_ARBEITSZEITEN_HACCP.md, Stufe 3): the budget before every
// model call, the call (streamed into the preview when asked), its tokens recorded, the tools of the turn run together
// (at most maxReads per call) and answered in the next call, at most maxCalls calls. A tool ends the whole question by
// throwing UstaAbort (the database closed the area, an Art. 9 value). The caller builds the turns, runs the tools and
// checks and restores the last answer.
import { answerPreview, type AnswerPreviewSink } from './answerStream';
import { record, type KitchenUsage } from './kitchen';
import { AgentModelError, type AgentCompletion, type AgentModel, type AgentModelErrorCode, type AgentTool, type AgentToolCall, type AgentTurn } from './model';
import type { PseudonymSession } from '@koefteman/privacy/session';

export type UstaTurnFailure = 'budget_exhausted' | 'daily_budget_exhausted' | 'budget_check_failed' | AgentModelErrorCode;

export class UstaAbort<C extends string = string> extends Error {
  override name = 'UstaAbort';
  constructor(readonly code: C) { super(code); }
}

export interface UstaTurnsInput {
  system: string;
  tools: readonly AgentTool[];
  turns: AgentTurn[];
  model: AgentModel;
  usage: KitchenUsage;
  maxTokens: number;
  maxCalls: number;
  maxReads: number;
  session: PseudonymSession;
  onPreview?: AnswerPreviewSink;
  // The Vorführ-Modus: the preview shows masked shapes (as the final answer).
  mask?: boolean;
  runTool: (call: AgentToolCall, callNo: number) => Promise<{ content: string; isError?: boolean }>;
}

export type UstaTurnsResult =
  | { ok: true; completion: AgentCompletion; reads: number }
  | { ok: false; code: UstaTurnFailure; retryAfterSeconds?: number };

// Runs the loop; a tool's UstaAbort is rethrown to the caller.
export async function runUstaTurns(input: UstaTurnsInput): Promise<UstaTurnsResult> {
  const turns = input.turns;
  const preview = input.onPreview ? answerPreview(input.session, input.onPreview, { mask: input.mask === true }) : null;
  let completion: AgentCompletion | undefined;
  let reads = 0;
  for (let call = 1; ; call++) {
    let allowed: boolean | 'daily_budget_exhausted';
    try {
      allowed = await input.usage.allow();
    } catch {
      return { ok: false, code: 'budget_check_failed' };
    }
    if (allowed !== true) return { ok: false, code: allowed === 'daily_budget_exhausted' ? 'daily_budget_exhausted' : 'budget_exhausted' };
    try {
      preview?.nextCall();
      completion = await input.model.complete({ system: input.system, messages: turns, tools: [...input.tools], maxTokens: input.maxTokens,
        ...(preview ? { onText: (delta: string) => preview.onText(delta) } : {}) });
    } catch (error) {
      if (error instanceof AgentModelError) {
        await record(input.usage, error.model ?? input.model.model, error);
        return { ok: false, code: error.code, ...(error.retryAfterSeconds ? { retryAfterSeconds: error.retryAfterSeconds } : {}) };
      }
      throw error;
    }
    await record(input.usage, completion.model || input.model.model, completion);
    if (!completion.toolCalls.length || call >= input.maxCalls) break;
    // Every call of the turn gets its result. The reads run one after the other: a proposal may need what a read of the
    // same turn showed.
    const results = [];
    for (const [i, c] of completion.toolCalls.entries()) {
      const id = c.id ?? `call_${call}_${i}`;
      if (i >= input.maxReads) { results.push({ id, content: `Höchstens ${input.maxReads} Werkzeuge auf einmal.`, isError: true }); continue; }
      reads++;
      results.push({ id, ...await input.runTool(c, call) });
    }
    turns.push({ role: 'assistant', content: completion.text, replay: completion.replay }, { role: 'user', content: '', toolResults: results });
  }
  return { ok: true, completion: completion!, reads };
}

// Text the model wrote into a tool input (a reason, a corrective action), with the real values back where it used a
// placeholder of this session (masked shapes in the Vorführ-Modus); null when empty, false when not a string or too long.
export function restoredText(value: unknown, session: PseudonymSession, max: number, mask = false): string | null | false {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return false;
  const trimmed = value.trim().replace(/\s+/g, ' ');
  if (!trimmed) return null;
  const restored = session.restore(trimmed, { mask });
  const text = restored.ok && restored.text !== undefined ? restored.text.trim() : trimmed;
  return text.length > max ? false : text;
}

// The last answer: text (or the note that the loop ran out), checked and restored (masked in the Vorführ-Modus).
export function finalAnswer(completion: AgentCompletion, session: PseudonymSession, mask: boolean, outOfCalls: string):
  { ok: true; answer: string } | { ok: false; code: 'model_invalid_response' | 'answer_check_failed'; issues?: string[] } {
  const text = completion.toolCalls.length && !completion.text ? outOfCalls : completion.text;
  if (!text) return { ok: false, code: 'model_invalid_response' };
  const restored = session.restore(text, { mask });
  if (!restored.ok || restored.text === undefined) return { ok: false, code: 'answer_check_failed', issues: [...new Set(restored.issues.map(i => i.kind))] };
  return { ok: true, answer: restored.text };
}
