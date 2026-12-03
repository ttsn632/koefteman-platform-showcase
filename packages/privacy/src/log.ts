// Logging around model calls (docs/PSEUDONYMISIERUNG.md): a log line only ever carries the pseudonymised form. Every
// field goes through the session before it is written, including model requests and answers, error messages and the
// event name; the session itself serialises to a count, never to its mapping.
import type { PseudonymSession } from './session';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogSink = (level: LogLevel, line: string) => void;

export interface SafeLogger {
  debug(event: string, fields?: Record<string, unknown>): void;
  info(event: string, fields?: Record<string, unknown>): void;
  warn(event: string, fields?: Record<string, unknown>): void;
  error(event: string, fields?: Record<string, unknown>): void;
}

const consoleSink: LogSink = (level, line) => console[level](line);

// Errors are reduced to their name and message (no stack: it can quote input) before they are pseudonymised.
function plain(value: unknown, seen = new WeakSet<object>()): unknown {
  if (value instanceof Error) return { errorName: value.name, message: value.message };
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (typeof value !== 'object' || value === null) return value;
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  if (typeof (value as { toJSON?: unknown }).toJSON === 'function') return (value as { toJSON(): unknown }).toJSON();
  if (Array.isArray(value)) return value.map(v => plain(v, seen));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v, seen)]));
}

export function createSafeLogger(session: PseudonymSession, sink: LogSink = consoleSink): SafeLogger {
  const write = (level: LogLevel) => (event: string, fields: Record<string, unknown> = {}) => {
    const record = session.pseudonymizeContext({ event: String(event), ...(plain(fields) as Record<string, unknown>) });
    sink(level, JSON.stringify({ level, ...record }));
  };
  return { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error') };
}
