import { useEffect, useRef } from 'react';

// Commands of the ⌘K palette that end on another page ("Neues Produkt anlegen" opens the product editor on Sortiment).
// The palette leaves the intent here and switches the view; the page that handles it takes it when it is ready (after
// its data loaded). An intent nobody takes within a few seconds lapses, so it never fires on a later visit.
export type CommandIntent = 'newProduct' | 'pauseAcceptance' | 'newCoupon' | 'scanReceipt' | 'inviteMember';

const LIFETIME_MS = 10_000;
let pending: { intent: CommandIntent; at: number } | null = null;
const listeners = new Set<() => void>();

export function requestIntent(intent: CommandIntent, now = Date.now()) {
  pending = { intent, at: now };
  for (const listener of [...listeners]) listener();
}

export function peekIntent(intent: CommandIntent, now = Date.now()) {
  if (pending && now - pending.at > LIFETIME_MS) pending = null;
  return pending?.intent === intent;
}

export function takeIntent(intent: CommandIntent, now = Date.now()) {
  if (!peekIntent(intent, now)) return false;
  pending = null;
  return true;
}

// Runs handler once for a waiting intent, as soon as ready is true. consume: false only looks (Sortiment switches to
// its Produkte tab and leaves the intent to the product list).
export function useCommandIntent(intent: CommandIntent, handler: () => void, { ready = true, consume = true }: { ready?: boolean; consume?: boolean } = {}) {
  const run = useRef(handler);
  run.current = handler;
  useEffect(() => {
    if (!ready) return;
    const check = () => { if (consume ? takeIntent(intent) : peekIntent(intent)) run.current(); };
    check();
    listeners.add(check);
    return () => { listeners.delete(check); };
  }, [intent, ready, consume]);
}
