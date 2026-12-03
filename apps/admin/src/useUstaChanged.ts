import { useEffect, useState } from 'react';
import { USTA_CHANGED, type ChangeArea } from './changeAgentModel';

// A counter that goes up whenever a card of Usta in this area was confirmed (useKitchenAgent.ts, USTA_CHANGED): a page
// puts it into its load effect and shows what was saved without a reload (docs/USTA_ANGEBOTE_TREUE_LIEFERGEBIET.md).
export function useUstaChanged(area: ChangeArea): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    const changed = (e: Event) => { if ((e as CustomEvent<{ area?: string }>).detail?.area === area) setCount(c => c + 1); };
    window.addEventListener(USTA_CHANGED, changed);
    return () => window.removeEventListener(USTA_CHANGED, changed);
  }, [area]);
  return count;
}
