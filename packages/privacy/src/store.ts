// Short-lived mapping store (docs/PSEUDONYMISIERUNG.md): keeps a session's mapping in memory for the few minutes a chat
// turn or a follow-up question needs, then forgets it. No table, no disk, no log: what outlives the store is the chat
// history with structured references (customer id), which is pseudonymised again with a fresh session on the next call.
import type { PseudonymSession } from './session';

export interface MappingStore {
  put(session: PseudonymSession, ttlMs?: number): string;
  get(id: string): PseudonymSession | null;
  delete(id: string): boolean;
  sweep(): number;
  readonly size: number;
}

export interface MemoryStoreOptions {
  ttlMs?: number;
  maxTtlMs?: number;
  maxSessions?: number;
  now?: () => number;
}

export const DEFAULT_TTL_MS = 15 * 60 * 1000;
export const MAX_TTL_MS = 60 * 60 * 1000;

// Mappings expire after ttlMs (default 15 minutes, at most an hour). A read never extends it. When full, the session
// closest to expiry goes first, so memory stays bounded.
export function createMemoryMappingStore(options: MemoryStoreOptions = {}): MappingStore {
  const now = options.now ?? Date.now;
  const maxTtl = Math.min(options.maxTtlMs ?? MAX_TTL_MS, MAX_TTL_MS);
  const defaultTtl = Math.min(options.ttlMs ?? DEFAULT_TTL_MS, maxTtl);
  const maxSessions = options.maxSessions ?? 1000;
  const sessions = new Map<string, { session: PseudonymSession; expiresAt: number }>();

  const sweep = () => {
    const t = now();
    let removed = 0;
    for (const [id, item] of sessions) if (item.expiresAt <= t) { sessions.delete(id); removed++; }
    return removed;
  };

  return {
    put(session, ttlMs = defaultTtl) {
      if (!(ttlMs > 0)) throw new RangeError('privacy: ttl must be positive');
      sweep();
      while (sessions.size >= maxSessions && !sessions.has(session.id)) {
        let oldest: string | undefined, at = Infinity;
        for (const [id, item] of sessions) if (item.expiresAt < at) { oldest = id; at = item.expiresAt; }
        if (oldest === undefined) break;
        sessions.delete(oldest);
      }
      sessions.set(session.id, { session, expiresAt: now() + Math.min(ttlMs, maxTtl) });
      return session.id;
    },
    get(id) {
      const item = sessions.get(id);
      if (!item) return null;
      if (item.expiresAt <= now()) { sessions.delete(id); return null; }
      return item.session;
    },
    delete: id => sessions.delete(id),
    sweep,
    get size() { return sessions.size; },
  };
}
