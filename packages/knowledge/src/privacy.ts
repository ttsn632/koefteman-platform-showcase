// The Wissenskern's pseudonymisation hook (docs/WISSENSKERN.md, docs/PSEUDONYMISIERUNG.md): every chunk goes through
// @koefteman/privacy before its text leaves for the embedding model. One fresh session per chunk: the mapping
// (placeholder -> real value) is only needed to restore a model answer, an embedding has none, so it is dropped with the
// session right away; nothing is kept, stored or logged. The stored chunk keeps the original wording (indexer.ts).
import { createPseudonymSession, type SessionOptions } from '@koefteman/privacy/session';
import type { PseudonymizeHook } from './indexer';

export type PrivacyHookOptions = Pick<SessionOptions, 'nameDetectors' | 'random'>;

export function privacyPseudonymizeHook(options: PrivacyHookOptions = {}): PseudonymizeHook {
  return async ({ text }) => {
    try {
      const safe = createPseudonymSession(options).pseudonymize(text);
      return safe.trim() ? { text: safe } : { refused: 'empty' };
    } catch {
      // Fail closed: a text that cannot be pseudonymised is not embedded (the indexer then leaves the document out).
      return { refused: 'pseudonymization_failed' };
    }
  };
}
