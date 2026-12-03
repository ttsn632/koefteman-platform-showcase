import { useEffect, useState } from 'react';
import { loadCartQuote, quoteItems, type CartQuote, type QuoteContext } from './cartQuote';

type Line = Parameters<typeof quoteItems>[0][number];
type Rpc = Parameters<typeof loadCartQuote>[0];

// The server's price of the cart (cartQuote.ts), asked again shortly after the cart or the context changes. The quote
// is returned only while it belongs to the current cart and context, so a total is never shown for another cart.
// pending: a quote for the current cart is on its way. A new round asks again for the same cart and context (after the
// order RPC said the price changed).
export function useCartQuote(db: Rpc | null, tenantId: string | undefined, cart: readonly Line[], context: QuoteContext = {}, delayMs = 150, round = 0) {
  const key = db && tenantId && cart.length ? JSON.stringify([tenantId, context, quoteItems(cart), round]) : '';
  const [loaded, setLoaded] = useState<{ key: string; quote: CartQuote | null }>({ key: '', quote: null });
  useEffect(() => {
    if (!key || !db || !tenantId) return;
    let live = true;
    const timer = setTimeout(() => {
      void loadCartQuote(db, tenantId, cart, context).then(quote => { if (live) setLoaded({ key, quote }); });
    }, delayMs);
    return () => { live = false; clearTimeout(timer); };
  }, [key]);
  const current = key !== '' && loaded.key === key;
  return { quote: current ? loaded.quote : null, pending: key !== '' && !current };
}
