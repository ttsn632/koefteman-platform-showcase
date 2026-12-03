import type { ReactNode } from 'react';

// A pill with a status colour. Order statuses use their own tones; feedback tones serve integrations, payments, etc.
// "agent" (indigo, tinted) marks what the agent did or suggests, "brand" (solid indigo) a highlight such as "Empfohlen".
export type StatusTone = 'new' | 'confirmed' | 'preparing' | 'ready' | 'done' | 'cancelled' | 'ok' | 'warn' | 'danger' | 'neutral' | 'agent' | 'brand';

const ORDER_TONES: Record<string, StatusTone> = {
  new: 'new', confirmed: 'confirmed', in_preparation: 'preparing', ready: 'ready', picked_up: 'done', delivered: 'done', cancelled: 'cancelled',
};
export const orderStatusTone = (status: string): StatusTone => ORDER_TONES[status] ?? 'neutral';

export default function StatusBadge({ tone, children, dot = false }: { tone: StatusTone; children: ReactNode; dot?: boolean }) {
  return <span className={`badge badge-${tone}`}>{dot && <i className="badge-dot" aria-hidden="true" />}{children}</span>;
}
